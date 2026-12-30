// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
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

  it("loads subsequent pages and retries failures without losing motorcycles", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: `bike-${index}`,
      name: `Bike ${index}`,
      cursor: `cursor-${index}`,
    }));
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { motorcyclesList: firstPage } })),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              motorcyclesList: [
                { id: "bike-100", name: "Bike 100", cursor: "cursor-100" },
              ],
            },
          }),
        ),
      );
    vi.stubGlobal("fetch", fetcher);

    render(<Garage />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Bike 0")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Bike 100")).toBeTruthy();
    expect(screen.getByText("Bike 0")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    const variables = fetcher.mock.calls.map(
      ([, options]) => JSON.parse(options?.body as string).variables,
    );
    expect(variables).toEqual([
      { cursor: null, limit: 100 },
      { cursor: "cursor-99", limit: 100 },
      { cursor: "cursor-99", limit: 100 },
    ]);
  });
});
