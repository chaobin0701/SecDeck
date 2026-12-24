import { and, eq, or, sql } from 'drizzle-orm';
import { projects, projectMembers, auditLogs } from '@sentinelforge/database/schema';
import type { Database } from '@sentinelforge/database';
import type { Actor } from './context.js';
import { HttpError } from './context.js';
import type { FastifyRequest } from 'fastify';

export function isWorkspaceAdmin(actor: Actor): boolean {
  return actor.roleId === 'admin' || actor.permissions.includes('members:manage');
}

export function projectAccess(actor: Actor) {
  if (isWorkspaceAdmin(actor)) return sql`true`;
  return or(
    eq(projects.visibility, 'workspace'),
    eq(projects.createdBy, actor.id),
    and(
      eq(projects.visibility, 'shared'),
      sql`exists (
        select 1 from ${projectMembers}
        where ${projectMembers.projectId} = ${projects.id}
          and ${projectMembers.userId} = ${actor.id}
      )`,
    ),
  )!;
}

export async function assertProjectAccess(db: Database, actor: Actor, projectId: string) {
  const [record] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), projectAccess(actor)));
  if (!record) throw new HttpError(404, 'NOT_FOUND', '项目不存在或没有访问权限');
  return record;
}

export function audit(
  request: FastifyRequest,
  action: string,
  resourceId?: string,
  metadata: Record<string, unknown> = {},
) {
  return {
    id: crypto.randomUUID(),
    actorId: request.actor?.id ?? null,
    action,
    resourceId,
    sourceIp: request.ip,
    metadata: {
      ...(request.actor ? { actorName: request.actor.name, actorEmail: request.actor.email } : {}),
      ...metadata,
    },
  } satisfies typeof auditLogs.$inferInsert;
}
