import type { Message } from '@earendil-works/pi-ai';

export interface PruneContextOptions {
  contextWindow: number;
  overheadTokens: number;
  /**
   * Frozen exclusive upper-bound index from the previous prune step.
   * Keeping this pinned preserves KV-cache prefix hits on subsequent turns
   * until the next trigger threshold is crossed.
   */
  watermark?: number;
  /** Trigger ratio of contextWindow (default 0.65). */
  triggerRatio?: number;
  /** Recent suffix ratio protected from pruning (default 0.20, min 16K tokens). */
  protectRatio?: number;
  /** Minimum newly recoverable tokens required before advancing the watermark (default 10K). */
  minSavingsTokens?: number;
}

export interface PruneContextResult {
  messages: Message[];
  watermark: number;
  advanced: boolean;
  prunedCount: number;
  savedChars: number;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
}

const CHARS_PER_TOKEN = 3.5;
const TOOL_RESULT_MIN_CHARS = 1_500;
const TOOL_ARG_MIN_CHARS = 2_000;
const ERROR_KEEP_CHARS = 450;

const PROTECTED_TOOLS = new Set([
  'update_task_progress',
  'ask_user',
  'load_skill',
  'unlock_deferred_tools',
]);

const PRUNABLE_ARG_TOOLS = new Set([
  'save_finding',
  'update_finding',
  'save_project_fact',
  'update_project_fact',
  'write',
]);

const PRUNABLE_ARG_FIELDS = new Set([
  'evidence',
  'description',
  'recommendation',
  'reproduction_steps',
  'body',
  'content',
]);

const SPILLED_PATH_RE = /\.tool-outputs\/[^\s"'`<>()）]+|output\/evidence\/[^\s"'`<>()）]+/;

function estimateChars(message: Message): number {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    const rec = part as Record<string, unknown>;
    if (typeof rec.text === 'string') total += rec.text.length;
    else if (typeof rec.thinking === 'string') total += rec.thinking.length;
    else if (rec.type === 'toolCall' && rec.arguments && typeof rec.arguments === 'object') {
      total += JSON.stringify(rec.arguments).length;
    } else if (rec.type === 'image') {
      total += 1200; // approximate fixed token footprint for images
    }
  }
  return total;
}

function maskSingleMessage(message: Message): { message: Message; savedChars: number; changed: boolean } {
  const rec = message as unknown as Record<string, unknown>;
  const role = rec.role;

  // 1. Mask old bulky toolResult payloads (preserving errors and protected anchors)
  if (role === 'toolResult') {
    const toolName = String(rec.toolName ?? rec.name ?? 'tool');
    if (PROTECTED_TOOLS.has(toolName)) {
      return { message, savedChars: 0, changed: false };
    }
    const content = rec.content;
    if (!Array.isArray(content)) {
      return { message, savedChars: 0, changed: false };
    }
    const textParts: string[] = [];
    const nonTextParts: unknown[] = [];
    for (const part of content) {
      if (part && typeof part === 'object' && (part as Record<string, unknown>).type === 'text') {
        const txt = String((part as Record<string, unknown>).text ?? '');
        textParts.push(txt);
      } else {
        nonTextParts.push(part);
      }
    }
    const combined = textParts.join('\n');
    if (combined.length <= TOOL_RESULT_MIN_CHARS || combined.startsWith('[已裁剪旧工具输出:')) {
      return { message, savedChars: 0, changed: false };
    }

    const details = rec.details as Record<string, unknown> | undefined;
    const spilledPath =
      typeof details?.spilledPath === 'string'
        ? details.spilledPath
        : combined.match(SPILLED_PATH_RE)?.[0];
    const isError = Boolean(rec.isError);

    let replacement: string;
    if (isError) {
      replacement = `[已裁剪旧工具输出: ${toolName} (error), 原长 ${combined.length} 字符${spilledPath ? `, 文件: ${spilledPath}` : ''}]\n${combined.slice(0, ERROR_KEEP_CHARS)}...`;
    } else {
      replacement = `[已裁剪旧工具输出: ${toolName}, 原长 ${combined.length} 字符${spilledPath ? `, 完整内容见 ${spilledPath}` : ''}。如需复查请重新读取或调用该工具。]`;
    }

    const savedChars = Math.max(0, combined.length - replacement.length);
    if (savedChars === 0) return { message, savedChars: 0, changed: false };

    return {
      message: {
        ...message,
        content: [{ type: 'text', text: replacement }, ...nonTextParts],
      } as Message,
      savedChars,
      changed: true,
    };
  }

  // 2. Mask old bulky write/save toolCall arguments on assistant messages (DeepAgents pattern)
  if (role === 'assistant' && Array.isArray(rec.content)) {
    let anyChanged = false;
    let savedChars = 0;
    const nextContent = rec.content.map((part) => {
      if (!part || typeof part !== 'object') return part;
      const p = part as Record<string, unknown>;
      if (p.type !== 'toolCall') return part;
      const toolName = String(p.name ?? '');
      if (!PRUNABLE_ARG_TOOLS.has(toolName)) return part;
      const args = p.arguments;
      if (!args || typeof args !== 'object' || Array.isArray(args)) return part;

      let argsChanged = false;
      const nextArgs: Record<string, unknown> = { ...(args as Record<string, unknown>) };
      for (const [key, val] of Object.entries(nextArgs)) {
        if (!PRUNABLE_ARG_FIELDS.has(key) || typeof val !== 'string') continue;
        if (val.length <= TOOL_ARG_MIN_CHARS || val.startsWith('[已落库/已写入的旧入参')) continue;
        const stub = `[已落库/已写入的旧入参: ${key}, 原长 ${val.length} 字符已省略]`;
        savedChars += Math.max(0, val.length - stub.length);
        nextArgs[key] = stub;
        argsChanged = true;
      }
      if (!argsChanged) return part;
      anyChanged = true;
      return { ...p, arguments: nextArgs };
    });

    if (!anyChanged) return { message, savedChars: 0, changed: false };
    return {
      message: {
        ...message,
        content: nextContent,
      } as Message,
      savedChars,
      changed: true,
    };
  }

  return { message, savedChars: 0, changed: false };
}

/**
 * Watermark-based step-function observation masking (Anthropic/OpenCode/Manus style).
 * - Deterministically re-applies masking for indices `< watermark` so the cached
 *   prefix remains byte-for-byte stable across turns.
 * - Only advances `watermark` when total estimated tokens hit `triggerRatio` AND
 *   newly recoverable tokens reach `minSavingsTokens`, avoiding per-turn KV-cache churn.
 */
export function pruneContextMessages(
  messages: readonly Message[],
  options: PruneContextOptions,
): PruneContextResult {
  const triggerRatio = options.triggerRatio ?? 0.65;
  const protectRatio = options.protectRatio ?? 0.20;
  const minSavingsTokens = options.minSavingsTokens ?? 10_000;
  const prevWatermark = Math.max(0, Math.min(options.watermark ?? 0, messages.length));

  const nextMessages: Message[] = [...messages];
  let prunedCount = 0;
  let savedChars = 0;

  // Step 1: Deterministically apply existing frozen watermark
  for (let i = 0; i < prevWatermark; i++) {
    const masked = maskSingleMessage(nextMessages[i]);
    if (masked.changed) {
      nextMessages[i] = masked.message;
      prunedCount += 1;
      savedChars += masked.savedChars;
    }
  }

  const msgCharsBefore = nextMessages.reduce((sum, m) => sum + estimateChars(m), 0);
  const estimatedTokensBefore = options.overheadTokens + Math.ceil(msgCharsBefore / CHARS_PER_TOKEN);
  const triggerTokens = Math.floor(options.contextWindow * triggerRatio);

  if (estimatedTokensBefore < triggerTokens) {
    return {
      messages: nextMessages,
      watermark: prevWatermark,
      advanced: false,
      prunedCount,
      savedChars,
      estimatedTokensBefore,
      estimatedTokensAfter: estimatedTokensBefore,
    };
  }

  // Step 2: Find protected recent suffix boundary
  const protectTokens = Math.max(16_000, Math.floor(options.contextWindow * protectRatio));
  const protectChars = protectTokens * CHARS_PER_TOKEN;
  let suffixChars = 0;
  let protectStart = nextMessages.length;
  for (let i = nextMessages.length - 1; i >= prevWatermark; i--) {
    suffixChars += estimateChars(nextMessages[i]);
    protectStart = i;
    if (suffixChars >= protectChars) break;
  }
  // Never cut right in the middle of toolResult entries (keep them aligned with their assistant call)
  while (
    protectStart > prevWatermark &&
    (nextMessages[protectStart] as unknown as Record<string, unknown>)?.role === 'toolResult'
  ) {
    protectStart -= 1;
  }

  if (protectStart <= prevWatermark) {
    return {
      messages: nextMessages,
      watermark: prevWatermark,
      advanced: false,
      prunedCount,
      savedChars,
      estimatedTokensBefore,
      estimatedTokensAfter: estimatedTokensBefore,
    };
  }

  // Step 3: Dry-run newly pruned band to verify savings meet minSavingsTokens
  let newlySavedChars = 0;
  let newlyPrunedCount = 0;
  const staged: Array<{ index: number; message: Message }> = [];
  for (let i = prevWatermark; i < protectStart; i++) {
    const masked = maskSingleMessage(nextMessages[i]);
    if (masked.changed) {
      staged.push({ index: i, message: masked.message });
      newlySavedChars += masked.savedChars;
      newlyPrunedCount += 1;
    }
  }

  const newlySavedTokens = Math.floor(newlySavedChars / CHARS_PER_TOKEN);
  if (newlySavedTokens < minSavingsTokens) {
    return {
      messages: nextMessages,
      watermark: prevWatermark,
      advanced: false,
      prunedCount,
      savedChars,
      estimatedTokensBefore,
      estimatedTokensAfter: estimatedTokensBefore,
    };
  }

  for (const entry of staged) {
    nextMessages[entry.index] = entry.message;
  }

  const estimatedTokensAfter =
    options.overheadTokens + Math.ceil((msgCharsBefore - newlySavedChars) / CHARS_PER_TOKEN);

  return {
    messages: nextMessages,
    watermark: protectStart,
    advanced: true,
    prunedCount: prunedCount + newlyPrunedCount,
    savedChars: savedChars + newlySavedChars,
    estimatedTokensBefore,
    estimatedTokensAfter,
  };
}
