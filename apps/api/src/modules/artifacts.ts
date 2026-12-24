import {
  detectImageMimeType,
  importAttachmentFromPath,
  MAX_ARTIFACT_BYTES,
  projectFilesDirectory,
  sanitizeUploadFilename,
  sessionWorkspace,
} from '@sentinelforge/shared/workspaces';
import type { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, realpath, stat, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { artifacts, auditLogs, projectFiles } from '@sentinelforge/database/schema';
import { idParamsSchema } from '@sentinelforge/contracts';
import { HttpError, requirePermission, type Services } from '../context.js';
import { assertConversationAccess } from './conversations.js';
import { assertProjectAccess, audit } from '../access.js';
import { ArtifactStorage } from '../storage.js';

export function publicArtifact(record: typeof artifacts.$inferSelect) {
  const { storageKey: _storageKey, ...publicRecord } = record;
  return publicRecord;
}

export function publicProjectFile(record: typeof projectFiles.$inferSelect) {
  const { storageKey: _storageKey, ...publicRecord } = record;
  return publicRecord;
}

const projectFileParamsSchema = z.object({
  id: z.string().min(1),
  fileId: z.string().min(1),
});

const MAX_ARTIFACT_MB = Math.round(MAX_ARTIFACT_BYTES / (1024 * 1024));

export async function artifactRoutes(app: FastifyInstance, services: Services) {
  const { db, config } = services;
  const storage = new ArtifactStorage(services);
  await app.register(multipart, {
    limits: { fileSize: MAX_ARTIFACT_BYTES, files: 1, fields: 4, parts: 5 },
  });
  const directory = path.join(config.dataDirectory, 'artifacts');
  await mkdir(directory, { recursive: true });

  app.post(
    '/api/v1/sessions/:id/attachments',
    { schema: { tags: ['Artifacts'], params: idParamsSchema, consumes: ['multipart/form-data'] } },
    async (request, reply) => {
      const actor = requirePermission(request, 'runs:execute');
      const { id } = idParamsSchema.parse(request.params);
      await assertConversationAccess(db, actor, id);
      const file = await request.file();
      if (!file) throw new HttpError(400, 'FILE_REQUIRED', '请选择附件');
      const filename = sanitizeUploadFilename(file.filename);
      const artifactId = crypto.randomUUID();
      const destination = path.join(directory, artifactId);
      const hash = createHash('sha256');
      let size = 0;
      try {
        await pipeline(
          file.file,
          new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              size += chunk.length;
              hash.update(chunk);
              callback(null, chunk);
            },
          }),
          createWriteStream(destination, { flags: 'wx', mode: 0o600 }),
        );
        if (file.file.truncated) {
          throw new HttpError(413, 'FILE_TOO_LARGE', `附件不能超过 ${MAX_ARTIFACT_MB} MB`);
        }
        await importAttachmentFromPath(config.dataDirectory, id, artifactId, filename, destination);
        const record = await db.transaction(async (transaction) => {
          const [record] = await transaction
            .insert(artifacts)
            .values({
              id: artifactId,
              conversationId: id,
              filename,
              contentType: file.mimetype || 'application/octet-stream',
              size,
              sha256: hash.digest('hex'),
              storageKey: artifactId,
              createdBy: actor.id,
            })
            .returning();
          await transaction
            .insert(auditLogs)
            .values(audit(request, 'attachment.upload', artifactId));
          return record;
        });
        return reply.code(201).send(publicArtifact(record));
      } catch (error) {
        await unlink(destination).catch(() => undefined);
        throw error;
      }
    },
  );

  app.get(
    '/api/v1/sessions/:id/attachments',
    { schema: { tags: ['Artifacts'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const query = z
        .object({
          limit: z.coerce.number().int().min(1).max(200).optional(),
          offset: z.coerce.number().int().min(0).default(0),
        })
        .parse(request.query);
      await assertConversationAccess(db, actor, id);
      if (query.limit !== undefined) {
        const [{ count }] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(artifacts)
          .where(eq(artifacts.conversationId, id));
        const records = await db
          .select()
          .from(artifacts)
          .where(eq(artifacts.conversationId, id))
          .orderBy(desc(artifacts.createdAt))
          .limit(query.limit)
          .offset(query.offset);
        return {
          data: records.map(publicArtifact),
          total: Number(count),
          hasMore: query.offset + records.length < Number(count),
        };
      }
      const records = await db
        .select()
        .from(artifacts)
        .where(eq(artifacts.conversationId, id))
        .orderBy(artifacts.createdAt);
      return { data: records.map(publicArtifact), total: records.length, hasMore: false };
    },
  );

  app.get(
    '/api/v1/artifacts/:id/download',
    { schema: { tags: ['Artifacts'], params: idParamsSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const [record] = await db.select().from(artifacts).where(eq(artifacts.id, id));
      if (!record) throw new HttpError(404, 'NOT_FOUND', '附件不存在');
      await assertConversationAccess(db, actor, record.conversationId);
      reply.header(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(record.filename)).replace(/'/g, '%27')}`,
      );
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.type('application/octet-stream');
      return reply.send(await storage.stream(record.storageKey));
    },
  );

  app.get(
    '/api/v1/artifacts/:id/preview',
    { schema: { tags: ['Artifacts'], params: idParamsSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const [record] = await db.select().from(artifacts).where(eq(artifacts.id, id));
      if (!record) throw new HttpError(404, 'NOT_FOUND', '附件不存在');
      await assertConversationAccess(db, actor, record.conversationId);
      if (!record.contentType.startsWith('image/'))
        throw new HttpError(415, 'PREVIEW_UNSUPPORTED', '该附件不支持图片预览');
      reply.header('Content-Disposition', 'inline');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.type(record.contentType);
      return reply.send(await storage.stream(record.storageKey));
    },
  );

  // Inline session workspace image preview (supports output/... and input/... with artifact fallback)
  app.get(
    '/api/v1/sessions/:id/workspace-image',
    {
      schema: {
        tags: ['Artifacts'],
        params: idParamsSchema,
        querystring: z.object({ path: z.string().trim().min(1).max(500) }),
      },
    },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const { path: rawPath } = z
        .object({ path: z.string().trim().min(1).max(500) })
        .parse(request.query);
      await assertConversationAccess(db, actor, id);

      const normalized = rawPath
        .replace(/\\/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^\/+/, '');
      if (
        !/^(output|input)\//.test(normalized) ||
        normalized.split('/').some((seg) => seg === '..' || seg === '.')
      ) {
        throw new HttpError(400, 'INVALID_IMAGE_PATH', '仅允许预览当前会话 output/ 或 input/ 目录下的图片');
      }

      // 1. Try reading directly from live session workspace
      try {
        const workspaceRoot = await realpath(await sessionWorkspace(config.dataDirectory, id));
        const candidate = path.resolve(workspaceRoot, normalized);
        const rel = path.relative(workspaceRoot, candidate).replace(/\\/g, '/');
        if (/^(output|input)\//.test(rel) && !rel.startsWith('..')) {
          const resolved = await realpath(candidate);
          if (resolved === candidate) {
            const info = await stat(resolved);
            if (info.isFile() && info.size > 0 && info.size <= 20 * 1024 * 1024) {
              const bytes = await readFile(resolved);
              const mime = detectImageMimeType(bytes);
              if (!mime) {
                throw new HttpError(415, 'PREVIEW_UNSUPPORTED', '该文件不是受支持的图片格式');
              }
              reply.header('Content-Disposition', 'inline');
              reply.header('X-Content-Type-Options', 'nosniff');
              reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
              reply.header('Cache-Control', 'private, max-age=60');
              reply.type(mime);
              return reply.send(bytes);
            }
          }
        }
      } catch (err) {
        if (err instanceof HttpError) throw err;
        // Fall through to archived artifacts table if live file is absent
      }

      // 2. Fallback to archived artifacts table (covers cleaned/archived workspaces)
      const baseName = path.basename(normalized);
      const candidates = await db
        .select()
        .from(artifacts)
        .where(eq(artifacts.conversationId, id))
        .orderBy(desc(artifacts.createdAt))
        .limit(200);
      const matched = candidates.find(
        (item) =>
          item.contentType.startsWith('image/') &&
          (item.filename === normalized ||
            item.filename === baseName ||
            item.filename.endsWith(`/${baseName}`)),
      );
      if (!matched) {
        throw new HttpError(404, 'NOT_FOUND', '图片文件不存在');
      }
      reply.header('Content-Disposition', 'inline');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
      reply.header('Cache-Control', 'private, max-age=300');
      reply.type(matched.contentType);
      return reply.send(await storage.stream(matched.storageKey));
    },
  );

  // Project File Library (shared across all sessions under the project)
  app.get(
    '/api/v1/projects/:id/files',
    { schema: { tags: ['Projects', 'Artifacts'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const records = await db
        .select()
        .from(projectFiles)
        .where(eq(projectFiles.projectId, id))
        .orderBy(desc(projectFiles.createdAt));
      return { data: records.map(publicProjectFile), total: records.length };
    },
  );

  app.post(
    '/api/v1/projects/:id/files',
    {
      schema: {
        tags: ['Projects', 'Artifacts'],
        params: idParamsSchema,
        consumes: ['multipart/form-data'],
      },
    },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:write');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const file = await request.file();
      if (!file) throw new HttpError(400, 'FILE_REQUIRED', '请选择要上传的项目文件');
      const filename = sanitizeUploadFilename(file.filename);
      const rawNoteField = file.fields?.note;
      const noteValue =
        rawNoteField && !Array.isArray(rawNoteField) && rawNoteField.type === 'field'
          ? String(rawNoteField.value ?? '').trim().slice(0, 500)
          : '';
      const fileId = crypto.randomUUID();
      const projectDir = await projectFilesDirectory(config.dataDirectory, id);
      const destination = path.join(projectDir, fileId);
      const hash = createHash('sha256');
      let size = 0;
      try {
        await pipeline(
          file.file,
          new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              size += chunk.length;
              hash.update(chunk);
              callback(null, chunk);
            },
          }),
          createWriteStream(destination, { flags: 'wx', mode: 0o600 }),
        );
        if (file.file.truncated) {
          throw new HttpError(413, 'FILE_TOO_LARGE', `文件不能超过 ${MAX_ARTIFACT_MB} MB`);
        }
        const record = await db.transaction(async (transaction) => {
          const [created] = await transaction
            .insert(projectFiles)
            .values({
              id: fileId,
              projectId: id,
              filename,
              contentType: file.mimetype || 'application/octet-stream',
              size,
              sha256: hash.digest('hex'),
              storageKey: `${id}/${fileId}`,
              note: noteValue,
              createdBy: actor.id,
            })
            .returning();
          await transaction
            .insert(auditLogs)
            .values(audit(request, 'project_file.upload', fileId));
          return created;
        });
        return reply.code(201).send(publicProjectFile(record));
      } catch (error) {
        await unlink(destination).catch(() => undefined);
        throw error;
      }
    },
  );

  app.get(
    '/api/v1/projects/:id/files/:fileId/download',
    { schema: { tags: ['Projects', 'Artifacts'], params: projectFileParamsSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:read');
      const { id, fileId } = projectFileParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const [record] = await db
        .select()
        .from(projectFiles)
        .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, id)));
      if (!record) throw new HttpError(404, 'NOT_FOUND', '项目文件不存在');
      const projectDir = await projectFilesDirectory(config.dataDirectory, id);
      const fullPath = path.resolve(projectDir, record.id);
      if (path.dirname(fullPath) !== projectDir) {
        throw new HttpError(400, 'INVALID_PATH', '无效的文件路径');
      }
      reply.header(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(record.filename).replace(/'/g, '%27')}`,
      );
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.type('application/octet-stream');
      return reply.send(createReadStream(fullPath));
    },
  );

  app.get(
    '/api/v1/projects/:id/files/:fileId/preview',
    { schema: { tags: ['Projects', 'Artifacts'], params: projectFileParamsSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:read');
      const { id, fileId } = projectFileParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const [record] = await db
        .select()
        .from(projectFiles)
        .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, id)));
      if (!record) throw new HttpError(404, 'NOT_FOUND', '项目文件不存在');
      const projectDir = await projectFilesDirectory(config.dataDirectory, id);
      const fullPath = path.resolve(projectDir, record.id);
      if (path.dirname(fullPath) !== projectDir) {
        throw new HttpError(400, 'INVALID_PATH', '无效的文件路径');
      }
      const info = await stat(fullPath).catch(() => null);
      if (!info || !info.isFile() || info.size <= 0) {
        throw new HttpError(404, 'NOT_FOUND', '项目图片文件不存在');
      }
      if (info.size > 20 * 1024 * 1024) {
        throw new HttpError(413, 'FILE_TOO_LARGE', '图片体积过大，暂不支持预览');
      }
      const bytes = await readFile(fullPath);
      const mime = detectImageMimeType(bytes);
      if (!mime) {
        throw new HttpError(415, 'PREVIEW_UNSUPPORTED', '仅支持 PNG / JPEG / GIF / WebP 图片预览');
      }
      reply.header('Content-Disposition', 'inline');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
      reply.header('Cache-Control', 'private, max-age=3600');
      reply.type(mime);
      return reply.send(bytes);
    },
  );

  app.delete(
    '/api/v1/projects/:id/files/:fileId',
    { schema: { tags: ['Projects', 'Artifacts'], params: projectFileParamsSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:write');
      const { id, fileId } = projectFileParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const [record] = await db
        .select()
        .from(projectFiles)
        .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, id)));
      if (!record) throw new HttpError(404, 'NOT_FOUND', '项目文件不存在');
      await db.transaction(async (transaction) => {
        await transaction
          .delete(projectFiles)
          .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, id)));
        await transaction
          .insert(auditLogs)
          .values(audit(request, 'project_file.delete', fileId));
      });
      const projectDir = await projectFilesDirectory(config.dataDirectory, id);
      const fullPath = path.resolve(projectDir, record.id);
      if (path.dirname(fullPath) === projectDir) {
        await unlink(fullPath).catch(() => undefined);
      }
      return reply.code(204).send();
    },
  );
}
