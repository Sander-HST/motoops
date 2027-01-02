import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import process from "node:process";
import { inflateRawSync } from "node:zlib";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { test } from "node:test";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const artifactDirectory = join(root, "artifacts/lambda-release");
const artifactName = "torque-tend-api-lambda-release";
const archivePath = join(artifactDirectory, `${artifactName}.zip`);
const manifestPath = join(artifactDirectory, `${artifactName}.manifest.json`);
const checksumPath = join(artifactDirectory, `${artifactName}.sha256`);
const extractionRoot = join(root, "artifacts/.lambda-artifact-test-work");
const issuer = "https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_TestPool";
const clientId = "testClient123";
const databaseUrl = process.env.TEST_DATABASE_URL;

function runReleasePackager() {
  const result = spawnSync("corepack", ["pnpm", "package:lambda-release"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

async function extractArchive(archivePath, destination, manifestFiles) {
  const archive = await readFile(archivePath);
  const extracted = new Map();
  const manifestByPath = new Map(
    manifestFiles.map((file) => [file.path, file]),
  );
  let offset = 0;
  while (
    offset + 30 <= archive.length &&
    archive.readUInt32LE(offset) === 0x04034b50
  ) {
    const method = archive.readUInt16LE(offset + 8);
    const compressedSize = archive.readUInt32LE(offset + 18);
    const uncompressedSize = archive.readUInt32LE(offset + 22);
    const nameLength = archive.readUInt16LE(offset + 26);
    const extraLength = archive.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = archive
      .subarray(nameStart, nameStart + nameLength)
      .toString("utf8");
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    assert.ok(dataEnd <= archive.length, `truncated archive entry: ${name}`);
    const compressed = archive.subarray(dataStart, dataEnd);
    const data =
      method === 8
        ? inflateRawSync(compressed)
        : method === 0
          ? compressed
          : assert.fail(`Unsupported ZIP compression method ${method}`);

    assert.ok(!isAbsolute(name), `absolute archive path: ${name}`);
    assert.ok(
      !name.split("/").includes(".."),
      `archive path escapes extraction directory: ${name}`,
    );
    assert.equal(data.length, uncompressedSize, name);
    assert.equal(extracted.has(name), false, `duplicate archive path: ${name}`);
    const manifestFile = manifestByPath.get(name);
    assert.ok(manifestFile, `missing manifest entry: ${name}`);
    extracted.set(name, { data, symlink: manifestFile.symlink });

    const destinationPath = join(destination, ...name.split("/"));
    await mkdir(dirname(destinationPath), { recursive: true });
    if (manifestFile.symlink) {
      const target = data.toString("utf8");
      const resolvedTarget = resolve(dirname(destinationPath), target);
      assert.ok(
        resolvedTarget === destination ||
          resolvedTarget.startsWith(`${destination}${sep}`),
        `symlink escapes extraction directory: ${name}`,
      );
      await symlink(target, destinationPath);
    } else {
      await writeFile(destinationPath, data);
    }
    offset = dataEnd;
  }
  assert.equal(archive.readUInt32LE(offset), 0x02014b50);
  return extracted;
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function makeAccessToken(privateKey, subject, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", kid: "integration-key", typ: "JWT" };
  const payload = {
    iss: issuer,
    sub: subject,
    client_id: clientId,
    token_use: "access",
    scope: "torquetend/access",
    iat: now,
    exp: now + 300,
    ...overrides,
  };
  const input = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")}`;
}

function apiEvent(path, method = "POST", body, authorization) {
  return {
    version: "2.0",
    routeKey: `${method} ${path}`,
    rawPath: path,
    rawQueryString: "",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    requestContext: {
      accountId: "123456789012",
      apiId: "integration-test",
      domainName: "integration.test",
      domainPrefix: "integration",
      http: {
        method,
        path,
        protocol: "HTTP/1.1",
        sourceIp: "127.0.0.1",
        userAgent: "lambda-artifact-test",
      },
      requestId: "lambda-artifact-test",
      routeKey: `${method} ${path}`,
      stage: "$default",
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
    },
    isBase64Encoded: false,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

async function invoke(handler, event) {
  const response = await handler(event, {
    awsRequestId: "lambda-artifact-test",
    functionName: "torque-tend-test",
    getRemainingTimeInMillis: () => 10_000,
  });
  assert.equal(typeof response.statusCode, "number");
  assert.equal(response.isBase64Encoded, false);
  return response;
}

function responseJson(response) {
  return JSON.parse(response.body);
}

function pgValue(value) {
  if (value === null || value === undefined) return { isNull: true };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { longValue: value }
      : { doubleValue: value };
  }
  if (value instanceof Date) return { stringValue: value.toISOString() };
  if (typeof value === "object") return { stringValue: JSON.stringify(value) };
  return { stringValue: String(value) };
}

function dataApiValue(parameter) {
  const value = parameter.value ?? {};
  if (value.isNull) return null;
  for (const key of [
    "stringValue",
    "longValue",
    "doubleValue",
    "booleanValue",
  ]) {
    if (Object.hasOwn(value, key)) return value[key];
  }
  if (value.arrayValue) {
    const array = value.arrayValue;
    return (
      array.stringValues ??
      array.longValues ??
      array.doubleValues ??
      array.booleanValues ??
      []
    );
  }
  return null;
}

function postgresTypeName(oid) {
  return (
    {
      16: "bool",
      20: "int8",
      21: "int2",
      23: "int4",
      25: "text",
      700: "float4",
      701: "float8",
      1043: "varchar",
      1082: "date",
      1114: "timestamp",
      1184: "timestamptz",
      1700: "numeric",
      2950: "uuid",
      114: "json",
      3802: "jsonb",
    }[oid] ?? "text"
  );
}

function createDataApiMock(pgPool, commands) {
  const transactions = new Map();
  const clientAttempts = [];
  let loseNextCommit = false;
  let failNextStatement;
  let resumingPattern;
  let resumingFailures = 0;

  return {
    commands,
    transactions,
    clientAttempts,
    failNextStatementWith(message) {
      failNextStatement = message;
    },
    failNextResumingStatements(pattern, attempts) {
      resumingPattern = pattern;
      resumingFailures = attempts;
    },
    loseNextCommitResponse() {
      loseNextCommit = true;
    },
    async send(command) {
      clientAttempts.push(await this.config.maxAttempts());
      const input = command.input;
      const name = command.constructor.name;
      commands.push({
        name,
        sql: input.sql,
        parameters: input.parameters ?? [],
      });

      if (name === "BeginTransactionCommand") {
        const client = await pgPool.connect();
        await client.query("BEGIN");
        const transactionId = `transaction-${commands.length}`;
        transactions.set(transactionId, client);
        return { transactionId };
      }
      if (name === "CommitTransactionCommand") {
        const client = transactions.get(input.transactionId);
        assert.ok(client, "commit references an active transaction");
        await client.query("COMMIT");
        if (loseNextCommit) {
          loseNextCommit = false;
          throw new Error("synthetic response timeout after committed write");
        }
        transactions.delete(input.transactionId);
        client.release();
        return {};
      }
      if (name === "RollbackTransactionCommand") {
        const client = transactions.get(input.transactionId);
        if (client) {
          await client.query("ROLLBACK");
          transactions.delete(input.transactionId);
          client.release();
        }
        return {};
      }
      assert.equal(name, "ExecuteStatementCommand");
      if (resumingFailures > 0 && resumingPattern.test(input.sql)) {
        resumingFailures--;
        const error = new Error(
          "synthetic Data API database resuming response",
        );
        error.name = "DatabaseResumingException";
        throw error;
      }
      if (failNextStatement) {
        const message = failNextStatement;
        failNextStatement = undefined;
        throw new Error(message);
      }

      const sql = input.sql.replace(/(?<!:):(\d+)\b/g, "$$$1");
      const values = (input.parameters ?? []).map(dataApiValue);
      const client = input.transactionId
        ? transactions.get(input.transactionId)
        : pgPool;
      assert.ok(client, "statement references a valid connection");
      const result = await client.query(sql, values);
      const records = result.rows.map((row) =>
        result.fields.map((field) => pgValue(row[field.name])),
      );
      return {
        records,
        columnMetadata: result.fields.map((field) => ({
          name: field.name,
          typeName: postgresTypeName(field.dataTypeID),
        })),
        numberOfRecordsUpdated: result.rowCount ?? 0,
      };
    },
  };
}

async function runMissingConfigurationProbe(lambdaPath) {
  const source = `
    try {
      const { handler } = await import(${JSON.stringify(pathToFileURL(lambdaPath).href)});
      const event = {
        version: "2.0",
        rawPath: "/graphql",
        rawQueryString: "",
        headers: { "content-type": "application/json" },
        requestContext: { http: { method: "POST", path: "/graphql" } },
        isBase64Encoded: false,
        body: JSON.stringify({ query: "{ motorcyclesList { id } }" }),
      };
      const response = await handler(event, { getRemainingTimeInMillis: () => 1000 });
      console.log(JSON.stringify({ statusCode: response.statusCode, body: response.body }));
    } catch {
      console.log(JSON.stringify({ threw: true }));
    }
  `;
  const environment = {
    ...process.env,
    NODE_ENV: "production",
    AUTH_MODE: "cognito",
    DB_MODE: "data-api",
    AWS_REGION: "eu-west-1",
    DB_CLUSTER_ARN:
      "arn:aws:rds:eu-west-1:123456789012:cluster:torque-tend-test",
    DB_SECRET_ARN:
      "arn:aws:secretsmanager:eu-west-1:123456789012:secret:torque-tend-test",
    COGNITO_ISSUER: issuer,
    COGNITO_CLIENT_ID: clientId,
    COGNITO_REQUIRED_SCOPE: "torquetend/access",
  };
  delete environment.DB_NAME;
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", source],
    {
      cwd: root,
      env: environment,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  assert.equal(child.status, 0, `${child.stdout}\n${child.stderr}`);
  const output = JSON.parse(child.stdout.trim().split("\n").at(-1));
  assert.ok(output.threw || output.statusCode >= 500);
  assert.equal(
    JSON.stringify(output).includes(environment.DB_SECRET_ARN),
    false,
    "configuration errors must not expose the database secret ARN",
  );
  return output;
}

test("release Lambda artifact handles authenticated GraphQL through packaged code", async (t) => {
  await rm(extractionRoot, { recursive: true, force: true });
  runReleasePackager();

  const [manifestText, archive, checksum] = await Promise.all([
    readFile(manifestPath, "utf8"),
    readFile(archivePath),
    readFile(checksumPath, "utf8"),
  ]);
  const manifest = JSON.parse(manifestText);
  const archiveHash = createHash("sha256").update(archive).digest("hex");
  assert.equal(manifest.artifact_kind, "lambda-release");
  assert.equal(manifest.deployable, true);
  assert.equal(manifest.promotion_allowed, false);
  assert.equal(manifest.release_status, "awaiting-approved-cloud-validation");
  assert.equal(manifest.consumption_requirement, "clean-reviewed-commit-only");
  assert.equal(manifest.lambda_handler, "lambda.handler");
  assert.equal(typeof manifest.source_tree_dirty, "boolean");
  assert.match(manifest.source_commit, /^[a-f0-9]{40,64}$/);
  assert.equal(manifest.toolchain.node, process.version);
  assert.equal(manifest.archive, `${artifactName}.zip`);
  assert.equal(manifest.archive_sha256, archiveHash);
  assert.equal(checksum.trim(), `${archiveHash}  ${artifactName}.zip`);

  try {
    await mkdir(extractionRoot, { recursive: true });
    const files = await extractArchive(
      archivePath,
      extractionRoot,
      manifest.files,
    );
    assert.deepEqual(
      manifest.files.map(({ path }) => path).sort(),
      [...files.keys()].sort(),
    );
    for (const { path, sha256 } of manifest.files) {
      assert.equal(
        createHash("sha256").update(files.get(path).data).digest("hex"),
        sha256,
        `manifest digest for ${path}`,
      );
    }
    assert.ok(files.has("lambda.js"));
    assert.ok(files.has("dist/lambda.js"));
    assert.ok(files.has("package.json"));
    assert.ok(files.has("drizzle/meta/_journal.json"));
    assert.ok(
      ![...files.keys()].some((path) =>
        /(^|\/)(test|tests|fixtures|__tests__)(\/|$)/.test(path),
      ),
      "release archive excludes tests and fixtures",
    );
    const packageManifest = JSON.parse(files.get("package.json").data);
    assert.equal(packageManifest.type, "module");
    assert.equal("handler" in packageManifest, false);
    assert.match(
      files.get("lambda.js").data.toString("utf8"),
      /export\s+\{\s*handler\s*\}\s+from\s+["']\.\/dist\/lambda\.js["']/,
    );

    const lambdaPath = join(extractionRoot, "lambda.js");
    await runMissingConfigurationProbe(lambdaPath);
    if (!databaseUrl) {
      t.skip("Set TEST_DATABASE_URL to a dedicated test database");
      return;
    }

    const envBefore = { ...process.env };
    const { privateKey, publicKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const publicJwk = {
      ...publicKey.export({ format: "jwk" }),
      alg: "RS256",
      kid: "integration-key",
      use: "sig",
    };
    const runtimeEnv = {
      AUTH_MODE: "cognito",
      DB_MODE: "data-api",
      AWS_REGION: "eu-west-1",
      DB_CLUSTER_ARN:
        "arn:aws:rds:eu-west-1:123456789012:cluster:torque-tend-test",
      DB_SECRET_ARN:
        "arn:aws:secretsmanager:eu-west-1:123456789012:secret:torque-tend-test",
      DB_NAME: "torque_tend_test",
      COGNITO_ISSUER: issuer,
      COGNITO_CLIENT_ID: clientId,
      COGNITO_REQUIRED_SCOPE: "torquetend/access",
    };
    for (const key of [
      "NODE_ENV",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "AWS_PROFILE",
      "AWS_WEB_IDENTITY_TOKEN_FILE",
    ]) {
      delete process.env[key];
    }
    Object.assign(process.env, runtimeEnv);

    let pool;
    let artifactHandler;
    let dataApi;
    let SimpleJwksCache;
    let RDSDataClient;
    let originalGetJwk;
    let originalSend;
    try {
      const requireArtifact = createRequire(lambdaPath);
      ({ RDSDataClient } = requireArtifact("@aws-sdk/client-rds-data"));
      ({ SimpleJwksCache } = await import(
        pathToFileURL(
          join(extractionRoot, "node_modules/aws-jwt-verify/dist/esm/jwk.js"),
        ).href
      ));

      const jwksRequests = [];
      originalGetJwk = SimpleJwksCache.prototype.getJwk;
      SimpleJwksCache.prototype.getJwk = async function (uri, token) {
        jwksRequests.push({ uri, kid: token.header.kid });
        return publicJwk;
      };

      const pg = requireArtifact("pg");
      const { drizzle } = requireArtifact("drizzle-orm/node-postgres");
      const { migrate } = requireArtifact("drizzle-orm/node-postgres/migrator");
      pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
      const drizzleDb = drizzle(pool);
      await migrate(drizzleDb, {
        migrationsFolder: join(extractionRoot, "drizzle"),
      });

      const commandLog = [];
      dataApi = createDataApiMock(pool, commandLog);
      originalSend = RDSDataClient.prototype.send;
      RDSDataClient.prototype.send = dataApi.send;

      const moduleUrl = `${pathToFileURL(lambdaPath).href}?artifact-test=${Date.now()}`;
      ({ handler: artifactHandler } = await import(moduleUrl));
      const userAToken = makeAccessToken(privateKey, "subject-user-a");
      const userBToken = makeAccessToken(privateKey, "subject-user-b");
      const invalidAuthorization = ["Bearer", "invalid.integration.token"].join(
        " ",
      );
      const authorizationA = "Bearer " + userAToken;
      const authorizationB = "Bearer " + userBToken;
      const tamperedSignature = Buffer.from(
        userAToken.split(".")[2],
        "base64url",
      );
      tamperedSignature[0] ^= 1;
      const invalidSignatureAuthorization = [
        "Bearer",
        [
          ...userAToken.split(".").slice(0, 2),
          tamperedSignature.toString("base64url"),
        ].join("."),
      ].join(" ");

      await t.test("request semantics and unauthenticated errors", async () => {
        const noDbBefore = commandLog.length;
        const health = await invoke(
          artifactHandler,
          apiEvent("/health", "GET"),
        );
        assert.equal(health.statusCode, 200);
        assert.deepEqual(responseJson(health), { status: "ok" });

        const readiness = await invoke(
          artifactHandler,
          apiEvent("/ready", "GET"),
        );
        assert.ok(readiness.statusCode < 500);
        assert.equal(commandLog.length, noDbBefore);

        const options = await invoke(
          artifactHandler,
          apiEvent("/graphql", "OPTIONS"),
        );
        assert.equal(options.statusCode, 204);
        assert.equal(commandLog.length, noDbBefore);

        const notFound = await invoke(
          artifactHandler,
          apiEvent("/not-a-route", "GET"),
        );
        assert.equal(notFound.statusCode, 404);
        const wrongMethod = await invoke(
          artifactHandler,
          apiEvent("/graphql", "GET"),
        );
        assert.equal(wrongMethod.statusCode, 405);

        const invalid = await invoke(
          artifactHandler,
          apiEvent(
            "/graphql",
            "POST",
            { query: "not valid GraphQL" },
            invalidAuthorization,
          ),
        );
        assert.equal(invalid.statusCode, 401);
        assert.equal(invalid.body.includes(invalidAuthorization), false);
        assert.equal(commandLog.length, noDbBefore);

        const invalidSignature = await invoke(
          artifactHandler,
          apiEvent(
            "/graphql",
            "POST",
            { query: "not valid GraphQL" },
            invalidSignatureAuthorization,
          ),
        );
        assert.equal(invalidSignature.statusCode, 401);
        assert.equal(
          invalidSignature.body.includes(invalidSignatureAuthorization),
          false,
        );
        assert.equal(commandLog.length, noDbBefore);

        const missing = await invoke(
          artifactHandler,
          apiEvent("/graphql", "POST", {
            query: "{ motorcyclesList { id } }",
          }),
        );
        assert.equal(missing.statusCode, 401);
        assert.equal(commandLog.length, noDbBefore);

        const introspection = await invoke(
          artifactHandler,
          apiEvent(
            "/graphql",
            "POST",
            { query: "{ __typename }" },
            authorizationA,
          ),
        );
        assert.equal(introspection.statusCode, 200);
        assert.equal(responseJson(introspection).data.__typename, "Query");

        const encodedRequest = await invoke(artifactHandler, {
          ...apiEvent("/graphql", "POST", undefined, authorizationA),
          body: Buffer.from(
            JSON.stringify({ query: "{ __typename }" }),
          ).toString("base64"),
          isBase64Encoded: true,
        });
        assert.equal(encodedRequest.statusCode, 200);
        assert.equal(responseJson(encodedRequest).data.__typename, "Query");

        const malformed = await invoke(artifactHandler, {
          ...apiEvent("/graphql", "POST", undefined, authorizationA),
          body: "{invalid-json",
        });
        assert.equal(malformed.statusCode, 400);
        for (const response of [invalid, missing, introspection, malformed]) {
          assert.equal(response.body.includes(runtimeEnv.DB_SECRET_ARN), false);
        }
      });

      const createMutation = `
        mutation CreateMotorcycle($key: String, $input: CreateMotorcycleInput!) {
          createMotorcycle(idempotencyKey: $key, input: $input) { id name vin }
        }
      `;
      const listQuery = "{ motorcyclesList { id name } }";
      const statusQuery = `
        query MutationStatus($operation: String!, $key: String!) {
          mutationStatus(operation: $operation, key: $key) { state result }
        }
      `;
      let bikeAId;
      let bikeBId;
      await t.test(
        "two-user warm invocations isolate records and loaders",
        async () => {
          const first = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: createMutation,
                variables: {
                  key: "warm-user-a",
                  input: { name: "Rider A bike" },
                },
              },
              authorizationA,
            ),
          );
          assert.equal(first.statusCode, 200);
          const firstJson = responseJson(first);
          assert.equal(firstJson.errors, undefined);
          bikeAId = firstJson.data.createMotorcycle.id;

          const second = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: createMutation,
                variables: {
                  key: "warm-user-b",
                  input: { name: "Rider B bike" },
                },
              },
              authorizationB,
            ),
          );
          assert.equal(second.statusCode, 200);
          const secondJson = responseJson(second);
          assert.equal(secondJson.errors, undefined);
          bikeBId = secondJson.data.createMotorcycle.id;
          assert.notEqual(bikeAId, bikeBId);

          const [listA, listB, crossA, crossB] = await Promise.all([
            invoke(
              artifactHandler,
              apiEvent(
                "/graphql",
                "POST",
                { query: listQuery },
                authorizationA,
              ),
            ),
            invoke(
              artifactHandler,
              apiEvent(
                "/graphql",
                "POST",
                { query: listQuery },
                authorizationB,
              ),
            ),
            invoke(
              artifactHandler,
              apiEvent(
                "/graphql",
                "POST",
                {
                  query: "query($id: ID!) { motorcycle(id: $id) { id name } }",
                  variables: { id: bikeBId },
                },
                authorizationA,
              ),
            ),
            invoke(
              artifactHandler,
              apiEvent(
                "/graphql",
                "POST",
                {
                  query: "query($id: ID!) { motorcycle(id: $id) { id name } }",
                  variables: { id: bikeAId },
                },
                authorizationB,
              ),
            ),
          ]);
          assert.deepEqual(
            responseJson(listA).data.motorcyclesList.map((bike) => bike.name),
            ["Rider A bike"],
          );
          assert.deepEqual(
            responseJson(listB).data.motorcyclesList.map((bike) => bike.name),
            ["Rider B bike"],
          );
          assert.equal(responseJson(crossA).data.motorcycle, null);
          assert.equal(responseJson(crossB).data.motorcycle, null);
          assert.ok(jwksRequests.length >= 2);
          assert.ok(
            jwksRequests.every(
              (request) => request.uri === `${issuer}/.well-known/jwks.json`,
            ),
          );

          const motorcycleReads = () =>
            commandLog.filter(
              (entry) =>
                entry.name === "ExecuteStatementCommand" &&
                /from motorcycles/i.test(entry.sql ?? ""),
            ).length;
          const beforeResume = motorcycleReads();
          dataApi.failNextResumingStatements(/from motorcycles/i, 2);
          const resumedRead = await invoke(
            artifactHandler,
            apiEvent("/graphql", "POST", { query: listQuery }, authorizationA),
          );
          assert.equal(resumedRead.statusCode, 200);
          assert.equal(responseJson(resumedRead).errors, undefined);
          assert.equal(motorcycleReads() - beforeResume, 3);

          const beforeUnavailable = motorcycleReads();
          dataApi.failNextResumingStatements(/from motorcycles/i, 3);
          const unavailableRead = await invoke(
            artifactHandler,
            apiEvent("/graphql", "POST", { query: listQuery }, authorizationA),
          );
          const unavailableError = responseJson(unavailableRead).errors[0];
          assert.equal(
            unavailableError.extensions.code,
            "SERVICE_UNAVAILABLE",
            JSON.stringify(unavailableRead),
          );
          assert.equal(unavailableError.extensions.retryable, true);
          assert.equal(
            unavailableRead.body.includes(
              "synthetic Data API database resuming response",
            ),
            false,
          );
          assert.equal(motorcycleReads() - beforeUnavailable, 3);
        },
      );

      await t.test(
        "maintenance rule mutations require keys and reconcile in the packaged runtime",
        async () => {
          const maintenanceWrites = () =>
            commandLog.filter(
              (entry) =>
                entry.name === "ExecuteStatementCommand" &&
                /^\s*(?:insert\s+into|update|delete\s+from)\s+"?maintenance_(?:templates|events)"?/i.test(
                  entry.sql ?? "",
                ),
            ).length;
          const before = maintenanceWrites();
          const create = `mutation($key: String, $input: MaintenanceRuleInput!) {
            createMaintenanceTemplate(idempotencyKey: $key, input: $input) { id name intervalKm }
          }`;
          const input = { name: "Protected service", intervalKm: 1000 };
          const request = async (body, authorization = authorizationA) =>
            responseJson(
              await invoke(
                artifactHandler,
                apiEvent("/graphql", "POST", body, authorization),
              ),
            );
          const missing = await request({
            query: create,
            variables: { input },
          });
          assert.equal(
            missing.errors[0].extensions.code,
            "IDEMPOTENCY_KEY_REQUIRED",
          );
          assert.equal(maintenanceWrites(), before);
          const variables = { key: "artifact-rule", input };
          const created = await request({ query: create, variables });
          const id = created.data.createMaintenanceTemplate.id;
          assert.deepEqual(
            (await request({ query: create, variables })).data,
            created.data,
          );
          assert.equal(
            (
              await request({
                query: create,
                variables: {
                  ...variables,
                  input: { ...input, intervalKm: 2000 },
                },
              })
            ).errors[0].extensions.code,
            "IDEMPOTENCY_CONFLICT",
          );
          const update = `mutation($id: ID!, $key: String!, $input: UpdateMaintenanceRuleInput!) {
            updateMaintenanceTemplate(id: $id, idempotencyKey: $key, input: $input) { id intervalKm }
          }`;
          const updateVariables = {
            id,
            key: "artifact-update",
            input: { intervalKm: 1500 },
          };
          assert.equal(
            (
              await request(
                { query: update, variables: updateVariables },
                authorizationB,
              )
            ).data.updateMaintenanceTemplate,
            null,
          );
          const updated = await request({
            query: update,
            variables: updateVariables,
          });
          assert.equal(updated.data.updateMaintenanceTemplate.intervalKm, 1500);
          assert.deepEqual(
            (await request({ query: update, variables: updateVariables })).data,
            updated.data,
          );
          const remove = `mutation($id: ID!, $key: String!) {
            deleteMaintenanceTemplate(id: $id, idempotencyKey: $key)
          }`;
          const removeVariables = { id, key: "artifact-delete" };
          assert.equal(
            (
              await request(
                { query: remove, variables: removeVariables },
                authorizationB,
              )
            ).data.deleteMaintenanceTemplate,
            false,
          );
          assert.equal(
            (await request({ query: remove, variables: removeVariables })).data
              .deleteMaintenanceTemplate,
            true,
          );
          assert.equal(
            (await request({ query: remove, variables: removeVariables })).data
              .deleteMaintenanceTemplate,
            true,
          );
          const writesAfterRules = maintenanceWrites();
          const blocked = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: `mutation($input: CompleteMaintenanceInput!) {
              completeMaintenance(input: $input) { id }
            }`,
                variables: {
                  input: {
                    motorcycleId: bikeAId,
                    description: "Protected completion",
                    performedAt: "2025-01-01T00:00:00Z",
                  },
                },
              },
              authorizationA,
            ),
          );
          assert.equal(blocked.statusCode, 400);
          assert.equal(
            responseJson(blocked).errors[0].extensions.code,
            "BAD_USER_INPUT",
          );
          assert.equal(maintenanceWrites(), writesAfterRules);
        },
      );

      await t.test(
        "authorization, mutation status, idempotency, and no retry",
        async () => {
          const missingKey = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: createMutation,
                variables: { input: { name: "No key" } },
              },
              authorizationA,
            ),
          );
          assert.equal(
            responseJson(missingKey).errors[0].extensions.code,
            "IDEMPOTENCY_KEY_REQUIRED",
          );

          const status = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: statusQuery,
                variables: {
                  operation: "createMotorcycle",
                  key: "warm-user-a",
                },
              },
              authorizationA,
            ),
          );
          assert.equal(
            responseJson(status).data.mutationStatus.state,
            "COMMITTED",
          );
          assert.equal(
            JSON.parse(responseJson(status).data.mutationStatus.result).id,
            bikeAId,
          );

          const inaccessibleStatus = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: statusQuery,
                variables: {
                  operation: "createMotorcycle",
                  key: "warm-user-a",
                },
              },
              authorizationB,
            ),
          );
          assert.equal(
            responseJson(inaccessibleStatus).data.mutationStatus.state,
            "NOT_FOUND",
          );

          const beforeReplay = commandLog.filter(
            (entry) =>
              entry.name === "ExecuteStatementCommand" &&
              /insert into motorcycles/i.test(entry.sql ?? ""),
          ).length;
          const replay = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: createMutation,
                variables: {
                  key: "warm-user-a",
                  input: { name: "  Rider A bike  " },
                },
              },
              authorizationA,
            ),
          );
          assert.equal(responseJson(replay).data.createMotorcycle.id, bikeAId);
          const afterReplay = commandLog.filter(
            (entry) =>
              entry.name === "ExecuteStatementCommand" &&
              /insert into motorcycles/i.test(entry.sql ?? ""),
          ).length;
          assert.equal(afterReplay, beforeReplay);

          dataApi.loseNextCommitResponse();
          const unknownOutcome = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: createMutation,
                variables: {
                  key: "ambiguous-commit",
                  input: { name: "Committed despite timeout" },
                },
              },
              authorizationA,
            ),
          );
          assert.equal(
            responseJson(unknownOutcome).errors[0].extensions.code,
            "MUTATION_OUTCOME_UNKNOWN",
          );
          assert.equal(
            unknownOutcome.body.includes("synthetic response timeout"),
            false,
          );
          const ambiguousStatus = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: statusQuery,
                variables: {
                  operation: "createMotorcycle",
                  key: "ambiguous-commit",
                },
              },
              authorizationA,
            ),
          );
          const committedResult =
            responseJson(ambiguousStatus).data.mutationStatus;
          assert.equal(committedResult.state, "COMMITTED");
          const ambiguousBikeId = JSON.parse(committedResult.result).id;

          const beforeAmbiguousReplay = commandLog.filter(
            (entry) =>
              entry.name === "ExecuteStatementCommand" &&
              /insert into motorcycles/i.test(entry.sql ?? ""),
          ).length;
          const ambiguousReplay = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: createMutation,
                variables: {
                  key: "ambiguous-commit",
                  input: { name: "Committed despite timeout" },
                },
              },
              authorizationA,
            ),
          );
          assert.equal(
            responseJson(ambiguousReplay).data.createMotorcycle.id,
            ambiguousBikeId,
          );
          const afterAmbiguousReplay = commandLog.filter(
            (entry) =>
              entry.name === "ExecuteStatementCommand" &&
              /insert into motorcycles/i.test(entry.sql ?? ""),
          ).length;
          assert.equal(afterAmbiguousReplay, beforeAmbiguousReplay);

          const operationInsertCount = () =>
            commandLog.filter(
              (entry) =>
                entry.name === "ExecuteStatementCommand" &&
                /insert into mutation_operations/i.test(entry.sql ?? ""),
            ).length;
          const beforeResumingMutation = operationInsertCount();
          dataApi.failNextResumingStatements(
            /insert into mutation_operations/i,
            1,
          );
          const resumingMutation = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: createMutation,
                variables: {
                  key: "resuming-mutation",
                  input: { name: "Do not retry write" },
                },
              },
              authorizationA,
            ),
          );
          assert.equal(
            responseJson(resumingMutation).errors[0].extensions.code,
            "MUTATION_OUTCOME_UNKNOWN",
          );
          assert.equal(operationInsertCount() - beforeResumingMutation, 1);
          const resumingMutationStatus = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: statusQuery,
                variables: {
                  operation: "createMotorcycle",
                  key: "resuming-mutation",
                },
              },
              authorizationA,
            ),
          );
          assert.equal(
            responseJson(resumingMutationStatus).data.mutationStatus.state,
            "NOT_FOUND",
          );

          const dataClientCalls = commandLog.length;
          const executeCallsBeforeFailure = commandLog.filter(
            (entry) => entry.name === "ExecuteStatementCommand",
          ).length;
          dataApi.failNextStatementWith("synthetic database credential detail");
          const failedMutation = await invoke(
            artifactHandler,
            apiEvent(
              "/graphql",
              "POST",
              {
                query: createMutation,
                variables: {
                  key: "redacted-data-error",
                  input: { name: "Will fail" },
                },
              },
              authorizationA,
            ),
          );
          assert.ok(responseJson(failedMutation).errors?.length);
          assert.equal(
            failedMutation.body.includes(
              "synthetic database credential detail",
            ),
            false,
          );
          assert.ok(commandLog.length > dataClientCalls);
          assert.equal(
            commandLog.filter(
              (entry) => entry.name === "ExecuteStatementCommand",
            ).length - executeCallsBeforeFailure,
            1,
            "a failed write must not be automatically retried",
          );

          assert.ok(dataApi.clientAttempts.length > 0);
          assert.ok(dataApi.clientAttempts.every((attempts) => attempts === 1));
        },
      );

      runReleasePackager();
      const [secondArchive, secondManifest, secondChecksum] = await Promise.all(
        [
          readFile(archivePath),
          readFile(manifestPath, "utf8"),
          readFile(checksumPath, "utf8"),
        ],
      );
      assert.deepEqual(secondArchive, archive);
      assert.equal(
        createHash("sha256").update(secondArchive).digest("hex"),
        archiveHash,
      );
      assert.equal(secondManifest, manifestText);
      assert.equal(secondChecksum, `${archiveHash}  ${artifactName}.zip\n`);
    } finally {
      if (dataApi) {
        for (const client of dataApi.transactions.values()) client.release();
      }
      if (pool) {
        const subjects = ["subject-user-a", "subject-user-b"];
        try {
          await pool.query(
            `delete from users where id in (
               select user_id from cognito_identities
               where issuer = $1 and subject = any($2::text[])
             )`,
            [issuer, subjects],
          );
        } catch {
          // A failed migration or startup probe may precede the identity tables.
        }
        await pool.end();
      }
      if (artifactHandler) {
        // The warm Lambda app is intentionally process-scoped and has no per-request close.
      }
      if (originalGetJwk && SimpleJwksCache) {
        SimpleJwksCache.prototype.getJwk = originalGetJwk;
      }
      if (originalSend && RDSDataClient) {
        RDSDataClient.prototype.send = originalSend;
      }
      for (const key of Object.keys(process.env)) {
        if (!Object.hasOwn(envBefore, key)) delete process.env[key];
      }
      Object.assign(process.env, envBefore);
    }
  } finally {
    await rm(extractionRoot, { recursive: true, force: true });
  }
});
