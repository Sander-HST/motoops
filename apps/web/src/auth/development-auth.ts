import type { AuthAdapter, AuthRequestContext, AuthSession } from "./session";
import { expiredEvent, sessionKey } from "./session-constants";

const expiredKey = "torque-tend.session-expired";
const subjectPattern = /^[a-zA-Z0-9_-]{1,64}$/;

function newSessionId(): string {
  return crypto.randomUUID();
}

function announceExpired(identity?: string) {
  window.dispatchEvent(new CustomEvent(expiredEvent, { detail: { identity } }));
}

function readSession(storage: Storage): AuthSession | null {
  const stored = storage.getItem(sessionKey);
  if (!stored) {
    if (storage.getItem(expiredKey)) announceExpired();
    return null;
  }

  try {
    const session = JSON.parse(stored) as Partial<AuthSession>;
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
      announceExpired(session.sessionId);
      return null;
    }

    const restored = {
      subject: session.subject,
      expiresAt: session.expiresAt,
      sessionId:
        typeof session.sessionId === "string"
          ? session.sessionId
          : newSessionId(),
      refreshable: false,
    };
    if (!session.sessionId) {
      storage.setItem(sessionKey, JSON.stringify(restored));
    }
    return restored;
  } catch {
    storage.removeItem(sessionKey);
    return null;
  }
}

export class DevelopmentMockAuthAdapter implements AuthAdapter {
  readonly mode = "mock" as const;

  constructor(
    private readonly storage: Storage = window.sessionStorage,
    isDevelopment = import.meta.env.DEV,
  ) {
    if (!import.meta.env.DEV || !isDevelopment) {
      throw new Error("Mock authentication is only available in development.");
    }
  }

  async getSession() {
    return readSession(this.storage);
  }

  async getRequestContext(): Promise<AuthRequestContext> {
    const session = await this.getSession();
    return {
      identity: session?.sessionId ?? null,
      headers: session ? { "x-dev-user": session.subject } : {},
    };
  }

  async requestHeaders(): Promise<Record<string, string>> {
    return (await this.getRequestContext()).headers;
  }

  async signIn(subject?: string) {
    const normalized = subject?.trim() ?? "";
    if (!subjectPattern.test(normalized)) {
      throw new Error("Use 1–64 letters, numbers, underscores, or hyphens.");
    }
    const session = {
      subject: normalized,
      expiresAt: Date.now() + 60 * 60 * 1000,
      sessionId: newSessionId(),
      refreshable: false,
    };
    this.storage.removeItem(expiredKey);
    this.storage.setItem(sessionKey, JSON.stringify(session));
    return session;
  }

  consumeReturnTo(): string {
    return "/";
  }

  async signOut() {
    await this.clearSession();
  }

  async clearSession() {
    this.storage.removeItem(sessionKey);
    this.storage.removeItem(expiredKey);
  }
}
