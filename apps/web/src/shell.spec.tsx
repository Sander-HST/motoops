// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ErrorState, LoadingState } from "./components/states";
import { AuthProvider } from "./auth/provider";
import {
  createAuthAdapter,
  defaultAuthAdapter,
  sessionKey,
} from "./auth/session";
import { routeTree } from "./router";

beforeAll(() => {
  window.scrollTo = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderRoute(
  path: string,
  authenticated = true,
  adapter = defaultAuthAdapter,
) {
  if (adapter.mode === "mock") {
    if (authenticated) {
      await adapter.signIn("rider");
    } else {
      await adapter.signOut();
    }
  }
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <AuthProvider adapter={adapter}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return router;
}

describe("application shell", () => {
  it("provides accessible navigation and navigates to a placeholder", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ data: { motorcyclesList: [] } })),
        ),
    );
    await renderRoute("/");
    expect(
      await screen.findByRole("heading", { name: "Ready for the road." }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Skip to content" })
        .getAttribute("href"),
    ).toBe("#main-content");
    const navigation = screen.getByRole("navigation", {
      name: "Main navigation",
    });
    const garage = navigation.querySelector('a[href="/garage"]');
    expect(garage).toBeTruthy();
    fireEvent.click(garage!);
    expect(
      await screen.findByRole("heading", { name: "My garage", level: 1 }),
    ).toBeTruthy();
    expect(garage!.getAttribute("aria-current")).toBe("page");
    expect(
      await screen.findByText(
        "No motorcycles yet. Your garage is ready when you are.",
      ),
    ).toBeTruthy();
  });

  it("handles unknown routes without leaving the shell", async () => {
    await renderRoute("/missing");
    expect(
      await screen.findByRole("heading", { name: "Page not found" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("navigation", { name: "Main navigation" }),
    ).toBeTruthy();
  });

  it("exposes loading and retryable error states", () => {
    const retry = vi.fn();
    const { unmount } = render(<LoadingState />);
    expect(screen.getByRole("status").textContent).toContain("Loading");
    unmount();
    render(<ErrorState retry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain(
      "Something went wrong",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("redirects protected pages to login and signs in a local mock user", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(JSON.stringify({ data: { motorcyclesList: [] } })),
        ),
    );
    await renderRoute("/garage", false);
    expect(
      await screen.findByRole("heading", { name: "Sign in" }),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Development user"), {
      target: { value: "rider" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with local mock user" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Ready for the road." }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "My garage" }));
    expect(
      await screen.findByText(
        "No motorcycles yet. Your garage is ready when you are.",
      ),
    ).toBeTruthy();
  });

  it("fails closed when a production build requests mock authentication", async () => {
    const adapter = createAuthAdapter(
      { ...import.meta.env, VITE_AUTH_MODE: "mock" },
      false,
    );
    await renderRoute("/login", false, adapter);
    const alerts = await screen.findAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toContain(
      "cannot be enabled in a production build",
    );
    expect(screen.queryByLabelText("Development user")).toBeNull();
  });

  it("explains an expired session even when routing checks it before the auth provider", async () => {
    window.sessionStorage.setItem(
      sessionKey,
      JSON.stringify({
        subject: "synthetic-rider",
        expiresAt: Date.now() - 1,
      }),
    );
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/garage"] }),
    });

    render(
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>,
    );

    expect(
      await screen.findByText("Your session expired. Please sign in again."),
    ).toBeTruthy();
  });

  it("preserves the expired explanation when StrictMode replays restoration", async () => {
    window.sessionStorage.setItem(
      sessionKey,
      JSON.stringify({ subject: "synthetic-rider", expiresAt: Date.now() - 1 }),
    );
    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ["/login"] }),
    });

    render(
      <StrictMode>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </StrictMode>,
    );

    expect(
      await screen.findByText("Your session expired. Please sign in again."),
    ).toBeTruthy();
  });
});
