import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { inflateRawSync } from "node:zlib";
import assert from "node:assert/strict";
import { test } from "node:test";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const artifactDirectory = join(root, "artifacts/non-deployable-lambda-preview");
const baseName = "torque-tend-api-NON-DEPLOYABLE-preview";
const archiveName = `${baseName}.zip`;

function runPackager() {
  const result = spawnSync(
    process.execPath,
    ["scripts/package-lambda-preview.mjs"],
    { cwd: root, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

async function extractArchive(archivePath, destination, manifestFiles) {
  const archive = await readFile(archivePath);
  const extracted = new Map();
  const manifestByPath = new Map(
    manifestFiles.map((file) => [file.path, file]),
  );
  let offset = 0;
  while (archive.readUInt32LE(offset) === 0x04034b50) {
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
    const compressed = archive.subarray(dataStart, dataStart + compressedSize);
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
    offset = dataStart + compressedSize;
  }
  assert.equal(archive.readUInt32LE(offset), 0x02014b50);
  return extracted;
}

test("non-deployable API package preview is reproducible and isolated", async () => {
  runPackager();
  const manifestPath = join(artifactDirectory, `${baseName}.manifest.json`);
  const checksumPath = join(artifactDirectory, `${baseName}.sha256`);
  const archivePath = join(artifactDirectory, archiveName);
  const firstManifestText = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(firstManifestText);
  const archive = await readFile(archivePath);
  const archiveHash = createHash("sha256").update(archive).digest("hex");

  assert.equal(
    manifest.artifact_kind,
    "non-deployable-lambda-packaging-preview",
  );
  assert.equal(manifest.deployable, false);
  assert.equal(manifest.promotion_allowed, false);
  assert.equal(manifest.lambda_handler, null);
  assert.equal(manifest.archive, archiveName);
  assert.equal(manifest.archive_sha256, archiveHash);
  assert.equal(
    (await readFile(checksumPath, "utf8")).trim(),
    `${archiveHash}  ${archiveName}`,
  );

  const temporaryRoot = await mkdtemp(join(tmpdir(), "torque-tend-isolated-"));
  const extractedDirectory = join(temporaryRoot, "extracted");
  try {
    await mkdir(extractedDirectory);
    const entries = await extractArchive(
      archivePath,
      extractedDirectory,
      manifest.files,
    );
    const entryNames = [...entries.keys()];
    assert.deepEqual(
      manifest.files.map(({ path }) => path).sort(),
      [...entryNames].sort(),
    );
    for (const { path, sha256 } of manifest.files) {
      assert.equal(
        createHash("sha256").update(entries.get(path).data).digest("hex"),
        sha256,
      );
    }
    assert.ok(entries.has("package.json"));
    assert.ok(entries.has("dist/app.js"));
    assert.ok(entries.has("dist/main.js"));
    assert.ok(entries.has("dist/db/migrate-command.js"));
    assert.ok(entries.has("drizzle/0000_lazy_maelstrom.sql"));
    assert.ok(entries.has("drizzle/meta/_journal.json"));
    assert.ok(entries.has("node_modules/pg"));
    assert.equal(
      JSON.parse(
        await readFile(
          join(extractedDirectory, "node_modules/pg/package.json"),
        ),
      ).name,
      "pg",
    );
    assert.ok(entries.has("NON-DEPLOYABLE-PREVIEW.txt"));
    assert.ok(
      entryNames.every(
        (path) =>
          !/(^|\/)(test|tests|fixtures|__tests__)(\/|$)/.test(path) &&
          !/(^|\/)\.env(?:\.|$)/.test(path) &&
          !path.endsWith(".map"),
      ),
    );
    assert.ok(
      entryNames.every(
        (path) => !path.startsWith("src/") && !path.startsWith("scripts/"),
      ),
    );
    const packageManifest = JSON.parse(entries.get("package.json").data);
    assert.equal(packageManifest.type, "module");
    assert.equal("devDependencies" in packageManifest, false);
    assert.equal("handler" in packageManifest, false);
    const [rootManifest, apiManifest] = await Promise.all([
      readFile(join(root, "package.json"), "utf8").then(JSON.parse),
      readFile(join(root, "apps/api/package.json"), "utf8").then(JSON.parse),
    ]);
    for (const dependency of [
      ...Object.keys(rootManifest.devDependencies ?? {}),
      ...Object.keys(apiManifest.devDependencies ?? {}),
    ]) {
      const storeName = dependency.replace("/", "+");
      assert.ok(
        entryNames.every((path) => !path.includes(`/.pnpm/${storeName}@`)),
        `${dependency} must not be in the production preview`,
      );
    }
    assert.ok(
      entryNames.every(
        (path) => !/^(?:dist\/)?(?:lambda|handler)\.(mjs|js|cjs)$/.test(path),
      ),
    );
    assert.match(
      entries.get("dist/main.js").data.toString("utf8"),
      /Production HTTP integration is not available/,
    );

    const importCheck = join(extractedDirectory, "verify-package-imports.mjs");
    await writeFile(
      importCheck,
      `import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { resolve, sep } from "node:path";
const root = fileURLToPath(new URL(".", import.meta.url));
for (const specifier of [
  "./dist/app.js",
  "./dist/auth.js",
  "./dist/db/adapter.js",
  "./dist/db/migration.js",
  "./dist/db/store.js",
  "./dist/maintenance.js",
  "./dist/mutations.js",
  "@nestjs/core",
  "aws-jwt-verify",
  "drizzle-orm/node-postgres",
  "drizzle-orm/aws-data-api/pg",
  "pg",
]) {
  const resolved = import.meta.resolve(specifier);
  if (!specifier.startsWith("./")) {
    assert.ok(
      fileURLToPath(resolved).startsWith(resolve(root, "node_modules") + sep),
      resolved,
    );
  }
  await import(specifier);
}
`,
    );
    const imported = spawnSync(process.execPath, [importCheck], {
      cwd: extractedDirectory,
      encoding: "utf8",
      env: { ...process.env, NODE_PATH: "" },
      maxBuffer: 10 * 1024 * 1024,
    });
    assert.equal(imported.status, 0, `${imported.stdout}\n${imported.stderr}`);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }

  runPackager();
  const secondArchiveHash = createHash("sha256")
    .update(await readFile(join(artifactDirectory, archiveName)))
    .digest("hex");
  assert.equal(secondArchiveHash, archiveHash);
  assert.equal(await readFile(manifestPath, "utf8"), firstManifestText);
});
