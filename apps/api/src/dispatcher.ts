import type { FastifyBaseLogger } from 'fastify';
import { archiveOutputs, outputBaseline } from './workspace-artifacts.js';
import { and, asc, desc, eq, inArray, lte, ne, notInArray, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
  approvals,
  auditLogs,
  commands,
  conversations,
  messages,
  projectFacts,
  projects,
  providers,
  resources,
  runEvents,
  runs,
  settings,
  toolCalls,
  user,
} from '@sentinelforge/database/schema';
import {
  runtimeSettingsDefaults,
  runtimeSettingsSchema,
  type RuntimeEvent,
} from '@sentinelforge/contracts';
import { decryptSecret } from '@sentinelforge/shared/crypto';
import { internalFetch } from '@sentinelforge/shared/internal';
import { setTimeout as delay } from 'node:timers/promises';
import type { Services } from './context.js';
import { generateConversationTitle } from './modules/providers.js';
import { runtimeInput } from './modules/runs.js';
import { ToolGateway } from './tools/gateway.js';
import { runProjectGraphCompaction } from './graph-compactor.js';

const terminal = ['success', 'failed', 'cancelled'];
const slotHoldingStatuses = new Set([
  'queued',
  'running',
  'awaiting_approval',
  'pausing',
  'cancelling',
]);
export class Dispatcher {
  private timer?: ReturnType<typeof setInterval>;
  private busy = false;
  private stopping = false;
  private bootId = '';
  private manual = new Map<string, Promise<void>>();
  private manualControllers = new Map<string, AbortController>();
  private autoTitleInFlight = new Set<string>();
  private controller = new AbortController();
  private gateway: ToolGateway;
  private lastSuccessfulTickAt: string | null = null;
  private lastError: {
    operation: string;
    message: string;
    at: string;
    runId?: string;
    callId?: string;
    commandId?: string;
    attempts?: number;
  } | null = null;
  private consecutiveFailures = 0;
  private lastLoggedFailure = { key: '', at: 0 };

  diagnostics() {
    return {
      busy: this.busy,
      stopping: this.stopping,
      lastSuccessfulTickAt: this.lastSuccessfulTickAt,
      lastError: this.lastError,
      consecutiveFailures: this.consecutiveFailures,
      manualInFlight: this.manual.size,
    };
  }

  private recordFailure(
    operation: string,
    error: unknown,
    context: {
      runId?: string;
      callId?: string;
      commandId?: string;
      attempts?: number;
      conversationId?: string;
    } = {},
  ) {
    const raw = error instanceof Error ? error.message : String(error);
    const message = /SELECT |INSERT |UPDATE |DELETE |password|secret|token|postgres(ql)?:/i.test(
      raw,
    )
      ? '内部操作失败，请结合关联标识排查'
      : raw.replace(/https?:\/\/\S+/g, '[url]').slice(0, 400);
    this.lastError = { operation, message, at: new Date().toISOString(), ...context };
    const key = JSON.stringify({ operation, message, ...context });
    if (key !== this.lastLoggedFailure.key || Date.now() - this.lastLoggedFailure.at > 30_000) {
      this.logger?.warn(
        { component: 'dispatcher', operation, error: message, ...context },
        'Dispatcher operation failed',
      );
      this.lastLoggedFailure = { key, at: Date.now() };
    }
  }

  constructor(
    readonly services: Services,
    private readonly logger?: Pick<FastifyBaseLogger, 'warn'>,
  ) {
    this.gateway = new ToolGateway(services);
  }
  start() {
    this.timer = setInterval(() => void this.tick(), 500);
    this.timer.unref();
    void this.tick();
  }
  async stop() {
    this.stopping = true;
    this.controller.abort();
    clearInterval(this.timer);
    for (const controller of this.manualControllers.values()) controller.abort();
    while (this.busy) await new Promise((resolve) => setTimeout(resolve, 25));
    await Promise.allSettled([...this.manual.values()]);
  }
  async cancelManual(runId: string) {
    this.manualControllers.get(runId)?.abort();
    await this.manual.get(runId);
    const { db, config } = this.services;
    const [record] = await db.select().from(runs).where(eq(runs.id, runId));
    if (!record?.snapshot.manual) return;
    const tools = record.snapshot.tools as Array<typeof resources.$inferSelect>;
    const calls = await db.select().from(toolCalls).where(eq(toolCalls.runId, runId));
    for (const call of calls.filter((call) => ['running', 'cancelled'].includes(call.status))) {
      const tool = tools.find((tool) => tool.name === call.name);
      if (
        !tool ||
        !(
          tool.config.adapter === 'cli' ||
          tool.config.adapter === 'native' ||
          ['python', 'nmap', 'nuclei'].includes(String(tool.config.executor))
        )
      )
        continue;
      const response = await fetch(
        new URL(
          tool.config.adapter === 'native'
            ? `/internal/native-tools/${encodeURIComponent(call.id)}/cancel`
            : `/internal/jobs/${encodeURIComponent(call.id)}/cancel`,
          config.RUNTIME_URL,
        ),
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.INTERNAL_SERVICE_TOKEN}` },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok && response.status !== 404) throw new Error('Host job cancellation failed');
      await response.body?.cancel();
    }
    await this.services.db.transaction(async (transaction) => {
      await transaction
        .update(runs)
        .set({
          status: 'cancelled',
          error: '工具测试已取消',
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(runs.id, runId),
            inArray(runs.status, ['running', 'awaiting_approval', 'cancelling']),
          ),
        );
      await transaction
        .update(toolCalls)
        .set({ status: 'cancelled', error: '工具测试已取消', updatedAt: new Date() })
        .where(
          and(
            eq(toolCalls.runId, runId),
            inArray(toolCalls.status, ['pending', 'running', 'awaiting_approval']),
          ),
        );
    });
  }

  async executeManualCall(
    run: typeof runs.$inferSelect,
    call: typeof toolCalls.$inferSelect,
    signal: AbortSignal = this.controller.signal,
  ): Promise<{ status: string; result?: unknown; error?: string }> {
    if (['cancelling', 'cancelled'].includes(run.status))
      return { status: 'cancelled', error: run.error ?? '工具测试已取消' };
    if (['success', 'failed', 'cancelled', 'interrupted'].includes(call.status))
      return {
        status: call.status,
        result: call.result ?? undefined,
        error: call.error ?? undefined,
      };
    const tools = run.snapshot.tools as Array<typeof resources.$inferSelect>;
    const registered = tools.find((tool) => tool.name === call.name);
    if (!registered) return { status: 'failed', error: '工具已从任务快照中移除' };
    const configuration = registered.config as {
      adapter?: unknown;
      executor?: unknown;
    };
    const invocation = {
      runId: run.id,
      callId: call.id,
      name: call.name,
      arguments: call.arguments,
    };
    if (configuration.adapter === 'native') {
      const authorized = await this.gateway.authorize(invocation);
      if (authorized.status !== 'ready')
        return {
          status: authorized.status,
          result: authorized.result,
          error: authorized.error,
        };
      const launched = await this.request<{ status: string; error?: string }>(
        '/internal/native-tools/test',
        {
          runId: run.id,
          sessionId: run.conversationId,
          callId: call.id,
          name: call.name,
          arguments: call.arguments,
        },
      );
      if (!['running', 'success', 'failed', 'cancelled', 'interrupted'].includes(launched.status))
        return { status: launched.status, error: launched.error };
      const timeoutMs = 60_000;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const [current] = await this.services.db
          .select()
          .from(toolCalls)
          .where(eq(toolCalls.id, call.id));
        if (current && ['success', 'failed', 'cancelled', 'interrupted'].includes(current.status))
          return {
            status: current.status,
            result: current.result ?? undefined,
            error: current.error ?? undefined,
          };
        const [currentRun] = await this.services.db
          .select({ status: runs.status, error: runs.error })
          .from(runs)
          .where(eq(runs.id, run.id));
        if (currentRun && ['cancelling', 'cancelled'].includes(currentRun.status))
          return { status: 'cancelled', error: currentRun.error ?? '工具测试已取消' };
        await delay(200, undefined, { signal });
      }
      return { status: 'running', error: '工具仍在执行，请稍后继续查询' };
    }
    return this.gateway.execute(invocation, signal);
  }
  private request<T>(route: string, body?: unknown) {
    return internalFetch<T>(
      this.services.config.RUNTIME_URL,
      route,
      this.services.config.INTERNAL_SERVICE_TOKEN,
      body,
    );
  }

  private async projectEvents(events: RuntimeEvent[], instanceId: string) {
    const { db } = this.services;
    const autoTitleCandidates: Array<{
      runId: string;
      conversationId: string;
      providerId: string | null;
      modelId: string | null;
      userMessage: string;
    }> = [];
    for (const event of events)
      await db.transaction(async (transaction) => {
        const [record] = await transaction.select().from(runs).where(eq(runs.id, event.runId));
        if (record) {
          const inserted = await transaction
            .insert(runEvents)
            .values({
              eventId: event.id,
              runId: record.id,
              conversationId: record.conversationId,
              type: event.type,
              data: event.data,
              createdAt: new Date(event.createdAt),
            })
            .onConflictDoNothing()
            .returning({ id: runEvents.seq });
          if (inserted.length) {
            if (event.type === 'run.status' && typeof event.data.status === 'string') {
              const status = event.data.status;
              const [control] = await transaction
                .select({ action: commands.action })
                .from(commands)
                .where(
                  and(
                    eq(commands.runId, record.id),
                    inArray(commands.action, ['pause', 'resume', 'cancel']),
                  ),
                )
                .orderBy(desc(commands.createdAt), desc(commands.id))
                .limit(1);
              const superseded =
                (control?.action === 'pause' &&
                  ['queued', 'running', 'awaiting_approval'].includes(status)) ||
                (control?.action === 'resume' && ['pausing', 'paused'].includes(status)) ||
                (control?.action === 'cancel' && !terminal.includes(status));
              if (!terminal.includes(record.status) && !superseded) {
                await transaction
                  .update(runs)
                  .set({
                    status,
                    updatedAt: new Date(),
                    ...(terminal.includes(status) ? { completedAt: new Date() } : {}),
                    ...(typeof event.data.error === 'string' ? { error: event.data.error } : {}),
                  })
                  .where(eq(runs.id, record.id));
                if (terminal.includes(status)) {
                  const finalToolStatus = status === 'cancelled' ? 'cancelled' : 'interrupted';
                  const finalToolError =
                    status === 'cancelled'
                      ? '任务已取消'
                      : '任务已结束，但工具调用没有返回确定结果，请人工核对';
                  await transaction
                    .update(toolCalls)
                    .set({
                      status: finalToolStatus,
                      error: finalToolError,
                      updatedAt: new Date(),
                    })
                    .where(
                      and(
                        eq(toolCalls.runId, record.id),
                        inArray(toolCalls.status, ['pending', 'running', 'awaiting_approval']),
                      ),
                    );
                  await transaction
                    .update(approvals)
                    .set({ status: 'expired' })
                    .where(and(eq(approvals.runId, record.id), eq(approvals.status, 'pending')));
                }
                await transaction
                  .update(conversations)
                  .set({ updatedAt: new Date() })
                  .where(eq(conversations.id, record.conversationId));
                if (
                  status === 'success' &&
                  !record.snapshot.manual &&
                  !record.snapshot.templateOptimization
                ) {
                  autoTitleCandidates.push({
                    runId: record.id,
                    conversationId: record.conversationId,
                    providerId: record.providerId,
                    modelId: record.modelId,
                    userMessage: record.content,
                  });
                }
              }
            }
            if (
              [
                'run.blocked',
                'run.interrupted',
                'runtime.extension_error',
                'runtime.storage_failed',
              ].includes(event.type)
            ) {
              const detail =
                typeof event.data.message === 'string'
                  ? event.data.message
                  : typeof event.data.reason === 'string'
                    ? event.data.reason
                    : '执行过程发生异常';
              const prefix =
                event.type === 'run.blocked'
                  ? '任务无法恢复'
                  : event.type === 'run.interrupted'
                    ? '任务执行中断'
                    : event.type === 'runtime.storage_failed'
                      ? 'Runtime 存储失败'
                      : 'Runtime 扩展异常';
              await transaction
                .update(runs)
                .set({
                  error: `${prefix}：${detail}`.slice(0, 2000),
                  updatedAt: new Date(),
                  ...(event.type === 'runtime.extension_error' || terminal.includes(record.status)
                    ? {}
                    : {
                        status: 'failed',
                        completedAt: new Date(),
                      }),
                })
                .where(eq(runs.id, record.id));
            }
            if (event.type === 'assistant.snapshot' && typeof event.data.content === 'string')
              await transaction
                .update(runs)
                .set({ output: event.data.content, updatedAt: new Date() })
                .where(eq(runs.id, record.id));
            if (event.type === 'message.committed') {
              const messageId = createHash('sha256')
                .update(`${record.conversationId}:${String(event.data.entryId)}`)
                .digest('hex');
              const content = String(event.data.content ?? '');
              const reasoning =
                typeof event.data.reasoning === 'string' ? event.data.reasoning : '';
              if (content || reasoning)
                await transaction
                  .insert(messages)
                  .values({
                    id: messageId,
                    conversationId: record.conversationId,
                    runId: record.id,
                    role: event.data.role === 'toolResult' ? 'tool' : 'assistant',
                    content,
                    reasoning: reasoning || null,
                    createdAt: new Date(event.createdAt),
                  })
                  .onConflictDoNothing();
            }
            if (event.type === 'run.usage') {
              const usage = event.data.usage as {
                models?: Record<string, { input?: number; output?: number }>;
              };
              await transaction.update(runs).set({ usage }).where(eq(runs.id, record.id));
            }
          }
        }
        await transaction
          .insert(settings)
          .values({ id: 'runtime-cursor', value: { seq: event.seq, instanceId } })
          .onConflictDoUpdate({
            target: settings.id,
            set: { value: { seq: event.seq, instanceId }, updatedAt: new Date() },
          });
      });
    for (const candidate of autoTitleCandidates) {
      void this.maybeAutoTitleConversation(candidate);
      void this.maybeAutoCompactProjectGraph(candidate.conversationId);
    }
  }

  private graphCompactionInFlight = new Set<string>();

  private async maybeAutoCompactProjectGraph(conversationId: string) {
    const { db } = this.services;
    try {
      const [conv] = await db
        .select({ projectId: conversations.projectId })
        .from(conversations)
        .where(eq(conversations.id, conversationId));
      if (!conv?.projectId) return;
      if (this.graphCompactionInFlight.has(conv.projectId)) return;
      this.graphCompactionInFlight.add(conv.projectId);
      try {
        const [countRow] = await db
          .select({ total: sql<number>`count(*)::int` })
          .from(projectFacts)
          .where(
            and(eq(projectFacts.project_id, conv.projectId), eq(projectFacts.status, 'active')),
          );
        if ((countRow?.total ?? 0) > 25) {
          await runProjectGraphCompaction(db, conv.projectId);
        }
      } finally {
        this.graphCompactionInFlight.delete(conv.projectId);
      }
    } catch (error) {
      this.recordFailure('graph.compact', error, { conversationId });
    }
  }

  private async maybeAutoTitleConversation(candidate: {
    runId: string;
    conversationId: string;
    providerId: string | null;
    modelId: string | null;
    userMessage: string;
  }) {
    const { db, config } = this.services;
    if (this.autoTitleInFlight.has(candidate.conversationId)) return;
    this.autoTitleInFlight.add(candidate.conversationId);
    try {
      // 1. Check feature toggle in runtime settings
      const [platformSetting] = await db.select().from(settings).where(eq(settings.id, 'platform'));
      const parsedSettings = runtimeSettingsSchema
        .strip()
        .parse({
          ...runtimeSettingsDefaults,
          ...(platformSetting?.value as Record<string, unknown> | undefined),
        });
      if (!parsedSettings.enableAutoTitle) return;

      // 2. Ensure auto-title has not already run for this conversation
      const autoTitleEventId = `${candidate.conversationId}:auto-title`;
      const [existingEvent] = await db
        .select({ seq: runEvents.seq })
        .from(runEvents)
        .where(eq(runEvents.eventId, autoTitleEventId))
        .limit(1);
      if (existingEvent) return;

      // 3. Only trigger on the very first run of this conversation
      const [runCountRow] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(runs)
        .where(eq(runs.conversationId, candidate.conversationId));
      if (!runCountRow || runCountRow.total !== 1) return;

      // 4. Respect manual renames
      const [manualRenameLog] = await db
        .select({ id: auditLogs.id })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.action, 'session.update'),
            eq(auditLogs.resourceId, candidate.conversationId),
            sql`coalesce((${auditLogs.metadata}->>'titleChanged')::boolean, false) = true`,
          ),
        )
        .limit(1);
      if (manualRenameLog) return;

      // 5. Load conversation, provider, project, and assistant reply
      const [conversation] = await db
        .select()
        .from(conversations)
        .where(eq(conversations.id, candidate.conversationId))
        .limit(1);
      if (!conversation) return;
      const initialTitle = conversation.title;

      if (!candidate.providerId || !candidate.modelId) return;
      const [provider] = await db
        .select()
        .from(providers)
        .where(eq(providers.id, candidate.providerId))
        .limit(1);
      if (!provider || !provider.enabled || !provider.encryptedKey) return;

      let projectName: string | null = null;
      if (conversation.projectId) {
        const [proj] = await db
          .select({ name: projects.name })
          .from(projects)
          .where(eq(projects.id, conversation.projectId))
          .limit(1);
        projectName = proj?.name ?? null;
      }

      const [runRow] = await db
        .select({ output: runs.output })
        .from(runs)
        .where(eq(runs.id, candidate.runId))
        .limit(1);
      const assistantReply = runRow?.output || '';

      const apiKey = decryptSecret(provider.encryptedKey, config.ENCRYPTION_KEY);
      const generatedTitle = await generateConversationTitle(
        provider,
        apiKey,
        candidate.modelId,
        {
          userMessage: candidate.userMessage,
          assistantReply,
          projectName,
          sessionId: candidate.conversationId,
        },
        Math.min(parsedSettings.inferenceTimeout * 1000, 25000),
      );
      if (!generatedTitle || generatedTitle === initialTitle) return;

      // 6. Optimistic CAS update so in-flight manual renames are never overwritten
      const updated = await db
        .update(conversations)
        .set({ title: generatedTitle, updatedAt: new Date() })
        .where(
          and(
            eq(conversations.id, candidate.conversationId),
            eq(conversations.title, initialTitle),
          ),
        )
        .returning({ id: conversations.id });
      if (!updated.length) return;

      // 7. Broadcast real-time SSE update to connected clients
      await db
        .insert(runEvents)
        .values({
          eventId: autoTitleEventId,
          runId: candidate.runId,
          conversationId: candidate.conversationId,
          type: 'session.title_updated',
          data: { title: generatedTitle },
        })
        .onConflictDoNothing();
    } catch (error) {
      this.recordFailure('conversation.title', error, {
        runId: candidate.runId,
        conversationId: candidate.conversationId,
      });
    } finally {
      this.autoTitleInFlight.delete(candidate.conversationId);
    }
  }

  async tick() {
    if (this.busy || this.stopping) return;
    this.busy = true;
    const { db } = this.services;
    try {
      const manual = await db
        .select()
        .from(runs)
        .where(inArray(runs.status, ['running', 'awaiting_approval', 'cancelling']));
      for (const run of manual.filter((record) => record.snapshot.manual)) {
        if (run.status === 'cancelling') {
          await this.cancelManual(run.id);
          continue;
        }
        if (this.manual.has(run.id)) continue;
        const [call] = await db.select().from(toolCalls).where(eq(toolCalls.runId, run.id));
        if (!call) continue;
        const controller = new AbortController();
        this.manualControllers.set(run.id, controller);
        const promise = this.executeManualCall(run, call, controller.signal)
          .then(async (result) => {
            if (['success', 'failed', 'interrupted', 'cancelled'].includes(result.status))
              await db
                .update(runs)
                .set({
                  status:
                    result.status === 'success'
                      ? 'success'
                      : result.status === 'cancelled'
                        ? 'cancelled'
                        : 'failed',
                  output: JSON.stringify(result.result ?? {}),
                  error: result.error ?? null,
                  completedAt: new Date(),
                })
                .where(
                  and(eq(runs.id, run.id), inArray(runs.status, ['running', 'awaiting_approval'])),
                );
          })
          .catch((error) =>
            this.recordFailure('manual.execute', error, { runId: run.id, callId: call.id }),
          )
          .finally(() => {
            this.manual.delete(run.id);
            this.manualControllers.delete(run.id);
          });
        this.manual.set(run.id, promise);
      }
      const health = await this.request<{ bootId: string; instanceId: string }>('/health/ready');
      const [stored] = await db.select().from(settings).where(eq(settings.id, 'runtime-cursor'));
      const cursor =
        stored?.value.instanceId === health.instanceId ? Number(stored.value.seq ?? 0) : 0;
      const batch = await this.request<{ instanceId: string; events: RuntimeEvent[] }>(
        `/internal/events?after=${cursor}`,
      );
      await this.projectEvents(batch.events, batch.instanceId);
      if (this.bootId !== health.bootId) {
        const recovering = await db
          .select()
          .from(runs)
          .where(inArray(runs.status, ['running', 'awaiting_approval', 'pausing', 'cancelling']))
          .orderBy(runs.createdAt);
        for (const record of recovering.filter((record) => !record.snapshot.manual)) {
          try {
            await this.request('/internal/runs/start', await runtimeInput(record, this.services));
          } catch (error) {
            this.recordFailure('run.recover', error, { runId: record.id });
          }
        }
        this.bootId = health.bootId;
      }
      const archives = await db
        .select({ command: commands, run: runs })
        .from(commands)
        .innerJoin(runs, eq(commands.runId, runs.id))
        .where(
          and(
            eq(commands.action, 'archive_outputs'),
            ne(commands.status, 'done'),
            lte(commands.availableAt, new Date()),
            inArray(runs.status, terminal),
          ),
        )
        .orderBy(commands.createdAt);
      for (const { command, run } of archives) {
        try {
          await archiveOutputs(this.services, run);
          await db.update(commands).set({ status: 'done' }).where(eq(commands.id, command.id));
        } catch (error) {
          this.recordFailure('outputs.archive', error, {
            runId: run.id,
            commandId: command.id,
            attempts: command.attempts + 1,
          });
          await db
            .update(commands)
            .set({
              attempts: sql`${commands.attempts} + 1`,
              availableAt: new Date(Date.now() + 10000),
            })
            .where(eq(commands.id, command.id));
        }
      }
      const pending = await db
        .select()
        .from(commands)
        .where(and(ne(commands.status, 'done'), ne(commands.action, 'archive_outputs')))
        .orderBy(commands.createdAt)
        .limit(50);
      const active = await db
        .select()
        .from(runs)
        .where(notInArray(runs.status, terminal))
        .orderBy(runs.createdAt, runs.id);
      for (const command of pending) {
        // Deliver a run's commands in order, including when an earlier command is retrying.
        if (
          pending.find((item) => item.runId === command.runId)?.id !== command.id ||
          command.availableAt.getTime() > Date.now()
        )
          continue;
        const record =
          active.find((record) => record.id === command.runId) ??
          (await db.select().from(runs).where(eq(runs.id, command.runId)))[0];
        if (!record || terminal.includes(record.status)) {
          await db.update(commands).set({ status: 'done' }).where(eq(commands.id, command.id));
          continue;
        }
        const requiresExecutionSlot = ['start', 'resume'].includes(command.action);
        const competingRun = active.find(
          (item) =>
            item.conversationId === record.conversationId &&
            item.id !== record.id &&
            slotHoldingStatuses.has(item.status),
        );
        if (requiresExecutionSlot && competingRun) continue;
        const claimed = await db
          .update(commands)
          .set({
            status: 'delivering',
            availableAt: new Date(Date.now() + 15000),
            attempts: sql`${commands.attempts} + 1`,
          })
          .where(
            and(
              eq(commands.id, command.id),
              lte(commands.availableAt, new Date()),
              ne(commands.status, 'done'),
            ),
          )
          .returning();
        if (!claimed.length) continue;
        try {
          const [owner] = await db
            .select({ banned: user.banned })
            .from(user)
            .where(eq(user.id, record.createdBy));
          if (!owner || owner.banned) {
            await db.transaction(async (transaction) => {
              await transaction
                .update(runs)
                .set({
                  status: 'cancelled',
                  error: '任务创建者的账号已停用',
                  completedAt: new Date(),
                  updatedAt: new Date(),
                })
                .where(eq(runs.id, record.id));
              await transaction
                .update(toolCalls)
                .set({
                  status: 'cancelled',
                  error: '任务创建者的账号已停用',
                  updatedAt: new Date(),
                })
                .where(
                  and(
                    eq(toolCalls.runId, record.id),
                    inArray(toolCalls.status, ['pending', 'running', 'awaiting_approval']),
                  ),
                );
              await transaction
                .update(approvals)
                .set({ status: 'expired' })
                .where(and(eq(approvals.runId, record.id), eq(approvals.status, 'pending')));
            });
          } else if (command.action === 'start' || command.action === 'resume') {
            if (record.snapshot.outputBaseline == null) {
              record.snapshot = {
                ...record.snapshot,
                outputBaseline: await outputBaseline(this.services, record.conversationId),
              };
              await db
                .update(runs)
                .set({ snapshot: record.snapshot })
                .where(eq(runs.id, record.id));
            }
            await this.request('/internal/runs/start', await runtimeInput(record, this.services));
            if (command.action === 'resume')
              await this.request(`/internal/runs/${record.id}/control`, { action: 'resume' });
          } else
            await this.request(`/internal/runs/${record.id}/control`, { action: command.action });
          await db.update(commands).set({ status: 'done' }).where(eq(commands.id, command.id));
        } catch (error) {
          this.recordFailure(`command.${command.action}`, error, {
            runId: record.id,
            commandId: command.id,
            attempts: claimed[0].attempts,
          });
          await db
            .update(commands)
            .set({ status: 'pending', availableAt: new Date(Date.now() + 1000) })
            .where(eq(commands.id, command.id));
        }
      }
      // Retry hydration for tasks which could not fit into the runtime after a restart.
      for (const record of active.filter(
        (record) => !['queued', 'paused'].includes(record.status) && !record.snapshot.manual,
      )) {
        if (
          active.some(
            (item) =>
              item.conversationId === record.conversationId &&
              item.id !== record.id &&
              slotHoldingStatuses.has(item.status),
          )
        )
          continue;
        try {
          await this.request('/internal/runs/start', await runtimeInput(record, this.services));
        } catch (error) {
          this.recordFailure('run.hydrate', error, { runId: record.id });
        }
      }
      this.lastSuccessfulTickAt = new Date().toISOString();
      this.consecutiveFailures = 0;
    } catch (error) {
      this.consecutiveFailures += 1;
      this.recordFailure('tick', error);
    } finally {
      this.busy = false;
    }
  }
}
