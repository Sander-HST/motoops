import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { forPrincipal } from "../src/db/store.ts";

const url = process.env.TEST_DATABASE_URL;

test("migrations, validation and tenant isolation", { skip: !url && "Set TEST_DATABASE_URL to a dedicated test database" }, async () => {
  const pool = new pg.Pool({ connectionString: url });
  const db = drizzle(pool);
  const ids = [];
  try {
    const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));
    await migrate(db, { migrationsFolder });
    await migrate(db, { migrationsFolder });
    for (let i = 0; i < 2; i++) {
      const { rows } = await pool.query(
        "insert into users (subject) values ($1) returning id",
        [`test:${randomUUID()}`],
      );
      ids.push(rows[0].id);
    }

    assert.throws(() => forPrincipal(db, {}));
    assert.throws(() => forPrincipal(db, { userId: "invalid" }));
    const a = forPrincipal(db, { userId: ids[0] });
    const b = forPrincipal(db, { userId: ids[1] });
    const bike = await a.create("motorcycles", { name: "Bike A" });
    const bikeB = await b.create("motorcycles", { name: "Bike B" });
    const template = await a.create("maintenanceTemplates", { name: "Service", intervalKm: 5000 });
    const repair = await a.create("repairs", { motorcycleId: bike.id, description: "Repair" });
    const supplier = await a.create("suppliers", { name: "Supplier" });
    const fixtures = [
      ["motorcycles", bike],
      ["odometerReadings", await a.create("odometerReadings", { motorcycleId: bike.id, kilometers: 0, recordedAt: "2025-01-01T00:00:00Z" })],
      ["maintenanceTemplates", template],
      ["maintenanceEvents", await a.create("maintenanceEvents", { motorcycleId: bike.id, templateId: template.id, description: "Service", performedAt: "2025-01-01T00:00:00Z" })],
      ["repairs", repair],
      ["suppliers", supplier],
      ["parts", await a.create("parts", { name: "Part", supplierId: supplier.id, repairId: repair.id })],
    ];

    for (const [entity, row] of fixtures) {
      assert.equal((await a.get(entity, row.id)).id, row.id);
      assert.ok((await a.list(entity)).some((item) => item.id === row.id));
      assert.equal(await b.get(entity, row.id), null);
      assert.ok(!(await b.list(entity)).some((item) => item.id === row.id));
      assert.equal(await b.update(entity, row.id, {} ).catch(() => "empty"), "empty");
      assert.equal(await b.delete(entity, row.id), false);
    }
    assert.equal(await b.update("motorcycles", bike.id, { name: "Stolen" }), null);
    assert.equal((await a.update("motorcycles", bike.id, { name: "Updated" })).name, "Updated");
    assert.equal((await a.get("motorcycles", bike.id)).name, "Updated");
    assert.equal(await a.get("motorcycles", bikeB.id), null);
    assert.equal(await a.delete("motorcycles", bikeB.id), false);
    await assert.rejects(a.create("motorcycles", { name: " ", ownerId: ids[1] }));
    await assert.rejects(a.create("parts", { name: "Part", quantity: 0 }));
    await assert.rejects(a.create("odometerReadings", { motorcycleId: bike.id, kilometers: -1, recordedAt: "not a date" }));
    await assert.rejects(a.update("motorcycles", bike.id, { ownerId: ids[1] }));
    await assert.rejects(b.create("odometerReadings", { motorcycleId: bike.id, kilometers: 10, recordedAt: "2025-01-01T00:00:00Z" }));
    await assert.rejects(b.create("maintenanceEvents", { motorcycleId: bikeB.id, templateId: template.id, description: "X", performedAt: "2025-01-01T00:00:00Z" }));
    await assert.rejects(b.create("repairs", { motorcycleId: bike.id, description: "X" }));
    await assert.rejects(b.create("parts", { name: "X", supplierId: supplier.id }));
    await assert.rejects(b.create("parts", { name: "X", repairId: repair.id }));
    await assert.rejects(b.update("motorcycles", "invalid", { name: "X" }));
    await assert.rejects(a.create("__proto__", {}));
    assert.equal(await b.delete("motorcycles", bikeB.id), true);
    assert.equal(await b.delete("motorcycles", bikeB.id), false);
  } finally {
    if (ids.length) await pool.query("delete from users where id = any($1::uuid[])", [ids]);
    await pool.end();
  }
});
