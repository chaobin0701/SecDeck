import type { Dispatcher } from '../dispatcher.js';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  AUDIT_RETENTION_DAYS,
  runtimeSettingsDefaults,
  runtimeSettingsSchema,
  runtimeSettingsPatchSchema,
  webSearchTestInputSchema,
} from '@sentinelforge/contracts';
import {
  executeWebSearch,
  extractWebSearchKeyStatus,
  mergeEncryptedWebSearchKeys,
  resolveWebSearchApiKey,
} from '../web-search.js';
import { readdir, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import {
  settings,
  commands,
  toolCalls,
  runs,
  projects,
  conversations,
  findings,
  projectFacts,
  providers,
  auditLogs,
  artifacts,
  runEvents,
  user,
} from '@sentinelforge/database/schema';
import { internalFetch } from '@sentinelforge/shared/internal';
import { HttpError, requirePermission, type Services } from '../context.js';
import { conversationAccess } from './conversations.js';
import { projectAccess, isWorkspaceAdmin, audit } from '../access.js';
import { telemetryStatus } from '../telemetry.js';

async function size(directory: string): Promise<number> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  let total = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const filename = path.join(directory, entry.name);
    total += entry.isDirectory() ? await size(filename) : (await stat(filename)).size;
  }
  return total;
}

function usageModelIdentity(
  usageKey: string,
  fallbackProviderId: string,
  fallbackModelId: string,
) {
  const separator = usageKey.indexOf('/');
  return separator > 0
    ? {
        providerId: usageKey.slice(0, separator),
        modelId: usageKey.slice(separator + 1),
      }
    : { providerId: fallbackProviderId, modelId: usageKey || fallbackModelId };
}

export async function operationRoutes(app: FastifyInstance, services: Services, dispatcher: Dispatcher) {
  const { db, config } = services;
  app.get('/api/v1/observability', { schema: { tags: ['Platform'] } }, async (request) => {
    requirePermission(request, 'platform:manage');
    const [pending] = await db
      .select({
        count: sql<number>`count(*)::int`,
        oldestAt: sql<string | null>`min(${commands.createdAt})`,
        retrying: sql<number>`count(*) filter (where ${commands.attempts} > 0)::int`,
      })
      .from(commands)
      .where(sql`${commands.status} <> 'done'`);
    const interrupted = await db
      .select({ runId: toolCalls.runId, callId: toolCalls.id, updatedAt: toolCalls.updatedAt })
      .from(toolCalls)
      .where(eq(toolCalls.status, 'interrupted'))
      .orderBy(desc(toolCalls.updatedAt))
      .limit(10);
    return {
      ...telemetryStatus(),
      dispatcher: { ...dispatcher.diagnostics(), pending, interrupted },
    };
  });
  for (const endpoint of ['/api/v1/runtime-settings', '/api/v1/platform']) {
    const deprecated = endpoint === '/api/v1/platform';
    app.get(endpoint, { schema: { tags: ['Runtime settings'], deprecated } }, async (request) => {
      requirePermission(request, 'platform:manage');
      const [record] = await db.select().from(settings).where(eq(settings.id, 'platform'));
      const parsed = runtimeSettingsSchema.strip().parse({ ...runtimeSettingsDefaults, ...record?.value });
      return {
        ...parsed,
        webSearchKeyStatus: extractWebSearchKeyStatus(record?.value),
      };
    });
    app.put(endpoint, { schema: { tags: ['Runtime settings'], deprecated, body: runtimeSettingsPatchSchema } }, async (request) => {
      requirePermission(request, 'platform:manage');
      const { webSearchApiKeys, ...patch } = runtimeSettingsPatchSchema.parse(request.body);
      const result = await db.transaction(async (transaction) => {
        const [existing] = await transaction.select().from(settings).where(eq(settings.id, 'platform'));
        const nextEncryptedKeys = mergeEncryptedWebSearchKeys(
          existing?.value,
          webSearchApiKeys,
          config.ENCRYPTION_KEY,
        );
        const mergedPatch: Record<string, unknown> = {
          ...patch,
          ...(webSearchApiKeys ? { webSearchEncryptedKeys: nextEncryptedKeys } : {}),
        };
        const [record] = await transaction
          .insert(settings)
          .values({ id: 'platform', value: { ...runtimeSettingsDefaults, ...mergedPatch } })
          .onConflictDoUpdate({
            target: settings.id,
            set: {
              value: sql`${settings.value} || ${JSON.stringify(mergedPatch)}::jsonb`,
              updatedAt: new Date(),
            },
          })
          .returning();
        await transaction.insert(auditLogs).values(audit(request, 'runtime-settings.update'));
        return {
          parsed: runtimeSettingsSchema.strip().parse({ ...runtimeSettingsDefaults, ...record.value }),
          webSearchKeyStatus: extractWebSearchKeyStatus(record.value),
        };
      });
      if (config.LOG_LEVEL !== 'silent') app.log.level = result.parsed.logLevel;
      return {
        ...result.parsed,
        webSearchKeyStatus: result.webSearchKeyStatus,
      };
    });
  }
  app.post('/api/v1/runtime-settings/web-search/test', {
    schema: { tags: ['Runtime settings'], summary: '测试联网搜索引擎连通性', body: webSearchTestInputSchema },
  }, async (request) => {
    requirePermission(request, 'platform:manage');
    const body = webSearchTestInputSchema.parse(request.body);
    const [record] = await db.select().from(settings).where(eq(settings.id, 'platform'));
    const current = runtimeSettingsSchema.strip().parse({ ...runtimeSettingsDefaults, ...record?.value });
    const backend = body.backend ?? current.webSearchBackend;
    const proxyUrl = body.proxy !== undefined ? body.proxy : current.webSearchProxy;
    const apiKey =
      body.apiKey && body.apiKey.trim()
        ? body.apiKey.trim()
        : resolveWebSearchApiKey(record?.value, backend, config.ENCRYPTION_KEY);
    const started = Date.now();
    try {
      const response = await executeWebSearch({
        backend,
        query: body.query,
        count: 3,
        proxyUrl,
        apiKey,
      });
      return {
        ok: true,
        backend,
        resultCount: response.results.length,
        latencyMs: Date.now() - started,
        sampleTitle: response.results[0]?.title ?? '',
      };
    } catch (error) {
      return {
        ok: false,
        backend,
        resultCount: 0,
        latencyMs: Date.now() - started,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  });
  app.get('/api/v1/platform/health', { schema: { tags: ['Platform'] } }, async (request) => {
    requirePermission(request, 'projects:read');
    const [runtime] = await Promise.allSettled([
      internalFetch(config.RUNTIME_URL, '/health/ready', config.INTERNAL_SERVICE_TOKEN),
    ]);
    return {
      api: { status: 'ok' },
      database: { status: 'ok' },
      runtime: runtime.status === 'fulfilled' ? runtime.value : { status: 'unavailable' },
      executionMode: 'host',
    };
  });
  app.get('/api/v1/storage', { schema: { tags: ['Storage'] } }, async (request) => {
    const actor = requirePermission(request, 'projects:read');
    const isOrgScope = isWorkspaceAdmin(actor) || actor.permissions.includes('platform:manage');
    const allowed = await db.select().from(projects).where(projectAccess(actor));
    const ids = allowed.map((project) => project.id);
    const projectConvs = ids.length
      ? await db
          .select({
            id: conversations.id,
            title: conversations.title,
            projectId: conversations.projectId,
            updatedAt: conversations.updatedAt,
          })
          .from(conversations)
          .where(and(inArray(conversations.projectId, ids), eq(conversations.archived, false)))
      : [];
    const rows = ids.length
      ? await db
          .select({
            artifact: artifacts,
            projectId: conversations.projectId,
            conversationId: conversations.id,
          })
          .from(artifacts)
          .innerJoin(conversations, eq(conversations.id, artifacts.conversationId))
          .where(inArray(conversations.projectId, ids))
      : [];
    const standaloneConvs = await db
      .select({ id: conversations.id, createdBy: conversations.createdBy })
      .from(conversations)
      .where(
        and(
          isOrgScope ? undefined : conversationAccess(actor),
          isNull(conversations.projectId),
          eq(conversations.archived, false),
        ),
      );
    const standaloneConvIds = standaloneConvs.map((c) => c.id);
    const standaloneUserCount = new Set(standaloneConvs.map((c) => c.createdBy)).size;
    const standaloneRows = standaloneConvIds.length
      ? await db
          .select({ size: artifacts.size })
          .from(artifacts)
          .where(inArray(artifacts.conversationId, standaloneConvIds))
      : [];

    const disk = await statfs(config.dataDirectory);
    const [runtimeBytes, artifactBytes, workspaceBytes] = await Promise.all([
      size(path.join(config.dataDirectory, 'runtime')),
      size(path.join(config.dataDirectory, 'artifacts')),
      size(path.join(config.dataDirectory, 'workspaces')),
    ]);
    return {
      scope: isOrgScope ? 'workspace' : 'me',
      capacityBytes: disk.bsize * disk.blocks,
      availableBytes: disk.bsize * disk.bavail,
      runtimeBytes,
      artifactBytes,
      workspaceBytes,
      standalone: {
        conversationCount: standaloneConvs.length,
        userCount: standaloneUserCount,
        artifactCount: standaloneRows.length,
        bytes: standaloneRows.reduce((sum, row) => sum + row.size, 0),
      },
      projects: allowed.map((project) => {
        const projRows = rows.filter((row) => row.projectId === project.id);
        const convs = projectConvs
          .filter((c) => c.projectId === project.id)
          .map((c) => {
            const cRows = projRows.filter((r) => r.conversationId === c.id);
            return {
              id: c.id,
              title: c.title,
              artifactCount: cRows.length,
              bytes: cRows.reduce((sum, r) => sum + r.artifact.size, 0),
              updatedAt: c.updatedAt,
            };
          })
          .sort((a, b) => b.bytes - a.bytes || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
        const totalBytes = projRows.reduce((sum, row) => sum + row.artifact.size, 0);
        return {
          id: project.id,
          name: project.name,
          createdAt: project.createdAt,
          conversationCount: convs.length,
          conversations: convs,
          count: projRows.length,
          artifactCount: projRows.length,
          bytes: totalBytes,
        };
      }),
    };
  });
  app.post('/api/v1/storage/cleanup', { schema: { tags: ['Storage'] } }, async (request) => {
    requirePermission(request, 'platform:manage');
    const cutoff = new Date(Date.now() - AUDIT_RETENTION_DAYS * 86400000);
    const oldRuns = await db
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(inArray(runs.status, ['success', 'failed', 'cancelled']), lt(runs.createdAt, cutoff)),
      );
    const removed = oldRuns.length
      ? await db
          .delete(runEvents)
          .where(
            and(
              inArray(
                runEvents.runId,
                oldRuns.map((run) => run.id),
              ),
              inArray(runEvents.type, ['assistant.snapshot', 'tools.progress']),
            ),
          )
          .returning({ id: runEvents.seq })
      : [];
    await db.insert(auditLogs).values(audit(request, 'storage.cleanup'));
    return { removedEvents: removed.length };
  });
  const statsQuery = z.object({
    scope: z.enum(['workspace', 'me']).optional(),
  });
  app.get(
    '/api/v1/stats',
    { schema: { tags: ['Usage'], querystring: statsQuery } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const query = statsQuery.parse(request.query);
      const canViewAllUsers = isWorkspaceAdmin(actor);
      if (!canViewAllUsers && query.scope === 'workspace') {
        throw new HttpError(403, 'FORBIDDEN', '仅管理员可查看全工作空间统计');
      }
      const scope: 'workspace' | 'me' = canViewAllUsers ? (query.scope ?? 'workspace') : 'me';
      const accessible = await db.select().from(projects).where(projectAccess(actor));
      const ids = accessible.map((project) => project.id);
      const sessions = await db
        .select()
        .from(conversations)
        .where(scope === 'workspace' ? undefined : conversationAccess(actor));
      const sessionMap = new Map(sessions.map((s) => [s.id, s]));
      const userRows =
        scope === 'workspace'
          ? await db.select({ id: user.id, name: user.name }).from(user)
          : [{ id: actor.id, name: actor.name }];
      const userNameMap = new Map(userRows.map((u) => [u.id, u.name]));
      const executions = sessions.length
        ? await db
            .select()
            .from(runs)
            .where(
              inArray(
                runs.conversationId,
                sessions.map((session) => session.id),
              ),
            )
            .orderBy(desc(runs.createdAt))
        : [];
      const severityCounts = ids.length
        ? await db
            .select({ severity: findings.severity, count: sql<number>`count(*)::int` })
            .from(findings)
            .where(inArray(findings.project_id, ids))
            .groupBy(findings.severity)
        : [];
      const [factCount] = ids.length
        ? await db
            .select({ count: sql<number>`count(*)::int` })
            .from(projectFacts)
            .where(inArray(projectFacts.project_id, ids))
        : [{ count: 0 }];
      const channels = await db
        .select({
          id: providers.id,
          name: providers.name,
          enabled: providers.enabled,
          lastCheckOk: providers.lastCheckOk,
          latencyMs: providers.latencyMs,
        })
        .from(providers);
      return {
        canViewAllUsers,
        scope,
        projects: accessible.length,
        findings: severityCounts.reduce((sum, row) => sum + row.count, 0),
        facts: factCount.count,
        sessions: sessions.length,
        activeRuns: executions.filter((run) =>
          ['running', 'queued', 'awaiting_approval', 'pausing', 'paused'].includes(run.status),
        ).length,
        recentRuns: executions.slice(0, 10).map((run) => {
          const sess = sessionMap.get(run.conversationId);
          const ownerId = sess?.createdBy ?? run.createdBy ?? null;
          return {
            id: run.id,
            conversationId: run.conversationId,
            title: sess?.title,
            userId: ownerId,
            userName: ownerId ? userNameMap.get(ownerId) ?? null : null,
            status: run.status,
            modelId: run.modelId,
            createdAt: run.createdAt,
          };
        }),
        providers: channels,
        severity: Object.fromEntries(
          ['critical', 'high', 'medium', 'low', 'info'].map((severity) => [
            severity,
            severityCounts.find((row) => row.severity === severity)?.count ?? 0,
          ]),
        ),
      };
    },
  );
  const usageQuery = z.object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    userId: z.string().min(1).optional(),
    projectId: z.string().min(1).optional(),
  });
  app.get(
    '/api/v1/usage',
    { schema: { tags: ['Usage'], querystring: usageQuery } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const query = usageQuery.parse(request.query);
      const canViewAllUsers = isWorkspaceAdmin(actor);
      if (!canViewAllUsers && query.userId && query.userId !== actor.id) {
        throw new HttpError(403, 'FORBIDDEN', '仅管理员可查看其他成员的模型用量');
      }

      const projectCondition =
        query.projectId === 'standalone'
          ? isNull(conversations.projectId)
          : query.projectId
            ? eq(conversations.projectId, query.projectId)
            : undefined;
      const userCondition = canViewAllUsers
        ? query.userId
          ? eq(conversations.createdBy, query.userId)
          : undefined
        : conversationAccess(actor);

      const [sessions, providerRows, projectRows, userRows] = await Promise.all([
        db
          .select({
            id: conversations.id,
            title: conversations.title,
            projectId: conversations.projectId,
            createdBy: conversations.createdBy,
          })
          .from(conversations)
          .where(and(userCondition, projectCondition)),
        db.select({ id: providers.id, name: providers.name }).from(providers),
        db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(projectAccess(actor))
          .orderBy(projects.name),
        canViewAllUsers
          ? db
              .select({ id: user.id, name: user.name, email: user.email })
              .from(user)
              .orderBy(user.name, user.createdAt)
          : Promise.resolve([{ id: actor.id, name: actor.name, email: actor.email }]),
      ]);
      const sessionMap = new Map(sessions.map((s) => [s.id, s]));
      const providerNameMap = new Map(providerRows.map((p) => [p.id, p.name]));
      const projectNameMap = new Map(projectRows.map((p) => [p.id, p.name]));
      const userMap = new Map(userRows.map((u) => [u.id, u]));
      const records = sessions.length
        ? await db
            .select()
            .from(runs)
            .where(
              and(
                inArray(
                  runs.conversationId,
                  sessions.map((session) => session.id),
                ),
                query.from ? gt(runs.createdAt, new Date(query.from)) : undefined,
                query.to ? lt(runs.createdAt, new Date(query.to)) : undefined,
              ),
            )
            .orderBy(runs.createdAt)
        : [];
      const fromMs = query.from ? new Date(query.from).getTime() : NaN;
      const toMs = query.to ? new Date(query.to).getTime() : Date.now();
      const spanMs = Number.isFinite(fromMs) && Number.isFinite(toMs) ? Math.max(0, toMs - fromMs) : Infinity;
      const granularity: 'hour' | 'day' = spanMs <= 48 * 60 * 60 * 1000 ? 'hour' : 'day';
      const hourFmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        hour12: false,
      });
      const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' });
      const daily = new Map<
        string,
        { date: string; input: number; output: number; cacheRead: number }
      >();
      const models = new Map<
        string,
        {
          providerId: string;
          modelId: string;
          input: number;
          output: number;
          cacheRead: number;
          runs: number;
        }
      >();
      const details: Array<Record<string, unknown>> = [];
      let requests = 0;
      let input = 0;
      let output = 0;
      let cacheRead = 0;
      for (const run of records) {
        const usage = run.usage as {
          models?: Record<string, { input?: number; output?: number; cacheRead?: number }>;
        };
        let runInput = 0;
        let runOutput = 0;
        let runCacheRead = 0;
        for (const [key, count] of Object.entries(usage.models ?? {})) {
          const identity = usageModelIdentity(key, run.providerId, run.modelId);
          const row = models.get(key) ?? {
            providerId: identity.providerId,
            modelId: identity.modelId,
            input: 0,
            output: 0,
            cacheRead: 0,
            runs: 0,
          };
          row.input += count.input ?? 0;
          row.output += count.output ?? 0;
          row.cacheRead += count.cacheRead ?? 0;
          row.runs++;
          models.set(key, row);
          runInput += count.input ?? 0;
          runOutput += count.output ?? 0;
          runCacheRead += count.cacheRead ?? 0;
        }
        if (!runInput && !runOutput && !runCacheRead) continue;
        requests++;
        input += runInput;
        output += runOutput;
        cacheRead += runCacheRead;
        const date =
          granularity === 'hour'
            ? `${hourFmt.format(run.createdAt).replace(', ', ' ')}:00`
            : dayFmt.format(run.createdAt);
        const day = daily.get(date) ?? { date, input: 0, output: 0, cacheRead: 0 };
        day.input += runInput;
        day.output += runOutput;
        day.cacheRead += runCacheRead;
        daily.set(date, day);
        const sessionInfo = sessionMap.get(run.conversationId);
        const projectId = sessionInfo?.projectId ?? null;
        const ownerInfo = sessionInfo?.createdBy ? userMap.get(sessionInfo.createdBy) : undefined;
        details.push({
          runId: run.id,
          sessionId: run.conversationId,
          sessionTitle: sessionInfo?.title ?? null,
          projectId,
          projectName: projectId ? projectNameMap.get(projectId) ?? null : null,
          userId: sessionInfo?.createdBy ?? null,
          userName: ownerInfo?.name ?? null,
          userEmail: ownerInfo?.email ?? null,
          providerId: run.providerId,
          providerName: run.providerId ? providerNameMap.get(run.providerId) ?? null : null,
          modelId: run.modelId,
          agentId: run.agentId,
          input: runInput,
          output: runOutput,
          cacheRead: runCacheRead,
          createdAt: run.createdAt,
          status: run.status,
        });
      }
      details.reverse();
      return {
        canViewAllUsers,
        granularity,
        requests,
        input,
        output,
        cacheRead,
        daily: [...daily.values()],
        models: [...models.values()].map((m) => ({
          ...m,
          providerName: m.providerId ? providerNameMap.get(m.providerId) ?? null : null,
        })),
        filters: {
          users: userRows,
          projects: projectRows,
        },
        details,
      };
    },
  );
}
