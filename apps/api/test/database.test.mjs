import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import pg from "pg";
import {
  createConfiguredDatabase,
  normalizeTimestamp,
} from "../dist/db/adapter.js";
import { runMigrations } from "../dist/db/migration.js";
import { encodePaginationCursor, forPrincipal } from "../dist/db/store.js";

const url = process.env.TEST_DATABASE_URL;

test(
  "migrations, validation and tenant isolation",
  { skip: !url && "Set TEST_DATABASE_URL to a dedicated test database" },
  async () => {
    const configured = createConfiguredDatabase({
      DB_MODE: "tcp",
      DATABASE_URL: url,
    });
    const pool = new pg.Pool({ connectionString: url });
    const db = configured.db;
    const ids = [];
    try {
      const migrationsFolder = fileURLToPath(
        new URL("../drizzle", import.meta.url),
      );
      await runMigrations({ mode: "tcp", db }, migrationsFolder);
      await runMigrations({ mode: "tcp", db }, migrationsFolder);
      for (let i = 0; i < 2; i++) {
        const { rows } = await pool.query(
          "insert into users (subject) values ($1) returning id",
          [`test:${randomUUID()}`],
        );
        ids.push(rows[0].id);
      }

      assert.throws(() => forPrincipal(db, {}));
      assert.throws(() => forPrincipal(db, { userId: "invalid" }));
      const repository = configured.adapter;
      const a = forPrincipal(repository, { userId: ids[0] });
      const b = forPrincipal(repository, { userId: ids[1] });
      const hostile = "'; select 'not sql";
      const values = await repository.execute(sql`
        select ${"123456789012345.67"}::numeric as decimal_value,
          ${"9007199254740993"}::bigint as bigint_value,
          ${"2025-01-01T12:00:00+02:00"}::timestamptz as timestamp_value,
          ${ids[0]}::uuid as uuid_value,
          ${`{"text":${JSON.stringify(hostile)},"large":9007199254740993,"decimal":1.234567890123456789}`}::jsonb as json_value,
          array['a', 'b']::text[] as array_value,
          null::text as null_value
      `);
      assert.equal(values.rows[0].decimal_value, "123456789012345.67");
      assert.equal(values.rows[0].bigint_value, "9007199254740993");
      assert.equal(
        new Date(values.rows[0].timestamp_value).toISOString(),
        "2025-01-01T10:00:00.000Z",
      );
      assert.equal(values.rows[0].uuid_value, ids[0]);
      assert.deepEqual(values.rows[0].json_value, {
        text: hostile,
        large: "9007199254740993",
        decimal: "1.234567890123456789",
      });
      assert.deepEqual(values.rows[0].array_value, ["a", "b"]);
      assert.equal(values.rows[0].null_value, null);
      const bike = await a.create("motorcycles", { name: "Bike A" });
      const secondBike = await a.create("motorcycles", { name: "Bike A2" });
      const bikeB = await b.create("motorcycles", { name: "Bike B" });
      const firstMotorcyclePage = await a.listMotorcycles(false, { limit: 1 });
      assert.equal(firstMotorcyclePage.length, 1);
      const motorcycleCursor = encodePaginationCursor([
        normalizeTimestamp(firstMotorcyclePage[0].created_at),
        firstMotorcyclePage[0].id,
      ]);
      const secondMotorcyclePage = await a.listMotorcycles(false, {
        limit: 1,
        cursor: motorcycleCursor,
      });
      assert.equal(secondMotorcyclePage.length, 1);
      assert.notEqual(secondMotorcyclePage[0].id, firstMotorcyclePage[0].id);
      assert.ok(
        !(
          await b.listMotorcycles(false, {
            limit: 10,
            cursor: motorcycleCursor,
          })
        ).some((row) => row.id === bike.id || row.id === secondBike.id),
      );
      await assert.rejects(a.list("motorcycles", { limit: 101 }));
      const template = await a.create("maintenanceTemplates", {
        name: "Service",
        intervalKm: 5000,
      });
      await assert.rejects(
        a.create("maintenanceTemplates", { name: "Missing interval" }),
      );
      await assert.rejects(
        a.create("maintenanceTemplates", {
          name: "Excessive calendar interval",
          intervalMonths: 12001,
        }),
      );
      assert.equal(
        await a.update("maintenanceTemplates", template.id, {
          intervalKm: null,
          intervalMonths: null,
        }),
        null,
      );
      const { rows: legacyRows } = await pool.query(
        `insert into maintenance_templates (owner_id, name)
         values ($1, 'Legacy rule') returning id`,
        [ids[0]],
      );
      const renamedLegacy = await a.update(
        "maintenanceTemplates",
        legacyRows[0].id,
        { name: "Renamed legacy rule" },
      );
      assert.equal(renamedLegacy.name, "Renamed legacy rule");
      assert.equal(renamedLegacy.interval_km, null);
      assert.equal(renamedLegacy.interval_months, null);
      const repair = await a.create("repairs", {
        motorcycleId: bike.id,
        description: "Repair",
      });
      const supplier = await a.create("suppliers", { name: "Supplier" });
      const fixtures = [
        ["motorcycles", bike, { name: "New bike" }],
        ["maintenanceTemplates", template, { name: "New template" }],
        [
          "maintenanceEvents",
          await a.create("maintenanceEvents", {
            motorcycleId: bike.id,
            templateId: template.id,
            description: "Service",
            performedAt: "2025-01-01T00:00:00Z",
          }),
          { description: "New service" },
        ],
        ["repairs", repair, { description: "New repair" }],
        ["suppliers", supplier, { name: "New supplier" }],
        [
          "parts",
          await a.create("parts", {
            name: "Part",
            supplierId: supplier.id,
            repairId: repair.id,
          }),
          { name: "New part" },
        ],
      ];

      for (const [entity, row, patch] of fixtures) {
        assert.equal((await a.get(entity, row.id)).id, row.id);
        assert.ok((await a.list(entity)).some((item) => item.id === row.id));
        assert.equal(await b.get(entity, row.id), null);
        assert.ok(!(await b.list(entity)).some((item) => item.id === row.id));
        assert.equal(await b.update(entity, row.id, patch), null);
        assert.equal((await a.update(entity, row.id, patch)).id, row.id);
        assert.equal(
          (await a.get(entity, row.id))[Object.keys(patch)[0]],
          Object.values(patch)[0],
        );
        assert.equal(await b.delete(entity, row.id), false);
      }
      assert.equal(
        await b.update("motorcycles", bike.id, { name: "Stolen" }),
        null,
      );
      assert.equal(
        (await a.update("motorcycles", bike.id, { name: "Updated" })).name,
        "Updated",
      );
      assert.equal((await a.get("motorcycles", bike.id)).name, "Updated");
      assert.equal(await a.get("motorcycles", bikeB.id), null);
      assert.equal(await a.delete("motorcycles", bikeB.id), false);
      const reading = await a.addOdometerReading({
        motorcycleId: bike.id,
        kilometers: 0,
        recordedAt: "2025-01-01T00:00:00Z",
      });
      assert.equal(
        (await a.get("odometerReadings", reading.id)).id,
        reading.id,
      );
      assert.equal(await b.get("odometerReadings", reading.id), null);
      await assert.rejects(
        a.update("odometerReadings", reading.id, { kilometers: 100 }),
        /immutable/,
      );
      await assert.rejects(
        a.delete("odometerReadings", reading.id),
        /immutable/,
      );
      await assert.rejects(
        pool.query(
          "update odometer_readings set kilometers = 10 where id = $1",
          [reading.id],
        ),
        /immutable/,
      );
      await assert.rejects(
        pool.query("delete from odometer_readings where id = $1", [reading.id]),
        /immutable/,
      );
      const correction = await a.correctOdometerReading({
        readingId: reading.id,
        kilometers: 12,
        recordedAt: "2025-01-01T00:00:00Z",
        reason: "Corrected initial entry",
      });
      assert.equal(correction.correction_of_id, reading.id);
      assert.equal(correction.correction_reason, "Corrected initial entry");
      const firstHistoryPage = await a.odometerHistory(bike.id, { limit: 1 });
      const historyCursor = encodePaginationCursor([
        normalizeTimestamp(firstHistoryPage[0].recorded_at),
        normalizeTimestamp(firstHistoryPage[0].created_at),
        firstHistoryPage[0].id,
      ]);
      const secondHistoryPage = await a.odometerHistory(bike.id, {
        limit: 1,
        cursor: historyCursor,
      });
      assert.deepEqual(
        [firstHistoryPage[0].id, secondHistoryPage[0].id].sort(),
        [reading.id, correction.id].sort(),
      );
      assert.deepEqual(
        (await a.odometerHistory(bike.id)).map((item) => item.id),
        [reading.id, correction.id],
      );
      assert.equal(await a.delete("motorcycles", bike.id), false);
      assert.equal(
        await b.correctOdometerReading({
          readingId: reading.id,
          kilometers: 20,
          recordedAt: "2025-01-01T00:00:00Z",
          reason: "Not owner",
        }),
        null,
      );
      await assert.rejects(
        a.correctOdometerReading({
          readingId: reading.id,
          kilometers: 20,
          recordedAt: "2025-01-01T00:00:00Z",
          reason: " ",
        }),
      );
      await assert.rejects(
        a.create("motorcycles", { name: " ", ownerId: ids[1] }),
      );
      await assert.rejects(a.create("parts", { name: "Part", quantity: 0 }));
      await assert.rejects(
        a.create("odometerReadings", {
          motorcycleId: bike.id,
          kilometers: -1,
          recordedAt: "not a date",
        }),
      );
      await assert.rejects(
        a.update("motorcycles", bike.id, { ownerId: ids[1] }),
      );
      await assert.rejects(a.update("motorcycles", bike.id, {}));
      await assert.rejects(
        b.create("odometerReadings", {
          motorcycleId: bike.id,
          kilometers: 10,
          recordedAt: "2025-01-01T00:00:00Z",
        }),
      );
      await assert.rejects(
        b.create("maintenanceEvents", {
          motorcycleId: bikeB.id,
          templateId: template.id,
          description: "X",
          performedAt: "2025-01-01T00:00:00Z",
        }),
      );
      await assert.rejects(
        b.create("repairs", { motorcycleId: bike.id, description: "X" }),
      );
      await assert.rejects(
        b.create("parts", { name: "X", supplierId: supplier.id }),
      );
      await assert.rejects(
        b.create("parts", { name: "X", repairId: repair.id }),
      );
      await assert.rejects(b.update("motorcycles", bikeB.id, { name: "" }));
      await assert.rejects(b.update("motorcycles", "invalid", { name: "X" }));
      await assert.rejects(a.create("__proto__", {}));
      await assert.rejects(
        pool.query(
          "insert into parts (owner_id, name, quantity) values ($1, 'Invalid', 0)",
          [ids[0]],
        ),
      );
      await assert.rejects(
        pool.query(
          "insert into parts (owner_id, name, supplier_id) values ($1, 'Invalid', $2)",
          [ids[1], supplier.id],
        ),
      );
      assert.equal(await b.delete("motorcycles", bikeB.id), true);
      assert.equal(await b.delete("motorcycles", bikeB.id), false);
    } finally {
      if (ids.length)
        await pool.query("delete from users where id = any($1::uuid[])", [ids]);
      await pool.end();
      await configured.close();
    }
  },
);
