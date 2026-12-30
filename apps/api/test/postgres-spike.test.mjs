import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const url = process.env.TEST_DATABASE_URL;

test(
  "TCP migration upgrade, failed migration rollback and recovery",
  { skip: !url && "Set TEST_DATABASE_URL to a dedicated test database" },
  async () => {
    const schema = `spike_${randomUUID().replaceAll("-", "")}`;
    const folder = await mkdtemp(join(tmpdir(), "torque-migrations-"));
    const pool = new pg.Pool({ connectionString: url });
    const config = { migrationsFolder: folder, migrationsSchema: schema };
    const db = drizzle(pool);
    async function journal(entries) {
      await writeFile(
        join(folder, "meta", "_journal.json"),
        JSON.stringify({
          entries: entries.map((tag, idx) => ({
            idx,
            tag,
            when: idx + 1,
            breakpoints: true,
          })),
        }),
      );
    }
    try {
      await mkdir(join(folder, "meta"));
      await writeFile(
        join(folder, "first.sql"),
        `create table "${schema}".sample (id integer primary key);`,
      );
      await journal(["first"]);
      await migrate(db, config);
      await migrate(db, config);
      await pool.query(`insert into "${schema}".sample values (1)`);
      await writeFile(
        join(folder, "second.sql"),
        `alter table "${schema}".sample add column value text;--> statement-breakpoint\nselect 1 / 0;`,
      );
      await journal(["first", "second"]);
      await assert.rejects(migrate(db, config));
      const { rows } = await pool.query(
        "select column_name from information_schema.columns where table_schema = $1 and table_name = 'sample'",
        [schema],
      );
      assert.deepEqual(
        rows.map((row) => row.column_name),
        ["id"],
      );
      await writeFile(
        join(folder, "second.sql"),
        `alter table "${schema}".sample add column value text;`,
      );
      await migrate(db, config);
      assert.deepEqual(
        (await pool.query(`select * from "${schema}".sample`)).rows,
        [{ id: 1, value: null }],
      );
    } finally {
      await pool.query(`drop schema if exists "${schema}" cascade`);
      await pool.end();
      await rm(folder, { recursive: true, force: true });
    }
  },
);

test(
  "TCP types, parameterization, bounded reads and concurrent transactions",
  { skip: !url && "Set TEST_DATABASE_URL to a dedicated test database" },
  async () => {
    const pool = new pg.Pool({ connectionString: url });
    const schema = `spike_${randomUUID().replaceAll("-", "")}`;
    const id = randomUUID();
    try {
      await pool.query(`create schema "${schema}"`);
      await pool.query(
        `create table "${schema}".sample (id uuid primary key, n numeric(20,2), big bigint, doc jsonb, instant timestamptz, optional text, tags text[], counter integer not null default 0)`,
      );
      const injection = "'; drop table sample; --";
      await pool.query(
        `insert into "${schema}".sample (id, n, big, doc, instant, optional, tags) values ($1,$2,$3,$4,$5,$6,$7)`,
        [
          id,
          "123456789012345.67",
          "9007199254740993",
          JSON.stringify({ text: injection }),
          "2025-01-01T12:00:00+02:00",
          null,
          ["a", "b"],
        ],
      );
      const { rows } = await pool.query(
        `select * from "${schema}".sample where id = $1 limit $2`,
        [id, 1],
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].n, "123456789012345.67");
      assert.equal(rows[0].big, "9007199254740993");
      assert.deepEqual(rows[0].doc, { text: injection });
      assert.equal(rows[0].instant.toISOString(), "2025-01-01T10:00:00.000Z");
      assert.equal(rows[0].optional, null);
      assert.deepEqual(rows[0].tags, ["a", "b"]);
      const increment = async (rollback) => {
        const client = await pool.connect();
        try {
          await client.query("begin");
          await client.query(
            `update "${schema}".sample set counter = counter + 1 where id = $1`,
            [id],
          );
          await client.query(rollback ? "rollback" : "commit");
        } finally {
          client.release();
        }
      };
      await Promise.all([increment(false), increment(false)]);
      await increment(true);
      assert.equal(
        (await pool.query(`select counter from "${schema}".sample`)).rows[0]
          .counter,
        2,
      );
    } finally {
      await pool.query(`drop schema if exists "${schema}" cascade`);
      await pool.end();
    }
  },
);
