import { migrate as migrateDataApi } from "drizzle-orm/aws-data-api/pg/migrator";
import { migrate as migratePostgres } from "drizzle-orm/node-postgres/migrator";
import type { ConfiguredDatabase } from "./adapter.js";

export async function runMigrations(
  database: ConfiguredDatabase,
  migrationsFolder: string,
) {
  if (database.mode === "tcp") {
    await migratePostgres(database.db, { migrationsFolder });
  } else {
    await migrateDataApi(database.db, { migrationsFolder });
  }
}
