import { validServiceToken } from '@sentinelforge/shared/internal';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import Fastify, { type FastifyRequest } from 'fastify';

const gzipAsync = promisify(gzip);
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import staticFiles from '@fastify/static';
import {
  serializerCompiler,
  validatorCompiler,
  jsonSchemaTransform,
} from 'fastify-type-provider-zod';
import { fromNodeHeaders } from 'better-auth/node';
import { eq, sql } from 'drizzle-orm';
import { z, ZodError } from 'zod';
import { runtimeSettingsSchema } from '@sentinelforge/contracts';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createDatabase } from '@sentinelforge/database';
import { members, roles, settings, user, workspace } from '@sentinelforge/database/schema';
import { rootDirectory, type AppConfig } from '@sentinelforge/shared/config';
import { authenticateRequest } from './identity.js';
import { createAuth } from './auth.js';
import { HttpError, requirePermission } from './context.js';
import { bootstrapRoutes } from './modules/bootstrap.js';
import { projectRoutes } from './modules/projects.js';
import { conversationRoutes } from './modules/conversations.js';
import { providerRoutes } from './modules/providers.js';
import { memberRoutes } from './modules/members.js';
import { artifactRoutes } from './modules/artifacts.js';
import { bootstrapUndiscoveredMcpServers, resourceRoutes } from './modules/resources.js';
import { skillRoutes } from './modules/skills.js';
import { runRoutes } from './modules/runs.js';
import { approvalRoutes } from './modules/approvals.js';
import { knowledgeRoutes } from './modules/knowledge.js';
import { reportRoutes } from './modules/reports.js';
import { operationRoutes } from './modules/operations.js';
import { auditRoutes } from './modules/audit.js';
import { agentRoutes } from './modules/agents.js';
import { sideQuestionRoutes } from './modules/side-questions.js';
import { findingLifecycleRoutes } from './modules/finding-lifecycle.js';
import { intelligenceAndGraphRoutes } from './modules/intelligence-and-graph.js';
import { seedResources } from './seed.js';
import { Dispatcher } from './dispatcher.js';
import { installTelemetry } from './telemetry.js';
import { McpConnectionManager } from './tools/mcp.js';
import { isTrustedBrowserOrigin, resolveRequestOrigin } from './request-origin.js';
import { initializeSkillDirectories } from './skill-files.js';

const IMPERSONATION_BLOCKED_AUTH_PATHS = new Set([
  '/api/auth/change-password',
  '/api/auth/set-password',
  '/api/auth/two-factor/enable',
  '/api/auth/two-factor/disable',
  '/api/auth/two-factor/generate-backup-codes',
  '/api/auth/api-key/create',
  '/api/auth/api-key/update',
  '/api/auth/api-key/delete',
  '/api/auth/delete-user',
  '/api/auth/change-email',
]);

const loginIdentifierInput = z.object({
  identifier: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128),
  rememberMe: z.boolean().optional(),
  callbackURL: z.string().max(2048).optional(),
});

export async function buildApp(config: AppConfig) {
  const { db, pool } = createDatabase(config.DATABASE_URL);
  const app = Fastify({
    logger:
      config.LOG_LEVEL === 'silent'
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers["x-api-key"]',
              'res.headers["set-cookie"]',
              'res.headers["set-auth-token"]',
            ],
          },
    bodyLimit: 1024 * 1024,
    requestTimeout: 30000,
    trustProxy: false,
  });
  installTelemetry(app, config.NODE_ENV !== 'test');
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest('actor', null);
  const auth = createAuth(db, config);
  const mcp = new McpConnectionManager();
  const services = { db, config, auth, mcp };
  const dispatcher = new Dispatcher(services, app.log);
  app.addHook('onClose', async () => pool.end());
  app.addHook('onSend', async (request, reply, payload) => {
    if (typeof payload !== 'string' || payload.length < 4096) return payload;
    const accept = String(request.headers['accept-encoding'] ?? '');
    if (!accept.includes('gzip')) return payload;
    const contentType = String(reply.getHeader('content-type') ?? '');
    if (!contentType.includes('application/json')) return payload;
    if (reply.getHeader('content-encoding')) return payload;
    const compressed = await gzipAsync(Buffer.from(payload, 'utf8'));
    reply.header('content-encoding', 'gzip');
    reply.header('vary', 'Accept-Encoding');
    reply.removeHeader('content-length');
    return compressed;
  });
  // Open origins authenticate explicitly. Ambient browser cookies remain limited to trusted origins.
  app.addHook('onRequest', async (request) => {
    if (
      config.OPEN_CORS &&
      request.headers.origin &&
      !isTrustedBrowserOrigin(request, config.trustedOrigins)
    ) {
      delete request.headers.cookie;
    }
  });
  await app.register(cors, {
    delegator: async (request: FastifyRequest) => {
      const requestOrigin = request.headers.origin;
      const trustedOrigin = requestOrigin && isTrustedBrowserOrigin(request, config.trustedOrigins);
      const openOrigin = config.OPEN_CORS && requestOrigin && !trustedOrigin;
      return {
        origin: trustedOrigin ? requestOrigin : openOrigin ? '*' : config.trustedOrigins,
        credentials: !openOrigin,
        methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key', 'Last-Event-ID'],
        exposedHeaders: ['set-auth-token', 'Content-Disposition'],
      };
    },
  });
  await app.register(rateLimit, {
    max: config.NODE_ENV === 'test' ? 10000 : 300, timeWindow: 60000,
    allowList: (request) => request.url.startsWith('/internal/') && validServiceToken(request.headers.authorization, config.INTERNAL_SERVICE_TOKEN),
  });
  await app.register(swagger, {
    openapi: {
      info: { title: 'SecDeck API', version: '0.1.0' },
      servers: [{ url: config.APP_URL }],
      components: {
        securitySchemes: {
          session: {
            type: 'apiKey', in: 'cookie',
            name: config.NODE_ENV === 'production' || config.APP_URL.startsWith('https:')
              ? '__Secure-better-auth.session_token' : 'better-auth.session_token',
          },
          bearer: { type: 'http', scheme: 'bearer' },
          apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
        },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/api/docs' });
  app.addHook('onRoute', (route) => {
    if (route.url.startsWith('/api/v1/') && route.url !== '/api/v1/setup') {
      route.schema = { ...route.schema, security: [{ session: [] }, { bearer: [] }, { apiKey: [] }] };
    }
  });

  app.setErrorHandler((error, request, reply) => {
    let status = error instanceof HttpError ? error.statusCode : 500;
    let code = error instanceof HttpError ? error.code : 'INTERNAL_ERROR';
    let message = error instanceof HttpError ? error.message : '请求失败，请稍后重试';
    if (error instanceof ZodError || (error as { validation?: unknown }).validation) {
      status = 400;
      code = 'VALIDATION_ERROR';
      let detail = '';
      if (error instanceof ZodError && error.issues.length > 0) {
        const first = error.issues[0];
        const field = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
        detail = `${field}${first.message}`;
      } else {
        const validations = (error as {
          validation?: Array<{ instancePath?: string; message?: string }>;
        }).validation;
        const first = Array.isArray(validations) ? validations[0] : undefined;
        if (first?.message) {
          const field = first.instancePath ? `${first.instancePath.replace(/^\//, '')}: ` : '';
          detail = `${field}${first.message}`;
        }
      }
      message = detail ? `请求参数无效（${detail}）` : '请求参数无效，请检查输入';
    } else if (
      (error as { code?: string }).code === '23505' ||
      (error as { cause?: { code?: string } }).cause?.code === '23505'
    ) {
      status = 409;
      code = 'CONFLICT';
      const constraint =
        (error as { constraint?: string }).constraint ??
        (error as { cause?: { constraint?: string } }).cause?.constraint;
      message =
        constraint === 'user_name_ci_unique'
          ? '账号名称已被使用'
          : '该记录已存在';
    } else if (
      !(error instanceof HttpError) &&
      typeof (error as { statusCode?: number }).statusCode === 'number' &&
      (error as { statusCode: number }).statusCode < 500
    ) {
      status = (error as { statusCode: number }).statusCode;
      code = `HTTP_${status}`;
      message = status === 429 ? '请求过于频繁，请稍后重试' : '请求无效';
    }
    if (status >= 500) app.log.error({ requestId: request.id, code, err: error }, 'Request failed');
    return reply.code(status).send({ error: { code, message, requestId: request.id } });
  });

  app.addHook('preHandler', async (request) => {
    if (!request.url.startsWith('/api/v1/') || request.url.split('?')[0] === '/api/v1/setup')
      return;
    const origin = request.headers.origin;
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
      origin &&
      !config.OPEN_CORS &&
      !isTrustedBrowserOrigin(request, config.trustedOrigins)
    )
      throw new HttpError(403, 'UNTRUSTED_ORIGIN', '请求来源未获授权');
    request.actor = await authenticateRequest(request, services);
  });

  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    schema: { hide: true },
    handler: async (request, reply) => {
      // Member administration is exposed through the transactional business API.
      if (request.url.startsWith('/api/auth/admin/'))
        throw new HttpError(404, 'NOT_FOUND', '接口不存在');
      const requestOrigin = resolveRequestOrigin(request, config.APP_URL);
      const requestUrl = new URL(request.url, requestOrigin);
      let authPath = requestUrl.pathname;
      if (request.method === 'POST' && IMPERSONATION_BLOCKED_AUTH_PATHS.has(authPath)) {
        const activeSession = await auth.api.getSession({
          headers: fromNodeHeaders(request.headers),
        });
        const impersonatedBy = (
          activeSession?.session as { impersonatedBy?: string | null } | undefined
        )?.impersonatedBy;
        if (impersonatedBy) {
          throw new HttpError(
            403,
            'IMPERSONATION_RESTRICTED',
            '身份模拟期间禁止修改目标账号的密码、MFA 或 API Key 等高敏安全设置',
          );
        }
      }
      let authBody = request.body;
      if (authPath === '/api/auth/sign-in/identifier') {
        const input = loginIdentifierInput.parse(request.body);
        const identifier = input.identifier.toLowerCase();
        const matches = await db
          .select({ email: user.email })
          .from(user)
          .where(
            identifier.includes('@')
              ? eq(sql`lower(${user.email})`, identifier)
              : eq(sql`lower(${user.name})`, identifier)
          )
          .limit(1);
        authPath = '/api/auth/sign-in/email';
        authBody = {
          email:
            matches[0]?.email ??
            `not-found-${crypto.randomUUID()}@sentinelforge.invalid`,
          password: input.password,
          ...(input.rememberMe === undefined ? {} : { rememberMe: input.rememberMe }),
          ...(input.callbackURL === undefined ? {} : { callbackURL: input.callbackURL }),
        };
      }
      const url = new URL(`${authPath}${requestUrl.search}`, requestOrigin);
      const response = await auth.handler(
        new Request(url, {
          method: request.method,
          headers: fromNodeHeaders(request.headers),
          ...(authBody ? { body: JSON.stringify(authBody) } : {}),
        }),
      );
      response.headers.forEach((value, key) => {
        if (key !== 'set-cookie') reply.header(key, value);
      });
      const cookies = response.headers.getSetCookie();
      const cookieOriginAllowed =
        !config.OPEN_CORS ||
        !request.headers.origin ||
        isTrustedBrowserOrigin(request, config.trustedOrigins);
      if (cookies.length && cookieOriginAllowed) reply.header('set-cookie', cookies);
      return reply.code(response.status).send(await response.text());
    },
  });
  app.get('/health/live', async () => ({ status: 'ok', service: 'api' }));
  app.get('/health/ready', async () => {
    await db.execute(sql`select 1`);
    return { status: 'ok', database: 'connected' };
  });
  app.get('/api/v1/me', { schema: { tags: ['Account'] } }, async (request) => {
    const actor = request.actor;
    const publicUser = actor
      ? {
          id: actor.id,
          name: actor.name,
          email: actor.email,
          roleId: actor.roleId,
          permissions: actor.permissions,
        }
      : null;
    return {
      user: publicUser,
      workspace: (await db.select().from(workspace).limit(1))[0],
      impersonation: actor?.impersonation ?? null,
    };
  });
  await auditRoutes(app, services);
  await bootstrapRoutes(app, services);
  await projectRoutes(app, services);
  await conversationRoutes(app, services);
  await providerRoutes(app, services);
  await memberRoutes(app, services);
  await artifactRoutes(app, services);
  app.addHook('onReady', async () => {
    await seedResources(db, { dataDirectory: config.dataDirectory });
    await initializeSkillDirectories(db, config.dataDirectory);
    const [record] = await db.select().from(settings).where(eq(settings.id, 'platform'));
    const values = runtimeSettingsSchema.strip().parse(record.value);
    if (config.LOG_LEVEL !== 'silent') app.log.level = values.logLevel;
  });
  await resourceRoutes(app, services);
  await skillRoutes(app, services);
  await agentRoutes(app, services);
  await runRoutes(app, services, dispatcher);
  await approvalRoutes(app, services, dispatcher);
  await knowledgeRoutes(app, services);
  await findingLifecycleRoutes(app, services);
  await intelligenceAndGraphRoutes(app, services);
  await sideQuestionRoutes(app, services);
  await reportRoutes(app, services);
  await operationRoutes(app, services, dispatcher);
  app.addHook('onClose', async () => {
    await dispatcher.stop();
    await mcp.close();
  });
  if (config.NODE_ENV !== 'test')
    app.addHook('onReady', async () => {
      dispatcher.start();
      void bootstrapUndiscoveredMcpServers({ db, config }, mcp, app.log);
    });
  app.get('/api/openapi.json', async () => app.swagger());
  const integrationFiles = {
    guide: { filename: 'API-INTEGRATION.md', contentType: 'text/markdown; charset=utf-8' },
    endpoints: { filename: 'API-ENDPOINTS.md', contentType: 'text/markdown; charset=utf-8' },
    contracts: { filename: 'api-contracts.json', contentType: 'application/json' },
    client: { filename: 'examples/api-client.ts', contentType: 'text/plain; charset=utf-8' },
  };
  for (const [name, file] of Object.entries(integrationFiles)) {
    app.get(`/api/integration/${name}`, { schema: { hide: true } }, async (_request, reply) => {
      return reply.type(file.contentType).send(await readFile(path.join(rootDirectory, 'docs', file.filename), 'utf8'));
    });
  }

  const webDirectory = path.join(rootDirectory, 'dist');
  if (config.SERVE_WEB && existsSync(webDirectory)) {
    await app.register(staticFiles, { root: webDirectory, wildcard: true });
  }
  app.setNotFoundHandler((request, reply) => {
    if (!config.SERVE_WEB || !existsSync(webDirectory) || request.url.startsWith('/api/') || request.url.startsWith('/health/'))
      return reply
        .code(404)
        .send({ error: { code: 'NOT_FOUND', message: '接口不存在', requestId: request.id } });
    return reply.sendFile('index.html');
  });
  return { app, db, pool, auth, dispatcher };
}
