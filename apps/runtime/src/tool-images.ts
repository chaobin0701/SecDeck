import { CODEMODE_TOOL_NAME } from '@earendil-works/pi-durable/codemode';
import type { ToolExecutionResult } from '@earendil-works/pi-durable';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { detectImageMimeType } from '@sentinelforge/shared/workspaces';

interface MetadataStore {
  metadata(key: string): unknown;
  saveMetadata(key: string, value: unknown): void;
}

export interface ToolImageValidationOptions {
  runId: string;
  taskId: string;
  toolName: string;
  source: 'builtin' | 'native' | 'cli' | 'mcp';
  arguments: Record<string, unknown>;
  cwd: string;
}

const MAX_IMAGE_BYTES = 4.5 * 1024 * 1024;
const MAX_RUN_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_ENCODED_IMAGE_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;

export async function validateToolImages(
  store: MetadataStore,
  result: ToolExecutionResult,
  options: ToolImageValidationOptions,
): Promise<{ result: ToolExecutionResult; rejected: boolean }> {
  const images = result.output?.filter((part) => part.type === 'image') ?? [];
  if (!images.length) return { result, rejected: false };
  const reject = (text: string) => ({
    result: {
      output: [{ type: 'text' as const, text }],
      isError: true,
    },
    rejected: true,
  });
  if (options.source === 'native' && options.toolName === 'read') {
    const requested = options.arguments.path;
    const workspace = await realpath(options.cwd);
    const candidate =
      typeof requested === 'string' && requested.trim()
        ? path.resolve(options.cwd, requested.trim())
        : '';
    const realTarget = candidate
      ? await realpath(candidate).catch(() => '')
      : '';
    const relative = realTarget
      ? path.relative(workspace, realTarget).replace(/\\/g, '/')
      : '';
    const inWorkspace =
      Boolean(realTarget) &&
      /^(input|output)\//.test(relative) &&
      !relative.startsWith('..');
    if (!inWorkspace)
      return reject(
        '图片结果仅支持当前会话 input/ 或 output/ 中的普通文件。',
      );
  }
  if (
    options.source !== 'mcp' &&
    !(
      options.source === 'native' &&
      [CODEMODE_TOOL_NAME, 'read', 'browser_screenshot'].includes(options.toolName)
    )
  )
    return reject('该工具未开放图片结果。');

  let size = 0;
  for (const image of images) {
    if (image.data.length > MAX_ENCODED_IMAGE_CHARS)
      return reject('图片超过 4.5 MiB。');
    const bytes = Buffer.from(image.data, 'base64');
    if (
      bytes.length > MAX_IMAGE_BYTES ||
      detectImageMimeType(bytes) !== image.mimeType
    )
      return reject('图片格式无效。');
    size += bytes.length;
  }
  const key = `tool-images:${options.runId}`;
  const sizes =
    (store.metadata(key) as Record<string, number> | undefined) ?? {};
  const total = Object.values(sizes).reduce((sum, bytes) => sum + bytes, 0);
  if (total - (sizes[options.taskId] ?? 0) + size > MAX_RUN_IMAGE_BYTES)
    return reject('本次任务的工具图片总量超过 10 MiB。');
  store.saveMetadata(key, { ...sizes, [options.taskId]: size });
  return { result, rejected: false };
}
