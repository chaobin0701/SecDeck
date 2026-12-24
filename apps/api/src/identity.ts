import type { FastifyRequest } from 'fastify';
import { fromNodeHeaders } from 'better-auth/node';
import { eq } from 'drizzle-orm';
import { members, roles, user } from '@sentinelforge/database/schema';
import { HttpError, type Services, type Actor, type ImpersonationInfo } from './context.js';

export async function authenticateRequest(
  request: FastifyRequest,
  { db, auth }: Services,
): Promise<Actor> {
  let userId: string | undefined;
  let keyPermissions: string[] | undefined;
  let sessionToken: string | undefined;
  let impersonatedBy: string | null | undefined;
  const key = request.headers['x-api-key'];
  if (typeof key === 'string') {
    const result = await auth.api.verifyApiKey({ body: { key } });
    if (!result.valid || !result.key)
      throw new HttpError(401, 'INVALID_API_KEY', 'API Key 无效或已过期');
    userId = result.key.referenceId;
    const permissions = result.key.permissions as Record<string, string[]> | null;
    if (permissions) keyPermissions = permissions.api ?? [];
  } else {
    const identity = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    userId = identity?.user.id;
    sessionToken = identity?.session.token;
    impersonatedBy = (identity?.session as { impersonatedBy?: string | null } | undefined)
      ?.impersonatedBy;
  }
  if (!userId) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  const [record] = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      banned: user.banned,
      roleId: members.roleId,
      permissions: roles.permissions,
    })
    .from(user)
    .innerJoin(members, eq(members.userId, user.id))
    .innerJoin(roles, eq(roles.id, members.roleId))
    .where(eq(user.id, userId));
  if (!record || record.banned)
    throw new HttpError(401, 'ACCOUNT_DISABLED', '账号已停用或授权已撤销');

  let impersonation: ImpersonationInfo | null = null;
  if (impersonatedBy) {
    const [originAdmin] = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        banned: user.banned,
      })
      .from(user)
      .where(eq(user.id, impersonatedBy))
      .limit(1);
    if (!originAdmin || originAdmin.banned) {
      throw new HttpError(401, 'ACCOUNT_DISABLED', '发起模拟的管理员账号已停用');
    }
    impersonation = {
      active: true,
      actorId: originAdmin.id,
      actorName: originAdmin.name,
      actorEmail: originAdmin.email,
    };
  }

  return {
    id: record.id,
    name: record.name,
    email: record.email,
    roleId: record.roleId,
    permissions: keyPermissions
      ? record.permissions.filter((permission) => keyPermissions.includes(permission))
      : record.permissions,
    sessionToken,
    impersonation,
  };
}
