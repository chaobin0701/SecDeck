import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, ilike, inArray, sql } from 'drizzle-orm';
import {
  projects,
  projectTemplates,
  projectMembers,
  projectGoals,
  projectConstraints,
  conversations,
  runs,
  auditLogs,
  findings,
  projectFacts,
  factEdges,
  projectFiles,
  projectReports,
} from '@sentinelforge/database/schema';
import {
  idParamsSchema,
  listQuerySchema,
  projectConstraintInputSchema,
  projectGoalInputSchema,
  projectGoalPatchSchema,
  projectInputSchema,
  projectPatchSchema,
  projectTemplateInputSchema,
  projectTemplatePatchSchema,
  type ProjectMentionItem,
} from '@sentinelforge/contracts';
import { z } from 'zod';
import { requirePermission, HttpError, type Services } from '../context.js';
import { assertProjectAccess, audit, isWorkspaceAdmin, projectAccess } from '../access.js';

function normalizeProjectTargets(endpoint?: string, allowedTargets?: string[]) {
  const cleanedTargets = (allowedTargets ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const trimmedEndpoint = (endpoint ?? '').trim();
  const merged = Array.from(
    new Set([
      ...(trimmedEndpoint ? [trimmedEndpoint] : []),
      ...cleanedTargets,
    ]),
  );
  return {
    endpoint: trimmedEndpoint || merged[0] || '',
    allowedTargets: merged,
  };
}

export async function projectRoutes(app: FastifyInstance, { db, config }: Services) {
  app.get(
    '/api/v1/projects',
    { schema: { tags: ['Projects'], querystring: listQuerySchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const query = listQuerySchema.parse(request.query);
      const where = and(
        projectAccess(actor),
        ilike(projects.name, `%${query.q}%`),
        query.archived ? eq(projects.archived, query.archived === 'true') : undefined,
      );
      const [rows, count] = await Promise.all([
        db
          .select()
          .from(projects)
          .where(where)
          .orderBy(desc(projects.updatedAt), projects.id)
          .limit(query.pageSize)
          .offset((query.page - 1) * query.pageSize),
        db
          .select({ total: sql<number>`count(*)::int` })
          .from(projects)
          .where(where),
      ]);
      const projectIds = rows.map((row) => row.id);
      const [membershipRows, findingAggRows, factAggRows, sessionAggRows] = projectIds.length
        ? await Promise.all([
            db
              .select({ projectId: projectMembers.projectId, userId: projectMembers.userId })
              .from(projectMembers)
              .where(inArray(projectMembers.projectId, projectIds)),
            db
              .select({
                projectId: findings.project_id,
                total: sql<number>`count(*)::int`,
                highCrit: sql<number>`count(*) filter (where ${findings.severity} in ('critical', 'high') and ${findings.status} in ('open', 'confirmed'))::int`,
              })
              .from(findings)
              .where(inArray(findings.project_id, projectIds))
              .groupBy(findings.project_id),
            db
              .select({
                projectId: projectFacts.project_id,
                total: sql<number>`count(*)::int`,
              })
              .from(projectFacts)
              .where(
                and(
                  inArray(projectFacts.project_id, projectIds),
                  eq(projectFacts.status, 'active'),
                ),
              )
              .groupBy(projectFacts.project_id),
            db
              .select({
                projectId: conversations.projectId,
                total: sql<number>`count(*)::int`,
              })
              .from(conversations)
              .where(
                and(
                  inArray(conversations.projectId, projectIds),
                  eq(conversations.archived, false),
                ),
              )
              .groupBy(conversations.projectId),
          ])
        : [[], [], [], []];
      const membersByProject = new Map<string, string[]>();
      for (const item of membershipRows) {
        const list = membersByProject.get(item.projectId) ?? [];
        list.push(item.userId);
        membersByProject.set(item.projectId, list);
      }
      const findingsByProject = new Map(
        findingAggRows.map((item) => [item.projectId, item]),
      );
      const factsByProject = new Map(
        factAggRows.map((item) => [item.projectId, item.total]),
      );
      const sessionsByProject = new Map(
        sessionAggRows
          .filter((item): item is { projectId: string; total: number } => Boolean(item.projectId))
          .map((item) => [item.projectId, item.total]),
      );
      const data = rows.map((row) => {
        const findingAgg = findingsByProject.get(row.id);
        return {
          ...row,
          memberIds: membersByProject.get(row.id) ?? [],
          findingsCount: findingAgg?.total ?? 0,
          highCritFindingsCount: findingAgg?.highCrit ?? 0,
          factsCount: factsByProject.get(row.id) ?? 0,
          sessionsCount: sessionsByProject.get(row.id) ?? 0,
        };
      });
      return { data, total: count[0].total, page: query.page, pageSize: query.pageSize };
    },
  );
  app.post(
    '/api/v1/projects',
    { schema: { tags: ['Projects'], body: projectInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:write');
      const { memberIds, ...input } = projectInputSchema.parse(request.body);
      const { endpoint, allowedTargets } = normalizeProjectTargets(
        input.endpoint,
        input.allowedTargets,
      );
      const uniqueMembers = Array.from(
        new Set((memberIds ?? []).map((id) => id.trim()).filter((id) => id && id !== actor.id)),
      );
      const result = await db.transaction(async (transaction) => {
        const [record] = await transaction
          .insert(projects)
          .values({
            ...input,
            endpoint,
            allowedTargets,
            id: crypto.randomUUID(),
            createdBy: actor.id,
          })
          .returning();
        if (uniqueMembers.length > 0) {
          await transaction
            .insert(projectMembers)
            .values(uniqueMembers.map((userId) => ({ projectId: record.id, userId })))
            .onConflictDoNothing();
        }
        await transaction.insert(auditLogs).values(audit(request, 'project.create', record.id));
        return { ...record, memberIds: uniqueMembers };
      });
      return reply.code(201).send(result);
    },
  );
  const batchInput = z.object({ ids: z.array(z.string().min(1)).min(1).max(1000) });
  app.post(
    '/api/v1/projects/batch-archive',
    { schema: { tags: ['Projects'], body: batchInput } },
    async (request) => {
      const actor = requirePermission(request, 'projects:write');
      const ids = [...new Set(batchInput.parse(request.body).ids)];
      await db.transaction(async (transaction) => {
        const permitted = await transaction
          .select({ id: projects.id })
          .from(projects)
          .where(projectAccess(actor));
        if (ids.some((id) => !permitted.some((record) => record.id === id)))
          throw new HttpError(404, 'NOT_FOUND', '部分项目不存在或没有访问权限');
        for (const id of ids) {
          await transaction
            .update(projects)
            .set({ archived: true, updatedAt: new Date() })
            .where(eq(projects.id, id));
          await transaction.insert(auditLogs).values(audit(request, 'project.archive', id));
        }
      });
      return { ok: true };
    },
  );
  app.get(
    '/api/v1/projects/:id',
    { schema: { tags: ['Projects'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const project = await assertProjectAccess(db, actor, idParamsSchema.parse(request.params).id);
      const memberRows = await db
        .select({ userId: projectMembers.userId })
        .from(projectMembers)
        .where(eq(projectMembers.projectId, project.id));
      return { ...project, memberIds: memberRows.map((row) => row.userId) };
    },
  );
  app.patch(
    '/api/v1/projects/:id',
    { schema: { tags: ['Projects'], params: idParamsSchema, body: projectPatchSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:write');
      const { id } = idParamsSchema.parse(request.params);
      const existing = await assertProjectAccess(db, actor, id);
      const { memberIds, ...patch } = projectPatchSchema.parse(request.body);
      const canManageVisibility = existing.createdBy === actor.id || isWorkspaceAdmin(actor);
      if (
        (patch.visibility !== undefined && patch.visibility !== existing.visibility) ||
        memberIds !== undefined
      ) {
        if (!canManageVisibility) {
          throw new HttpError(403, 'FORBIDDEN', '仅项目创建者或管理员可调整可见范围与协作成员');
        }
      }
      const nextPatch: Record<string, unknown> = { ...patch, updatedAt: new Date() };
      if (patch.allowedTargets !== undefined || patch.endpoint !== undefined) {
        if (patch.allowedTargets !== undefined) {
          const cleaned = Array.from(
            new Set(patch.allowedTargets.map((item) => item.trim()).filter(Boolean)),
          );
          nextPatch.allowedTargets = cleaned;
          nextPatch.endpoint =
            patch.endpoint !== undefined ? patch.endpoint.trim() : cleaned[0] || '';
        } else if (patch.endpoint !== undefined) {
          const trimmed = patch.endpoint.trim();
          nextPatch.endpoint = trimmed;
          if (!existing.allowedTargets?.length && trimmed) {
            nextPatch.allowedTargets = [trimmed];
          }
        }
      }
      return db.transaction(async (transaction) => {
        const [record] = await transaction
          .update(projects)
          .set(nextPatch)
          .where(eq(projects.id, id))
          .returning();
        if (memberIds !== undefined) {
          const uniqueMembers = Array.from(
            new Set(memberIds.map((uid) => uid.trim()).filter((uid) => uid && uid !== existing.createdBy)),
          );
          await transaction.delete(projectMembers).where(eq(projectMembers.projectId, id));
          if (uniqueMembers.length > 0) {
            await transaction
              .insert(projectMembers)
              .values(uniqueMembers.map((userId) => ({ projectId: id, userId })))
              .onConflictDoNothing();
          }
        }
        const memberRows = await transaction
          .select({ userId: projectMembers.userId })
          .from(projectMembers)
          .where(eq(projectMembers.projectId, id));
        await transaction.insert(auditLogs).values(audit(request, 'project.update', id));
        return { ...record, memberIds: memberRows.map((row) => row.userId) };
      });
    },
  );

  app.delete(
    '/api/v1/projects/:id',
    { schema: { tags: ['Projects'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:write');
      const { id } = idParamsSchema.parse(request.params);
      const existing = await assertProjectAccess(db, actor, id);
      if (existing.createdBy !== actor.id && !isWorkspaceAdmin(actor)) {
        throw new HttpError(403, 'FORBIDDEN', '仅项目创建者或工作空间管理员可彻底删除项目');
      }
      if (!existing.archived) {
        throw new HttpError(409, 'PROJECT_ARCHIVE_REQUIRED', '请先归档该项目，再执行彻底删除');
      }
      await db.transaction(async (transaction) => {
        await transaction
          .update(conversations)
          .set({ projectId: null, updatedAt: new Date() })
          .where(eq(conversations.projectId, id));
        await transaction.delete(findings).where(eq(findings.project_id, id));
        await transaction.delete(factEdges).where(eq(factEdges.project_id, id));
        await transaction.delete(projectFacts).where(eq(projectFacts.project_id, id));
        await transaction.delete(projects).where(eq(projects.id, id));
        await transaction.insert(auditLogs).values(audit(request, 'project.delete', id));
      });
      await rm(path.join(config.dataDirectory, 'project-files', id), {
        recursive: true,
        force: true,
      }).catch(() => {});
      return { ok: true };
    },
  );

  app.get(
    '/api/v1/projects/:id/mention-items',
    { schema: { tags: ['Projects'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);

      const [findingRows, factRows, fileRows, reportRows] = await Promise.all([
        db
          .select({
            id: findings.id,
            title: findings.title,
            severity: findings.severity,
            status: findings.status,
            target: findings.target,
          })
          .from(findings)
          .where(eq(findings.project_id, id))
          .orderBy(desc(findings.updated_at), desc(findings.created_at))
          .limit(100),
        db
          .select({
            id: projectFacts.id,
            factKey: projectFacts.fact_key,
            category: projectFacts.category,
            summary: projectFacts.summary,
            confidence: projectFacts.confidence,
          })
          .from(projectFacts)
          .where(eq(projectFacts.project_id, id))
          .orderBy(desc(projectFacts.updated_at), desc(projectFacts.created_at))
          .limit(150),
        db
          .select({
            id: projectFiles.id,
            filename: projectFiles.filename,
            size: projectFiles.size,
            note: projectFiles.note,
          })
          .from(projectFiles)
          .where(eq(projectFiles.projectId, id))
          .orderBy(desc(projectFiles.createdAt))
          .limit(100),
        db
          .select({
            id: projectReports.id,
            title: projectReports.title,
            currentVersion: projectReports.currentVersion,
          })
          .from(projectReports)
          .where(eq(projectReports.projectId, id))
          .orderBy(desc(projectReports.updatedAt), desc(projectReports.createdAt))
          .limit(50),
      ]);

      const formatBytes = (bytes: number) => {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
      };

      const items: ProjectMentionItem[] = [
        ...findingRows.map((row) => ({
          kind: 'finding' as const,
          id: row.id,
          title: row.title,
          subtitle: row.target || row.status,
          badge: row.severity,
        })),
        ...factRows.map((row) => ({
          kind: 'fact' as const,
          id: row.id,
          title: row.summary || row.factKey,
          subtitle: row.factKey,
          badge: row.category,
        })),
        ...fileRows.map((row) => ({
          kind: 'file' as const,
          id: row.id,
          title: row.filename,
          subtitle: row.note || formatBytes(row.size),
          badge: formatBytes(row.size),
        })),
        ...reportRows.map((row) => ({
          kind: 'report' as const,
          id: row.id,
          title: row.title,
          subtitle: row.currentVersion > 0 ? `最新版本 v${row.currentVersion}` : '草稿报告',
          badge: row.currentVersion > 0 ? `v${row.currentVersion}` : '草稿',
          meta: { currentVersion: row.currentVersion },
        })),
      ];

      return { projectId: id, items };
    },
  );

  // ── Project Goals CRUD ──────────────────────────────────────────────────────
  app.get(
    '/api/v1/projects/:id/goals',
    { schema: { tags: ['Projects'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const rows = await db
        .select()
        .from(projectGoals)
        .where(eq(projectGoals.projectId, id))
        .orderBy(desc(projectGoals.priority), desc(projectGoals.updatedAt));
      return { projectId: id, data: rows };
    },
  );

  app.post(
    '/api/v1/projects/:id/goals',
    { schema: { tags: ['Projects'], params: idParamsSchema, body: projectGoalInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:write');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const body = projectGoalInputSchema.parse(request.body);
      const goalId = crypto.randomUUID();
      const [created] = await db
        .insert(projectGoals)
        .values({
          id: goalId,
          projectId: id,
          title: body.title,
          vulnClass: body.vulnClass,
          status: body.status,
          priority: body.priority,
          linkedFindingIds: body.linkedFindingIds,
          createdBy: actor.id,
        })
        .returning();
      await db.insert(auditLogs).values(audit(request, 'project.goal.create', goalId, { projectId: id }));
      return reply.code(201).send(created);
    },
  );

  app.patch(
    '/api/v1/projects/:id/goals/:goalId',
    {
      schema: {
        tags: ['Projects'],
        params: z.object({ id: z.string().min(1), goalId: z.string().min(1) }),
        body: projectGoalPatchSchema,
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'projects:write');
      const { id, goalId } = z.object({ id: z.string().min(1), goalId: z.string().min(1) }).parse(request.params);
      await assertProjectAccess(db, actor, id);
      const patch = projectGoalPatchSchema.parse(request.body);
      const [updated] = await db
        .update(projectGoals)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(projectGoals.id, goalId), eq(projectGoals.projectId, id)))
        .returning();
      if (!updated) throw new HttpError(404, 'GOAL_NOT_FOUND', '项目目标不存在');
      await db.insert(auditLogs).values(audit(request, 'project.goal.update', goalId, { projectId: id }));
      return updated;
    },
  );

  app.delete(
    '/api/v1/projects/:id/goals/:goalId',
    {
      schema: {
        tags: ['Projects'],
        params: z.object({ id: z.string().min(1), goalId: z.string().min(1) }),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'projects:write');
      const { id, goalId } = z.object({ id: z.string().min(1), goalId: z.string().min(1) }).parse(request.params);
      await assertProjectAccess(db, actor, id);
      const [deleted] = await db
        .delete(projectGoals)
        .where(and(eq(projectGoals.id, goalId), eq(projectGoals.projectId, id)))
        .returning();
      if (!deleted) throw new HttpError(404, 'GOAL_NOT_FOUND', '项目目标不存在');
      await db.insert(auditLogs).values(audit(request, 'project.goal.delete', goalId, { projectId: id }));
      return { deleted: true, id: goalId };
    },
  );

  // ── Project Constraints CRUD ────────────────────────────────────────────────
  app.get(
    '/api/v1/projects/:id/constraints',
    { schema: { tags: ['Projects'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const rows = await db
        .select()
        .from(projectConstraints)
        .where(eq(projectConstraints.projectId, id))
        .orderBy(desc(projectConstraints.createdAt));
      return { projectId: id, data: rows };
    },
  );

  app.post(
    '/api/v1/projects/:id/constraints',
    { schema: { tags: ['Projects'], params: idParamsSchema, body: projectConstraintInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:write');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const body = projectConstraintInputSchema.parse(request.body);
      const constraintId = crypto.randomUUID();
      const [created] = await db
        .insert(projectConstraints)
        .values({
          id: constraintId,
          projectId: id,
          kind: body.kind,
          text: body.text,
          origin: body.origin,
          createdBy: actor.id,
        })
        .returning();
      await db.insert(auditLogs).values(audit(request, 'project.constraint.create', constraintId, { projectId: id }));
      return reply.code(201).send(created);
    },
  );

  app.delete(
    '/api/v1/projects/:id/constraints/:constraintId',
    {
      schema: {
        tags: ['Projects'],
        params: z.object({ id: z.string().min(1), constraintId: z.string().min(1) }),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'projects:write');
      const { id, constraintId } = z
        .object({ id: z.string().min(1), constraintId: z.string().min(1) })
        .parse(request.params);
      await assertProjectAccess(db, actor, id);
      const [deleted] = await db
        .delete(projectConstraints)
        .where(and(eq(projectConstraints.id, constraintId), eq(projectConstraints.projectId, id)))
        .returning();
      if (!deleted) throw new HttpError(404, 'CONSTRAINT_NOT_FOUND', '操作约束不存在');
      await db.insert(auditLogs).values(audit(request, 'project.constraint.delete', constraintId, { projectId: id }));
      return { deleted: true, id: constraintId };
    },
  );

  // ── Project Templates Library CRUD ─────────────────────────────────────────
  app.get(
    '/api/v1/project-templates',
    { schema: { tags: ['Projects'] } },
    async (request) => {
      requirePermission(request, 'projects:read');
      const data = await db
        .select()
        .from(projectTemplates)
        .orderBy(desc(projectTemplates.updatedAt), projectTemplates.name);
      return { data };
    },
  );

  app.post(
    '/api/v1/project-templates',
    { schema: { tags: ['Projects'], body: projectTemplateInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:write');
      const input = projectTemplateInputSchema.parse(request.body);
      const id = crypto.randomUUID();
      const [created] = await db
        .insert(projectTemplates)
        .values({
          id,
          name: input.name,
          description: input.description,
          defaultProjectName: input.defaultProjectName,
          goal: input.goal,
          constraints: input.constraints,
          remark: input.remark,
          createdBy: actor.id,
        })
        .returning();
      await db.insert(auditLogs).values(audit(request, 'project.template.create', id));
      return reply.code(201).send(created);
    },
  );

  app.patch(
    '/api/v1/project-templates/:id',
    { schema: { tags: ['Projects'], params: idParamsSchema, body: projectTemplatePatchSchema } },
    async (request) => {
      requirePermission(request, 'projects:write');
      const { id } = idParamsSchema.parse(request.params);
      const patch = projectTemplatePatchSchema.parse(request.body);
      const [updated] = await db
        .update(projectTemplates)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(projectTemplates.id, id))
        .returning();
      if (!updated) throw new HttpError(404, 'NOT_FOUND', '项目模板不存在');
      await db.insert(auditLogs).values(audit(request, 'project.template.update', id));
      return updated;
    },
  );

  app.delete(
    '/api/v1/project-templates/:id',
    { schema: { tags: ['Projects'], params: idParamsSchema } },
    async (request, reply) => {
      requirePermission(request, 'projects:write');
      const { id } = idParamsSchema.parse(request.params);
      const [deleted] = await db
        .delete(projectTemplates)
        .where(eq(projectTemplates.id, id))
        .returning();
      if (!deleted) throw new HttpError(404, 'NOT_FOUND', '项目模板不存在');
      await db.insert(auditLogs).values(audit(request, 'project.template.delete', id));
      return reply.code(204).send();
    },
  );

  // ── Project Overview Aggregation ────────────────────────────────────────────
  app.get(
    '/api/v1/projects/:id/overview',
    { schema: { tags: ['Projects'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const project = await assertProjectAccess(db, actor, id);

      const [goalRows, constraintRows, factRows, findingRows, convRows] = await Promise.all([
        db
          .select()
          .from(projectGoals)
          .where(eq(projectGoals.projectId, id))
          .orderBy(desc(projectGoals.priority), desc(projectGoals.updatedAt)),
        db
          .select()
          .from(projectConstraints)
          .where(eq(projectConstraints.projectId, id))
          .orderBy(desc(projectConstraints.createdAt)),
        db
          .select({
            graphLayer: projectFacts.graph_layer,
            explorationState: projectFacts.exploration_state,
            category: projectFacts.category,
          })
          .from(projectFacts)
          .where(and(eq(projectFacts.project_id, id), eq(projectFacts.status, 'active'))),
        db
          .select({
            severity: findings.severity,
            status: findings.status,
          })
          .from(findings)
          .where(eq(findings.project_id, id)),
        db
          .select({ id: conversations.id })
          .from(conversations)
          .where(eq(conversations.projectId, id)),
      ]);

      const convIds = convRows.map((c) => c.id);
      let totalInput = 0;
      let totalOutput = 0;
      let totalCacheRead = 0;
      let totalRuns = 0;
      let activeRuns = 0;
      if (convIds.length > 0) {
        const runRows = await db
          .select({ status: runs.status, usage: runs.usage })
          .from(runs)
          .where(inArray(runs.conversationId, convIds));
        totalRuns = runRows.length;
        for (const r of runRows) {
          if (['queued', 'running', 'awaiting_approval', 'pausing'].includes(r.status)) {
            activeRuns += 1;
          }
          const u = (r.usage ?? {}) as Record<string, unknown>;
          totalInput += Number(u.input ?? u.inputTokens ?? 0) || 0;
          totalOutput += Number(u.output ?? u.outputTokens ?? 0) || 0;
          totalCacheRead += Number(u.cacheRead ?? u.cacheReadTokens ?? 0) || 0;
        }
      }

      const assets = factRows.filter((f) => f.graphLayer === 'asset');
      const testedAssets = assets.filter((f) => f.explorationState !== 'unexplored').length;
      const coveragePct =
        assets.length > 0 ? Math.round((testedAssets / assets.length) * 100) : null;

      const severityCounts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
      let unresolvedHighCritical = 0;
      let fixedCount = 0;
      let confirmedCount = 0;
      for (const f of findingRows) {
        const key = f.severity as keyof typeof severityCounts;
        if (key in severityCounts) severityCounts[key] += 1;
        if (f.status === 'fixed' || f.status === 'resolved') fixedCount += 1;
        if (f.status === 'confirmed') confirmedCount += 1;
        if (
          (f.severity === 'critical' || f.severity === 'high') &&
          ['open', 'pending', 'in_progress', 'confirmed'].includes(f.status)
        ) {
          unresolvedHighCritical += 1;
        }
      }

      const denomCache = totalInput + totalCacheRead;
      const cacheHitRate = denomCache > 0 ? Math.round((totalCacheRead / denomCache) * 100) : null;

      return {
        projectId: id,
        goal: project.goal ?? '',
        constraintsText: project.constraints ?? '',
        remark: project.remark ?? '',
        scopeTargets: project.allowedTargets ?? (project.endpoint ? [project.endpoint] : []),
        goals: {
          total: goalRows.length,
          open: goalRows.filter((g) => g.status === 'open').length,
          met: goalRows.filter((g) => g.status === 'met').length,
          abandoned: goalRows.filter((g) => g.status === 'abandoned').length,
          items: goalRows,
        },
        constraints: constraintRows,
        coverage: {
          totalAssets: assets.length,
          testedAssets,
          pct: coveragePct,
          explorationFacts: factRows.filter((f) => f.graphLayer !== 'asset').length,
          ruledOut: factRows.filter((f) => f.explorationState === 'ruled_out').length,
        },
        findings: {
          total: findingRows.length,
          unresolvedHighCritical,
          fixedCount,
          confirmedCount,
          bySeverity: severityCounts,
        },
        tokens: {
          input: totalInput,
          output: totalOutput,
          cacheRead: totalCacheRead,
          cacheHitRate,
          totalRuns,
          activeRuns,
          conversationsCount: convRows.length,
        },
      };
    },
  );

  // ── Project Broadcast Timeline ──────────────────────────────────────────────
  app.get(
    '/api/v1/projects/:id/broadcast',
    {
      schema: {
        tags: ['Projects'],
        params: idParamsSchema,
        querystring: z.object({
          kinds: z.string().max(200).optional(),
          q: z.string().max(200).default(''),
          limit: z.coerce.number().int().min(1).max(200).default(80),
        }),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const query = z
        .object({
          kinds: z.string().max(200).optional(),
          q: z.string().max(200).default(''),
          limit: z.coerce.number().int().min(1).max(200).default(80),
        })
        .parse(request.query);

      const allowedKinds = query.kinds
        ? new Set(
            query.kinds
              .split(',')
              .map((k) => k.trim())
              .filter(Boolean),
          )
        : null;
      const needle = query.q.trim().toLowerCase();

      const needsFacts =
        !allowedKinds ||
        ['goal', 'intent', 'fact', 'asset', 'hint', 'digest'].some((k) => allowedKinds.has(k));

      const [factRows, findingRows] = await Promise.all([
        needsFacts
          ? db
              .select()
              .from(projectFacts)
              .where(eq(projectFacts.project_id, id))
              .orderBy(desc(projectFacts.updated_at))
              .limit(250)
          : Promise.resolve([]),
        !allowedKinds || allowedKinds.has('finding')
          ? db
              .select()
              .from(findings)
              .where(eq(findings.project_id, id))
              .orderBy(desc(findings.updated_at))
              .limit(150)
          : Promise.resolve([]),
      ]);

      type BroadcastKind = 'goal' | 'intent' | 'fact' | 'finding' | 'hint' | 'digest';
      type BroadcastItem = {
        id: string;
        kind: BroadcastKind;
        nodeKey: string;
        state: string;
        title: string;
        summary: string;
        detail: string;
        badge: string;
        timestamp: string;
      };

      const resolveFactKind = (nodeKind: string | null | undefined): BroadcastKind => {
        if (nodeKind === 'goal') return 'goal';
        if (nodeKind === 'intent') return 'intent';
        if (nodeKind === 'hint') return 'hint';
        if (nodeKind === 'digest') return 'digest';
        if (nodeKind === 'finding') return 'finding';
        return 'fact';
      };

      const linkedFindingIds = new Set(findingRows.map((v) => v.id));

      const events: BroadcastItem[] = [
        ...factRows
          .filter((f) => {
            if (f.node_kind === 'finding' && f.related_vulnerability_id && linkedFindingIds.has(f.related_vulnerability_id)) {
              return false;
            }
            const k = resolveFactKind(f.node_kind);
            if (!allowedKinds) return true;
            if (allowedKinds.has(k)) return true;
            if (k === 'fact' && allowedKinds.has('asset') && f.graph_layer === 'asset') return true;
            return false;
          })
          .map((f) => {
            const k = resolveFactKind(f.node_kind);
            return {
              id: `fact:${f.id}`,
              kind: k,
              nodeKey: f.fact_key,
              state: k === 'hint' ? 'adopted' : k === 'digest' ? 'compacted' : f.exploration_state,
              title: f.summary || f.fact_key,
              summary: f.body ? f.body.slice(0, 180) : '',
              detail: f.body || '',
              badge: f.category,
              timestamp: f.updated_at.toISOString(),
            };
          }),
        ...findingRows.map((v) => ({
          id: `finding:${v.id}`,
          kind: 'finding' as const,
          nodeKey: `F-${v.id.slice(0, 6)}`,
          state: v.status,
          title: v.title,
          summary: v.target || v.type || v.description.slice(0, 140),
          detail: [v.target ? `目标：${v.target}` : '', v.description].filter(Boolean).join('\n\n'),
          badge: v.severity,
          timestamp: v.updated_at.toISOString(),
        })),
      ]
        .filter((item) => {
          if (!needle) return true;
          return (
            item.title.toLowerCase().includes(needle) ||
            item.summary.toLowerCase().includes(needle) ||
            item.nodeKey.toLowerCase().includes(needle) ||
            item.badge.toLowerCase().includes(needle)
          );
        })
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .slice(0, query.limit);

      return { projectId: id, total: events.length, items: events };
    },
  );
}
