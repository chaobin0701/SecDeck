import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, getTableColumns, gte, ilike, lt, or, sql } from 'drizzle-orm';
import { AUDIT_RETENTION_DAYS, listQuerySchema } from '@sentinelforge/contracts';
import { auditLogs, user } from '@sentinelforge/database/schema';
import type { Database } from '@sentinelforge/database';
import { requirePermission, type Services } from '../context.js';

function auditCutoff() {
  return new Date(Date.now() - AUDIT_RETENTION_DAYS * 86400000);
}

// Keep the recorded identity even when a member is renamed or deleted.
const actorName = sql<string | null>`coalesce(nullif(${auditLogs.metadata}->>'actorName', ''), ${user.name})`;
const actorEmail = sql<string | null>`coalesce(nullif(${auditLogs.metadata}->>'actorEmail', ''), ${user.email})`;
const auditColumns = { ...getTableColumns(auditLogs), actorName, actorEmail };

function auditFilter(query?: string) {
  const text = query?.trim();
  const pattern = text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : undefined;
  return and(
    gte(auditLogs.createdAt, auditCutoff()),
    pattern ? or(
      ilike(actorName, pattern),
      ilike(actorEmail, pattern),
      ilike(auditLogs.actorId, pattern),
      ilike(auditLogs.action, pattern),
      ilike(auditLogs.resourceId, pattern),
      ilike(auditLogs.sourceIp, pattern),
    ) : undefined,
  );
}

export async function pruneAuditLogs(db: Database) {
  await db.delete(auditLogs).where(lt(auditLogs.createdAt, auditCutoff()));
}

export async function auditRoutes(app: FastifyInstance, { db, config }: Services) {
  app.get('/api/v1/audit-logs', {
    schema: { tags: ['Audit'], querystring: listQuerySchema },
  }, async (request) => {
    requirePermission(request, 'audit:read');
    const query = listQuerySchema.parse(request.query);
    const filter = auditFilter(query.q);
    const data = await db.select(auditColumns).from(auditLogs)
      .leftJoin(user, eq(auditLogs.actorId, user.id))
      .where(filter)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize);
    const [count] = await db.select({ total: sql<number>`count(*)::int` }).from(auditLogs)
      .leftJoin(user, eq(auditLogs.actorId, user.id)).where(filter);
    return { data, total: count.total, page: query.page, pageSize: query.pageSize };
  });

  app.get('/api/v1/audit-logs/export', {
    schema: { tags: ['Audit'], querystring: listQuerySchema.pick({ q: true }) },
  }, async (request, reply) => {
    requirePermission(request, 'audit:read');
    const { q } = listQuerySchema.pick({ q: true }).parse(request.query);
    const records = await db.select(auditColumns).from(auditLogs)
      .leftJoin(user, eq(auditLogs.actorId, user.id)).where(auditFilter(q))
      .orderBy(asc(auditLogs.createdAt), asc(auditLogs.id));
    return reply.type('application/x-ndjson')
      .header('Content-Disposition', 'attachment; filename="sentinelforge-audit.jsonl"')
      .send(records.map((record) => JSON.stringify(record)).join('\n'));
  });

  // Prune at startup and once a day. Reads also enforce the retention boundary.
  let cleanupTimer: ReturnType<typeof setInterval> | undefined;
  let cleanup: Promise<void> | undefined;
  const clean = () => {
    if (!cleanup) {
      cleanup = pruneAuditLogs(db)
        .catch((error) => { app.log.error({ err: error }, 'Audit log cleanup failed'); })
        .finally(() => { cleanup = undefined; });
    }
    return cleanup;
  };
  if (config.NODE_ENV !== 'test') {
    app.addHook('onReady', async () => {
      await clean();
      cleanupTimer = setInterval(() => { void clean(); }, 86400000);
      cleanupTimer.unref();
    });
    app.addHook('onClose', async () => {
      clearInterval(cleanupTimer);
      await cleanup;
    });
  }
}
