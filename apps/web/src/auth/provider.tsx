import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  createAuthAdapter,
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
  signIn(email?: string): Promise<void>;
  signOut(): Promise<void>;
};

export const defaultAuthAdapter = createAuthAdapter(import.meta.env);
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

  const expire = useCallback(() => {
    adapter.clearSession();
    setSession(null);
    setStatus("expired");
  }, [adapter]);

  useEffect(() => {
    let wasExpired = false;
    const handleExpired = () => {
      wasExpired = true;
      expire();
    };
    window.addEventListener(expiredEvent, handleExpired);
    adapter
      .getSession()
      .then((current) => {
        setSession(current);
        setStatus(
          wasExpired
            ? "expired"
            : current
              ? "authenticated"
              : "unauthenticated",
        );
      })
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error
            ? cause.message
            : "Unable to restore your session.",
        );
        setStatus("error");
      });
    return () => window.removeEventListener(expiredEvent, handleExpired);
  }, [adapter, expire]);

  useEffect(() => {
    if (!session) return;
    const timeout = window.setTimeout(
      expire,
      Math.max(0, session.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [expire, session]);

  const signIn = useCallback(
    async (email?: string) => {
      setError(null);
      try {
        const signedIn = await adapter.signIn(email);
        if (signedIn) {
          setSession(signedIn);
          setStatus("authenticated");
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Sign-in failed.");
        setStatus("error");
      }
    },
    [adapter],
  );
  const signOut = useCallback(async () => {
    await adapter.signOut();
    setSession(null);
    setStatus("unauthenticated");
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
