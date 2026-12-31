import { UserManager, WebStorageStateStore, type User } from "oidc-client-ts";
import { safeReturnTo, type PublicOidcConfig } from "./config";
import { createIdTokenVerifier, type IdTokenVerifier } from "./id-token";
import type { AuthAdapter, AuthRequestContext, AuthSession } from "./session";
import { expiredEvent } from "./session-constants";

const sessionIdentityKey = "torque-tend.oidc-session";
const returnToKey = "torque-tend.oidc-return-to";
const oidcStatePrefix = "torque-tend.oidc.state.";
const renewBeforeMilliseconds = 60_000;

function randomSessionId(): string {
  return crypto.randomUUID();
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function announceExpired(identity?: string) {
  window.dispatchEvent(new CustomEvent(expiredEvent, { detail: { identity } }));
}

function makeUserManager(config: PublicOidcConfig): UserManager {
  const store = (prefix: string) =>
    new WebStorageStateStore({ store: window.sessionStorage, prefix });
  return new UserManager({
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
    userStore: store("torque-tend.oidc.user."),
    stateStore: store("torque-tend.oidc.state."),
  });
}

export class CognitoOidcAuthAdapter implements AuthAdapter {
  readonly mode = "oidc" as const;
  private readonly manager: UserManager;
  private readonly storage: Storage;
  private readonly currentUrl: () => string;
  private readonly replaceUrl: (url: string) => void;
  private readonly navigate: (url: string) => void;
  private readonly verifyIdToken: IdTokenVerifier;
  private restorePromise: Promise<AuthSession | null> | null = null;
  private managerQueue: Promise<void> = Promise.resolve();
  private currentIdentity: string | null = null;
  private currentUser: User | null = null;
  private revision = 0;

  constructor(
    private readonly config: PublicOidcConfig,
    options: {
      manager?: UserManager;
      storage?: Storage;
      currentUrl?: () => string;
      replaceUrl?: (url: string) => void;
      navigate?: (url: string) => void;
      verifyIdToken?: IdTokenVerifier;
    } = {},
  ) {
    this.storage = options.storage ?? window.sessionStorage;
    this.manager = options.manager ?? makeUserManager(config);
    this.currentUrl = options.currentUrl ?? (() => window.location.href);
    this.replaceUrl =
      options.replaceUrl ??
      ((url) => window.history.replaceState(window.history.state, "", url));
    this.navigate = options.navigate ?? ((url) => window.location.assign(url));
    this.verifyIdToken =
      options.verifyIdToken ??
      createIdTokenVerifier(config.issuer, config.clientId);
  }

  getSession(): Promise<AuthSession | null> {
    if (this.restorePromise) return this.restorePromise;
    const pending = this.restoreSession();
    const shared = pending.finally(() => {
      if (this.restorePromise === shared) this.restorePromise = null;
    });
    this.restorePromise = shared;
    return shared;
  }

  async getRequestContext(): Promise<AuthRequestContext> {
    const session = await this.getSession();
    if (!session) return { identity: null, headers: {} };

    const user = this.currentUser;
    if (
      !user ||
      session.sessionId !== this.currentIdentity ||
      session.subject !== user.profile.sub ||
      !this.hasValidUser(user)
    ) {
      return { identity: null, headers: {} };
    }
    return {
      identity: session.sessionId,
      headers: { authorization: "Bearer " + user.access_token },
    };
  }

  async requestHeaders(): Promise<Record<string, string>> {
    return (await this.getRequestContext()).headers;
  }

  async signIn(returnTo?: string): Promise<AuthSession | null> {
    await this.clearSession();
    const nonce = randomNonce();
    await this.withManagerQueue(() =>
      this.manager.signinRedirect({
        state: {
          returnTo: safeReturnTo(returnTo, window.location.origin),
          nonce,
        },
        nonce,
      }),
    );
    return null;
  }

  consumeReturnTo(): string {
    const target = this.storage.getItem(returnToKey);
    this.storage.removeItem(returnToKey);
    return safeReturnTo(target, window.location.origin);
  }

  async signOut(): Promise<void> {
    await this.clearSession();
    const logout = new URL(this.config.logoutEndpoint);
    logout.searchParams.set("client_id", this.config.clientId);
    logout.searchParams.set("logout_uri", this.config.logoutUrl);
    this.navigate(logout.href);
  }

  async clearSession(): Promise<void> {
    this.revision += 1;
    this.currentIdentity = null;
    this.currentUser = null;
    this.storage.removeItem(sessionIdentityKey);
    this.storage.removeItem(returnToKey);
    await this.withManagerQueue(async () => {
      await this.manager.removeUser();
      this.clearPendingStateRecords();
    });
  }

  private async restoreSession(): Promise<AuthSession | null> {
    const revision = this.revision;
    const href = this.currentUrl();
    const callback = this.callbackUrl(href);
    if (callback) {
      this.replaceUrl(callback.cleanUrl);
      try {
        if (!callback.hasResponse) {
          throw new Error("Missing authorization response.");
        }
        const user = await this.withManagerQueue(() =>
          this.manager.signinRedirectCallback(callback.originalUrl),
        );
        const state = this.callbackState(user.state)!;
        await this.verifyIdToken(
          user.id_token!,
          user.profile.sub,
          state.nonce,
          true,
        );
        if (revision !== this.revision) return null;
        const target = safeReturnTo(state.returnTo, window.location.origin);
        this.storage.setItem(returnToKey, target);
        return this.toSession(user, true, revision);
      } catch {
        if (revision !== this.revision) return null;
        await this.clearSession();
        throw new Error("Sign-in was cancelled or failed. Try again.");
      }
    }

    const user = await this.withManagerQueue(() => this.manager.getUser());
    return this.toSession(user, false, revision);
  }

  private callbackUrl(
    href: string,
  ): { originalUrl: string; cleanUrl: string; hasResponse: boolean } | null {
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    const callback = new URL(this.config.callbackUrl);
    if (url.origin !== callback.origin || url.pathname !== callback.pathname) {
      return null;
    }
    return {
      originalUrl: url.href,
      cleanUrl: `${callback.pathname}`,
      hasResponse:
        url.searchParams.has("code") || url.searchParams.has("error"),
    };
  }

  private async toSession(
    initialUser: User | null,
    rotateIdentity: boolean,
    revision: number,
  ): Promise<AuthSession | null> {
    if (revision !== this.revision) return null;
    if (!initialUser) {
      this.currentIdentity = null;
      this.currentUser = null;
      this.storage.removeItem(sessionIdentityKey);
      return null;
    }

    let user = initialUser;
    if (!this.hasValidUser(user)) {
      await this.expireUser(user.profile?.sub, revision);
      return null;
    }

    const expiresAt = user.expires_at! * 1000;
    if (
      expiresAt <= Date.now() + renewBeforeMilliseconds &&
      user.refresh_token
    ) {
      let refreshed: User | null;
      try {
        refreshed = await this.withManagerQueue(() =>
          this.manager.signinSilent(),
        );
      } catch {
        if (revision !== this.revision) return null;
        await this.expireUser(user.profile.sub, revision);
        return null;
      }
      if (revision !== this.revision) return null;
      if (!refreshed || !this.hasValidUser(refreshed)) {
        await this.expireUser(user.profile.sub, revision);
        return null;
      }
      user = refreshed;
    } else if (expiresAt <= Date.now()) {
      await this.expireUser(user.profile.sub, revision);
      return null;
    }

    const subject = user.profile.sub;
    const stateNonce = this.callbackState(user.state, false)?.nonce;
    try {
      await this.verifyIdToken(user.id_token!, subject, stateNonce, false);
    } catch {
      if (revision !== this.revision) return null;
      await this.expireUser(subject, revision);
      return null;
    }
    if (revision !== this.revision) return null;
    const sessionId = this.readSessionIdentity(subject, rotateIdentity);
    this.currentIdentity = sessionId;
    this.currentUser = user;
    return {
      subject,
      expiresAt: user.expires_at! * 1000,
      sessionId,
      refreshable: Boolean(user.refresh_token),
    };
  }

  private hasValidUser(user: User): boolean {
    const scopes = new Set((user.scope ?? "").split(/\s+/));
    return Boolean(
      typeof user.profile?.sub === "string" &&
      user.profile.sub.length > 0 &&
      typeof user.access_token === "string" &&
      user.access_token.length > 0 &&
      typeof user.id_token === "string" &&
      user.id_token.length > 0 &&
      user.token_type?.toLowerCase() === "bearer" &&
      Number.isFinite(user.expires_at) &&
      user.expires_at! > 0 &&
      scopes.has("torquetend/access"),
    );
  }

  private callbackState(
    value: unknown,
    required = true,
  ): { returnTo: unknown; nonce: string } | null {
    if (
      typeof value === "object" &&
      value !== null &&
      "nonce" in value &&
      typeof value.nonce === "string" &&
      value.nonce.length >= 32
    ) {
      return {
        returnTo: "returnTo" in value ? value.returnTo : "/",
        nonce: value.nonce,
      };
    }
    if (required) throw new Error("Invalid OIDC callback state.");
    return null;
  }

  private readSessionIdentity(subject: string, rotate: boolean): string {
    if (!rotate) {
      try {
        const current = JSON.parse(
          this.storage.getItem(sessionIdentityKey) ?? "null",
        ) as { subject?: unknown; identity?: unknown } | null;
        if (
          current &&
          current.subject === subject &&
          typeof current.identity === "string" &&
          current.identity.length > 0
        ) {
          return current.identity;
        }
      } catch {
        this.storage.removeItem(sessionIdentityKey);
      }
    }

    const identity = randomSessionId();
    this.storage.setItem(
      sessionIdentityKey,
      JSON.stringify({ subject, identity }),
    );
    return identity;
  }

  private async expireUser(
    subject: string | undefined,
    expectedRevision: number,
  ): Promise<void> {
    if (expectedRevision !== this.revision) return;
    const identity = this.currentIdentity ?? this.identityForSubject(subject);
    this.revision += 1;
    this.currentIdentity = null;
    this.currentUser = null;
    this.storage.removeItem(sessionIdentityKey);
    await this.withManagerQueue(async () => {
      await this.manager.removeUser();
      this.clearPendingStateRecords();
    });
    announceExpired(identity);
  }

  private clearPendingStateRecords(): void {
    for (let index = this.storage.length - 1; index >= 0; index -= 1) {
      const key = this.storage.key(index);
      if (key?.startsWith(oidcStatePrefix)) this.storage.removeItem(key);
    }
  }

  private withManagerQueue<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.managerQueue.then(operation, operation);
    this.managerQueue = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  private identityForSubject(subject?: string): string | undefined {
    try {
      const current = JSON.parse(
        this.storage.getItem(sessionIdentityKey) ?? "null",
      ) as { subject?: unknown; identity?: unknown } | null;
      return current &&
        current.subject === subject &&
        typeof current.identity === "string"
        ? current.identity
        : undefined;
    } catch {
      return undefined;
    }
  }
}
