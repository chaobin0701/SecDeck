import {
  createCodingTools,
  createPowerShellTool,
} from '@earendil-works/pi-durable/tools';
import { createNodePhotonImages } from '@earendil-works/pi-durable/images/node';
import {
  CODEMODE_TOOL_NAME,
  createCodemodeExtension,
} from '@earendil-works/pi-durable/codemode';
import { CodemodeSandbox } from '@earendil-works/pi-codemode';
import { sessionWorkspace } from '@sentinelforge/shared/workspaces';
import { HostEnvironment } from './host-environment.js';
import type { HostJobs } from './host-jobs.js';
import { BACKGROUND_CONTEXT, withAbortSignal, type Context } from '@earendil-works/chord/context';
import {
  Harness,
  MemoryStorage,
  createRegistry,
  defineExtension,
  defineTool,
  hook,
  runEndTask,
  section,
  wrapTool,
  type ToolRegistration,
  type ToolExecutionResult,
  GenerationTask,
  ToolTask,
  AssistantEntry,
  CompactionEntry,
  ResetEntry,
  ToolResultEntry,
  type Conversation,
  type ConversationView,
  type EntryRecord,
  type Report,
  type JsonObject,
} from '@earendil-works/pi-durable';
import { createModels } from '@earendil-works/pi-ai/models';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import type { RuntimeRunInput } from '@sentinelforge/contracts';
import { dispatchWorkersDefinition, isWorkerToolAllowed } from '@sentinelforge/tool-registry';
import { pruneContextMessages } from './context-pruner.js';
import { archiveEvidenceFiles, spilloverToolResult } from './tool-output-spillover.js';
import type { AppConfig } from '@sentinelforge/shared/config';
import { internalFetch } from '@sentinelforge/shared/internal';
import { resolveEffectiveThinkingLevel, runtimeModels } from './models.js';
import { RuntimeStore } from './store.js';
import { ConversationState, compactionHook, verificationTask } from './conversation-state.js';
import { runtimePromptSections } from './prompt-sections.js';
import { projectHarnessReport } from './report-events.js';
import { validateToolImages } from './tool-images.js';
import { BrowserSessionManager } from './browser-manager.js';
import { createBrowserTools } from './browser-tools.js';
import { runWorkerBatch, type WorkerTaskSpec, type WorkerIdentity } from './worker-pool.js';
import {
  buildHarnessRetryPolicy,
  clampRetryCount,
  classifyRetryReason,
} from './retry-policy.js';

const terminal = new Set(['success', 'failed', 'cancelled']);
class PauseReleased extends Error {}
const uncertainToolNames = new Set(['write', 'edit', 'bash', 'powershell']);
interface Execution {
  input: RuntimeRunInput;
  harness?: Harness;
  root?: Conversation;
  wake?: () => void;
  pendingApprovals?: Set<string>;
  abort: AbortController;
  promise: Promise<void>;
}
function textContent(content: unknown) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text')
    .map((block) => block.text)
    .join('');
}
function thinkingContent(content: unknown) {
  if (!Array.isArray(content)) return '';
  return content
    .filter(
      (block) =>
        block?.type === 'thinking' &&
        block.redacted !== true &&
        typeof block.thinking === 'string',
    )
    .map((block) => block.thinking)
    .join('');
}
function usageDifference(current: unknown, baseline: unknown): unknown {
  if (typeof current === 'number')
    return Math.max(0, current - (typeof baseline === 'number' ? baseline : 0));
  if (current && typeof current === 'object')
    return Object.fromEntries(
      Object.entries(current).map(([key, value]) => [
        key,
        usageDifference(value, (baseline as Record<string, unknown> | undefined)?.[key]),
      ]),
    );
  return current;
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message.slice(0, 1000);
  return String(error).slice(0, 1000);
}

function nativeResult(value: unknown): ToolExecutionResult | undefined {
  if (!value || typeof value !== 'object' || !('native' in value)) return undefined;
  return (value as { native: ToolExecutionResult }).native;
}

function resultAsError(message: string): ToolExecutionResult {
  return {
    output: [{ type: 'text', text: message.slice(0, 10000) }],
    isError: true,
  };
}

export class PiRuntimeAdapter {
  private closing = false;
  readonly active = new Map<string, Execution>();
  readonly openingSessions = new Set<string>();
  readonly nativeTests = new Map<string, Promise<void>>();
  private nativeTestControllers = new Map<string, AbortController>();
  private lastModelErrors = new Map<string, string>();
  private activeRetryKeys = new Map<string, string>();
  private readonly browsers = new BrowserSessionManager();
  constructor(
    readonly config: AppConfig,
    readonly store: RuntimeStore,
    readonly jobs: HostJobs,
  ) {}

  start(input: RuntimeRunInput, maxConcurrent = 3) {
    const existing = this.active.get(input.runId);
    if (existing || terminal.has(this.store.get(input.runId)?.status ?? '')) return true;
    if (
      this.active.size >= maxConcurrent ||
      [...this.active.values()].some((entry) => entry.input.sessionId === input.sessionId)
    )
      return false;
    this.store.admit(input.runId, input.sessionId, input.desired);
    const execution: Execution = {
      input,
      abort: new AbortController(),
      promise: Promise.resolve(),
    };
    this.active.set(input.runId, execution);
    execution.promise = this.drive(execution)
      .catch(() => {
        if (!this.closing)
          this.store.status(input.runId, 'failed', {
            error: 'Runtime 执行失败，请查看任务事件并重试',
          });
      })
      .finally(() => this.active.delete(input.runId));
    return true;
  }

  async boundary(execution: Execution, context: Context = BACKGROUND_CONTEXT) {
    const { runId } = execution.input;
    const control = this.store.get(runId)!;
    if (control.desired === 'cancelled' || execution.abort.signal.aborted)
      throw new Error('Run cancelled');
    if (control.desired !== 'paused') return;
    this.store.status(runId, 'paused');
    void context;
    throw new PauseReleased();
  }

  async control(id: string, action: 'pause' | 'resume' | 'cancel' | 'compact') {
    const current = this.store.get(id);
    if (!current || terminal.has(current.status)) return;
    const execution = this.active.get(id);
    if (action === 'compact') {
      if (execution?.root)
        await execution.root.compact(
          '保留项目 Scope、已确认事实、证据来源与未完成步骤。',
          BACKGROUND_CONTEXT,
        );
      return;
    }
    const desired = action === 'pause' ? 'paused' : action === 'cancel' ? 'cancelled' : 'running';
    if (current.desired === desired) return;
    this.store.desire(id, desired);
    if (action === 'cancel') {
      this.store.status(id, 'cancelling');
      execution?.abort.abort();
      await this.jobs.cancelRun(id);
      if (execution?.root) {
        await execution.root.abort(BACKGROUND_CONTEXT, { background: true }).catch(() => undefined);
      }
      this.store.status(id, 'cancelled');
    } else if (action === 'pause') {
      this.store.status(id, 'pausing');
      execution?.abort.abort();
      if (execution?.root) {
        await execution.root.abort(BACKGROUND_CONTEXT, { background: true }).catch(() => undefined);
      }
      this.store.status(id, 'paused');
    } else this.store.status(id, 'running');
  }

  async steer(id: string, content: string): Promise<boolean> {
    const current = this.store.get(id);
    if (!current || terminal.has(current.status)) return false;
    const execution = this.active.get(id);
    if (!execution?.root) return false;
    try {
      await execution.root.submit(
        {
          type: 'input',
          content: [{ type: 'text', text: content } satisfies TextContent],
          whenBusy: 'steer',
          whenIdle: 'reject',
        },
        BACKGROUND_CONTEXT,
      );
      return true;
    } catch (error) {
      if (error instanceof Error && /idle/i.test(error.message)) return false;
      throw error;
    }
  }

  private publishView(execution: Execution, view: ConversationView) {
    const { runId, sessionId } = execution.input;
    for (const entry of view.entries) this.publishEntry(runId, sessionId, entry);
    const live = view.docs['pi.live'] as
      | {
          generation?: {
            attempt?: number;
            message?: { content?: unknown };
            retry?: { at?: number; error?: string };
          };
          tools?: unknown[];
          compactions?: unknown[];
        }
      | undefined;
    const maxRetries = clampRetryCount(execution.input.maxRetries);
    const retryState = live?.generation?.retry;
    if (retryState && typeof retryState.at === 'number') {
      const attempt = Math.max(1, Number(live?.generation?.attempt ?? 1));
      const retryKey = `${attempt}:${retryState.at}`;
      if (this.activeRetryKeys.get(runId) !== retryKey) {
        this.activeRetryKeys.set(runId, retryKey);
        const rawError = typeof retryState.error === 'string' ? retryState.error : '';
        this.store.event(
          runId,
          sessionId,
          'run.retry',
          {
            active: true,
            attempt,
            maxRetries,
            retryAt: retryState.at,
            reason: classifyRetryReason(rawError),
            error: rawError.slice(0, 300),
          },
          `${runId}:retry:${retryKey}`,
        );
      }
    } else if (this.activeRetryKeys.has(runId)) {
      const prevKey = this.activeRetryKeys.get(runId)!;
      this.activeRetryKeys.delete(runId);
      this.store.event(
        runId,
        sessionId,
        'run.retry',
        {
          active: false,
          attempt: Math.max(1, Number(live?.generation?.attempt ?? 1)),
          maxRetries,
        },
        `${runId}:retry-clear:${prevKey}`,
      );
    }
    const partial = textContent(live?.generation?.message?.content);
    const reasoning = thinkingContent(live?.generation?.message?.content);
    if (partial || reasoning)
      this.store.event(runId, sessionId, 'assistant.snapshot', {
        content: partial,
        reasoning,
        partial: true,
      });
    if (live?.tools?.length)
      this.store.event(runId, sessionId, 'tools.progress', { tools: live.tools });
    if (live?.compactions?.length)
      this.store.event(runId, sessionId, 'context.compacting', { active: true });
  }

  private publishEntry(runId: string, sessionId: string, entry: EntryRecord) {
    const contextEvent = CompactionEntry.is(entry) ? 'context.compacted' : ResetEntry.is(entry) ? 'context.handoff' : null;
    if (contextEvent) {
      this.store.event(runId, sessionId, contextEvent, { entryId: entry.id }, `${sessionId}:entry:${entry.id}`);
      return;
    }
    if (!AssistantEntry.is(entry) && !ToolResultEntry.is(entry)) return;
    const message = entry.model?.[0];
    if (!message) return;
    if (message.role !== 'assistant' && message.role !== 'toolResult') return;
    const assistantError =
      message.role === 'assistant' && typeof message.errorMessage === 'string'
        ? message.errorMessage.trim()
        : '';
    if (assistantError) {
      this.lastModelErrors.set(runId, assistantError.slice(0, 500));
    }
    this.store.event(
      runId,
      sessionId,
      'message.committed',
      {
        entryId: entry.id,
        role: message.role,
        content: textContent(message.content),
        ...(message.role === 'assistant'
          ? {
              reasoning: thinkingContent(message.content),
              usage: message.usage,
              stopReason: message.stopReason,
              ...(assistantError ? { errorMessage: assistantError.slice(0, 500) } : {}),
            }
          : { toolName: message.toolName, images: message.content.filter((part) => part.type === 'image').length }),
      },
      `${sessionId}:entry:${entry.id}`,
    );
  }

  private reportExecution(execution: Execution, report: Report) {
    const desired = this.store.get(execution.input.runId)?.desired;
    if (desired === 'paused' || desired === 'cancelled') return;
    const projection = projectHarnessReport(report);
    this.store.event(
      execution.input.runId,
      execution.input.sessionId,
      projection.type,
      projection.data,
      `${execution.input.runId}:${projection.key}`,
    );
    if (projection.failure)
      this.store.status(execution.input.runId, 'failed', {
        error: projection.failure,
      });
  }

  async launchNativeTest(input: {
    runId: string;
    sessionId: string;
    callId: string;
    name: string;
    arguments: Record<string, unknown>;
  }) {
    const invocation = {
      runId: input.runId,
      callId: input.callId,
      name: input.name,
      arguments: input.arguments,
    };
    const started = await internalFetch<{
      status: string;
      alreadyStarted?: boolean;
      timeoutSec?: number;
      error?: string;
      result?: unknown;
    }>(
      this.config.INTERNAL_API_URL,
      '/internal/tools/start',
      this.config.INTERNAL_SERVICE_TOKEN,
      invocation,
    );
    if (started.status !== 'running' || started.alreadyStarted) return started;
    const controller = new AbortController();
    this.nativeTestControllers.set(input.callId, controller);
    const promise = this.executeNativeTest(
      invocation,
      input.sessionId,
      started.timeoutSec ?? 45,
      controller.signal,
    )
      .catch((error) => {
        this.store.event(
          input.runId,
          input.sessionId,
          'runtime.extension_error',
          {
            kind: 'extension_error',
            taskType: 'native-tool-test',
            message: errorMessage(error),
          },
        );
      })
      .finally(() => {
        this.nativeTestControllers.delete(input.callId);
        this.nativeTests.delete(input.callId);
      });
    this.nativeTests.set(input.callId, promise);
    return { status: 'running' };
  }

  async cancelNativeTest(callId: string) {
    this.nativeTestControllers.get(callId)?.abort();
    await this.nativeTests.get(callId);
    return { status: 'cancelled' };
  }

  private async executeNativeTest(
    invocation: {
      runId: string;
      callId: string;
      name: string;
      arguments: Record<string, unknown>;
    },
    sessionId: string,
    timeoutSec: number,
    signal: AbortSignal,
  ) {
    const cwd = await sessionWorkspace(this.config.dataDirectory, sessionId);
    const images = await createNodePhotonImages({ idleMs: 30000 });
    const codingTools = createCodingTools({ images });
    const powershell = createPowerShellTool({ programs: ['pwsh'] });
    const definition = [...(codingTools.tools ?? []), powershell].find(
      (tool) => tool.name === invocation.name,
    );
    if (!definition) {
      await this.completeNativeTest(invocation, {
        status: 'failed',
        output: [{ type: 'text', text: '该原生工具不支持测试' }],
        isError: true,
        error: '该原生工具不支持测试',
      });
      return;
    }
    let result: ToolExecutionResult | undefined;
    const capture = hook(ToolTask, {
      afterTool: async (call, value) => {
        if (call.id === invocation.callId) result = value;
      },
    });
    const registry = createRegistry();
    registry.install(codingTools);
    registry.install(
      defineExtension({
        name: 'native-test-powershell',
        tools: [powershell],
        hooks: [capture],
      }),
    );
    const harness = await Harness.open(
      new MemoryStorage(),
      {
        models: createModels(),
        registry,
        env: () => new HostEnvironment(cwd, timeoutSec),
      },
      BACKGROUND_CONTEXT,
    );
    try {
      const root = await harness.root(BACKGROUND_CONTEXT);
      await root.configure({ cwd, tools: [definition] }, BACKGROUND_CONTEXT);
      const taskId = await root.commit(async (tx) => {
        const assistant = await tx.appendEntry(AssistantEntry, root.id, {
          model: [
            {
              role: 'assistant',
              content: [
                {
                  type: 'toolCall',
                  id: invocation.callId,
                  name: invocation.name,
                  arguments: invocation.arguments as JsonObject,
                },
              ],
              api: 'openai-completions',
              provider: 'host',
              model: 'host',
              stopReason: 'toolUse',
              timestamp: Date.now(),
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  total: 0,
                },
              },
            },
          ],
        });
        return tx.createTask(
          ToolTask,
          { kind: 'model', assistant: assistant.id, callId: invocation.callId },
          { ownership: { kind: 'conversation' } },
        );
      }, BACKGROUND_CONTEXT);
      let abortPromise: Promise<unknown> | null = null;
      const onAbort = () => {
        abortPromise = root.abort(BACKGROUND_CONTEXT, { background: true }).catch(() => undefined);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        if (signal.aborted) {
          await root.abort(BACKGROUND_CONTEXT, { background: true }).catch(() => undefined);
        }
        await harness.waitForTask(taskId, BACKGROUND_CONTEXT);
      } finally {
        signal.removeEventListener('abort', onAbort);
        if (abortPromise) {
          await Promise.race([abortPromise, delay(2000).catch(() => undefined)]);
        }
      }
    } catch (error) {
      await this.completeNativeTest(invocation, {
        status: signal.aborted ? 'cancelled' : 'failed',
        output: [{ type: 'text', text: errorMessage(error) }],
        isError: true,
        error: signal.aborted ? '工具测试已取消' : errorMessage(error),
      });
      if (!signal.aborted) throw error;
      return;
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
    if (!result) {
      await this.completeNativeTest(invocation, {
        status: signal.aborted ? 'cancelled' : 'failed',
        output: [{ type: 'text', text: signal.aborted ? '工具测试已取消' : '原生工具未返回结果' }],
        isError: true,
        error: signal.aborted ? '工具测试已取消' : '原生工具未返回结果',
      });
      return;
    }
    await this.completeNativeTest(invocation, {
      status: result.isError ? 'failed' : 'success',
      output: result.output,
      structuredOutput: result.structuredOutput,
      details: result.details,
      diagnostics: result.diagnostics,
      isError: result.isError,
    });
  }

  private completeNativeTest(
    invocation: {
      runId: string;
      callId: string;
      name: string;
      arguments: Record<string, unknown>;
    },
    completion: Record<string, unknown>,
  ) {
    return internalFetch(
      this.config.INTERNAL_API_URL,
      '/internal/tools/complete',
      this.config.INTERNAL_SERVICE_TOKEN,
      { invocation, completion },
    );
  }

  private async drive(execution: Execution) {
    const input = execution.input;
    const models = runtimeModels(input);
    const contextWindow = models.getModel(input.model.provider, input.model.modelId)?.contextWindow ?? 128000;
    const registry = createRegistry();
    const codingTools = createCodingTools({
      images: await createNodePhotonImages({ idleMs: 30000 }),
    });
    registry.install(codingTools);
    const powershell = createPowerShellTool({ programs: ['pwsh'] });
    registry.install(defineExtension({ name: 'powershell-native', tools: [powershell] }));
    const codemodeSandbox = new CodemodeSandbox({});
    const codemodeExtension = createCodemodeExtension({ sandbox: codemodeSandbox });
    const codemodeTool = codemodeExtension.tools?.find(
      (tool) => tool.name === CODEMODE_TOOL_NAME,
    );
    if (!codemodeTool) throw new Error('Code Mode 工具初始化失败');
    const cwd = await sessionWorkspace(this.config.dataDirectory, input.sessionId);
    const browserTools = createBrowserTools(this.browsers, input.sessionId, cwd);
    registry.install(defineExtension({ name: 'browser-native', tools: browserTools }));
    const dispatchWorkersTool = defineTool({
      name: dispatchWorkersDefinition.name,
      description: dispatchWorkersDefinition.description,
      parameters: dispatchWorkersDefinition.parameters,
      replay: 'unsafe',
      execute: async (rawArgs) => {
        if (!input.allowSubAgents) {
          return resultAsError('当前主 Agent 未开启「允许调用子 Agent」权限，无法使用 dispatch_workers。');
        }
        const args = rawArgs as { tasks?: WorkerTaskSpec[]; maxConcurrency?: number };
        if (!Array.isArray(args.tasks) || args.tasks.length === 0) {
          return resultAsError('tasks 必须包含至少 1 条子任务');
        }
        const batchResult = await runWorkerBatch(
          {
            input,
            cwd,
            browsers: this.browsers,
            createTools: (native, worker, subAgent) => {
              const workerDeclarativeMap = new Map<string, (typeof allDeclarativeTools)[number]>();
              for (const tool of allDeclarativeTools) workerDeclarativeMap.set(tool.name, tool);
              for (const tool of input.subAgentTools ?? []) {
                if (!workerDeclarativeMap.has(tool.name)) workerDeclarativeMap.set(tool.name, tool);
              }
              const workerDeclarativePool = [...workerDeclarativeMap.values()];
              const subAllowedSet =
                subAgent && Array.isArray(subAgent.allowedToolNames)
                  ? new Set(subAgent.allowedToolNames)
                  : null;
              return [
                ...native.flatMap((original) => {
                  const tool = workerDeclarativeMap.get(original.name);
                  if (!tool || !isWorkerToolAllowed(tool.name)) return [];
                  if (subAllowedSet && !subAllowedSet.has(tool.name)) return [];
                  return [wrapNativeTool(tool, original, worker)];
                }),
                ...workerDeclarativePool
                  .filter((tool) => {
                    if (nativeTools.has(tool.name)) return false;
                    if (subAllowedSet && !subAllowedSet.has(tool.name)) return false;
                    // Explicitly authorized MCP tools on a sub-agent are allowed for that worker
                    if (subAllowedSet && tool.source === 'mcp') return true;
                    return isWorkerToolAllowed(
                      tool.name,
                      tool.readOnly === undefined ? undefined : { readOnly: tool.readOnly },
                    );
                  })
                  .map((tool) => createGatewayTool(tool, worker)),
              ];
            },
            parentAbortSignal: execution.abort.signal,
            onEvent: (type, data, key) =>
              this.store.event(input.runId, input.sessionId, type, data, key),
          },
          args.tasks,
          args.maxConcurrency,
        );
        return {
          output: [{ type: 'text', text: JSON.stringify(batchResult, null, 2) }],
          isError: batchResult.summary.succeeded === 0 && batchResult.summary.total > 0,
        };
      },
    });
    registry.install(defineExtension({ name: 'workers-native', tools: [dispatchWorkersTool] }));
    const verify = verificationTask(this.config);
    const nativeTools = new Map<string, ToolRegistration>(
      [
        ...(codingTools.tools ?? []),
        powershell,
        codemodeTool,
        ...browserTools,
        dispatchWorkersTool,
      ].map((tool) => [tool.name, tool as ToolRegistration]),
    );
    const allDeclarativeTools = [...input.tools, ...(input.deferredTools ?? [])];
    const toolSources = new Map(
      allDeclarativeTools.map((tool) => [tool.name, tool.source] as const),
    );
    const enabledToolNames = new Set(allDeclarativeTools.map((tool) => tool.name));
    const deferredToolNames = new Set((input.deferredTools ?? []).map((tool) => tool.name));
    let activeToolNames = new Set(input.tools.map((tool) => tool.name));
    const annotateCodemodeDeferredHint = (text: string): string => {
      const match = text.match(/tools\.([a-zA-Z0-9_]+)\s+(?:does not exist|is not a function)/);
      if (!match) return text;
      const missingName = match[1];
      if (!deferredToolNames.has(missingName) || activeToolNames.has(missingName)) return text;
      return `${text}\n\n[提示] 工具 \`${missingName}\` 属于延迟加载工具（deferred tool），尚未解锁因此不在 codemode 的 \`tools\` 命名空间中。请先调用 \`unlock_deferred_tools({ names: ["${missingName}"] })\` 解锁后再调用。`;
    };
    const updateToolStatus = (callId: string, awaiting: boolean) => {
      const pending = (execution.pendingApprovals ??= new Set<string>());
      if (awaiting) pending.add(callId);
      else pending.delete(callId);
      const current = this.store.get(input.runId);
      if (
        current &&
        ['running', 'awaiting_approval'].includes(current.status) &&
        current.desired !== 'paused' &&
        current.desired !== 'cancelled'
      ) {
        this.store.status(input.runId, pending.size ? 'awaiting_approval' : 'running');
      }
    };
    const createGatewayTool = (tool: RuntimeRunInput['tools'][number], worker?: WorkerIdentity) =>
      defineTool({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        // Gateway records a durable call before executing it and refuses to execute a call
        // that already reached `running`. Re-entering this wrapper is therefore safe even for
        // side-effecting tools; the wrapper can resume an approval wait or return the durable
        // result without duplicating the operation.
        replay: 'safe',
        ...(tool.structuredOutputSchema
          ? { structuredOutputSchema: tool.structuredOutputSchema as object }
          : {}),
        execute: async (argumentsValue, toolApi, context) => {
          await this.boundary(execution, context);
          const callId = worker
            ? `${input.runId}:${worker.batchId}:${worker.workerId}:${worker.attempt}:${toolApi.taskId}`
            : `${input.runId}:${toolApi.taskId}`;
          try {
            while (true) {
              let result: { status: string; result?: unknown; error?: string };
              try {
                result = await internalFetch(
                  this.config.INTERNAL_API_URL,
                  '/internal/tools/execute',
                  this.config.INTERNAL_SERVICE_TOKEN,
                  {
                    runId: input.runId,
                    callId,
                    name: tool.name,
                    arguments: argumentsValue,
                    ...(worker ? { worker } : {}),
                  },
                  context.abortSignal,
                );
              } catch (error) {
                if (
                  context.abortSignal?.aborted ||
                  (error instanceof Error && /HTTP (400|401|403|404)/.test(error.message))
                )
                  throw error;
                await delay(1000, undefined, { signal: context.abortSignal });
                await this.boundary(execution, context);
                continue;
              }
              if (['awaiting_approval', 'running', 'pending'].includes(result.status)) {
                updateToolStatus(callId, result.status === 'awaiting_approval');
                await delay(1000, undefined, { signal: context.abortSignal });
                await this.boundary(execution, context);
                continue;
              }
              updateToolStatus(callId, false);
              if (result.status === 'interrupted' && !worker) {
                this.store.status(input.runId, 'failed', {
                  error: '宿主机调用中断，执行结果需要人工核对',
                });
                execution.abort.abort();
                void execution.root?.abort(BACKGROUND_CONTEXT).catch(() => undefined);
                throw new Error('宿主机调用中断，执行结果需要人工核对');
              }
              if (
                tool.name === 'unlock_deferred_tools' &&
                result.status === 'success' &&
                result.result &&
                typeof result.result === 'object'
              ) {
                const unlocked = (result.result as { unlocked?: Array<{ name?: string }> })
                  .unlocked;
                if (Array.isArray(unlocked) && unlocked.length > 0) {
                  let added = false;
                  for (const item of unlocked) {
                    if (item?.name && !activeToolNames.has(item.name)) {
                      activeToolNames.add(item.name);
                      added = true;
                    }
                  }
                  if (added && execution.root) {
                    const nextTools = [...activeToolNames]
                      .map(
                        (name) =>
                          nativeTools.get(name) ??
                          gatewayTools.find((registered) => registered.name === name),
                      )
                      .filter((t): t is NonNullable<typeof t> => Boolean(t));
                    await execution.root.configure({ tools: nextTools }, BACKGROUND_CONTEXT);
                  }
                }
              }
              const native = nativeResult(result.result);
              if (native)
                return (
                  await validateToolImages(this.store, native, {
                    runId: input.runId,
                    taskId: String(toolApi.taskId),
                    toolName: tool.name,
                    source: tool.source,
                    arguments: argumentsValue as Record<string, unknown>,
                    cwd,
                  })
                ).result;
              return {
                output: [
                  { type: 'text', text: JSON.stringify(result.result ?? { error: result.error }) },
                ],
                ...(tool.structuredOutputSchema &&
                result.status === 'success' &&
                result.result !== undefined &&
                result.result !== null
                  ? { structuredOutput: result.result as any }
                  : {}),
                isError: result.status !== 'success',
              };
            }
          } finally {
            updateToolStatus(callId, false);
          }
        },
      });
    const gatewayTools = allDeclarativeTools
      .filter((tool) => !nativeTools.has(tool.name))
      .map((tool) => createGatewayTool(tool));
    const wrapNativeTool = (
      tool: RuntimeRunInput['tools'][number],
      original: ToolRegistration,
      worker?: WorkerIdentity,
    ): ToolRegistration => ({
      ...original,
      // Pi persists the execute checkpoint before invoking this wrapper. The wrapper must
      // therefore be recoverable even for unsafe tools, so a call that was still waiting for
      // approval can resume. The Gateway start/complete state machine is the exactly-once
      // guard and rejects replay once an unsafe call reached `running`.
      replay: 'safe',
      execute: async (argumentsValue, toolApi, context) => {
        const invocation = {
          runId: input.runId,
          callId: worker
            ? `${input.runId}:${worker.batchId}:${worker.workerId}:${worker.attempt}:${toolApi.taskId}`
            : `${input.runId}:${toolApi.taskId}`,
          ...(worker ? { worker } : {}),
          name: tool.name,
          arguments: argumentsValue as Record<string, unknown>,
        };
        const authorize = async () => {
          while (true) {
            await this.boundary(execution, context);
            let response: { status: string; result?: unknown; error?: string };
            try {
              response = await internalFetch(
                this.config.INTERNAL_API_URL,
                '/internal/tools/authorize',
                this.config.INTERNAL_SERVICE_TOKEN,
                invocation,
                context.abortSignal,
              );
            } catch (error) {
              if (
                context.abortSignal?.aborted ||
                (error instanceof Error && /HTTP (400|401|403|404)/.test(error.message))
              )
                throw error;
              await delay(1000, undefined, { signal: context.abortSignal });
              continue;
            }
            if (response.status === 'awaiting_approval') {
              updateToolStatus(invocation.callId, true);
              await delay(1000, undefined, { signal: context.abortSignal });
              continue;
            }
            updateToolStatus(invocation.callId, false);
            return response;
          }
        };
        try {
          const authorized = await authorize();
          const existing = nativeResult(authorized.result);
          if (existing) return existing;
          if (authorized.status !== 'ready')
            return resultAsError(authorized.error ?? `工具授权失败：${authorized.status}`);
          const started = await internalFetch<{
            status: string;
            alreadyStarted?: boolean;
            replaySafe?: boolean;
            result?: unknown;
            error?: string;
          }>(
            this.config.INTERNAL_API_URL,
            '/internal/tools/start',
            this.config.INTERNAL_SERVICE_TOKEN,
            invocation,
            context.abortSignal,
          );
          const startedResult = nativeResult(started.result);
          if (startedResult) return startedResult;
          if (started.status !== 'running')
            return resultAsError(started.error ?? `工具启动失败：${started.status}`);
          if (started.alreadyStarted && started.replaySafe !== true)
            return resultAsError(
              '该工具已经开始执行但尚未返回结果。为避免重复产生副作用，系统已阻止重放，请人工核对。',
            );
          try {
            const rawResult = await original.execute(
              argumentsValue as never,
              toolApi as never,
              context,
            );
            const enhancedRawResult =
              tool.name === CODEMODE_TOOL_NAME &&
              rawResult?.isError &&
              Array.isArray(rawResult.output)
                ? {
                    ...rawResult,
                    output: rawResult.output.map((part) =>
                      part && part.type === 'text' && typeof part.text === 'string'
                        ? { ...part, text: annotateCodemodeDeferredHint(part.text) }
                        : part,
                    ),
                  }
                : rawResult;
            const validation = await validateToolImages(this.store, enhancedRawResult, {
              runId: input.runId,
              taskId: String(toolApi.taskId),
              toolName: tool.name,
              source: tool.source,
              arguments: argumentsValue as Record<string, unknown>,
              cwd,
            });
            const result = validation.result;
            await internalFetch(
              this.config.INTERNAL_API_URL,
              '/internal/tools/complete',
              this.config.INTERNAL_SERVICE_TOKEN,
              {
                invocation,
                completion: {
                  status: result.isError ? 'failed' : 'success',
                  output: result.output,
                  structuredOutput: result.structuredOutput,
                  details: validation.rejected
                    ? {
                        officialResult: JSON.parse(JSON.stringify(rawResult)) as JsonObject,
                      }
                    : result.details,
                  diagnostics: result.diagnostics,
                  isError: result.isError,
                },
              },
            );
            return result;
          } catch (error) {
            const interrupted = Boolean(context.abortSignal?.aborted);
            const rawMessage = interrupted
              ? '宿主机工具执行已中断，结果需要人工核对'
              : errorMessage(error);
            const message =
              !interrupted && tool.name === CODEMODE_TOOL_NAME
                ? annotateCodemodeDeferredHint(rawMessage)
                : rawMessage;
            await internalFetch(
              this.config.INTERNAL_API_URL,
              '/internal/tools/complete',
              this.config.INTERNAL_SERVICE_TOKEN,
              {
                invocation,
                completion: {
                  status: interrupted ? 'interrupted' : 'failed',
                  output: [{ type: 'text', text: message }],
                  isError: true,
                  error: message,
                },
              },
            ).catch((completionError) =>
              this.reportExecution(execution, {
                kind: 'host_error',
                callback: 'env',
                error: completionError,
              } as Report),
            );
            const desiredOnErr = this.store.get(input.runId)?.desired;
            if (interrupted && !worker && desiredOnErr !== 'paused' && desiredOnErr !== 'cancelled')
              this.store.status(input.runId, 'failed', {
                error: '宿主机工具执行中断，结果不确定，请人工核对',
              });
            throw error;
          }
        } finally {
          updateToolStatus(invocation.callId, false);
        }
      },
    });
    const nativeWraps = input.tools
      .filter((tool) => nativeTools.has(tool.name))
      .map((tool) => wrapTool(nativeTools.get(tool.name)!, () => wrapNativeTool(tool, nativeTools.get(tool.name)!)));
    const promptSections = runtimePromptSections(input);
    let liveTaskProgress = input.taskProgress ?? null;
    const formatTaskProgressAnchor = () => {
      if (!liveTaskProgress || liveTaskProgress.steps.length === 0) return '';
      const statusMark: Record<string, string> = {
        done: '已完成',
        in_progress: '进行中',
        pending: '待执行',
        skipped: '已跳过',
        failed: '失败',
      };
      return [
        `任务：${liveTaskProgress.title}`,
        liveTaskProgress.goal ? `核心目标与约束：${liveTaskProgress.goal}` : '',
        '阶段进度与摘要：',
        ...liveTaskProgress.steps.map(
          (step, idx) =>
            `${idx + 1}. [${statusMark[step.status] ?? step.status}] ${step.title}${step.summary ? ` — ${step.summary}` : ''}`,
        ),
      ]
        .filter(Boolean)
        .join('\n');
    };
    const hostEnvHint = [
      `宿主机环境：OS=${process.platform} (${process.arch})，默认 Shell=${process.platform === 'win32' ? 'PowerShell/cmd' : process.env.SHELL || '/bin/sh'}。`,
      `当前会话工作目录（绝对路径）：${cwd}`,
      `- 交付产物目录：${path.join(cwd, 'output')}（仅放最终交付物）`,
      `- 项目共享资料目录：${path.join(cwd, 'project-assets')}（只读）`,
      `- 临时脚本与大响应：优先写入工作区 .tmp/（跨工具系统临时文件也可放 /tmp/），勿污染 output/。编写脚本时优先使用 Python 标准库（不要默认假设 PIL 等第三方库已安装），含括号/空格/特殊字符的 URL 或文件名请用单引号包裹或改用 Python 传参。`,
    ].join('\n');
    const pruneWatermarkKey = `context-prune-watermark:${input.sessionId}`;
    const savedPruneMeta = this.store.metadata(pruneWatermarkKey) as {
      watermark?: number;
      lastMessageCount?: number;
    } | null;
    let pruneWatermark =
      typeof savedPruneMeta?.watermark === 'number' && savedPruneMeta.watermark >= 0
        ? savedPruneMeta.watermark
        : 0;
    let pruneLastMessageCount =
      typeof savedPruneMeta?.lastMessageCount === 'number' ? savedPruneMeta.lastMessageCount : 0;
    const estimatedPromptSectionChars = promptSections.reduce(
      (sum, item) => sum + item.content.length + 24,
      (input.agentInstructions?.length ?? 0) + hostEnvHint.length,
    );
    const computeOverheadTokens = () => {
      const toolChars = input.tools.reduce(
        (sum, tool) =>
          sum +
          tool.name.length +
          tool.description.length +
          JSON.stringify(tool.parameters ?? {}).length,
        0,
      );
      return Math.ceil((estimatedPromptSectionChars + toolChars) / 3.5);
    };

    const extension = defineExtension({
      name: 'sentinelforge',
      tasks: [verify],
      sections: [
        ...promptSections.map((item) =>
          section(item.key, () => item.content, { tag: item.tagged }),
        ),
        section('runtime_host_env', () => hostEnvHint, { tag: true }),
        section('task_progress_anchor', formatTaskProgressAnchor, { tag: true }),
      ],
      tools: gatewayTools,
      wraps: nativeWraps,
      hooks: [
        compactionHook(
          input,
          (status) => this.store.event(input.runId, input.sessionId, 'context.compaction', { status }),
          () => liveTaskProgress,
          cwd,
        ),
        hook(GenerationTask, {
          beforeRequest: async (request, _api, context) => {
            const control = this.store.get(input.runId);
            if (control?.desired === 'paused') {
              this.store.status(input.runId, 'paused');
              execution.abort.abort();
              if (execution.root) {
                void execution.root.abort(BACKGROUND_CONTEXT, { background: true }).catch(() => undefined);
              }
              return;
            }
            await this.boundary(execution, context);

            // Reset frozen watermark if a compaction or reset shrank the conversation transcript
            if (
              request.messages.length < pruneWatermark ||
              request.messages.length + 2 < pruneLastMessageCount
            ) {
              pruneWatermark = 0;
            }
            pruneLastMessageCount = request.messages.length;

            const pruned = pruneContextMessages(request.messages, {
              contextWindow,
              overheadTokens: computeOverheadTokens(),
              watermark: pruneWatermark,
            });
            if (pruned.advanced || pruned.watermark !== pruneWatermark) {
              pruneWatermark = pruned.watermark;
              this.store.saveMetadata(pruneWatermarkKey, {
                watermark: pruneWatermark,
                lastMessageCount: request.messages.length,
              });
              if (pruned.advanced) {
                this.store.event(
                  input.runId,
                  input.sessionId,
                  'context.pruned',
                  {
                    prunedCount: pruned.prunedCount,
                    savedChars: pruned.savedChars,
                    watermark: pruned.watermark,
                    estimatedTokensBefore: pruned.estimatedTokensBefore,
                    estimatedTokensAfter: pruned.estimatedTokensAfter,
                  },
                  `${input.runId}:prune:${pruned.watermark}`,
                );
              }
            }
            if (pruned.prunedCount > 0) {
              return { messages: pruned.messages };
            }
          },
          afterRun: () => ({ tasks: [runEndTask(verify, { runId: input.runId })] }),
        }),
        hook(ToolTask, {
          beforeTool: async (call, api, context) => {
            const control = this.store.get(input.runId);
            if (control?.desired === 'paused') {
              this.store.status(input.runId, 'paused');
              execution.abort.abort();
              if (execution.root) {
                void execution.root.abort(BACKGROUND_CONTEXT, { background: true }).catch(() => undefined);
              }
              return {
                block: 'USER_PAUSED: 用户已主动暂停本次任务，请立即停止所有工具调用与输出。',
              };
            }
            if (control?.desired === 'cancelled' || execution.abort.signal.aborted) {
              return { block: 'USER_CANCELLED: 任务已取消。' };
            }
            void context;
            if (!enabledToolNames.has(call.name)) return { block: '工具未启用' };

            // Layer 3: Archive referenced raw evidence files into output/evidence/ before calling API gateway
            if (
              (call.name === 'save_finding' || call.name === 'update_finding') &&
              call.arguments &&
              typeof call.arguments === 'object' &&
              Array.isArray((call.arguments as Record<string, unknown>).evidenceFiles)
            ) {
              const rawFiles = ((call.arguments as Record<string, unknown>).evidenceFiles as unknown[])
                .map((item) => String(item ?? '').trim())
                .filter(Boolean);
              if (rawFiles.length > 0) {
                const archived = await archiveEvidenceFiles(rawFiles, cwd, String(api.taskId));
                return {
                  arguments: {
                    ...(call.arguments as Record<string, unknown>),
                    evidenceFiles: archived,
                  } as JsonObject,
                };
              }
            }
          },
          afterTool: async (call, result, api, context) => {
            void context;
            if (call.name === 'update_task_progress' && result && typeof result === 'object') {
              const agentResult = result as {
                details?: unknown;
                content?: Array<{ type?: string; text?: string }>;
                cleared?: boolean;
                taskProgress?: typeof liveTaskProgress;
              };
              let payload: { cleared?: boolean; taskProgress?: typeof liveTaskProgress } | null = null;
              if (agentResult.details && typeof agentResult.details === 'object') {
                payload = agentResult.details as { cleared?: boolean; taskProgress?: typeof liveTaskProgress };
              } else if ('cleared' in agentResult || 'taskProgress' in agentResult) {
                payload = agentResult;
              } else {
                const textPart = agentResult.content?.find((part) => typeof part?.text === 'string')?.text;
                if (textPart) {
                  try {
                    payload = JSON.parse(textPart) as { cleared?: boolean; taskProgress?: typeof liveTaskProgress };
                  } catch {
                    payload = null;
                  }
                }
              }
              if (payload?.cleared) {
                liveTaskProgress = null;
              } else if (payload?.taskProgress) {
                liveTaskProgress = payload.taskProgress;
              }
            }
            const validated = await validateToolImages(this.store, result, {
              runId: input.runId,
              taskId: String(api.taskId),
              toolName: call.name,
              source: toolSources.get(call.name) ?? 'builtin',
              arguments: call.arguments,
              cwd,
            });
            const spilled = await spilloverToolResult(validated.result, {
              cwd,
              toolName: call.name,
              callId: String(api.taskId),
              arguments: call.arguments,
            });
            return spilled.result;
          },
        }),
      ],
    });
    registry.install(extension);
    registry.install(codemodeExtension);
    const harness = await Harness.open(
      await openNodeSqliteStorage(
        path.join(this.config.dataDirectory, 'runtime', `${input.sessionId}.sqlite`),
      ),
      {
        models,
        registry,
        env: () =>
          new HostEnvironment(cwd, 600, {
            memoryLimitMb: input.toolMemoryLimitMb,
            pidsLimit: input.toolPidsLimit,
          }),
        onReport: (report) => this.reportExecution(execution, report),
        settings: {
          progress: { partialIntervalMs: 200, persistWithinMs: 500 },
          retry: buildHarnessRetryPolicy(input.maxRetries),
        },
      },
      BACKGROUND_CONTEXT,
    );
    execution.harness = harness;
    const root = await harness.root(BACKGROUND_CONTEXT);
    execution.root = root;
    const inspection = await harness.inspect(BACKGROUND_CONTEXT);
    const usageKey = `usage:${input.runId}`;
    let watch: Awaited<ReturnType<typeof root.watch>> | undefined;
    try {
      if (!this.store.metadata(usageKey))
        this.store.saveMetadata(usageKey, await harness.usage(BACKGROUND_CONTEXT));
      const blocked = inspection.tasks.filter((task) => task.state.kind === 'blocked');
      if (blocked.length) {
        for (const task of blocked) {
          const state = task.state as Extract<typeof task.state, { kind: 'blocked' }>;
          this.store.event(
            input.runId,
            input.sessionId,
            'run.blocked',
            {
              kind: 'task_outdated',
              taskType: task.record.kind,
              reason: state.reason,
              message: '持久任务定义缺失或无法迁移',
            },
            `${input.runId}:blocked:${task.record.id}:${state.reason}`,
          );
        }
        this.store.status(input.runId, 'failed', {
          error: '持久任务无法恢复，请检查 Runtime 任务定义或迁移记录',
        });
        return;
      }
      await this.boundary(execution);
      if (this.store.get(input.runId)?.desired === 'cancelled') return;
      const initial = await root.watch(BACKGROUND_CONTEXT);
      watch = initial;
      const previousEntryIds = new Set(initial.value.entries.map((entry) => entry.id));
      const unsafeTasks = inspection.tasks
        .map((task) => {
          const taskInput = task.record.input as {
            kind?: string;
            callId?: string;
            assistant?: string;
            call?: { name?: string; arguments?: unknown };
          };
          let name = taskInput.call?.name;
          let argumentsValue =
            taskInput.call?.arguments &&
            typeof taskInput.call.arguments === 'object' &&
            !Array.isArray(taskInput.call.arguments)
              ? taskInput.call.arguments as Record<string, unknown>
              : {};
          if (taskInput.kind === 'model' && taskInput.assistant && taskInput.callId) {
            const assistant = initial.value.entries.find(
              (entry) => String(entry.id) === taskInput.assistant,
            );
            const message = assistant?.model?.[0];
            const call = Array.isArray(message?.content)
              ? message.content.find(
                  (part) =>
                    part.type === 'toolCall' &&
                    part.id === taskInput.callId,
                )
              : undefined;
            if (call?.type === 'toolCall') {
              name = call.name;
              argumentsValue =
                call.arguments &&
                typeof call.arguments === 'object' &&
                !Array.isArray(call.arguments)
                  ? call.arguments as Record<string, unknown>
                  : {};
            } else {
              name = undefined;
            }
          }
          return name && uncertainToolNames.has(name)
            ? {
                task,
                name,
                arguments: argumentsValue,
                callId: `${input.runId}:${String(task.record.id)}`,
              }
            : undefined;
        })
        .filter((value): value is NonNullable<typeof value> => Boolean(value));
      if (unsafeTasks.length) {
        const interrupted: typeof unsafeTasks = [];
        for (const pending of unsafeTasks) {
          let authorization:
            | { callStatus?: string; created?: boolean }
            | undefined;
          try {
            authorization = await internalFetch(
              this.config.INTERNAL_API_URL,
              '/internal/tools/authorize',
              this.config.INTERNAL_SERVICE_TOKEN,
              {
                runId: input.runId,
                callId: pending.callId,
                name: pending.name,
                arguments: pending.arguments,
              },
              AbortSignal.timeout(10000),
            );
          } catch {
            authorization = undefined;
          }
          const mayHaveStarted =
            authorization?.callStatus === 'running';
          if (!mayHaveStarted) continue;
          await harness.abortTask(pending.task.record.id, BACKGROUND_CONTEXT);
          interrupted.push(pending);
        }
        if (interrupted.length) {
          await root.abort(BACKGROUND_CONTEXT, { background: true }).catch(() => undefined);
          this.store.event(input.runId, input.sessionId, 'run.interrupted', {
            kind: 'task_interrupted',
            taskType: 'pi.tool',
            reason: 'unsafe_replay',
            message: `检测到 ${interrupted.map((item) => item.name).join(', ')} 的旧版可重放任务，已阻止自动执行`,
          }, `${input.runId}:unsafe-tools:${interrupted.map((item) => item.task.record.id).join(',')}`);
          this.store.status(input.runId, 'failed', {
            error: '检测到可能已产生副作用的中断任务，结果需要人工核对',
          });
          return;
        }
      }
      // Existing transcript entries belong to previous runs. Recovery entry IDs are globally deduplicated by the store.
      initial.start(async (call) => {
        if (call.kind !== 'value') return;
        this.publishView(execution, {
          ...call.value,
          entries: call.value.entries.filter((entry) => !previousEntryIds.has(entry.id)),
        });
      });
      this.store.status(input.runId, 'running');
      if (this.store.get(input.runId)!.step === 0) {
        const handoff = input.handoff;
        if (handoff)
          await root.reset(`会话交接摘要\n${handoff}`, BACKGROUND_CONTEXT);
        const resolvedThinkingLevel = resolveEffectiveThinkingLevel(input, input.thinkingLevel);
        const estimatedOverheadTokens = computeOverheadTokens();
        const availableForMessages = Math.max(8192, contextWindow - estimatedOverheadTokens);
        const reserveTokens = Math.max(4096, Math.min(16384, Math.floor(availableForMessages / 4)));
        const keepRecentTokens = Math.max(4096, Math.min(20000, Math.floor(availableForMessages / 3)));
        const backgroundTokens = Math.max(6144, Math.min(32768, Math.floor(availableForMessages / 4)));
        await root.configure(
          {
            model: input.model,
            maxTurns: input.maxSteps,
            ...(resolvedThinkingLevel !== undefined
              ? { thinkingLevel: resolvedThinkingLevel }
              : {}),
            compaction: {
              enabled: true,
              reserveTokens,
              keepRecentTokens,
              backgroundTokens,
            },
            instructions: input.agentInstructions || undefined,
            cwd,
            tools: input.tools.map((tool) =>
              nativeTools.get(tool.name) ??
              gatewayTools.find((registered) => registered.name === tool.name)!,
            ),
          },
          BACKGROUND_CONTEXT,
        );
        const resumeMetaKey = `resume:${input.runId}`;
        const savedResumeMeta = this.store.metadata(resumeMetaKey) as { attempt?: number } | null;
        let resumeAttempt = typeof savedResumeMeta?.attempt === 'number' ? savedResumeMeta.attempt : 0;
        let completed = false;
        let wrapupRan = false;

        for (let loop = 0; loop < 10; loop += 1) {
          const submitInput =
            resumeAttempt === 0
              ? {
                  type: 'input' as const,
                  content: [
                    { type: 'text' as const, text: input.content } satisfies TextContent,
                    ...input.images.map((image) => ({
                      type: 'image' as const,
                      data: image.data,
                      mimeType: image.contentType,
                    } satisfies ImageContent)),
                  ],
                  // Preserve the existing durable request ID for ordinary runs recovering after upgrade.
                  requestId: `${input.runId}:step:0`,
                  whenBusy: 'reject' as const,
                }
              : {
                  type: 'input' as const,
                  content: [
                    {
                      type: 'text' as const,
                      text: '用户已恢复本次任务。请基于当前会话已完成的上下文、工具结果和任务进度锚点，直接继续完成剩余未完成的阶段，不要重复执行已经完成的写入操作。',
                    } satisfies TextContent,
                  ],
                  requestId: `${input.runId}:resume:${resumeAttempt}`,
                  whenBusy: 'reject' as const,
                };

          let submission;
          try {
            submission = await root.submit(submitInput, BACKGROUND_CONTEXT);
          } catch (submitError) {
            const isBusy =
              submitError instanceof Error &&
              /busy|active|in progress|submission/i.test(submitError.message);
            if (!isBusy) throw submitError;
            console.warn(
              '[runtime] clearing stale durable submission before retrying submit',
              { runId: input.runId, sessionId: input.sessionId, reason: submitError.message },
            );
            await root.abort(BACKGROUND_CONTEXT, { background: true }).catch(() => undefined);
            await root.waitForIdle(withAbortSignal(execution.abort.signal, BACKGROUND_CONTEXT));
            submission = await root.submit(submitInput, BACKGROUND_CONTEXT);
          }
          const result = await submission.wait(
            withAbortSignal(execution.abort.signal, BACKGROUND_CONTEXT),
          );
          await root.waitForIdle(withAbortSignal(execution.abort.signal, BACKGROUND_CONTEXT));
          if (this.store.get(input.runId)?.desired === 'paused') {
            this.store.status(input.runId, 'paused');
            return;
          }
          if (
            result.status === 'unanswered' &&
            'reason' in result &&
            result.reason === 'aborted' &&
            this.store.get(input.runId)?.desired === 'running'
          ) {
            resumeAttempt += 1;
            this.store.saveMetadata(resumeMetaKey, { attempt: resumeAttempt });
            continue;
          }
          if (result.status !== 'done' || result.type !== 'input') {
            const reason = 'reason' in result ? String(result.reason) : 'unknown';
            if (
              !wrapupRan &&
              input.wrapupMaxTurns > 0 &&
              input.wrapupPrompt.trim() &&
              /max.?turn|turn.?limit/i.test(reason)
            ) {
              wrapupRan = true;
              await root.configure({ maxTurns: input.wrapupMaxTurns }, BACKGROUND_CONTEXT);
              const wrapupSubmission = await root.submit(
                {
                  type: 'input' as const,
                  content: [{ type: 'text' as const, text: input.wrapupPrompt } satisfies TextContent],
                  requestId: `${input.runId}:wrapup`,
                  whenBusy: 'reject' as const,
                },
                BACKGROUND_CONTEXT,
              );
              const wrapupResult = await wrapupSubmission.wait(
                withAbortSignal(execution.abort.signal, BACKGROUND_CONTEXT),
              );
              await root.waitForIdle(withAbortSignal(execution.abort.signal, BACKGROUND_CONTEXT));
              if (wrapupResult.status === 'done' && wrapupResult.type === 'input') {
                const entry = await root.commit(
                  (tx) => tx.entry(AssistantEntry, wrapupResult.answer),
                  BACKGROUND_CONTEXT,
                );
                if (entry) this.publishEntry(input.runId, input.sessionId, entry);
                const output = textContent(entry?.model?.[0]?.content);
                const reasoning = thinkingContent(entry?.model?.[0]?.content);
                this.store.event(input.runId, input.sessionId, 'assistant.snapshot', {
                  content: output,
                  reasoning,
                  partial: false,
                });
                this.store.step(input.runId, 1);
                completed = true;
                break;
              }
            }
            const rawDetail =
              ('error' in result && result.error ? errorMessage(result.error) : '') ||
              this.lastModelErrors.get(input.runId) ||
              '';
            const cleanDetail = rawDetail.trim().slice(0, 320);
            throw new Error(
              cleanDetail
                ? `Agent 未完成任务（${reason}）：${cleanDetail}`
                : `Agent 未完成任务（${reason}）`,
            );
          }
          const entry = await root.commit((tx) => tx.entry(AssistantEntry, result.answer), BACKGROUND_CONTEXT);
          if (entry) this.publishEntry(input.runId, input.sessionId, entry);
          const output = textContent(entry?.model?.[0]?.content);
          const reasoning = thinkingContent(entry?.model?.[0]?.content);
          this.store.event(input.runId, input.sessionId, 'assistant.snapshot', {
            content: output,
            reasoning,
            partial: false,
          });
          this.store.step(input.runId, 1);
          completed = true;
          break;
        }
        if (!completed) {
          throw new Error('Agent 多次续跑仍未完成任务');
        }
      }
      await this.boundary(execution);
      const verification = (await harness.snapshot(ConversationState, root.id, BACKGROUND_CONTEXT))?.verification;
      if (verification?.runId === input.runId && verification.status === 'unavailable')
        this.store.event(input.runId, input.sessionId, 'run.verification', { status: 'unavailable' }, `${input.runId}:verification-unavailable`);
      const usage = await harness.usage(BACKGROUND_CONTEXT);
      this.store.event(input.runId, input.sessionId, 'run.usage', {
        usage: usageDifference(usage, this.store.metadata(usageKey)),
      });
      this.store.status(input.runId, 'success');
    } catch (error) {
      if (error instanceof PauseReleased) return;
      if (this.closing) return;
      if (this.store.get(input.runId)?.desired === 'paused') {
        this.store.status(input.runId, 'paused');
        return;
      }
      if (this.store.get(input.runId)?.desired === 'cancelled')
        this.store.status(input.runId, 'cancelled');
      else if (this.store.get(input.runId)?.status === 'failed') {
        /* onReport or a native-tool interruption already recorded the user-facing failure. */
      }
      else {
        console.error('[runtime] run execution failed', {
          runId: input.runId,
          sessionId: input.sessionId,
          error,
        });
        const detail =
          error instanceof Error && error.message.trim()
            ? error.message.trim().slice(0, 240)
            : '';
        const message =
          error instanceof Error && error.message.startsWith('Agent 未完成')
            ? error.message
            : detail
              ? `模型或工具执行失败：${detail}`
              : '模型或工具执行失败，请检查服务商和运行事件';
        this.store.status(input.runId, 'failed', { error: message });
      }
    } finally {
      this.lastModelErrors.delete(input.runId);
      this.activeRetryKeys.delete(input.runId);
      await watch?.stop();
      await harness.close(BACKGROUND_CONTEXT);
      await codemodeSandbox.close();
    }
  }
  async close() {
    // Close interrupts work without cancelling durable submissions, which are resumed after restart.
    this.closing = true;
    for (const execution of this.active.values()) execution.abort.abort();
    for (const execution of this.active.values())
      await execution.harness?.close(BACKGROUND_CONTEXT);
    await Promise.allSettled([...this.active.values()].map((execution) => execution.promise));
    await this.browsers.closeAll();
  }
}
