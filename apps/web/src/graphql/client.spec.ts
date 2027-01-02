// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  GraphQLClient,
  GraphQLRequestError,
  StaleSessionError,
} from "./client";
import {
  CreateMotorcycleOperation,
  MotorcyclesListOperation,
} from "./operations";

const authenticatedContext = {
  identity: "session-one",
  headers: {
    authorization: ["Bearer ", "synthetic-access-token"].join(""),
  },
};

describe("typed GraphQL client", () => {
  it("sends the generated operation and current development identity", async () => {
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

  it("sends the OIDC credential only in the authorization header", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: { motorcyclesList: [] } })),
      );
    const client = new GraphQLClient(
      "/graphql",
      async () => authenticatedContext,
      fetcher,
    );

    await client.request(MotorcyclesListOperation, {});

    const [, options] = fetcher.mock.calls[0]!;
    expect(new Headers(options?.headers).get("authorization")).toBe(
      ["Bearer ", "synthetic-access-token"].join(""),
    );
    expect(new Headers(options?.headers).has("x-dev-user")).toBe(false);
  });

  it("maps GraphQL UNAUTHENTICATED to expired-session UX", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    const client = new GraphQLClient(
      "/graphql",
      async () => authenticatedContext,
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
    expect(expired.mock.calls[0]?.[0]).toMatchObject({
      detail: { identity: "session-one" },
    });
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("expires the current session on a gateway 401", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    const client = new GraphQLClient(
      "/graphql",
      async () => authenticatedContext,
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

  it("distinguishes gateway 403 from authentication expiry", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    const client = new GraphQLClient(
      "/graphql",
      async () => authenticatedContext,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status: 403 })),
    );

    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "You do not have permission to access this resource.",
    });
    expect(expired).not.toHaveBeenCalled();
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("does not expire or return results to a newer session", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    const contexts = [
      authenticatedContext,
      {
        identity: "session-two",
        headers: {
          authorization: ["Bearer ", "second-synthetic-access-token"].join(""),
        },
      },
    ];
    let contextIndex = 0;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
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
    );
    const client = new GraphQLClient(
      "/graphql",
      async () => contexts[Math.min(contextIndex++, contexts.length - 1)]!,
      fetcher,
    );

    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toBeInstanceOf(StaleSessionError);
    expect(expired).not.toHaveBeenCalled();
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("discards successful read data from an account that changed in flight", async () => {
    const contexts = [
      authenticatedContext,
      {
        identity: "session-two",
        headers: {
          authorization: ["Bearer ", "second-synthetic-access-token"].join(""),
        },
      },
    ];
    let contextIndex = 0;
    const client = new GraphQLClient(
      "/graphql",
      async () => contexts[Math.min(contextIndex++, contexts.length - 1)]!,
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: {
              motorcyclesList: [
                { id: "private-bike", name: "First user's private bike" },
              ],
            },
          }),
        ),
      ),
    );

    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toBeInstanceOf(StaleSessionError);
  });

  it("does not let an old access-token 401 expire a refreshed session", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    const contexts = [
      authenticatedContext,
      {
        ...authenticatedContext,
        headers: {
          authorization: ["Bearer ", "refreshed-synthetic-access-token"].join(
            "",
          ),
        },
      },
    ];
    let contextIndex = 0;
    const client = new GraphQLClient(
      "/graphql",
      async () => contexts[Math.min(contextIndex++, contexts.length - 1)]!,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status: 401 })),
    );

    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toBeInstanceOf(StaleSessionError);
    expect(expired).not.toHaveBeenCalled();
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("retries retryable warming errors only for safe reads", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            errors: [
              {
                message: "Warming",
                extensions: {
                  code: "SERVICE_UNAVAILABLE",
                  retryable: true,
                },
              },
            ],
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { motorcyclesList: [] } })),
      );
    const wait = vi.fn(async () => {});
    const client = new GraphQLClient(
      "/graphql",
      async () => authenticatedContext,
      fetcher,
      { wait, random: () => 0 },
    );

    await expect(client.request(MotorcyclesListOperation, {})).resolves.toEqual(
      { motorcyclesList: [] },
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledOnce();
  });

  it("does not retry a warming error without the explicit retryable flag", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          errors: [
            {
              message: "Not safe to retry",
              extensions: {
                code: "SERVICE_UNAVAILABLE",
                retryable: false,
              },
            },
          ],
        }),
      ),
    );
    const wait = vi.fn(async () => {});
    const client = new GraphQLClient(
      "/graphql",
      async () => authenticatedContext,
      fetcher,
      { wait },
    );

    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(wait).not.toHaveBeenCalled();
  });

  it("does not retry mutations and marks ambiguous outcomes for reconciliation", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 503 }));
    const client = new GraphQLClient(
      "/graphql",
      async () => authenticatedContext,
      fetcher,
      { wait: vi.fn(async () => {}) },
    );

    await expect(
      client.request(CreateMotorcycleOperation, {
        input: { name: "Synthetic motorcycle" },
      }),
    ).rejects.toMatchObject({
      code: "MUTATION_OUTCOME_UNKNOWN",
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("handles sanitized validation, reconciliation, and internal errors", async () => {
    const client = new GraphQLClient(
      "/graphql",
      async () => authenticatedContext,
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
                  message: "Status unavailable",
                  extensions: { code: "RECONCILIATION_UNAVAILABLE" },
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
                  message: "Write status unknown",
                  extensions: { code: "MUTATION_OUTCOME_UNKNOWN" },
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
    ).rejects.toMatchObject({ code: "BAD_USER_INPUT" });
    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toMatchObject({ code: "RECONCILIATION_UNAVAILABLE" });
    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toMatchObject({ code: "MUTATION_OUTCOME_UNKNOWN" });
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

  it("sanitizes network failures", async () => {
    const client = new GraphQLClient(
      "/graphql",
      async () => authenticatedContext,
      vi
        .fn<typeof fetch>()
        .mockRejectedValue(
          new Error("https://secret-bearing-endpoint.invalid"),
        ),
    );

    await expect(
      client.request(MotorcyclesListOperation, {}),
    ).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      message:
        "The service could not be reached. Check your connection and try again.",
    });
  });
});
