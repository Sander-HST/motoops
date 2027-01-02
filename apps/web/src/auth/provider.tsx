import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  defaultAuthAdapter,
  expiredEvent,
  type AuthAdapter,
  type AuthSession,
} from "./session";

export type AuthStatus =
  "loading" | "authenticated" | "unauthenticated" | "expired" | "error";

type AuthContextValue = {
  adapter: AuthAdapter;
  status: AuthStatus;
  session: AuthSession | null;
  error: string | null;
  signIn(input?: string): Promise<void>;
  signOut(): Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  adapter = defaultAuthAdapter,
  children,
}: {
  adapter?: AuthAdapter;
  children: ReactNode;
}) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [session, setSession] = useState<AuthSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sessionRef = useRef<AuthSession | null>(null);
  const operationRef = useRef(0);

  const expire = useCallback(() => {
    const identity = sessionRef.current?.sessionId;
    if (!identity) return;
    operationRef.current += 1;
    sessionRef.current = null;
    void adapter.clearSession();
    setSession(null);
    setStatus("expired");
  }, [adapter]);

  useEffect(() => {
    let wasExpired = false;
    let active = true;
    const operation = operationRef.current;
    const handleExpired = (event: Event) => {
      const identity = (event as CustomEvent<{ identity?: string }>).detail
        ?.identity;
      if (identity && sessionRef.current) {
        if (identity !== sessionRef.current.sessionId) return;
        expire();
        return;
      }
      if (sessionRef.current) return;
      wasExpired = true;
    };
    window.addEventListener(expiredEvent, handleExpired);
    adapter
      .getSession()
      .then((current) => {
        if (!active || operationRef.current !== operation) return;
        sessionRef.current = current;
        setSession(current);
        setStatus((previous) =>
          wasExpired || (!current && previous === "expired")
            ? "expired"
            : current
              ? "authenticated"
              : "unauthenticated",
        );
      })
      .catch((cause: unknown) => {
        if (!active || operationRef.current !== operation) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "Unable to restore your session.",
        );
        setStatus("error");
      });
    return () => {
      active = false;
      window.removeEventListener(expiredEvent, handleExpired);
    };
  }, [adapter, expire]);

  useEffect(() => {
    if (!session) return;
    const operation = operationRef.current;
    const renewEarly =
      adapter.mode === "oidc" && session.refreshable ? 60_000 : 0;
    const timeout = window.setTimeout(
      () => {
        void adapter
          .getSession()
          .then((current) => {
            if (operationRef.current !== operation) return;
            if (current) {
              sessionRef.current = current;
              setSession(current);
              setStatus("authenticated");
              return;
            }
            expire();
          })
          .catch(() => {
            if (operationRef.current !== operation) return;
            expire();
          });
      },
      Math.max(0, session.expiresAt - Date.now() - renewEarly),
    );
    return () => window.clearTimeout(timeout);
  }, [adapter, expire, session]);

  const signIn = useCallback(
    async (input?: string) => {
      const operation = ++operationRef.current;
      setError(null);
      try {
        const signedIn = await adapter.signIn(input);
        if (!signedIn) return;
        if (operationRef.current !== operation) return;
        sessionRef.current = signedIn;
        setSession(signedIn);
        setStatus("authenticated");
      } catch (cause) {
        if (operationRef.current !== operation) return;
        setError(cause instanceof Error ? cause.message : "Sign-in failed.");
        setStatus("error");
      }
    },
    [adapter],
  );
  const signOut = useCallback(async () => {
    operationRef.current += 1;
    sessionRef.current = null;
    setSession(null);
    setStatus("unauthenticated");
    setError(null);
    await adapter.signOut();
  }, [adapter]);

  const value = useMemo(
    () => ({ adapter, status, session, error, signIn, signOut }),
    [adapter, status, session, error, signIn, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error("useAuth must be used within AuthProvider.");
  return auth;
}
