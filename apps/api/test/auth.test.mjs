import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { TextEncoder } from "node:util";
import { NestFactory } from "@nestjs/core";
import { SimpleJwksCache } from "aws-jwt-verify/jwk";
import pg from "pg";
import { AppModule, AuthService } from "../dist/app.js";
import {
  createCognitoAuthenticator,
  provisionCognitoPrincipal,
  validateAuthConfig,
} from "../dist/auth.js";
import { createConfiguredDatabase } from "../dist/db/adapter.js";
import { runMigrations } from "../dist/db/migration.js";

const { fetch } = globalThis;
const issuer = "https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_example";
const config = {
  issuer,
  clientId: "exampleclient",
  requiredScope: "torquetend/access",
};
const env = {
  NODE_ENV: "production",
  AUTH_MODE: "cognito",
  DB_MODE: "data-api",
  COGNITO_ISSUER: issuer,
  COGNITO_CLIENT_ID: config.clientId,
  COGNITO_REQUIRED_SCOPE: config.requiredScope,
};
const key = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const first = key();
const second = key();
const other = key();
const publicKey = (pair, kid) => ({
  ...pair.publicKey.export({ format: "jwk" }),
  kid,
  alg: "RS256",
  use: "sig",
});
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
function token(claims = {}, pair = first, kid = "first", header = {}) {
  const payload = {
    iss: issuer,
    sub: "subject-a",
    client_id: config.clientId,
    token_use: "access",
    scope: "openid torquetend/access",
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...claims,
  };
  const input = `${encode({ alg: "RS256", kid, ...header })}.${encode(payload)}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), pair.privateKey).toString("base64url")}`;
}
const authorization = (jwt) => ["Bearer", jwt].join(" ");

function fixture(database) {
  let keys = [publicKey(first, "first")];
  let failure = false;
  let requests = 0;
  const cache = new SimpleJwksCache({
    fetcher: {
      async fetch(url) {
        requests++;
        assert.equal(url, `${issuer}/.well-known/jwks.json`);
        if (failure) throw new Error("sensitive upstream error");
        return new TextEncoder().encode(JSON.stringify({ keys })).buffer;
      },
    },
  });
  return {
    authenticate: createCognitoAuthenticator(config, database, cache),
    rotate: () => (keys = [publicKey(second, "second")]),
    fail: () => (failure = true),
    requests: () => requests,
  };
}

test("startup configuration is explicit and mock mode is local only", () => {
  assert.deepEqual(validateAuthConfig(env), config);
  for (const invalid of [
    { ...env, AUTH_MODE: undefined },
    { ...env, DB_MODE: undefined },
    { ...env, COGNITO_ISSUER: "http://example.test" },
    { ...env, COGNITO_ISSUER: `${issuer}/` },
    { ...env, COGNITO_CLIENT_ID: "" },
    { ...env, COGNITO_REQUIRED_SCOPE: "" },
    { ...env, COGNITO_REQUIRED_SCOPE: "other/access" },
    { NODE_ENV: "production", AUTH_MODE: "mock" },
    {
      NODE_ENV: "development",
      AUTH_MODE: "mock",
      AWS_LAMBDA_FUNCTION_NAME: "test",
    },
    { NODE_ENV: "development", AUTH_MODE: "mock", DB_MODE: "data-api" },
  ]) {
    assert.throws(() => validateAuthConfig(invalid));
  }
});

test("offline JWKS validates access tokens, rotation and failures without leaking details", async () => {
  const database = {
    async execute() {
      return { rows: [] };
    },
    async transaction(callback) {
      return callback({
        async execute() {
          return { rows: [{ user_id: randomUUID() }] };
        },
      });
    },
  };
  const f = fixture(database);
  assert.ok((await f.authenticate(authorization(token()))).userId);
  assert.equal(f.requests(), 1);
  for (const invalid of [
    undefined,
    "malformed",
    authorization(token({}, other)),
    authorization(token({ iss: `${issuer}wrong` })),
    authorization(token({ client_id: "wrong" })),
    authorization(token({ client_id: ["exampleclient"] })),
    authorization(token({ scope: "torquetend/other" })),
    authorization(token({ scope: undefined })),
    authorization(token({ token_use: "id" })),
    authorization(token({ token_use: undefined })),
    authorization(token({ exp: 1 })),
    authorization(token({ exp: undefined })),
    authorization(token({ exp: "123" })),
    authorization(token({ sub: undefined })),
    authorization(token({ sub: "" })),
    authorization(token({ sub: " " })),
    authorization(token({ sub: 7 })),
    authorization(token({}, first, "first", { alg: "RS384" })),
  ]) {
    await assert.rejects(f.authenticate(invalid), (error) => {
      assert.equal(error.status, 401);
      assert.equal(error.message, "Unauthorized");
      assert.doesNotMatch(
        JSON.stringify(error),
        /sensitive|subject-a|exampleclient/,
      );
      return true;
    });
  }
  f.rotate();
  assert.ok(
    (await f.authenticate(authorization(token({}, second, "second")))).userId,
  );
  assert.equal(f.requests(), 2);
  f.fail();
  await assert.rejects(
    f.authenticate(authorization(token({}, other, "missing"))),
    (error) =>
      error.status === 401 && !JSON.stringify(error).includes("sensitive"),
  );
});

test(
  "verified identities provision concurrently and isolate GraphQL and reconciliation",
  { skip: !process.env.TEST_DATABASE_URL && "Set TEST_DATABASE_URL" },
  async () => {
    const url = process.env.TEST_DATABASE_URL;
    const db = createConfiguredDatabase({ DATABASE_URL: url });
    const pool = new pg.Pool({ connectionString: url });
    let app;
    const savedEnv = { ...process.env };
    const subjectA = `a-${randomUUID()}`;
    const subjectB = `b-${randomUUID()}`;
    let anotherIssuerPrincipal;
    let mockId;
    try {
      await runMigrations(
        db,
        fileURLToPath(new URL("../drizzle", import.meta.url)),
      );
      const f = fixture(db.adapter);
      const aToken = token({ sub: subjectA });
      const bToken = token({ sub: subjectB });
      const principals = await Promise.all(
        Array.from({ length: 12 }, () => f.authenticate(authorization(aToken))),
      );
      assert.equal(new Set(principals.map((p) => p.userId)).size, 1);
      const principalB = await f.authenticate(authorization(bToken));
      assert.notEqual(principals[0].userId, principalB.userId);
      anotherIssuerPrincipal = await provisionCognitoPrincipal(
        db.adapter,
        `${issuer}-other`,
        subjectA,
      );
      assert.notEqual(principals[0].userId, anotherIssuerPrincipal.userId);
      mockId = (
        await pool.query("insert into users(subject) values($1) returning id", [
          `development:${subjectA}`,
        ])
      ).rows[0].id;
      assert.notEqual(principals[0].userId, mockId);
      const count = await pool.query(
        "select count(*)::int as count from cognito_identities where issuer=$1 and subject=$2",
        [issuer, subjectA],
      );
      assert.equal(count.rows[0].count, 1);

      process.env.NODE_ENV = "development";
      process.env.AUTH_MODE = "cognito";
      process.env.DATABASE_URL = url;
      process.env.COGNITO_ISSUER = issuer;
      process.env.COGNITO_CLIENT_ID = config.clientId;
      process.env.COGNITO_REQUIRED_SCOPE = config.requiredScope;
      delete process.env.DB_MODE;
      app = await NestFactory.create(AppModule, { logger: false });
      app.get(AuthService).cognito = f.authenticate;
      await app.listen(0, "127.0.0.1");
      const endpoint = `${await app.getUrl()}/graphql`;
      async function gql(jwt, query, variables = {}) {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(jwt
              ? { authorization: authorization(jwt) }
              : { "x-dev-user": "rider" }),
          },
          body: JSON.stringify({ query, variables }),
        });
        return response.json();
      }
      const create = `mutation($key: String!, $input: CreateMotorcycleInput!) {
        createMotorcycle(idempotencyKey: $key, input: $input) { id name }
      }`;
      const input = { key: "shared", input: { name: "Synthetic" } };
      const a = await gql(aToken, create, input);
      const b = await gql(bToken, create, input);
      assert.ok(a.data?.createMotorcycle.id);
      assert.notEqual(a.data.createMotorcycle.id, b.data.createMotorcycle.id);
      assert.equal(
        (await gql(aToken, create, input)).data.createMotorcycle.id,
        a.data.createMotorcycle.id,
      );
      assert.equal(
        (await gql(aToken, create, { input: input.input })).errors[0].extensions
          .code,
        "BAD_USER_INPUT",
      );
      const noKey = `mutation($input: CreateMotorcycleInput!) {
        createMotorcycle(input: $input) { id }
      }`;
      assert.equal(
        (await gql(aToken, noKey, { input: input.input })).errors[0].extensions
          .code,
        "IDEMPOTENCY_KEY_REQUIRED",
      );
      const id = a.data.createMotorcycle.id;
      const read = `query($id: ID!) { one: motorcycle(id: $id) { id } two: motorcycle(id: $id) { id } odometerReadings(motorcycleId: $id) { id } }`;
      assert.equal((await gql(aToken, read, { id })).data.one.id, id);
      const inaccessible = await gql(bToken, read, { id });
      assert.equal(inaccessible.data.one, null);
      assert.equal(inaccessible.data.two, null);
      assert.deepEqual(inaccessible.data.odometerReadings, []);
      const update = `mutation($id: ID!) {
        updateMotorcycle(id: $id, idempotencyKey: "update", input: {name: "Changed"}) { id }
      }`;
      assert.equal(
        (await gql(bToken, update, { id })).data.updateMotorcycle,
        null,
      );
      assert.equal(
        (await gql(aToken, update, { id })).data.updateMotorcycle.id,
        id,
      );
      const remove = `mutation($id: ID!) {
        deleteMotorcycle(id: $id, idempotencyKey: "delete")
      }`;
      assert.equal(
        (await gql(bToken, remove, { id })).data.deleteMotorcycle,
        false,
      );
      assert.equal(
        (await gql(undefined, "{ motorcyclesList { id } }")).errors[0]
          .extensions.code,
        "UNAUTHENTICATED",
      );
      const status = `query { mutationStatus(operation: "createMotorcycle", key: "private") { state } }`;
      await gql(aToken, create, { ...input, key: "private" });
      assert.equal(
        (await gql(bToken, status)).data.mutationStatus.state,
        "NOT_FOUND",
      );
    } finally {
      if (app) await app.close();
      await pool.query(
        "delete from users where id in (select user_id from cognito_identities where issuer=$1 and subject=any($2::text[]))",
        [issuer, [subjectA, subjectB]],
      );
      if (anotherIssuerPrincipal) {
        await pool.query("delete from users where id=$1", [
          anotherIssuerPrincipal.userId,
        ]);
      }
      if (mockId) await pool.query("delete from users where id=$1", [mockId]);
      await pool.end();
      await db.close();
      for (const name of [
        "NODE_ENV",
        "AUTH_MODE",
        "DATABASE_URL",
        "DB_MODE",
        "COGNITO_ISSUER",
        "COGNITO_CLIENT_ID",
        "COGNITO_REQUIRED_SCOPE",
      ]) {
        if (savedEnv[name] === undefined) delete process.env[name];
        else process.env[name] = savedEnv[name];
      }
    }
  },
);
