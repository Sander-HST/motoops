import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { TextDecoder } from "node:util";
import { fileURLToPath, URL } from "node:url";
import { test } from "node:test";
import { RDSDataClient } from "@aws-sdk/client-rds-data";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/aws-data-api/pg";
import {
  adaptDrizzleDatabase,
  createConfiguredDatabase,
  DatabaseUnavailableError,
  losslessDataApiInput,
  normalizeTimestamp,
  parseDatabaseConfig,
} from "../dist/db/adapter.js";
import { Database, MaintenanceService } from "../dist/app.js";
import { runMigrations } from "../dist/db/migration.js";
import { encodePaginationCursor, forPrincipal } from "../dist/db/store.js";
import { MutationBoundary } from "../dist/mutations.js";

const dataApiEnv = {
  DB_MODE: "data-api",
  DB_CLUSTER_ARN:
    "arn:aws:rds:eu-west-1:123456789012:cluster:synthetic-cluster",
  DB_SECRET_ARN:
    "arn:aws:secretsmanager:eu-west-1:123456789012:secret:synthetic-secret",
  DB_NAME: "synthetic",
  AWS_REGION: "eu-west-1",
};

function fixture(handler, retryReads = false) {
  const calls = [];
  const db = drizzle({
    client: {
      async send(command) {
        calls.push({ type: command.constructor.name, input: command.input });
        return handler(command);
      },
    },
    database: "synthetic",
    resourceArn: "synthetic-cluster",
    secretArn: "synthetic-secret",
  });
  return { db, adapter: adaptDrizzleDatabase(db, retryReads), calls };
}

test("database mode configuration validates required fields and ARN regions", () => {
  assert.deepEqual(parseDatabaseConfig(dataApiEnv), {
    mode: "data-api",
    clusterArn: dataApiEnv.DB_CLUSTER_ARN,
    secretArn: dataApiEnv.DB_SECRET_ARN,
    database: "synthetic",
    region: "eu-west-1",
  });
  assert.throws(() => parseDatabaseConfig({ ...dataApiEnv, DB_NAME: "" }));
  assert.throws(() => parseDatabaseConfig({ ...dataApiEnv, DB_MODE: "auto" }));
  assert.throws(() =>
    parseDatabaseConfig({
      ...dataApiEnv,
      AWS_REGION: "us-east-1",
    }),
  );
  assert.throws(() => parseDatabaseConfig({ DB_MODE: "data-api" }));
  assert.equal(
    parseDatabaseConfig({ DATABASE_URL: "postgresql://localhost/db" }).mode,
    "tcp",
  );
  for (const environment of [
    { NODE_ENV: "production" },
    { AWS_LAMBDA_FUNCTION_NAME: "synthetic" },
    { AWS_LAMBDA_RUNTIME_API: "synthetic" },
    { AWS_EXECUTION_ENV: "AWS_Lambda_nodejs24.x" },
  ]) {
    assert.throws(() =>
      parseDatabaseConfig({
        ...environment,
        DATABASE_URL: "postgresql://localhost/db",
      }),
    );
    assert.throws(() =>
      parseDatabaseConfig({
        ...environment,
        DB_MODE: "tcp",
        DATABASE_URL: "postgresql://localhost/db",
      }),
    );
  }
});

test("configured Data API adapter uses the pinned Drizzle driver without AWS calls", async () => {
  const calls = [];
  let closed = false;
  const mockClient = new RDSDataClient({
    region: "eu-west-1",
    credentials: { accessKeyId: "synthetic", secretAccessKey: "synthetic" },
    endpoint: "http://offline.test",
    requestHandler: {
      async handle(request) {
        calls.push(JSON.parse(new TextDecoder().decode(request.body)));
        return {
          response: {
            statusCode: 200,
            headers: { "content-type": "application/x-amz-json-1.1" },
            body: Buffer.from(
              JSON.stringify({
                columnMetadata: [{ name: "value", typeName: "int8" }],
                records: [[{ stringValue: "9007199254740993" }]],
              }),
            ),
          },
        };
      },
      destroy() {
        closed = true;
      },
    },
  });
  const configured = createConfiguredDatabase(dataApiEnv, mockClient);
  assert.equal(configured.mode, "data-api");
  assert.deepEqual((await configured.adapter.execute(sql`select ${1}`)).rows, [
    { value: "9007199254740993" },
  ]);
  assert.equal(calls[0].resourceArn, dataApiEnv.DB_CLUSTER_ARN);
  assert.equal(calls[0].secretArn, dataApiEnv.DB_SECRET_ARN);
  assert.equal(calls[0].database, dataApiEnv.DB_NAME);
  assert.deepEqual(calls[0].resultSetOptions, {
    decimalReturnType: "STRING",
    longReturnType: "STRING",
  });
  await configured.close();
  assert.equal(closed, true);
});

test("HTTP Database selects Data API explicitly and never falls back to TCP", async () => {
  const keys = [
    "DB_MODE",
    "DATABASE_URL",
    "DB_CLUSTER_ARN",
    "DB_SECRET_ARN",
    "DB_NAME",
    "AWS_REGION",
    "AUTH_MODE",
  ];
  const previous = Object.fromEntries(
    keys.map((key) => [key, process.env[key]]),
  );
  try {
    process.env.DB_MODE = dataApiEnv.DB_MODE;
    process.env.DB_CLUSTER_ARN = dataApiEnv.DB_CLUSTER_ARN;
    process.env.DB_SECRET_ARN = dataApiEnv.DB_SECRET_ARN;
    process.env.DB_NAME = dataApiEnv.DB_NAME;
    process.env.AWS_REGION = dataApiEnv.AWS_REGION;
    process.env.AUTH_MODE = "cognito";
    const database = new Database();
    assert.equal(database.pool, undefined);
    assert.equal(typeof database.adapter.executeRead, "function");
    await database.onApplicationShutdown();

    delete process.env.AUTH_MODE;
    assert.throws(
      () => new Database(),
      /Data API is available to the migration runner and adapter tests only/,
    );
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test("only explicit non-transactional safe reads retry DatabaseResumingException", async () => {
  let executions = 0;
  const { adapter, calls } = fixture((command) => {
    if (command.constructor.name !== "ExecuteStatementCommand") return {};
    executions++;
    if (executions < 3) {
      const error = new Error("sensitive upstream details");
      error.name = "DatabaseResumingException";
      throw error;
    }
    return {
      columnMetadata: [{ name: "value", typeName: "integer" }],
      records: [[{ longValue: 1 }]],
    };
  }, true);
  assert.deepEqual((await adapter.executeRead(sql`select 1 as value`)).rows, [
    { value: 1 },
  ]);
  assert.equal(executions, 3);
  assert.equal(
    calls.filter(({ type }) => type === "ExecuteStatementCommand").length,
    3,
  );

  executions = 0;
  calls.length = 0;
  const resuming = new Error("sensitive upstream details");
  resuming.name = "DatabaseResumingException";
  const noRetry = fixture((command) => {
    if (command.constructor.name === "ExecuteStatementCommand") {
      executions++;
      throw resuming;
    }
    return { transactionId: "synthetic-transaction" };
  }, true);
  await assert.rejects(
    noRetry.adapter.execute(sql`select 1`),
    (error) =>
      error.message === "Database operation failed" &&
      !error.message.includes("sensitive"),
  );
  assert.equal(executions, 1);

  executions = 0;
  const noTransactionRetry = fixture((command) => {
    if (command.constructor.name === "ExecuteStatementCommand") {
      executions++;
      throw resuming;
    }
    if (command.constructor.name === "BeginTransactionCommand") {
      return { transactionId: "synthetic-transaction" };
    }
    return {};
  }, true);
  await assert.rejects(
    noTransactionRetry.adapter.transaction((transaction) =>
      transaction.execute(sql`select 1`),
    ),
    /Database transaction failed/,
  );
  assert.equal(executions, 1);

  executions = 0;
  const exhaustedRead = fixture((command) => {
    if (command.constructor.name === "ExecuteStatementCommand") {
      executions++;
      throw resuming;
    }
    return {};
  }, true);
  await assert.rejects(
    exhaustedRead.adapter.executeRead(sql`select 1`),
    (error) =>
      error instanceof DatabaseUnavailableError &&
      error.message === "Database temporarily unavailable" &&
      !JSON.stringify(error).includes("sensitive"),
  );
  assert.equal(executions, 3);
});

test("Data API results normalize exact numeric values, dates, JSON, nulls and arrays", async () => {
  const { adapter, calls } = fixture(() => ({
    columnMetadata: [
      { name: "decimal_value", typeName: "numeric" },
      { name: "bigint_value", typeName: "int8" },
      { name: "kilometers", typeName: "integer" },
      { name: "recorded_at", typeName: "timestamptz" },
      { name: "optional", typeName: "text" },
      { name: "id", typeName: "uuid" },
      { name: "document", typeName: "jsonb" },
      { name: "tags", typeName: "_text" },
    ],
    records: [
      [
        { stringValue: "123456789012345.67" },
        { stringValue: "9007199254740993" },
        { stringValue: "2147483647" },
        { stringValue: "2025-01-01T10:00:00.000Z" },
        { isNull: true },
        { stringValue: "a0b1c2d3-e4f5-4678-9012-abcdefabcdef" },
        {
          stringValue:
            '{ "nested" : [1, true], "large" : 9007199254740993, "decimal" : 1.234567890123456789 }',
        },
        { arrayValue: { stringValues: ["a", "b"] } },
      ],
    ],
  }));
  const result = await adapter.execute(sql`select ${"hostile'; select 1;--"}`);
  assert.equal(result.rows[0].decimal_value, "123456789012345.67");
  assert.equal(result.rows[0].bigint_value, "9007199254740993");
  assert.equal(result.rows[0].kilometers, 2147483647);
  assert.equal(result.rows[0].recorded_at, "2025-01-01T10:00:00.000Z");
  assert.equal(
    normalizeTimestamp("2025-01-01 10:00:00.123456+00"),
    "2025-01-01T10:00:00.123456+00:00",
  );
  assert.equal(result.rows[0].optional, null);
  assert.equal(result.rows[0].id, "a0b1c2d3-e4f5-4678-9012-abcdefabcdef");
  assert.deepEqual(result.rows[0].document, {
    nested: [1, true],
    large: "9007199254740993",
    decimal: "1.234567890123456789",
  });
  assert.deepEqual(result.rows[0].tags, ["a", "b"]);
  assert.equal(calls[0].input.sql.includes("hostile"), false);
  assert.deepEqual(calls[0].input.parameters[0].value, {
    stringValue: "hostile'; select 1;--",
  });
});

test("lossless Data API results request string decimals and 64-bit integers", () => {
  assert.deepEqual(
    losslessDataApiInput({
      sql: "select 1",
      resultSetOptions: { decimalReturnType: "DOUBLE_OR_LONG" },
    }).resultSetOptions,
    { decimalReturnType: "STRING", longReturnType: "STRING" },
  );
});

test("adapter transactions preserve transaction IDs and sanitize SDK failures", async () => {
  const { adapter, calls } = fixture((command) => {
    if (command.constructor.name === "BeginTransactionCommand") {
      return { transactionId: "synthetic-transaction" };
    }
    if (
      command.constructor.name === "ExecuteStatementCommand" &&
      command.input.sql.includes("sensitive")
    ) {
      throw new Error("sensitive SQL and parameter details");
    }
    return {};
  });
  await adapter.transaction((transaction) =>
    transaction.execute(sql`select ${1}`),
  );
  assert.deepEqual(
    calls.map(({ type }) => type),
    [
      "BeginTransactionCommand",
      "ExecuteStatementCommand",
      "CommitTransactionCommand",
    ],
  );
  assert.equal(calls[1].input.transactionId, "synthetic-transaction");
  assert.equal(calls[2].input.transactionId, "synthetic-transaction");

  calls.length = 0;
  await assert.rejects(
    adapter.transaction((transaction) =>
      transaction.execute(sql`select 'sensitive'`),
    ),
    (error) =>
      error.message === "Database transaction failed" &&
      !error.message.includes("sensitive"),
  );
  assert.deepEqual(
    calls.map(({ type }) => type),
    [
      "BeginTransactionCommand",
      "ExecuteStatementCommand",
      "RollbackTransactionCommand",
    ],
  );
});

test("mutation boundary maps mocked Data API commit failures as unknown", async () => {
  const { adapter, calls } = fixture((command) => {
    if (command.constructor.name === "BeginTransactionCommand") {
      return { transactionId: "synthetic-transaction" };
    }
    if (command.constructor.name === "CommitTransactionCommand") {
      throw new Error("sensitive commit details");
    }
    if (command.constructor.name === "ExecuteStatementCommand") {
      return {
        columnMetadata: [{ name: "fingerprint", typeName: "text" }],
        records: [[{ stringValue: "synthetic" }]],
      };
    }
    return {};
  });
  const boundary = new MutationBoundary(adapter);
  await assert.rejects(
    boundary.execute(
      { userId: randomUUID() },
      "createMotorcycle",
      "key",
      { name: "Bike" },
      async () => ({ id: randomUUID() }),
    ),
    (error) =>
      error.extensions.code === "MUTATION_OUTCOME_UNKNOWN" &&
      !error.message.includes("sensitive"),
  );
  assert.equal(calls[0].type, "BeginTransactionCommand");
  assert.ok(
    calls
      .filter((call) => call.type === "ExecuteStatementCommand")
      .every((call) => call.input.transactionId === "synthetic-transaction"),
  );
  assert.ok(calls.some((call) => call.type === "CommitTransactionCommand"));
});

test("maintenance service uses one Data API transaction for update checks and ledger", async () => {
  const ruleId = randomUUID();
  const { adapter, calls } = fixture((command) => {
    if (command.constructor.name === "BeginTransactionCommand") {
      return { transactionId: "rule-transaction" };
    }
    if (command.constructor.name !== "ExecuteStatementCommand") return {};
    const text = command.input.sql;
    if (/insert into mutation_operations/i.test(text)) {
      return {
        columnMetadata: [{ name: "fingerprint", typeName: "text" }],
        records: [[{ stringValue: "claimed" }]],
      };
    }
    if (/maintenance_templates/i.test(text)) {
      return {
        columnMetadata: [
          { name: "id", typeName: "uuid" },
          { name: "name", typeName: "text" },
          { name: "interval_km", typeName: "int4" },
          { name: "interval_months", typeName: "int4" },
          { name: "created_at", typeName: "timestamptz" },
        ],
        records: [
          [
            { stringValue: ruleId },
            { stringValue: "Rule" },
            { longValue: 1000 },
            { longValue: 6 },
            { stringValue: "2025-01-01 00:00:00+00" },
          ],
        ],
      };
    }
    return { columnMetadata: [], records: [] };
  }, true);
  const service = new MaintenanceService({ adapter });
  const result = await service.updateRule(
    { userId: randomUUID() },
    ruleId,
    { intervalMonths: 6 },
    "rule-key",
  );
  assert.equal(result.id, ruleId);
  const statements = calls.filter(
    (call) => call.type === "ExecuteStatementCommand",
  );
  assert.equal(statements.length, 4);
  assert.ok(
    statements.every((call) => call.input.transactionId === "rule-transaction"),
  );
  assert.match(
    statements[1].input.sql,
    /select \* from "maintenance_templates"/i,
  );
  assert.match(statements[2].input.sql, /update "maintenance_templates"/i);
  assert.match(statements[3].input.sql, /update mutation_operations/i);
  assert.ok(calls.some((call) => call.type === "CommitTransactionCommand"));
});

test("repository pagination is owner-scoped, bounded and keyset-ordered", async () => {
  const { adapter, calls } = fixture(() => ({
    columnMetadata: [],
    records: [],
  }));
  const repository = forPrincipal(adapter, {
    userId: "a0b1c2d3-e4f5-4678-9012-abcdefabcdef",
  });
  await repository.listMotorcycles(false, { limit: 2 });
  assert.match(calls[0].input.sql, /owner_id = :1/);
  assert.match(calls[0].input.sql, /order by created_at, id/);
  assert.match(calls[0].input.sql, /limit :\d+/);
  assert.deepEqual(calls[0].input.parameters.at(-1).value, { longValue: 2 });

  const cursor = encodePaginationCursor([
    "2025-01-01T00:00:00.000Z",
    "a0b1c2d3-e4f5-4678-9012-abcdefabcdef",
  ]);
  await repository.listMotorcycles(false, { limit: 10, cursor });
  assert.match(calls[1].input.sql, /\(created_at, id\) > \(/);
  assert.equal(
    calls[1].input.parameters.some(({ value }) => value.stringValue === cursor),
    false,
  );
  await assert.rejects(repository.list("motorcycles", { limit: 101 }));
  await assert.rejects(
    repository.list("motorcycles", {
      cursor: Buffer.from("invalid").toString("base64url"),
    }),
  );
});

test("oversized rows and SDK errors never expose raw database details", async () => {
  const oversized = fixture(() => ({
    columnMetadata: [{ name: "value", typeName: "text" }],
    records: [[{ stringValue: "x".repeat(61 * 1024) }]],
  }));
  await assert.rejects(
    oversized.adapter.execute(sql`select 1`),
    (error) => error.message === "Database operation failed",
  );

  const failed = fixture(() => {
    throw new Error("private query and secret parameter");
  });
  await assert.rejects(
    failed.adapter.execute(sql`select ${"secret"}`),
    (error) =>
      error.message === "Database operation failed" &&
      !error.message.includes("secret"),
  );

  const unsafe = fixture(() => ({
    columnMetadata: [{ name: "value", typeName: "int8" }],
    records: [[{ longValue: 9007199254740992 }]],
  }));
  await assert.rejects(
    unsafe.adapter.execute(sql`select 1`),
    (error) => error.message === "Database operation failed",
  );
});

test("Data API migrations use the actual Drizzle migrator and transaction protocol", async () => {
  const { db, calls } = fixture((command) => {
    if (command.constructor.name === "BeginTransactionCommand") {
      return { transactionId: `migration-${randomUUID()}` };
    }
    return {};
  });
  await runMigrations(
    { mode: "data-api", db },
    fileURLToPath(new URL("../drizzle", import.meta.url)),
  );
  assert.ok(calls.some(({ type }) => type === "BeginTransactionCommand"));
  assert.ok(calls.some(({ type }) => type === "ExecuteStatementCommand"));
  assert.ok(calls.some(({ type }) => type === "CommitTransactionCommand"));
  const transactionalCalls = calls.filter(({ input }) => input.transactionId);
  assert.ok(
    transactionalCalls.every(({ input }) =>
      input.transactionId.startsWith("migration-"),
    ),
  );
  assert.ok(
    transactionalCalls.some(({ type }) => type === "ExecuteStatementCommand"),
  );
});
