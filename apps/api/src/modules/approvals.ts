import { getProjectScope } from '@sentinelforge/core';
import { outputBaseline } from '../workspace-artifacts.js';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  approvals,
  approvalDecisions,
  toolCalls,
  runs,
  conversations,
  auditLogs,
  resources,
  projects,
  commands,
  user,
} from '@sentinelforge/database/schema';
import {
  askUserAnswerInputSchema,
  idParamsSchema,
  toolConfigSchema,
} from '@sentinelforge/contracts';
import { redact } from '@sentinelforge/core';
import { validServiceToken } from '@sentinelforge/shared/internal';
import { requirePermission, HttpError, type Services } from '../context.js';
import { conversationAccess, assertConversationAccess } from './conversations.js';
import { assertProjectAccess, audit, isWorkspaceAdmin, projectAccess } from '../access.js';
import { ToolGateway } from '../tools/gateway.js';
import type { Dispatcher } from '../dispatcher.js';
import {
  approvalPolicyFromSnapshot,
  assessToolRisk,
} from '../tools/risk.js';

const invocationSchema = z.object({
  runId: z.uuid(),
  callId: z.string().min(1).max(200),
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()),
  worker: z.object({
    batchId: z.string().min(1).max(80),
    workerId: z.string().min(1).max(40),
    attempt: z.number().int().min(1).max(5),
  }).optional(),
});
const nativeCompletionSchema = z.object({
  status: z.enum(['success', 'failed', 'interrupted', 'cancelled']).optional(),
  output: z.unknown().optional(),
  structuredOutput: z.unknown().optional(),
  details: z.unknown().optional(),
  diagnostics: z.array(z.unknown()).max(100).optional(),
  isError: z.boolean().optional(),
  error: z.string().max(10000).optional(),
});
export async function approvalRoutes(
  app: FastifyInstance,
  services: Services,
  dispatcher: Dispatcher,
) {
  const { db, config } = services;
  const gateway = new ToolGateway(services);
  function assertInternal(request: Parameters<typeof validServiceToken>[0]) {
    if (!validServiceToken(request, config.INTERNAL_SERVICE_TOKEN))
      throw new HttpError(401, 'UNAUTHENTICATED', '服务认证失败');
  }
  const internalOptions = {
    bodyLimit: 20 * 1024 * 1024,
    schema: { hide: true },
  };
  async function executeManual(
    invocation: z.infer<typeof invocationSchema>,
  ): Promise<{ status: string; result?: unknown; error?: string }> {
    const [run] = await db.select().from(runs).where(eq(runs.id, invocation.runId));
    if (!run) return { status: 'failed', error: '工具测试记录不存在' };
    if (['cancelling', 'cancelled'].includes(run.status))
      return { status: 'cancelled', error: run.error ?? '工具测试已取消' };
    const authorized = await gateway.authorize(invocation);
    if (authorized.status !== 'ready')
      return {
        status: authorized.status,
        result: authorized.result,
        error: authorized.error,
      };
    const [call] = await db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.id, invocation.callId));
    if (!call) return { status: 'failed', error: '工具测试记录不存在' };
    if (call.status === 'cancelled')
      return { status: 'cancelled', result: call.result, error: call.error ?? undefined };
    return dispatcher.executeManualCall(run, call);
  }
  async function finishManual(
    runId: string,
    result: { status: string; result?: unknown; error?: string },
  ) {
    if (!['success', 'failed', 'interrupted', 'cancelled'].includes(result.status))
      return;
    await db.transaction(async (transaction) => {
      const status =
        result.status === 'success'
          ? 'success'
          : result.status === 'cancelled'
            ? 'cancelled'
            : 'failed';
      await transaction
        .update(runs)
        .set({
          status,
          output: JSON.stringify(result.result ?? {}),
          error: result.error ?? null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(runs.id, runId),
            inArray(runs.status, ['running', 'awaiting_approval']),
          ),
        );
      await transaction
        .update(toolCalls)
        .set({
          status:
            result.status === 'interrupted'
              ? 'interrupted'
              : result.status === 'cancelled'
                ? 'cancelled'
                : result.status,
          error: result.error ?? null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(toolCalls.runId, runId),
            inArray(toolCalls.status, [
              'pending',
              'running',
              'awaiting_approval',
            ]),
          ),
        );
      await transaction
        .update(approvals)
        .set({ status: 'expired' })
        .where(
          and(eq(approvals.runId, runId), eq(approvals.status, 'pending')),
        );
    });
  }
  app.post('/internal/tools/authorize', internalOptions, async (request) => {
    assertInternal(request.headers.authorization);
    return gateway.authorize(invocationSchema.parse(request.body));
  });
  app.post('/internal/tools/start', internalOptions, async (request) => {
    assertInternal(request.headers.authorization);
    return gateway.startNative(invocationSchema.parse(request.body));
  });
  app.post('/internal/tools/complete', internalOptions, async (request) => {
    assertInternal(request.headers.authorization);
    const body = z
      .object({
        invocation: invocationSchema,
        completion: nativeCompletionSchema,
      })
      .parse(request.body);
    return gateway.completeNative(body.invocation, body.completion);
  });
  app.post('/internal/tools/execute', { schema: { hide: true } }, async (request, reply) => {
    if (!validServiceToken(request.headers.authorization, config.INTERNAL_SERVICE_TOKEN))
      throw new HttpError(401, 'UNAUTHENTICATED', '服务认证失败');
    const controller = new AbortController();
    const abort = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.once('close', abort);
    try {
      return await gateway.execute(invocationSchema.parse(request.body), controller.signal);
    } finally {
      reply.raw.off('close', abort);
    }
  });
  app.get('/api/v1/approvals', { schema: { tags: ['Approvals'] } }, async (request) => {
    const actor = requirePermission(request, 'projects:read');
    const canDecide = actor.permissions.includes('approvals:decide');
    const isAdmin = isWorkspaceAdmin(actor);
    const accessibleProjects = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(projectAccess(actor));
    const accessibleProjectIds = accessibleProjects.map((p) => p.id);
    const projectNameMap = new Map(accessibleProjects.map((p) => [p.id, p.name]));

    const whereClause =
      canDecide && isAdmin
        ? undefined
        : canDecide
          ? accessibleProjectIds.length
            ? or(conversationAccess(actor), inArray(conversations.projectId, accessibleProjectIds))
            : conversationAccess(actor)
          : conversationAccess(actor);

    const records = await db
      .select({
        approval: approvals,
        call: toolCalls,
        sessionId: runs.conversationId,
        sessionTitle: conversations.title,
        projectId: conversations.projectId,
        requesterId: conversations.createdBy,
        snapshot: runs.snapshot,
      })
      .from(approvals)
      .innerJoin(toolCalls, eq(toolCalls.id, approvals.toolCallId))
      .innerJoin(runs, eq(runs.id, approvals.runId))
      .innerJoin(conversations, eq(conversations.id, runs.conversationId))
      .where(whereClause)
      .orderBy(desc(approvals.createdAt))
      .limit(200);
    const ids = records.map((record) => record.approval.id);
    const requesterIds = [...new Set(records.map((record) => record.requesterId).filter(Boolean))];
    const [decisions, requesterRows] = await Promise.all([
      ids.length
        ? db.select().from(approvalDecisions).where(inArray(approvalDecisions.approvalId, ids))
        : Promise.resolve([]),
      requesterIds.length
        ? db
            .select({ id: user.id, name: user.name, email: user.email })
            .from(user)
            .where(inArray(user.id, requesterIds))
        : Promise.resolve([]),
    ]);
    const requesterMap = new Map(requesterRows.map((u) => [u.id, u]));
    return {
      scope: canDecide && isAdmin ? 'workspace' : 'me',
      data: records.map((record) => {
        const snapshot = record.snapshot as {
          input?: { approvalPolicy?: unknown };
          tools?: Array<{ name: string; config: Record<string, unknown> }>;
        };
        const approvalPolicy = approvalPolicyFromSnapshot(snapshot.input?.approvalPolicy);
        const registeredTool = snapshot.tools?.find((tool) => tool.name === record.call.name);
        const riskAssessment =
          record.call.riskAssessment ??
          (registeredTool
            ? assessToolRisk(
                toolConfigSchema.parse(registeredTool.config),
                record.call.arguments,
                approvalPolicy,
              )
            : null);
        const requester = requesterMap.get(record.requesterId);
        return {
          ...record.approval,
          status:
            record.approval.status === 'pending' &&
            record.approval.expiresAt.getTime() < Date.now()
              ? 'expired'
              : record.approval.status,
          toolName: record.call.name,
          arguments: redact(record.call.arguments),
          sessionId: record.sessionId,
          sessionTitle: record.sessionTitle,
          projectId: record.projectId,
          projectName: record.projectId ? projectNameMap.get(record.projectId) ?? null : null,
          requesterId: record.requesterId,
          requesterName: requester?.name ?? null,
          approvalPolicy,
          riskLevel: riskAssessment?.level ?? null,
          riskReasons: riskAssessment?.reasons ?? [],
          decisions: decisions.filter(
            (decision) => decision.approvalId === record.approval.id,
          ),
        };
      }),
    };
  });
  const decisionInput = z.object({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().max(2000).default(''),
  });
  app.post(
    '/api/v1/approvals/:id/decision',
    { schema: { tags: ['Approvals'], params: idParamsSchema, body: decisionInput } },
    async (request) => {
      const actor = requirePermission(request, 'approvals:decide');
      const { id } = idParamsSchema.parse(request.params);
      const input = decisionInput.parse(request.body);
      const [record] = await db
        .select({
          approval: approvals,
          sessionId: runs.conversationId,
          projectId: conversations.projectId,
          createdBy: conversations.createdBy,
        })
        .from(approvals)
        .innerJoin(runs, eq(runs.id, approvals.runId))
        .innerJoin(conversations, eq(conversations.id, runs.conversationId))
        .where(eq(approvals.id, id));
      if (!record) throw new HttpError(404, 'NOT_FOUND', '审批不存在');
      if (!isWorkspaceAdmin(actor) && record.createdBy !== actor.id) {
        if (record.projectId) {
          await assertProjectAccess(db, actor, record.projectId);
        } else {
          await assertConversationAccess(db, actor, record.sessionId);
        }
      }
      return db.transaction(async (transaction) => {
        await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${id}))`);
        const [current] = await transaction.select().from(approvals).where(eq(approvals.id, id));
        if (current.status !== 'pending' || current.expiresAt.getTime() < Date.now())
          throw new HttpError(409, 'APPROVAL_CLOSED', '审批已结束或过期');
        const [call] = await transaction
          .select()
          .from(toolCalls)
          .where(eq(toolCalls.id, current.toolCallId));
        if (call.digest !== current.digest)
          throw new HttpError(409, 'ARGUMENTS_CHANGED', '工具参数已变化，需要重新审批');
        const [previous] = await transaction
          .select()
          .from(approvalDecisions)
          .where(and(eq(approvalDecisions.approvalId, id), eq(approvalDecisions.userId, actor.id)));
        if (previous) {
          if (previous.decision !== input.decision)
            throw new HttpError(409, 'ALREADY_DECIDED', '已经提交过审批决定');
          return current;
        }
        await transaction
          .insert(approvalDecisions)
          .values({ approvalId: id, userId: actor.id, ...input });
        const decisions = await transaction
          .select()
          .from(approvalDecisions)
          .where(eq(approvalDecisions.approvalId, id));
        const status = decisions.some((decision) => decision.decision === 'reject')
          ? 'rejected'
          : decisions.filter((decision) => decision.decision === 'approve').length >=
              current.requiredSignatures
            ? 'approved'
            : 'pending';
        const [updated] = await transaction
          .update(approvals)
          .set({ status })
          .where(eq(approvals.id, id))
          .returning();
        await transaction
          .insert(auditLogs)
          .values(audit(request, `approval.${input.decision}`, id));
        return updated;
      });
    },
  );
  const summarizeArguments = (raw: Record<string, unknown> | null | undefined) => {
    const redacted = redact(raw ?? {}) as Record<string, unknown>;
    const summary: Record<string, unknown> = {};
    let truncated = false;
    for (const [key, value] of Object.entries(redacted)) {
      if (typeof value === 'string') {
        if (value.length > 220) {
          summary[key] = `${value.slice(0, 220)}…`;
          truncated = true;
        } else {
          summary[key] = value;
        }
      } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
        summary[key] = value;
      } else {
        const serialized = JSON.stringify(value);
        if (serialized && serialized.length > 220) {
          summary[key] = `${serialized.slice(0, 220)}…`;
          truncated = true;
        } else {
          summary[key] = value;
        }
      }
    }
    return { summary, truncated };
  };

  app.get(
    '/api/v1/runs/:id/tools',
    { schema: { tags: ['Tools'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const query = z
        .object({ view: z.enum(['summary', 'full']).default('full') })
        .parse(request.query);
      const [run] = await db
        .select({ id: runs.id, conversationId: runs.conversationId })
        .from(runs)
        .where(eq(runs.id, id));
      if (!run) throw new HttpError(404, 'NOT_FOUND', '任务不存在');
      await assertConversationAccess(db, actor, run.conversationId);

      if (query.view === 'summary') {
        const rows = await db
          .select({
            id: toolCalls.id,
            runId: toolCalls.runId,
            name: toolCalls.name,
            arguments: toolCalls.arguments,
            digest: toolCalls.digest,
            status: toolCalls.status,
            riskAssessment: toolCalls.riskAssessment,
            hasOutput: sql<boolean>`${toolCalls.result} is not null`,
            askUserResult: sql<unknown>`case when ${toolCalls.name} = 'ask_user' then ${toolCalls.result} else null end`,
            error: toolCalls.error,
            createdAt: toolCalls.createdAt,
            updatedAt: toolCalls.updatedAt,
          })
          .from(toolCalls)
          .where(eq(toolCalls.runId, id))
          .orderBy(toolCalls.createdAt);
        return {
          data: rows.map((call) => {
            if (call.name === 'ask_user') {
              return {
                ...call,
                toolName: call.name,
                arguments: redact(call.arguments),
                argumentsTruncated: false,
                result: call.askUserResult ?? null,
                output: call.askUserResult ?? null,
                hasOutput: Boolean(call.hasOutput),
                detailLoaded: true,
              };
            }
            const { summary, truncated } = summarizeArguments(call.arguments);
            return {
              ...call,
              toolName: call.name,
              arguments: summary,
              argumentsTruncated: truncated,
              hasOutput: Boolean(call.hasOutput),
              detailLoaded: !truncated && !call.hasOutput,
            };
          }),
        };
      }

      return {
        data: (
          await db
            .select()
            .from(toolCalls)
            .where(eq(toolCalls.runId, id))
            .orderBy(toolCalls.createdAt)
        ).map((call) => ({
          ...call,
          toolName: call.name,
          arguments: redact(call.arguments),
          output: call.result ?? null,
          hasOutput: call.result !== null && call.result !== undefined,
          detailLoaded: true,
        })),
      };
    },
  );
  app.post(
    '/api/v1/runs/:id/tool-calls/:toolCallId/answer',
    {
      schema: {
        tags: ['Tools'],
        params: z.object({ id: z.string().min(1), toolCallId: z.string().min(1) }),
        body: askUserAnswerInputSchema,
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'runs:execute');
      const { id: runId, toolCallId } = z
        .object({ id: z.string().min(1), toolCallId: z.string().min(1) })
        .parse(request.params);
      const input = askUserAnswerInputSchema.parse(request.body);

      const [run] = await db
        .select({ id: runs.id, conversationId: runs.conversationId, status: runs.status })
        .from(runs)
        .where(eq(runs.id, runId));
      if (!run) throw new HttpError(404, 'NOT_FOUND', '任务不存在');
      await assertConversationAccess(db, actor, run.conversationId);

      const answerResult = {
        answered: !input.skipped,
        skipped: input.skipped,
        answers: input.answers,
        answeredBy: actor.name,
        answeredAt: new Date().toISOString(),
      };

      const updated = await db.transaction(async (transaction) => {
        const [call] = await transaction
          .select()
          .from(toolCalls)
          .where(and(eq(toolCalls.id, toolCallId), eq(toolCalls.runId, runId)));
        if (!call) throw new HttpError(404, 'NOT_FOUND', '工具调用不存在');
        if (call.name !== 'ask_user') {
          throw new HttpError(400, 'INVALID_TOOL', '仅 ask_user 工具支持交互回答');
        }
        if (call.status !== 'awaiting_approval') {
          throw new HttpError(409, 'ALREADY_ANSWERED', '该提问已处理或已结束');
        }
        const [savedCall] = await transaction
          .update(toolCalls)
          .set({
            status: 'success',
            result: answerResult,
            updatedAt: new Date(),
          })
          .where(and(eq(toolCalls.id, toolCallId), eq(toolCalls.status, 'awaiting_approval')))
          .returning();
        await transaction
          .update(runs)
          .set({ status: 'running', updatedAt: new Date() })
          .where(and(eq(runs.id, runId), eq(runs.status, 'awaiting_approval')));
        await transaction.insert(auditLogs).values(
          audit(request, 'tool.ask_user.answer', toolCallId, {
            runId,
            skipped: input.skipped,
          }),
        );
        return savedCall;
      });

      return { ok: true, toolCall: updated, result: answerResult };
    },
  );
  app.get(
    '/api/v1/runs/:id/tools/:toolCallId',
    {
      schema: {
        tags: ['Tools'],
        params: z.object({ id: z.string().min(1), toolCallId: z.string().min(1) }),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id, toolCallId } = z
        .object({ id: z.string().min(1), toolCallId: z.string().min(1) })
        .parse(request.params);
      const [run] = await db
        .select({ id: runs.id, conversationId: runs.conversationId })
        .from(runs)
        .where(eq(runs.id, id));
      if (!run) throw new HttpError(404, 'NOT_FOUND', '任务不存在');
      await assertConversationAccess(db, actor, run.conversationId);
      const [call] = await db
        .select()
        .from(toolCalls)
        .where(and(eq(toolCalls.id, toolCallId), eq(toolCalls.runId, id)));
      if (!call) throw new HttpError(404, 'NOT_FOUND', '工具调用记录不存在');
      return {
        ...call,
        toolName: call.name,
        arguments: redact(call.arguments),
        output: call.result ?? null,
        hasOutput: call.result !== null && call.result !== undefined,
        argumentsTruncated: false,
        detailLoaded: true,
      };
    },
  );
  const testInput = z.object({
    projectId: z.string().optional(),
    arguments: z.record(z.string(), z.unknown()),
  });
  app.post(
    '/api/v1/tools/:id/test',
    { schema: { tags: ['Tools'], params: idParamsSchema, body: testInput } },
    async (request, reply) => {
      const actor = requirePermission(request, 'runs:execute');
      const { id } = idParamsSchema.parse(request.params);
      const input = testInput.parse(request.body);
      const [tool] = await db
        .select()
        .from(resources)
        .where(and(eq(resources.id, id), eq(resources.kind, 'tools'), eq(resources.enabled, true)));
      if (!tool) throw new HttpError(404, 'NOT_FOUND', '工具不存在或已停用');
      const project = input.projectId
        ? await assertProjectAccess(db, actor, input.projectId)
        : undefined;
      const runId = crypto.randomUUID();
      const sessionId = crypto.randomUUID();
      const scope = getProjectScope(project);
      const baseline = await outputBaseline(services, sessionId);
      await db.transaction(async (transaction) => {
        await transaction.insert(conversations).values({
          id: sessionId,
          title: `工具测试 · ${tool.name}`,
          projectId: project?.id,
          createdBy: actor.id,
          archived: true,
        });
        await transaction.insert(runs).values({
          id: runId,
          conversationId: sessionId,
          createdBy: actor.id,
          requestId: crypto.randomUUID(),
          inputDigest: runId,
          status: 'running',
          content: `测试工具 ${tool.name}`,
          providerId: 'manual',
          modelId: 'manual',
          snapshot: { manual: true, executionMode: 'host', outputBaseline: baseline, tools: [tool], scope, input: { approvalPolicy: 'confirm' } },
        });
        await transaction.insert(commands).values({ id: `${runId}:archive`, runId, action: 'archive_outputs' });
        await transaction.insert(auditLogs).values(audit(request, 'tool.test', runId));
      });
      const invocation = {
        runId,
        callId: `${runId}:manual`,
        name: tool.name,
        arguments: input.arguments,
      };
      const result = await executeManual(invocation);
      await finishManual(runId, result);
      if (result.status === 'awaiting_approval')
        await db
          .update(runs)
          .set({ status: 'awaiting_approval' })
          .where(and(eq(runs.id, runId), inArray(runs.status, ['running', 'awaiting_approval'])));
      return reply.code(202).send({ runId, sessionId, ...result });
    },
  );
  app.post(
    '/api/v1/tool-tests/:id/poll',
    { schema: { tags: ['Tools'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'runs:execute');
      const { id } = idParamsSchema.parse(request.params);
      const [run] = await db.select().from(runs).where(eq(runs.id, id));
      if (!run || !run.snapshot.manual) throw new HttpError(404, 'NOT_FOUND', '工具测试不存在');
      await assertConversationAccess(db, actor, run.conversationId);
      const [call] = await db.select().from(toolCalls).where(eq(toolCalls.runId, id));
      if (!call) return { status: 'failed', error: '工具参数校验失败，请重新测试' };
      const result = await executeManual({
        runId: id,
        callId: call.id,
        name: call.name,
        arguments: call.arguments,
      });
      await finishManual(id, result);
      return result;
    },
  );
}
