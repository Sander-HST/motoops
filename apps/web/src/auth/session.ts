export type AuthSession = {
  subject: string;
  expiresAt: number;
};

export type AuthAdapter = {
  readonly mode: "mock" | "unavailable";
  getSession(): Promise<AuthSession | null>;
  requestHeaders(): Promise<Record<string, string>>;
  signIn(subject: string): Promise<AuthSession>;
  signOut(): Promise<void>;
  clearSession(): void;
};

export const sessionKey = "torque-tend.session";
const expiredKey = "torque-tend.session-expired";
export const expiredEvent = "torque-tend:session-expired";
const subjectPattern = /^[a-zA-Z0-9_-]{1,64}$/;

function announceExpiredSession() {
  window.dispatchEvent(new Event(expiredEvent));
}

function readSession(storage: Storage): AuthSession | null {
  const stored = storage.getItem(sessionKey);
  if (!stored) {
    if (storage.getItem(expiredKey)) announceExpiredSession();
    return null;
  }

  try {
    const session = JSON.parse(stored) as AuthSession;
    if (
      typeof session.subject !== "string" ||
      !subjectPattern.test(session.subject) ||
      typeof session.expiresAt !== "number" ||
      !Number.isFinite(session.expiresAt)
    ) {
      throw new Error("Invalid development session");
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

export class DevelopmentMockAuthAdapter implements AuthAdapter {
  readonly mode = "mock";

  constructor(
    private readonly storage: Storage = window.sessionStorage,
    isDevelopment = import.meta.env.DEV,
  ) {
    if (!isDevelopment) {
      throw new Error("Mock authentication is only available in development.");
    }
  }

  async getSession() {
    return readSession(this.storage);
  }

  async requestHeaders(): Promise<Record<string, string>> {
    const session = await this.getSession();
    return session ? { "x-dev-user": session.subject } : {};
  }

  async signIn(subject: string) {
    const normalized = subject.trim();
    if (!subjectPattern.test(normalized)) {
      throw new Error("Use 1–64 letters, numbers, underscores, or hyphens.");
    }
    const session = {
      subject: normalized,
      expiresAt: Date.now() + 60 * 60 * 1000,
    };
    this.storage.removeItem(expiredKey);
    this.storage.setItem(sessionKey, JSON.stringify(session));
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

class UnavailableAuthAdapter implements AuthAdapter {
  readonly mode = "unavailable";

  constructor(private readonly message: string) {}

  async getSession(): Promise<null> {
    throw new Error(this.message);
  }

  async requestHeaders(): Promise<Record<string, string>> {
    return {};
  }

  async signIn(): Promise<AuthSession> {
    throw new Error(this.message);
  }

  async signOut() {}

  clearSession() {}
}

export function createAuthAdapter(
  env: ImportMetaEnv,
  isDevelopment = import.meta.env.DEV,
): AuthAdapter {
  if (env.VITE_AUTH_MODE !== "mock") {
    return new UnavailableAuthAdapter(
      "Production authentication is not implemented. Configure a supported identity provider.",
    );
  }
  if (!isDevelopment) {
    return new UnavailableAuthAdapter(
      "Development mock authentication cannot be enabled in a production build.",
    );
  }
  return new DevelopmentMockAuthAdapter(window.sessionStorage, true);
}

export const defaultAuthAdapter = createAuthAdapter(import.meta.env);
