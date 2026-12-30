import { RDSDataClient } from "@aws-sdk/client-rds-data";
import type { ExecuteStatementCommandInput } from "@aws-sdk/client-rds-data";
import { drizzle as dataApiDrizzle } from "drizzle-orm/aws-data-api/pg";
import type { AwsDataApiPgDatabase } from "drizzle-orm/aws-data-api/pg";
import { drizzle as postgresDrizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core/session";
import type { SQLWrapper } from "drizzle-orm";
import pg from "pg";
import { z } from "zod";

export type DatabaseRow = Record<string, unknown>;

export type DatabaseResult = {
  rows: DatabaseRow[];
};

export interface DatabaseAdapter {
  execute(query: SQLWrapper | string): Promise<DatabaseResult>;
  executeRead?(query: SQLWrapper | string): Promise<DatabaseResult>;
  transaction<T>(
    callback: (transaction: DatabaseAdapter) => Promise<T>,
  ): Promise<T>;
}

export type DatabaseConfig =
  | { mode: "tcp"; url: string }
  | {
      mode: "data-api";
      clusterArn: string;
      secretArn: string;
      database: string;
      region: string;
    };

const databaseName = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;
const regionName = /^[a-z]{2}(?:-[a-z]+)+-\d$/;

export function parseDatabaseConfig(env: NodeJS.ProcessEnv): DatabaseConfig {
  const mode = env.DB_MODE ?? "tcp";
  if (
    mode === "tcp" &&
    (env.NODE_ENV === "production" ||
      env.AWS_LAMBDA_FUNCTION_NAME ||
      env.AWS_LAMBDA_RUNTIME_API ||
      env.AWS_EXECUTION_ENV?.startsWith("AWS_Lambda"))
  ) {
    throw new Error("TCP database is local only");
  }
  if (mode === "tcp") {
    const url = z
      .string()
      .url()
      .refine((value) => /^postgres(?:ql)?:\/\//.test(value), {
        message: "Invalid PostgreSQL connection URL",
      })
      .parse(env.DATABASE_URL);
    return { mode, url };
  }
  if (mode !== "data-api") {
    throw new Error("Invalid DB_MODE");
  }

  const clusterArn = z
    .string()
    .regex(/^arn:[a-z0-9-]+:rds:[a-z0-9-]+:\d{12}:cluster:[A-Za-z0-9-]+$/)
    .parse(env.DB_CLUSTER_ARN);
  const secretArn = z
    .string()
    .regex(
      /^arn:[a-z0-9-]+:secretsmanager:[a-z0-9-]+:\d{12}:secret:[A-Za-z0-9/_+=.@-]+$/,
    )
    .parse(env.DB_SECRET_ARN);
  const database = z.string().regex(databaseName).parse(env.DB_NAME);
  const region = z.string().regex(regionName).parse(env.AWS_REGION);
  if (
    clusterArn.split(":")[3] !== region ||
    secretArn.split(":")[3] !== region
  ) {
    throw new Error("Database ARN region does not match AWS_REGION");
  }
  return { mode, clusterArn, secretArn, database, region };
}

const MAX_DATA_API_ROW_BYTES = 60 * 1024;
const MAX_DATA_API_RESULT_BYTES = 900 * 1024;
const postgresTypes: Record<number, string> = {
  20: "int8",
  114: "json",
  1114: "timestamp",
  1184: "timestamptz",
  1700: "numeric",
  2950: "uuid",
  3802: "jsonb",
};

export function losslessDataApiInput(
  input: ExecuteStatementCommandInput,
): ExecuteStatementCommandInput {
  return {
    ...input,
    resultSetOptions: {
      ...input.resultSetOptions,
      decimalReturnType: "STRING",
      longReturnType: "STRING",
    },
  };
}

function normalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      !Number.isSafeInteger(value)
    ) {
      throw new Error("Unsafe database integer value");
    }
    return typeof value === "bigint" ? value.toString() : value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    return value.map(normalizeValue);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, normalizeValue(child)]),
  );
}

function parseLosslessJson(input: string): unknown {
  let position = 0;
  const whitespace = /[ \t\n\r]+/y;
  const number = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

  const skipWhitespace = () => {
    whitespace.lastIndex = position;
    const match = whitespace.exec(input);
    if (match) position = whitespace.lastIndex;
  };

  const parseString = () => {
    const start = position++;
    while (position < input.length) {
      if (input[position] === "\\") {
        position += 2;
      } else if (input[position++] === '"') {
        return JSON.parse(input.slice(start, position)) as string;
      }
    }
    throw new Error("Invalid JSON database value");
  };

  const parseValue = (): unknown => {
    skipWhitespace();
    const current = input[position];
    if (current === '"') return parseString();
    if (current === "{") {
      position++;
      skipWhitespace();
      const object: Record<string, unknown> = {};
      if (input[position] === "}") {
        position++;
        return object;
      }
      while (position < input.length) {
        skipWhitespace();
        if (input[position] !== '"') {
          throw new Error("Invalid JSON database value");
        }
        const key = parseString();
        skipWhitespace();
        if (input[position++] !== ":") {
          throw new Error("Invalid JSON database value");
        }
        const value = parseValue();
        Object.defineProperty(object, key, {
          configurable: true,
          enumerable: true,
          value,
          writable: true,
        });
        skipWhitespace();
        if (input[position] === "}") {
          position++;
          return object;
        }
        if (input[position++] !== ",") {
          throw new Error("Invalid JSON database value");
        }
      }
      throw new Error("Invalid JSON database value");
    }
    if (current === "[") {
      position++;
      skipWhitespace();
      const array: unknown[] = [];
      if (input[position] === "]") {
        position++;
        return array;
      }
      while (position < input.length) {
        array.push(parseValue());
        skipWhitespace();
        if (input[position] === "]") {
          position++;
          return array;
        }
        if (input[position++] !== ",") {
          throw new Error("Invalid JSON database value");
        }
      }
      throw new Error("Invalid JSON database value");
    }
    if (current === "t" && input.slice(position, position + 4) === "true") {
      position += 4;
      return true;
    }
    if (current === "f" && input.slice(position, position + 5) === "false") {
      position += 5;
      return false;
    }
    if (current === "n" && input.slice(position, position + 4) === "null") {
      position += 4;
      return null;
    }
    number.lastIndex = position;
    const match = number.exec(input);
    if (match) {
      position = number.lastIndex;
      const token = match[0];
      const parsed = Number(token);
      return Number.isSafeInteger(parsed) && String(parsed) === token
        ? parsed
        : token;
    }
    throw new Error("Invalid JSON database value");
  };

  try {
    const value = parseValue();
    skipWhitespace();
    if (position !== input.length) {
      throw new Error("Invalid JSON database value");
    }
    return normalizeValue(value);
  } catch {
    throw new Error("Invalid JSON database value");
  }
}

const timestampColumns = new Set([
  "created_at",
  "updated_at",
  "archived_at",
  "recorded_at",
  "performed_at",
]);

export function normalizeTimestamp(value: Date | string) {
  const normalized =
    value instanceof Date
      ? value.toISOString()
      : value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  if (Number.isNaN(new Date(normalized).getTime())) {
    throw new Error("Invalid timestamp database value");
  }
  return normalized;
}

function normalizeColumnValue(
  value: unknown,
  columnName: string,
  typeName: string | undefined,
) {
  const type = typeName?.toLowerCase() ?? "";
  if (
    typeof value === "string" &&
    ["int2", "smallint", "int4", "integer"].includes(type)
  ) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) {
      throw new Error("Invalid integer database value");
    }
    return parsed;
  }
  if (typeof value === "string" && (type === "json" || type === "jsonb")) {
    return parseLosslessJson(value);
  }
  if (
    (typeof value === "string" || value instanceof Date) &&
    (type === "timestamptz" ||
      type === "timestamp with time zone" ||
      timestampColumns.has(columnName))
  ) {
    return normalizeTimestamp(value);
  }
  return normalizeValue(value);
}

function normalizeRows(result: unknown): DatabaseRow[] {
  if (
    !result ||
    typeof result !== "object" ||
    !("rows" in result) ||
    !Array.isArray(result.rows)
  ) {
    throw new Error("Invalid database result");
  }
  const metadata =
    "columnMetadata" in result && Array.isArray(result.columnMetadata)
      ? result.columnMetadata
      : "fields" in result && Array.isArray(result.fields)
        ? result.fields.map((field) => {
            if (
              !field ||
              typeof field !== "object" ||
              !("name" in field) ||
              !("dataTypeID" in field) ||
              typeof field.dataTypeID !== "number"
            ) {
              return null;
            }
            return {
              name: field.name,
              typeName: postgresTypes[field.dataTypeID],
            };
          })
        : [];
  const rows = result.rows.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new Error("Invalid database row");
    }
    const normalized: DatabaseRow = {};
    for (const [key, value] of Object.entries(row)) {
      const column = metadata.find(
        (entry) =>
          entry &&
          typeof entry === "object" &&
          "name" in entry &&
          entry.name === key,
      );
      const typeName =
        column && "typeName" in column && typeof column.typeName === "string"
          ? column.typeName
          : undefined;
      normalized[key] = normalizeColumnValue(value, key, typeName);
    }
    return normalized;
  });
  const encoded = JSON.stringify(rows);
  if (encoded === undefined) throw new Error("Invalid database result");
  if (
    rows.some(
      (row) =>
        Buffer.byteLength(JSON.stringify(row) ?? "") > MAX_DATA_API_ROW_BYTES,
    )
  ) {
    throw new Error("Database row exceeds configured size limit");
  }
  if (Buffer.byteLength(encoded) > MAX_DATA_API_RESULT_BYTES) {
    throw new Error("Database result exceeds configured size limit");
  }
  return rows;
}

function sanitizedDatabaseOperationError() {
  return new Error("Database operation failed");
}

export function adaptDrizzleDatabase<
  TQueryResult extends PgQueryResultHKT,
  TSchema extends Record<string, unknown>,
>(db: PgDatabase<TQueryResult, TSchema>, retryReads = false): DatabaseAdapter {
  const execute = async (query: SQLWrapper | string) => {
    try {
      return { rows: normalizeRows(await db.execute(query)) };
    } catch {
      throw new Error("Database operation failed");
    }
  };
  const adapter: DatabaseAdapter = {
    execute,
    async transaction(callback) {
      try {
        return await db.transaction((transaction) =>
          callback(adaptDrizzleDatabase(transaction)),
        );
      } catch {
        throw new Error("Database transaction failed");
      }
    },
  };

  if (retryReads) {
    adapter.executeRead = async (query) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return { rows: normalizeRows(await db.execute(query)) };
        } catch (error) {
          if (!isDatabaseResumingException(error)) {
            throw sanitizedDatabaseOperationError();
          }
          if (attempt === 2) {
            throw new DatabaseUnavailableError();
          }
          const delay = 20 * 2 ** attempt + Math.floor(Math.random() * 21);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
      throw new DatabaseUnavailableError();
    };
  }

  return adapter;
}

export class DatabaseUnavailableError extends Error {
  constructor() {
    super("Database temporarily unavailable");
    this.name = "DatabaseUnavailableError";
  }
}

function isDatabaseResumingException(error: unknown): boolean {
  const visited = new Set<object>();
  const pending: unknown[] = [error];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);
    const candidate = value as Record<string, unknown>;
    if (
      candidate.name === "DatabaseResumingException" ||
      candidate.code === "DatabaseResumingException" ||
      candidate.Code === "DatabaseResumingException" ||
      candidate.__type === "DatabaseResumingException"
    ) {
      return true;
    }
    pending.push(candidate.cause, candidate.$response);
  }
  return false;
}

export type ConfiguredDatabase =
  | {
      mode: "tcp";
      db: NodePgDatabase;
      adapter: DatabaseAdapter;
      close(): Promise<void>;
    }
  | {
      mode: "data-api";
      db: AwsDataApiPgDatabase;
      adapter: DatabaseAdapter;
      close(): Promise<void>;
    };

export function createConfiguredDatabase(
  env: NodeJS.ProcessEnv,
  dataApiClient?: RDSDataClient,
): ConfiguredDatabase {
  const config = parseDatabaseConfig(env);
  if (config.mode === "tcp") {
    pg.types.setTypeParser(114, "text", (value) => value);
    pg.types.setTypeParser(3802, "text", (value) => value);
    const pool = new pg.Pool({
      connectionString: config.url,
      connectionTimeoutMillis: 2000,
    });
    const db = postgresDrizzle(pool);
    return {
      mode: config.mode,
      db,
      adapter: adaptDrizzleDatabase(db),
      close: () => pool.end(),
    };
  }

  const client =
    dataApiClient ??
    new RDSDataClient({
      region: config.region,
      maxAttempts: 1,
    });
  client.middlewareStack.add(
    (next) => async (args) => {
      const input = args.input as ExecuteStatementCommandInput;
      if (typeof input.sql === "string" && Array.isArray(input.parameters)) {
        Object.assign(input, losslessDataApiInput(input));
      }
      return next(args);
    },
    {
      step: "initialize",
      name: "torqueTendLosslessDataApiNumbers",
    },
  );
  const db = dataApiDrizzle({
    client,
    database: config.database,
    resourceArn: config.clusterArn,
    secretArn: config.secretArn,
  });
  return {
    mode: config.mode,
    db,
    adapter: adaptDrizzleDatabase(db, true),
    close: async () => client.destroy(),
  };
}
