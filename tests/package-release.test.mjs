import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { test } from "node:test";
import {
  collectFiles,
  excludeReleaseSecretFiles,
  validatePackagedFiles,
} from "../scripts/lambda-package-utils.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("release secret-file exclusions preserve runtime modules named credentials or secrets", async () => {
  const artifacts = join(root, "artifacts");
  await mkdir(artifacts, { recursive: true });
  const temporaryRoot = await mkdtemp(
    join(artifacts, ".package-release-test-"),
  );
  const stage = join(temporaryRoot, "stage");

  try {
    for (const moduleName of ["credentials", "secrets"]) {
      const directory = join(stage, "node_modules", moduleName);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "package.json"), "{}");
      await writeFile(
        join(directory, "index.js"),
        "export const available = true;",
      );
      await writeFile(join(directory, "credentials.json"), '{"example":true}');
    }
    await mkdir(join(stage, "config"), { recursive: true });
    await writeFile(join(stage, "config/credentials.json"), '{"example":true}');
    await writeFile(join(stage, ".npmrc"), "registry=https://registry.example");
    await writeFile(join(stage, "private-key.pem"), "synthetic key material");
    await writeFile(join(stage, ".env.production"), "EXAMPLE=placeholder");

    const files = await collectFiles(stage, {
      stageRoot: stage,
      excludedPath: excludeReleaseSecretFiles,
    });

    const paths = new Set(files.map(({ path }) => path));
    for (const moduleName of ["credentials", "secrets"]) {
      assert.ok(paths.has(`node_modules/${moduleName}/package.json`));
      assert.ok(paths.has(`node_modules/${moduleName}/index.js`));
      assert.ok(paths.has(`node_modules/${moduleName}/credentials.json`));
    }
    assert.ok(!paths.has("config/credentials.json"));
    assert.ok(!paths.has(".npmrc"));
    assert.ok(!paths.has("private-key.pem"));
    assert.ok(!paths.has(".env.production"));
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("release scanner permits only the published AWS example key", () => {
  const file = (text) => [{ path: "example.txt", data: Buffer.from(text) }];
  const example = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
  const syntheticKey = ["AKIA", "1234567890123456"].join("");
  const privateKeyMarker = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
  assert.doesNotThrow(() => validatePackagedFiles(file(example)));
  assert.throws(() =>
    validatePackagedFiles(file(`${example} ${syntheticKey}`)),
  );
  assert.throws(() => validatePackagedFiles(file(privateKeyMarker)));
});
