import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, inArray, or, sql, desc } from 'drizzle-orm';
import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import {
  projectFacts,
  factEdges,
  findings,
  projects,
  conversations,
  runs,
  artifacts,
  toolCalls,
  auditLogs,
} from '@sentinelforge/database/schema';
import {
  knowledgeInputSchema,
  idParamsSchema,
  projectReportRequestSchema,
} from '@sentinelforge/contracts';
import { requirePermission, HttpError, type Services } from '../context.js';
import { assertProjectAccess, projectAccess, audit } from '../access.js';
import { ArtifactStorage } from '../storage.js';
import { redact } from '@sentinelforge/core';

export async function knowledgeRoutes(app: FastifyInstance, services: Services) {
  const { db, config } = services;
  const storage = new ArtifactStorage(services);
  const knowledgeQuery = z.object({
    projectId: z.string().min(1).optional(),
    view: z.enum(['full', 'overview']).default('full'),
  });
  app.get(
    '/api/v1/knowledge',
    { schema: { tags: ['Knowledge'], querystring: knowledgeQuery } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const query = knowledgeQuery.parse(request.query);
      const ids = query.projectId
        ? [(await assertProjectAccess(db, actor, query.projectId)).id]
        : (
            await db
              .select({ id: projects.id })
              .from(projects)
              .where(
                and(
                  projectAccess(actor),
                  query.view === 'overview' ? eq(projects.archived, false) : undefined,
                ),
              )
          ).map((record) => record.id);
      if (!ids.length)
        return {
          facts: [],
          edges: [],
          findings: [],
          ...(query.view === 'overview'
            ? { summary: { factCount: 0, findingCounts: [], projectCounts: [] } }
            : {}),
        };
      if (query.view === 'overview') {
        const [records, counts, factCounts, findingCounts] = await Promise.all([
          db
            .select({
              id: findings.id,
              project_id: findings.project_id,
              conversation_id: findings.conversation_id,
              run_id: findings.run_id,
              title: findings.title,
              description: findings.description,
              severity: findings.severity,
              status: findings.status,
              type: findings.type,
              target: findings.target,
              remark: findings.remark,
              evidence_version: findings.evidence_version,
              report_evidence_version: findings.report_evidence_version,
              node_id: findings.node_id,
              conversation_tag: findings.conversation_tag,
              task_tag: findings.task_tag,
              created_at: findings.created_at,
              updated_at: findings.updated_at,
            })
            .from(findings)
            .where(
              and(
                inArray(findings.project_id, ids),
                inArray(findings.status, ['open', 'confirmed']),
              ),
            )
            .orderBy(
              sql`case ${findings.severity} when 'critical' then 0 when 'high' then 1 when 'medium' then 2 when 'low' then 3 else 4 end`,
              desc(findings.updated_at),
            )
            .limit(100),
          db
            .select({
              severity: findings.severity,
              status: findings.status,
              count: sql<number>`count(*)::int`,
            })
            .from(findings)
            .where(inArray(findings.project_id, ids))
            .groupBy(findings.severity, findings.status),
          db
            .select({ projectId: projectFacts.project_id, count: sql<number>`count(*)::int` })
            .from(projectFacts)
            .where(and(inArray(projectFacts.project_id, ids), eq(projectFacts.status, 'active')))
            .groupBy(projectFacts.project_id),
          db
            .select({
              projectId: findings.project_id,
              count: sql<number>`count(*)::int`,
              unresolvedHigh: sql<number>`count(*) filter (where ${findings.severity} in ('critical','high') and ${findings.status} in ('open','confirmed'))::int`,
            })
            .from(findings)
            .where(inArray(findings.project_id, ids))
            .groupBy(findings.project_id),
        ]);
        return {
          facts: [],
          edges: [],
          findings: records,
          summary: {
            factCount: factCounts.reduce((sum, row) => sum + row.count, 0),
            findingCounts: counts,
            projectCounts: ids.map((id) => ({
              projectId: id,
              factCount: factCounts.find((row) => row.projectId === id)?.count ?? 0,
              findingCount: findingCounts.find((row) => row.projectId === id)?.count ?? 0,
              unresolvedHigh:
                findingCounts.find((row) => row.projectId === id)?.unresolvedHigh ?? 0,
            })),
          },
        };
      }
      const [facts, edges, records] = await Promise.all([
        db.select().from(projectFacts).where(inArray(projectFacts.project_id, ids)),
        db.select().from(factEdges).where(inArray(factEdges.project_id, ids)),
        db.select().from(findings).where(inArray(findings.project_id, ids)),
      ]);
      return { facts, edges, findings: records };
    },
  );
  app.post(
    '/api/v1/projects/:id/knowledge',
    { schema: { tags: ['Knowledge'], params: idParamsSchema, body: knowledgeInputSchema } },
    async (request) => {
      const actor = requirePermission(request, 'findings:write');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const input = knowledgeInputSchema.parse(request.body);
      if (
        [...input.facts, ...input.edges, ...input.findings].some(
          (record) => record.project_id && record.project_id !== id,
        )
      )
        throw new HttpError(400, 'PROJECT_MISMATCH', '数据的项目归属不一致');
      await db.transaction(async (transaction) => {
        for (const record of [...input.facts, ...input.findings]) {
          const sessionId =
            'source_conversation_id' in record
              ? record.source_conversation_id
              : 'conversation_id' in record
                ? record.conversation_id
                : undefined;
          if (sessionId) {
            const [session] = await transaction
              .select()
              .from(conversations)
              .where(and(eq(conversations.id, sessionId), eq(conversations.projectId, id)));
            if (!session) throw new HttpError(400, 'INVALID_SOURCE', '来源会话不属于当前项目');
          }
          if ('run_id' in record && record.run_id) {
            const [source] = await transaction
              .select()
              .from(runs)
              .innerJoin(conversations, eq(conversations.id, runs.conversationId))
              .where(and(eq(runs.id, record.run_id), eq(conversations.projectId, id)));
            if (!source) throw new HttpError(400, 'INVALID_SOURCE', '来源任务不属于当前项目');
          }
        }
        if (input.deletedFindings.length) {
          await transaction
            .delete(findings)
            .where(and(eq(findings.project_id, id), inArray(findings.id, input.deletedFindings)));
          await transaction
            .update(projectFacts)
            .set({ related_vulnerability_id: null })
            .where(
              and(
                eq(projectFacts.project_id, id),
                inArray(projectFacts.related_vulnerability_id, input.deletedFindings),
              ),
            );
        }
        for (const record of input.findings) {
          const values = { ...record, project_id: id, updated_at: new Date() };
          const result = await transaction
            .insert(findings)
            .values(values)
            .onConflictDoUpdate({
              target: findings.id,
              set: values,
              setWhere: eq(findings.project_id, id),
            })
            .returning({ id: findings.id });
          if (!result.length) throw new HttpError(409, 'ID_CONFLICT', '记录 ID 已被使用');
        }
        if (input.deletedFacts.length) {
          const removed = await transaction
            .delete(projectFacts)
            .where(
              and(eq(projectFacts.project_id, id), inArray(projectFacts.id, input.deletedFacts)),
            )
            .returning({ key: projectFacts.fact_key });
          if (removed.length)
            await transaction.delete(factEdges).where(
              and(
                eq(factEdges.project_id, id),
                or(
                  inArray(
                    factEdges.source_fact_key,
                    removed.map((record) => record.key),
                  ),
                  inArray(
                    factEdges.target_fact_key,
                    removed.map((record) => record.key),
                  ),
                ),
              ),
            );
        }
        for (const record of input.facts) {
          if (record.related_vulnerability_id) {
            const [finding] = await transaction
              .select({ id: findings.id })
              .from(findings)
              .where(
                and(eq(findings.id, record.related_vulnerability_id), eq(findings.project_id, id)),
              );
            if (!finding) throw new HttpError(400, 'INVALID_FINDING', '关联漏洞不属于当前项目');
          }
          const [previous] = await transaction
            .select()
            .from(projectFacts)
            .where(and(eq(projectFacts.id, record.id), eq(projectFacts.project_id, id)));
          const values = { ...record, project_id: id, updated_at: new Date() };
          const result = await transaction
            .insert(projectFacts)
            .values(values)
            .onConflictDoUpdate({
              target: projectFacts.id,
              set: values,
              setWhere: eq(projectFacts.project_id, id),
            })
            .returning({ id: projectFacts.id });
          if (!result.length) throw new HttpError(409, 'ID_CONFLICT', '记录 ID 已被使用');
          if (previous && previous.fact_key !== record.fact_key) {
            await transaction
              .update(factEdges)
              .set({ source_fact_key: record.fact_key })
              .where(
                and(eq(factEdges.project_id, id), eq(factEdges.source_fact_key, previous.fact_key)),
              );
            await transaction
              .update(factEdges)
              .set({ target_fact_key: record.fact_key })
              .where(
                and(eq(factEdges.project_id, id), eq(factEdges.target_fact_key, previous.fact_key)),
              );
          }
        }
        if (input.deletedEdges.length)
          await transaction
            .delete(factEdges)
            .where(and(eq(factEdges.project_id, id), inArray(factEdges.id, input.deletedEdges)));
        const keys = new Set(
          (
            await transaction
              .select({ key: projectFacts.fact_key })
              .from(projectFacts)
              .where(eq(projectFacts.project_id, id))
          ).map((record) => record.key),
        );
        for (const record of input.edges) {
          if (!keys.has(record.source_fact_key) || !keys.has(record.target_fact_key))
            throw new HttpError(400, 'INVALID_EDGE', '关系两端的事实必须属于当前项目');
          const values = { ...record, project_id: id };
          const result = await transaction
            .insert(factEdges)
            .values(values)
            .onConflictDoUpdate({
              target: factEdges.id,
              set: values,
              setWhere: eq(factEdges.project_id, id),
            })
            .returning({ id: factEdges.id });
          if (!result.length) throw new HttpError(409, 'ID_CONFLICT', '记录 ID 已被使用');
        }
        await transaction.insert(auditLogs).values(audit(request, 'knowledge.update', id));
      });
      return { saved: true };
    },
  );
  const handleExportReport = async (
    request: FastifyRequest,
    reply: FastifyReply,
    options: {
      format: 'markdown' | 'json' | 'archive';
      title?: string;
      findingIds?: string[];
      factIds?: string[];
      includeFacts?: boolean;
    },
  ) => {
    const actor = requirePermission(request, 'reports:export');
    const { id } = idParamsSchema.parse(request.params);
    const project = await assertProjectAccess(db, actor, id);
    const format = options.format;
    const includeFacts = options.includeFacts !== false;
    const reportTitle = options.title?.trim() || project.name;
    const [allFacts, allEdges, allRecords, files, executions] = await Promise.all([
      db.select().from(projectFacts).where(eq(projectFacts.project_id, id)),
      db.select().from(factEdges).where(eq(factEdges.project_id, id)),
      db.select().from(findings).where(eq(findings.project_id, id)),
      db
        .select({ artifact: artifacts })
        .from(artifacts)
        .innerJoin(conversations, eq(conversations.id, artifacts.conversationId))
        .where(eq(conversations.projectId, id)),
      db
        .select({
          id: runs.id,
          conversationId: runs.conversationId,
          retryOf: runs.retryOf,
          status: runs.status,
          content: runs.content,
          output: runs.output,
          modelId: runs.modelId,
          agentId: runs.agentId,
          createdAt: runs.createdAt,
          completedAt: runs.completedAt,
        })
        .from(runs)
        .innerJoin(conversations, eq(conversations.id, runs.conversationId))
        .where(eq(conversations.projectId, id)),
    ]);

    const selectedFindingIds = options.findingIds ? new Set(options.findingIds) : null;
    const records = selectedFindingIds
      ? allRecords.filter((item) => selectedFindingIds.has(item.id))
      : allRecords;

    const selectedFactIds = options.factIds ? new Set(options.factIds) : null;
    const facts = !includeFacts
      ? []
      : selectedFactIds
        ? allFacts.filter((item) => selectedFactIds.has(item.id))
        : allFacts;

    const includedFactKeys = new Set(facts.map((fact) => fact.fact_key));
    const edges = allEdges.filter(
      (edge) =>
        includedFactKeys.has(edge.source_fact_key) && includedFactKeys.has(edge.target_fact_key),
    );

    const calls = executions.length
      ? await db
          .select()
          .from(toolCalls)
          .where(
            inArray(
              toolCalls.runId,
              executions.map((run) => run.id),
            ),
          )
      : [];
    const report = {
      title: reportTitle,
      exportedAt: new Date().toISOString(),
      project,
      facts,
      edges,
      findings: records,
      runs: executions,
      toolCalls: calls.map((call) => ({ ...call, arguments: redact(call.arguments) })),
      artifacts: files.map(({ artifact: { storageKey: _key, ...record } }) => record),
    };
    await db.insert(auditLogs).values(audit(request, 'report.export', id));
    const safeFileStem = reportTitle.replace(/[\\/:*?"<>|\r\n]+/g, '-').slice(0, 80) || id;
    const encodedDisposition = (ext: string) =>
      `attachment; filename="${id}-report.${ext}"; filename*=UTF-8''${encodeURIComponent(`${safeFileStem}.${ext}`)}`;
    if (format === 'json')
      return reply
        .header('Content-Disposition', encodedDisposition('json'))
        .send(report);

    const projectTargets = Array.from(
      new Set([
        ...(project.endpoint ? [project.endpoint] : []),
        ...(project.allowedTargets ?? []),
      ]),
    );
    const mdSections: string[] = [
      `# ${reportTitle}`,
      `生成时间：${report.exportedAt}`,
      ...(projectTargets.length ? [`关联目标：${projectTargets.join('、')}`] : []),
      ...(project.remark?.trim() ? [`## 项目说明\n\n${project.remark.trim()}`] : []),
      '## 漏洞发现',
      ...(records.length
        ? records.map((record) =>
            [
              `### ${record.title}`,
              `- 严重程度：${record.severity}`,
              `- 当前状态：${record.status}`,
              ...(record.target ? [`- 影响目标：${record.target}`] : []),
              record.description,
              ...(record.reproduction_steps ? [`#### 复现步骤\n\n${record.reproduction_steps}`] : []),
              ...(record.evidence ? [`#### 证据\n\n${record.evidence}`] : []),
              ...(record.recommendation ? [`#### 修复建议\n\n${record.recommendation}`] : []),
            ]
              .filter(Boolean)
              .join('\n\n'),
          )
        : ['_本次导出未包含漏洞记录。_']),
    ];
    if (includeFacts && facts.length > 0) {
      mdSections.push(
        '## 项目事实',
        ...facts.map(
          (fact) =>
            `### ${fact.fact_key} · ${fact.summary}\n\n${fact.body}\n\n可信度：${fact.confidence}`,
        ),
      );
    }
    const markdown = mdSections.join('\n\n');
    if (format === 'markdown')
      return reply
        .type('text/markdown; charset=utf-8')
        .header('Content-Disposition', encodedDisposition('md'))
        .send(markdown);
    if (files.reduce((sum, item) => sum + item.artifact.size, 0) > 64 * 1024 * 1024)
      throw new HttpError(413, 'ARCHIVE_TOO_LARGE', '归档超过 64 MB，请分别下载附件');
    const archive: Record<string, Uint8Array> = {
      'manifest.json': strToU8(JSON.stringify(report, null, 2)),
      'report.md': strToU8(markdown),
    };
    for (const { artifact } of files) {
      archive[`artifacts/${artifact.id}-${path.basename(artifact.filename)}`] =
        await storage.bytes(artifact.storageKey);
    }
    return reply
      .type('application/zip')
      .header('Content-Disposition', encodedDisposition('zip'))
      .send(Buffer.from(zipSync(archive, { level: 1 })));
  };

  app.get(
    '/api/v1/projects/:id/report',
    {
      schema: {
        tags: ['Reports'],
        params: idParamsSchema,
        querystring: z.object({
          format: z.enum(['markdown', 'json', 'archive']).default('markdown'),
        }),
      },
    },
    async (request, reply) => {
      const { format } = z
        .object({ format: z.enum(['markdown', 'json', 'archive']).default('markdown') })
        .parse(request.query);
      return handleExportReport(request, reply, { format });
    },
  );

  app.post(
    '/api/v1/projects/:id/report',
    {
      schema: {
        tags: ['Reports'],
        params: idParamsSchema,
        body: projectReportRequestSchema,
      },
    },
    async (request, reply) => {
      const body = projectReportRequestSchema.parse(request.body);
      return handleExportReport(request, reply, body);
    },
  );
}
