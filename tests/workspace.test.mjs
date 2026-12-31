import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { URL } from "node:url";
import assert from "node:assert/strict";

test("workspace entry points load", async () => {
  await Promise.all([
    import("../apps/web/src/index.ts"),
    import("../apps/api/src/index.ts"),
    import("../packages/contracts/src/index.ts"),
  ]);
});

test("workspace package names use the TorqueTend scope", async () => {
  for (const [path, name] of [
    ["../package.json", "torque-tend"],
    ["../apps/api/package.json", "@torque-tend/api"],
    ["../apps/web/package.json", "@torque-tend/web"],
    ["../packages/contracts/package.json", "@torque-tend/contracts"],
  ]) {
    const manifest = JSON.parse(await readFile(new URL(path, import.meta.url)));
    assert.equal(manifest.name, name);
  }
});

test("Nest GraphQL resolves the patched ws version", () => {
  const apiRequire = createRequire(
    new URL("../apps/api/package.json", import.meta.url),
  );
  const graphqlRequire = createRequire(apiRequire.resolve("@nestjs/graphql"));
  assert.equal(graphqlRequire("ws/package.json").version, "8.23.4");
});

test("local database example matches Compose defaults", async () => {
  const [env, compose] = await Promise.all([
    readFile(new URL("../.env.example", import.meta.url), "utf8"),
    readFile(new URL("../compose.yaml", import.meta.url), "utf8"),
  ]);

  for (const key of ["POSTGRES_DB", "POSTGRES_USER"]) {
    assert.match(env, new RegExp(`^${key}=torque_tend$`, "m"));
    assert.ok(compose.includes(`${key}: \${${key}:-torque_tend}`));
  }
  assert.match(env, /^POSTGRES_PASSWORD=$/m);
  assert.ok(
    compose.includes("${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}"),
  );
  assert.ok(compose.includes('"127.0.0.1:5432:5432"'));
});
