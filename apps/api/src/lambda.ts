import { NestFactory } from "@nestjs/core";
import { GraphQLSchemaHost } from "@nestjs/graphql";
import type { AddressInfo } from "node:net";
import {
  AppModule,
  validateAuthConfig,
  validateGraphQLMutationPolicy,
} from "./app.js";
import { parseDatabaseConfig } from "./db/adapter.js";

type HttpApiV2Event = {
  version?: string;
  rawPath?: string;
  rawQueryString?: string;
  headers?: Record<string, string | undefined>;
  cookies?: string[];
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: {
    http?: {
      method?: string;
    };
  };
};

type HttpApiV2Response = {
  statusCode: number;
  headers: Record<string, string>;
  cookies?: string[];
  body: string;
  isBase64Encoded: boolean;
};

type LambdaContext = {
  callbackWaitsForEmptyEventLoop?: boolean;
};

type Runtime = {
  origin: string;
};

class ResponseTooLargeError extends Error {}

const MAX_REQUEST_BYTES = 1_048_576;
const MAX_RESPONSE_BYTES = 4 * 1_048_576;
const MAX_RESPONSE_ENVELOPE_BYTES = 6 * 1_048_576;
const OMIT_REQUEST_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const OMIT_RESPONSE_HEADERS = new Set([
  "connection",
  "content-length",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
]);

function validateLambdaConfiguration(env: NodeJS.ProcessEnv) {
  if (env.AUTH_MODE !== "cognito") {
    throw new Error("Invalid Lambda runtime configuration");
  }
  const auth = validateAuthConfig(env);
  const database = parseDatabaseConfig(env);
  if (!auth || database.mode !== "data-api") {
    throw new Error("Invalid Lambda runtime configuration");
  }
}

validateLambdaConfiguration(process.env);

let runtimePromise: Promise<Runtime> | undefined;

async function initializeRuntime(): Promise<Runtime> {
  const app = await NestFactory.create(AppModule, { logger: false });
  try {
    await app.init();
    validateGraphQLMutationPolicy(app.get(GraphQLSchemaHost).schema);
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as AddressInfo | null;
    if (!address || typeof address === "string") {
      throw new Error("Invalid runtime address");
    }
    app.getHttpServer().unref();
    app.enableShutdownHooks();
    return { origin: `http://127.0.0.1:${address.port}` };
  } catch {
    await app.close().catch(() => undefined);
    throw new Error("Lambda runtime initialization failed");
  }
}

function runtime() {
  runtimePromise ??= initializeRuntime().catch((error: unknown) => {
    runtimePromise = undefined;
    throw error;
  });
  return runtimePromise;
}

function jsonResponse(
  statusCode: number,
  payload?: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): HttpApiV2Response {
  return {
    statusCode,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
    body: payload === undefined ? "" : JSON.stringify(payload),
    isBase64Encoded: false,
  };
}

function routeResponse(method: string, path: string): HttpApiV2Response | null {
  if (!["/graphql", "/health", "/ready"].includes(path)) {
    return jsonResponse(404, { error: "Not found" });
  }
  if (method === "OPTIONS") {
    return {
      statusCode: 204,
      headers: {
        allow: path === "/graphql" ? "POST, OPTIONS" : "GET, OPTIONS",
        "access-control-allow-methods":
          path === "/graphql" ? "POST, OPTIONS" : "GET, OPTIONS",
        "access-control-allow-headers": "authorization,content-type",
        "cache-control": "no-store",
      },
      body: "",
      isBase64Encoded: false,
    };
  }
  if (path === "/ready") {
    return method === "GET"
      ? null
      : jsonResponse(
          405,
          { error: "Method not allowed" },
          { allow: "GET, OPTIONS" },
        );
  }
  if (path === "/health") {
    return method === "GET"
      ? jsonResponse(200, { status: "ok" })
      : jsonResponse(
          405,
          { error: "Method not allowed" },
          { allow: "GET, OPTIONS" },
        );
  }
  if (method !== "POST") {
    return jsonResponse(
      405,
      { error: "Method not allowed" },
      { allow: "POST, OPTIONS" },
    );
  }
  return null;
}

function decodeRequestBody(event: HttpApiV2Event): ArrayBuffer | undefined {
  if (event.body == null) return undefined;
  if (typeof event.body !== "string") throw new Error("Invalid request");
  if (
    event.isBase64Encoded
      ? event.body.length > Math.ceil(MAX_REQUEST_BYTES / 3) * 4
      : Buffer.byteLength(event.body, "utf8") > MAX_REQUEST_BYTES
  ) {
    throw new Error("Request too large");
  }
  const body = event.isBase64Encoded
    ? (() => {
        if (
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
            event.body!,
          )
        ) {
          throw new Error("Invalid request");
        }
        return Buffer.from(event.body!, "base64");
      })()
    : Buffer.from(event.body, "utf8");
  if (body.byteLength > MAX_REQUEST_BYTES) throw new Error("Request too large");
  const copy = new Uint8Array(body.byteLength);
  copy.set(body);
  return copy.buffer;
}

function requestHeaders(event: HttpApiV2Event): Headers {
  if (
    event.headers !== undefined &&
    (!event.headers ||
      typeof event.headers !== "object" ||
      Array.isArray(event.headers))
  ) {
    throw new Error("Invalid request");
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(event.headers ?? {})) {
    if (typeof value !== "string") continue;
    const lowerName = name.toLowerCase();
    if (OMIT_REQUEST_HEADERS.has(lowerName)) continue;
    headers.set(name, value);
  }
  if (event.cookies !== undefined) {
    if (
      !Array.isArray(event.cookies) ||
      event.cookies.some((cookie) => typeof cookie !== "string")
    ) {
      throw new Error("Invalid request");
    }
    if (event.cookies.length) {
      const current = headers.get("cookie");
      headers.set(
        "cookie",
        [current, event.cookies.join("; ")].filter(Boolean).join("; "),
      );
    }
  }
  return headers;
}

function responseHeaders(headers: Headers): {
  headers: Record<string, string>;
  cookies?: string[];
} {
  const result: Record<string, string> = {};
  for (const [name, value] of headers) {
    const lowerName = name.toLowerCase();
    if (lowerName === "set-cookie" || OMIT_RESPONSE_HEADERS.has(lowerName)) {
      continue;
    }
    result[lowerName] = value;
  }
  const cookies = headers.getSetCookie?.();
  return {
    headers: result,
    ...(cookies?.length ? { cookies } : {}),
  };
}

function responseBody(bytes: Uint8Array) {
  try {
    return {
      body: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      isBase64Encoded: false,
    };
  } catch {
    return {
      body: Buffer.from(bytes).toString("base64"),
      isBase64Encoded: true,
    };
  }
}

async function readBoundedResponse(response: globalThis.Response) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new ResponseTooLargeError();
    }
    chunks.push(value);
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export async function handler(
  event: HttpApiV2Event,
  context?: LambdaContext,
): Promise<HttpApiV2Response> {
  if (context) context.callbackWaitsForEmptyEventLoop = false;
  if (
    !event ||
    event.version !== "2.0" ||
    typeof event.rawPath !== "string" ||
    !event.rawPath.startsWith("/") ||
    typeof event.rawQueryString !== "string" ||
    typeof event.requestContext?.http?.method !== "string"
  ) {
    return jsonResponse(400, { error: "Invalid request" });
  }
  const method = event.requestContext.http.method.toUpperCase();
  const path = event.rawPath;
  if (method === "GET" && path === "/ready") {
    try {
      await runtime();
      return jsonResponse(200, { status: "ok", database: "not-checked" });
    } catch {
      return jsonResponse(
        503,
        { error: "Service temporarily unavailable" },
        { "retry-after": "1" },
      );
    }
  }
  const routed = routeResponse(method, path);
  if (routed) return routed;

  let body: ArrayBuffer | undefined;
  let headers: Headers;
  try {
    body = decodeRequestBody(event);
    headers = requestHeaders(event);
  } catch (error) {
    return jsonResponse(
      error instanceof Error && error.message === "Request too large"
        ? 413
        : 400,
      {
        error:
          error instanceof Error && error.message === "Request too large"
            ? "Request too large"
            : "Invalid request",
      },
    );
  }

  let activeRuntime: Runtime;
  try {
    activeRuntime = await runtime();
  } catch {
    return jsonResponse(
      503,
      { error: "Service temporarily unavailable" },
      { "retry-after": "1" },
    );
  }

  try {
    const query = event.rawQueryString ? `?${event.rawQueryString}` : "";
    const response = await fetch(`${activeRuntime.origin}${path}${query}`, {
      method,
      headers,
      ...(body ? { body } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(25_000),
    });
    const responseBytes = await readBoundedResponse(response);
    const serialized = responseBody(responseBytes);
    const responseMetadata = responseHeaders(response.headers);
    if (path === "/graphql")
      responseMetadata.headers["cache-control"] = "no-store";
    const result: HttpApiV2Response = {
      statusCode: response.status,
      headers: responseMetadata.headers,
      ...(responseMetadata.cookies
        ? { cookies: responseMetadata.cookies }
        : {}),
      ...serialized,
    };
    if (
      Buffer.byteLength(JSON.stringify(result)) > MAX_RESPONSE_ENVELOPE_BYTES
    ) {
      return jsonResponse(502, { error: "Invalid response" });
    }
    return result;
  } catch (error) {
    if (error instanceof ResponseTooLargeError) {
      return jsonResponse(502, { error: "Invalid response" });
    }
    return jsonResponse(503, {
      error: "Service temporarily unavailable",
      retryable: true,
      reconcileMutationsBeforeRetry: true,
    });
  }
}
