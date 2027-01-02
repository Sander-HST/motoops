import {
  defaultAuthAdapter,
  expiredEvent,
  type AuthRequestContext,
} from "../auth/session";

type GraphQLResponse<TResult> = {
  data?: TResult;
  errors?: Array<{
    message?: string;
    extensions?: { code?: string; retryable?: boolean };
  }>;
};

export type TypedOperation<TResult, TVariables> = {
  kind: "query" | "mutation";
  operationName: string;
  source: string;
  __result?: TResult;
  __variables?: TVariables;
};

export class StaleSessionError extends Error {
  constructor() {
    super("The session changed while the request was in progress.");
    this.name = "StaleSessionError";
  }
}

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
  return new GraphQLRequestError(
    "Authentication required. Sign in again.",
    "UNAUTHENTICATED",
  );
}

export type GraphQLClientOptions = {
  wait?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  maxReadRetries?: number;
};

function isRequestContext(
  value: AuthRequestContext | Record<string, string>,
): value is AuthRequestContext {
  return (
    typeof value === "object" &&
    value !== null &&
    "headers" in value &&
    "identity" in value
  );
}

function normalizeContext(
  value: AuthRequestContext | Record<string, string>,
): AuthRequestContext {
  return isRequestContext(value) ? value : { headers: value, identity: null };
}

function notifyExpired(identity: string | null) {
  window.dispatchEvent(new CustomEvent(expiredEvent, { detail: { identity } }));
}

function isRetryableWarmingError<TResult>(
  response: GraphQLResponse<TResult>,
): boolean {
  return Boolean(
    !response.data &&
    response.errors?.some(
      (error) =>
        error.extensions?.code === "SERVICE_UNAVAILABLE" &&
        error.extensions.retryable === true,
    ),
  );
}

export class GraphQLClient {
  constructor(
    private readonly endpoint: string,
    private readonly requestContext: () => Promise<
      AuthRequestContext | Record<string, string>
    >,
    private readonly fetcher?: typeof fetch,
    private readonly options: GraphQLClientOptions = {},
  ) {}

  async request<TResult, TVariables>(
    operation: TypedOperation<TResult, TVariables>,
    variables: TVariables,
  ): Promise<TResult> {
    const initialContext = normalizeContext(await this.requestContext());
    const maxRetries =
      operation.kind === "query"
        ? Math.max(0, Math.min(this.options.maxReadRetries ?? 2, 3))
        : 0;

    for (let attempt = 0; ; attempt += 1) {
      const context =
        attempt === 0
          ? initialContext
          : normalizeContext(await this.requestContext());
      this.assertSameSession(initialContext, context);

      let response: Response;
      try {
        response = await (this.fetcher ?? fetch)(this.endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...context.headers,
          },
          body: JSON.stringify({
            operationName: operation.operationName,
            query: operation.source,
            variables,
          }),
        });
      } catch {
        await this.assertCurrentSession(initialContext);
        throw new GraphQLRequestError(
          "The service could not be reached. Check your connection and try again.",
          "NETWORK_ERROR",
        );
      }

      await this.assertCurrentSession(initialContext);
      if (response.status === 401) {
        if (initialContext.identity) notifyExpired(initialContext.identity);
        throw authenticationError();
      }
      if (response.status === 403) {
        throw new GraphQLRequestError(
          "You do not have permission to access this resource.",
          "FORBIDDEN",
        );
      }
      if (
        response.status === 503 &&
        operation.kind === "query" &&
        attempt < maxRetries
      ) {
        await this.waitBeforeRetry(attempt);
        continue;
      }
      if (!response.ok) {
        if (
          operation.kind === "mutation" &&
          [502, 503, 504].includes(response.status)
        ) {
          throw new GraphQLRequestError(
            "The mutation result is unknown. Check its durable status before taking the action again.",
            "MUTATION_OUTCOME_UNKNOWN",
          );
        }
        throw new GraphQLRequestError(
          response.status === 503
            ? "The service is warming up. Try again shortly."
            : "The service could not complete your request.",
          response.status === 503
            ? "SERVICE_UNAVAILABLE"
            : `HTTP_${response.status}`,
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

      if (
        operation.kind === "query" &&
        isRetryableWarmingError(result) &&
        attempt < maxRetries
      ) {
        await this.waitBeforeRetry(attempt);
        continue;
      }
      if (result.errors?.length) {
        const code = result.errors[0]?.extensions?.code;
        if (code === "UNAUTHENTICATED") {
          if (initialContext.identity) notifyExpired(initialContext.identity);
          throw authenticationError();
        }
        if (code === "FORBIDDEN" || code === "FORBIDDEN_RESOURCE") {
          throw new GraphQLRequestError(
            "You do not have permission to access this resource.",
            code,
          );
        }
        if (code === "BAD_USER_INPUT") {
          throw new GraphQLRequestError("Invalid request.", code);
        }
        if (code === "RECONCILIATION_UNAVAILABLE") {
          throw new GraphQLRequestError(
            "The operation status could not be checked. Try reconciliation again later.",
            code,
          );
        }
        if (code === "MUTATION_OUTCOME_UNKNOWN") {
          throw new GraphQLRequestError(
            "The mutation result is unknown. Check its durable status before taking the action again.",
            code,
          );
        }
        if (code === "SERVICE_UNAVAILABLE") {
          throw new GraphQLRequestError(
            "The service is warming up. Try again shortly.",
            code,
          );
        }
        throw new GraphQLRequestError(
          "The service encountered an internal error.",
          code ?? "INTERNAL_SERVER_ERROR",
        );
      }
      if (!result.data) {
        throw new GraphQLRequestError("The service returned no data.");
      }
      await this.assertCurrentSession(initialContext);
      return result.data;
    }
  }

  private async assertCurrentSession(
    expected: AuthRequestContext,
  ): Promise<void> {
    const current = normalizeContext(await this.requestContext());
    this.assertSameSession(expected, current);
  }

  private assertSameSession(
    expected: AuthRequestContext,
    current: AuthRequestContext,
  ) {
    if (
      expected.identity !== current.identity ||
      (expected.headers.authorization &&
        expected.headers.authorization !== current.headers.authorization)
    ) {
      throw new StaleSessionError();
    }
  }

  private async waitBeforeRetry(attempt: number): Promise<void> {
    const wait = this.options.wait ?? defaultWait;
    const random = this.options.random ?? Math.random;
    const delay = Math.min(1_000, 150 * 2 ** attempt) + random() * 100;
    await wait(delay);
  }
}

function defaultWait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

export const graphqlClient = new GraphQLClient(
  import.meta.env.VITE_GRAPHQL_ENDPOINT ?? "/graphql",
  () => defaultAuthAdapter.getRequestContext(),
);
