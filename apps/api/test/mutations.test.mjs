import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { test } from "node:test";
import { setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";
import pg from "pg";
import { MaintenanceService } from "../dist/app.js";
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

test("maintenance rule mutations require keys outside explicit local mock", async () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    AUTH_MODE: process.env.AUTH_MODE,
  };
  process.env.NODE_ENV = "test";
  process.env.AUTH_MODE = "mock";
  const service = new MaintenanceService({
    adapter: {
      async execute() {
        throw new Error("unexpected database operation");
      },
      async transaction() {
        throw new Error("unexpected transaction");
      },
    },
  });
  const principal = { userId: randomUUID() };
  try {
    for (const action of [
      () => service.createRule(principal, { name: "Rule", intervalKm: 100 }),
      () => service.updateRule(principal, randomUUID(), { name: "Rule" }),
      () => service.deleteRule(principal, randomUUID()),
    ]) {
      await assert.rejects(
        action(),
        (error) => error.extensions.code === "IDEMPOTENCY_KEY_REQUIRED",
      );
    }
    await assert.rejects(
      service.createRule(principal, { name: "Invalid" }, "key"),
      (error) => error.extensions.code === "BAD_USER_INPUT",
    );
    await assert.rejects(
      service.updateRule(principal, randomUUID(), { name: null }, "key"),
      (error) => error.extensions.code === "BAD_USER_INPUT",
    );
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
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

      const odometerInput = {
        motorcycleId: recovered.id,
        kilometers: 123,
        recordedAt: "2025-01-01T00:00:00Z",
      };
      const addReading = async (tx, value) => {
        const row = await forPrincipal(tx, principal).addOdometerReading(value);
        return { id: row.id };
      };
      await assert.rejects(
        lostResponse.execute(
          principal,
          "addOdometerReading",
          "lost-reading",
          odometerInput,
          addReading,
        ),
        (error) => error.extensions.code === "MUTATION_OUTCOME_UNKNOWN",
      );
      const readingStatus = await boundary.status(
        principal,
        "addOdometerReading",
        "lost-reading",
      );
      const readingReplay = await boundary.execute(
        principal,
        "addOdometerReading",
        "lost-reading",
        odometerInput,
        addReading,
      );
      assert.equal(readingReplay.id, JSON.parse(readingStatus.result).id);
      assert.equal(
        (
          await pool.query(
            "select count(*)::int as count from odometer_readings where motorcycle_id=$1",
            [recovered.id],
          )
        ).rows[0].count,
        1,
      );

      let releaseFirst;
      let firstClaimed;
      const claimed = new Promise((resolve) => {
        firstClaimed = resolve;
      });
      const release = new Promise((resolve) => {
        releaseFirst = resolve;
      });
      const inFlight = boundary.execute(
        principal,
        "createMotorcycle",
        "in-flight",
        input,
        async (tx, value) => {
          const result = await perform(tx, value);
          firstClaimed();
          await release;
          return result;
        },
      );
      await claimed;
      const duplicate = boundary.execute(
        principal,
        "createMotorcycle",
        "in-flight",
        input,
        perform,
      );
      try {
        assert.equal(
          await Promise.race([
            duplicate.then(() => "finished"),
            new Promise((resolve) => setTimeout(() => resolve("waiting"), 50)),
          ]),
          "waiting",
        );
      } finally {
        releaseFirst();
      }
      assert.deepEqual(await inFlight, await duplicate);

      const ruleInput = { name: "Synthetic maintenance", intervalKm: 1000 };
      const rules = new MaintenanceService({ adapter: configured.adapter });
      const failingRules = new MaintenanceService({
        adapter: {
          execute: configured.adapter.execute,
          async transaction(callback) {
            return configured.adapter.transaction(async (tx) => {
              await callback(tx);
              throw new Error("synthetic rollback");
            });
          },
        },
      });
      await assert.rejects(
        failingRules.createRule(principal, ruleInput, "rule-rollback"),
        (error) => error.extensions.code === "MUTATION_OUTCOME_UNKNOWN",
      );
      assert.equal(
        (
          await boundary.status(
            principal,
            "createMaintenanceTemplate",
            "rule-rollback",
          )
        ).state,
        "NOT_FOUND",
      );
      assert.equal(
        (
          await pool.query(
            "select count(*)::int as count from maintenance_templates where owner_id=$1",
            [userId],
          )
        ).rows[0].count,
        0,
      );
      const createdRule = await rules.createRule(
        principal,
        ruleInput,
        "rule-rollback",
      );
      assert.deepEqual(
        await rules.createRule(principal, ruleInput, "rule-rollback"),
        createdRule,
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
