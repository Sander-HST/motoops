import { DevelopmentMockAuthAdapter } from "./development-auth";
import { readPublicOidcConfig, type PublicAuthEnvironment } from "./config";
import { CognitoOidcAuthAdapter } from "./oidc-auth";
export { expiredEvent, sessionKey } from "./session-constants";

export type AuthSession = {
  subject: string;
  expiresAt: number;
  sessionId: string;
  refreshable?: boolean;
};

export type AuthRequestContext = {
  headers: Record<string, string>;
  identity: string | null;
};

export type AuthAdapter = {
  readonly mode: "mock" | "oidc" | "unavailable";
  getSession(): Promise<AuthSession | null>;
  getRequestContext(): Promise<AuthRequestContext>;
  requestHeaders(): Promise<Record<string, string>>;
  signIn(input?: string): Promise<AuthSession | null>;
  signOut(): Promise<void>;
  clearSession(): Promise<void>;
  consumeReturnTo(): string;
};

class UnavailableAuthAdapter implements AuthAdapter {
  readonly mode = "unavailable";

  constructor(private readonly message: string) {}

  async getSession(): Promise<null> {
    throw new Error(this.message);
  }

  async getRequestContext(): Promise<AuthRequestContext> {
    return { headers: {}, identity: null };
  }

  async requestHeaders(): Promise<Record<string, string>> {
    return {};
  }

  async signIn(): Promise<null> {
    throw new Error(this.message);
  }

  async signOut() {}

  async clearSession() {}

  consumeReturnTo() {
    return "/";
  }
}

export function createAuthAdapter(
  env: ImportMetaEnv | PublicAuthEnvironment,
  isDevelopment = import.meta.env.DEV,
): AuthAdapter {
  if (import.meta.env.DEV && isDevelopment && env.VITE_AUTH_MODE === "mock") {
    return new DevelopmentMockAuthAdapter(window.sessionStorage, true);
  }
  if (env.VITE_AUTH_MODE === "oidc") {
    try {
      return new CognitoOidcAuthAdapter(
        readPublicOidcConfig(env, window.location.origin),
      );
    } catch {
      return new UnavailableAuthAdapter(
        "Production sign-in configuration is missing or invalid.",
      );
    }
  }
  if (env.VITE_AUTH_MODE === "mock") {
    return new UnavailableAuthAdapter(
      "Development mock authentication cannot be enabled in a production build.",
    );
  }
  return new UnavailableAuthAdapter(
    "Production sign-in configuration is missing or invalid.",
  );
}

export const defaultAuthAdapter = createAuthAdapter(import.meta.env);
