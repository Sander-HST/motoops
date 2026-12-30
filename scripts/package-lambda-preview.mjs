import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import process from "node:process";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, URL } from "node:url";
import {
  collectFiles,
  copyPackageTree,
  createZip,
} from "./lambda-package-utils.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const api = join(root, "apps/api");
const output = join(root, "artifacts/non-deployable-lambda-preview");
const baseName = "torque-tend-api-NON-DEPLOYABLE-preview";
const archiveName = `${baseName}.zip`;
const pinnedNode = (await readFile(join(root, ".nvmrc"), "utf8")).trim();
const packageManager = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
).packageManager;
const pinnedPnpm = packageManager.split("@")[1];

if (process.version !== `v${pinnedNode}`) {
  throw new Error(`Use the pinned Node.js ${pinnedNode} toolchain`);
}

const pnpmVersion = execFileSync("corepack", ["pnpm", "--version"], {
  cwd: root,
  encoding: "utf8",
}).trim();
if (pnpmVersion !== pinnedPnpm) {
  throw new Error(`Use the pinned pnpm ${pinnedPnpm} toolchain`);
}

await mkdir(join(root, "artifacts"), { recursive: true });
const temporaryRoot = await mkdtemp(
  join(root, "artifacts/.lambda-preview-work-"),
);
const deployed = join(temporaryRoot, "deployed");
const stage = join(temporaryRoot, "stage");

try {
  execFileSync(
    "corepack",
    [
      "pnpm",
      "--filter",
      "@torque-tend/api",
      "deploy",
      "--prod",
      "--legacy",
      deployed,
    ],
    { cwd: root, stdio: "inherit" },
  );
  await mkdir(stage);
  const apiManifest = JSON.parse(
    await readFile(join(api, "package.json"), "utf8"),
  );
  const rootManifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  const developmentDependencies = new Set([
    ...Object.keys(rootManifest.devDependencies ?? {}),
    ...Object.keys(apiManifest.devDependencies ?? {}),
  ]);
  await writeFile(
    join(stage, "package.json"),
    `${JSON.stringify(
      {
        name: apiManifest.name,
        version: apiManifest.version,
        private: true,
        type: "module",
        dependencies: apiManifest.dependencies,
      },
      null,
      2,
    )}\n`,
  );
  for (const directory of ["dist", "drizzle"]) {
    await copyPackageTree(join(deployed, directory), join(stage, directory));
  }
  await copyPackageTree(
    join(deployed, "node_modules"),
    join(stage, "node_modules"),
  );
  await rm(join(stage, "node_modules/.pnpm/node_modules/@torque-tend/api"), {
    force: true,
  });
  await writeFile(
    join(stage, "NON-DEPLOYABLE-PREVIEW.txt"),
    "NON-DEPLOYABLE PREVIEW ONLY. No Lambda handler or HTTP event adapter is included. Do not deploy, promote, or attach AWS credentials to this archive. The production HTTP startup guard remains in effect.\n",
  );

  const files = await collectFiles(stage, {
    developmentDependencies,
    stageRoot: stage,
    excludedPath: (path) => path === "dist/lambda.js",
  });
  files.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  const archive = createZip(files);
  const archiveHash = createHash("sha256").update(archive).digest("hex");
  const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  const manifest = {
    artifact_kind: "non-deployable-lambda-packaging-preview",
    deployable: false,
    promotion_allowed: false,
    lambda_handler: null,
    source_commit: sourceCommit,
    toolchain: { node: process.version, pnpm: pnpmVersion },
    archive: archiveName,
    archive_sha256: archiveHash,
    files: files.map(({ path, data, symlink = false }) => ({
      path,
      sha256: createHash("sha256").update(data).digest("hex"),
      symlink,
    })),
  };

  await mkdir(output, { recursive: true });
  const temporaryArchive = join(temporaryRoot, archiveName);
  const temporaryManifest = join(temporaryRoot, `${baseName}.manifest.json`);
  const temporaryChecksum = join(temporaryRoot, `${baseName}.sha256`);
  await writeFile(temporaryArchive, archive);
  await writeFile(temporaryManifest, `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(temporaryChecksum, `${archiveHash}  ${archiveName}\n`);
  await rename(temporaryArchive, join(output, archiveName));
  await rename(temporaryManifest, join(output, `${baseName}.manifest.json`));
  await rename(temporaryChecksum, join(output, `${baseName}.sha256`));
  process.stdout.write(
    `Created ${relative(root, join(output, archiveName)).split(sep).join("/")}\n`,
  );
  process.stdout.write(`SHA-256 ${archiveHash}\n`);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
