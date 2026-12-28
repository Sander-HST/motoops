export type AuthSession = {
  accessToken: string;
  expiresAt: number;
  user: {
    id: string;
    email?: string;
  };
};

export type AuthAdapter = {
  readonly mode: "local" | "cognito" | "unavailable";
  getSession(): Promise<AuthSession | null>;
  signIn(email?: string): Promise<AuthSession | void>;
  clearSession(): void;
  signOut(): Promise<void>;
};

export const sessionKey = "torque-tend.session";
const expiredKey = "torque-tend.session-expired";
const stateKey = "torque-tend.oauth-state";
const verifierKey = "torque-tend.oauth-verifier";
const expiredEvent = "torque-tend:session-expired";

function announceExpiredSession() {
  window.dispatchEvent(new Event(expiredEvent));
}

function decodeToken(token: string): Record<string, unknown> {
  const payload = token.split(".")[1];
  if (!payload)
    throw new Error("The identity provider returned an invalid token.");
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = atob(
    normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="),
  );
  const bytes = Uint8Array.from(decoded, (character) =>
    character.charCodeAt(0),
  );
  return JSON.parse(new TextDecoder().decode(bytes));
}

function randomValue() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function createChallenge(verifier: string) {
  const bytes = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function saveSession(storage: Storage, session: AuthSession) {
  storage.removeItem(expiredKey);
  storage.setItem(sessionKey, JSON.stringify(session));
}

function readSession(storage: Storage): AuthSession | null {
  const stored = storage.getItem(sessionKey);
  if (!stored) {
    if (storage.getItem(expiredKey)) {
      storage.removeItem(expiredKey);
      announceExpiredSession();
    }
    return null;
  }

  try {
    const session = JSON.parse(stored) as AuthSession;
    if (
      typeof session.accessToken !== "string" ||
      session.accessToken.length === 0 ||
      typeof session.expiresAt !== "number" ||
      !Number.isFinite(session.expiresAt) ||
      typeof session.user?.id !== "string"
    ) {
      throw new Error("Invalid session");
    }
    if (session.expiresAt <= Date.now()) {
      storage.removeItem(sessionKey);
      storage.setItem(expiredKey, "true");
      announceExpiredSession();
      return null;
    }
    return session;
  } catch {
    storage.removeItem(sessionKey);
    return null;
  }
}

export class LocalDevelopmentAuthAdapter implements AuthAdapter {
  readonly mode = "local";

  constructor(
    private readonly storage: Storage = window.sessionStorage,
    isDevelopment = import.meta.env.DEV,
  ) {
    if (!isDevelopment) {
      throw new Error("Local authentication is only available in development.");
    }
  }

  async getSession() {
    return readSession(this.storage);
  }

  async signIn(email = "") {
    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      throw new Error("Enter a valid email address.");
    }
    const session: AuthSession = {
      accessToken: `local.${btoa(normalizedEmail)}`,
      expiresAt: Date.now() + 60 * 60 * 1000,
      user: { id: `local:${normalizedEmail}`, email: normalizedEmail },
    };
    saveSession(this.storage, session);
    return session;
  }

  async signOut() {
    this.clearSession();
  }

  clearSession() {
    this.storage.removeItem(sessionKey);
    this.storage.removeItem(expiredKey);
  }
}

export type CognitoConfig = {
  domain: string;
  clientId: string;
  redirectUri: string;
  logoutUri: string;
};

export class CognitoAuthAdapter implements AuthAdapter {
  readonly mode = "cognito";
  private readonly domain: URL;
  private readonly callback: URL;
  private readonly logout: URL;

  constructor(
    private readonly config: CognitoConfig,
    private readonly storage: Storage = window.sessionStorage,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.domain = new URL(config.domain);
    this.callback = new URL(config.redirectUri);
    this.logout = new URL(config.logoutUri);
    if (
      this.domain.protocol !== "https:" ||
      this.callback.origin !== window.location.origin ||
      this.logout.origin !== window.location.origin
    ) {
      throw new Error(
        "Cognito auth requires HTTPS and same-origin redirect URLs.",
      );
    }
  }

  async getSession() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    if (code) {
      const state = params.get("state");
      const expectedState = this.storage.getItem(stateKey);
      const verifier = this.storage.getItem(verifierKey);
      this.storage.removeItem(stateKey);
      this.storage.removeItem(verifierKey);
      window.history.replaceState({}, document.title, window.location.pathname);
      if (!state || !expectedState || state !== expectedState || !verifier) {
        throw new Error(
          "The sign-in response could not be verified. Please try again.",
        );
      }
      await this.exchangeCode(code, verifier);
    } else if (params.has("error")) {
      const description = params.get("error_description");
      window.history.replaceState({}, document.title, window.location.pathname);
      throw new Error(description ?? "Sign-in was cancelled.");
    }
    return readSession(this.storage);
  }

  async signIn() {
    const state = randomValue();
    const verifier = randomValue();
    this.storage.setItem(stateKey, state);
    this.storage.setItem(verifierKey, verifier);
    const authorize = new URL("/oauth2/authorize", this.domain);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: this.config.clientId,
      redirect_uri: this.callback.href,
      scope: "openid email",
      state,
      code_challenge_method: "S256",
      code_challenge: await createChallenge(verifier),
    }).toString();
    window.location.assign(authorize.href);
  }

  async signOut() {
    this.clearSession();
    const logout = new URL("/logout", this.domain);
    logout.search = new URLSearchParams({
      client_id: this.config.clientId,
      logout_uri: this.logout.href,
    }).toString();
    window.location.assign(logout.href);
  }

  clearSession() {
    this.storage.removeItem(sessionKey);
    this.storage.removeItem(expiredKey);
  }

  private async exchangeCode(code: string, verifier: string) {
    const response = await this.fetcher(new URL("/oauth2/token", this.domain), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: this.config.clientId,
        code,
        redirect_uri: this.callback.href,
        code_verifier: verifier,
      }),
    });
    if (!response.ok) throw new Error("Sign-in failed. Please try again.");
    const tokens = (await response.json()) as {
      access_token?: string;
      id_token?: string;
      expires_in?: number;
    };
    if (!tokens.access_token || !tokens.id_token || !tokens.expires_in) {
      throw new Error("The identity provider returned an incomplete session.");
    }
    const claims = decodeToken(tokens.id_token);
    if (typeof claims.sub !== "string") {
      throw new Error("The identity provider returned an invalid identity.");
    }
    saveSession(this.storage, {
      accessToken: tokens.access_token,
      expiresAt: Date.now() + tokens.expires_in * 1000,
      user: {
        id: claims.sub,
        ...(typeof claims.email === "string" ? { email: claims.email } : {}),
      },
    });
  }
}

class UnavailableAuthAdapter implements AuthAdapter {
  readonly mode = "unavailable";

  constructor(private readonly message: string) {}

  async getSession(): Promise<null> {
    throw new Error(this.message);
  }

  async signIn(): Promise<void> {
    throw new Error(this.message);
  }

  clearSession() {}

  async signOut() {}
}

export function createAuthAdapter(
  env: ImportMetaEnv,
  isDevelopment = import.meta.env.DEV,
): AuthAdapter {
  try {
    const mode = env.VITE_AUTH_MODE ?? "cognito";
    if (mode === "local") {
      return new LocalDevelopmentAuthAdapter(
        window.sessionStorage,
        isDevelopment,
      );
    }
    if (mode !== "cognito")
      throw new Error("VITE_AUTH_MODE must be 'local' or 'cognito'.");

    const {
      VITE_COGNITO_DOMAIN,
      VITE_COGNITO_CLIENT_ID,
      VITE_COGNITO_REDIRECT_URI,
      VITE_COGNITO_LOGOUT_URI,
    } = env;
    if (
      !VITE_COGNITO_DOMAIN ||
      !VITE_COGNITO_CLIENT_ID ||
      !VITE_COGNITO_REDIRECT_URI ||
      !VITE_COGNITO_LOGOUT_URI
    ) {
      throw new Error(
        "Cognito auth requires domain, client ID, redirect URI, and logout URI.",
      );
    }
    return new CognitoAuthAdapter({
      domain: VITE_COGNITO_DOMAIN,
      clientId: VITE_COGNITO_CLIENT_ID,
      redirectUri: VITE_COGNITO_REDIRECT_URI,
      logoutUri: VITE_COGNITO_LOGOUT_URI,
    });
  } catch (cause) {
    return new UnavailableAuthAdapter(
      cause instanceof Error
        ? cause.message
        : "Authentication is not configured.",
    );
  }
}

export { expiredEvent };
