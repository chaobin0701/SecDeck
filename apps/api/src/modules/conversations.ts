import type { FastifyInstance } from 'fastify';
import { and, desc, eq, ilike, isNull, or, sql, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  conversations,
  messages,
  auditLogs,
  runs,
} from '@sentinelforge/database/schema';
import {
  idParamsSchema,
  listQuerySchema,
  sessionInputSchema,
  sessionPatchSchema,
} from '@sentinelforge/contracts';
import { requirePermission, HttpError, type Actor, type Services } from '../context.js';
import { assertProjectAccess, audit } from '../access.js';
import type { Database } from '@sentinelforge/database';

export function conversationAccess(actor: Actor) {
  return eq(conversations.createdBy, actor.id);
}
export async function assertConversationAccess(db: Database, actor: Actor, id: string) {
  const [record] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), conversationAccess(actor)));
  if (!record) throw new HttpError(404, 'NOT_FOUND', '会话不存在或没有访问权限');
  return record;
}

const sessionListQuerySchema = listQuerySchema.extend({
  projectId: z.string().min(1).max(200).optional(),
  contextEntityType: z.enum(['finding', 'fact', 'report']).optional(),
  contextEntityId: z.string().min(1).max(200).optional(),
});

export async function conversationRoutes(app: FastifyInstance, { db }: Services) {
  app.get(
    '/api/v1/sessions',
    { schema: { tags: ['Sessions'], querystring: sessionListQuerySchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const query = sessionListQuerySchema.parse(request.query);
      const where = and(
        conversationAccess(actor),
        ilike(conversations.title, `%${query.q}%`),
        query.archived ? eq(conversations.archived, query.archived === 'true') : undefined,
        query.projectId ? eq(conversations.projectId, query.projectId) : undefined,
        query.contextEntityType
          ? eq(conversations.contextEntityType, query.contextEntityType)
          : isNull(conversations.contextEntityType),
        query.contextEntityId ? eq(conversations.contextEntityId, query.contextEntityId) : undefined,
      );
      const [data, count] = await Promise.all([
        db
          .select()
          .from(conversations)
          .where(where)
          .orderBy(desc(conversations.pinned), desc(conversations.updatedAt), conversations.id)
          .limit(query.pageSize)
          .offset((query.page - 1) * query.pageSize),
        db
          .select({ total: sql<number>`count(*)::int` })
          .from(conversations)
          .where(where),
      ]);
      const executions = data.length
        ? await db
            .select()
            .from(runs)
            .where(
              inArray(
                runs.conversationId,
                data.map((item) => item.id),
              ),
            )
            .orderBy(desc(runs.createdAt))
        : [];
      return {
        data: data.map((item) => {
          const latest = executions.find((run) => run.conversationId === item.id);
          return {
            ...item,
            latestRun: latest
              ? {
                  id: latest.id,
                  status: latest.status,
                  content: latest.content,
                  modelId: latest.modelId,
                }
              : null,
          };
        }),
        total: count[0].total,
        page: query.page,
        pageSize: query.pageSize,
      };
    },
  );
  app.post(
    '/api/v1/sessions',
    { schema: { tags: ['Sessions'], body: sessionInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'runs:execute');
      const input = sessionInputSchema.parse(request.body);
      if (input.projectId) await assertProjectAccess(db, actor, input.projectId);
      const record = await db.transaction(async (transaction) => {
        const [record] = await transaction
          .insert(conversations)
          .values({ id: crypto.randomUUID(), ...input, createdBy: actor.id })
          .returning();
        await transaction.insert(auditLogs).values(audit(request, 'session.create', record.id));
        return record;
      });
      return reply.code(201).send(record);
    },
  );
  app.get(
    '/api/v1/sessions/:id',
    { schema: { tags: ['Sessions'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      return assertConversationAccess(db, actor, idParamsSchema.parse(request.params).id);
    },
  );
  app.patch(
    '/api/v1/sessions/:id',
    { schema: { tags: ['Sessions'], params: idParamsSchema, body: sessionPatchSchema } },
    async (request) => {
      const actor = requirePermission(request, 'runs:execute');
      const { id } = idParamsSchema.parse(request.params);
      const input = sessionPatchSchema.parse(request.body);
      const existing = await assertConversationAccess(db, actor, id);
      if (input.projectId !== undefined && input.projectId !== existing.projectId) {
        const [activeRun] = await db
          .select({ id: runs.id })
          .from(runs)
          .where(
            and(
              eq(runs.conversationId, id),
              inArray(runs.status, ['queued', 'running', 'awaiting_approval', 'pausing', 'cancelling']),
            ),
          )
          .limit(1);
        if (activeRun) {
          throw new HttpError(409, 'session_busy', '任务执行中暂不支持切换绑定项目，请等待本轮结束后再试');
        }
        if (input.projectId) {
          await assertProjectAccess(db, actor, input.projectId);
        }
      }
      const auditMeta: Record<string, unknown> = {};
      if (input.approvalPolicy && input.approvalPolicy !== existing.approvalPolicy) {
        auditMeta.approvalPolicy = {
          from: existing.approvalPolicy,
          to: input.approvalPolicy,
        };
      }
      if (input.projectId !== undefined && input.projectId !== existing.projectId) {
        auditMeta.projectId = {
          from: existing.projectId,
          to: input.projectId,
        };
      }
      if (input.title !== undefined && input.title !== existing.title) {
        auditMeta.titleChanged = true;
      }
      return db.transaction(async (transaction) => {
        const [record] = await transaction
          .update(conversations)
          .set({ ...input, updatedAt: new Date() })
          .where(eq(conversations.id, id))
          .returning();
        await transaction.insert(auditLogs).values(
          audit(request, 'session.update', id, auditMeta),
        );
        return record;
      });
    },
  );
  app.get(
    '/api/v1/sessions/:id/messages',
    { schema: { tags: ['Sessions'], params: idParamsSchema, querystring: listQuerySchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertConversationAccess(db, actor, id);
      const query = listQuerySchema.parse(request.query);
      const where = eq(messages.conversationId, id);
      const data = await db
        .select()
        .from(messages)
        .where(where)
        .orderBy(messages.createdAt, messages.id)
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize);
      const [count] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(messages)
        .where(where);
      return { data, total: count.total, page: query.page, pageSize: query.pageSize };
    },
  );
}
