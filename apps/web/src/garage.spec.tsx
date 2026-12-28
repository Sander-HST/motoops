// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultAuthAdapter } from "./auth/session";
import { Garage } from "./garage";

afterEach(() => {
  cleanup();
  defaultAuthAdapter.clearSession();
  vi.unstubAllGlobals();
});

describe("garage API state", () => {
  it("shows loading until the typed authenticated list operation resolves", async () => {
    let resolveResponse!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(response);
    vi.stubGlobal("fetch", fetcher);
    await defaultAuthAdapter.signIn("loading-rider");

    render(<Garage />);
    expect(screen.getByRole("status").textContent).toContain("Loading");

    await act(async () => {
      resolveResponse(
        new Response(
          JSON.stringify({
            data: {
              motorcyclesList: [{ id: "synthetic-id", name: "Synthetic bike" }],
            },
          }),
        ),
      );
      await response;
    });

    expect(await screen.findByText("Synthetic bike")).toBeTruthy();
    const [, options] = fetcher.mock.calls[0]!;
    expect(new Headers(options?.headers).get("x-dev-user")).toBe(
      "loading-rider",
    );
  });
});
