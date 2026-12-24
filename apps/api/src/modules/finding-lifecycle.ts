import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  auditLogs,
  conversations,
  factEdges,
  findingCaseBlocks,
  findingCaseMembers,
  findingCases,
  findingRetests,
  findings,
  projectFacts,
} from '@sentinelforge/database/schema';
import {
  findingCaseCreateSchema,
  findingDetailPatchSchema,
  findingRetestCreateSchema,
  findingRetestPatchSchema,
  idParamsSchema,
} from '@sentinelforge/contracts';
import { HttpError, requirePermission, type Services } from '../context.js';
import { assertProjectAccess, audit } from '../access.js';

export function buildFindingLineageSubgraph<
  TNode extends { id: string; fact_key: string; related_vulnerability_id?: string | null },
  TEdge extends { source_fact_key: string; target_fact_key: string; edge_type: string },
>(input: {
  findingId: string;
  findingNodeId?: string | null;
  facts: TNode[];
  edges: TEdge[];
}): { nodes: TNode[]; edges: TEdge[] } {
  const byKey = new Map(input.facts.map((f) => [f.fact_key, f]));
  const byId = new Map(input.facts.map((f) => [f.id, f]));
  const parentsByTarget = new Map<string, TEdge[]>();
  for (const e of input.edges) {
    if (e.edge_type === 'covers') continue;
    const list = parentsByTarget.get(e.target_fact_key) ?? [];
    list.push(e);
    parentsByTarget.set(e.target_fact_key, list);
  }

  const seedKeys = new Set<string>();
  if (input.findingNodeId && byId.has(input.findingNodeId)) {
    seedKeys.add(byId.get(input.findingNodeId)!.fact_key);
  }
  for (const f of input.facts) {
    if (f.related_vulnerability_id === input.findingId) {
      seedKeys.add(f.fact_key);
    }
  }

  const visited = new Set<string>(seedKeys);
  const queue = [...seedKeys];
  const keptEdges: TEdge[] = [];
  const seenEdge = new Set<string>();

  while (queue.length > 0) {
    const currentKey = queue.shift()!;
    const incoming = parentsByTarget.get(currentKey) ?? [];
    for (const edge of incoming) {
      const ek = `${edge.source_fact_key}->${edge.target_fact_key}:${edge.edge_type}`;
      if (!seenEdge.has(ek)) {
        seenEdge.add(ek);
        keptEdges.push(edge);
      }
      if (!visited.has(edge.source_fact_key) && byKey.has(edge.source_fact_key)) {
        visited.add(edge.source_fact_key);
        queue.push(edge.source_fact_key);
      }
    }
  }

  const nodes = [...visited]
    .map((key) => byKey.get(key))
    .filter((n): n is TNode => Boolean(n));

  return { nodes, edges: keptEdges };
}

export async function findingLifecycleRoutes(app: FastifyInstance, { db }: Services) {
  // Full Finding Detail (includes report_markdown, retests, case)
  app.get(
    '/api/v1/findings/:id',
    { schema: { tags: ['Findings'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const [finding] = await db.select().from(findings).where(eq(findings.id, id));
      if (!finding) throw new HttpError(404, 'FINDING_NOT_FOUND', '漏洞记录不存在');
      await assertProjectAccess(db, actor, finding.project_id);

      const [retests, membership] = await Promise.all([
        db
          .select()
          .from(findingRetests)
          .where(eq(findingRetests.findingId, id))
          .orderBy(desc(findingRetests.createdAt)),
        db
          .select({ caseId: findingCaseMembers.caseId })
          .from(findingCaseMembers)
          .where(eq(findingCaseMembers.findingId, id)),
      ]);

      let findingCase = null;
      if (membership[0]?.caseId) {
        const [c] = await db
          .select()
          .from(findingCases)
          .where(eq(findingCases.id, membership[0].caseId));
        findingCase = c ?? null;
      }

      return {
        finding,
        retests,
        findingCase,
        reportOutdated:
          Boolean(finding.report_markdown) &&
          finding.evidence_version > finding.report_evidence_version,
      };
    },
  );

  // Update Finding Detail (9-state status, remark, evidence, report_markdown with dirty-check)
  app.patch(
    '/api/v1/findings/:id',
    { schema: { tags: ['Findings'], params: idParamsSchema, body: findingDetailPatchSchema } },
    async (request) => {
      const actor = requirePermission(request, 'findings:write');
      const { id } = idParamsSchema.parse(request.params);
      const [existing] = await db.select().from(findings).where(eq(findings.id, id));
      if (!existing) throw new HttpError(404, 'FINDING_NOT_FOUND', '漏洞记录不存在');
      await assertProjectAccess(db, actor, existing.project_id);

      const body = findingDetailPatchSchema.parse(request.body);
      const evidenceChanged =
        (body.evidence !== undefined && body.evidence !== (existing.evidence ?? '')) ||
        (body.reproduction_steps !== undefined &&
          body.reproduction_steps !== (existing.reproduction_steps ?? ''));

      const nextEvidenceVersion = evidenceChanged
        ? existing.evidence_version + 1
        : existing.evidence_version;

      const nextReportEvidenceVersion =
        body.syncReportEvidenceVersion || body.report_markdown !== undefined
          ? nextEvidenceVersion
          : existing.report_evidence_version;

      const [updated] = await db
        .update(findings)
        .set({
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.severity !== undefined ? { severity: body.severity } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.remark !== undefined ? { remark: body.remark } : {}),
          ...(body.evidence !== undefined ? { evidence: body.evidence } : {}),
          ...(body.reproduction_steps !== undefined
            ? { reproduction_steps: body.reproduction_steps }
            : {}),
          ...(body.recommendation !== undefined ? { recommendation: body.recommendation } : {}),
          ...(body.report_markdown !== undefined ? { report_markdown: body.report_markdown } : {}),
          ...(body.report_conversation_id !== undefined
            ? { report_conversation_id: body.report_conversation_id }
            : {}),
          ...(body.node_id !== undefined ? { node_id: body.node_id } : {}),
          evidence_version: nextEvidenceVersion,
          report_evidence_version: nextReportEvidenceVersion,
          updated_at: new Date(),
        })
        .where(eq(findings.id, id))
        .returning();

      await db.insert(auditLogs).values(audit(request, 'finding.update', id));
      return {
        finding: updated,
        reportOutdated:
          Boolean(updated.report_markdown) &&
          updated.evidence_version > updated.report_evidence_version,
      };
    },
  );

  // Finding Lineage Subgraph (Bundle E #12)
  app.get(
    '/api/v1/findings/:id/lineage',
    { schema: { tags: ['Findings'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const [finding] = await db.select().from(findings).where(eq(findings.id, id));
      if (!finding) throw new HttpError(404, 'FINDING_NOT_FOUND', '漏洞记录不存在');
      await assertProjectAccess(db, actor, finding.project_id);

      const [facts, edges] = await Promise.all([
        db.select().from(projectFacts).where(eq(projectFacts.project_id, finding.project_id)),
        db.select().from(factEdges).where(eq(factEdges.project_id, finding.project_id)),
      ]);

      const subgraph = buildFindingLineageSubgraph({
        findingId: finding.id,
        findingNodeId: finding.node_id,
        facts,
        edges,
      });

      return {
        findingId: finding.id,
        findingTitle: finding.title,
        findingSeverity: finding.severity,
        nodes: subgraph.nodes,
        edges: subgraph.edges,
      };
    },
  );

  // Create Finding Retest
  app.post(
    '/api/v1/findings/:id/retests',
    { schema: { tags: ['Findings'], params: idParamsSchema, body: findingRetestCreateSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'findings:write');
      const { id } = idParamsSchema.parse(request.params);
      const [finding] = await db.select().from(findings).where(eq(findings.id, id));
      if (!finding) throw new HttpError(404, 'FINDING_NOT_FOUND', '漏洞记录不存在');
      await assertProjectAccess(db, actor, finding.project_id);

      const body = findingRetestCreateSchema.parse(request.body);
      let convId: string | null = null;
      if (body.launchAgent) {
        convId = crypto.randomUUID();
        await db.insert(conversations).values({
          id: convId,
          title: `复测 · ${finding.title.slice(0, 80)}`,
          projectId: finding.project_id,
          createdBy: actor.id,
          contextEntityType: 'finding',
          contextEntityId: finding.id,
        });
      }

      const retestId = crypto.randomUUID();
      const [created] = await db
        .insert(findingRetests)
        .values({
          id: retestId,
          findingId: finding.id,
          conversationId: convId,
          status: body.launchAgent ? 'running' : 'pending',
          notes: body.notes,
          snapshot: {
            title: finding.title,
            severity: finding.severity,
            status: finding.status,
            target: finding.target,
          },
          createdBy: actor.id,
          startedAt: body.launchAgent ? new Date() : null,
        })
        .returning();

      await db.insert(auditLogs).values(audit(request, 'finding.retest.create', retestId, { findingId: id }));
      return reply.code(201).send(created);
    },
  );

  // Update Finding Retest Verdict
  app.patch(
    '/api/v1/findings/:id/retests/:retestId',
    {
      schema: {
        tags: ['Findings'],
        params: z.object({ id: z.string().min(1), retestId: z.string().min(1) }),
        body: findingRetestPatchSchema,
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'findings:write');
      const { id, retestId } = z
        .object({ id: z.string().min(1), retestId: z.string().min(1) })
        .parse(request.params);
      const [finding] = await db.select().from(findings).where(eq(findings.id, id));
      if (!finding) throw new HttpError(404, 'FINDING_NOT_FOUND', '漏洞记录不存在');
      await assertProjectAccess(db, actor, finding.project_id);

      const body = findingRetestPatchSchema.parse(request.body);
      const isTerminal = body.status === 'completed' || body.status === 'failed' || body.status === 'stopped';
      const [updated] = await db
        .update(findingRetests)
        .set({
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.verdict !== undefined ? { verdict: body.verdict } : {}),
          ...(body.summary !== undefined ? { summary: body.summary } : {}),
          ...(body.evidence !== undefined ? { evidence: body.evidence } : {}),
          ...(isTerminal ? { finishedAt: new Date() } : {}),
        })
        .where(and(eq(findingRetests.id, retestId), eq(findingRetests.findingId, id)))
        .returning();
      if (!updated) throw new HttpError(404, 'RETEST_NOT_FOUND', '复测记录不存在');

      if (body.evidence || body.verdict) {
        await db
          .update(findings)
          .set({ evidence_version: finding.evidence_version + 1, updated_at: new Date() })
          .where(eq(findings.id, id));
      }
      return updated;
    },
  );

  // ── Finding Cases (Multi-finding grouping) ──────────────────────────────────
  app.get(
    '/api/v1/projects/:id/finding-cases',
    { schema: { tags: ['Findings'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);

      const cases = await db
        .select()
        .from(findingCases)
        .where(and(eq(findingCases.projectId, id), eq(findingCases.active, true)))
        .orderBy(desc(findingCases.updatedAt));

      const caseIds = cases.map((c) => c.id);
      const members = caseIds.length
        ? await db
            .select()
            .from(findingCaseMembers)
            .where(inArray(findingCaseMembers.caseId, caseIds))
        : [];

      const byCase = new Map<string, string[]>();
      for (const m of members) {
        const arr = byCase.get(m.caseId) ?? [];
        arr.push(m.findingId);
        byCase.set(m.caseId, arr);
      }

      return {
        projectId: id,
        data: cases.map((c) => ({ ...c, findingIds: byCase.get(c.id) ?? [] })),
      };
    },
  );

  app.post(
    '/api/v1/projects/:id/finding-cases',
    { schema: { tags: ['Findings'], params: idParamsSchema, body: findingCaseCreateSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'findings:write');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);

      const body = findingCaseCreateSchema.parse(request.body);
      const uniqueIds = [...new Set(body.findingIds)];
      const existingFindings = await db
        .select({ id: findings.id })
        .from(findings)
        .where(and(eq(findings.project_id, id), inArray(findings.id, uniqueIds)));
      if (existingFindings.length < 2) {
        throw new HttpError(400, 'INVALID_CASE_MEMBERS', '至少需要 2 条属于当前项目的有效漏洞');
      }

      const caseId = crypto.randomUUID();
      const created = await db.transaction(async (tx) => {
        const [c] = await tx
          .insert(findingCases)
          .values({
            id: caseId,
            projectId: id,
            title: body.title,
            reason: body.reason,
            severity: body.severity,
            createdBy: actor.id,
          })
          .returning();
        await tx
          .delete(findingCaseMembers)
          .where(inArray(findingCaseMembers.findingId, uniqueIds));
        await tx.insert(findingCaseMembers).values(
          uniqueIds.map((findingId) => ({ findingId, caseId })),
        );
        return c;
      });

      await db.insert(auditLogs).values(audit(request, 'finding.case.create', caseId, { projectId: id }));
      return reply.code(201).send({ ...created, findingIds: uniqueIds });
    },
  );

  app.delete(
    '/api/v1/projects/:id/finding-cases/:caseId/members/:findingId',
    {
      schema: {
        tags: ['Findings'],
        params: z.object({ id: z.string().min(1), caseId: z.string().min(1), findingId: z.string().min(1) }),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'findings:write');
      const { id, caseId, findingId } = z
        .object({ id: z.string().min(1), caseId: z.string().min(1), findingId: z.string().min(1) })
        .parse(request.params);
      await assertProjectAccess(db, actor, id);

      const siblings = await db
        .select()
        .from(findingCaseMembers)
        .where(eq(findingCaseMembers.caseId, caseId));

      await db.transaction(async (tx) => {
        await tx
          .delete(findingCaseMembers)
          .where(and(eq(findingCaseMembers.caseId, caseId), eq(findingCaseMembers.findingId, findingId)));
        // Record durable veto blocks against surviving siblings
        for (const s of siblings) {
          if (s.findingId === findingId) continue;
          const [leftId, rightId] =
            findingId < s.findingId ? [findingId, s.findingId] : [s.findingId, findingId];
          await tx
            .insert(findingCaseBlocks)
            .values({ leftId, rightId, reason: '人工拆分移出案件' })
            .onConflictDoNothing();
        }
        if (siblings.length <= 2) {
          await tx
            .update(findingCases)
            .set({ active: false, updatedAt: new Date() })
            .where(eq(findingCases.id, caseId));
        }
      });

      return { detached: true, caseId, findingId };
    },
  );

  app.post(
    '/api/v1/projects/:id/finding-cases/suggest',
    { schema: { tags: ['Findings'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);

      const allFindings = await db
        .select()
        .from(findings)
        .where(eq(findings.project_id, id));
      const findingIds = allFindings.map((f) => f.id);
      if (findingIds.length < 2) return { projectId: id, suggestions: [] };

      const [members, blocks] = await Promise.all([
        db.select().from(findingCaseMembers).where(inArray(findingCaseMembers.findingId, findingIds)),
        db
          .select()
          .from(findingCaseBlocks)
          .where(
            or(
              inArray(findingCaseBlocks.leftId, findingIds),
              inArray(findingCaseBlocks.rightId, findingIds),
            ),
          ),
      ]);

      const casedSet = new Set(members.map((m) => m.findingId));
      const blockedPairs = new Set(blocks.map((b) => `${b.leftId}:${b.rightId}`));
      const isBlocked = (a: string, b: string) => {
        const [l, r] = a < b ? [a, b] : [b, a];
        return blockedPairs.has(`${l}:${r}`);
      };

      const uncased = allFindings.filter((f) => !casedSet.has(f.id));
      const groups = new Map<string, typeof uncased>();
      for (const f of uncased) {
        const normType = (f.type || f.title.slice(0, 12)).trim().toLowerCase();
        const normHost = (() => {
          try {
            return new URL(f.target).hostname.toLowerCase();
          } catch {
            return (f.target || 'default').trim().toLowerCase().slice(0, 60);
          }
        })();
        const key = `${normHost}::${normType}`;
        const list = groups.get(key) ?? [];
        if (list.every((other) => !isBlocked(other.id, f.id))) {
          list.push(f);
          groups.set(key, list);
        }
      }

      const suggestions = [...groups.values()]
        .filter((g) => g.length >= 2)
        .map((g) => ({
          suggestedTitle: `${g[0].type || g[0].title.slice(0, 30)}（${g.length} 条同类发现归并）`,
          reason: `同目标与同类风险特征匹配（共 ${g.length} 条）`,
          severity: g[0].severity,
          findingIds: g.map((item) => item.id),
          findings: g.map((item) => ({ id: item.id, title: item.title, severity: item.severity })),
        }));

      return { projectId: id, suggestions };
    },
  );
}
