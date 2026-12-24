import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { and, desc, eq } from 'drizzle-orm';
import { artifacts, projectFiles } from '@sentinelforge/database/schema';
import { projectFilesDirectory, sessionWorkspace } from '@sentinelforge/shared/workspaces';
import { type Actor, type Services } from './context.js';
import { assertConversationAccess } from './modules/conversations.js';
import { ArtifactStorage } from './storage.js';

export type DocxImageType = 'png' | 'jpg' | 'gif';

export interface ResolvedReportImage {
  data: Buffer;
  type: DocxImageType;
  width: number;
  height: number;
}

const MAX_EMBED_IMAGE_BYTES = 15 * 1024 * 1024;

/**
 * Pure-Node, zero-native-dependency parser for PNG / JPEG / GIF magic bytes & pixel dimensions.
 * Returns null for non-image or unsupported formats (e.g. SVG/WebP) so exports can degrade gracefully.
 */
export function parseRasterImageInfo(buf: Buffer): ResolvedReportImage | null {
  if (!buf || buf.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width at 16..19, height at 20..23
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0 && width <= 20000 && height <= 20000) {
      return { data: buf, type: 'png', width, height };
    }
    return { data: buf, type: 'png', width: 800, height: 450 };
  }

  // GIF87a / GIF89a: width LE at 6..7, height LE at 8..9
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38
  ) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) {
      return { data: buf, type: 'gif', width, height };
    }
    return { data: buf, type: 'gif', width: 800, height: 450 };
  }

  // JPEG: FF D8 FF ... scan SOF markers (C0, C1, C2, C3, C5..C7, C9..CB, CD..CF)
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) offset += 1;
      if (offset >= buf.length) break;
      const marker = buf[offset]!;
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone
      if (offset + 2 > buf.length) break;
      const segmentLen = buf.readUInt16BE(offset);
      if (segmentLen < 2 || offset + segmentLen > buf.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segmentLen >= 7) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        if (width > 0 && height > 0 && width <= 20000 && height <= 20000) {
          return { data: buf, type: 'jpg', width, height };
        }
      }
      offset += segmentLen;
    }
    return { data: buf, type: 'jpg', width: 800, height: 450 };
  }

  return null;
}

export function fitImageToBox(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const scale = Math.min(1, maxWidth / safeW, maxHeight / safeH);
  return {
    width: Math.max(24, Math.round(safeW * scale)),
    height: Math.max(24, Math.round(safeH * scale)),
  };
}

async function readStreamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += b.length;
    if (total > MAX_EMBED_IMAGE_BYTES) {
      throw new Error('IMAGE_TOO_LARGE');
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

/**
 * Safe internal image resolver for Markdown -> Word / PDF report export.
 * Strictly resolves only authorized first-party storage paths (never fetches external URLs).
 */
export function createReportImageResolver(opts: {
  services: Services;
  projectId: string;
  reportId: string;
  actor: Actor;
}): (rawSrc: string) => Promise<ResolvedReportImage | null> {
  const { db, config } = opts.services;
  const storage = new ArtifactStorage(opts.services);
  const dataDirectory = config.dataDirectory;
  const cache = new Map<string, ResolvedReportImage | null>();

  const resolveUncached = async (cleaned: string): Promise<ResolvedReportImage | null> => {
    // 1. Project File Library: /api/v1/projects/:projectId/files/:fileId(/preview|/download)?
    const projMatch = cleaned.match(
      /^\/api\/v1\/projects\/([a-zA-Z0-9_-]+)\/files\/([a-zA-Z0-9_-]+)(?:\/(?:preview|download))?$/,
    );
    if (projMatch) {
      const [, urlProjectId, fileId] = projMatch;
      if (urlProjectId !== opts.projectId || !fileId) return null;
      const [record] = await db
        .select()
        .from(projectFiles)
        .where(and(eq(projectFiles.id, fileId), eq(projectFiles.projectId, opts.projectId)));
      if (!record) return null;
      const projectDir = await projectFilesDirectory(dataDirectory, opts.projectId);
      const fullPath = path.resolve(projectDir, record.id);
      if (path.dirname(fullPath) !== projectDir) return null;
      const info = await stat(fullPath).catch(() => null);
      if (!info?.isFile() || info.size <= 0 || info.size > MAX_EMBED_IMAGE_BYTES) return null;
      return parseRasterImageInfo(await readFile(fullPath));
    }

    // 2. Session Artifacts: /api/v1/artifacts/:id(/preview|/download)?
    const artifactMatch = cleaned.match(
      /^\/api\/v1\/artifacts\/([a-zA-Z0-9_-]+)(?:\/(?:preview|download))?$/,
    );
    if (artifactMatch) {
      const [, artifactId] = artifactMatch;
      if (!artifactId) return null;
      const [record] = await db
        .select()
        .from(artifacts)
        .where(eq(artifacts.id, artifactId));
      if (!record) return null;
      await assertConversationAccess(db, opts.actor, record.conversationId).catch(() => {
        throw new Error('FORBIDDEN');
      });
      const buf = await readStreamToBuffer(await storage.stream(record.storageKey));
      return parseRasterImageInfo(buf);
    }

    // 3. Session workspace image: /api/v1/sessions/:sessionId/workspace-image?path=...
    const wsMatch = cleaned.match(/^\/api\/v1\/sessions\/([a-zA-Z0-9_-]+)\/workspace-image\?(.+)$/);
    if (wsMatch) {
      const [, sessionId, qs] = wsMatch;
      if (!sessionId || !qs) return null;
      await assertConversationAccess(db, opts.actor, sessionId).catch(() => {
        throw new Error('FORBIDDEN');
      });
      const params = new URLSearchParams(qs);
      const rawPath = (params.get('path') ?? '').trim();
      const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
      if (
        !/^(output|input)\//.test(normalized) ||
        normalized.split('/').some((seg) => seg === '..' || seg === '.')
      ) {
        return null;
      }
      try {
        const workspaceRoot = await realpath(await sessionWorkspace(dataDirectory, sessionId));
        const candidate = path.resolve(workspaceRoot, normalized);
        const rel = path.relative(workspaceRoot, candidate).replace(/\\/g, '/');
        if (/^(output|input)\//.test(rel) && !rel.startsWith('..')) {
          const resolved = await realpath(candidate);
          if (resolved === candidate) {
            const info = await stat(resolved);
            if (info.isFile() && info.size > 0 && info.size <= MAX_EMBED_IMAGE_BYTES) {
              return parseRasterImageInfo(await readFile(resolved));
            }
          }
        }
      } catch {
        // fallback to artifacts table
      }
      const baseName = path.basename(normalized);
      const candidates = await db
        .select()
        .from(artifacts)
        .where(eq(artifacts.conversationId, sessionId))
        .orderBy(desc(artifacts.createdAt))
        .limit(200);
      const matched = candidates.find(
        (item) =>
          item.contentType.startsWith('image/') &&
          (item.filename === normalized ||
            item.filename === baseName ||
            item.filename.endsWith(`/${baseName}`)),
      );
      if (!matched) return null;
      const buf = await readStreamToBuffer(await storage.stream(matched.storageKey));
      return parseRasterImageInfo(buf);
    }

    // 4. Side-question attachment for this report: /api/v1/side-questions/:sessionKey/attachments/:attachmentId
    const sideMatch = cleaned.match(
      /^\/api\/v1\/side-questions\/([^/]+)\/attachments\/([a-fA-F0-9-]{8,64})$/,
    );
    if (sideMatch) {
      const [, encodedKey, attachmentId] = sideMatch;
      if (!encodedKey || !attachmentId) return null;
      const sessionKey = decodeURIComponent(encodedKey);
      // Only allow side-question attachments scoped to this report
      if (
        sessionKey !== `report:${opts.reportId}` &&
        !sessionKey.startsWith(`report:${opts.reportId}::t:`)
      ) {
        return null;
      }
      const hash = createHash('sha256').update(sessionKey).digest('hex').slice(0, 32);
      const binPath = path.join(dataDirectory, 'side-questions', hash, `${attachmentId}.bin`);
      const info = await stat(binPath).catch(() => null);
      if (!info?.isFile() || info.size <= 0 || info.size > MAX_EMBED_IMAGE_BYTES) return null;
      return parseRasterImageInfo(await readFile(binPath));
    }

    return null;
  };

  return async (rawSrc: string): Promise<ResolvedReportImage | null> => {
    const cleaned = rawSrc.trim().replace(/^<|>$/g, '').split(/\s+/)[0] || '';
    if (!cleaned) return null;
    if (cache.has(cleaned)) return cache.get(cleaned) ?? null;
    try {
      const resolved = await resolveUncached(cleaned);
      cache.set(cleaned, resolved);
      return resolved;
    } catch {
      cache.set(cleaned, null);
      return null;
    }
  };
}
