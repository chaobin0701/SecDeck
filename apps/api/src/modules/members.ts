import type { FastifyInstance } from 'fastify';
import { randomBytes, randomInt } from 'node:crypto';
import { and, eq, gt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  constantTimeEqual,
  generateRandomString,
  hashPassword,
  makeSignature,
} from 'better-auth/crypto';
import {
  account,
  apikey,
  auditLogs,
  members,
  roles,
  session,
  user,
} from '@sentinelforge/database/schema';
import { idParamsSchema, memberInputSchema, roleInputSchema } from '@sentinelforge/contracts';
import { HttpError, requirePermission, type Services } from '../context.js';
import { audit } from '../access.js';

const TEMP_PWD_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const TEMP_PWD_LOWER = 'abcdefghijkmnopqrstuvwxyz';
const TEMP_PWD_DIGIT = '23456789';
const TEMP_PWD_SYMBOL = '!@#$%^&*-_=+';
const TEMP_PWD_ALL = TEMP_PWD_UPPER + TEMP_PWD_LOWER + TEMP_PWD_DIGIT + TEMP_PWD_SYMBOL;

function pickChar(alphabet: string): string {
  const bytes = randomBytes(2);
  return alphabet[bytes.readUInt16BE(0) % alphabet.length]!;
}

function generateTemporaryPassword(length = 16): string {
  const chars: string[] = [
    pickChar(TEMP_PWD_UPPER),
    pickChar(TEMP_PWD_UPPER),
    pickChar(TEMP_PWD_LOWER),
    pickChar(TEMP_PWD_LOWER),
    pickChar(TEMP_PWD_DIGIT),
    pickChar(TEMP_PWD_DIGIT),
    pickChar(TEMP_PWD_SYMBOL),
    pickChar(TEMP_PWD_SYMBOL),
  ];
  while (chars.length < length) {
    chars.push(pickChar(TEMP_PWD_ALL));
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = chars[i]!;
    chars[i] = chars[j]!;
    chars[j] = tmp;
  }
  return chars.join('');
}

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      result[name] = decodeURIComponent(rawVal);
    } catch {
      result[name] = rawVal;
    }
  }
  return result;
}

async function signCookieValue(value: string, secret: string): Promise<string> {
  return `${value}.${await makeSignature(value, secret)}`;
}

async function verifySignedCookieValue(signed: string | undefined, secret: string): Promise<string | null> {
  if (!signed) return null;
  const dot = signed.lastIndexOf('.');
  if (dot <= 0) return null;
  const value = signed.slice(0, dot);
  const sig = signed.slice(dot + 1);
  const expected = await makeSignature(value, secret);
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !constantTimeEqual(a, b)) return null;
  return value;
}

function serializeCookie(
  name: string,
  value: string,
  options: { maxAge: number; secure: boolean },
): string {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${options.maxAge}`,
  ];
  if (options.secure) attrs.push('Secure');
  return attrs.join('; ');
}

export async function memberRoutes(app: FastifyInstance, { db, config }: Services) {
  app.get('/api/v1/members/directory', { schema: { tags: ['Members'] } }, async (request) => {
    requirePermission(request, 'projects:read');
    const data = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        roleId: members.roleId,
      })
      .from(user)
      .innerJoin(members, eq(members.userId, user.id))
      .where(eq(user.banned, false))
      .orderBy(user.name, user.createdAt);
    return { data };
  });
  app.get('/api/v1/members', { schema: { tags: ['Members'] } }, async (request) => {
    requirePermission(request, 'members:manage');
    const data = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        banned: user.banned,
        twoFactorEnabled: user.twoFactorEnabled,
        roleId: members.roleId,
        createdAt: user.createdAt,
      })
      .from(user)
      .innerJoin(members, eq(members.userId, user.id))
      .orderBy(user.createdAt);
    return { data };
  });
  app.post(
    '/api/v1/members',
    { schema: { tags: ['Members'], body: memberInputSchema } },
    async (request, reply) => {
      requirePermission(request, 'members:manage');
      const input = memberInputSchema.parse(request.body);
      const password = await hashPassword(input.password);
      const record = await db.transaction(async (transaction) => {
        if (!(await transaction.select().from(roles).where(eq(roles.id, input.roleId))).length)
          throw new HttpError(400, 'INVALID_ROLE', '角色不存在');
        const nameConflict = await transaction
          .select({ id: user.id })
          .from(user)
          .where(eq(sql`lower(${user.name})`, input.name.toLowerCase()))
          .limit(1);
        if (nameConflict.length)
          throw new HttpError(409, 'ACCOUNT_NAME_TAKEN', '账号名称已被使用');
        const id = crypto.randomUUID();
        await transaction.insert(user).values({
          id,
          name: input.name,
          email: input.email,
          emailVerified: true,
          role: input.roleId === 'admin' ? 'admin' : 'user',
        });
        await transaction.insert(account).values({
          id: crypto.randomUUID(),
          userId: id,
          providerId: 'credential',
          accountId: id,
          password,
        });
        await transaction.insert(members).values({ userId: id, roleId: input.roleId });
        await transaction.insert(auditLogs).values(audit(request, 'member.create', id));
        return { id, name: input.name, email: input.email, roleId: input.roleId };
      });
      return reply.code(201).send(record);
    },
  );
  const patch = z
    .object({
      name: z.string().trim().min(1).max(100),
      email: z.email().transform((value) => value.toLowerCase()),
      roleId: z.string().min(1),
      banned: z.boolean(),
    })
    .partial();
  app.patch(
    '/api/v1/members/:id',
    { schema: { tags: ['Members'], params: idParamsSchema, body: patch } },
    async (request) => {
      const actor = requirePermission(request, 'members:manage');
      const { id } = idParamsSchema.parse(request.params);
      const input = patch.parse(request.body);
      if (id === actor.id && (input.banned || (input.roleId && input.roleId !== actor.roleId)))
        throw new HttpError(409, 'SELF_LOCKOUT', '请通过其他管理员修改自己的角色或停用状态');
      await db.transaction(async (transaction) => {
        await transaction.execute(sql`select pg_advisory_xact_lock(73319003)`);
        const [current] = await transaction.select().from(members).where(eq(members.userId, id));
        if (!current) throw new HttpError(404, 'NOT_FOUND', '成员不存在');
        if (input.name) {
          const nameConflict = await transaction
            .select({ id: user.id })
            .from(user)
            .where(
              and(eq(sql`lower(${user.name})`, input.name.toLowerCase()), ne(user.id, id))
            )
            .limit(1);
          if (nameConflict.length)
            throw new HttpError(409, 'ACCOUNT_NAME_TAKEN', '账号名称已被使用');
        }
        if (
          input.roleId &&
          !(await transaction.select().from(roles).where(eq(roles.id, input.roleId))).length
        )
          throw new HttpError(400, 'INVALID_ROLE', '角色不存在');
        if (
          current.roleId === 'admin' &&
          (input.banned || (input.roleId && input.roleId !== 'admin'))
        ) {
          const others = await transaction
            .select({ id: user.id })
            .from(user)
            .innerJoin(members, eq(members.userId, user.id))
            .where(and(eq(members.roleId, 'admin'), eq(user.banned, false), ne(user.id, id)));
          if (!others.length)
            throw new HttpError(409, 'LAST_ADMIN', '需要保留至少一位可登录的管理员');
        }
        const { roleId, ...profile } = input;
        await transaction
          .update(user)
          .set({
            ...profile,
            ...(roleId ? { role: roleId === 'admin' ? 'admin' : 'user' } : {}),
            updatedAt: new Date(),
          })
          .where(eq(user.id, id));
        if (roleId) await transaction.update(members).set({ roleId }).where(eq(members.userId, id));
        if (input.banned || roleId) {
          await transaction.delete(session).where(eq(session.userId, id));
          await transaction
            .update(apikey)
            .set({ enabled: false })
            .where(eq(apikey.referenceId, id));
        }
        await transaction.insert(auditLogs).values(audit(request, 'member.update', id));
      });
      return { ok: true };
    },
  );
  const passwordInput = z
    .object({
      password: z.string().min(12).max(128).optional(),
      generate: z.boolean().optional(),
    })
    .optional();
  app.post(
    '/api/v1/members/:id/reset-password',
    { schema: { tags: ['Members'], params: idParamsSchema, body: passwordInput } },
    async (request) => {
      const actor = requirePermission(request, 'members:manage');
      if (actor.impersonation?.active) {
        throw new HttpError(403, 'IMPERSONATION_RESTRICTED', '身份模拟期间禁止执行高敏账号与权限变更操作');
      }
      const { id } = idParamsSchema.parse(request.params);
      const parsed = passwordInput.parse(request.body);
      const shouldGenerate = parsed?.generate === true || !parsed?.password;
      const rawPassword = shouldGenerate ? generateTemporaryPassword(16) : parsed.password!;
      const password = await hashPassword(rawPassword);
      await db.transaction(async (transaction) => {
        const records = await transaction
          .update(account)
          .set({ password, updatedAt: new Date() })
          .where(and(eq(account.userId, id), eq(account.providerId, 'credential')))
          .returning({ id: account.id });
        if (!records.length) throw new HttpError(404, 'NOT_FOUND', '成员不存在');
        await transaction.delete(session).where(eq(session.userId, id));
        await transaction.update(apikey).set({ enabled: false }).where(eq(apikey.referenceId, id));
        await transaction.insert(auditLogs).values(
          audit(request, 'member.password.reset', id, {
            mode: shouldGenerate ? 'temporary_generated' : 'manual',
          }),
        );
      });
      return shouldGenerate ? { ok: true, temporaryPassword: rawPassword } : { ok: true };
    },
  );
  const useSecureCookies = new URL(config.APP_URL).protocol === 'https:';
  const sessionCookieName = useSecureCookies
    ? '__Secure-better-auth.session_token'
    : 'better-auth.session_token';
  const adminSessionCookieName = useSecureCookies
    ? '__Secure-better-auth.admin_session'
    : 'better-auth.admin_session';

  app.post(
    '/api/v1/members/:id/impersonate',
    { schema: { tags: ['Members'], params: idParamsSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'members:manage');
      if (actor.impersonation?.active) {
        throw new HttpError(409, 'ALREADY_IMPERSONATING', '当前已处于身份模拟状态，请先退出模拟');
      }
      if (!actor.sessionToken) {
        throw new HttpError(400, 'SESSION_REQUIRED', '身份模拟仅支持交互式登录会话，不支持 API Key');
      }
      const { id } = idParamsSchema.parse(request.params);
      if (id === actor.id) {
        throw new HttpError(400, 'CANNOT_IMPERSONATE_SELF', '不能模拟当前自己的账号');
      }
      const [target] = await db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          banned: user.banned,
          roleId: members.roleId,
        })
        .from(user)
        .innerJoin(members, eq(members.userId, user.id))
        .where(eq(user.id, id))
        .limit(1);
      if (!target) throw new HttpError(404, 'NOT_FOUND', '成员不存在');
      if (target.banned) {
        throw new HttpError(409, 'ACCOUNT_DISABLED', '禁止模拟已停用的账号');
      }

      const impersonationDurationSec = 60 * 60; // 1 hour
      const impersonationToken = generateRandomString(32);
      const expiresAt = new Date(Date.now() + impersonationDurationSec * 1000);
      await db.transaction(async (transaction) => {
        await transaction.insert(session).values({
          id: crypto.randomUUID(),
          token: impersonationToken,
          userId: target.id,
          impersonatedBy: actor.id,
          expiresAt,
          ipAddress: request.ip,
          userAgent: String(request.headers['user-agent'] ?? ''),
        });
        await transaction.insert(auditLogs).values(
          audit(request, 'member.impersonate.start', target.id, {
            targetUserId: target.id,
            targetUserName: target.name,
            targetUserEmail: target.email,
            originAdminId: actor.id,
            originAdminName: actor.name,
          }),
        );
      });

      const signedImpersonation = await signCookieValue(
        impersonationToken,
        config.BETTER_AUTH_SECRET,
      );
      const signedAdminBackup = await signCookieValue(
        actor.sessionToken,
        config.BETTER_AUTH_SECRET,
      );
      reply.header('set-cookie', [
        serializeCookie(adminSessionCookieName, signedAdminBackup, {
          maxAge: impersonationDurationSec,
          secure: useSecureCookies,
        }),
        serializeCookie(sessionCookieName, signedImpersonation, {
          maxAge: impersonationDurationSec,
          secure: useSecureCookies,
        }),
      ]);
      reply.header('set-auth-token', signedImpersonation);
      return {
        ok: true,
        target: {
          id: target.id,
          name: target.name,
          email: target.email,
          roleId: target.roleId,
        },
        impersonation: {
          active: true,
          actorId: actor.id,
          actorName: actor.name,
          actorEmail: actor.email,
        },
      };
    },
  );

  app.post(
    '/api/v1/auth/stop-impersonate',
    { schema: { tags: ['Account'] } },
    async (request, reply) => {
      const actor = request.actor;
      if (!actor) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
      if (!actor.impersonation?.active || !actor.sessionToken) {
        throw new HttpError(400, 'NOT_IMPERSONATING', '当前未处于身份模拟状态');
      }

      const originAdminId = actor.impersonation.actorId;
      const [originAdmin] = await db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          banned: user.banned,
        })
        .from(user)
        .where(eq(user.id, originAdminId))
        .limit(1);
      if (!originAdmin || originAdmin.banned) {
        await db.delete(session).where(eq(session.token, actor.sessionToken));
        throw new HttpError(401, 'ACCOUNT_DISABLED', '原管理员账号已停用，请重新登录');
      }

      const parsedCookies = parseCookies(request.headers.cookie);
      const backupToken = await verifySignedCookieValue(
        parsedCookies[adminSessionCookieName],
        config.BETTER_AUTH_SECRET,
      );

      let restoredToken: string | null = null;
      let restoredMaxAge = 60 * 60 * 24 * 7;

      await db.transaction(async (transaction) => {
        await transaction.delete(session).where(eq(session.token, actor.sessionToken!));
        if (backupToken) {
          const [existingAdminSession] = await transaction
            .select({ token: session.token, expiresAt: session.expiresAt })
            .from(session)
            .where(
              and(
                eq(session.token, backupToken),
                eq(session.userId, originAdmin.id),
                gt(session.expiresAt, new Date()),
              ),
            )
            .limit(1);
          if (existingAdminSession) {
            restoredToken = existingAdminSession.token;
            restoredMaxAge = Math.max(
              60,
              Math.floor((existingAdminSession.expiresAt.getTime() - Date.now()) / 1000),
            );
          }
        }
        if (!restoredToken) {
          const freshToken = generateRandomString(32);
          await transaction.insert(session).values({
            id: crypto.randomUUID(),
            token: freshToken,
            userId: originAdmin.id,
            expiresAt: new Date(Date.now() + restoredMaxAge * 1000),
            ipAddress: request.ip,
            userAgent: String(request.headers['user-agent'] ?? ''),
          });
          restoredToken = freshToken;
        }
        await transaction.insert(auditLogs).values({
          id: crypto.randomUUID(),
          actorId: originAdmin.id,
          action: 'member.impersonate.stop',
          resourceId: actor.id,
          sourceIp: request.ip,
          metadata: {
            actorName: originAdmin.name,
            actorEmail: originAdmin.email,
            targetUserId: actor.id,
            targetUserName: actor.name,
            targetUserEmail: actor.email,
          },
        });
      });

      const signedRestored = await signCookieValue(restoredToken!, config.BETTER_AUTH_SECRET);
      reply.header('set-cookie', [
        serializeCookie(sessionCookieName, signedRestored, {
          maxAge: restoredMaxAge,
          secure: useSecureCookies,
        }),
        serializeCookie(adminSessionCookieName, '', {
          maxAge: 0,
          secure: useSecureCookies,
        }),
      ]);
      reply.header('set-auth-token', signedRestored);
      return {
        ok: true,
        restoredUser: {
          id: originAdmin.id,
          name: originAdmin.name,
          email: originAdmin.email,
        },
      };
    },
  );
  app.post(
    '/api/v1/members/:id/revoke-sessions',
    { schema: { tags: ['Members'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'members:manage');
      if (actor.impersonation?.active) {
        throw new HttpError(403, 'IMPERSONATION_RESTRICTED', '身份模拟期间禁止执行高敏账号与权限变更操作');
      }
      const { id } = idParamsSchema.parse(request.params);
      await db.transaction(async (transaction) => {
        await transaction.delete(session).where(eq(session.userId, id));
        await transaction.update(apikey).set({ enabled: false }).where(eq(apikey.referenceId, id));
        await transaction.insert(auditLogs).values(audit(request, 'member.sessions.revoke', id));
      });
      return { ok: true };
    },
  );
  app.get('/api/v1/roles', { schema: { tags: ['Members'] } }, async (request) => {
    requirePermission(request, 'members:manage');
    return { data: await db.select().from(roles).orderBy(roles.name) };
  });
  app.post(
    '/api/v1/roles',
    { schema: { tags: ['Members'], body: roleInputSchema } },
    async (request, reply) => {
      requirePermission(request, 'members:manage');
      const input = roleInputSchema.parse(request.body);
      const [record] = await db
        .insert(roles)
        .values({ ...input, id: crypto.randomUUID() })
        .returning();
      await db.insert(auditLogs).values(audit(request, 'role.create', record.id));
      return reply.code(201).send(record);
    },
  );
  app.put(
    '/api/v1/roles/:id',
    { schema: { tags: ['Members'], params: idParamsSchema, body: roleInputSchema } },
    async (request) => {
      const actor = requirePermission(request, 'members:manage');
      if (actor.impersonation?.active) {
        throw new HttpError(403, 'IMPERSONATION_RESTRICTED', '身份模拟期间禁止执行高敏账号与权限变更操作');
      }
      const { id } = idParamsSchema.parse(request.params);
      if (id === 'admin')
        throw new HttpError(409, 'ADMIN_ROLE_PROTECTED', '管理员角色的完整权限需要保留');
      const input = roleInputSchema.parse(request.body);
      return db.transaction(async (transaction) => {
        const [record] = await transaction
          .update(roles)
          .set(input)
          .where(eq(roles.id, id))
          .returning();
        if (!record) throw new HttpError(404, 'NOT_FOUND', '角色不存在');
        await transaction.insert(auditLogs).values(audit(request, 'role.update', id));
        return record;
      });
    },
  );
}
