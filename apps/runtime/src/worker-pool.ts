import { isWorkerToolAllowed } from '@sentinelforge/tool-registry';
export { isWorkerToolAllowed } from '@sentinelforge/tool-registry';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import {
  AssistantEntry,
  GenerationTask,
  Harness,
  MemoryStorage,
  ToolTask,
  createRegistry,
  defineExtension,
  defineTool,
  hook,
  section,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import { createCodingTools, createPowerShellTool } from '@earendil-works/pi-durable/tools';
import { spilloverToolResult } from './tool-output-spillover.js';
import { createNodePhotonImages } from '@earendil-works/pi-durable/images/node';
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context';
import type { TextContent } from '@earendil-works/pi-ai';
import type { RuntimeRunInput } from '@sentinelforge/contracts';
import { HostEnvironment } from './host-environment.js';
import type { BrowserSessionManager } from './browser-manager.js';
import { createBrowserTools } from './browser-tools.js';
import { resolveEffectiveThinkingLevel, runtimeModels } from './models.js';
import {
  buildHarnessRetryPolicy,
  isTransientError,
  retryBackoffMs,
} from './retry-policy.js';

export type WorkerRole = 'recon' | 'verify' | 'report';

export interface WorkerTaskSpec {
  id?: string;
  title: string;
  role?: WorkerRole;
  subAgentId?: string;
  intent: string;
  contextSnippet?: string;
  maxSteps?: number;
  timeoutSec?: number;
}

export interface WorkerTranscriptItem {
  id: string;
  kind: 'instruction' | 'assistant' | 'tool';
  text?: string;
  thinking?: string;
  toolName?: string;
  args?: string;
  output?: string;
  isError?: boolean;
}

export interface WorkerStructuredResult {
  workerId: string;
  title: string;
  role: WorkerRole;
  subAgentId?: string;
  subAgentName?: string;
  intent?: string;
  status: 'success' | 'failed' | 'timeout' | 'cancelled';
  durationMs: number;
  toolCallCount: number;
  attempts: number;
  conclusion: string;
  discoveredAssets: Array<{
    kind: string;
    identifier: string;
    attributes?: Record<string, unknown>;
  }>;
  hypotheses: Array<{
    summary: string;
    explorationState: 'unexplored' | 'confirmed' | 'ruled_out' | 'blocked';
    evidence?: string;
  }>;
  findings: Array<{
    title: string;
    severity: string;
    target: string;
    evidence: string;
  }>;
  artifactPaths: string[];
  transcript?: WorkerTranscriptItem[];
  error?: string;
}

export interface WorkerBatchResult {
  batchId: string;
  durationMs: number;
  summary: {
    total: number;
    succeeded: number;
    failed: number;
    cancelled: number;
  };
  orchestratorHint: string;
  results: WorkerStructuredResult[];
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

export interface WorkerIdentity {
  batchId: string;
  workerId: string;
  attempt: number;
}

export interface WorkerPoolOptions {
  input: RuntimeRunInput;
  cwd: string;
  browsers: BrowserSessionManager;
  createTools: (
    nativeTools: ToolRegistration[],
    worker: WorkerIdentity,
    subAgent?: RuntimeRunInput['subAgents'][number],
  ) => ToolRegistration[];
  parentAbortSignal: AbortSignal;
  onEvent: (type: string, data: Record<string, unknown>, key?: string) => void;
}

export function resolveSubAgentPreset(
  subAgents: RuntimeRunInput['subAgents'],
  query?: string,
): RuntimeRunInput['subAgents'][number] | undefined {
  if (!query || !subAgents?.length) return undefined;
  const trimmed = query.trim();
  if (!trimmed) return undefined;
  const exactId = subAgents.find((item) => item.id === trimmed);
  if (exactId) return exactId;
  const lower = trimmed.toLowerCase();
  const exactName = subAgents.find((item) => item.name.toLowerCase() === lower);
  if (exactName) return exactName;
  const partial = subAgents.filter(
    (item) =>
      item.id.toLowerCase().includes(lower) || item.name.toLowerCase().includes(lower),
  );
  return partial.length === 1 ? partial[0] : undefined;
}

export function extractHostCapabilityLines(promptSections: RuntimeRunInput['promptSections']): string {
  const platformSection = promptSections.find((item) => item.key === 'platform');
  if (!platformSection?.content) return '';
  const lines = platformSection.content.split('\n');
  const startIdx = lines.findIndex((line) => line.startsWith('宿主机已就绪 CLI'));
  if (startIdx < 0) return '';
  const picked: string[] = [];
  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i];
    if (
      line.startsWith('宿主机已就绪 CLI') ||
      line.startsWith('- ') ||
      line.startsWith('Python 预装能力库') ||
      line.startsWith('Node.js 预装能力库')
    ) {
      picked.push(line);
    } else if (picked.length > 0) {
      break;
    }
  }
  return picked.join('\n');
}

function isTransientWorkerError(error: unknown): boolean {
  return isTransientError(error);
}

function extractTrailingJsonCandidate(trimmed: string): string | null {
  const fencedMatches = [...trimmed.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/gi)];
  if (fencedMatches.length > 0) {
    return fencedMatches[fencedMatches.length - 1][1].trim();
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed;
  }
  // Fallback: locate the last top-level JSON object containing "conclusion"
  const lastBrace = trimmed.lastIndexOf('}');
  if (lastBrace > 0) {
    const marker = trimmed.lastIndexOf('"conclusion"', lastBrace);
    if (marker > 0) {
      const startBrace = trimmed.lastIndexOf('{', marker);
      if (startBrace >= 0) {
        return trimmed.slice(startBrace, lastBrace + 1).trim();
      }
    }
  }
  return null;
}

export function parseWorkerStructuredReply(rawText: string): {
  conclusion: string;
  discoveredAssets: WorkerStructuredResult['discoveredAssets'];
  hypotheses: WorkerStructuredResult['hypotheses'];
  findings: WorkerStructuredResult['findings'];
  artifactPaths: string[];
} {
  const trimmed = rawText.trim();
  const candidate = extractTrailingJsonCandidate(trimmed);

  if (candidate) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const conclusion =
          typeof parsed.conclusion === 'string' && parsed.conclusion.trim()
            ? parsed.conclusion.trim().slice(0, 2000)
            : trimmed.slice(0, 1500);
        const discoveredAssets = Array.isArray(parsed.discoveredAssets)
          ? parsed.discoveredAssets
              .filter(
                (item): item is { kind: string; identifier: string; attributes?: Record<string, unknown> } =>
                  Boolean(item) &&
                  typeof item === 'object' &&
                  typeof (item as Record<string, unknown>).identifier === 'string',
              )
              .map((item) => ({
                kind: typeof item.kind === 'string' ? item.kind : 'endpoint',
                identifier: item.identifier,
                ...(item.attributes && typeof item.attributes === 'object'
                  ? { attributes: item.attributes }
                  : {}),
              }))
              .slice(0, 50)
          : [];
        const hypotheses = Array.isArray(parsed.hypotheses)
          ? parsed.hypotheses
              .filter(
                (item): item is Record<string, unknown> =>
                  Boolean(item) && typeof item === 'object' && typeof (item as Record<string, unknown>).summary === 'string',
              )
              .map((item) => {
                const rawState = String(item.explorationState ?? 'unexplored');
                const explorationState = (
                  ['unexplored', 'confirmed', 'ruled_out', 'blocked'].includes(rawState)
                    ? rawState
                    : 'unexplored'
                ) as WorkerStructuredResult['hypotheses'][number]['explorationState'];
                return {
                  summary: String(item.summary).slice(0, 500),
                  explorationState,
                  ...(typeof item.evidence === 'string'
                    ? { evidence: item.evidence.slice(0, 1000) }
                    : {}),
                };
              })
              .slice(0, 30)
          : [];
        const findings = Array.isArray(parsed.findings)
          ? parsed.findings
              .filter(
                (item): item is Record<string, unknown> =>
                  Boolean(item) && typeof item === 'object' && typeof (item as Record<string, unknown>).title === 'string',
              )
              .map((item) => ({
                title: String(item.title).slice(0, 300),
                severity: String(item.severity ?? 'info'),
                target: String(item.target ?? ''),
                evidence: String(item.evidence ?? '').slice(0, 2000),
              }))
              .slice(0, 20)
          : [];
        const artifactPaths = Array.isArray(parsed.artifactPaths)
          ? parsed.artifactPaths.filter((p): p is string => typeof p === 'string').slice(0, 20)
          : [];
        return { conclusion, discoveredAssets, hypotheses, findings, artifactPaths };
      }
    } catch {
      // Fall back to plain text summary
    }
  }

  return {
    conclusion: trimmed.slice(0, 1500) || '子任务已完成，未返回文本结论。',
    discoveredAssets: [],
    hypotheses: [],
    findings: [],
    artifactPaths: [],
  };
}

function truncatePreview(value: unknown, maxChars: number): string {
  try {
    const str = typeof value === 'string' ? value : JSON.stringify(value);
    if (!str) return '';
    return str.length <= maxChars ? str : `${str.slice(0, maxChars)}…`;
  } catch {
    const str = String(value ?? '');
    return str.length <= maxChars ? str : `${str.slice(0, maxChars)}…`;
  }
}

function extractToolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return truncatePreview(content, 2000);
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && 'text' in part && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

function extractTranscriptFromEntries(
  entries: readonly unknown[],
  fallbackPrompt: string,
): WorkerTranscriptItem[] {
  const items: WorkerTranscriptItem[] = [];
  const toolIndexById = new Map<string, number>();
  let seq = 0;

  // pi-durable root.entries() returns entries newest-first; reverse to chronological order
  // so instruction comes first and each toolCall precedes its matching toolResult.
  const chronological = [...entries].reverse();
  for (const rawEntry of chronological) {
    const entry = rawEntry as {
      model?: Array<{
        role?: string;
        content?: unknown;
        toolCallId?: string;
        toolName?: string;
        isError?: boolean;
      }>;
    };
    if (!Array.isArray(entry?.model)) continue;
    for (const msg of entry.model) {
      if (!msg || typeof msg !== 'object') continue;
      if (msg.role === 'user') {
        const text = extractToolResultText(msg.content);
        if (text) {
          items.push({
            id: `w-item-${++seq}`,
            kind: 'instruction',
            text: truncatePreview(text, 6000),
          });
        }
      } else if (msg.role === 'assistant' && Array.isArray(msg.content)) {
        const thinkingParts: string[] = [];
        const textParts: string[] = [];
        const toolCalls: Array<{ id?: string; name: string; args: string }> = [];
        for (const part of msg.content as Array<Record<string, unknown>>) {
          if (!part || typeof part !== 'object') continue;
          if (part.type === 'thinking' && typeof part.thinking === 'string' && part.thinking.trim()) {
            thinkingParts.push(part.thinking.trim());
          } else if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
            textParts.push(part.text.trim());
          } else if (part.type === 'toolCall' && typeof part.name === 'string') {
            toolCalls.push({
              id: typeof part.id === 'string' ? part.id : undefined,
              name: part.name,
              args: truncatePreview(part.arguments ?? {}, 1200),
            });
          }
        }
        if (textParts.length > 0 || thinkingParts.length > 0) {
          items.push({
            id: `w-item-${++seq}`,
            kind: 'assistant',
            ...(textParts.length > 0 ? { text: truncatePreview(textParts.join('\n\n'), 6000) } : {}),
            ...(thinkingParts.length > 0 ? { thinking: truncatePreview(thinkingParts.join('\n'), 2500) } : {}),
          });
        }
        for (const tc of toolCalls) {
          const itemIdx = items.length;
          items.push({
            id: tc.id || `w-item-${++seq}`,
            kind: 'tool',
            toolName: tc.name,
            args: tc.args,
          });
          if (tc.id) toolIndexById.set(tc.id, itemIdx);
        }
      } else if (msg.role === 'toolResult') {
        const outText = truncatePreview(extractToolResultText(msg.content), 3000);
        const targetIdx = msg.toolCallId ? toolIndexById.get(msg.toolCallId) : undefined;
        if (targetIdx !== undefined && items[targetIdx]) {
          items[targetIdx] = {
            ...items[targetIdx],
            output: outText,
            isError: Boolean(msg.isError),
          };
        } else if (msg.toolName || outText) {
          items.push({
            id: `w-item-${++seq}`,
            kind: 'tool',
            toolName: msg.toolName || 'tool',
            output: outText,
            isError: Boolean(msg.isError),
          });
        }
      }
    }
  }

  if (items.length === 0 && fallbackPrompt) {
    items.push({
      id: 'w-item-1',
      kind: 'instruction',
      text: truncatePreview(fallbackPrompt, 6000),
    });
  }
  return items.slice(0, 80);
}

function extractTextFromEntries(entries: readonly unknown[]): string {
  // pi-durable root.entries() is newest-first, so index 0 is the latest assistant message.
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] as { kind?: string; model?: Array<{ role?: string; content?: unknown }> };
    if (entry?.kind !== AssistantEntry.kind && !Array.isArray(entry?.model)) continue;
    const msg = entry.model?.[0];
    if (!msg || msg.role !== 'assistant' || !Array.isArray(msg.content)) continue;
    const text = msg.content
      .filter((part): part is { type: 'text'; text: string } => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n')
      .trim();
    if (text) return text;
  }
  return '';
}

function isolateBrowserTool(tool: ToolRegistration, defaultContext: string): ToolRegistration {
  if (!tool.name.startsWith('browser_')) return tool;
  return defineTool({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    replay: tool.replay,
    execute: async (rawArgs, api, ctx) => {
      const nextArgs =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? { context: defaultContext, ...(rawArgs as Record<string, unknown>) }
          : { context: defaultContext };
      return tool.execute(nextArgs as never, api, ctx);
    },
  });
}

function roleLabel(role: WorkerRole): string {
  if (role === 'verify') return '单点验真与取证';
  if (role === 'report') return '报告撰写与证据整理';
  return '只读资产测绘与代码审计';
}

export async function runWorkerBatch(
  options: WorkerPoolOptions,
  tasks: WorkerTaskSpec[],
  requestedConcurrency?: number,
): Promise<WorkerBatchResult> {
  const batchId = `batch-${randomUUID().slice(0, 8)}`;
  const batchStart = Date.now();
  const maxConcurrency = Math.min(
    Math.max(requestedConcurrency ?? options.input.maxParallelWorkers ?? 3, 1),
    options.input.maxParallelWorkers ?? 3,
    5,
  );
  const hostCapabilitySummary = extractHostCapabilityLines(options.input.promptSections);

  const usedWorkerIds = new Set<string>();
  const normalizedTasks = tasks.slice(0, 5).map((task, idx) => {
    const subAgent = resolveSubAgentPreset(options.input.subAgents, task.subAgentId);
    const unauthorizedSubAgent = Boolean(task.subAgentId?.trim() && !subAgent);
    const role: WorkerRole = task.role ?? subAgent?.workerPreset ?? 'recon';
    const baseId =
      (task.id || `w${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36) || `w${idx + 1}`;
    let workerId = baseId;
    let suffix = 2;
    while (usedWorkerIds.has(workerId)) {
      workerId = `${baseId}_${suffix++}`;
    }
    usedWorkerIds.add(workerId);

    const defaultMaxSteps = subAgent?.maxSteps ?? options.input.workerMaxSteps ?? 80;
    const defaultTimeoutSec = subAgent?.timeoutSec ?? options.input.workerTimeoutSec ?? 1800;
    const rawTimeoutSec = Math.round(task.timeoutSec ?? defaultTimeoutSec);
    return {
      ...task,
      workerId,
      role,
      subAgent,
      unauthorizedSubAgent,
      maxSteps: Math.min(Math.max(Math.round(task.maxSteps ?? defaultMaxSteps), 1), 500),
      timeoutSec: rawTimeoutSec <= 0 ? 0 : Math.min(Math.max(rawTimeoutSec, 15), 7200),
    };
  });

  options.onEvent(
    'worker.batch.start',
    {
      batchId,
      maxConcurrency,
      tasks: normalizedTasks.map((t) => ({
        workerId: t.workerId,
        title: t.title,
        role: t.role,
        subAgentId: t.subAgent?.id ?? null,
        subAgentName: t.subAgent?.name ?? null,
        intent: t.intent.slice(0, 300),
      })),
    },
    `${batchId}:start`,
  );

  const results: WorkerStructuredResult[] = new Array(normalizedTasks.length);
  const totalUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

  let cursor = 0;
  const runSingle = async (taskIndex: number, slotIndex: number) => {
    const spec = normalizedTasks[taskIndex];
    const startedAt = Date.now();
    if (spec.unauthorizedSubAgent) {
      const allowedList = options.input.subAgents.map((s) => `${s.name}(${s.id})`).join('、') || '无';
      const errMsg = `子 Agent "${spec.subAgentId}" 不在当前主 Agent 的授权白名单中（当前允许：${allowedList}）`;
      results[taskIndex] = {
        workerId: spec.workerId,
        title: spec.title,
        role: spec.role,
        subAgentId: spec.subAgentId,
        intent: spec.intent,
        status: 'failed',
        durationMs: 0,
        toolCallCount: 0,
        attempts: 0,
        conclusion: errMsg,
        discoveredAssets: [],
        hypotheses: [],
        findings: [],
        artifactPaths: [],
        error: errMsg,
      };
      options.onEvent(
        'worker.status',
        {
          batchId,
          workerId: spec.workerId,
          title: spec.title,
          role: spec.role,
          status: 'failed',
          durationMs: 0,
          toolCallCount: 0,
          error: errMsg,
        },
        `${batchId}:${spec.workerId}:failed`,
      );
      return;
    }
    const browserCtxName = `worker-${batchId}-${spec.workerId}`;
    const workerScratchDir = path.join(options.cwd, '.tmp', 'workers', batchId, spec.workerId);
    await mkdir(workerScratchDir, { recursive: true }).catch(() => undefined);

    // Slight stagger across concurrent slots to reduce burst 429 rate-limit collisions.
    if (slotIndex > 0 && !options.parentAbortSignal.aborted) {
      await delay(slotIndex * 250, undefined, { signal: options.parentAbortSignal }).catch(
        () => undefined,
      );
    }

    options.onEvent(
      'worker.status',
      {
        batchId,
        workerId: spec.workerId,
        title: spec.title,
        role: spec.role,
        status: 'running',
        durationMs: 0,
        toolCallCount: 0,
      },
      `${batchId}:${spec.workerId}:running`,
    );

    const maxAttempts = 2;
    let attempts = 0;
    let totalToolCalls = 0;
    let lastError: unknown = null;

    while (attempts < maxAttempts) {
      attempts += 1;
      const workerAbort = new AbortController();
      const wrapupGraceSteps = 2;
      const wrapupGraceSec = 30;
      let wrappingUp = false;
      const softTimeoutSec =
        spec.timeoutSec > 0
          ? Math.max(
              10,
              spec.timeoutSec > 45 ? spec.timeoutSec - wrapupGraceSec : Math.floor(spec.timeoutSec * 0.8),
            )
          : 0;
      const softTimeoutId =
        softTimeoutSec > 0
          ? setTimeout(() => {
              wrappingUp = true;
            }, softTimeoutSec * 1000)
          : null;
      const timeoutId =
        spec.timeoutSec > 0
          ? setTimeout(
              () => workerAbort.abort(new Error('timeout')),
              (spec.timeoutSec + wrapupGraceSec) * 1000,
            )
          : null;
      const onParentAbort = () => workerAbort.abort(new Error('cancelled'));
      options.parentAbortSignal.addEventListener('abort', onParentAbort, { once: true });
      if (options.parentAbortSignal.aborted) workerAbort.abort(new Error('cancelled'));

      let stepCount = 0;
      let harness: Harness | undefined;
      let rootRef: Awaited<ReturnType<Harness['root']>> | undefined;
      let abortPromise: Promise<unknown> | null = null;

      try {
        const codingTools = createCodingTools({
          images: await createNodePhotonImages({ idleMs: 15000 }),
        });
        const powershell = createPowerShellTool({ programs: ['pwsh'] });
        const browserTools = createBrowserTools(
          options.browsers,
          options.input.sessionId,
          options.cwd,
        ).map((tool) => isolateBrowserTool(tool, browserCtxName));

        const allWorkerTools = options.createTools(
          [...(codingTools.tools ?? []), powershell, ...browserTools],
          { batchId, workerId: spec.workerId, attempt: attempts },
          spec.subAgent,
        );

        const subAgentSkillsText =
          spec.subAgent?.skills && spec.subAgent.skills.length > 0
            ? `已授权可用技能（可通过 load_skill 按需加载）：\n${spec.subAgent.skills
                .slice(0, 30)
                .map((sk) => `- ${sk.name}${sk.description ? `：${sk.description.slice(0, 120)}` : ''}`)
                .join('\n')}`
            : '';

        const workerSystemPrompt = [
          `你是 SecDeck 的受控并行子 Agent（Worker，角色：${roleLabel(spec.role)}）。`,
          spec.subAgent?.instructions ? `子 Agent 专项规范：\n${spec.subAgent.instructions}` : '',
          subAgentSkillsText,
          hostCapabilitySummary ? `宿主机可用能力：\n${hostCapabilitySummary}` : '',
          `执行规则：`,
          `1. 你仅负责完成下方指定的单点战术意图，不要自行发散到无关目标。`,
          `2. 临时脚本或大输出请写入 .tmp/workers/${batchId}/${spec.workerId}/，需要交付给用户的截图、报告或证据写入 output/。`,
          `3. 你不能直接修改项目双图谱或漏洞库；所有发现请通过最终回复末尾的 JSON 块结构化返回给主 Agent 审核入库。`,
          `4. 最多执行 ${spec.maxSteps} 轮推理，请合理分配步数并在最后一轮前输出如下 JSON 代码块：`,
          '```json',
          '{',
          '  "conclusion": "简明结论（中文）",',
          '  "discoveredAssets": [{"kind": "api|endpoint|domain|port|service", "identifier": "...", "attributes": {}}],',
          '  "hypotheses": [{"summary": "...", "explorationState": "unexplored|confirmed|ruled_out|blocked", "evidence": "..."}],',
          '  "findings": [{"title": "...", "severity": "critical|high|medium|low|info", "target": "...", "evidence": "..."}],',
          '  "artifactPaths": ["output/..."]',
          '}',
          '```',
        ]
          .filter(Boolean)
          .join('\n');

        const registry = createRegistry();
        registry.install(
          defineExtension({
            name: `worker-${spec.workerId}-${attempts}`,
            sections: [section('worker_system', () => workerSystemPrompt, { tag: true })],
            tools: allWorkerTools,
            hooks: [
              hook(GenerationTask, {
                beforeRequest: async () => {
                  stepCount += 1;
                  if (stepCount >= spec.maxSteps) {
                    wrappingUp = true;
                  }
                  if (workerAbort.signal.aborted || stepCount > spec.maxSteps + wrapupGraceSteps) {
                    workerAbort.abort(
                      new Error(stepCount > spec.maxSteps + wrapupGraceSteps ? 'max_steps' : 'aborted'),
                    );
                  }
                },
              }),
              hook(ToolTask, {
                beforeTool: async (call) => {
                  if (wrappingUp) {
                    return {
                      block:
                        'BUDGET_WRAPUP: 你已触达步数或时间预算上限，禁止继续执行新的工具或探测命令。请立即根据目前已获得的观测结果，直接输出最终的 JSON 结构化总结并结束本轮。',
                    };
                  }
                  totalToolCalls += 1;
                  const callRecord = call as { name: string; arguments?: unknown; id?: string };
                  options.onEvent(
                    'worker.tool',
                    {
                      batchId,
                      workerId: spec.workerId,
                      toolCallId: callRecord.id ?? `${batchId}:${spec.workerId}:${totalToolCalls}`,
                      toolName: call.name,
                      argsPreview: truncatePreview(callRecord.arguments ?? {}, 400),
                      status: 'start',
                      toolCallCount: totalToolCalls,
                    },
                    `${batchId}:${spec.workerId}:tool:${totalToolCalls}:start`,
                  );
                },
                afterTool: async (call, result) => {
                  const callRecord = call as { name: string; id?: string; arguments?: Record<string, unknown> };
                  const toolCallId = callRecord.id ?? `${batchId}:${spec.workerId}:${totalToolCalls}`;
                  const spilled = await spilloverToolResult(result, {
                    cwd: options.cwd,
                    toolName: call.name,
                    callId: `w-${spec.workerId}-${totalToolCalls}`,
                    arguments: callRecord.arguments,
                  });
                  const resultPreview = truncatePreview(
                    extractToolResultText((spilled.result as { output?: unknown })?.output),
                    800,
                  );
                  options.onEvent(
                    'worker.tool',
                    {
                      batchId,
                      workerId: spec.workerId,
                      toolCallId,
                      toolName: call.name,
                      resultPreview,
                      status: spilled.result.isError ? 'error' : 'done',
                      toolCallCount: totalToolCalls,
                    },
                    `${batchId}:${spec.workerId}:tool:${totalToolCalls}:done`,
                  );
                  return spilled.result;
                },
              }),
            ],
          }),
        );

        const models = runtimeModels(options.input);
        harness = await Harness.open(
          new MemoryStorage(),
          {
            models,
            registry,
            env: () =>
              new HostEnvironment(options.cwd, spec.timeoutSec > 0 ? Math.min(spec.timeoutSec, 120) : 120, {
                memoryLimitMb: options.input.toolMemoryLimitMb,
                pidsLimit: options.input.toolPidsLimit,
              }),
            settings: {
              retry: buildHarnessRetryPolicy(options.input.maxRetries),
            },
          },
          BACKGROUND_CONTEXT,
        );

        const root = await harness.root(BACKGROUND_CONTEXT);
        rootRef = root;
        const workerThinkingLevel = resolveEffectiveThinkingLevel(
          options.input,
          spec.subAgent?.thinkingLevel ?? options.input.workerThinkingLevel,
        );
        await root.configure(
          {
            cwd: options.cwd,
            model: {
              provider: options.input.model.provider,
              modelId: options.input.model.modelId,
            },
            ...(workerThinkingLevel !== undefined
              ? { thinkingLevel: workerThinkingLevel }
              : {}),
            tools: allWorkerTools,
          },
          BACKGROUND_CONTEXT,
        );

        const onWorkerAbort = () => {
          abortPromise = root
            .abort(BACKGROUND_CONTEXT, { background: true })
            .catch(() => undefined);
        };
        workerAbort.signal.addEventListener('abort', onWorkerAbort, { once: true });

        const promptText = [
          `【战术意图】${spec.intent}`,
          spec.contextSnippet ? `\n【局部上下文】\n${spec.contextSnippet}` : '',
        ]
          .filter(Boolean)
          .join('\n');

        try {
          const submission = await root.submit(
            {
              type: 'input',
              content: [{ type: 'text', text: promptText } satisfies TextContent],
              requestId: `${options.input.runId}:${batchId}:${spec.workerId}:a${attempts}`,
              whenBusy: 'reject',
            },
            BACKGROUND_CONTEXT,
          );
          await submission.wait(withAbortSignal(workerAbort.signal, BACKGROUND_CONTEXT));
          await root.waitForIdle(withAbortSignal(workerAbort.signal, BACKGROUND_CONTEXT));
        } finally {
          workerAbort.signal.removeEventListener('abort', onWorkerAbort);
        }

        const usage = (await harness.usage(BACKGROUND_CONTEXT)) as {
          input?: number;
          output?: number;
          totalTokens?: number;
        };
        totalUsage.inputTokens += Number(usage?.input ?? 0);
        totalUsage.outputTokens += Number(usage?.output ?? 0);
        totalUsage.totalTokens += Number(usage?.totalTokens ?? 0);

        const page = await root.entries({}, 200, undefined, BACKGROUND_CONTEXT);
        const finalText = extractTextFromEntries(page.items);
        const transcript = extractTranscriptFromEntries(page.items, promptText);
        const parsed = parseWorkerStructuredReply(finalText);
        const durationMs = Date.now() - startedAt;

        const abortReason = String((workerAbort.signal as { reason?: unknown }).reason ?? '');
        const isParentAborted = options.parentAbortSignal.aborted;
        const status: WorkerStructuredResult['status'] = isParentAborted
          ? 'cancelled'
          : workerAbort.signal.aborted && abortReason.includes('timeout')
            ? 'timeout'
            : 'success';

        results[taskIndex] = {
          workerId: spec.workerId,
          title: spec.title,
          role: spec.role,
          intent: spec.intent,
          ...(spec.subAgent ? { subAgentId: spec.subAgent.id, subAgentName: spec.subAgent.name } : {}),
          status,
          durationMs,
          toolCallCount: totalToolCalls,
          attempts,
          transcript,
          ...parsed,
        };
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        const abortReasonStr = String((workerAbort.signal as { reason?: unknown }).reason ?? '');
        const isMaxSteps =
          !options.parentAbortSignal.aborted &&
          workerAbort.signal.aborted &&
          abortReasonStr.includes('max_steps');
        const canRetry =
          attempts < maxAttempts &&
          !options.parentAbortSignal.aborted &&
          !isMaxSteps &&
          totalToolCalls === 0 &&
          isTransientWorkerError(error);
        if (canRetry) {
          await delay(retryBackoffMs(attempts, 1500, 15_000), undefined, {
            signal: options.parentAbortSignal,
          }).catch(() => undefined);
        } else {
          const durationMs = Date.now() - startedAt;
          const isCancelled = options.parentAbortSignal.aborted;
          const isTimeout =
            !isCancelled &&
            workerAbort.signal.aborted &&
            abortReasonStr.includes('timeout');
          const status: WorkerStructuredResult['status'] = isCancelled
            ? 'cancelled'
            : isTimeout || isMaxSteps
              ? 'timeout'
              : 'failed';
          let partialParsed: ReturnType<typeof parseWorkerStructuredReply> | null = null;
          let partialTranscript: WorkerTranscriptItem[] | undefined;
          if (rootRef) {
            try {
              const partialPage = await rootRef.entries({}, 200, undefined, BACKGROUND_CONTEXT);
              const partialText = extractTextFromEntries(partialPage.items);
              partialTranscript = extractTranscriptFromEntries(partialPage.items, spec.intent);
              if (partialText) {
                partialParsed = parseWorkerStructuredReply(partialText);
              }
            } catch {
              // Ignore recovery errors if session is already closing
            }
          }
          const fallbackConclusion = isCancelled
            ? '主任务已暂停或取消，子任务中止。'
            : isMaxSteps
              ? `子任务已达到最大步数上限（${spec.maxSteps} 步），已中止。`
              : isTimeout
                ? '子任务执行超时。'
                : '子任务执行失败。';
          results[taskIndex] = {
            workerId: spec.workerId,
            title: spec.title,
            role: spec.role,
            intent: spec.intent,
            ...(spec.subAgent
              ? { subAgentId: spec.subAgent.id, subAgentName: spec.subAgent.name }
              : {}),
            status,
            durationMs,
            toolCallCount: totalToolCalls,
            attempts,
            conclusion: partialParsed?.conclusion
              ? `${fallbackConclusion}\n\n【已回收的阶段性结论】\n${partialParsed.conclusion}`
              : fallbackConclusion,
            discoveredAssets: partialParsed?.discoveredAssets ?? [],
            hypotheses: partialParsed?.hypotheses ?? [],
            findings: partialParsed?.findings ?? [],
            artifactPaths: partialParsed?.artifactPaths ?? [],
            ...(partialTranscript ? { transcript: partialTranscript } : {}),
            error: error instanceof Error ? error.message.slice(0, 400) : String(error).slice(0, 400),
          };
          break;
        }
      } finally {
        if (softTimeoutId) clearTimeout(softTimeoutId);
        if (timeoutId) clearTimeout(timeoutId);
        options.parentAbortSignal.removeEventListener('abort', onParentAbort);
        if (abortPromise) {
          await Promise.race([abortPromise, delay(2000).catch(() => undefined)]);
        }
        await harness?.close(BACKGROUND_CONTEXT).catch(() => undefined);
      }
    }

    await options.browsers
      .closeContext(options.input.sessionId, browserCtxName)
      .catch(() => undefined);

    const finalRecord = results[taskIndex];
    if (finalRecord) {
      options.onEvent(
        'worker.status',
        {
          batchId,
          workerId: spec.workerId,
          title: spec.title,
          role: spec.role,
          status: finalRecord.status,
          durationMs: finalRecord.durationMs,
          toolCallCount: finalRecord.toolCallCount,
          attempts: finalRecord.attempts,
          summary: finalRecord.conclusion.slice(0, 240),
          error: finalRecord.error ?? null,
        },
        `${batchId}:${spec.workerId}:done`,
      );
    }
    void lastError;
  };

  const runners = Array.from(
    { length: Math.min(maxConcurrency, normalizedTasks.length) },
    async (_, slotIndex) => {
      while (true) {
        const idx = cursor;
        cursor += 1;
        if (idx >= normalizedTasks.length) break;
        await runSingle(idx, slotIndex);
      }
    },
  );
  await Promise.all(runners);

  const summary = {
    total: results.length,
    succeeded: results.filter((r) => r?.status === 'success').length,
    failed: results.filter((r) => r?.status === 'failed' || r?.status === 'timeout').length,
    cancelled: results.filter((r) => r?.status === 'cancelled').length,
  };
  const durationMs = Date.now() - batchStart;

  const totalAssets = results.reduce((sum, r) => sum + (r?.discoveredAssets?.length ?? 0), 0);
  const totalFindings = results.reduce((sum, r) => sum + (r?.findings?.length ?? 0), 0);
  const orchestratorHint =
    summary.failed > 0 && summary.succeeded === 0
      ? '本批子任务全部失败或超时；请先检查失败原因（目标可达性、参数或超时预算），必要时缩小意图范围或改为单步直接排查。'
      : summary.failed > 0
        ? `部分子任务失败（${summary.succeeded}/${summary.total} 成功）；请先审核成功回执并入库，对失败项可缩小范围重试。`
        : totalAssets > 0 || totalFindings > 0
          ? `本批全部成功（发现候选资产 ${totalAssets} 条、候选漏洞 ${totalFindings} 条）；请审阅去重后通过 upsert_asset_node / save_project_fact / save_finding 写入双图谱。`
          : '本批全部成功；请结合结论更新双图谱状态（含 ruled_out 负结果）并规划下一步。';

  options.onEvent(
    'worker.batch.done',
    { batchId, durationMs, summary, usage: totalUsage },
    `${batchId}:done`,
  );

  return {
    batchId,
    durationMs,
    summary,
    orchestratorHint,
    results,
    usage: totalUsage,
  };
}
