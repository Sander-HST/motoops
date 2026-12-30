// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { GraphQLClient, GraphQLRequestError } from "./client";
import { MotorcyclesListOperation } from "./operations";

describe("typed GraphQL client", () => {
  it("sends a generated API operation and the development auth header", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            motorcyclesList: [{ id: "motorcycle-id", name: "Synthetic bike" }],
          },
        }),
      ),
    );
    const client = new GraphQLClient(
      "/graphql",
      async () => ({ "x-dev-user": "rider-one" }),
      fetcher,
    );

    const result = await client.request(MotorcyclesListOperation, {});
    const [url, options] = fetcher.mock.calls[0]!;
    const body = JSON.parse(options?.body as string);

    expect(url).toBe("/graphql");
    expect(new Headers(options?.headers).get("x-dev-user")).toBe("rider-one");
    expect(new Headers(options?.headers).has("authorization")).toBe(false);
    expect(body.operationName).toBe("MotorcyclesList");
    expect(result.motorcyclesList[0]?.name).toBe("Synthetic bike");
  });

  it("maps backend authentication errors to expired-session UX", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    const client = new GraphQLClient(
      "/graphql",
      async () => ({}),
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            errors: [
              {
                message: "Authentication required",
                extensions: { code: "UNAUTHENTICATED" },
              },
            ],
          }),
        ),
      ),
    );

    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toMatchObject({
      name: "GraphQLRequestError",
      code: "UNAUTHENTICATED",
      message: "Authentication required. Sign in again.",
    });
    expect(expired).toHaveBeenCalledOnce();
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("expires the session on an HTTP 401 response", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    const client = new GraphQLClient(
      "/graphql",
      async () => ({}),
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status: 401 })),
    );

    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
      message: "Authentication required. Sign in again.",
    });
    expect(expired).toHaveBeenCalledOnce();
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("handles backend validation and sanitized internal errors", async () => {
    const client = new GraphQLClient(
      "/graphql",
      async () => ({}),
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              errors: [
                {
                  message: "Invalid request",
                  extensions: { code: "BAD_USER_INPUT" },
                },
              ],
            }),
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              errors: [
                {
                  message: "Internal server error",
                  extensions: { code: "INTERNAL_SERVER_ERROR" },
                },
              ],
            }),
          ),
        ),
    );
    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toMatchObject({
      code: "BAD_USER_INPUT",
      message: "Invalid request.",
    });
    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "The service encountered an internal error.",
    });
    expect(
      new GraphQLRequestError("safe error").message.includes(
        "Internal server error",
      ),
    ).toBe(false);
  });
});
