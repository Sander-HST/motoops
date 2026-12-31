// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthAdapter } from "./session";
import { AuthProvider, useAuth } from "./provider";

function SessionExpiry() {
  const { session } = useAuth();
  return <output data-testid="session-expiry">{session?.expiresAt}</output>;
}

function SessionSwitcher() {
  const { session, signIn } = useAuth();
  return (
    <>
      <output data-testid="active-session">{session?.sessionId}</output>
      <button onClick={() => void signIn()}>Switch user</button>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("session renewal timer", () => {
  it("rearms for the refreshed expiry instead of expiring the renewed session", async () => {
    vi.useFakeTimers();
    const first = {
      subject: "rider",
      sessionId: "session-one",
      expiresAt: Date.now() + 30_000,
      refreshable: true,
    };
    const refreshed = {
      ...first,
      expiresAt: Date.now() + 90_000,
    };
    const getSession = vi
      .fn<() => Promise<typeof first | null>>()
      .mockResolvedValueOnce(first)
      .mockResolvedValue(refreshed);
    const adapter: AuthAdapter = {
      mode: "oidc",
      getSession,
      getRequestContext: vi.fn(async () => ({
        identity: "session-one",
        headers: {},
      })),
      requestHeaders: vi.fn(async () => ({})),
      signIn: vi.fn(async () => null),
      signOut: vi.fn(async () => {}),
      clearSession: vi.fn(async () => {}),
      consumeReturnTo: () => "/",
    };

    render(
      <AuthProvider adapter={adapter}>
        <SessionExpiry />
      </AuthProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(getSession).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("session-expiry").textContent).toBe(
      String(refreshed.expiresAt),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_999);
    });
    expect(getSession).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getSession).toHaveBeenCalledTimes(3);
  });

  it("ignores a rejected stale renewal after signing into another account", async () => {
    vi.useFakeTimers();
    const first = {
      subject: "rider-one",
      sessionId: "session-one",
      expiresAt: Date.now() + 60_000,
      refreshable: true,
    };
    const second = {
      subject: "rider-two",
      sessionId: "session-two",
      expiresAt: Date.now() + 120_000,
      refreshable: true,
    };
    let rejectRenewal!: (cause: Error) => void;
    const renewal = new Promise<null>((_resolve, reject) => {
      rejectRenewal = reject;
    });
    const getSession = vi
      .fn<() => Promise<typeof first | typeof second | null>>()
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(renewal);
    const adapter: AuthAdapter = {
      mode: "oidc",
      getSession,
      getRequestContext: vi.fn(async () => ({
        identity: "session-one",
        headers: {},
      })),
      requestHeaders: vi.fn(async () => ({})),
      signIn: vi.fn(async () => second),
      signOut: vi.fn(async () => {}),
      clearSession: vi.fn(async () => {}),
      consumeReturnTo: () => "/",
    };

    render(
      <AuthProvider adapter={adapter}>
        <SessionSwitcher />
      </AuthProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getSession).toHaveBeenCalledTimes(2);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Switch user" }));
      await Promise.resolve();
    });
    rejectRenewal(new Error("stale refresh failure"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId("active-session").textContent).toBe(
      "session-two",
    );
    expect(adapter.clearSession).not.toHaveBeenCalled();
  });
});
