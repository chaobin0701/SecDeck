import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { resources, auditLogs } from '@sentinelforge/database/schema';
import { skillConfigSchema } from '@sentinelforge/contracts';
import { audit } from '../access.js';
import { HttpError, requirePermission, type Services } from '../context.js';
import {
  parseSkillMarkdown,
  MAX_SKILL_BYTES,
  MAX_SKILL_FILES,
  SkillDirectoryStore,
  type ImportedSkillFile,
} from '../skill-files.js';

const execute = promisify(execFile);
const skillParams = z.object({ id: z.string().min(1).max(200) });
const fileQuery = z.object({ path: z.string().min(1).max(2000) });
const fileInput = z.object({
  path: z.string().trim().min(1).max(2000),
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
  baseDigest: z.string().regex(/^[a-f\d]{64}$/i).optional(),
});
const directoryInput = z.object({ path: z.string().trim().min(1).max(2000) });
const importedFileSchema = z.object({
  path: z.string().trim().min(1).max(2000),
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']).default('utf8'),
});
const importInput = z.object({
  enabled: z.boolean().default(true),
  rootPath: z.string().max(2000).optional(),
  files: z.array(importedFileSchema).max(500).optional(),
  archive: z.object({
    filename: z.string().max(255),
    data: z.string().max(70 * 1024 * 1024),
  }).optional(),
  source: z.object({
    kind: z.enum(['folder', 'zip']),
    url: z.string().max(2048).optional(),
    path: z.string().max(1000).optional(),
  }).optional(),
}).refine((value) => Boolean(value.files?.length || value.archive), {
  message: '请选择技能目录或 ZIP 文件',
});
const gitPreviewInput = z.object({
  url: z.url().max(2048).refine((value) => value.startsWith('https://'), '仅支持 HTTPS Git 仓库'),
});
const gitImportInput = gitPreviewInput.extend({
  rootPath: z.string().trim().min(1).max(2000),
  enabled: z.boolean().default(true),
});

function assertImportableGitUrl(value: string) {
  const parsed = new URL(value);
  if (parsed.username || parsed.password)
    throw new HttpError(400, 'GIT_CREDENTIALS_NOT_SUPPORTED', 'Git 地址不能包含用户名或密码');
}
interface GitPreviewFile {
  rootPath: string;
  name: string;
  description: string;
  fileCount: number;
  totalBytes: number;
}

async function collectFiles(
  root: string,
  relative = '',
  budget = { fileCount: 0, totalBytes: 0 },
): Promise<ImportedSkillFile[]> {
  const output: ImportedSkillFile[] = [];
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    if (
      entry.name === '.git' ||
      entry.name === 'node_modules' ||
      entry.name === '.DS_Store' ||
      entry.name === 'Thumbs.db'
    )
      continue;
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    const absolute = path.join(root, childRelative);
    const info = await lstat(absolute);
    if (info.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      output.push(...(await collectFiles(root, childRelative, budget)));
      continue;
    }
    if (!info.isFile()) continue;
    budget.fileCount += 1;
    budget.totalBytes += info.size;
    if (budget.fileCount > MAX_SKILL_FILES || budget.totalBytes > MAX_SKILL_BYTES)
      throw new Error('Git 技能仓库超过文件数量或大小限制');
    output.push({
      path: childRelative,
      content: (await readFile(absolute)).toString('base64'),
      encoding: 'base64',
    });
  }
  return output;
}

function detectSkillRoots(files: ImportedSkillFile[]) {
  const roots = new Set<string>();
  for (const file of files) {
    const normalized = file.path.replaceAll('\\', '/').replace(/^\/+/, '');
    if (normalized === 'SKILL.md') roots.add('');
    if (normalized.endsWith('/SKILL.md')) roots.add(path.posix.dirname(normalized));
  }
  return [...roots].sort((left, right) => left.localeCompare(right));
}

function filesForRoot(files: ImportedSkillFile[], rootPath: string) {
  const prefix = rootPath ? `${rootPath.replace(/\/+$/, '')}/` : '';
  return files
    .filter((file) => !prefix || file.path.replaceAll('\\', '/').startsWith(prefix))
    .map((file) => ({
      ...file,
      path: file.path.replaceAll('\\', '/').slice(prefix.length),
    }));
}

function decodeArchive(data: string) {
  let fileCount = 0;
  let totalBytes = 0;
  const archive = unzipSync(Buffer.from(data, 'base64'), {
    filter(file) {
      if (file.name.endsWith('/')) return false;
      fileCount += 1;
      totalBytes += file.originalSize;
      if (fileCount > MAX_SKILL_FILES || totalBytes > MAX_SKILL_BYTES)
        throw new Error('技能 ZIP 解压后超过文件数量或大小限制');
      return true;
    },
  });
  return Object.entries(archive)
    .filter(([filePath]) => !filePath.endsWith('/'))
    .map(([filePath, content]) => ({
      path: filePath,
      content: Buffer.from(content).toString('base64'),
      encoding: 'base64' as const,
    }));
}

function throwSkillError(error: unknown): never {
  if (error instanceof HttpError) throw error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const message = error instanceof Error ? error.message : '技能文件操作失败';
  if (code === 'ENOENT') throw new HttpError(404, 'NOT_FOUND', '技能文件不存在');
  if (message.includes('已被其他操作修改'))
    throw new HttpError(409, 'SKILL_FILE_CONFLICT', message);
  if (message.includes('超过')) throw new HttpError(413, 'SKILL_FILE_TOO_LARGE', message);
  if (
    message.includes('路径') ||
    message.includes('不能删除') ||
    message.includes('必须包含')
  )
    throw new HttpError(400, 'INVALID_SKILL_FILE', message);
  throw error;
}

async function gitPreview(url: string): Promise<{ files: ImportedSkillFile[]; checkout: string; candidates: GitPreviewFile[] }> {
  const checkout = await mkdtemp(path.join(tmpdir(), 'sentinelforge-skill-git-'));
  try {
    await execute('git', ['clone', '--depth', '1', '--filter=blob:none', url, checkout], {
      timeout: 60_000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const files = await collectFiles(checkout);
    const candidates = detectSkillRoots(files).map((rootPath) => {
      const scoped = filesForRoot(files, rootPath);
      const entry = scoped.find((file) => file.path === 'SKILL.md');
      const markdown = entry
        ? Buffer.from(entry.content, 'base64').toString('utf8')
        : '';
      const parsed = parseSkillMarkdown(markdown);
      return {
        rootPath,
        name: parsed.metadata.name || path.posix.basename(rootPath) || 'skill',
        description: parsed.metadata.description || '',
        fileCount: scoped.length,
        totalBytes: scoped.reduce(
          (total, file) => total + Buffer.from(file.content, 'base64').length,
          0,
        ),
      };
    });
    return { files, checkout, candidates };
  } catch (error) {
    await rm(checkout, { recursive: true, force: true });
    throw error;
  }
}

async function loadGitPreview(url: string) {
  try {
    return await gitPreview(url);
  } catch (error) {
    if (error instanceof Error && error.message.includes('超过')) throwSkillError(error);
    throw new HttpError(400, 'GIT_IMPORT_FAILED', '无法读取 Git 仓库，请检查地址和网络连接');
  }
}

export async function skillRoutes(app: FastifyInstance, services: Services) {
  const { db, config } = services;
  const store = new SkillDirectoryStore(config.dataDirectory);

  async function skillRecord(id: string) {
    const [record] = await db
      .select()
      .from(resources)
      .where(and(eq(resources.id, id), eq(resources.kind, 'skills')));
    if (!record) throw new HttpError(404, 'NOT_FOUND', '技能不存在');
    return record;
  }

  app.get(
    '/api/v1/skills/:id/tree',
    { schema: { tags: ['Skills'], params: skillParams } },
    async (request) => {
      requirePermission(request, 'projects:read');
      const { id } = skillParams.parse(request.params);
      const record = await skillRecord(id);
      const skill = await store.hydrateRecord(record);
      const manifest = await store.scan(skill.config.directory!);
      return {
        id: record.id,
        name: record.name,
        enabled: record.enabled,
        config: skill.config,
        files: manifest.files,
      };
    },
  );

  app.get(
    '/api/v1/skills/:id/file',
    { schema: { tags: ['Skills'], params: skillParams, querystring: fileQuery } },
    async (request) => {
      requirePermission(request, 'projects:read');
      const { id } = skillParams.parse(request.params);
      const { path: relativePath } = fileQuery.parse(request.query);
      try {
        return await store.readFile(await skillRecord(id), relativePath);
      } catch (error) {
        throwSkillError(error);
      }
    },
  );

  app.put(
    '/api/v1/skills/:id/file',
    {
      bodyLimit: 3 * 1024 * 1024,
      schema: { tags: ['Skills'], params: skillParams, body: fileInput },
    },
    async (request) => {
      requirePermission(request, 'platform:manage');
      const { id } = skillParams.parse(request.params);
      const input = fileInput.parse(request.body);
      const record = await skillRecord(id);
      let config;
      try {
        config = await store.writeFile(record, input);
      } catch (error) {
        throwSkillError(error);
      }
      const [updated] = await db
        .update(resources)
        .set({ config, updatedAt: new Date() })
        .where(eq(resources.id, id))
        .returning();
      await db.insert(auditLogs).values(audit(request, 'skill.file.save', `${id}:${input.path}`));
      return store.readFile(updated, input.path);
    },
  );

  app.post(
    '/api/v1/skills/:id/directory',
    { schema: { tags: ['Skills'], params: skillParams, body: directoryInput } },
    async (request, reply) => {
      requirePermission(request, 'platform:manage');
      const { id } = skillParams.parse(request.params);
      const input = directoryInput.parse(request.body);
      let config;
      try {
        config = await store.createDirectory(await skillRecord(id), input.path);
      } catch (error) {
        throwSkillError(error);
      }
      await db.update(resources).set({ config, updatedAt: new Date() }).where(eq(resources.id, id));
      await db.insert(auditLogs).values(audit(request, 'skill.directory.create', `${id}:${input.path}`));
      return reply.code(201).send({ path: input.path });
    },
  );

  app.delete(
    '/api/v1/skills/:id/file',
    { schema: { tags: ['Skills'], params: skillParams, querystring: fileQuery } },
    async (request, reply) => {
      requirePermission(request, 'platform:manage');
      const { id } = skillParams.parse(request.params);
      const { path: relativePath } = fileQuery.parse(request.query);
      let config;
      try {
        config = await store.removeEntry(await skillRecord(id), relativePath);
      } catch (error) {
        throwSkillError(error);
      }
      await db.update(resources).set({ config, updatedAt: new Date() }).where(eq(resources.id, id));
      await db.insert(auditLogs).values(audit(request, 'skill.file.delete', `${id}:${relativePath}`));
      return reply.code(204).send();
    },
  );

  app.get(
    '/api/v1/skills/:id/export',
    { schema: { tags: ['Skills'], params: skillParams } },
    async (request, reply) => {
      requirePermission(request, 'projects:read');
      const { id } = skillParams.parse(request.params);
      const record = await skillRecord(id);
      const archive = await store.exportZip(record).catch(throwSkillError);
      const filename = `${record.name.replace(/[^\p{L}\p{N}._-]+/gu, '-') || 'skill'}.zip`;
      return reply
        .type('application/zip')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
        .send(Buffer.from(archive));
    },
  );

  app.post(
    '/api/v1/skills/import',
    {
      bodyLimit: 72 * 1024 * 1024,
      schema: { tags: ['Skills'], body: importInput },
    },
    async (request, reply) => {
      requirePermission(request, 'platform:manage');
      const input = importInput.parse(request.body);
      let files: ImportedSkillFile[];
      try {
        files = input.archive ? decodeArchive(input.archive.data) : input.files ?? [];
      } catch (error) {
        if (error instanceof Error && error.message.includes('超过')) throwSkillError(error);
        throw new HttpError(400, 'INVALID_SKILL_ARCHIVE', 'ZIP 文件损坏或格式不受支持');
      }
      const roots = detectSkillRoots(files);
      if (!roots.length) throw new HttpError(400, 'SKILL_ENTRY_MISSING', '导入内容中没有找到 SKILL.md');
      const rootPath = input.rootPath ?? (roots.length === 1 ? roots[0] : '');
      if (!rootPath && roots.length > 1)
        throw new HttpError(
          409,
          'MULTIPLE_SKILLS_FOUND',
          `检测到多个技能，请选择其中一个目录导入：${roots.join('、')}`,
        );
      if (!roots.includes(rootPath))
        throw new HttpError(400, 'SKILL_ROOT_INVALID', '指定的技能目录不存在');
      const scoped = filesForRoot(files, rootPath);
      const entry = scoped.find((file) => file.path === 'SKILL.md');
      if (!entry) throw new HttpError(400, 'SKILL_ENTRY_MISSING', '技能目录根目录必须包含 SKILL.md');
      const markdown = Buffer.from(entry.content, entry.encoding === 'base64' ? 'base64' : 'utf8')
        .toString('utf8');
      const parsed = parseSkillMarkdown(markdown);
      const name = (parsed.metadata.name || path.posix.basename(rootPath) || '技能')
        .trim()
        .slice(0, 100);
      if (!name) throw new HttpError(400, 'SKILL_NAME_REQUIRED', 'SKILL.md 必须声明技能名称');
      const id = randomUUID();
      const directory = await store.allocateDirectory(name, id);
      const config = skillConfigSchema.parse({
        schemaVersion: 2,
        directory,
        entrypoint: 'SKILL.md',
        description: (parsed.metadata.description || '').slice(0, 1024),
        instructions: parsed.body.slice(0, 50000),
        source: input.source ?? {
          kind: input.archive ? 'zip' : 'folder',
          ...(input.archive?.filename ? { path: input.archive.filename } : {}),
        },
      });
      const [record] = await db
        .insert(resources)
        .values({ id, kind: 'skills', name, enabled: input.enabled, config })
        .returning();
      try {
        const hydrated = await store.replaceFromFiles(record, directory, scoped);
        const [updated] = await db
          .update(resources)
          .set({ config: hydrated, updatedAt: new Date() })
          .where(eq(resources.id, id))
          .returning();
        await db.insert(auditLogs).values(audit(request, 'skill.import', id));
        return reply.code(201).send(await store.hydrateRecord(updated));
      } catch (error) {
        await db.delete(resources).where(eq(resources.id, id));
        await store.removeSkill(record);
        throwSkillError(error);
      }
    },
  );

  app.post(
    '/api/v1/skills/git/preview',
    { schema: { tags: ['Skills'], body: gitPreviewInput } },
    async (request) => {
      requirePermission(request, 'platform:manage');
      const input = gitPreviewInput.parse(request.body);
      assertImportableGitUrl(input.url);
      const preview = await loadGitPreview(input.url);
      try {
        return { url: input.url, candidates: preview.candidates };
      } finally {
        await rm(preview.checkout, { recursive: true, force: true });
      }
    },
  );

  app.post(
    '/api/v1/skills/git/import',
    { schema: { tags: ['Skills'], body: gitImportInput } },
    async (request, reply) => {
      requirePermission(request, 'platform:manage');
      const input = gitImportInput.parse(request.body);
      assertImportableGitUrl(input.url);
      const preview = await loadGitPreview(input.url);
      try {
        const candidate = preview.candidates.find((item) => item.rootPath === input.rootPath);
        if (!candidate) throw new HttpError(400, 'SKILL_ROOT_INVALID', 'Git 仓库中未找到指定技能目录');
        const scoped = filesForRoot(preview.files, input.rootPath);
        const entry = scoped.find((file) => file.path === 'SKILL.md');
        if (!entry) throw new HttpError(400, 'SKILL_ENTRY_MISSING', '技能目录根目录必须包含 SKILL.md');
        const markdown = Buffer.from(entry.content, entry.encoding === 'base64' ? 'base64' : 'utf8')
          .toString('utf8');
        const parsed = parseSkillMarkdown(markdown);
        const name = (parsed.metadata.name || candidate.name || '技能').trim().slice(0, 100);
        const id = randomUUID();
        const directory = await store.allocateDirectory(name, id);
        const commit = (
          await execute('git', ['-C', preview.checkout, 'rev-parse', 'HEAD'], {
            encoding: 'utf8',
            timeout: 10_000,
          })
        ).stdout.trim();
        const config = skillConfigSchema.parse({
          schemaVersion: 2,
          directory,
          entrypoint: 'SKILL.md',
          description: (parsed.metadata.description || candidate.description).slice(0, 1024),
          instructions: parsed.body.slice(0, 50000),
          source: { kind: 'git', url: input.url, commit, path: input.rootPath },
        });
        const [record] = await db
          .insert(resources)
          .values({ id, kind: 'skills', name, enabled: input.enabled, config })
          .returning();
        try {
          const hydrated = await store.replaceFromFiles(record, directory, scoped);
          const [updated] = await db
            .update(resources)
            .set({ config: hydrated, updatedAt: new Date() })
            .where(eq(resources.id, id))
            .returning();
          await db.insert(auditLogs).values(audit(request, 'skill.git.import', id));
          return reply.code(201).send(await store.hydrateRecord(updated));
        } catch (error) {
          await db.delete(resources).where(eq(resources.id, id));
          await store.removeSkill(record);
          throwSkillError(error);
        }
      } finally {
        await rm(preview.checkout, { recursive: true, force: true });
      }
    },
  );
}
