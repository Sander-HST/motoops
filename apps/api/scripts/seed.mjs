import process from "node:process";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { forPrincipal } from "../src/db/store.ts";

if (process.env.NODE_ENV !== "development" || !process.env.DATABASE_URL) {
  throw new Error("Seeding requires NODE_ENV=development and DATABASE_URL");
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  const { rows } = await pool.query(
    `insert into users (subject) values ($1)
     on conflict (subject) do update set subject = excluded.subject
     returning id`,
    ["local-fixture:sample-rider"],
  );
  const store = forPrincipal(drizzle(pool), { userId: rows[0].id });
  let bike = (await store.list("motorcycles")).find(
    (item) => item.name === "Sample motorcycle",
  );
  if (!bike) {
    bike = await store.create("motorcycles", { name: "Sample motorcycle" });
  }
  if (
    !(await store.list("odometerReadings")).some(
      (item) => item.motorcycle_id === bike.id,
    )
  ) {
    await store.create("odometerReadings", {
      motorcycleId: bike.id,
      kilometers: 12000,
      recordedAt: "2025-01-01T00:00:00Z",
    });
  }
} finally {
  await pool.end();
}
