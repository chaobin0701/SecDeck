import { createHash, randomUUID } from 'node:crypto';
import {
  access,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { zipSync } from 'fflate';
import type { Database } from '@sentinelforge/database';
import { resources } from '@sentinelforge/database/schema';
import { skillConfigSchema } from '@sentinelforge/contracts';
import { eq } from 'drizzle-orm';

export const MAX_SKILL_FILES = 500;
export const MAX_SKILL_BYTES = 50 * 1024 * 1024;
const MAX_EDITABLE_FILE_BYTES = 2 * 1024 * 1024;
const DIRECTORY_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,99}$/u;
const TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.html',
  '.css',
  '.scss',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.sql',
  '.csv',
  '.ini',
  '.conf',
  '.log',
]);

export interface SkillTreeEntry {
  path: string;
  type: 'file' | 'directory';
  size: number;
  contentType: string;
  updatedAt: string;
}
export interface SkillManifest {
  digest: string;
  fileCount: number;
  totalBytes: number;
  files: SkillTreeEntry[];
}

export interface SkillFileValue {
  path: string;
  encoding: 'utf8' | 'base64';
  content: string;
  contentType: string;
  size: number;
  digest: string;
  updatedAt: string;
}

export interface ImportedSkillFile {
  path: string;
  content: string;
  encoding?: 'utf8' | 'base64';
}

function sha256(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

function unquoteFrontmatterValue(value: string) {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return String(JSON.parse(trimmed));
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseSkillMarkdown(markdown: string) {
  if (!markdown.startsWith('---')) return { metadata: {} as Record<string, string>, body: markdown };
  const firstLineEnd = markdown.indexOf('\n');
  if (firstLineEnd === -1) return { metadata: {} as Record<string, string>, body: markdown };
  const closing = markdown.indexOf('\n---', firstLineEnd);
  if (closing === -1) return { metadata: {} as Record<string, string>, body: markdown };
  const raw = markdown.slice(firstLineEnd + 1, closing);
  const metadata: Record<string, string> = {};
  const lines = raw.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    const blockStyle = /^([|>])[+-]?\s*$/.exec(value.trim());
    if (!blockStyle) {
      metadata[key] = unquoteFrontmatterValue(value);
      continue;
    }
    const blockLines: string[] = [];
    while (index + 1 < lines.length) {
      const next = lines[index + 1];
      if (next.trim() && !/^\s+/.test(next)) break;
      blockLines.push(next);
      index += 1;
    }
    const nonEmptyLines = blockLines.filter((item) => item.trim());
    const indentation = nonEmptyLines.length
      ? Math.min(
          ...nonEmptyLines.map(
            (item) => /^\s*/.exec(item)?.[0].length ?? 0,
          ),
        )
      : 0;
    const content = blockLines.map((item) =>
      item.trim() ? item.slice(indentation) : '',
    );
    metadata[key] =
      blockStyle[1] === '>'
        ? content.join(' ').replace(/\s+/g, ' ').trim()
        : content.join('\n').trim();
  }
  const delimiterEnd = closing + 4;
  const body = markdown
    .slice(delimiterEnd)
    .replace(/^\r?\n/, '');
  return { metadata, body };
}

export function renderSkillMarkdown(input: {
  name: string;
  description: string;
  instructions: string;
  whenToUse?: string;
}) {
  const lines = [
    '---',
    `name: ${JSON.stringify(input.name)}`,
    `description: ${JSON.stringify(input.description)}`,
  ];
  if (input.whenToUse?.trim()) lines.push(`whenToUse: ${JSON.stringify(input.whenToUse.trim())}`);
  lines.push('---', input.instructions);
  return lines.join('\n');
}

export function slugifySkillDirectory(name: string, id: string) {
  const slug = name
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || `skill-${id.slice(0, 8)}`;
}

export function normalizeSkillPath(relativePath: string) {
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\/+/, '');
  if (!normalized || normalized === '.') return '';
  const segments = normalized.split('/');
  if (
    segments.some(
      (segment) => !segment || segment === '.' || segment === '..' || segment.includes('\0'),
    )
  )
    throw new Error('技能文件路径无效');
  if (/^[A-Za-z]:/.test(normalized)) throw new Error('技能文件路径不能使用绝对路径');
  return segments.join('/');
}

function contentTypeForPath(filePath: string) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.md' || extension === '.markdown') return 'text/markdown';
  if (extension === '.json') return 'application/json';
  if (extension === '.yaml' || extension === '.yml') return 'text/yaml';
  if (extension === '.html') return 'text/html';
  if (extension === '.css') return 'text/css';
  if (extension === '.svg') return 'image/svg+xml';
  if (extension === '.png') return 'image/png';
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg';
  if (extension === '.gif') return 'image/gif';
  if (extension === '.webp') return 'image/webp';
  if (extension === '.pdf') return 'application/pdf';
  if (TEXT_EXTENSIONS.has(extension)) return 'text/plain';
  return 'application/octet-stream';
}

function isTextPath(filePath: string) {
  return TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export class SkillDirectoryStore {
  readonly root: string;

  constructor(readonly dataDirectory: string) {
    this.root = path.join(dataDirectory, 'skills');
  }

  async ensureRoot() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await mkdir(path.join(this.root, '.staging'), { recursive: true, mode: 0o700 });
    await mkdir(path.join(this.root, '.imports'), { recursive: true, mode: 0o700 });
  }

  private validateDirectory(directory: string) {
    if (!DIRECTORY_PATTERN.test(directory) || directory === '.staging' || directory === '.imports')
      throw new Error('技能目录名称无效');
    return directory;
  }

  directoryPath(directory: string) {
    return path.join(this.root, this.validateDirectory(directory));
  }

  async allocateDirectory(name: string, id: string) {
    await this.ensureRoot();
    const base = slugifySkillDirectory(name, id);
    for (let index = 0; index < 1000; index += 1) {
      const candidate = index === 0 ? base : `${base}-${index + 1}`;
      try {
        await access(this.directoryPath(candidate));
      } catch {
        return candidate;
      }
    }
    return `${base}-${randomUUID().slice(0, 8)}`;
  }

  private async scanRoot(root: string): Promise<SkillManifest> {
    const files: SkillTreeEntry[] = [];
    let totalBytes = 0;
    const digestInput: Array<{ path: string; sha256: string }> = [];

    const walk = async (current: string, relative = '') => {
      const entries = await readdir(current, { withFileTypes: true });
      for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
        if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
        const absolute = path.join(current, entry.name);
        const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
        const info = await lstat(absolute);
        if (info.isSymbolicLink()) continue;
        if (info.isDirectory()) {
          files.push({
            path: childRelative,
            type: 'directory',
            size: 0,
            contentType: 'inode/directory',
            updatedAt: info.mtime.toISOString(),
          });
          if (files.length > MAX_SKILL_FILES) throw new Error('技能文件数量超过限制');
          await walk(absolute, childRelative);
          continue;
        }
        if (!info.isFile()) continue;
        totalBytes += info.size;
        if (files.length >= MAX_SKILL_FILES || totalBytes > MAX_SKILL_BYTES)
          throw new Error('技能目录超过文件数量或大小限制');
        const bytes = await readFile(absolute);
        const fileDigest = sha256(bytes);
        files.push({
          path: childRelative,
          type: 'file',
          size: info.size,
          contentType: contentTypeForPath(childRelative),
          updatedAt: info.mtime.toISOString(),
        });
        digestInput.push({ path: childRelative, sha256: fileDigest });
      }
    };

    await walk(root);
    return {
      digest: sha256(JSON.stringify(digestInput)),
      fileCount: files.filter((entry) => entry.type === 'file').length,
      totalBytes,
      files,
    };
  }

  private async copyTree(source: string, destination: string) {
    await mkdir(destination, { recursive: true, mode: 0o700 });
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
      const from = path.join(source, entry.name);
      const to = path.join(destination, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await this.copyTree(from, to);
        continue;
      }
      if (entry.isFile()) await copyFile(from, to);
    }
  }

  async scan(directory: string): Promise<SkillManifest> {
    return this.scanRoot(this.directoryPath(directory));
  }

  async hydrate(record: typeof resources.$inferSelect, options: { scan?: boolean } = {}) {
    const parsedConfig = skillConfigSchema.parse(record.config);
    const directory =
      parsedConfig.directory?.trim() ||
      (await this.allocateDirectory(record.name, record.id));
    const root = this.directoryPath(directory);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const entrypoint = normalizeSkillPath(parsedConfig.entrypoint || 'SKILL.md') || 'SKILL.md';
    const entryPath = path.join(this.directoryPath(directory), entrypoint);
    try {
      await access(entryPath);
    } catch {
      await writeFile(
        entryPath,
        renderSkillMarkdown({
          name: record.name,
          description: parsedConfig.description,
          instructions: parsedConfig.instructions,
        }),
        { encoding: 'utf8', mode: 0o600 },
      );
    }
    const markdown = await readFile(entryPath, 'utf8');
    const parsed = parseSkillMarkdown(markdown);
    const digest =
      options.scan === false
        ? parsedConfig.digest
        : (await this.scan(directory)).digest;
    return skillConfigSchema.parse({
      ...parsedConfig,
      schemaVersion: 2,
      directory,
      entrypoint,
      digest,
      description: (parsed.metadata.description || parsedConfig.description).slice(0, 1024),
      instructions: parsed.body.slice(0, 50000),
    });
  }

  async hydrateRecord(
    record: typeof resources.$inferSelect,
    options: { scan?: boolean } = {},
  ) {
    return { ...record, config: await this.hydrate(record, options) };
  }

  async writeEntry(
    record: typeof resources.$inferSelect,
    config: ReturnType<typeof skillConfigSchema.parse>,
    markdown?: string,
  ) {
    const directory = config.directory || (await this.allocateDirectory(record.name, record.id));
    const root = this.directoryPath(directory);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const entrypoint = normalizeSkillPath(config.entrypoint || 'SKILL.md') || 'SKILL.md';
    const entryPath = path.join(root, entrypoint);
    const content =
      markdown ??
      renderSkillMarkdown({
        name: record.name,
        description: config.description,
        instructions: config.instructions,
      });
    await mkdir(path.dirname(entryPath), { recursive: true, mode: 0o700 });
    const temporary = `${entryPath}.${randomUUID()}.tmp`;
    await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, entryPath);
    return this.hydrate(record);
  }

  async readFile(record: typeof resources.$inferSelect, relativePath: string): Promise<SkillFileValue> {
    const config = await this.hydrate(record, { scan: false });
    const normalized = normalizeSkillPath(relativePath);
    if (!normalized) throw new Error('请选择技能文件');
    const absolute = path.join(this.directoryPath(config.directory!), normalized);
    const info = await lstat(absolute);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('技能文件不存在或类型无效');
    if (info.size > MAX_EDITABLE_FILE_BYTES)
      throw new Error('文件超过在线查看限制，请下载后查看');
    const bytes = await readFile(absolute);
    const text = isTextPath(normalized);
    return {
      path: normalized,
      encoding: text ? 'utf8' : 'base64',
      content: text ? bytes.toString('utf8') : bytes.toString('base64'),
      contentType: contentTypeForPath(normalized),
      size: info.size,
      digest: sha256(bytes),
      updatedAt: info.mtime.toISOString(),
    };
  }

  async writeFile(
    record: typeof resources.$inferSelect,
    input: ImportedSkillFile & { baseDigest?: string },
  ) {
    const config = await this.hydrate(record, { scan: false });
    const normalized = normalizeSkillPath(input.path);
    if (!normalized) throw new Error('技能文件路径不能为空');
    const absolute = path.join(this.directoryPath(config.directory!), normalized);
    const content = Buffer.from(input.content, input.encoding === 'base64' ? 'base64' : 'utf8');
    if (content.length > MAX_EDITABLE_FILE_BYTES)
      throw new Error('单个在线编辑文件不能超过 2 MiB');
    if (input.baseDigest) {
      try {
        const current = await readFile(absolute);
        if (sha256(current) !== input.baseDigest)
          throw new Error('文件已被其他操作修改，请刷新后重试');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    await mkdir(path.dirname(absolute), { recursive: true, mode: 0o700 });
    const temporary = `${absolute}.${randomUUID()}.tmp`;
    await writeFile(temporary, content, { mode: 0o600 });
    await rename(temporary, absolute);
    if (normalized === (config.entrypoint || 'SKILL.md')) {
      const parsed = parseSkillMarkdown(content.toString('utf8'));
      const nextConfig = skillConfigSchema.parse({
        ...config,
        description: (parsed.metadata.description || config.description).slice(0, 1024),
        instructions: parsed.body.slice(0, 50000),
      });
      await this.writeEntry(record, nextConfig, content.toString('utf8'));
    }
    return this.hydrate(record);
  }

  async createDirectory(record: typeof resources.$inferSelect, relativePath: string) {
    const config = await this.hydrate(record, { scan: false });
    const normalized = normalizeSkillPath(relativePath);
    if (!normalized) throw new Error('目录路径不能为空');
    await mkdir(path.join(this.directoryPath(config.directory!), normalized), {
      recursive: true,
      mode: 0o700,
    });
    return this.hydrate(record);
  }

  async removeEntry(record: typeof resources.$inferSelect, relativePath: string) {
    const config = await this.hydrate(record, { scan: false });
    const normalized = normalizeSkillPath(relativePath);
    if (!normalized || normalized === config.entrypoint || normalized === 'SKILL.md')
      throw new Error('SKILL.md 是技能入口文件，不能删除');
    await rm(path.join(this.directoryPath(config.directory!), normalized), {
      recursive: true,
      force: true,
    });
    return this.hydrate(record);
  }

  async replaceFromFiles(
    record: typeof resources.$inferSelect,
    directory: string,
    inputFiles: ImportedSkillFile[],
  ) {
    await this.ensureRoot();
    const normalizedFiles = inputFiles.map((file) => ({
      ...file,
      path: normalizeSkillPath(file.path),
    }));
    if (!normalizedFiles.some((file) => file.path === 'SKILL.md'))
      throw new Error('技能包根目录必须包含 SKILL.md');
    if (normalizedFiles.some((file) => !file.path))
      throw new Error('技能包不能包含空文件路径');
    if (normalizedFiles.length > MAX_SKILL_FILES) throw new Error('技能包文件数量超过限制');

    const staging = path.join(this.root, '.staging', randomUUID());
    const destination = this.directoryPath(directory);
    const backup = path.join(this.root, '.staging', `backup-${randomUUID()}`);
    await mkdir(staging, { recursive: true, mode: 0o700 });
    try {
      let totalBytes = 0;
      for (const file of normalizedFiles) {
        const bytes = Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8');
        totalBytes += bytes.length;
        if (totalBytes > MAX_SKILL_BYTES) throw new Error('技能包解压后大小超过限制');
        const target = path.join(staging, file.path);
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await writeFile(target, bytes, { mode: 0o600 });
      }
      try {
        await access(destination);
        await rename(destination, backup);
      } catch {
        // No existing skill directory to replace.
      }
      await rename(staging, destination);
      await rm(backup, { recursive: true, force: true });
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      try {
        await access(backup);
        await rm(destination, { recursive: true, force: true });
        await rename(backup, destination);
      } catch {
        // No backup to restore.
      }
      throw error;
    }
    return this.hydrate(record);
  }

  async removeSkill(record: typeof resources.$inferSelect) {
    const config = skillConfigSchema.parse(record.config);
    if (!config.directory) return;
    await rm(this.directoryPath(config.directory), { recursive: true, force: true });
  }

  async exportZip(record: typeof resources.$inferSelect) {
    const config = await this.hydrate(record);
    const manifest = await this.scan(config.directory!);
    const files: Record<string, Uint8Array> = {};
    for (const entry of manifest.files) {
      if (entry.type !== 'file') continue;
      files[entry.path] = await readFile(
        path.join(this.directoryPath(config.directory!), entry.path),
      );
    }
    return zipSync(files, { level: 6 });
  }

  async snapshotForRun(runId: string, record: typeof resources.$inferSelect) {
    const config = await this.hydrate(record);
    const destination = path.join(
      this.dataDirectory,
      'runtime',
      'skills',
      runId,
      config.directory!,
    );
    const entrypoint = config.entrypoint || 'SKILL.md';
    try {
      await access(path.join(destination, entrypoint));
    } catch {
      await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
      await rm(destination, { recursive: true, force: true });
      await this.copyTree(this.directoryPath(config.directory!), destination);
    }
    const markdown = await readFile(path.join(destination, entrypoint), 'utf8');
    const parsed = parseSkillMarkdown(markdown);
    const manifest = await this.scanRoot(destination);
    return {
      ...config,
      description: (parsed.metadata.description || config.description).slice(0, 1024),
      instructions: parsed.body,
      rootPath: destination,
      files: manifest.files,
    };
  }
}

export async function initializeSkillDirectories(db: Database, dataDirectory: string) {
  const store = new SkillDirectoryStore(dataDirectory);
  const records = await db.select().from(resources).where(eq(resources.kind, 'skills'));
  for (const record of records) {
    const config = await store.hydrate(record);
    if (JSON.stringify(config) === JSON.stringify(record.config)) continue;
    await db
      .update(resources)
      .set({ config, updatedAt: new Date() })
      .where(eq(resources.id, record.id));
  }
}
