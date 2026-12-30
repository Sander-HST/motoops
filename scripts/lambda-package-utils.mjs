import { Buffer } from "node:buffer";
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  symlink,
} from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import { isAbsolute, join, sep } from "node:path";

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

export function createZip(files) {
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

export function pnpmPackageName(path) {
  const storePath = path.match(/(?:^|\/)\.pnpm\/([^/]+)/)?.[1];
  if (!storePath) return undefined;
  const versionSeparator = storePath.indexOf(
    "@",
    storePath.startsWith("@") ? 1 : 0,
  );
  if (versionSeparator < 0) return undefined;
  return storePath.slice(0, versionSeparator).replace("+", "/");
}

export function excludeStandardPackageFiles(path) {
  return (
    path.endsWith(".map") ||
    /(^|\/)\.env(?:\.|$)/.test(path) ||
    /(^|\/)\.bin(\/|$)/.test(`${path}/`) ||
    path === "node_modules/.modules.yaml" ||
    path === "node_modules/.pnpm/lock.yaml" ||
    /(^|\/)(test|tests|fixtures|__tests__)(\/|$)/.test(`${path}/`)
  );
}

export function excludeReleaseSecretFiles(path, details) {
  return (
    /(^|\/)\.npmrc$/.test(path) ||
    /\.(?:pem|key|p12|pfx)$/i.test(path) ||
    (!path.startsWith("node_modules/") &&
      (details.isFile() || details.isSymbolicLink()) &&
      /(^|\/)(?:credentials?|secrets?)\.(?:json|ya?ml|toml|ini)$/i.test(path))
  );
}

export function validatePackagedFiles(files) {
  for (const { path, data, symlink = false } of files) {
    if (symlink) continue;
    const contents = data.toString("utf8");
    const exampleAccessKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
    const accessKeys = contents.match(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g) ?? [];
    if (
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(contents) ||
      accessKeys.some((key) => key !== exampleAccessKey)
    ) {
      throw new Error(`Refusing to package secret-like material: ${path}`);
    }
  }
}

export async function collectFiles(
  directory,
  {
    developmentDependencies = new Set(),
    excludedPath = () => false,
    stageRoot,
  },
  prefix = "",
) {
  const entries = (await readdir(directory)).sort();
  const files = [];
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry}` : entry;
    const absolute = join(directory, entry);
    const details = await lstat(absolute);
    if (
      developmentDependencies.has(pnpmPackageName(path)) ||
      excludeStandardPackageFiles(path) ||
      excludedPath(path, details)
    ) {
      continue;
    }
    if (details.isSymbolicLink()) {
      const target = await readlink(absolute);
      const resolvedTarget = await realpath(absolute);
      if (
        developmentDependencies.has(
          pnpmPackageName(joinPathFromStage(stageRoot, resolvedTarget)),
        )
      ) {
        continue;
      }
      if (
        isAbsolute(target) ||
        (resolvedTarget !== stageRoot &&
          !resolvedTarget.startsWith(`${stageRoot}${sep}`))
      ) {
        throw new Error(`Symlink escapes staging directory: ${path}`);
      }
      files.push({ path, data: Buffer.from(target), symlink: true });
      continue;
    }
    if (details.isDirectory()) {
      files.push(
        ...(await collectFiles(
          absolute,
          {
            developmentDependencies,
            excludedPath,
            stageRoot,
          },
          path,
        )),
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

function joinPathFromStage(stageRoot, absolutePath) {
  return absolutePath === stageRoot
    ? ""
    : absolutePath
        .slice(stageRoot.length + 1)
        .split(sep)
        .join("/");
}

export async function copyPackageTree(source, destination) {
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
