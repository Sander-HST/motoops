// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CognitoAuthAdapter,
  createAuthAdapter,
  LocalDevelopmentAuthAdapter,
  sessionKey,
} from "./session";

afterEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/");
});

describe("authentication adapters", () => {
  it("creates and restores a development-only local session", async () => {
    const adapter = new LocalDevelopmentAuthAdapter(
      window.sessionStorage,
      true,
    );
    const session = await adapter.signIn(" Rider@Example.com ");

    expect(session?.user).toEqual({
      id: "local:rider@example.com",
      email: "rider@example.com",
    });
    expect(await adapter.getSession()).toEqual(session);
    await adapter.signOut();
    expect(await adapter.getSession()).toBeNull();
  });

  it("rejects local authentication outside development and validates email", async () => {
    expect(
      () => new LocalDevelopmentAuthAdapter(window.sessionStorage, false),
    ).toThrow("only available in development");
    expect(
      createAuthAdapter({ ...import.meta.env, VITE_AUTH_MODE: "local" }, false)
        .mode,
    ).toBe("unavailable");
    const adapter = new LocalDevelopmentAuthAdapter(
      window.sessionStorage,
      true,
    );
    await expect(adapter.signIn("not-an-email")).rejects.toThrow("valid email");
  });

  it("clears expired sessions and reports the expired state", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    window.sessionStorage.setItem(
      sessionKey,
      JSON.stringify({
        accessToken: "expired-token",
        expiresAt: Date.now() - 1,
        user: { id: "rider" },
      }),
    );

    const adapter = new LocalDevelopmentAuthAdapter(
      window.sessionStorage,
      true,
    );
    expect(await adapter.getSession()).toBeNull();
    expect(window.sessionStorage.getItem(sessionKey)).toBeNull();
    expect(expired).toHaveBeenCalledOnce();
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("exchanges a Cognito authorization code only for the matching PKCE state", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "access",
          id_token: `header.${btoa(JSON.stringify({ sub: "cognito-user", email: "rider@example.com" }))}.signature`,
          expires_in: 3600,
        }),
        { status: 200 },
      ),
    );
    const adapter = new CognitoAuthAdapter(
      {
        domain: "https://auth.example.com",
        clientId: "client",
        redirectUri: `${window.location.origin}/login`,
        logoutUri: window.location.origin,
      },
      window.sessionStorage,
      fetcher,
    );
    window.sessionStorage.setItem("torque-tend.oauth-state", "verified-state");
    window.sessionStorage.setItem(
      "torque-tend.oauth-verifier",
      "pkce-verifier",
    );
    window.history.replaceState(
      {},
      "",
      "/login?code=auth-code&state=verified-state",
    );

    const session = await adapter.getSession();
    const [, options] = fetcher.mock.calls[0]!;
    const requestBody = new URLSearchParams(options?.body as string);

    expect(requestBody.get("code")).toBe("auth-code");
    expect(requestBody.get("code_verifier")).toBe("pkce-verifier");
    expect(session?.user).toEqual({
      id: "cognito-user",
      email: "rider@example.com",
    });
    expect(window.location.search).toBe("");
  });

  it("rejects a Cognito callback with a mismatched OAuth state", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const adapter = new CognitoAuthAdapter(
      {
        domain: "https://auth.example.com",
        clientId: "client",
        redirectUri: `${window.location.origin}/login`,
        logoutUri: window.location.origin,
      },
      window.sessionStorage,
      fetcher,
    );
    window.sessionStorage.setItem("torque-tend.oauth-state", "expected");
    window.sessionStorage.setItem("torque-tend.oauth-verifier", "verifier");
    window.history.replaceState({}, "", "/login?code=auth-code&state=attacker");

    await expect(adapter.getSession()).rejects.toThrow("could not be verified");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
