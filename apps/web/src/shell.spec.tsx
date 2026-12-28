// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ErrorState, LoadingState } from "./components/states";
import { AuthProvider, defaultAuthAdapter } from "./auth/provider";
import { sessionKey } from "./auth/session";
import { routeTree } from "./router";

beforeAll(() => {
  window.scrollTo = vi.fn();
});
afterEach(cleanup);

async function renderRoute(path: string, authenticated = true) {
  if (authenticated) {
    await defaultAuthAdapter.signIn("rider@example.com");
  } else {
    await defaultAuthAdapter.signOut();
  }
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return router;
}

describe("application shell", () => {
  it("provides accessible navigation and navigates to a placeholder", async () => {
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
      screen.getByText("Garage features are not available yet."),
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

  it("redirects protected pages to login and signs in a local development user", async () => {
    await renderRoute("/garage", false);
    expect(
      await screen.findByRole("heading", { name: "Sign in" }),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "rider@example.com" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Use local development login" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Ready for the road." }),
    ).toBeTruthy();
  });

  it("explains an expired session even when routing checks it before the auth provider", async () => {
    window.sessionStorage.setItem(
      sessionKey,
      JSON.stringify({
        accessToken: "expired-token",
        expiresAt: Date.now() - 1,
        user: { id: "synthetic-rider" },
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
});
