import type { TypedOperation } from "./generated";

type GraphQLResponse<TResult> = {
  data?: TResult;
  errors?: Array<{ message?: string }>;
};

export class GraphQLRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "GraphQLRequestError";
  }
}

export class GraphQLClient {
  constructor(
    private readonly endpoint: string,
    private readonly getAccessToken: () => Promise<string | null>,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async request<TResult, TVariables>(
    operation: TypedOperation<TResult, TVariables>,
    variables: TVariables,
  ): Promise<TResult> {
    const token = await this.getAccessToken();
    const response = await this.fetcher(this.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify({
        operationName: operation.operationName,
        query: operation.source,
        variables,
      }),
    });

    if (response.status === 401) {
      window.dispatchEvent(new Event("torque-tend:session-expired"));
      throw new GraphQLRequestError(
        "Your session has expired. Please sign in again.",
        401,
      );
    }
    if (!response.ok) {
      throw new GraphQLRequestError(
        "The service could not complete your request.",
        response.status,
      );
    }

    const result = (await response.json()) as GraphQLResponse<TResult>;
    if (result.errors?.length) {
      throw new GraphQLRequestError(
        result.errors
          .map((error) => error.message ?? "GraphQL request failed.")
          .join("; "),
      );
    }
    if (!result.data)
      throw new GraphQLRequestError("The service returned no data.");
    return result.data;
  }
}

export const graphqlClient = new GraphQLClient(
  import.meta.env.VITE_GRAPHQL_ENDPOINT ?? "/graphql",
  async () => {
    const stored = window.sessionStorage.getItem("torque-tend.session");
    if (!stored) return null;
    try {
      const session = JSON.parse(stored) as {
        accessToken?: unknown;
        expiresAt?: unknown;
      };
      if (
        typeof session.accessToken !== "string" ||
        typeof session.expiresAt !== "number" ||
        session.expiresAt <= Date.now()
      ) {
        window.dispatchEvent(new Event("torque-tend:session-expired"));
        return null;
      }
      return session.accessToken;
    } catch {
      window.sessionStorage.removeItem("torque-tend.session");
      return null;
    }
  },
);
