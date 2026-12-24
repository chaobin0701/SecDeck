import type { ToolExecutionResult } from '@earendil-works/pi-durable';
import { copyFile, mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface SpilloverOptions {
  cwd: string;
  toolName: string;
  callId: string;
  arguments?: Record<string, unknown>;
  maxChars?: number;
}

export interface SpilloverResult {
  result: ToolExecutionResult;
  spilled: boolean;
  spilledPath?: string;
  originalChars: number;
  keptChars: number;
}

const DEFAULT_MAX_CHARS = 12_000;
const DEFAULT_HEAD_CHARS = 4_000;
const DEFAULT_TAIL_CHARS = 2_000;

const PAGINATED_READ_MAX_CHARS = 16_000;
const PAGINATED_READ_HEAD_CHARS = 10_000;
const PAGINATED_READ_TAIL_CHARS = 2_000;

const SKILL_LOAD_MAX_CHARS = 48_000;
const NEVER_SPILL_TOOLS = new Set(['update_task_progress', 'ask_user']);
const MAX_EVIDENCE_FILE_BYTES = 20 * 1024 * 1024;

function sanitizeSegment(raw: string, fallback: string, maxLen = 48): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || fallback).slice(0, maxLen);
}

function resolveThresholds(options: SpilloverOptions): {
  maxChars: number;
  headChars: number;
  tailChars: number;
} | null {
  if (NEVER_SPILL_TOOLS.has(options.toolName)) return null;
  if (typeof options.maxChars === 'number' && options.maxChars > 0) {
    const head = Math.floor(options.maxChars * 0.5);
    const tail = Math.floor(options.maxChars * 0.25);
    return { maxChars: options.maxChars, headChars: head, tailChars: tail };
  }
  if (options.toolName === 'load_skill') {
    return {
      maxChars: SKILL_LOAD_MAX_CHARS,
      headChars: 32_000,
      tailChars: 4_000,
    };
  }
  if (
    options.toolName === 'read' &&
    options.arguments &&
    (options.arguments.offset !== undefined || options.arguments.limit !== undefined)
  ) {
    return {
      maxChars: PAGINATED_READ_MAX_CHARS,
      headChars: PAGINATED_READ_HEAD_CHARS,
      tailChars: PAGINATED_READ_TAIL_CHARS,
    };
  }
  return {
    maxChars: DEFAULT_MAX_CHARS,
    headChars: DEFAULT_HEAD_CHARS,
    tailChars: DEFAULT_TAIL_CHARS,
  };
}

/**
 * Intercept oversized text tool outputs and offload the full payload to
 * `<cwd>/.tool-outputs/<tool>-<callId>.txt`, returning a head+tail preview
 * and a restorable file pointer so the model never drops data silently while
 * keeping the active context window compact.
 */
export async function spilloverToolResult(
  result: ToolExecutionResult,
  options: SpilloverOptions,
): Promise<SpilloverResult> {
  const parts = Array.isArray(result.output) ? result.output : [];
  const textParts: string[] = [];
  const nonTextParts: typeof parts = [];

  for (const part of parts) {
    if (part && part.type === 'text' && typeof part.text === 'string') {
      textParts.push(part.text);
    } else if (part) {
      nonTextParts.push(part);
    }
  }

  const combined = textParts.join('\n');
  const originalChars = combined.length;
  const thresholds = resolveThresholds(options);

  if (!thresholds || originalChars <= thresholds.maxChars) {
    return { result, spilled: false, originalChars, keptChars: originalChars };
  }

  const totalLines = combined.split('\n').length;
  const totalBytes = Buffer.byteLength(combined, 'utf8');
  const safeTool = sanitizeSegment(options.toolName, 'tool', 32);
  const safeCallId = sanitizeSegment(options.callId, String(Date.now()), 40);
  const relPath = path.posix.join('.tool-outputs', `${safeTool}-${safeCallId}.txt`);
  const absDir = path.join(options.cwd, '.tool-outputs');
  const absPath = path.join(options.cwd, relPath);

  let savedToDisk = false;
  try {
    await mkdir(absDir, { recursive: true });
    await writeFile(absPath, combined, 'utf8');
    savedToDisk = true;
  } catch {
    savedToDisk = false;
  }

  const head = combined.slice(0, thresholds.headChars);
  const tail = combined.slice(Math.max(thresholds.headChars, originalChars - thresholds.tailChars));
  const omittedChars = Math.max(0, originalChars - head.length - tail.length);

  const locationHint = savedToDisk
    ? `完整输出已自动落盘保存至：${relPath}（共 ${totalLines} 行 / ${totalBytes} 字节）。`
    : `（共 ${totalLines} 行 / ${totalBytes} 字节，落盘失败已仅保留头尾预览。）`;

  const retrievalHint =
    options.toolName === 'read' && typeof options.arguments?.path === 'string'
      ? `请使用 read({ path: ${JSON.stringify(options.arguments.path)}, offset, limit }) 分页查看，或用 bash grep 检索 ${savedToDisk ? relPath : '原文件'}。`
      : savedToDisk
        ? `请使用 read({ path: "${relPath}", offset, limit }) 分页查看或 bash grep 检索关键内容，勿整文件读回。`
        : '请缩小查询范围或使用 grep 过滤后再查看。';

  const summaryText = [
    head,
    '',
    `--- [输出过长，中间已省略 ${omittedChars} 字符（原长 ${originalChars} 字符）] ---`,
    locationHint,
    retrievalHint,
    '',
    tail,
  ].join('\n');

  const existingDetails =
    result.details && typeof result.details === 'object' && !Array.isArray(result.details)
      ? (result.details as Record<string, unknown>)
      : {};

  return {
    result: {
      ...result,
      output: [{ type: 'text' as const, text: summaryText }, ...nonTextParts],
      details: {
        ...existingDetails,
        spilled: true,
        originalChars,
        totalLines,
        totalBytes,
        ...(savedToDisk ? { spilledPath: relPath } : {}),
      },
    },
    spilled: true,
    ...(savedToDisk ? { spilledPath: relPath } : {}),
    originalChars,
    keptChars: summaryText.length,
  };
}

function isWithinDir(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Archive referenced raw evidence files (from `/tmp` or session workspace) into
 * `<cwd>/output/evidence/` so `save_finding` can pass files by reference without
 * stuffing tens of kilobytes of raw HTTP dumps through LLM output tokens.
 */
export async function archiveEvidenceFiles(
  rawPaths: readonly string[],
  cwd: string,
  callId: string,
): Promise<string[]> {
  if (rawPaths.length === 0) return [];

  const workspaceReal = await realpath(cwd).catch(() => path.resolve(cwd));
  const tmpReal = await realpath(os.tmpdir()).catch(() => path.resolve(os.tmpdir()));
  const allowedRoots = Array.from(new Set([workspaceReal, tmpReal, '/tmp', '/private/tmp']));
  const evidenceDir = path.join(cwd, 'output', 'evidence');
  const shortId = sanitizeSegment(callId, String(Date.now()), 12);

  const archived: string[] = [];
  let dirCreated = false;

  for (let i = 0; i < Math.min(rawPaths.length, 10); i++) {
    const raw = rawPaths[i]?.trim();
    if (!raw) continue;
    try {
      const candidate = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
      const resolved = await realpath(candidate);
      if (!allowedRoots.some((root) => isWithinDir(resolved, root))) {
        archived.push(`${raw} (跳过归档：路径不在工作区或临时目录内)`);
        continue;
      }
      const info = await stat(resolved);
      if (!info.isFile()) {
        archived.push(`${raw} (跳过归档：非普通文件)`);
        continue;
      }
      if (info.size > MAX_EVIDENCE_FILE_BYTES) {
        archived.push(`${raw} (跳过归档：文件超过 20MB 限制)`);
        continue;
      }

      // Already inside output/evidence/ of this session
      const relToWorkspace = path.relative(workspaceReal, resolved);
      if (relToWorkspace.startsWith(`output${path.sep}evidence${path.sep}`)) {
        archived.push(relToWorkspace.split(path.sep).join('/'));
        continue;
      }

      if (!dirCreated) {
        await mkdir(evidenceDir, { recursive: true });
        dirCreated = true;
      }
      const base = sanitizeSegment(path.basename(resolved), `evidence-${i + 1}.txt`, 64);
      const destRel = path.posix.join('output', 'evidence', `${shortId}-${i + 1}-${base}`);
      const destAbs = path.join(cwd, destRel);
      await copyFile(resolved, destAbs);
      archived.push(`${destRel} (${info.size} bytes)`);
    } catch {
      archived.push(`${raw} (未找到或无法读取)`);
    }
  }

  return archived;
}
