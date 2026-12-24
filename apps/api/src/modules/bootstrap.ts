import type { FastifyInstance } from 'fastify';
import { hashPassword } from 'better-auth/crypto';
import { sql } from 'drizzle-orm';
import { initializeSchema, permissionSchema } from '@sentinelforge/contracts';
import {
  account,
  members,
  roles,
  user,
  workspace,
  auditLogs,
} from '@sentinelforge/database/schema';
import type { Services } from '../context.js';
import { HttpError } from '../context.js';

const initialRoles = [
  { id: 'admin', name: '系统管理员', permissions: permissionSchema.options },
  {
    id: 'analyst',
    name: '安全分析专家',
    permissions: [
      'projects:read',
      'projects:write',
      'runs:execute',
      'findings:write',
      'reports:export',
    ],
  },
  {
    id: 'operator',
    name: '测试执行员',
    permissions: ['projects:read', 'runs:execute', 'findings:write', 'reports:export'],
  },
  {
    id: 'auditor',
    name: '审计观察员',
    permissions: ['projects:read', 'reports:export', 'audit:read'],
  },
];

export async function bootstrapRoutes(app: FastifyInstance, { db }: Services) {
  app.get('/api/v1/setup', { schema: { tags: ['Setup'], summary: '获取初始化状态' } }, async () => {
    const records = await db.select({ id: workspace.id }).from(workspace).limit(1);
    return { initialized: records.length > 0 };
  });

  app.post(
    '/api/v1/setup',
    {
      config: { rateLimit: { max: 5, timeWindow: 60000 } },
      schema: { tags: ['Setup'], summary: '创建首个管理员', body: initializeSchema },
    },
    async (request, reply) => {
      const input = initializeSchema.parse(request.body);
      const password = await hashPassword(input.password);
      await db.transaction(async (transaction) => {
        await transaction.execute(sql`select pg_advisory_xact_lock(73319001)`);
        if ((await transaction.select().from(workspace).limit(1)).length) {
          throw new HttpError(409, 'ALREADY_INITIALIZED', '系统已初始化，请使用已有账号登录');
        }
        await transaction
          .insert(roles)
          .values(initialRoles.map((role) => ({ ...role, system: true })));
        const id = crypto.randomUUID();
        await transaction
          .insert(user)
          .values({ id, email: input.email, name: input.name, emailVerified: true, role: 'admin' });
        await transaction.insert(account).values({
          id: crypto.randomUUID(),
          accountId: id,
          providerId: 'credential',
          userId: id,
          password,
        });
        await transaction.insert(members).values({ userId: id, roleId: 'admin' });
        await transaction.insert(workspace).values({ id: 'default', name: input.workspaceName });
        await transaction.insert(auditLogs).values({
          id: crypto.randomUUID(),
          actorId: id,
          action: 'workspace.initialize',
          sourceIp: request.ip,
          metadata: { actorName: input.name, actorEmail: input.email },
        });
      });
      return reply.code(201).send({ initialized: true });
    },
  );
}
