// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthAdapter, sessionKey } from "./session";
import { DevelopmentMockAuthAdapter } from "./development-auth";

afterEach(() => {
  window.sessionStorage.clear();
});

describe("development mock authentication", () => {
  it("restores the selected synthetic user and sends the API's development header", async () => {
    const adapter = new DevelopmentMockAuthAdapter(window.sessionStorage, true);
    const session = await adapter.signIn("rider-one");

    expect(session.subject).toBe("rider-one");
    expect(await adapter.getSession()).toEqual(session);
    expect(await adapter.requestHeaders()).toEqual({
      "x-dev-user": "rider-one",
    });
    await adapter.signOut();
    expect(await adapter.getSession()).toBeNull();
    expect(await adapter.requestHeaders()).toEqual({});
  });

  it("requires explicit mock mode and cannot enable it in a production build", async () => {
    expect(
      createAuthAdapter({ ...import.meta.env, VITE_AUTH_MODE: undefined }, true)
        .mode,
    ).toBe("unavailable");
    const productionAdapter = createAuthAdapter(
      { ...import.meta.env, VITE_AUTH_MODE: "mock" },
      false,
    );
    expect(productionAdapter.mode).toBe("unavailable");
    await expect(productionAdapter.signIn("rider")).rejects.toThrow(
      "cannot be enabled in a production build",
    );
    expect(
      () => new DevelopmentMockAuthAdapter(window.sessionStorage, false),
    ).toThrow("only available in development");
  });

  it("fails closed when public OIDC settings are missing", async () => {
    const adapter = createAuthAdapter(
      { ...import.meta.env, VITE_AUTH_MODE: "oidc" },
      true,
    );

    expect(adapter.mode).toBe("unavailable");
    await expect(adapter.getSession()).rejects.toThrow(
      "Production sign-in configuration is missing or invalid.",
    );
    expect(await adapter.requestHeaders()).toEqual({});
  });

  it("enforces the backend development subject validation", async () => {
    const adapter = new DevelopmentMockAuthAdapter(window.sessionStorage, true);
    for (const subject of [
      "",
      "not a subject",
      "x".repeat(65),
      "rider@example.com",
    ]) {
      await expect(adapter.signIn(subject)).rejects.toThrow(
        "1–64 letters, numbers, underscores, or hyphens",
      );
    }
    await expect(adapter.signIn("rider_2-")).resolves.toMatchObject({
      subject: "rider_2-",
    });
  });

  it("clears expired sessions and reports the expired state", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    window.sessionStorage.setItem(
      sessionKey,
      JSON.stringify({ subject: "rider", expiresAt: Date.now() - 1 }),
    );

    const adapter = new DevelopmentMockAuthAdapter(window.sessionStorage, true);
    expect(await adapter.getSession()).toBeNull();
    expect(window.sessionStorage.getItem(sessionKey)).toBeNull();
    expect(expired).toHaveBeenCalledOnce();
    window.removeEventListener("torque-tend:session-expired", expired);
  });
});
