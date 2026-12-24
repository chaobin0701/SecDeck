import { constants, createReadStream, createWriteStream } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import path from "node:path";

export const MAX_ARTIFACT_BYTES = 500 * 1024 * 1024;

export function sanitizeUploadFilename(raw: string): string {
  const base = path
    .basename(raw || "file")
    .replace(/[\r\n\x00-\x1f/\\]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 200);
  return base || "unnamed-file";
}

export function detectImageMimeType(bytes: Buffer) {
  if (bytes.length < 12) return undefined;
  if (bytes.readBigUInt64BE(0) === 0x89504e470d0a1a0an) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const header = bytes.toString("ascii", 0, 6);
  if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP")
    return "image/webp";
}

export async function sessionWorkspace(
  dataDirectory: string,
  sessionId: string,
) {
  if (!/^[a-f\d-]{36}$/i.test(sessionId)) throw new Error("Invalid session ID");
  const root = path.resolve(dataDirectory, "workspaces");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = path.join(root, sessionId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await lstat(directory)).isSymbolicLink())
    throw new Error("Workspace cannot be a symlink");
  for (const name of ["input", "output", "project-assets", ".tmp"]) {
    const child = path.join(directory, name);
    await mkdir(child, { recursive: true, mode: 0o700 });
    if ((await lstat(child)).isSymbolicLink())
      throw new Error("Workspace directory cannot be a symlink");
  }
  return realpath(directory);
}

export async function projectFilesDirectory(
  dataDirectory: string,
  projectId: string,
) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(projectId))
    throw new Error("Invalid project ID");
  const root = path.resolve(dataDirectory, "project-files");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = path.join(root, projectId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await lstat(directory)).isSymbolicLink())
    throw new Error("Project files directory cannot be a symlink");
  return realpath(directory);
}

export async function importAttachment(
  dataDirectory: string,
  sessionId: string,
  id: string,
  filename: string,
  content: Buffer,
) {
  const workspace = await sessionWorkspace(dataDirectory, sessionId);
  const relative = path.join("input", `${id}-${sanitizeUploadFilename(filename)}`);
  const destination = path.join(workspace, relative);
  const temporary = path.join(workspace, "input", `.${randomUUID()}.tmp`);
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(content);
    await file.close();
    await rename(temporary, destination);
  } finally {
    await file.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
  }
  return relative;
}

export async function importAttachmentFromPath(
  dataDirectory: string,
  sessionId: string,
  id: string,
  filename: string,
  sourcePath: string,
) {
  const workspace = await sessionWorkspace(dataDirectory, sessionId);
  const relative = path.join("input", `${id}-${sanitizeUploadFilename(filename)}`);
  const destination = path.join(workspace, relative);
  const temporary = path.join(workspace, "input", `.${randomUUID()}.tmp`);
  try {
    try {
      await link(sourcePath, temporary);
    } catch {
      await copyFile(sourcePath, temporary);
    }
    await rename(temporary, destination);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
  return relative;
}

export interface ProjectAssetEntry {
  id: string;
  filename: string;
  sourcePath: string;
}

export async function syncProjectFilesToWorkspace(
  dataDirectory: string,
  sessionId: string,
  files: ProjectAssetEntry[],
): Promise<string[]> {
  const workspace = await sessionWorkspace(dataDirectory, sessionId);
  const assetsDir = path.join(workspace, "project-assets");
  const expectedNames = new Set<string>();
  const usedCounts = new Map<string, number>();
  const synced: string[] = [];

  for (const item of files) {
    const clean = sanitizeUploadFilename(item.filename);
    const seen = usedCounts.get(clean) ?? 0;
    usedCounts.set(clean, seen + 1);
    const parsed = path.parse(clean);
    const targetName =
      seen === 0 ? clean : `${parsed.name}-${seen + 1}${parsed.ext}`;
    expectedNames.add(targetName);
    const destination = path.join(assetsDir, targetName);
    const temporary = path.join(assetsDir, `.${randomUUID()}.tmp`);
    try {
      const srcStat = await lstat(item.sourcePath).catch(() => null);
      if (!srcStat || !srcStat.isFile()) continue;
      const dstStat = await lstat(destination).catch(() => null);
      if (
        dstStat &&
        dstStat.isFile() &&
        dstStat.ino === srcStat.ino &&
        dstStat.dev === srcStat.dev
      ) {
        synced.push(path.join("project-assets", targetName));
        continue;
      }
      try {
        await link(item.sourcePath, temporary);
      } catch {
        await copyFile(item.sourcePath, temporary);
      }
      await rename(temporary, destination);
      synced.push(path.join("project-assets", targetName));
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  for (const entry of await readdir(assetsDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "external") continue;
    if (!expectedNames.has(entry.name)) {
      await rm(path.join(assetsDir, entry.name), {
        recursive: true,
        force: true,
      }).catch(() => undefined);
    }
  }

  return synced;
}

export interface WorkspaceOutput {
  relative: string;
  sha256: string;
  size: number;
}

export async function resolveWorkspaceOutputPath(
  workspace: string,
  relative: string,
) {
  const root = path.join(workspace, "output");
  const filename = path.resolve(workspace, relative);
  if (!filename.startsWith(root + path.sep))
    throw new Error("Invalid output path");
  const canonical = await realpath(filename);
  if (canonical !== filename || !canonical.startsWith(root + path.sep))
    throw new Error("Output symlinks are not archived");
  return canonical;
}

export async function inspectWorkspaceOutput(
  workspace: string,
  relative: string,
): Promise<{ canonical: string; size: number; sha256: string; header: Buffer }> {
  const canonical = await resolveWorkspaceOutputPath(workspace, relative);
  const file = await open(
    canonical,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_ARTIFACT_BYTES)
      throw new Error(
        `产物必须是 ${Math.round(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB 以内的普通文件`,
      );
    const header = Buffer.alloc(Math.min(16, info.size));
    if (header.length > 0) {
      await file.read(header, 0, header.length, 0);
    }
    const hash = createHash("sha256");
    let totalBytes = 0;
    const stream = createReadStream("", {
      fd: file.fd,
      autoClose: false,
      start: 0,
    });
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_ARTIFACT_BYTES) {
        throw new Error(
          `产物超过 ${Math.round(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB`,
        );
      }
      hash.update(buf);
    }
    return {
      canonical,
      size: totalBytes,
      sha256: hash.digest("hex"),
      header,
    };
  } finally {
    await file.close();
  }
}

export async function copyWorkspaceOutputToStorage(
  workspace: string,
  relative: string,
  destinationPath: string,
): Promise<{ size: number; sha256: string; contentType: string }> {
  const canonical = await resolveWorkspaceOutputPath(workspace, relative);
  const file = await open(
    canonical,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  const temporary = `${destinationPath}.${randomUUID()}.tmp`;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_ARTIFACT_BYTES)
      throw new Error(
        `产物必须是 ${Math.round(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB 以内的普通文件`,
      );
    const header = Buffer.alloc(Math.min(16, info.size));
    if (header.length > 0) {
      await file.read(header, 0, header.length, 0);
    }
    const hash = createHash("sha256");
    let totalBytes = 0;
    const readStream = createReadStream("", {
      fd: file.fd,
      autoClose: false,
      start: 0,
    });
    readStream.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      hash.update(buf);
    });
    await pipeline(
      readStream,
      createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
    );
    if (totalBytes > MAX_ARTIFACT_BYTES) {
      throw new Error(
        `产物超过 ${Math.round(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB`,
      );
    }
    await rename(temporary, destinationPath);
    return {
      size: totalBytes,
      sha256: hash.digest("hex"),
      contentType: detectImageMimeType(header) ?? "application/octet-stream",
    };
  } finally {
    await file.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
  }
}

export async function readWorkspaceOutput(workspace: string, relative: string) {
  const canonical = await resolveWorkspaceOutputPath(workspace, relative);
  const file = await open(
    canonical,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_ARTIFACT_BYTES)
      throw new Error(
        `产物必须是 ${Math.round(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB 以内的普通文件`,
      );
    const content = await file.readFile();
    if (content.length > MAX_ARTIFACT_BYTES)
      throw new Error(
        `产物超过 ${Math.round(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB`,
      );
    return content;
  } finally {
    await file.close();
  }
}

export async function outputInventory(workspace: string) {
  const result: WorkspaceOutput[] = [];
  async function walk(relative: string) {
    for (const entry of await readdir(path.join(workspace, relative), {
      withFileTypes: true,
    })) {
      const child = path.join(relative, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) {
        const info = await lstat(path.join(workspace, child));
        if (info.size > MAX_ARTIFACT_BYTES) {
          result.push({
            relative: child,
            size: info.size,
            sha256: `oversized:${info.size}:${info.mtimeMs}`,
          });
          continue;
        }
        const inspected = await inspectWorkspaceOutput(workspace, child);
        result.push({
          relative: child,
          size: inspected.size,
          sha256: inspected.sha256,
        });
      }
    }
  }
  await walk("output");
  return result;
}
