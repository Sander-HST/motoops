import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readlink,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import process from "node:process";
import { deflateRawSync } from "node:zlib";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { tmpdir } from "node:os";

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

const temporaryRoot = await mkdtemp(join(tmpdir(), "torque-tend-preview-"));
const deployed = join(temporaryRoot, "deployed");
const stage = join(temporaryRoot, "stage");

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const localRecords = [];
  const centralRecords = [];
  let offset = 0;
  for (const file of files) {
    const { path, data } = file;
    const name = Buffer.from(path, "utf8");
    const compressed = deflateRawSync(data, { level: 9 });
    const checksum = crc32(data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    localRecords.push(local, compressed);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt32LE((file.symlink ? 0o120777 : 0o100644) * 65536, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centralRecords.push(central);
    offset += local.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralRecords);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localRecords, centralDirectory, end]);
}

function pnpmPackageName(path) {
  const storePath = path.match(/(?:^|\/)\.pnpm\/([^/]+)/)?.[1];
  if (!storePath) return undefined;
  const versionSeparator = storePath.indexOf(
    "@",
    storePath.startsWith("@") ? 1 : 0,
  );
  if (versionSeparator < 0) return undefined;
  return storePath.slice(0, versionSeparator).replace("+", "/");
}

async function collectFiles(directory, developmentDependencies, prefix = "") {
  const entries = (await readdir(directory)).sort();
  const files = [];
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry}` : entry;
    const absolute = join(directory, entry);
    const details = await lstat(absolute);
    if (developmentDependencies.has(pnpmPackageName(path))) {
      continue;
    }
    if (
      path.endsWith(".map") ||
      /(^|\/)\.env(?:\.|$)/.test(path) ||
      /(^|\/)\.bin(\/|$)/.test(`${path}/`) ||
      path === "node_modules/.modules.yaml" ||
      path === "node_modules/.pnpm/lock.yaml" ||
      /(^|\/)(test|tests|fixtures|__tests__)(\/|$)/.test(`${path}/`)
    ) {
      continue;
    }
    if (details.isSymbolicLink()) {
      const target = await readlink(absolute);
      const resolvedTarget = await realpath(absolute);
      if (
        developmentDependencies.has(
          pnpmPackageName(relative(stage, resolvedTarget)),
        )
      ) {
        continue;
      }
      if (
        isAbsolute(target) ||
        (resolvedTarget !== stage &&
          !resolvedTarget.startsWith(`${stage}${sep}`))
      ) {
        throw new Error(`Symlink escapes staging directory: ${path}`);
      }
      files.push({ path, data: Buffer.from(target), symlink: true });
      continue;
    }
    if (details.isDirectory()) {
      files.push(
        ...(await collectFiles(absolute, developmentDependencies, path)),
      );
      continue;
    }
    if (!details.isFile()) {
      throw new Error(
        `Unexpected non-package file in staging directory: ${path}`,
      );
    }
    files.push({ path, data: await readFile(absolute) });
  }
  return files;
}

async function copyPackageTree(source, destination) {
  const details = await lstat(source);
  if (details.isSymbolicLink()) {
    await symlink(await readlink(source), destination);
    return;
  }
  if (details.isDirectory()) {
    await mkdir(destination, { recursive: true });
    for (const entry of (await readdir(source)).sort()) {
      await copyPackageTree(join(source, entry), join(destination, entry));
    }
    return;
  }
  if (!details.isFile()) {
    throw new Error(`Unexpected dependency file type: ${source}`);
  }
  await copyFile(source, destination);
}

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

  const files = await collectFiles(stage, developmentDependencies);
  files.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  const archive = zip(files);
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
  const temporaryArchive = join(output, `${archiveName}.tmp`);
  const temporaryManifest = join(output, `${baseName}.manifest.json.tmp`);
  const temporaryChecksum = join(output, `${baseName}.sha256.tmp`);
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
