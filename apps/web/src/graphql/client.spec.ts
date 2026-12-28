// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { GraphQLClient, GraphQLRequestError } from "./client";
import { ViewerDocument } from "./generated";

describe("typed GraphQL client", () => {
  it("sends a typed operation and includes the current authorization", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { viewer: { id: "rider", email: "rider@example.com" } },
        }),
      ),
    );
    const client = new GraphQLClient(
      "https://api.example.com/graphql",
      async () => "access-token",
      fetcher,
    );

    const result = await client.request(ViewerDocument, {});
    const [url, options] = fetcher.mock.calls[0]!;
    const body = JSON.parse(options?.body as string);

    expect(url).toBe("https://api.example.com/graphql");
    expect(
      new Headers(options?.headers).get("authorization")?.startsWith("Bearer "),
    ).toBe(true);
    expect(body.operationName).toBe("Viewer");
    expect(result.viewer.id).toBe("rider");
  });

  it("announces expired sessions on unauthorized responses", async () => {
    const expired = vi.fn();
    window.addEventListener("torque-tend:session-expired", expired);
    const client = new GraphQLClient(
      "/graphql",
      async () => null,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status: 401 })),
    );

    await expect(client.request(ViewerDocument, {})).rejects.toMatchObject({
      name: "GraphQLRequestError",
      status: 401,
    });
    expect(expired).toHaveBeenCalledOnce();
    window.removeEventListener("torque-tend:session-expired", expired);
  });

  it("surfaces GraphQL and transport errors without exposing response bodies", async () => {
    const graphql = new GraphQLClient(
      "/graphql",
      async () => null,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ errors: [{ message: "Invalid request" }] }),
          ),
        ),
    );
    await expect(graphql.request(ViewerDocument, {})).rejects.toThrow(
      "Invalid request",
    );

    const transport = new GraphQLClient(
      "/graphql",
      async () => null,
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("secret detail", { status: 500 })),
    );
    await expect(transport.request(ViewerDocument, {})).rejects.toBeInstanceOf(
      GraphQLRequestError,
    );
    await expect(transport.request(ViewerDocument, {})).rejects.not.toThrow(
      "secret detail",
    );
  });
});
