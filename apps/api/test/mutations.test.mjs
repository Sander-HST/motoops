import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import pg from "pg";
import { createConfiguredDatabase } from "../dist/db/adapter.js";
import { runMigrations } from "../dist/db/migration.js";
import { forPrincipal } from "../dist/db/store.js";
import { MutationBoundary } from "../dist/mutations.js";

test("reconciliation reads retry at most once without retrying writes", async () => {
  let reads = 0;
  const principal = { userId: randomUUID() };
  const boundary = new MutationBoundary({
    async execute() {
      reads++;
      throw new Error("synthetic read failure");
    },
    async transaction() {
      throw new Error("unexpected write");
    },
  });
  await assert.rejects(
    boundary.status(principal, "createMotorcycle", "key"),
    (error) => error.extensions.code === "RECONCILIATION_UNAVAILABLE",
  );
  assert.equal(reads, 2);
});

test(
  "rollback, ambiguous commit and recovery use the same durable key",
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      "Set TEST_DATABASE_URL to a dedicated test database",
  },
  async () => {
    const url = process.env.TEST_DATABASE_URL;
    const configured = createConfiguredDatabase({ DATABASE_URL: url });
    const pool = new pg.Pool({ connectionString: url });
    let userId;
    try {
      await runMigrations(
        { mode: "tcp", db: configured.db },
        fileURLToPath(new URL("../drizzle", import.meta.url)),
      );
      userId = (
        await pool.query("insert into users(subject) values($1) returning id", [
          `test:${randomUUID()}`,
        ])
      ).rows[0].id;
      const principal = { userId };
      const boundary = new MutationBoundary(configured.adapter);
      const perform = async (tx, input) => {
        const row = await forPrincipal(tx, principal).create(
          "motorcycles",
          input,
        );
        return { id: row.id };
      };
      const input = { name: "Synthetic bike" };
      await assert.rejects(
        boundary.execute(
          principal,
          "createMotorcycle",
          "rollback",
          input,
          async (tx, value) => {
            await perform(tx, value);
            throw new Error("synthetic domain failure");
          },
        ),
        (error) => error.extensions.code === "MUTATION_OUTCOME_UNKNOWN",
      );
      assert.equal(
        (await boundary.status(principal, "createMotorcycle", "rollback"))
          .state,
        "NOT_FOUND",
      );
      assert.equal(
        (
          await pool.query(
            "select count(*)::int as count from motorcycles where owner_id=$1",
            [userId],
          )
        ).rows[0].count,
        0,
      );
      const recovered = await boundary.execute(
        principal,
        "createMotorcycle",
        "rollback",
        input,
        perform,
      );
      assert.ok(recovered.id);

      const lostResponse = new MutationBoundary({
        execute: configured.adapter.execute,
        async transaction(callback) {
          await configured.adapter.transaction(callback);
          throw new Error("synthetic lost commit response");
        },
      });
      await assert.rejects(
        lostResponse.execute(
          principal,
          "createMotorcycle",
          "lost",
          input,
          perform,
        ),
        (error) => error.extensions.code === "MUTATION_OUTCOME_UNKNOWN",
      );
      const committed = await boundary.status(
        principal,
        "createMotorcycle",
        "lost",
      );
      assert.equal(committed.state, "COMMITTED");
      const replay = await boundary.execute(
        principal,
        "createMotorcycle",
        "lost",
        input,
        perform,
      );
      assert.equal(replay.id, JSON.parse(committed.result).id);
      assert.equal(
        (
          await pool.query(
            "select count(*)::int as count from motorcycles where owner_id=$1",
            [userId],
          )
        ).rows[0].count,
        2,
      );

      const previous = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      try {
        await assert.rejects(
          boundary.execute(principal, "createMotorcycle", null, input, perform),
          (error) => error.extensions.code === "IDEMPOTENCY_KEY_REQUIRED",
        );
      } finally {
        if (previous === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previous;
      }
    } finally {
      if (userId) await pool.query("delete from users where id=$1", [userId]);
      await configured.close();
      await pool.end();
    }
  },
);
