// @vitest-environment jsdom
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  OidcClient,
  User,
  UserManager,
  WebStorageStateStore,
} from "oidc-client-ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPublicOidcConfig } from "./config";
import { createIdTokenVerifier } from "./id-token";
import { CognitoOidcAuthAdapter } from "./oidc-auth";

const config = readPublicOidcConfig(
  {
    VITE_AUTH_MODE: "oidc",
    VITE_OIDC_ISSUER: "https://issuer.example.test/pool",
    VITE_OIDC_CLIENT_ID: "public-client-id",
    VITE_OIDC_AUTHORIZATION_ENDPOINT:
      "https://login.example.test/oauth2/authorize",
    VITE_OIDC_TOKEN_ENDPOINT: "https://login.example.test/oauth2/token",
    VITE_OIDC_LOGOUT_ENDPOINT: "https://login.example.test/logout",
    VITE_OIDC_CALLBACK_URL: "https://app.example.test/auth/callback",
    VITE_OIDC_LOGOUT_URL: "https://app.example.test/login",
    VITE_OIDC_SCOPE: "openid torquetend/access",
  },
  "https://app.example.test",
);

function makeUser(
  options: {
    expiresAt?: number;
    subject?: string;
    refreshToken?: string;
    state?: unknown;
  } = {},
): User {
  return new User({
    id_token: "synthetic-id-token",
    access_token: "synthetic-access-token",
    refresh_token: options.refreshToken,
    token_type: "Bearer",
    scope: "openid torquetend/access",
    profile: {
      sub: options.subject ?? "cognito-subject",
      iss: config.issuer,
      aud: config.clientId,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 1800,
    },
    expires_at: options.expiresAt ?? Date.now() / 1000 + 1800,
    userState: options.state ?? {
      returnTo: "/",
      nonce: "synthetic-nonce-value-for-offline-test",
    },
  });
}

function makeManager(overrides: Partial<UserManager> = {}) {
  return {
    getUser: vi.fn(async () => makeUser()),
    signinRedirect: vi.fn(async () => {}),
    signinRedirectCallback: vi.fn(async () => makeUser()),
    signinSilent: vi.fn(async () => makeUser()),
    removeUser: vi.fn(async () => {}),
    ...overrides,
  } as unknown as UserManager;
}

async function createOfflineCodeFlow(
  options: {
    tokenNonce?: string;
    tamperCodeVerifier?: boolean;
  } = {},
) {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "offline-oidc-key";
  jwk.alg = "RS256";
  jwk.use = "sig";
  let authorizationUrl = "";
  let callbackUrl = "";
  const tokenRequests: URLSearchParams[] = [];
  const manager = new UserManager(
    {
      authority: config.issuer,
      metadata: {
        issuer: config.issuer,
        authorization_endpoint: config.authorizationEndpoint,
        token_endpoint: config.tokenEndpoint,
        end_session_endpoint: config.logoutEndpoint,
      },
      client_id: config.clientId,
      redirect_uri: config.callbackUrl,
      post_logout_redirect_uri: config.logoutUrl,
      response_type: "code",
      scope: config.scope,
      automaticSilentRenew: false,
      userStore: new WebStorageStateStore({
        store: window.sessionStorage,
        prefix: "torque-tend.oidc.user.",
      }),
      stateStore: new WebStorageStateStore({
        store: window.sessionStorage,
        prefix: "torque-tend.oidc.state.",
      }),
    },
    {
      prepare: async () => ({
        navigate: async ({ url }) => {
          authorizationUrl = url;
          return { url };
        },
        close: () => {},
      }),
      callback: async () => {},
    },
  );
  const fetcher = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const requestUrl = input instanceof Request ? input.url : String(input);
      if (new URL(requestUrl).href !== config.tokenEndpoint) {
        return new Response(JSON.stringify({ error: "not_found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      const body = new URLSearchParams(String(init?.body ?? ""));
      tokenRequests.push(body);
      const authorize = new URL(authorizationUrl);
      const codeVerifier = body.get("code_verifier") ?? "";
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(codeVerifier),
      );
      const codeChallenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
      if (codeChallenge !== authorize.searchParams.get("code_challenge")) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }

      const idToken = await new SignJWT({
        nonce: options.tokenNonce ?? authorize.searchParams.get("nonce"),
      })
        .setProtectedHeader({
          alg: "RS256",
          kid: "offline-oidc-key",
          typ: "JWT",
        })
        .setIssuer(config.issuer)
        .setAudience(config.clientId)
        .setSubject("synthetic-cognito-subject")
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(privateKey);
      return new Response(
        JSON.stringify({
          access_token: "synthetic-access-token",
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 3600,
          scope: config.scope,
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
  ) as typeof fetch;
  vi.stubGlobal("fetch", fetcher);

  const cleanedCallbackUrl = vi.fn();
  const adapter = new CognitoOidcAuthAdapter(config, {
    manager,
    currentUrl: () => callbackUrl,
    replaceUrl: cleanedCallbackUrl,
    verifyIdToken: createIdTokenVerifier(
      config.issuer,
      config.clientId,
      createLocalJWKSet({ keys: [jwk] }),
    ),
  });
  await adapter.signIn("/garage");
  const authorization = new URL(authorizationUrl);
  const stateId = authorization.searchParams.get("state")!;
  const stateKey = `torque-tend.oidc.state.${stateId}`;
  if (options.tamperCodeVerifier) {
    const storedState = JSON.parse(
      window.sessionStorage.getItem(stateKey)!,
    ) as { code_verifier: string };
    storedState.code_verifier = "tampered-verifier";
    window.sessionStorage.setItem(stateKey, JSON.stringify(storedState));
  }
  callbackUrl = `${config.callbackUrl}?code=synthetic-code&state=${encodeURIComponent(
    stateId,
  )}`;

  return {
    adapter,
    authorization,
    cleanedCallbackUrl,
    manager,
    tokenRequests,
    restore: () => adapter.getSession(),
  };
}

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("Cognito-compatible OIDC adapter", () => {
  it("uses the current access token, never the ID token or development header", async () => {
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager: makeManager(),
      verifyIdToken: vi.fn(async () => {}),
    });

    const context = await adapter.getRequestContext();
    expect(context.headers.authorization).toBe(
      ["Bearer ", "synthetic-access-token"].join(""),
    );
    expect(context.headers["x-dev-user"]).toBeUndefined();
    expect(context.identity).toBeTruthy();
  });

  it("shares callback processing across StrictMode-style concurrent restoration", async () => {
    let resolveUser!: (user: User) => void;
    const getUser = vi.fn(
      () =>
        new Promise<User>((resolve) => {
          resolveUser = resolve;
        }),
    );
    const manager = makeManager({ getUser });
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      verifyIdToken: vi.fn(async () => {}),
    });

    const first = adapter.getSession();
    const second = adapter.getSession();
    await vi.waitFor(() => expect(manager.getUser).toHaveBeenCalledOnce());
    resolveUser(makeUser());
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { subject: "cognito-subject" },
      { subject: "cognito-subject" },
    ]);
  });

  it("cleans OAuth callback parameters before surfacing a denied callback", async () => {
    const replaceUrl = vi.fn();
    const manager = makeManager({
      signinRedirectCallback: vi.fn(async () => {
        expect(replaceUrl).toHaveBeenCalledWith("/auth/callback");
        throw new Error("provider supplied private error details");
      }),
    });
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      verifyIdToken: vi.fn(async () => {}),
      currentUrl: () =>
        "https://app.example.test/auth/callback?error=access_denied&error_description=private&state=opaque",
      replaceUrl,
    });

    await expect(adapter.getSession()).rejects.toThrow(
      "Sign-in was cancelled or failed. Try again.",
    );
    expect(replaceUrl).toHaveBeenCalledOnce();
    expect(manager.removeUser).toHaveBeenCalledOnce();
  });

  it("strips callback fragments before rejecting a non-code response", async () => {
    const replaceUrl = vi.fn();
    const manager = makeManager();
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      currentUrl: () =>
        "https://app.example.test/auth/callback#access_token=synthetic-secret",
      replaceUrl,
      verifyIdToken: vi.fn(async () => {}),
    });

    await expect(adapter.getSession()).rejects.toThrow(
      "Sign-in was cancelled or failed. Try again.",
    );
    expect(replaceUrl).toHaveBeenCalledWith("/auth/callback");
    expect(manager.signinRedirectCallback).not.toHaveBeenCalled();
  });

  it("does not restore a new session from an unsafe callback return target", async () => {
    const manager = makeManager({
      signinRedirectCallback: vi.fn(async () =>
        makeUser({
          state: {
            returnTo: "/\\\\evil.example.test",
            nonce: "synthetic-nonce-value-for-offline-test",
          },
        }),
      ),
    });
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      verifyIdToken: vi.fn(async () => {}),
      currentUrl: () =>
        "https://app.example.test/auth/callback?code=synthetic-code&state=opaque",
      replaceUrl: vi.fn(),
    });

    const session = await adapter.getSession();
    expect(session?.subject).toBe("cognito-subject");
    expect(adapter.consumeReturnTo()).toBe("/");
  });

  it("expires the current user when refresh fails and ignores the stale credential", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    window.sessionStorage.setItem(
      "torque-tend.oidc-session",
      JSON.stringify({
        subject: "cognito-subject",
        identity: "old-session",
      }),
    );
    const manager = makeManager({
      getUser: vi.fn(async () =>
        makeUser({
          expiresAt: Date.now() / 1000 + 10,
          refreshToken: "synthetic-refresh-token",
        }),
      ),
      signinSilent: vi.fn(async () => {
        throw new Error("private token endpoint response");
      }),
    });
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      verifyIdToken: vi.fn(async () => {}),
    });

    await expect(adapter.getSession()).resolves.toBeNull();
    expect(manager.signinSilent).toHaveBeenCalledOnce();
    expect(manager.removeUser).toHaveBeenCalledOnce();
    expect(expired.mock.calls[0]?.[0]).toMatchObject({
      detail: { identity: "old-session" },
    });
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("does not expire or remove a newer login after a deferred refresh failure", async () => {
    let rejectRefresh!: (cause: Error) => void;
    const signinSilent = vi.fn(
      () =>
        new Promise<User>((_resolve, reject) => {
          rejectRefresh = reject;
        }),
    );
    const manager = makeManager({
      getUser: vi.fn(async () =>
        makeUser({
          expiresAt: Date.now() / 1000 + 10,
          refreshToken: "synthetic-refresh-token",
        }),
      ),
      signinSilent,
    });
    const signinRedirect = vi.fn<UserManager["signinRedirect"]>();
    Object.assign(manager, { signinRedirect });
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      verifyIdToken: vi.fn(async () => {}),
    });

    const restoration = adapter.getSession();
    await vi.waitFor(() => expect(signinSilent).toHaveBeenCalledOnce());
    const newLogin = adapter.signIn("/garage");
    rejectRefresh(new Error("stale refresh failure"));

    await expect(restoration).resolves.toBeNull();
    await expect(newLogin).resolves.toBeNull();
    expect(manager.removeUser).toHaveBeenCalledOnce();
    expect(signinRedirect).toHaveBeenCalledOnce();
    expect(expired).not.toHaveBeenCalled();
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("does not clear a newer login when a deferred callback fails", async () => {
    let rejectCallback!: (cause: Error) => void;
    const signinRedirectCallback = vi.fn(
      () =>
        new Promise<User>((_resolve, reject) => {
          rejectCallback = reject;
        }),
    );
    const signinRedirect = vi.fn<UserManager["signinRedirect"]>();
    const manager = makeManager({ signinRedirectCallback, signinRedirect });
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      currentUrl: () =>
        "https://app.example.test/auth/callback?code=synthetic-code&state=opaque",
      replaceUrl: vi.fn(),
      verifyIdToken: vi.fn(async () => {}),
    });

    const restoration = adapter.getSession();
    await vi.waitFor(() =>
      expect(signinRedirectCallback).toHaveBeenCalledOnce(),
    );
    const newLogin = adapter.signIn("/garage");
    rejectCallback(new Error("stale callback failure"));

    await expect(restoration).resolves.toBeNull();
    await expect(newLogin).resolves.toBeNull();
    expect(manager.removeUser).toHaveBeenCalledOnce();
    expect(signinRedirect).toHaveBeenCalledOnce();
  });

  it("does not clear a newer login when deferred ID-token verification fails", async () => {
    let rejectVerification!: (cause: Error) => void;
    const verifyIdToken = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectVerification = reject;
        }),
    );
    const signinRedirect = vi.fn<UserManager["signinRedirect"]>();
    const manager = makeManager({ signinRedirect });
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      verifyIdToken,
    });

    const restoration = adapter.getSession();
    await vi.waitFor(() => expect(verifyIdToken).toHaveBeenCalledOnce());
    const newLogin = adapter.signIn("/garage");
    rejectVerification(new Error("stale verifier failure"));

    await expect(restoration).resolves.toBeNull();
    await expect(newLogin).resolves.toBeNull();
    expect(manager.removeUser).toHaveBeenCalledOnce();
    expect(signinRedirect).toHaveBeenCalledOnce();
  });

  it("clears only abandoned OIDC state records before sign-in or logout", async () => {
    const manager = makeManager();
    const signinRedirect = vi.fn<UserManager["signinRedirect"]>();
    Object.assign(manager, { signinRedirect });
    window.sessionStorage.setItem("torque-tend.oidc.state.abandoned", "pkce");
    window.sessionStorage.setItem("another-app.state.pending", "keep");
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      verifyIdToken: vi.fn(async () => {}),
    });

    await adapter.signIn("/garage");

    expect(
      window.sessionStorage.getItem("torque-tend.oidc.state.abandoned"),
    ).toBeNull();
    expect(window.sessionStorage.getItem("another-app.state.pending")).toBe(
      "keep",
    );
    expect(signinRedirect).toHaveBeenCalledOnce();
    await adapter.signOut();
    expect(
      window.sessionStorage.getItem("torque-tend.oidc.state.abandoned"),
    ).toBeNull();
    expect(window.sessionStorage.getItem("another-app.state.pending")).toBe(
      "keep",
    );
  });

  it("uses Cognito's registered logout_uri and clears its browser session first", async () => {
    const navigate = vi.fn();
    const manager = makeManager();
    window.sessionStorage.setItem(
      "torque-tend.oidc-session",
      JSON.stringify({
        subject: "cognito-subject",
        identity: "logout-session",
      }),
    );
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      navigate,
      verifyIdToken: vi.fn(async () => {}),
    });

    await adapter.signOut();

    expect(manager.removeUser).toHaveBeenCalledOnce();
    expect(
      window.sessionStorage.getItem("torque-tend.oidc-session"),
    ).toBeNull();
    const logoutUrl = new URL(navigate.mock.calls[0]![0] as string);
    expect(logoutUrl.pathname).toBe("/logout");
    expect(logoutUrl.searchParams.get("client_id")).toBe("public-client-id");
    expect(logoutUrl.searchParams.get("logout_uri")).toBe(
      "https://app.example.test/login",
    );
    expect(logoutUrl.searchParams.has("post_logout_redirect_uri")).toBe(false);
  });
});

describe("OIDC authorization code flow guarantees", () => {
  it("exchanges a code with the real OIDC client, validates nonce, and restores the protected route", async () => {
    const flow = await createOfflineCodeFlow();

    const session = await flow.restore();

    expect(session).toMatchObject({
      subject: "synthetic-cognito-subject",
      refreshable: false,
    });
    expect(flow.tokenRequests).toHaveLength(1);
    expect(flow.tokenRequests[0]?.get("grant_type")).toBe("authorization_code");
    expect(flow.tokenRequests[0]?.get("code")).toBe("synthetic-code");
    expect(flow.tokenRequests[0]?.get("client_id")).toBe(config.clientId);
    expect(flow.tokenRequests[0]?.get("code_verifier")).toBeTruthy();
    expect(flow.cleanedCallbackUrl).toHaveBeenCalledWith("/auth/callback");
    expect(flow.adapter.consumeReturnTo()).toBe("/garage");
    expect(flow.manager.settings.client_secret).toBeUndefined();
  });

  it("rejects a PKCE verifier mismatch returned by the synthetic token endpoint", async () => {
    const flow = await createOfflineCodeFlow({ tamperCodeVerifier: true });

    await expect(flow.restore()).rejects.toThrow(
      "Sign-in was cancelled or failed. Try again.",
    );

    expect(flow.tokenRequests).toHaveLength(1);
    expect(
      window.sessionStorage.getItem(
        `torque-tend.oidc.state.${flow.authorization.searchParams.get("state")}`,
      ),
    ).toBeNull();
  });

  it("rejects an ID token with a mismatched nonce after code exchange", async () => {
    const flow = await createOfflineCodeFlow({
      tokenNonce: "different-signed-nonce",
    });

    await expect(flow.restore()).rejects.toThrow(
      "Sign-in was cancelled or failed. Try again.",
    );

    expect(flow.tokenRequests).toHaveLength(1);
    expect(
      window.sessionStorage.getItem(
        `torque-tend.oidc.state.${flow.authorization.searchParams.get("state")}`,
      ),
    ).toBeNull();
  });

  it("generates state, nonce, and an S256 PKCE challenge and rejects state mismatch", async () => {
    const client = new OidcClient({
      authority: config.issuer,
      metadata: {
        issuer: config.issuer,
        authorization_endpoint: config.authorizationEndpoint,
        token_endpoint: config.tokenEndpoint,
        end_session_endpoint: config.logoutEndpoint,
      },
      client_id: config.clientId,
      redirect_uri: config.callbackUrl,
      response_type: "code",
      scope: config.scope,
      stateStore: new WebStorageStateStore({
        store: window.sessionStorage,
        prefix: "oidc-test.state.",
      }),
    });
    const request = await client.createSigninRequest({
      state: "/garage",
      nonce: "offline-nonce-value-for-oidc-test",
    });
    const authorizeUrl = new URL(request.url);

    expect(authorizeUrl.searchParams.get("response_type")).toBe("code");
    expect(authorizeUrl.searchParams.get("scope")).toBe(
      "openid torquetend/access",
    );
    expect(authorizeUrl.searchParams.get("state")).toBe(request.state.id);
    expect(authorizeUrl.searchParams.get("nonce")).toBe(request.state.nonce);
    expect(request.state.nonce).toBeTruthy();
    expect(request.state.code_verifier).toBeTruthy();
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizeUrl.searchParams.get("code_challenge")).toBe(
      request.state.code_challenge,
    );
    expect(client.settings.client_secret).toBeUndefined();

    await expect(
      client.processSigninResponse(
        `${config.callbackUrl}?code=synthetic-code&state=not-the-request-state`,
      ),
    ).rejects.toThrow();
    await expect(
      client.processSigninResponse(
        `${config.callbackUrl}?error=access_denied&state=${encodeURIComponent(
          request.state.id,
        )}`,
      ),
    ).rejects.toThrow();
  });

  it("passes the same cryptographic nonce in the authorization request and stored callback state", async () => {
    const signinRedirect = vi
      .fn<UserManager["signinRedirect"]>()
      .mockResolvedValue(undefined);
    const manager = makeManager({ signinRedirect });
    const adapter = new CognitoOidcAuthAdapter(config, {
      manager,
      verifyIdToken: vi.fn(async () => {}),
    });

    await adapter.signIn("/garage");

    const [request] = signinRedirect.mock.calls[0]!;
    const state = request?.state as { returnTo: string; nonce: string };
    expect(state.returnTo).toBe("/garage");
    expect(state.nonce).toBe(request?.nonce);
    expect(state.nonce.length).toBeGreaterThanOrEqual(32);
  });
});
