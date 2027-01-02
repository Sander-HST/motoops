import { useEffect } from "react";
import {
  Link,
  Outlet,
  createRootRoute,
  createRoute,
  redirect,
  createRouter,
  Navigate,
} from "@tanstack/react-router";
import { ErrorState, LoadingState } from "./components/states";
import { LoginPage } from "./auth/login";
import { useAuth } from "./auth/provider";
import { defaultAuthAdapter } from "./auth/session";
import { safeReturnTo } from "./auth/config";
import { Garage } from "./garage";

const navigation = [
  { to: "/", label: "Overview" },
  { to: "/garage", label: "My garage" },
  { to: "/maintenance", label: "Maintenance" },
] as const;

function Shell() {
  const { session, signOut, status } = useAuth();
  return (
    <div className="min-h-screen bg-[#f4f6f1] text-[#172720]">
      <a
        href="#main-content"
        className="sr-only z-50 rounded bg-white p-3 text-[#172720] focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to content
      </a>
      <header className="bg-[#172720] text-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-5 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <Link
            to="/"
            className="inline-flex w-fit items-center gap-3 rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
          >
            <span
              aria-hidden="true"
              className="grid size-10 place-items-center rounded-lg bg-[#d56c34] text-xl font-black"
            >
              T
            </span>
            <span>
              <span className="block text-lg font-bold leading-tight">
                TorqueTend
              </span>
              <span className="block text-xs text-[#b8cbbd]">
                Your motorcycle workshop
              </span>
            </span>
          </Link>
          <nav aria-label="Main navigation">
            <ul className="flex flex-wrap gap-1">
              {navigation.map(({ to, label }) => (
                <li key={to}>
                  <Link
                    to={to}
                    activeOptions={{ exact: true }}
                    activeProps={{
                      "aria-current": "page",
                      className: "bg-[#375044] text-white",
                    }}
                    inactiveProps={{
                      className:
                        "text-[#d4dfd6] hover:bg-[#2b4034] hover:text-white",
                    }}
                    className="block rounded-md px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                  >
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {status === "authenticated" && (
            <div className="flex items-center gap-3 text-sm">
              <span className="text-[#d4dfd6]">{session?.subject}</span>
              <button
                type="button"
                className="rounded px-3 py-2 font-semibold text-white hover:bg-[#2b4034] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                onClick={() => void signOut()}
              >
                Sign out
              </button>
            </div>
          )}
        </div>
      </header>
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-6xl px-5 py-10 outline-none sm:px-8 sm:py-14"
      >
        <Outlet />
      </main>
      <footer className="mx-auto max-w-6xl px-5 pb-8 text-sm text-[#66766b] sm:px-8">
        TorqueTend · Built for the road ahead
      </footer>
    </div>
  );
}

function Overview() {
  return (
    <>
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#a64c21]">
        Your workshop
      </p>
      <h1 className="mt-3 text-4xl font-bold tracking-tight sm:text-5xl">
        Ready for the road.
      </h1>
      <p className="mt-4 max-w-2xl text-lg leading-relaxed text-[#526257]">
        A home for your motorcycles and the work that keeps them moving.
      </p>
      <div className="mt-10 grid gap-5 md:grid-cols-2">
        <section className="rounded-xl border border-[#d6dfd7] bg-white p-7">
          <p className="text-xs font-bold uppercase tracking-widest text-[#a64c21]">
            01 / Your bikes
          </p>
          <h2 className="mt-4 text-2xl font-bold">My garage</h2>
          <p className="mt-3 leading-relaxed text-[#526257]">
            See the motorcycles in your private garage.
          </p>
          <Link
            to="/garage"
            className="mt-6 inline-block rounded text-sm font-bold text-[#a64c21] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            Explore your garage →
          </Link>
        </section>
        <section className="rounded-xl border border-[#d6dfd7] bg-white p-7">
          <p className="text-xs font-bold uppercase tracking-widest text-[#a64c21]">
            02 / Keep moving
          </p>
          <h2 className="mt-4 text-2xl font-bold">Maintenance</h2>
          <p className="mt-3 leading-relaxed text-[#526257]">
            Make space for the next service. Maintenance features are coming
            soon.
          </p>
          <Link
            to="/maintenance"
            className="mt-6 inline-block rounded text-sm font-bold text-[#a64c21] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
          >
            Explore maintenance →
          </Link>
        </section>
      </div>
    </>
  );
}

function Placeholder({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <section>
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#a64c21]">
        Your workshop
      </p>
      <h1 className="mt-3 text-4xl font-bold tracking-tight">{title}</h1>
      <div className="mt-8 rounded-xl border border-[#d6dfd7] bg-white p-8">
        <h2 className="text-xl font-bold">Coming soon</h2>
        <p className="mt-2 text-[#526257]">{description}</p>
        <Link
          to="/"
          className="mt-6 inline-block rounded text-sm font-bold text-[#a64c21] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          Back to overview
        </Link>
      </div>
    </section>
  );
}

function AuthCallbackPage() {
  const { adapter, status, error } = useAuth();

  useEffect(() => {
    if (status !== "authenticated") return;
    window.location.replace(adapter.consumeReturnTo());
  }, [adapter, status]);

  if (status === "loading" || status === "authenticated") {
    return <LoadingState />;
  }
  return (
    <section>
      <h1 className="text-3xl font-bold">Sign-in could not be completed</h1>
      <p role="alert" className="mt-4 text-[#7b3518]">
        {error || "Sign-in was cancelled or failed. Try again."}
      </p>
      <Link
        to="/login"
        className="mt-6 inline-block rounded text-sm font-bold text-[#a64c21] underline underline-offset-4"
      >
        Return to sign in
      </Link>
    </section>
  );
}

const rootRoute = createRootRoute({
  component: Shell,
  pendingComponent: LoadingState,
  errorComponent: ({ reset }) => <ErrorState retry={reset} />,
  notFoundComponent: () => (
    <Placeholder
      title="Page not found"
      description="This page doesn't exist."
    />
  ),
});
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "authenticated",
  beforeLoad: async () => {
    if (defaultAuthAdapter.mode === "unavailable") {
      throw redirect({ to: "/login" });
    }
    if (!(await defaultAuthAdapter.getSession())) {
      if (defaultAuthAdapter.mode === "oidc") {
        const returnTo = safeReturnTo(
          `${window.location.pathname}${window.location.search}${window.location.hash}`,
          window.location.origin,
        );
        window.sessionStorage.setItem("torque-tend.oidc-return-to", returnTo);
      }
      throw redirect({ to: "/login" });
    }
  },
  component: function AuthenticatedOutlet() {
    const { status, error } = useAuth();
    if (status === "loading") return <LoadingState />;
    if (status === "expired" || status === "unauthenticated") {
      return <Navigate to="/login" />;
    }
    if (status === "error") {
      return <ErrorState retry={() => window.location.reload()} />;
    }
    if (error) return <ErrorState retry={() => window.location.reload()} />;
    return <Outlet />;
  },
});
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});
const authCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/callback",
  component: AuthCallbackPage,
});
const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: Overview,
});
const garageRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/garage",
  component: Garage,
});
const maintenanceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/maintenance",
  component: () => (
    <Placeholder
      title="Maintenance"
      description="Maintenance features are not available yet."
    />
  ),
});

export const routeTree = rootRoute.addChildren([
  loginRoute,
  authCallbackRoute,
  appRoute.addChildren([indexRoute, garageRoute, maintenanceRoute]),
]);
export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
