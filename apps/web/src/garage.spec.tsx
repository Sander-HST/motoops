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
import { AuthProvider, useAuth } from "./auth/provider";
import { Garage } from "./garage";

function IdentityControls() {
  const { signIn, signOut } = useAuth();
  return (
    <>
      <button type="button" onClick={() => void signOut()}>
        End test session
      </button>
      <button type="button" onClick={() => void signIn("rider-two")}>
        Use second test session
      </button>
    </>
  );
}

afterEach(async () => {
  cleanup();
  await defaultAuthAdapter.clearSession();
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

    render(
      <AuthProvider>
        <Garage />
      </AuthProvider>,
    );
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
    await defaultAuthAdapter.signIn("pagination-rider");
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
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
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

    render(
      <AuthProvider>
        <Garage />
      </AuthProvider>,
    );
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

  it("clears user data and ignores a late read when the signed-in user changes", async () => {
    let resolveFirst!: (response: Response) => void;
    const firstResponse = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(firstResponse)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              motorcyclesList: [
                { id: "second-user-bike", name: "Second user's bike" },
              ],
            },
          }),
        ),
      );
    vi.stubGlobal("fetch", fetcher);
    await defaultAuthAdapter.signIn("rider-one");

    render(
      <AuthProvider>
        <IdentityControls />
        <Garage />
      </AuthProvider>,
    );
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "End test session" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Use second test session" }),
    );

    expect(await screen.findByText("Second user's bike")).toBeTruthy();
    expect(screen.queryByText("Rider one's bike")).toBeNull();
    const [, secondRequest] = fetcher.mock.calls[1]!;
    expect(new Headers(secondRequest?.headers).get("x-dev-user")).toBe(
      "rider-two",
    );

    await act(async () => {
      resolveFirst(
        new Response(
          JSON.stringify({
            data: {
              motorcyclesList: [
                { id: "first-user-bike", name: "Rider one's bike" },
              ],
            },
          }),
        ),
      );
      await firstResponse;
    });
    expect(screen.queryByText("Rider one's bike")).toBeNull();
    expect(screen.getByText("Second user's bike")).toBeTruthy();
  });
});
