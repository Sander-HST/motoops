import { fileURLToPath } from "node:url";
import { createConfiguredDatabase, parseDatabaseConfig } from "./adapter.js";
import { runMigrations } from "./migration.js";

async function main() {
  let database: ReturnType<typeof createConfiguredDatabase> | undefined;
  try {
    const config = parseDatabaseConfig(process.env);
    if (
      config.mode === "data-api" &&
      process.env.DB_MIGRATE_CONFIRM !== "true"
    ) {
      throw new Error("Data API migrations require DB_MIGRATE_CONFIRM=true");
    }
    database = createConfiguredDatabase(process.env);
    await runMigrations(
      database,
      fileURLToPath(new URL("../../drizzle", import.meta.url)),
    );
  } catch {
    console.error(
      "Database migration failed or configuration is invalid. For Data API timeouts, inspect schema and migration journal before retrying.",
    );
    process.exitCode = 1;
  } finally {
    await database?.close();
  }
}

await main();
