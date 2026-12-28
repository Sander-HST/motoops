import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { NestFactory } from "@nestjs/core";
import { GraphQLSchemaHost } from "@nestjs/graphql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { printSchema } from "graphql";
import pg from "pg";
import {
  AppModule,
  MotorcyclesService,
  validateAuthConfig,
} from "../dist/app.js";

const { fetch } = globalThis;

async function server() {
  const app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  return { app, url: await app.getUrl() };
}

async function graphql(url, query, user, variables) {
  const response = await fetch(`${url}/graphql`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(user ? { "x-dev-user": user } : {}),
    },
    body: JSON.stringify({ query, variables }),
  });
  return response.json();
}

test("mock authentication requires explicit development mode", () => {
  for (const NODE_ENV of [undefined, "test", "production"]) {
    assert.throws(() => validateAuthConfig({ NODE_ENV, AUTH_MODE: "mock" }));
  }
  assert.throws(() => validateAuthConfig({ AUTH_MODE: "unknown" }));
  assert.doesNotThrow(() =>
    validateAuthConfig({ NODE_ENV: "development", AUTH_MODE: "mock" }),
  );
});

test("public health and fail-closed GraphQL", async () => {
  process.env.NODE_ENV = "development";
  process.env.DATABASE_URL = "postgresql://127.0.0.1:1/unavailable";
  delete process.env.AUTH_MODE;
  const { app, url } = await server();
  try {
    const schema = printSchema(app.get(GraphQLSchemaHost).schema);
    assert.match(schema, /motorcycle\(id: ID!\): Motorcycle/);
    assert.match(schema, /createMotorcycle\(input: CreateMotorcycleInput!\)/);
    assert.deepEqual(await (await fetch(`${url}/health`)).json(), {
      status: "ok",
    });
    const result = await graphql(url, "{ motorcyclesList { id } }", "rider");
    assert.equal(result.errors[0].extensions.code, "UNAUTHENTICATED");
    assert.equal(result.errors[0].message, "Authentication required");
    const invalid = await graphql(url, "{ nonexistent }");
    assert.equal(invalid.errors[0].extensions.code, "BAD_USER_INPUT");
    assert.equal((await fetch(`${url}/ready`)).status, 503);
    process.env.AUTH_MODE = "mock";
    const unavailable = await graphql(
      url,
      "{ motorcyclesList { id } }",
      "rider",
    );
    assert.equal(unavailable.errors[0].message, "Internal server error");
    assert.equal(
      unavailable.errors[0].extensions.code,
      "INTERNAL_SERVER_ERROR",
    );
    process.env.NODE_ENV = "production";
    const rejected = await graphql(url, "{ motorcyclesList { id } }", "rider");
    assert.equal(rejected.errors[0].extensions.code, "UNAUTHENTICATED");
  } finally {
    await app.close();
  }
});

test(
  "GraphQL validates inputs and isolates users across requests",
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      "Set TEST_DATABASE_URL to a dedicated test database",
  },
  async () => {
    process.env.NODE_ENV = "development";
    process.env.AUTH_MODE = "mock";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    const pool = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    });
    const a = `a_${randomUUID().replaceAll("-", "")}`;
    const b = `b_${randomUUID().replaceAll("-", "")}`;
    let app;
    try {
      await migrate(drizzle(pool), {
        migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
      });
      const started = await server();
      app = started.app;
      const url = started.url;
      assert.equal((await fetch(`${url}/ready`)).status, 200);
      assert.equal(
        (await graphql(url, "{ motorcyclesList { id } }")).errors[0].extensions
          .code,
        "UNAUTHENTICATED",
      );
      assert.equal(
        (await graphql(url, "{ motorcyclesList { id } }", "invalid subject"))
          .errors[0].extensions.code,
        "UNAUTHENTICATED",
      );
      const create = `mutation($input: CreateMotorcycleInput!) {
        createMotorcycle(input: $input) { id name }
      }`;
      const invalid = await graphql(url, create, a, { input: { name: " " } });
      assert.equal(invalid.errors[0].extensions.code, "BAD_USER_INPUT");
      const forged = await graphql(url, create, a, {
        input: { name: "Bike", ownerId: "other" },
      });
      assert.equal(forged.errors[0].extensions.code, "BAD_USER_INPUT");
      const created = await graphql(url, create, a, {
        input: { name: "Bike" },
      });
      assert.equal(created.data.createMotorcycle.name, "Bike");
      const id = created.data.createMotorcycle.id;
      const query = `query($id: ID!) {
        one: motorcycle(id: $id) { id name }
        two: motorcycle(id: $id) { id name }
        motorcyclesList { id }
      }`;
      const own = await graphql(url, query, a, { id });
      assert.equal(own.data.one.id, id);
      assert.equal(own.data.two.id, id);
      assert.equal(own.data.motorcyclesList.length, 1);
      const other = await graphql(url, query, b, { id });
      assert.equal(other.data.one, null);
      assert.equal(other.data.two, null);
      assert.deepEqual(other.data.motorcyclesList, []);
      const malformed = await graphql(url, query, a, { id: "invalid" });
      assert.equal(malformed.errors[0].extensions.code, "BAD_USER_INPUT");
      const users = await pool.query(
        "select id, subject from users where subject = any($1)",
        [[`development:${a}`, `development:${b}`]],
      );
      const userId = (user) =>
        users.rows.find((row) => row.subject === `development:${user}`).id;
      const service = app.get(MotorcyclesService);
      assert.equal((await service.get({ userId: userId(a) }, id)).id, id);
      assert.equal(await service.get({ userId: userId(b) }, id), null);
      await assert.rejects(service.create({ userId: userId(a) }, " "));
      assert.throws(() => service.list({ userId: "invalid" }));
    } finally {
      if (app) await app.close();
      await pool.query("delete from users where subject = any($1)", [
        [`development:${a}`, `development:${b}`],
      ]);
      await pool.end();
    }
  },
);
