import { defaultAuthAdapter, expiredEvent } from "../auth/session";

type GraphQLResponse<TResult> = {
  data?: TResult;
  errors?: Array<{
    message?: string;
    extensions?: { code?: string };
  }>;
};

export type TypedOperation<TResult, TVariables> = {
  operationName: string;
  source: string;
  __result?: TResult;
  __variables?: TVariables;
};

export class GraphQLRequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "GraphQLRequestError";
  }
}

function authenticationError(): GraphQLRequestError {
  window.dispatchEvent(new Event(expiredEvent));
  return new GraphQLRequestError(
    "Authentication required. Sign in again.",
    "UNAUTHENTICATED",
  );
}

export class GraphQLClient {
  constructor(
    private readonly endpoint: string,
    private readonly requestHeaders: () => Promise<Record<string, string>>,
    private readonly fetcher?: typeof fetch,
  ) {}

  async request<TResult, TVariables>(
    operation: TypedOperation<TResult, TVariables>,
    variables: TVariables,
  ): Promise<TResult> {
    const response = await (this.fetcher ?? fetch)(this.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await this.requestHeaders()),
      },
      body: JSON.stringify({
        operationName: operation.operationName,
        query: operation.source,
        variables,
      }),
    });

    if (response.status === 401) {
      throw authenticationError();
    }
    if (!response.ok) {
      throw new GraphQLRequestError(
        "The service could not complete your request.",
        `HTTP_${response.status}`,
      );
    }

    let result: GraphQLResponse<TResult>;
    try {
      result = (await response.json()) as GraphQLResponse<TResult>;
    } catch {
      throw new GraphQLRequestError(
        "The service returned an invalid response.",
      );
    }
    if (result.errors?.length) {
      const code = result.errors[0]?.extensions?.code;
      if (code === "UNAUTHENTICATED") {
        throw authenticationError();
      }
      if (code === "BAD_USER_INPUT") {
        throw new GraphQLRequestError("Invalid request.", code);
      }
      throw new GraphQLRequestError(
        "The service encountered an internal error.",
        code ?? "INTERNAL_SERVER_ERROR",
      );
    }
    if (!result.data) {
      throw new GraphQLRequestError("The service returned no data.");
    }
    return result.data;
  }
}

export const graphqlClient = new GraphQLClient(
  import.meta.env.VITE_GRAPHQL_ENDPOINT ?? "/graphql",
  () => defaultAuthAdapter.requestHeaders(),
);
