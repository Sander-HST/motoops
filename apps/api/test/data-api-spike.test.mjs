import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/aws-data-api/pg";

function fixture(handler) {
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
  return { db, calls };
}

test("Data API driver parameterizes SQL and maps mock response fields", async () => {
  const { db, calls } = fixture(() => ({
    columnMetadata: [{ name: "value" }, { name: "missing" }, { name: "tags" }],
    records: [
      [
        { stringValue: "123456789012345.67" },
        { isNull: true },
        { arrayValue: { stringValues: ["a", "b"] } },
      ],
    ],
  }));
  const input = "'; select 'not sql";
  const result = await db.execute(sql`select ${input} as value`);
  assert.deepEqual(result.rows, [
    { value: "123456789012345.67", missing: null, tags: ["a", "b"] },
  ]);
  assert.match(calls[0].input.sql, /:1/);
  assert.equal(calls[0].input.sql.includes(input), false);
  assert.deepEqual(calls[0].input.parameters[0].value, { stringValue: input });
});

test("Data API driver forwards transaction IDs and propagates mock failures", async () => {
  const { db, calls } = fixture((command) => {
    if (command.constructor.name === "BeginTransactionCommand")
      return { transactionId: "synthetic-transaction" };
    if (
      command.constructor.name === "ExecuteStatementCommand" &&
      command.input.sql.includes("fail")
    )
      throw new Error("synthetic database failure");
    return {};
  });
  await db.transaction(async (tx) => {
    await tx.execute(sql`select ${1}`);
  });
  assert.deepEqual(
    calls.map((call) => call.type),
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
    db.transaction(async (tx) => tx.execute(sql`select 'fail'`)),
    (error) => error.cause?.message === "synthetic database failure",
  );
  assert.deepEqual(
    calls.map((call) => call.type),
    [
      "BeginTransactionCommand",
      "ExecuteStatementCommand",
      "RollbackTransactionCommand",
    ],
  );
  assert.equal(calls[2].input.transactionId, "synthetic-transaction");
});

test("Data API driver exposes malformed metadata and unsupported raw array parameters", async () => {
  const { db } = fixture(() => ({
    columnMetadata: [{}],
    records: [[{ stringValue: "x" }]],
  }));
  await assert.rejects(db.execute(sql`select 1`), /no column name/);
  await assert.rejects(
    db.execute(sql`select ${sql.param(["a", "b"])}`),
    /Unknown type/,
  );
});

test("Data API driver preserves mocked service errors without retrying", async () => {
  for (const name of [
    "DatabaseResumingException",
    "StatementTimeoutException",
    "AccessDeniedException",
  ]) {
    const failure = Object.assign(new Error("synthetic failure"), { name });
    const { db, calls } = fixture(() => {
      throw failure;
    });
    await assert.rejects(
      db.execute(sql`select ${1}`),
      (error) => error.cause === failure,
    );
    assert.equal(calls.length, 1);
  }
});
