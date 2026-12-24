import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { auditLogs, projectFacts, projectIntelligence } from '@sentinelforge/database/schema';
import { idParamsSchema, projectIntelligenceInputSchema } from '@sentinelforge/contracts';
import { HttpError, requirePermission, type Services } from '../context.js';
import { assertProjectAccess, audit } from '../access.js';
import { runProjectGraphCompaction } from '../graph-compactor.js';

export function intelligenceFingerprint(kind: string, title: string, content: string): string {
  return createHash('sha256')
    .update(`${kind}:${title.trim().toLowerCase()}:${content.trim()}`)
    .digest('hex');
}

export async function intelligenceAndGraphRoutes(app: FastifyInstance, { db }: Services) {
  // ── Project Intelligence Vault (immune to graph compaction) ─────────────────
  app.get(
    '/api/v1/projects/:id/intelligence',
    {
      schema: {
        tags: ['Projects'],
        params: idParamsSchema,
        querystring: z.object({
          kind: z.enum(['credential', 'lead', 'sensitive_data']).optional(),
        }),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const { kind } = z
        .object({ kind: z.enum(['credential', 'lead', 'sensitive_data']).optional() })
        .parse(request.query);

      const rows = await db
        .select()
        .from(projectIntelligence)
        .where(
          kind
            ? and(eq(projectIntelligence.projectId, id), eq(projectIntelligence.kind, kind))
            : eq(projectIntelligence.projectId, id),
        )
        .orderBy(desc(projectIntelligence.updatedAt));

      return { projectId: id, data: rows };
    },
  );

  app.post(
    '/api/v1/projects/:id/intelligence',
    {
      schema: {
        tags: ['Projects'],
        params: idParamsSchema,
        body: projectIntelligenceInputSchema,
      },
    },
    async (request, reply) => {
      const actor = requirePermission(request, 'findings:write');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const body = projectIntelligenceInputSchema.parse(request.body);
      const fp = intelligenceFingerprint(body.kind, body.title, body.content);

      const [existing] = await db
        .select()
        .from(projectIntelligence)
        .where(
          and(
            eq(projectIntelligence.projectId, id),
            eq(projectIntelligence.kind, body.kind),
            eq(projectIntelligence.fingerprint, fp),
          ),
        );
      if (existing) {
        return reply.code(200).send({ ...existing, deduplicated: true });
      }

      const itemId = randomUUID();
      const [created] = await db
        .insert(projectIntelligence)
        .values({
          id: itemId,
          projectId: id,
          nodeId: body.nodeId ?? null,
          kind: body.kind,
          title: body.title,
          content: body.content,
          evidence: body.evidence,
          confidence: body.confidence,
          assetKeys: body.assetKeys,
          fingerprint: fp,
          createdBy: actor.id,
        })
        .returning();

      await db.insert(auditLogs).values(audit(request, 'project.intelligence.create', itemId, { projectId: id }));
      return reply.code(201).send(created);
    },
  );

  app.delete(
    '/api/v1/projects/:id/intelligence/:itemId',
    {
      schema: {
        tags: ['Projects'],
        params: z.object({ id: z.string().min(1), itemId: z.string().min(1) }),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'findings:write');
      const { id, itemId } = z
        .object({ id: z.string().min(1), itemId: z.string().min(1) })
        .parse(request.params);
      await assertProjectAccess(db, actor, id);
      const [deleted] = await db
        .delete(projectIntelligence)
        .where(and(eq(projectIntelligence.id, itemId), eq(projectIntelligence.projectId, id)))
        .returning();
      if (!deleted) throw new HttpError(404, 'INTELLIGENCE_NOT_FOUND', '情报记录不存在');
      return { deleted: true, id: itemId };
    },
  );

  // ── Exploration Graph Hint Injection & Cold-Digest Compaction ───────────────
  app.post(
    '/api/v1/projects/:id/graph/hint',
    {
      schema: {
        tags: ['Projects'],
        params: idParamsSchema,
        body: z.object({
          summary: z.string().trim().min(1).max(600),
          body: z.string().max(4000).default(''),
        }),
      },
    },
    async (request, reply) => {
      const actor = requirePermission(request, 'findings:write');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const payload = z
        .object({
          summary: z.string().trim().min(1).max(600),
          body: z.string().max(4000).default(''),
        })
        .parse(request.body);

      const hintId = randomUUID();
      const [created] = await db
        .insert(projectFacts)
        .values({
          id: hintId,
          project_id: id,
          fact_key: `hint:${hintId.slice(0, 8)}`,
          category: 'note',
          summary: payload.summary,
          body: payload.body,
          confidence: 'confirmed',
          status: 'active',
          graph_layer: 'exploration',
          node_kind: 'hint',
          exploration_state: 'unexplored',
          pinned: true,
        })
        .returning();
      return reply.code(201).send(created);
    },
  );

  app.post(
    '/api/v1/projects/:id/graph/compact',
    {
      schema: {
        tags: ['Projects'],
        params: idParamsSchema,
        body: z
          .object({
            minColdRounds: z.number().int().min(0).max(50).optional(),
            minBlockSize: z.number().int().min(2).max(20).optional(),
          })
          .optional(),
      },
    },
    async (request) => {
      const actor = requirePermission(request, 'findings:write');
      const { id } = idParamsSchema.parse(request.params);
      await assertProjectAccess(db, actor, id);
      const body = (request.body ?? {}) as { minColdRounds?: number; minBlockSize?: number };
      return runProjectGraphCompaction(db, id, body);
    },
  );
}
