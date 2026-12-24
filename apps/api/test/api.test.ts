import { buildRuntimeApp } from '../../runtime/src/app.js';
import { archiveOutputs, outputBaseline } from '../src/workspace-artifacts.js';
import { runtimeInput } from '../src/modules/runs.js';
import { Ajv } from 'ajv';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { randomBytes, createHmac } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { createDatabase } from '@sentinelforge/database';
import {
  providers,
  runs,
  runEvents,
  approvals,
  resources,
  settings,
  toolCalls,
  user,
  auditLogs,
  artifacts,
  conversations,
  projectFacts,
  findings,
  factEdges,
} from '@sentinelforge/database/schema';
import { readConfig, rootDirectory } from '@sentinelforge/shared/config';
import { buildApp } from '../src/app.js';
import { importLiteResources, prepareLiteResources } from '../src/resource-import.js';
import { pruneAuditLogs } from '../src/modules/audit.js';
import { seedResources } from '../src/seed.js';
import { SkillDirectoryStore } from '../src/skill-files.js';
import { unpackReportWord } from '../src/report-word-layout.js';
import { strFromU8 } from 'fflate';

let hostRuntime: Awaited<ReturnType<typeof buildRuntimeApp>>;
let hostRuntimeUrl: string;
let application: Awaited<ReturnType<typeof buildApp>>;
let adminPool: ReturnType<typeof createDatabase>['pool'];
let fixture: Server;
let fixtureUrl: string;
let directory: string;
let cookie: string;
let analystCookie: string;
let analystId: string;
let projectId: string;
let conversationId: string;
let providerId: string;
let key: string;
const databaseName = `sentinelforge_test_${randomBytes(8).toString('hex')}`;
const origin = 'http://localhost:5174';
const password = 'Integration-test-password-42!';
const providerKey = 'test-provider-credential';
const modelRequests: unknown[][] = [];
const sampleImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function cookies(response: { headers: Record<string, unknown> }) {
  const raw = response.headers['set-cookie'];
  return (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .map((item) => String(item).split(';')[0])
    .join('; ');
}
async function request(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: Record<string, unknown>,
  identity = cookie,
) {
  return application.app.inject({
    method,
    url,
    payload,
    headers: { origin, ...(identity ? { cookie: identity } : {}) },
  });
}

beforeAll(async () => {
  const config = readConfig();
  ({ pool: adminPool } = createDatabase(config.DATABASE_URL));
  await adminPool.query(`CREATE DATABASE "${databaseName}"`);
  const databaseUrl = new URL(config.DATABASE_URL);
  databaseUrl.pathname = `/${databaseName}`;
  directory = await mkdtemp(path.join(tmpdir(), 'sentinelforge-test-'));
  if (!hostRuntime) {
    hostRuntime = await buildRuntimeApp({ ...config, dataDirectory: directory, NODE_ENV: 'test' });
    await hostRuntime.app.listen({ host: '127.0.0.1', port: 0 });
    const address = hostRuntime.app.server.address() as { port: number };
    hostRuntimeUrl = `http://127.0.0.1:${address.port}`;
  }
  application = await buildApp({
    ...config,
    DATABASE_URL: databaseUrl.toString(),
    RUNTIME_URL: hostRuntimeUrl,
    NODE_ENV: 'test',
    APP_URL: origin,
    OPEN_CORS: false,
    trustedOrigins: [origin],
    LOG_LEVEL: 'silent',
    dataDirectory: directory,
  });
  await migrate(application.db, {
    migrationsFolder: fileURLToPath(
      new URL('../../../packages/database/migrations', import.meta.url),
    ),
  });
  await application.app.ready();
  await application.app.listen({ host: '127.0.0.1', port: 0 });
  const applicationAddress = application.app.server.address() as { port: number };
  hostRuntime.adapter.config.INTERNAL_API_URL =
    `http://127.0.0.1:${applicationAddress.port}`;
  fixture = createServer(async (req, res) => {
    const authenticated =
      req.headers.authorization === `Bearer ${providerKey}` ||
      req.headers['x-api-key'] === providerKey ||
      req.headers['api-key'] === providerKey;
    if (!authenticated) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ secret: providerKey }));
      return;
    }
    res.setHeader('content-type', 'application/json');
    if (req.url?.endsWith('/models'))
      res.end(JSON.stringify({ data: [{ id: 'fixture-model' }, { id: 'fixture-second' }] }));
    else if (req.url?.endsWith('/messages'))
      res.end(JSON.stringify({ content: [{ type: 'text', text: 'OK' }] }));
    else {
      let raw = '';
      for await (const chunk of req) raw += chunk.toString();
      const body = JSON.parse(raw || '{}');
      if (body.stream) {
        const messages = body.messages as Array<{ role: string; content?: unknown }>;
        modelRequests.push(messages);
        const text = JSON.stringify(messages);
        const last = messages.at(-1);
        const compact = text.includes('Summarize the supplied security assessment history as concise JSON only');
        const hasTool = (name: string) =>
          body.tools?.some((tool: { function: { name: string } }) => tool.function.name === name);
        const codemodeCall =
          !compact &&
          hasTool('codemode') &&
          last?.role === 'user' &&
          /CODEMODE_VALIDATION|CODEMODE_SAVE_FINDING/.test(JSON.stringify(last.content));
        const readCall =
          !compact &&
          hasTool('read') &&
          last?.role === 'user' &&
          /READ_FIXTURE_IMAGE|WORKER_READ_VALIDATION/.test(JSON.stringify(last.content));
        const templateOptimization = text.includes('你只负责审阅一份 Word 报告模板') && !body.tools?.length;
        const answer = templateOptimization ? JSON.stringify({
          summary: '保留封面和控制信息，从项目实施摘要开始。',
          markdownSpec: '# 项目实施摘要\n\n按章节撰写正文。',
          layout: { start: 28, end: null, fields: { 项目名称: 'projectName', 报告日期: 'reportDate' } },
        }) : compact ? '{"goal":"check notes","progress":[],"pending":[],"approvals":[]}' : 'Fixture answer';
        res.setHeader('content-type', 'text/event-stream');
        const send = (delta: object, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({
          id: 'runtime-fixture', object: 'chat.completion.chunk', model: body.model,
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`);
        const workerCall = hasTool('dispatch_workers') && last?.role === 'user' && JSON.stringify(last.content).includes('WORKER_NATIVE_VALIDATION');
        const toolCall = workerCall ? {
          id: 'worker-dispatch-fixture', name: 'dispatch_workers', arguments: JSON.stringify({ tasks: [
            { title: 'Read workspace fixture', role: 'recon', intent: 'WORKER_READ_VALIDATION' },
          ] }),
        } : codemodeCall
          ? {
              id: 'codemode-fixture',
              name: 'codemode',
              arguments: JSON.stringify({
                code: text.includes('CODEMODE_SAVE_FINDING')
                  ? `return await tools.save_finding(${JSON.stringify({ title: 'Codemode schema regression', description: 'Output contract', severity: 'info', evidence: 'e'.repeat(12001), evidenceFiles: ['output/codemode.txt'] })})`
                  : "return await tools.read({ path: 'output/codemode.txt' })",
              }),
            }
          : readCall
            ? {
                id: 'read-fixture-image',
                name: 'read',
                arguments: JSON.stringify({ path: text.includes('WORKER_READ_VALIDATION') ? 'output/codemode.txt' : 'output/sample.png' }),
              }
            : null;
        send(toolCall ? { role: 'assistant', tool_calls: [{ index: 0, id: toolCall.id, type: 'function', function: {
          name: toolCall.name, arguments: toolCall.arguments,
        } }] } : { role: 'assistant', content: answer });
        send({}, toolCall ? 'tool_calls' : 'stop');
        res.end('data: [DONE]\n\n');
        return;
      }
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'OK' } }],
          usage: { prompt_tokens: 4, completion_tokens: 1 },
        }),
      );
    }
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  fixtureUrl = `http://127.0.0.1:${(fixture.address() as { port: number }).port}`;
}, 30000);

afterAll(async () => {
  if (fixture) await new Promise<void>((resolve) => fixture.close(() => resolve()));
  await application?.app.close();
  await hostRuntime?.app.close();
  if (adminPool) {
    await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminPool.end();
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe('Authenticated business API with PostgreSQL', () => {
  it('initializes once and creates a usable administrator', async () => {
    expect((await request('GET', '/api/v1/setup', undefined, '')).json()).toEqual({
      initialized: false,
    });
    const input = { name: 'Test Admin', email: 'admin@example.test', password };
    const initialized = await request('POST', '/api/v1/setup', input, '');
    expect(initialized.statusCode).toBe(201);
    expect((await request('POST', '/api/v1/setup', input, '')).statusCode).toBe(409);
    expect((await request('POST', '/api/auth/sign-up/email', input, '')).statusCode).not.toBe(200);
    const accountLogin = await request(
      'POST',
      '/api/auth/sign-in/identifier',
      { identifier: input.name, password },
      '',
    );
    expect(accountLogin.statusCode, accountLogin.body).toBe(200);
    expect(cookies(accountLogin)).toContain('better-auth.session_token=');
    const login = await request(
      'POST',
      '/api/auth/sign-in/email',
      { email: input.email, password },
      '',
    );
    expect(login.statusCode, login.body).toBe(200);
    cookie = cookies(login);
    expect(cookie).toContain('better-auth.session_token=');
    const me = await request('GET', '/api/v1/me');
    expect(me.statusCode).toBe(200);
    expect(me.json().user.roleId).toBe('admin');
    expect((await request('GET', '/api/v1/projects', undefined, '')).statusCode).toBe(401);
  });

  it('validates input and rejects untrusted mutation origins', async () => {
    expect((await request('POST', '/api/v1/projects', { name: '' })).statusCode).toBe(400);
    const response = await application.app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { cookie, origin: 'https://untrusted.example' },
      payload: { name: 'blocked' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('UNTRUSTED_ORIGIN');
  });

  it('supports cross-origin Bearer sessions, preflight and logout revocation', async () => {
    const login = await request('POST', '/api/auth/sign-in/email', { email: 'admin@example.test', password }, '');
    const token = String(login.headers['set-auth-token'] ?? '');
    expect(token).not.toBe('');
    expect(login.headers['access-control-expose-headers']).toContain('set-auth-token');
    const headers = { origin, authorization: `Bearer ${token}` };
    expect((await application.app.inject({ method: 'GET', url: '/api/v1/me', headers })).statusCode).toBe(200);
    const unsignedHeaders = { ...headers, authorization: `Bearer ${login.json().token}` };
    expect((await application.app.inject({ method: 'GET', url: '/api/v1/me', headers: unsignedHeaders })).statusCode).toBe(401);
    const preflight = await application.app.inject({
      method: 'OPTIONS', url: '/api/v1/projects',
      headers: { origin, 'access-control-request-method': 'PATCH', 'access-control-request-headers': 'authorization,content-type,last-event-id' },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(origin);
    expect(preflight.headers['access-control-allow-methods']).toContain('PATCH');
    const denied = await application.app.inject({
      method: 'POST', url: '/api/v1/projects',
      headers: { ...headers, origin: 'https://untrusted.example' }, payload: { name: 'blocked' },
    });
    expect(denied.statusCode).toBe(403);
    const loggedOut = await application.app.inject({ method: 'POST', url: '/api/auth/sign-out', headers, payload: {} });
    expect(loggedOut.statusCode).toBe(200);
    expect((await application.app.inject({ method: 'GET', url: '/api/v1/me', headers })).statusCode).toBe(401);
  });

  it('allows unlisted Bearer frontends while excluding ambient cookies and enforcing permissions', async () => {
    const config = readConfig();
    const databaseUrl = new URL(config.DATABASE_URL);
    databaseUrl.pathname = `/${databaseName}`;
    const open = await buildApp({
      ...config, DATABASE_URL: databaseUrl.toString(), NODE_ENV: 'test', APP_URL: origin,
      OPEN_CORS: true, trustedOrigins: [origin], LOG_LEVEL: 'silent', dataDirectory: directory,
    });
    await open.app.ready();
    const preview = 'https://new-preview.example.test';
    let limitedUserId: string | undefined;
    try {
      const preflight = await open.app.inject({
        method: 'OPTIONS', url: '/api/auth/sign-in/email', headers: {
          origin: preview, 'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization,content-type',
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe('*');
      expect(preflight.headers['access-control-allow-credentials']).toBeUndefined();
      const anonymous = await open.app.inject({ method: 'POST', url: '/api/v1/projects',
        headers: { origin: preview, cookie }, payload: { name: 'blocked' } });
      expect(anonymous.statusCode).toBe(401);
      const cookieRead = await open.app.inject({ method: 'GET', url: '/api/v1/me', headers: { origin: preview, cookie } });
      expect(cookieRead.statusCode).toBe(401);
      const login = await open.app.inject({ method: 'POST', url: '/api/auth/sign-in/email',
        headers: { origin: preview, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' },
        payload: { email: 'admin@example.test', password } });
      expect(login.statusCode, login.body).toBe(200);
      expect(login.headers['set-cookie']).toBeUndefined();
      const publicHost = 'sentinelforge-preview.ngrok-free.dev';
      const publicOrigin = `https://${publicHost}`;
      const publicLogin = await open.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/identifier',
        headers: {
          host: publicHost,
          origin: publicOrigin,
          'x-forwarded-host': publicHost,
          'x-forwarded-proto': 'https',
        },
        payload: { identifier: 'Test Admin', password },
      });
      expect(publicLogin.statusCode, publicLogin.body).toBe(200);
      expect(publicLogin.headers['access-control-allow-origin']).toBe(publicOrigin);
      expect(publicLogin.headers['access-control-allow-credentials']).toBe('true');
      const publicCookie = cookies(publicLogin);
      expect(publicCookie).toContain('better-auth.session_token=');
      const publicMe = await open.app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: {
          host: publicHost,
          origin: publicOrigin,
          cookie: publicCookie,
          'x-forwarded-host': publicHost,
          'x-forwarded-proto': 'https',
        },
      });
      expect(publicMe.statusCode, publicMe.body).toBe(200);
      const token = String(login.headers['set-auth-token'] ?? '');
      expect(token).not.toBe('');
      const headers = { origin: preview, authorization: `Bearer ${token}` };
      const created = await open.app.inject({ method: 'POST', url: '/api/v1/sessions', headers,
        payload: { title: 'Open CORS validation' } });
      expect(created.statusCode, created.body).toBe(201);
      const limited = await open.app.inject({ method: 'POST', url: '/api/v1/members', headers,
        payload: { name: 'Open CORS auditor', email: 'open-cors-auditor@example.test', password, roleId: 'auditor' } });
      expect(limited.statusCode, limited.body).toBe(201);
      limitedUserId = limited.json().id;
      const limitedLogin = await open.app.inject({ method: 'POST', url: '/api/auth/sign-in/email',
        headers: { origin: preview }, payload: { email: 'open-cors-auditor@example.test', password } });
      const limitedHeaders = { origin: preview, authorization: `Bearer ${limitedLogin.headers['set-auth-token']}` };
      expect((await open.app.inject({ method: 'GET', url: '/api/v1/me', headers: limitedHeaders })).statusCode).toBe(200);
      expect((await open.app.inject({ method: 'POST', url: '/api/v1/sessions', headers: limitedHeaders,
        payload: { title: 'insufficient permission' } })).statusCode).toBe(403);
      const trusted = await open.app.inject({ method: 'GET', url: '/api/v1/me', headers: { origin, cookie } });
      expect(trusted.statusCode).toBe(200);
      expect(trusted.headers['access-control-allow-origin']).toBe(origin);
      expect(trusted.headers['access-control-allow-credentials']).toBe('true');
      const out = await open.app.inject({ method: 'POST', url: '/api/auth/sign-out', headers, payload: {} });
      expect(out.statusCode, out.body).toBe(200);
      expect((await open.app.inject({ method: 'GET', url: '/api/v1/me', headers })).statusCode).toBe(401);
    } finally {
      if (limitedUserId) await open.db.delete(user).where(eq(user.id, limitedUserId));
      await open.app.close();
    }
  });

  it('persists projects, scopes, sessions, pagination and archive changes', async () => {
    const result = await request('POST', '/api/v1/projects', {
      name: 'Local fixture',
      endpoint: 'http://fixture.test',
    });
    expect(result.statusCode, result.body).toBe(201);
    projectId = result.json().id;
    const session = await request('POST', '/api/v1/sessions', {
      projectId,
      title: 'API verification',
    });
    expect(session.statusCode).toBe(201);
    expect(session.json().approvalPolicy).toBe('full');
    conversationId = session.json().id;
    const updatedSession = await request('PATCH', `/api/v1/sessions/${conversationId}`, {
      title: 'Renamed',
      pinned: true,
      approvalPolicy: 'full',
    });
    expect(updatedSession.json().pinned).toBe(true);
    expect(updatedSession.json().approvalPolicy).toBe('full');
    expect((await request('GET', `/api/v1/sessions/${conversationId}`)).json().approvalPolicy).toBe(
      'full',
    );
    const [policyAudit] = await application.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'session.update'),
          eq(auditLogs.resourceId, conversationId),
        ),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    expect(policyAudit.metadata).toMatchObject({
      titleChanged: true,
    });
    expect(
      (
        await request('PATCH', `/api/v1/sessions/${conversationId}`, {
          approvalPolicy: 'readonly',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await request('GET', `/api/v1/sessions/${conversationId}/messages`)).json().data,
    ).toEqual([]);
    const listed = await request('GET', '/api/v1/projects?page=1&pageSize=1&q=fixture');
    expect(listed.json().total).toBe(1);
    expect(listed.json().data).toHaveLength(1);
    expect(
      (await request('POST', '/api/v1/projects/batch-archive', { ids: [projectId] })).statusCode,
    ).toBe(200);
    expect((await request('GET', '/api/v1/projects?archived=true')).json().total).toBe(1);
    await request('PATCH', `/api/v1/projects/${projectId}`, { archived: false });
  });

  it('serves frontend assets created after the API starts', async () => {
    const filename = `runtime-asset-${crypto.randomUUID()}.js`;
    const assetPath = path.join(rootDirectory, 'dist', 'assets', filename);
    await writeFile(assetPath, 'export const runtimeAsset = true;');
    try {
      const response = await request('GET', `/assets/${filename}`);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers['content-type']).toContain('application/javascript');
      expect(response.body).toBe('export const runtimeAsset = true;');
    } finally {
      await rm(assetPath, { force: true });
    }
  });

  it('enforces role capabilities for team members', async () => {
    const duplicate = await request('POST', '/api/v1/members', {
      name: 'test admin',
      email: 'analyst-duplicate@example.test',
      password,
      roleId: 'analyst',
    });
    expect(duplicate.statusCode, duplicate.body).toBe(409);
    expect(duplicate.json().error.code).toBe('ACCOUNT_NAME_TAKEN');
    const created = await request('POST', '/api/v1/members', {
      name: 'Analyst',
      email: 'analyst@example.test',
      password,
      roleId: 'analyst',
    });
    expect(created.statusCode, created.body).toBe(201);
    analystId = created.json().id;
    expect(created.body).not.toContain(password);
    const login = await request(
      'POST',
      '/api/auth/sign-in/identifier',
      { identifier: 'Analyst', password },
      '',
    );
    analystCookie = cookies(login);
    expect((await request('GET', '/api/v1/members', undefined, analystCookie)).statusCode).toBe(
      403,
    );
    const badBatch = await request('POST', '/api/v1/projects/batch-archive', {
      ids: [projectId, 'missing'],
    });
    expect(badBatch.statusCode).toBe(404);
    expect((await request('GET', `/api/v1/projects/${projectId}`)).json().archived).toBe(false);
  });

  it('encrypts provider keys, preserves them on edit and performs real HTTP protocol checks', async () => {
    const input = {
      name: 'Fixture provider',
      protocol: 'openai',
      baseUrl: `${fixtureUrl}/v1`,
      apiKey: providerKey,
      isDefault: true,
      models: [
        {
          id: 'fixture-model',
          isDefault: true,
          inputPrice: 2.5,
          outputPrice: 8,
        },
      ],
    };
    const response = await request('POST', '/api/v1/providers', input);
    expect(response.statusCode, response.body).toBe(201);
    providerId = response.json().id;
    expect(response.json().hasKey).toBe(true);
    expect(response.json().models[0]).not.toHaveProperty('inputPrice');
    expect(response.json().models[0]).not.toHaveProperty('outputPrice');
    expect(response.body).not.toContain(providerKey);
    const [stored] = await application.db
      .select()
      .from(providers)
      .where(eq(providers.id, providerId));
    expect(stored.encryptedKey).not.toContain(providerKey);
    const { apiKey: _key, ...withoutKey } = input;
    expect(
      (
        await request('PUT', `/api/v1/providers/${providerId}`, {
          ...withoutKey,
          name: 'Renamed provider',
        })
      ).json().hasKey,
    ).toBe(true);
    const beforeTest = (await request('GET', '/api/v1/providers')).json().data;
    const test = await request('POST', `/api/v1/providers/${providerId}/test`);
    expect(test.statusCode, test.body).toBe(200);
    expect(test.json().ok).toBe(true);
    expect((await request('GET', '/api/v1/providers')).json().data).toEqual(beforeTest);
    expect(
      (await request('POST', `/api/v1/providers/${providerId}/discover-models`)).json().data,
    ).toEqual(['fixture-model', 'fixture-second']);
    expect((await request('POST', '/api/v1/providers', input, analystCookie)).statusCode).toBe(403);
    for (const protocol of ['anthropic', 'azure']) {
      const record = await request('POST', '/api/v1/providers', {
        ...input,
        isDefault: false,
        protocol,
        baseUrl: protocol === 'azure' ? fixtureUrl : `${fixtureUrl}/v1`,
      });
      const checked = await request('POST', `/api/v1/providers/${record.json().id}/test`);
      expect(checked.statusCode, checked.body).toBe(200);
      expect(checked.json().ok).toBe(true);
    }
    const edited = await request('PUT', `/api/v1/providers/${providerId}`, {
      ...withoutKey,
      apiKey: 'incorrect-test-key',
    });
    expect(edited.statusCode).toBe(200);
    const beforeFailedTest = (await request('GET', '/api/v1/providers')).json().data;
    const rejected = await request('POST', `/api/v1/providers/${providerId}/test`);
    expect(rejected.json().ok).toBe(false);
    expect((await request('GET', '/api/v1/providers')).json().data).toEqual(beforeFailedTest);
    expect(rejected.body).not.toContain(providerKey);
    expect(rejected.body).not.toContain('incorrect-test-key');
    await request('PUT', `/api/v1/providers/${providerId}`, input);
    const cleared = await request('PUT', `/api/v1/providers/${providerId}`, {
      ...withoutKey,
      clearKey: true,
    });
    expect(cleared.json().hasKey).toBe(false);
    expect((await request('POST', `/api/v1/providers/${providerId}/test`)).json().error.code).toBe(
      'API_KEY_REQUIRED',
    );
  });

  it('queues template optimization, confirms the draft and preserves the exported Word cover', async () => {
    const demoProject = await request('POST', '/api/v1/projects', { name: 'Word layout fixture' });
    expect(demoProject.statusCode, demoProject.body).toBe(201);
    const [oldDefault] = await application.db.select().from(providers).where(eq(providers.isDefault, true));
    const provider = await request('POST', '/api/v1/providers', {
      name: 'Template optimization fixture', protocol: 'openai', baseUrl: `${fixtureUrl}/v1`, apiKey: providerKey,
      isDefault: true, models: [{ id: 'fixture-model', isDefault: true }],
    });
    expect(provider.statusCode, provider.body).toBe(201);
    try {
      const filename = '渗透测试报告-标准模板.docx';
      const original = await readFile(path.join(rootDirectory, 'docs', 'templates', filename));
      const boundary = 'report-template-fixture-0001';
      const upload = await application.app.inject({
        method: 'POST', url: '/api/v1/report-templates', headers: {
          origin, cookie, 'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="optimize"\r\n\r\ntrue\r\n` +
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="fixture.docx"\r\n` +
            'Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n'),
          original,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
      });
      expect(upload.statusCode, upload.body).toBe(201);
      const template = upload.json();
      expect(template.optimizationRunId).toBeTruthy();
      expect(template.wordLayout).toBeNull();
      const base = `/api/v1/report-templates/${template.id}`;
      expect((await request('POST', `${base}/optimization`)).json().runId).toBe(template.optimizationRunId);
      await expect.poll(async () => {
        await application.dispatcher.tick();
        return (await request('GET', `${base}/optimization`)).json().status;
      }, {
        timeout: 12_000,
      }).toBe('ready');
      const suggestion = (await request('GET', `${base}/optimization`)).json();
      expect(suggestion.suggestion.layout.start).toBe(28);
      const untouched = (await request('GET', `${base}/word-layout`)).json();
      expect(untouched.layout).toBeNull();
      expect((await request('PATCH', `${base}/word-layout`, {
        revision: '2000-01-01T00:00:00.000Z', runId: suggestion.runId, layout: suggestion.suggestion.layout,
      })).statusCode).toBe(409);
      const applied = await request('PATCH', `${base}/word-layout`, {
        revision: suggestion.revision, runId: suggestion.runId, layout: suggestion.suggestion.layout,
        markdownSpec: suggestion.suggestion.markdownSpec,
      });
      expect(applied.statusCode, applied.body).toBe(200);
      expect(applied.json().aiOptimized).toBe(true);

      const report = await request('POST', '/api/v1/reports', {
        title: 'Word layout integration', projectId: demoProject.json().id, templateId: template.id,
      });
      expect(report.statusCode, report.body).toBe(201);
      const version = await request('POST', `/api/v1/reports/${report.json().id}/versions/manual`, {
        markdownContent: '# 文档控制信息\n\n应省略的重复控制页\n\n# 项目实施摘要\n\n使用模板导出的正文。',
      });
      expect(version.statusCode, version.body).toBe(201);
      const file = `/api/v1/reports/${report.json().id}/versions/${version.json().id}/file?type=docx`;
      const fields = Object.entries(applied.json().wordLayout.fields)
        .filter(([, source]) => source === 'custom')
        .map(([name]) => [name, `样例${name}`]);
      const exported = await request('POST', file, { mode: 'snapshot', values: Object.fromEntries(fields) });
      expect(exported.statusCode).toBe(200);
      const parts = unpackReportWord(exported.rawPayload);
      const main = strFromU8(parts['word/document.xml']);
      const header = strFromU8(parts['word/header1.xml']);
      expect(main).toContain('PENETRATION TESTING REPORT');
      expect(main).toContain('使用模板导出的正文');
      expect(main).toContain('样例客户名称');
      expect(main).not.toContain('应省略的重复控制页');
      expect(header).toContain('Word layout fixture');
      expect(header).not.toContain('{{项目名称}}');
      const standard = await request('POST', file, { mode: 'standard' });
      expect(standard.statusCode, standard.body).toBe(200);
      const standardMain = strFromU8(unpackReportWord(standard.rawPayload)['word/document.xml']);
      expect(standardMain).not.toContain('PENETRATION TESTING REPORT');
      expect((await request('GET', file)).rawPayload).toEqual(exported.rawPayload);
      expect((await request('GET', `${base}/download`)).rawPayload).toEqual(original);
      if (process.env.REPORT_TEST_WORD_PDF === '1') {
        const pdf = await request('POST', file.replace('type=docx', 'type=pdf'), { mode: 'template', values: Object.fromEntries(fields) });
        expect(pdf.statusCode, pdf.statusCode === 200 ? undefined : pdf.body).toBe(200);
        expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
      }
    } finally {
      await application.db.delete(providers).where(eq(providers.id, provider.json().id));
      if (oldDefault) await application.db.update(providers).set({ isDefault: true }).where(eq(providers.id, oldDefault.id));
    }
  }, 25_000);

  it('persists only the simplified Skill fields and validates description boundaries', async () => {
    const instructions = '\n# Markdown 指令\n\n```json\n{"value": 1}\n```\n' + '保留完整正文。'.repeat(1000);
    const input = {
      name: 'Skill field fixture',
      enabled: false,
      config: {
        description: '用途与适用场景。'.repeat(128).slice(0, 1024).padEnd(1024, '。'),
        instructions,
        triggers: ['legacy'], tools: ['http_request'], factSchema: { type: 'object' },
      },
    };
    const created = await request('POST', '/api/v1/resources/skills', input);
    expect(created.statusCode, created.body).toBe(201);
    const skill = created.json();
    expect(skill.enabled).toBe(false);
    expect(skill.config).toMatchObject({
      description: input.config.description,
      instructions,
      schemaVersion: 2,
      entrypoint: 'SKILL.md',
    });
    expect(skill.config.directory).toBeTruthy();
    expect(skill.createdAt).toBeTruthy();
    const [stored] = await application.db.select().from(resources).where(eq(resources.id, skill.id));
    expect(stored.config).toEqual(skill.config);
    for (const method of ['POST', 'PUT'] as const) {
      const endpoint = `/api/v1/resources/skills${method === 'PUT' ? `/${skill.id}` : ''}`;
      expect((await request(method, endpoint, {
        ...input, config: { description: 'x'.repeat(1025), instructions },
      })).statusCode).toBe(400);
    }
    expect((await request('PUT', `/api/v1/resources/skills/${skill.id}`, {
      name: 'Renamed skill', enabled: true, config: { description: '新描述', instructions },
    })).statusCode).toBe(200);
    const listed = (await request('GET', '/api/v1/resources/skills')).json().data
      .find((item: { id: string }) => item.id === skill.id);
    expect(listed).toMatchObject({
      name: 'Renamed skill', enabled: true, createdAt: skill.createdAt,
      config: { description: '新描述', instructions },
    });
    expect((await request('POST', '/api/v1/resources/skills', input, analystCookie)).statusCode).toBe(403);
    const legacy = await request('POST', '/api/v1/resources/skills', {
      name: 'Legacy Skill input', config: { instructions: '正文', triggers: [], tools: [] },
    });
    expect(legacy.statusCode).toBe(201);
    expect(legacy.json().config).toMatchObject({
      description: '',
      instructions: '正文',
      schemaVersion: 2,
    });
    await request('DELETE', `/api/v1/resources/skills/${skill.id}`);
    await request('DELETE', `/api/v1/resources/skills/${legacy.json().id}`);
  });

  it('manages Skill directories, files, imports, exports and run snapshots', async () => {
    const created = await request('POST', '/api/v1/resources/skills', {
      name: 'Directory fixture',
      config: {
        description: 'Directory-backed fixture',
        instructions: '# Entry\n\nRead references/guide.md.',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const skill = created.json();
    const tree = await request('GET', `/api/v1/skills/${skill.id}/tree`);
    expect(tree.statusCode, tree.body).toBe(200);
    expect(tree.json().files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'SKILL.md', type: 'file' }),
      ]),
    );

    const written = await request('PUT', `/api/v1/skills/${skill.id}/file`, {
      path: 'references/guide.md',
      content: '# Guide\n\nSupporting evidence.',
      encoding: 'utf8',
    });
    expect(written.statusCode, written.body).toBe(200);
    expect(written.json()).toMatchObject({
      path: 'references/guide.md',
      encoding: 'utf8',
      content: '# Guide\n\nSupporting evidence.',
    });
    const escapedPath = await request('PUT', `/api/v1/skills/${skill.id}/file`, {
      path: '../outside.md',
      content: 'must not be written',
      encoding: 'utf8',
    });
    expect(escapedPath.statusCode).toBe(400);
    const conflict = await request('PUT', `/api/v1/skills/${skill.id}/file`, {
      path: 'references/guide.md',
      content: 'stale write',
      encoding: 'utf8',
      baseDigest: '0'.repeat(64),
    });
    expect(conflict.statusCode).toBeGreaterThanOrEqual(400);

    const [storedSkill] = await application.db
      .select()
      .from(resources)
      .where(eq(resources.id, skill.id));
    const snapshot = await new SkillDirectoryStore(directory).snapshotForRun(
      'skill-snapshot-fixture',
      storedSkill,
    );
    expect(snapshot.rootPath).toContain(
      path.join('runtime', 'skills', 'skill-snapshot-fixture'),
    );
    expect(snapshot.files.map((entry) => entry.path)).toEqual(
      expect.arrayContaining(['SKILL.md', 'references/guide.md']),
    );

    const zip = await request('GET', `/api/v1/skills/${skill.id}/export`);
    expect(zip.statusCode, zip.body).toBe(200);
    expect(zip.headers['content-type']).toContain('application/zip');
    expect(zip.rawPayload.length).toBeGreaterThan(100);

    const imported = await request('POST', '/api/v1/skills/import', {
      enabled: true,
      files: [
        {
          path: 'imported-skill/SKILL.md',
          encoding: 'utf8',
          content:
            '---\nname: imported-directory\ndescription: >-\n  Imported directory\n  with folded metadata\n---\n# Imported\n\nUse references/note.md.',
        },
        {
          path: 'imported-skill/references/note.md',
          encoding: 'utf8',
          content: 'Imported note.',
        },
      ],
      source: { kind: 'folder' },
    });
    expect(imported.statusCode, imported.body).toBe(201);
    expect(imported.json()).toMatchObject({
      name: 'imported-directory',
      config: { description: 'Imported directory with folded metadata' },
    });
    const importedTree = await request(
      'GET',
      `/api/v1/skills/${imported.json().id}/tree`,
    );
    expect(importedTree.json().files.map((entry: { path: string }) => entry.path)).toEqual(
      expect.arrayContaining(['SKILL.md', 'references', 'references/note.md']),
    );

    await request('DELETE', `/api/v1/resources/skills/${skill.id}`);
    await request('DELETE', `/api/v1/resources/skills/${imported.json().id}`);
  });

  it('migrates legacy Skill configurations while preserving other resource and project data', async () => {
    const untouchedResources = await application.db.select().from(resources).where(ne(resources.kind, 'skills'));
    const factId = 'skill-migration-fact-fixture';
    expect((await request('POST', `/api/v1/projects/${projectId}/knowledge`, {
      facts: [{ id: factId, fact_key: 'SKILL-MIGRATION', category: 'note', summary: '独立项目事实' }],
    })).statusCode).toBe(200);
    const knowledge = (await request('GET', '/api/v1/knowledge')).json();
    expect(knowledge.facts.some((fact: { id: string }) => fact.id === factId)).toBe(true);
    const [legacy] = await application.db.insert(resources).values({
      id: 'legacy-skill-migration-fixture', kind: 'skills', name: 'Legacy skill', enabled: false,
      config: { instructions: '\n# 原始指令\n', triggers: ['trigger'], tools: ['http_request'], factSchema: { type: 'object' } },
    }).returning();
    const list = (await request('GET', '/api/v1/resources/skills')).json().data;
    expect(list.find((item: { id: string }) => item.id === legacy.id).config)
      .toMatchObject({ description: '', instructions: '\n# 原始指令\n', schemaVersion: 2 });
    await application.db.execute(sql.raw(await readFile(
      new URL('../../../packages/database/migrations/0007_simplify_skills.sql', import.meta.url), 'utf8',
    )));
    const [migrated] = await application.db.select().from(resources).where(eq(resources.id, legacy.id));
    expect(migrated).toMatchObject({
      id: legacy.id, name: legacy.name, enabled: false, createdAt: legacy.createdAt,
      config: { description: '', instructions: '\n# 原始指令\n' },
    });
    expect(Object.keys(migrated.config).sort()).toEqual(['description', 'instructions']);
    expect(await application.db.select().from(resources).where(ne(resources.kind, 'skills'))).toEqual(untouchedResources);
    expect((await request('GET', '/api/v1/knowledge')).json()).toEqual(knowledge);
    await request('POST', `/api/v1/projects/${projectId}/knowledge`, { deletedFacts: [factId] });
    await request('DELETE', `/api/v1/resources/skills/${legacy.id}`);
  });

  it('locks managed Tool definitions while exposing Pi runtime capabilities read-only', async () => {
    const tools = (await request('GET', '/api/v1/resources/tools')).json().data;
    const builtin = tools.find((item: { id: string }) => item.id === 'builtin-load_skill');
    expect(builtin.management).toEqual({
      source: 'system',
      definitionEditable: false,
      enabledEditable: false,
      deletable: false,
    });

    const locked = await request('PUT', `/api/v1/resources/tools/${builtin.id}`, {
      name: builtin.name,
      enabled: builtin.enabled,
      config: { ...builtin.config, executor: 'changed_executor' },
    });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error.code).toBe('SYSTEM_TOOL_IMMUTABLE');

    const disabled = await request('PUT', `/api/v1/resources/tools/${builtin.id}`, {
      name: builtin.name,
      enabled: false,
      config: builtin.config,
    });
    expect(disabled.statusCode, disabled.body).toBe(409);
    expect(disabled.json().error.code).toBe('SYSTEM_TOOL_IMMUTABLE');

    const approvalChanged = await request('PUT', `/api/v1/resources/tools/${builtin.id}`, {
      name: builtin.name,
      enabled: true,
      config: { ...builtin.config, requiresApproval: !builtin.config.requiresApproval },
    });
    expect(approvalChanged.statusCode, approvalChanged.body).toBe(409);
    expect(approvalChanged.json().error.code).toBe('SYSTEM_TOOL_IMMUTABLE');

    const unchanged = await request('PUT', `/api/v1/resources/tools/${builtin.id}`, {
      name: builtin.name,
      enabled: true,
      config: builtin.config,
    });
    expect(unchanged.statusCode, unchanged.body).toBe(200);
    expect(unchanged.json().enabled).toBe(true);

    expect(
      (await request('DELETE', `/api/v1/resources/tools/${builtin.id}`)).json().error.code,
    ).toBe('TOOL_DEFINITION_LOCKED');
    expect(
      (
        await request('POST', '/api/v1/resources/tools', {
          name: 'forged_builtin',
          config: { adapter: 'builtin', executor: 'jwt_decode' },
        })
      ).json().error.code,
    ).toBe('SYSTEM_TOOL_MANAGED');

    const custom = await request('POST', '/api/v1/resources/tools', {
      name: 'custom_cli_fixture',
      config: {
        adapter: 'cli',
        executor: 'cli',
        command: ['/bin/true'],
        description: 'Custom CLI fixture',
      },
    });
    expect(custom.statusCode, custom.body).toBe(201);
    expect(custom.json().management).toEqual({
      source: 'custom',
      definitionEditable: true,
      enabledEditable: true,
      deletable: true,
    });
    expect(
      (
        await request('PUT', `/api/v1/resources/tools/${custom.json().id}`, {
          name: custom.json().name,
          enabled: true,
          config: {
            ...custom.json().config,
            adapter: 'builtin',
            executor: 'jwt_decode',
          },
        })
      ).json().error.code,
    ).toBe('TOOL_ADAPTER_LOCKED');
    await request('DELETE', `/api/v1/resources/tools/${custom.json().id}`);

    const capabilities = await request('GET', '/api/v1/runtime/capabilities');
    expect(capabilities.statusCode, capabilities.body).toBe(200);
    expect(capabilities.json().data).toHaveLength(13);
    expect(capabilities.json().data.map((item: { name: string }) => item.name)).toEqual(expect.arrayContaining([
      'read',
      'write',
      'edit',
      'bash',
      'powershell',
      'codemode',
    ]));
    expect(capabilities.json().executionMode).toBe('host');
    expect(capabilities.json().data.every((item: { editable: boolean; status: string }) => !item.editable && ['available', 'not_installed', 'unavailable'].includes(item.status))).toBe(true);
    expect(
      capabilities.json().data.find((item: { name: string }) => item.name === 'codemode'),
    ).toMatchObject({ installed: true, enabled: true, executable: true });
    expect(
      (await request('GET', '/api/v1/runtime/capabilities', undefined, analystCookie)).statusCode,
    ).toBe(200);
  });

  it('serializes default provider updates', async () => {
    const input = {
      name: 'Concurrent default',
      protocol: 'openai',
      baseUrl: `${fixtureUrl}/v1`,
      isDefault: true,
    };
    const results = await Promise.all([
      request('POST', '/api/v1/providers', input),
      request('POST', '/api/v1/providers', input),
    ]);
    expect(results.every((response) => response.statusCode === 201)).toBe(true);
    const listed = await request('GET', '/api/v1/providers');
    expect(
      listed.json().data.filter((record: { isDefault: boolean }) => record.isDefault),
    ).toHaveLength(1);
  });

  it('creates API keys, restricts access by identity and revokes them', async () => {
    const created = await request('POST', '/api/auth/api-key/create', {
      name: 'Integration test',
      expiresIn: 86400,
    });
    expect(created.statusCode, created.body).toBe(200);
    key = created.json().key;
    const response = await application.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { 'x-api-key': key },
    });
    expect(response.statusCode, response.body).toBe(200);
    const listed = await request('GET', '/api/auth/api-key/list');
    expect(listed.statusCode).toBe(200);
    expect(listed.json().apiKeys).toHaveLength(1);
    expect(listed.body).not.toContain(key);
    expect(
      (await request('POST', '/api/auth/api-key/delete', { keyId: created.json().id })).statusCode,
    ).toBe(200);
    expect(
      (
        await application.app.inject({
          method: 'GET',
          url: '/api/v1/me',
          headers: { 'x-api-key': key },
        })
      ).statusCode,
    ).toBe(401);
  });

  it('uploads attachments and downloads them through access checks', async () => {
    const boundary = 'sentinelforge-test-boundary';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="openapi.json"\r\nContent-Type: application/json\r\n\r\n{"openapi":"3.1.0"}\r\n--${boundary}--\r\n`;
    const uploaded = await application.app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${conversationId}/attachments`,
      headers: { cookie, origin, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    expect(uploaded.json().sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(uploaded.json()).not.toHaveProperty('storageKey');
    const download = await request('GET', `/api/v1/artifacts/${uploaded.json().id}/download`);
    expect(download.statusCode).toBe(200);
    expect(download.body).toBe('{"openapi":"3.1.0"}');
    expect(download.headers['content-disposition']).toContain('attachment');
  });

  it('supports MFA enrollment and a challenged login through the mounted auth handler', async () => {
    const enrollment = await request(
      'POST',
      '/api/auth/two-factor/enable',
      { password },
      analystCookie,
    );
    expect(enrollment.statusCode, enrollment.body).toBe(200);
    const secret = new URL(enrollment.json().totpURI).searchParams.get('secret')!;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bits = [...secret.replace(/=/g, '')]
      .map((character) => alphabet.indexOf(character).toString(2).padStart(5, '0'))
      .join('');
    const bytes = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
    const digest = createHmac('sha1', bytes).update(counter).digest();
    const offset = digest[digest.length - 1] & 15;
    const code = String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
    // Enabling MFA rotates the session cookie before enrollment verification.
    const enrollmentCookie = cookies(enrollment);
    if (enrollmentCookie) analystCookie = `${analystCookie}; ${enrollmentCookie}`;
    const verified = await request(
      'POST',
      '/api/auth/two-factor/verify-totp',
      { code },
      analystCookie,
    );
    expect(verified.statusCode, verified.body).toBe(200);
    const login = await request(
      'POST',
      '/api/auth/sign-in/email',
      { email: 'analyst@example.test', password },
      '',
    );
    expect(login.json().twoFactorRedirect).toBe(true);
    const challengeCookie = cookies(login);
    const completed = await request(
      'POST',
      '/api/auth/two-factor/verify-totp',
      { code },
      challengeCookie,
    );
    expect(completed.statusCode, completed.body).toBe(200);
    analystCookie = cookies(completed);
    expect((await request('GET', '/api/v1/me', undefined, analystCookie)).statusCode).toBe(200);
  });

  it('revokes sessions on suspension and prevents administrator self-lockout', async () => {
    const banned = await request('PATCH', `/api/v1/members/${analystId}`, { banned: true });
    expect(banned.statusCode).toBe(200);
    expect((await request('GET', '/api/v1/me', undefined, analystCookie)).statusCode).toBe(401);
    expect(
      (
        await request(
          'POST',
          '/api/auth/sign-in/email',
          { email: 'analyst@example.test', password },
          '',
        )
      ).statusCode,
    ).toBe(403);
    const admin = (await request('GET', '/api/v1/me')).json().user;
    expect(
      (await request('PATCH', `/api/v1/members/${admin.id}`, { banned: true })).statusCode,
    ).toBe(409);
    expect(
      (
        await request('POST', '/api/auth/admin/create-user', {
          email: 'bypass@example.test',
          password,
          name: 'Bypass',
        })
      ).statusCode,
    ).toBe(404);
  });

  it('exposes API schemas, health and persisted audit records', async () => {
    expect((await request('GET', '/health/ready')).json().database).toBe('connected');
    const document = await request('GET', '/api/openapi.json');
    expect(document.statusCode, document.body).toBe(200);
    expect(document.json().paths).toHaveProperty('/api/v1/providers');
    expect(document.json().paths['/api/v1/providers'].get.security).toContainEqual({ bearer: [] });
    const authentication = await request('GET', '/api/auth/open-api/generate-schema');
    expect(authentication.statusCode).toBe(200);
    expect(authentication.json().paths).toHaveProperty('/sign-in/email');
    const audit = await request('GET', '/api/v1/audit-logs');
    expect(audit.statusCode).toBe(200);
    expect(audit.json().total).toBeGreaterThan(10);
    expect(audit.body).not.toContain(providerKey);
    expect(audit.body).not.toContain(password);
  });

  it('migrates legacy settings, patches runtime parameters and keeps local audit export', async () => {
    const original = (await request('GET', '/api/v1/runtime-settings')).json();
    const legacy = {
      ...original,
      maxLoops: 37,
      instanceName: 'Legacy name',
      storage: { driver: 's3', bucket: 'unused', region: 'us-east-1', endpoint: '' },
      logRetentionDays: 31,
      budgetUsd: 500,
      requireApproval: true,
      siem: { enabled: true, host: 'retired.example.test', port: 6514 },
    };
    await application.db.update(settings).set({ value: legacy }).where(eq(settings.id, 'platform'));
    await seedResources(application.db);
    const visible = (await request('GET', '/api/v1/runtime-settings')).json();
    expect(visible).toEqual({ ...original, maxLoops: 37 });
    const [normalized] = await application.db.select().from(settings).where(eq(settings.id, 'platform'));
    const { webSearchKeyStatus, ...storedSettings } = visible;
    expect(normalized.value).toEqual(storedSettings);
    expect((await request('GET', '/api/v1/platform')).json()).toEqual(visible);
    for (const endpoint of ['/api/v1/runtime-settings', '/api/v1/platform']) {
      for (const patch of [
        { instanceName: 'Changed' }, { storage: { driver: 's3' } }, { logRetentionDays: 90 },
        { maxLoops: 1000 }, { maxLoops: 1.5 }, { inferenceTimeout: 4 },
        { toolTimeout: 0 }, { maxConcurrentTasks: 11 }, { maxRetries: 0 }, { maxRetries: 6 },
        { maxRetries: 2.5 }, { logLevel: 'silent' },
      ]) expect((await request('PUT', endpoint, patch)).statusCode).toBe(400);
    }
    const patched = await request('PUT', '/api/v1/runtime-settings', { toolTimeout: 47, maxRetries: 5 });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json()).toEqual({ ...visible, toolTimeout: 47, maxRetries: 5 });
    const simultaneous = await Promise.all([
      request('PUT', '/api/v1/runtime-settings', { maxLoops: 999 }),
      request('PUT', '/api/v1/platform', { inferenceTimeout: 125 }),
    ]);
    expect(simultaneous.map((response) => response.statusCode)).toEqual([200, 200]);
    expect((await request('GET', '/api/v1/runtime-settings')).json())
      .toEqual({ ...visible, maxLoops: 999, inferenceTimeout: 125, toolTimeout: 47, maxRetries: 5 });
    const { webSearchKeyStatus: _keys, ...originalPatch } = original;
    await request('PUT', '/api/v1/runtime-settings', originalPatch);
    expect((await request('POST', '/api/v1/platform/siem/test', {})).statusCode).toBe(404);
    expect((await request('GET', '/api/v1/usage')).json()).not.toHaveProperty('budgetUsd');
    const audit = await request('GET', '/api/v1/audit-logs?q=runtime-settings.update');
    expect(audit.json().total).toBeGreaterThan(0);
    expect(audit.json().data.every((row: { action: string; actorName: string }) =>
      row.action === 'runtime-settings.update' && row.actorName === 'Test Admin')).toBe(true);
    const exported = await request('GET', '/api/v1/audit-logs/export');
    expect(exported.statusCode).toBe(200);
    expect(exported.headers['content-type']).toContain('application/x-ndjson');
    expect(exported.body).toContain('runtime-settings.update');
  });

  it('resolves audit actors, filters and paginates records, and prunes only records older than 90 days', async () => {
    const actorId = crypto.randomUUID();
    const prefix = `audit-regression-${crypto.randomUUID()}`;
    await application.db.insert(user).values({ id: actorId, name: `${prefix} Actor`, email: `${prefix}@example.test` });
    const day = 86400000;
    const oldId = crypto.randomUUID();
    const recentId = crypto.randomUUID();
    const snapshotId = crypto.randomUUID();
    await application.db.insert(auditLogs).values([
      { id: oldId, actorId, action: `${prefix}.expired`, sourceIp: 'local', createdAt: new Date(Date.now() - 91 * day) },
      { id: recentId, actorId, action: `${prefix}.legacy`, resourceId: 'resource-100%', sourceIp: '127.0.0.1', createdAt: new Date(Date.now() - 89 * day) },
      { id: snapshotId, actorId, action: `${prefix}.snapshot`, sourceIp: 'local', metadata: { actorName: 'Recorded account', actorEmail: 'recorded@example.test' } },
    ]);
    const legacy = (await request('GET', `/api/v1/audit-logs?q=${encodeURIComponent(`${prefix} Actor`)}`)).json();
    expect(legacy.total).toBe(1);
    expect(legacy.data[0]).toMatchObject({ id: recentId, actorName: `${prefix} Actor`, resourceId: 'resource-100%' });
    const literal = (await request('GET', `/api/v1/audit-logs?q=${encodeURIComponent('resource-100%')}`)).json();
    expect(literal.total).toBe(1);
    const first = (await request('GET', `/api/v1/audit-logs?q=${prefix}&pageSize=1`)).json();
    const second = (await request('GET', `/api/v1/audit-logs?q=${prefix}&pageSize=1&page=2`)).json();
    expect(first.total).toBe(2);
    expect(first.data[0].id).not.toBe(second.data[0].id);
    const exported = await request('GET', `/api/v1/audit-logs/export?q=${prefix}`);
    expect(exported.body).not.toContain('.expired');
    expect(exported.body.trim().split('\n')).toHaveLength(2);
    expect(exported.body).toContain('Recorded account');
    await application.db.delete(user).where(eq(user.id, actorId));
    const preserved = (await request('GET', `/api/v1/audit-logs?q=${prefix}.snapshot`)).json();
    expect(preserved.data[0]).toMatchObject({ actorId: null, actorName: 'Recorded account' });
    await pruneAuditLogs(application.db);
    expect(await application.db.select().from(auditLogs).where(eq(auditLogs.id, oldId))).toHaveLength(0);
    expect(await application.db.select().from(auditLogs).where(eq(auditLogs.id, recentId))).toHaveLength(1);
    for (const roleId of ['analyst', 'auditor']) {
      const name = `Audit ${roleId}`;
      const member = await request('POST', '/api/v1/members', { name, email: `audit-${roleId}@example.test`, password, roleId });
      expect(member.statusCode, member.body).toBe(201);
      const login = await request('POST', '/api/auth/sign-in/identifier', { identifier: name, password }, '');
      expect(login.statusCode, login.body).toBe(200);
      const session = cookies(login);
      const expected = roleId === 'auditor' ? 200 : 403;
      expect((await request('GET', '/api/v1/audit-logs', undefined, session)).statusCode).toBe(expected);
      expect((await request('GET', '/api/v1/audit-logs/export', undefined, session)).statusCode).toBe(expected);
      expect((await request('GET', '/api/v1/platform', undefined, session)).statusCode).toBe(403);
      expect((await request('GET', '/api/v1/runtime-settings', undefined, session)).statusCode).toBe(403);
      expect((await request('PUT', '/api/v1/runtime-settings', { maxLoops: 20 }, session)).statusCode).toBe(403);
    }
  });

  it('reports request and token usage without pricing or fee metrics', async () => {
    const me = (await request('GET', '/api/v1/me')).json();
    const createdAt = new Date('2026-11-18T03:00:00.000Z');
    const usageRunId = crypto.randomUUID();
    await application.db.insert(runs).values({
      id: usageRunId,
      conversationId,
      createdBy: me.user.id,
      requestId: crypto.randomUUID(),
      inputDigest: 'usage-fixture',
      status: 'success',
      content: 'Usage fixture',
      snapshot: {},
      providerId: 'provider-alpha',
      modelId: 'model-beta',
      agentId: 'agent-coordinator',
      output: 'Usage fixture output',
      usage: {
        models: {
          'provider-alpha/model-beta': {
            input: 12,
            output: 4,
            cacheRead: 30,
          },
        },
      },
      createdAt,
      updatedAt: createdAt,
    });

    const usage = await request(
      'GET',
      '/api/v1/usage?from=2026-11-18T00%3A00%3A00.000Z&to=2026-11-18T23%3A59%3A59.999Z',
    );
    expect(usage.statusCode, usage.body).toBe(200);
    expect(usage.json()).toMatchObject({
      requests: 1,
      input: 12,
      output: 4,
      cacheRead: 30,
    });
    expect(usage.json()).not.toHaveProperty('costUsd');
    expect(usage.json()).not.toHaveProperty('unpricedRuns');
    expect(usage.json().models).toEqual([
      {
        providerId: 'provider-alpha',
        providerName: null,
        modelId: 'model-beta',
        input: 12,
        output: 4,
        cacheRead: 30,
        runs: 1,
      },
    ]);
    expect(usage.json().details[0]).toMatchObject({
      providerId: 'provider-alpha',
      modelId: 'model-beta',
      input: 12,
      output: 4,
      cacheRead: 30,
    });
    expect(usage.body).not.toContain('costUsd');
    await application.db.delete(runs).where(eq(runs.id, usageRunId));
  });

  it('scopes usage visibility by admin permission and supports filtering by user and project', async () => {
    const memberEmail = `usage-member-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const createdMember = await request('POST', '/api/v1/members', {
      name: 'Usage Member',
      email: memberEmail,
      password,
      roleId: 'analyst',
    });
    expect(createdMember.statusCode, createdMember.body).toBe(201);
    const memberId = createdMember.json().id as string;
    const memberLogin = await request(
      'POST',
      '/api/auth/sign-in/email',
      { email: memberEmail, password },
      '',
    );
    const memberCookie = cookies(memberLogin);

    const projectRes = await request(
      'POST',
      '/api/v1/projects',
      { name: 'Usage Scope Project', endpoint: 'https://scope.example.test' },
    );
    expect(projectRes.statusCode, projectRes.body).toBe(201);
    const projectId = projectRes.json().id as string;

    const memberSessionRes = await request(
      'POST',
      '/api/v1/sessions',
      { title: 'Member Project Session', projectId },
      memberCookie,
    );
    expect(memberSessionRes.statusCode, memberSessionRes.body).toBe(201);
    const memberSessionId = memberSessionRes.json().id as string;

    const memberRunId = crypto.randomUUID();
    const createdAt = new Date('2026-11-19T10:00:00.000Z');
    await application.db.insert(runs).values({
      id: memberRunId,
      conversationId: memberSessionId,
      createdBy: memberId,
      requestId: crypto.randomUUID(),
      status: 'success',
      content: 'member usage check',
      output: 'done',
      error: null,
      providerId: 'provider-alpha',
      modelId: 'model-beta',
      agentId: 'agent-coordinator',
      snapshot: {},
      inputDigest: memberRunId,
      usage: {
        models: {
          'provider-alpha/model-beta': { input: 20, output: 10, cacheRead: 5 },
        },
      },
      createdAt,
      updatedAt: createdAt,
    });

    const queryRange = 'from=2026-11-19T00%3A00%3A00.000Z&to=2026-11-19T23%3A59%3A59.999Z';

    // Admin sees member's usage across workspace and can filter by userId & projectId
    const adminAll = await request('GET', `/api/v1/usage?${queryRange}`);
    expect(adminAll.statusCode, adminAll.body).toBe(200);
    expect(adminAll.json().canViewAllUsers).toBe(true);
    expect(adminAll.json().requests).toBe(1);
    expect(adminAll.json().details[0]).toMatchObject({
      userId: memberId,
      userName: 'Usage Member',
      projectId,
      projectName: 'Usage Scope Project',
    });

    const adminByUser = await request(
      'GET',
      `/api/v1/usage?${queryRange}&userId=${encodeURIComponent(memberId)}&projectId=${encodeURIComponent(projectId)}`,
    );
    expect(adminByUser.statusCode).toBe(200);
    expect(adminByUser.json().requests).toBe(1);

    const adminStandalone = await request('GET', `/api/v1/usage?${queryRange}&projectId=standalone`);
    expect(adminStandalone.statusCode).toBe(200);
    expect(adminStandalone.json().requests).toBe(0);

    // Non-admin member only sees own usage and cannot query another user's usage
    const memberSelf = await request('GET', `/api/v1/usage?${queryRange}`, undefined, memberCookie);
    expect(memberSelf.statusCode).toBe(200);
    expect(memberSelf.json().canViewAllUsers).toBe(false);
    expect(memberSelf.json().requests).toBe(1);

    const memberForbidden = await request(
      'GET',
      `/api/v1/usage?${queryRange}&userId=other-user-id`,
      undefined,
      memberCookie,
    );
    expect(memberForbidden.statusCode).toBe(403);

    await application.db.delete(runs).where(eq(runs.id, memberRunId));
  });

  it('supports admin impersonation lifecycle, blocks sensitive mutations during impersonation, and generates temporary passwords', async () => {
    const adminMe = (await request('GET', '/api/v1/me')).json();
    const targetEmail = `impersonate-target-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const created = await request('POST', '/api/v1/members', {
      name: 'Impersonate Target',
      email: targetEmail,
      password,
      roleId: 'analyst',
    });
    expect(created.statusCode, created.body).toBe(201);
    const targetId = created.json().id as string;

    // 1. One-click temporary password generation & login verification
    const genRes = await request(
      'POST',
      `/api/v1/members/${encodeURIComponent(targetId)}/reset-password`,
      { generate: true },
    );
    expect(genRes.statusCode, genRes.body).toBe(200);
    const tempPwd = genRes.json().temporaryPassword as string;
    expect(typeof tempPwd).toBe('string');
    expect(tempPwd.length).toBe(16);

    const targetLogin = await request(
      'POST',
      '/api/auth/sign-in/email',
      { email: targetEmail, password: tempPwd },
      '',
    );
    expect(targetLogin.statusCode, targetLogin.body).toBe(200);
    const targetCookie = cookies(targetLogin);

    // 2. Ordinary member cannot impersonate -> 403
    const nonAdminAttempt = await request(
      'POST',
      `/api/v1/members/${encodeURIComponent(adminMe.user.id)}/impersonate`,
      undefined,
      targetCookie,
    );
    expect(nonAdminAttempt.statusCode).toBe(403);

    // 3. Admin cannot impersonate self -> 400
    const selfAttempt = await request(
      'POST',
      `/api/v1/members/${encodeURIComponent(adminMe.user.id)}/impersonate`,
    );
    expect(selfAttempt.statusCode).toBe(400);

    // 4. Admin impersonates target user
    const impStart = await request(
      'POST',
      `/api/v1/members/${encodeURIComponent(targetId)}/impersonate`,
    );
    expect(impStart.statusCode, impStart.body).toBe(200);
    const impCookies = cookies(impStart);
    expect(impCookies).toContain('better-auth.session_token=');
    expect(impCookies).toContain('better-auth.admin_session=');

    // 5. /api/v1/me reports target user + impersonation metadata
    const impMe = await request('GET', '/api/v1/me', undefined, impCookies);
    expect(impMe.statusCode, impMe.body).toBe(200);
    expect(impMe.json().user.id).toBe(targetId);
    expect(impMe.json().impersonation).toMatchObject({
      active: true,
      actorId: adminMe.user.id,
      actorName: adminMe.user.name,
    });

    // 6. Sensitive account security mutations are blocked during impersonation
    const blockedPwdChange = await request(
      'POST',
      '/api/auth/change-password',
      { currentPassword: tempPwd, newPassword: 'AnotherStrongPassword!99' },
      impCookies,
    );
    expect(blockedPwdChange.statusCode).toBe(403);

    const blockedApiKey = await request(
      'POST',
      '/api/auth/api-key/create',
      { name: 'should-fail' },
      impCookies,
    );
    expect(blockedApiKey.statusCode).toBe(403);

    // 7. Stop impersonation restores admin session & destroys impersonation session
    const impStop = await request('POST', '/api/v1/auth/stop-impersonate', undefined, impCookies);
    expect(impStop.statusCode, impStop.body).toBe(200);
    const restoredCookies = cookies(impStop);

    const afterStopMe = await request('GET', '/api/v1/me', undefined, restoredCookies);
    expect(afterStopMe.statusCode, afterStopMe.body).toBe(200);
    expect(afterStopMe.json().user.id).toBe(adminMe.user.id);
    expect(afterStopMe.json().impersonation).toBeNull();

    // Old impersonation cookie should now be invalid
    const staleImpMe = await request('GET', '/api/v1/me', undefined, impCookies);
    expect(staleImpMe.statusCode).toBe(401);

    // Audit logs recorded both start and stop events
    const startAudit = await request('GET', '/api/v1/audit-logs?q=member.impersonate.start');
    expect(startAudit.json().total).toBeGreaterThan(0);
    const stopAudit = await request('GET', '/api/v1/audit-logs?q=member.impersonate.stop');
    expect(stopAudit.json().total).toBeGreaterThan(0);
  });

  it('unifies workspace vs personal scope across stats, storage, and cross-user approvals', async () => {
    const memberEmail = `scope-member-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const created = await request('POST', '/api/v1/members', {
      name: 'Scope Member',
      email: memberEmail,
      password,
      roleId: 'analyst',
    });
    expect(created.statusCode, created.body).toBe(201);
    const memberId = created.json().id as string;
    const login = await request(
      'POST',
      '/api/auth/sign-in/email',
      { email: memberEmail, password },
      '',
    );
    const memberCookie = cookies(login);

    // Member creates a standalone session + run + pending approval
    const standaloneSessionRes = await request(
      'POST',
      '/api/v1/sessions',
      { title: 'Member Standalone Session', projectId: null },
      memberCookie,
    );
    expect(standaloneSessionRes.statusCode, standaloneSessionRes.body).toBe(201);
    const standaloneSessionId = standaloneSessionRes.json().id as string;

    const runId = crypto.randomUUID();
    const callId = crypto.randomUUID();
    const approvalId = crypto.randomUUID();
    await application.db.insert(runs).values({
      id: runId,
      conversationId: standaloneSessionId,
      createdBy: memberId,
      requestId: crypto.randomUUID(),
      inputDigest: runId,
      status: 'awaiting_approval',
      content: 'scope test run',
      output: '',
      providerId: 'provider-alpha',
      modelId: 'model-beta',
      agentId: 'agent-coordinator',
      snapshot: {},
      usage: {},
    });
    await application.db.insert(toolCalls).values({
      id: callId,
      runId,
      name: 'bash',
      arguments: { command: 'whoami' },
      digest: 'scope-test-digest',
      status: 'awaiting_approval',
    });
    await application.db.insert(approvals).values({
      id: approvalId,
      runId,
      toolCallId: callId,
      requestedBy: memberId,
      digest: 'scope-test-digest',
      status: 'pending',
      requiredSignatures: 1,
      expiresAt: new Date(Date.now() + 3600_000),
    });

    // 1. Stats scope: admin sees member's run in workspace scope, not in me scope; non-admin gets 403 for workspace
    const adminStatsWorkspace = await request('GET', '/api/v1/stats?scope=workspace');
    expect(adminStatsWorkspace.statusCode).toBe(200);
    expect(adminStatsWorkspace.json().scope).toBe('workspace');
    expect(adminStatsWorkspace.json().canViewAllUsers).toBe(true);
    expect(
      adminStatsWorkspace.json().recentRuns.some((r: { id: string; userName?: string }) =>
        r.id === runId && r.userName === 'Scope Member',
      ),
    ).toBe(true);

    const adminStatsMe = await request('GET', '/api/v1/stats?scope=me');
    expect(adminStatsMe.statusCode).toBe(200);
    expect(adminStatsMe.json().scope).toBe('me');
    expect(
      adminStatsMe.json().recentRuns.some((r: { id: string }) => r.id === runId),
    ).toBe(false);

    const memberForbiddenStats = await request(
      'GET',
      '/api/v1/stats?scope=workspace',
      undefined,
      memberCookie,
    );
    expect(memberForbiddenStats.statusCode).toBe(403);

    // 2. Storage scope: admin sees workspace standalone conversations including member's
    const adminStorage = await request('GET', '/api/v1/storage');
    expect(adminStorage.statusCode).toBe(200);
    expect(adminStorage.json().scope).toBe('workspace');
    expect(adminStorage.json().standalone.conversationCount).toBeGreaterThanOrEqual(1);
    expect(adminStorage.json().standalone.userCount).toBeGreaterThanOrEqual(1);

    // 3. Approvals: admin (approvals:decide) can see & approve another member's pending approval
    const adminApprovals = await request('GET', '/api/v1/approvals');
    expect(adminApprovals.statusCode).toBe(200);
    const foundApproval = adminApprovals.json().data.find(
      (a: { id: string }) => a.id === approvalId,
    );
    expect(foundApproval).toMatchObject({
      id: approvalId,
      requesterId: memberId,
      requesterName: 'Scope Member',
      sessionTitle: 'Member Standalone Session',
    });

    const decideRes = await request('POST', `/api/v1/approvals/${approvalId}/decision`, {
      decision: 'approve',
      reason: 'verified cross-user approval',
    });
    expect(decideRes.statusCode, decideRes.body).toBe(200);
    expect(decideRes.json().status).toBe('approved');

    await application.db.execute(sql`delete from approval_decisions where approval_id = ${approvalId}`);
    await application.db.delete(approvals).where(eq(approvals.id, approvalId));
    await application.db.delete(toolCalls).where(eq(toolCalls.id, callId));
    await application.db.delete(runs).where(eq(runs.id, runId));
  });

  it('initializes a unique main Agent, protects it and authorizes changes', async () => {
    const initial = await request('GET', '/api/v1/agents/main');
    expect(initial.statusCode, initial.body).toBe(200);
    expect(initial.json().agent.id).toBe('agent-coordinator');
    expect(initial.json().capabilities).toEqual({ toolAccess: 'all_enabled', skillAccess: 'all_enabled', subAgentInvocationEnabled: false });
    expect((await request('GET', '/api/v1/agents/main', undefined, '')).statusCode).toBe(401);
    await request('POST', '/api/v1/members', { name: 'Agent reader', email: 'agent-reader@example.test', password, roleId: 'auditor' });
    const login = await request('POST', '/api/auth/sign-in/email', { email: 'agent-reader@example.test', password }, '');
    const readerCookie = cookies(login);
    expect((await request('GET', '/api/v1/agents/main', undefined, readerCookie)).statusCode).toBe(200);
    expect((await request('PUT', '/api/v1/agents/main', { agentId: 'agent-analyst' }, readerCookie)).statusCode).toBe(403);
    expect((await request('PUT', '/api/v1/agents/main', { agentId: '' })).statusCode).toBe(400);
    expect((await request('PUT', '/api/v1/agents/main', { agentId: 'missing' })).statusCode).toBe(404);
    expect((await request('PUT', '/api/v1/agents/main', { agentId: 'builtin-read' })).statusCode).toBe(404);
    expect((await request('DELETE', '/api/v1/resources/agents/agent-coordinator')).json().error.code).toBe('MAIN_AGENT_PROTECTED');
    const agent = initial.json().agent;
    expect((await request('PUT', `/api/v1/resources/agents/${agent.id}`, { name: agent.name, enabled: false, config: agent.config })).statusCode).toBe(409);
    const disabled = await request('POST', '/api/v1/resources/agents', { name: 'Disabled agent', enabled: false, config: {} });
    expect((await request('PUT', '/api/v1/agents/main', { agentId: disabled.json().id })).json().error.code).toBe('AGENT_DISABLED');
    const alternative = await request('POST', '/api/v1/resources/agents', { name: 'Alternative main', config: { agentRole: 'main' } });
    expect((await request('PUT', '/api/v1/agents/main', { agentId: alternative.json().id })).json().agent.id).toBe(alternative.json().id);
    expect((await request('PUT', '/api/v1/agents/main', { agentId: agent.id })).json().agent.id).toBe(agent.id);
  });

  it('serializes main Agent switching against concurrent deletion and disabling', async () => {
    for (const action of ['delete', 'disable']) {
      const created = await request('POST', '/api/v1/resources/agents', { name: `Concurrent ${action}`, config: {} });
      const agent = created.json();
      const [selected, changed] = await Promise.all([
        request('PUT', '/api/v1/agents/main', { agentId: agent.id }),
        action === 'delete' ? request('DELETE', `/api/v1/resources/agents/${agent.id}`)
          : request('PUT', `/api/v1/resources/agents/${agent.id}`, { name: agent.name, enabled: false, config: agent.config }),
      ]);
      if (selected.statusCode === 200) expect(changed.statusCode).toBe(409);
      else expect([404, 409]).toContain(selected.statusCode);
      const main = await request('GET', '/api/v1/agents/main');
      expect(main.statusCode).toBe(200);
      expect(main.json().agent.enabled).toBe(true);
      await request('PUT', '/api/v1/agents/main', { agentId: 'agent-coordinator' });
      await request('DELETE', `/api/v1/resources/agents/${agent.id}`);
    }
  });

  it('routes new runs through the main Agent with all enabled capabilities', async () => {
    const provider = await request('POST', '/api/v1/providers', {
      name: 'Main Agent provider', protocol: 'openai', baseUrl: `${fixtureUrl}/v1`,
      apiKey: providerKey, models: [{ id: 'fixture-model', isDefault: true }],
    });
    const session = await request('POST', '/api/v1/sessions', { title: 'Main Agent capabilities' });
    const sessionId = session.json().id;
    const tool = await request('POST', '/api/v1/resources/tools', {
      name: 'main_only_fixture',
      config: {
        adapter: 'cli',
        executor: 'cli',
        command: ['/bin/true'],
        readOnly: true,
      },
    });
    const skill = await request('POST', '/api/v1/resources/skills', { name: 'Available skill', config: { description: 'Fixture skill purpose and applicable scenarios', instructions: 'Fixture skill content' } });
    const server = await request('POST', '/api/v1/resources/mcp', { name: 'Disabled MCP', enabled: false, config: {} });
    await request('POST', '/api/v1/resources/tools', { name: 'disabled_mcp_fixture', config: { adapter: 'mcp', executor: 'fixture', serverId: server.json().id, readOnly: true } });
    const main = await request('POST', '/api/v1/resources/agents', { name: 'Main snapshot fixture', config: { instructions: 'Main fixture instructions', tools: ['unused_tool'] } });
    const mainId = main.json().id;
    await request('PUT', '/api/v1/agents/main', { agentId: mainId });
    try {
      const input = { requestId: crypto.randomUUID(), content: 'Main routing check', providerId: provider.json().id, modelId: 'fixture-model' };
      const created = await request('POST', `/api/v1/sessions/${sessionId}/runs`, input);
      expect(created.statusCode, created.body).toBe(202);
      expect(created.json().agentId).toBe(mainId);
      expect(created.json()).not.toHaveProperty('workflowId');
      const [stored] = await application.db.select().from(runs).where(eq(runs.id, created.json().id));
      const runtime = stored.snapshot.runtime as { tools: Array<{ name: string }>; instructions: string };
      expect(runtime.tools.some((item) => item.name === 'main_only_fixture')).toBe(true);
      expect(runtime.tools.some((item) => item.name === 'disabled_mcp_fixture')).toBe(false);
      expect(runtime.tools.some((item) => item.name === 'load_skill')).toBe(true);
      expect(runtime).not.toHaveProperty('steps');
      expect(runtime).not.toHaveProperty('agents');
      expect(runtime.instructions).toContain(skill.json().id);
      expect(runtime.instructions).toContain('Fixture skill purpose and applicable scenarios');
      expect(runtime.instructions).not.toContain('Fixture skill content');
      expect((await request('POST', `/api/v1/sessions/${sessionId}/runs`, { ...input, requestId: crypto.randomUUID(), agentId: 'agent-analyst' })).json().error.code).toBe('SUB_AGENT_NOT_SELECTABLE');
      expect((await request('POST', `/api/v1/sessions/${sessionId}/runs`, { ...input, workflowId: 'removed' })).statusCode).toBe(400);
      expect((await request('GET', '/api/v1/resources/workflows')).statusCode).toBe(400);
      const { ToolGateway } = await import('../src/tools/gateway.js');
      const loaded = await new ToolGateway({ db: application.db, auth: application.auth, config: { ...readConfig(), dataDirectory: directory } }).execute({
        runId: stored.id, callId: `${stored.id}:skill-load`, name: 'load_skill', arguments: { skillId: skill.json().id },
      });
      const [latestRun] = await application.db
        .select({ status: runs.status, error: runs.error })
        .from(runs)
        .where(eq(runs.id, stored.id));
      expect(loaded.status, JSON.stringify({ loaded, latestRun })).toBe('success');
      expect((loaded.result as { instructions: string }).instructions).toBe('Fixture skill content');
      expect((loaded.result as { description: string }).description).toBe('Fixture skill purpose and applicable scenarios');
      expect((loaded.result as { directory: string }).directory).toBeTruthy();
      expect((loaded.result as { rootPath: string }).rootPath).toContain(
        path.join('runtime', 'skills', stored.id),
      );
      expect((loaded.result as { files: Array<{ path: string }> }).files).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: 'SKILL.md' })]),
      );
      await request('PUT', `/api/v1/resources/skills/${skill.json().id}`, {
        name: skill.json().name, enabled: false, config: skill.json().config,
      });
      const unavailable = await new ToolGateway({ db: application.db, auth: application.auth, config: { ...readConfig(), dataDirectory: directory } }).execute({
        runId: stored.id, callId: `${stored.id}:skill-disabled`, name: 'load_skill', arguments: { skillId: skill.json().id },
      });
      expect(unavailable.status).toBe('failed');
      await request('PUT', '/api/v1/agents/main', { agentId: 'agent-coordinator' });
      expect((await request('POST', `/api/v1/sessions/${sessionId}/runs`, input)).json().id).toBe(stored.id);
      expect((await request('GET', `/api/v1/runs/${stored.id}`)).json().agentId).toBe(mainId);
      await application.db.update(runs).set({ status: 'success' }).where(eq(runs.id, stored.id));
    } finally {
      await request('PUT', '/api/v1/agents/main', { agentId: 'agent-coordinator' });
      await request('DELETE', `/api/v1/resources/tools/${tool.json().id}`);
    }
  });

  it('keeps builtin list tool structured outputs aligned with their schemas', async () => {
    const cases = [
      { id: 'builtin-list_projects', key: 'projects' },
      { id: 'builtin-list_project_facts', key: 'facts' },
      { id: 'builtin-list_project_findings', key: 'findings' },
    ];

    for (const toolCase of cases) {
      const tested = await request(
        'POST',
        `/api/v1/tools/${toolCase.id}/test`,
        { projectId, arguments: {} },
      );
      expect(tested.statusCode, tested.body).toBe(202);
      expect(tested.json().status, tested.body).toBe('success');
      expect(tested.json().result).toEqual({
        [toolCase.key]: expect.any(Array),
      });

      const [resource] = await application.db
        .select()
        .from(resources)
        .where(eq(resources.id, toolCase.id));
      const schema = (
        resource.config as {
          structuredOutputSchema?: object;
        }
      ).structuredOutputSchema;
      expect(schema).toBeDefined();
      const validate = new Ajv({ strict: false, allErrors: true }).compile(schema!);
      expect(validate(tested.json().result), JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it('applies smart, confirm and full approval policies without bypassing hard checks', async () => {
    const provider = await request('POST', '/api/v1/providers', {
      name: 'Approval policy provider',
      protocol: 'openai',
      baseUrl: `${fixtureUrl}/v1`,
      apiKey: providerKey,
      models: [{ id: 'fixture-model', isDefault: true }],
    });
    const createRun = async (policy: 'smart' | 'confirm' | 'full') => {
      const session = await request('POST', '/api/v1/sessions', {
        title: `Approval policy ${policy}`,
      });
      const created = await request('POST', `/api/v1/sessions/${session.json().id}/runs`, {
        requestId: crypto.randomUUID(),
        content: `Approval policy ${policy}`,
        providerId: provider.json().id,
        modelId: 'fixture-model',
        approvalPolicy: policy,
      });
      expect(created.statusCode, created.body).toBe(202);
      return created.json() as { id: string; conversationId: string };
    };
    const { ToolGateway } = await import('../src/tools/gateway.js');
    const gateway = new ToolGateway({
      db: application.db,
      auth: application.auth,
      config: { ...readConfig(), dataDirectory: directory },
    });
    const executeNative = async (
      runId: string,
      callId: string,
      name: string,
      toolArguments: Record<string, unknown>,
    ) => {
      const invocation = { runId, callId, name, arguments: toolArguments };
      const authorized = await gateway.authorize(invocation);
      if (authorized.status !== 'ready')
        return { status: authorized.status, error: authorized.error };
      const started = await gateway.startNative(invocation);
      if (started.status !== 'running')
        return { status: started.status, error: started.error };
      return gateway.completeNative(invocation, {
        status: 'success',
        output: [{ type: 'text', text: 'fixture result' }],
      });
    };

    const smart = await createRun('smart');
    const smartWrite = await executeNative(
      smart.id,
      `${smart.id}:smart-write`,
      'write',
      { path: 'output/smart.txt', content: 'smart approved' },
    );
    expect(smartWrite.status, smartWrite.error).toBe('success');
    const [smartWriteCall] = await application.db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.id, `${smart.id}:smart-write`));
    expect(smartWriteCall.riskAssessment?.level).toBe('low');
    expect(smartWriteCall.riskAssessment?.requiresApproval).toBe(false);
    expect(
      await application.db.select().from(approvals).where(eq(approvals.runId, smart.id)),
    ).toHaveLength(0);

    const smartBash = await gateway.execute({
      runId: smart.id,
      callId: `${smart.id}:smart-bash`,
      name: 'bash',
      arguments: { command: 'printf smart' },
    });
    expect(smartBash.status).toBe('awaiting_approval');
    const [smartBashCall] = await application.db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.id, `${smart.id}:smart-bash`));
    expect(smartBashCall.riskAssessment).toMatchObject({
      level: 'high',
      requiresApproval: true,
    });

    const full = await createRun('full');
    const fullBash = await executeNative(
      full.id,
      `${full.id}:full-bash`,
      'bash',
      { command: 'printf full' },
    );
    expect(fullBash.status, fullBash.error).toBe('success');
    expect(
      await application.db.select().from(approvals).where(eq(approvals.runId, full.id)),
    ).toHaveLength(0);
    const confirm = await createRun('confirm');
    const confirmInvocation = {
      runId: confirm.id,
      callId: `${confirm.id}:confirm-write`,
      name: 'write',
      arguments: { path: 'output/confirm.txt', content: 'needs approval' },
    };
    const confirmWrite = await gateway.authorize(confirmInvocation);
    expect(confirmWrite.status).toBe('awaiting_approval');
    expect(await gateway.startNative(confirmInvocation)).toMatchObject({
      status: 'awaiting_approval',
    });
  });

  it('starts and completes native tools exactly once and rejects call conflicts', async () => {
    const provider = await request('POST', '/api/v1/providers', {
      name: 'Native orchestration provider',
      protocol: 'openai',
      baseUrl: `${fixtureUrl}/v1`,
      apiKey: providerKey,
      models: [{ id: 'fixture-model', isDefault: true }],
    });
    const session = await request('POST', '/api/v1/sessions', {
      title: 'Native orchestration',
    });
    const created = await request(
      'POST',
      `/api/v1/sessions/${session.json().id}/runs`,
      {
        requestId: crypto.randomUUID(),
        content: 'Native orchestration',
        providerId: provider.json().id,
        modelId: 'fixture-model',
      },
    );
    expect(created.statusCode, created.body).toBe(202);
    const { ToolGateway } = await import('../src/tools/gateway.js');
    const gateway = new ToolGateway({
      db: application.db,
      auth: application.auth,
      config: { ...readConfig(), dataDirectory: directory },
    });
    const invocation = {
      runId: created.json().id,
      callId: `${created.json().id}:native-write`,
      name: 'write',
      arguments: {
        path: 'output/exactly-once.txt',
        content: 'written once',
      },
    };

    expect(await gateway.authorize(invocation)).toMatchObject({
      status: 'ready',
      adapter: 'native',
      replaySafe: false,
      callStatus: 'pending',
      created: true,
    });
    const firstStart = await gateway.startNative(invocation);
    expect(firstStart).toMatchObject({
      status: 'running',
      alreadyStarted: false,
      replaySafe: false,
    });
    const duplicateStart = await gateway.startNative(invocation);
    expect(duplicateStart).toMatchObject({
      status: 'running',
      alreadyStarted: true,
    });
    expect(await gateway.authorize(invocation)).toMatchObject({
      status: 'ready',
      callStatus: 'running',
      created: false,
    });
    const completion = {
      status: 'success' as const,
      output: [{ type: 'text' as const, text: 'completed once' }],
      structuredOutput: { written: true },
      details: { fixture: true },
    };
    const firstComplete = await gateway.completeNative(invocation, completion);
    const duplicateComplete = await gateway.completeNative(
      invocation,
      completion,
    );
    expect(firstComplete).toMatchObject({
      status: 'success',
      result: {
        native: {
          output: completion.output,
          structuredOutput: completion.structuredOutput,
          details: completion.details,
        },
      },
    });
    expect(duplicateComplete).toEqual(firstComplete);

    const [storedCall] = await application.db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.id, invocation.callId));
    expect(storedCall.status).toBe('success');
    expect(
      await application.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.resourceId, invocation.callId)),
    ).toHaveLength(1);
    expect(
      await application.db
        .select()
        .from(artifacts)
        .where(eq(artifacts.toolCallId, invocation.callId)),
    ).toHaveLength(1);

    await expect(
      gateway.completeNative(
        {
          ...invocation,
          arguments: {
            path: 'output/changed.txt',
            content: 'different',
          },
        },
        completion,
      ),
    ).rejects.toThrow('工具调用 ID 与原始参数不一致');
    expect(
      await gateway.authorize({
        ...invocation,
        name: 'bash',
        arguments: { command: 'printf conflict' },
      }),
    ).toMatchObject({ status: 'failed' });
  });

  it('discovers MCP metadata and preserves structured, image and truncated outputs', async () => {
    const { McpConnectionManager } = await import('../src/tools/mcp.js');
    const originalManager = application.dispatcher.services.mcp;
    const fullText = `BEGIN\n${'mcp-output-'.repeat(3000)}\nEND`;
    const fakeClient = {
      listTools: async () => ({
        tools: [
          {
            name: 'inspect_fixture',
            title: 'Inspect fixture',
            description: 'Read-only MCP fixture',
            inputSchema: {
              type: 'object',
              properties: {
                url: { type: 'string' },
              },
              required: ['url'],
              additionalProperties: false,
            },
            outputSchema: {
              type: 'object',
              properties: {
                ok: { type: 'boolean' },
                itemCount: { type: 'number' },
              },
              required: ['ok', 'itemCount'],
              additionalProperties: false,
            },
            annotations: {
              readOnlyHint: true,
              destructiveHint: false,
              idempotentHint: true,
            },
          },
        ],
      }),
      callTool: async () => ({
        content: [
          { type: 'text', text: fullText },
          {
            type: 'image',
            data: sampleImage.toString('base64'),
            mimeType: 'image/png',
          },
        ],
        structuredContent: { ok: true, itemCount: 3 },
        isError: false,
      }),
      close: async () => undefined,
    };
    const manager = new McpConnectionManager(async () => ({
      client: fakeClient as never,
      legacy: false,
      timeoutMs: 1000,
    }));
    application.dispatcher.services.mcp = manager;
    try {
      const server = await request('POST', '/api/v1/resources/mcp', {
        name: 'MCP fixture',
        config: {
          transport: 'http',
          url: 'https://mcp.example.test',
          timeoutSec: 10,
        },
      });
      expect(server.statusCode, server.body).toBe(201);
      const discovered = await request(
        'POST',
        `/api/v1/mcp/${server.json().id}/connect`,
      );
      expect(discovered.statusCode, discovered.body).toBe(200);
      expect(discovered.json().health.ok).toBe(true);
      const [mcpTool] = await application.db
        .select()
        .from(resources)
        .where(eq(resources.id, `mcp-tool-${server.json().id}-inspect_fixture`));
      expect(mcpTool.config).toMatchObject({
        adapter: 'mcp',
        executor: 'inspect_fixture',
        readOnly: true,
        requiresApproval: false,
        replaySafe: true,
        structuredOutputSchema: expect.objectContaining({ type: 'object' }),
      });

      await request('PATCH', `/api/v1/projects/${projectId}`, {
        endpoint: fixtureUrl,
        allowedTargets: [fixtureUrl],
      });
      const tested = await request('POST', `/api/v1/tools/${mcpTool.id}/test`, {
        projectId,
        arguments: { url: fixtureUrl },
      });
      expect(tested.statusCode, tested.body).toBe(202);
      expect(tested.json().status, tested.body).toBe('success');
      const result = tested.json().result as {
        native: {
          output: Array<{ type: string; text?: string; data?: string }>;
          structuredOutput: { ok: boolean; itemCount: number };
          details: { mcp: { fullOutputPath?: string } };
        };
      };
      expect(result.native.structuredOutput).toEqual({
        ok: true,
        itemCount: 3,
      });
      expect(result.native.output[0].text).toContain('Warning: truncated output');
      expect(result.native.output.some((part) => part.type === 'image')).toBe(
        true,
      );
      expect(result.native.details.mcp.fullOutputPath).toMatch(
        /^output\/mcp-output-[a-f0-9]+\.txt$/,
      );
      const outputPath = path.join(
        directory,
        'workspaces',
        tested.json().sessionId,
        result.native.details.mcp.fullOutputPath!,
      );
      expect(await readFile(outputPath, 'utf8')).toBe(fullText);
      const evidence = await application.db
        .select()
        .from(artifacts)
        .where(eq(artifacts.runId, tested.json().runId));
      expect(evidence).toHaveLength(1);
    } finally {
      application.dispatcher.services.mcp = originalManager;
      await manager.close();
      await request('PATCH', `/api/v1/projects/${projectId}`, {
        endpoint: 'http://fixture.test',
        allowedTargets: ['http://fixture.test'],
      });
    }
  });

  it('creates durable runs idempotently and returns snapshots without credentials', async () => {
    const provider = await request('POST', '/api/v1/providers', {
      name: 'Run fixture',
      protocol: 'openai',
      baseUrl: `${fixtureUrl}/v1`,
      apiKey: providerKey,
      models: [{ id: 'fixture-model', isDefault: true }],
    });
    const input = {
      requestId: crypto.randomUUID(),
      content: 'Persistent run input',
      providerId: provider.json().id,
      modelId: 'fixture-model',
    };
    const [first, duplicate] = await Promise.all([
      request('POST', `/api/v1/sessions/${conversationId}/runs`, input),
      request('POST', `/api/v1/sessions/${conversationId}/runs`, input),
    ]);
    expect([first.statusCode, duplicate.statusCode].every((status) => status < 300)).toBe(true);
    expect(first.json().id).toBe(duplicate.json().id);
    expect(first.body).not.toContain(providerKey);
    expect(first.json()).not.toHaveProperty('snapshot');
    expect(
      (
        await request('POST', `/api/v1/sessions/${conversationId}/runs`, {
          ...input,
          content: 'Different input',
        })
      ).statusCode,
    ).toBe(409);
    const snapshot = await request('GET', `/api/v1/sessions/${conversationId}/snapshot`);
    expect(snapshot.json().runs.filter((run: { id: string }) => run.id === first.json().id)).toHaveLength(1);
    expect(
      snapshot
        .json()
        .messages.filter((message: { content: string }) => message.content === input.content),
    ).toHaveLength(1);
    expect(
      snapshot
        .json()
        .messages.find((message: { content: string }) => message.content === input.content)
        ?.runId,
    ).toBe(first.json().id);
    expect(
      (await request('POST', `/api/v1/runs/${first.json().id}/control`, { action: 'pause' }))
        .statusCode,
    ).toBe(200);
    expect((await request('GET', `/api/v1/runs/${first.json().id}`)).json().status).toBe('pausing');
    expect(
      (await request('POST', `/api/v1/runs/${first.json().id}/control`, { action: 'resume' }))
        .statusCode,
    ).toBe(200);
    expect(
      (await request('POST', `/api/v1/runs/${first.json().id}/control`, { action: 'cancel' }))
        .statusCode,
    ).toBe(200);
  });

  it('persists knowledge atomically, validates graph references and exports reports', async () => {
    const payload = {
      findings: [
        {
          id: 'finding-test',
          title: 'Evidence review',
          evidence: 'Local fixture',
          severity: 'info',
        },
      ],
      facts: [
        {
          id: 'fact-a',
          fact_key: 'FACT-A',
          category: 'target',
          summary: 'Local target',
          related_vulnerability_id: 'finding-test',
        },
        { id: 'fact-b', fact_key: 'FACT-B', category: 'note', summary: 'Local observation' },
      ],
      edges: [
        {
          id: 'edge-a-b',
          source_fact_key: 'FACT-A',
          target_fact_key: 'FACT-B',
          edge_type: 'supports',
        },
      ],
    };
    const saved = await request('POST', `/api/v1/projects/${projectId}/knowledge`, payload);
    expect(saved.statusCode, saved.body).toBe(200);
    const before = (await request('GET', '/api/v1/knowledge')).json();
    expect(before.facts).toHaveLength(2);
    expect(before.edges).toHaveLength(1);
    const invalid = await request('POST', `/api/v1/projects/${projectId}/knowledge`, {
      findings: [{ id: 'must-rollback', title: 'Rollback' }],
      edges: [
        {
          id: 'bad-edge',
          source_fact_key: 'missing',
          target_fact_key: 'FACT-B',
          edge_type: 'supports',
        },
      ],
    });
    expect(invalid.statusCode).toBe(400);
    expect(
      (await request('GET', '/api/v1/knowledge'))
        .json()
        .findings.some((record: { id: string }) => record.id === 'must-rollback'),
    ).toBe(false);
    expect(
      (await request('GET', `/api/v1/projects/${projectId}/report?format=json`)).json().findings[0]
        .id,
    ).toBe('finding-test');
    const archive = await request('GET', `/api/v1/projects/${projectId}/report?format=archive`);
    expect(archive.statusCode).toBe(200);
    expect(archive.headers['content-type']).toContain('application/zip');
    expect(
      (
        await request('POST', `/api/v1/projects/${projectId}/knowledge`, {
          deletedFacts: ['fact-a'],
        })
      ).statusCode,
    ).toBe(200);
    expect((await request('GET', '/api/v1/knowledge')).json().edges).toHaveLength(0);
  });

  it('gives the Agent tools to read, create, update and delete evidence-backed fact relationships', async () => {
    const findingId = crypto.randomUUID();
    const factAId = crypto.randomUUID();
    const seeded = await request('POST', `/api/v1/projects/${projectId}/knowledge`, {
      findings: [
        {
          id: findingId,
          title: 'Relationship fixture finding',
          evidence: 'Fixture evidence',
          severity: 'info',
        },
      ],
      facts: [
        {
          id: factAId,
          fact_key: 'FACT-EDGE-A',
          category: 'target',
          summary: 'The login endpoint is reachable',
        },
        {
          id: crypto.randomUUID(),
          fact_key: 'FACT-EDGE-B',
          category: 'auth',
          summary: 'The login response distinguishes known accounts',
        },
      ],
    });
    expect(seeded.statusCode, seeded.body).toBe(200);

    const [admin] = await application.db
      .select()
      .from(user)
      .where(eq(user.email, 'admin@example.test'));
    expect(admin).toBeDefined();
    const sessionId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const toolIds = [
      'builtin-save_fact',
      'builtin-list_project_facts',
      'builtin-update_project_fact',
      'builtin-list_project_fact_edges',
      'builtin-create_project_fact_edge',
      'builtin-update_project_fact_edge',
      'builtin-delete_project_fact_edge',
    ];
    const toolRecords = await application.db
      .select()
      .from(resources)
      .where(inArray(resources.id, toolIds));
    expect(toolRecords).toHaveLength(toolIds.length);
    await application.db.insert(conversations).values({
      id: sessionId,
      title: 'Fact relationships',
      projectId,
      createdBy: admin.id,
      archived: true,
    });
    await application.db.insert(runs).values({
      id: runId,
      conversationId: sessionId,
      createdBy: admin.id,
      requestId: crypto.randomUUID(),
      inputDigest: runId,
      status: 'running',
      content: 'Fact relationship fixture',
      providerId: 'manual',
      modelId: 'manual',
      snapshot: {
        manual: true,
        executionMode: 'host',
        outputBaseline: null,
        tools: toolRecords,
        scope: [],
        input: { approvalPolicy: 'full' },
      },
    });
    const { ToolGateway } = await import('../src/tools/gateway.js');
    const gateway = new ToolGateway({
      db: application.db,
      auth: application.auth,
      config: { ...readConfig(), dataDirectory: directory },
    });
    const executeTool = (name: string, args: Record<string, unknown>) =>
      gateway.execute({
        runId,
        callId: `${runId}:${crypto.randomUUID()}`,
        name,
        arguments: args,
      });

    const savedFact = await executeTool('save_project_fact', {
      projectId,
      summary: 'Confirmed account enumeration signal',
      body: 'The response differs for known and unknown accounts.',
      category: 'finding',
      confidence: 'confirmed',
      relatedVulnerabilityId: findingId,
    });
    expect(savedFact.status, savedFact.error).toBe('success');
    const savedFactResult = savedFact.result as { id: string };
    const [linkedFact] = await application.db
      .select()
      .from(projectFacts)
      .where(eq(projectFacts.id, savedFactResult.id));
    expect(linkedFact.related_vulnerability_id).toBe(findingId);

    const duplicateFact = await executeTool('save_project_fact', {
      projectId,
      summary: 'Confirmed account enumeration signal',
      body: 'The response differs for known and unknown accounts.',
      category: 'finding',
      confidence: 'confirmed',
      relatedVulnerabilityId: findingId,
    });
    expect(duplicateFact.status, duplicateFact.error).toBe('success');
    expect(duplicateFact.result).toMatchObject({
      id: savedFactResult.id,
      saved: false,
      updated: false,
    });
    const matchingFacts = await application.db
      .select()
      .from(projectFacts)
      .where(
        and(
          eq(projectFacts.project_id, projectId),
          eq(projectFacts.summary, 'Confirmed account enumeration signal'),
        ),
      );
    expect(matchingFacts).toHaveLength(1);

    const updatedRelationshipFact = await executeTool('update_project_fact', {
      projectId,
      factId: factAId,
      relatedVulnerabilityId: findingId,
    });
    expect(updatedRelationshipFact.status, updatedRelationshipFact.error).toBe('success');
    const [relinkedFact] = await application.db
      .select()
      .from(projectFacts)
      .where(eq(projectFacts.id, factAId));
    expect(relinkedFact.related_vulnerability_id).toBe(findingId);

    const createdEdge = await executeTool('create_project_fact_edge', {
      projectId,
      sourceFactKey: 'FACT-EDGE-A',
      targetFactKey: 'FACT-EDGE-B',
      edgeType: 'leads_to',
      description: 'The reachable endpoint exposes the distinguishing response.',
    });
    expect(createdEdge.status, createdEdge.error).toBe('success');
    const createdEdgeResult = createdEdge.result as { id: string; saved: boolean };
    expect(createdEdgeResult.saved).toBe(true);

    const duplicateEdge = await executeTool('create_project_fact_edge', {
      projectId,
      sourceFactKey: 'FACT-EDGE-A',
      targetFactKey: 'FACT-EDGE-B',
      edgeType: 'leads_to',
      description: 'A duplicate description must not replace the saved edge.',
    });
    expect(duplicateEdge.status, duplicateEdge.error).toBe('success');
    expect((duplicateEdge.result as { saved: boolean }).saved).toBe(false);
    expect((duplicateEdge.result as { id: string }).id).toBe(createdEdgeResult.id);

    const updatedEdge = await executeTool('update_project_fact_edge', {
      projectId,
      edgeId: createdEdgeResult.id,
      edgeType: 'supports',
      description: 'The endpoint response supports the enumeration finding.',
    });
    expect(updatedEdge.status, updatedEdge.error).toBe('success');

    const listedEdges = await executeTool('list_project_fact_edges', {
      projectId,
      factKey: 'FACT-EDGE-A',
    });
    expect(listedEdges.status, listedEdges.error).toBe('success');
    expect(listedEdges.result).toMatchObject({
      edges: [
        {
          id: createdEdgeResult.id,
          edgeType: 'supports',
          sourceFactSummary: 'The login endpoint is reachable',
          targetFactSummary: 'The login response distinguishes known accounts',
        },
      ],
    });

    const listedFacts = await executeTool('list_project_facts', { projectId });
    expect(listedFacts.status, listedFacts.error).toBe('success');
    const relationshipFact = (
      listedFacts.result as {
        facts: Array<{
          factKey: string;
          relatedVulnerabilityId: string | null;
          edges: Array<{ id: string; direction: string }>;
        }>;
      }
    ).facts.find((fact) => fact.factKey === 'FACT-EDGE-A');
    expect(relationshipFact?.edges).toEqual([
      expect.objectContaining({ id: createdEdgeResult.id, direction: 'outbound' }),
    ]);
    const vulnerabilityFact = (
      listedFacts.result as {
        facts: Array<{ id: string; relatedVulnerabilityId: string | null }>;
      }
    ).facts.find((fact) => fact.id === savedFactResult.id);
    expect(vulnerabilityFact?.relatedVulnerabilityId).toBe(findingId);

    const preview = await request('GET', `/api/v1/agent-run-preview?projectId=${projectId}`);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().runtime.context).toContain('项目事实关系：');
    expect(preview.json().runtime.context).toContain(
      'The endpoint response supports the enumeration finding.',
    );
    expect(preview.json().runtime.systemInstructions).toContain(
      'create_project_fact_edge',
    );

    const relationAudit = await application.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'agent.tool.create_project_fact_edge'));
    expect(relationAudit.length).toBeGreaterThan(0);

    const otherProject = await request('POST', '/api/v1/projects', {
      name: 'Cross-project relationship fixture',
    });
    const otherFindingId = crypto.randomUUID();
    await request(
      'POST',
      `/api/v1/projects/${otherProject.json().id}/knowledge`,
      {
        findings: [
          {
            id: otherFindingId,
            title: 'Other project finding',
            evidence: 'Other project evidence',
          },
        ],
      },
    );
    const crossProjectFact = await executeTool('save_project_fact', {
      projectId,
      summary: 'Invalid cross-project link',
      body: 'Must be rejected.',
      category: 'note',
      relatedVulnerabilityId: otherFindingId,
    });
    expect(crossProjectFact.status).toBe('failed');

    const crossProjectUpdate = await executeTool('update_project_fact', {
      projectId,
      factId: factAId,
      relatedVulnerabilityId: otherFindingId,
    });
    expect(crossProjectUpdate.status).toBe('failed');

    const deletedEdge = await executeTool('delete_project_fact_edge', {
      projectId,
      edgeId: createdEdgeResult.id,
    });
    expect(deletedEdge.status, deletedEdge.error).toBe('success');
    expect((await application.db.select().from(factEdges)).some(
      (edge) => edge.id === createdEdgeResult.id,
    )).toBe(false);
  });

  it('requires two distinct approvals and binds decisions to tool arguments', async () => {
    const [builtinBash] = await application.db
      .select()
      .from(resources)
      .where(eq(resources.id, 'builtin-bash'));
    const tested = await request('POST', `/api/v1/tools/${builtinBash.id}/test`, {
      arguments: { command: 'printf "approval-test\\n"' },
    });
    expect(tested.statusCode, tested.body).toBe(202);
    expect(tested.json().status, tested.body).toBe('awaiting_approval');
    const [approval] = await application.db
      .select()
      .from(approvals)
      .where(eq(approvals.runId, tested.json().runId));
    await application.db
      .update(approvals)
      .set({ requiredSignatures: 2 })
      .where(eq(approvals.id, approval.id));
    const first = await request('POST', `/api/v1/approvals/${approval.id}/decision`, {
      decision: 'approve',
    });
    expect(first.json().status).toBe('pending');
    expect(
      (
        await request('POST', `/api/v1/approvals/${approval.id}/decision`, { decision: 'approve' })
      ).json().status,
    ).toBe('pending');
    const secondAdmin = await request('POST', '/api/v1/members', {
      name: 'Second approver',
      email: 'second@example.test',
      password,
      roleId: 'admin',
    });
    expect(secondAdmin.statusCode).toBe(201);
    const login = await request(
      'POST',
      '/api/auth/sign-in/email',
      { email: 'second@example.test', password },
      '',
    );
    const approved = await request(
      'POST',
      `/api/v1/approvals/${approval.id}/decision`,
      { decision: 'approve' },
      cookies(login),
    );
    expect(approved.json().status).toBe('approved');
    const executed = await request('POST', `/api/v1/tool-tests/${tested.json().runId}/poll`);
    expect(executed.json().status).toBe('success');
    const repeated = await request('POST', `/api/v1/tool-tests/${tested.json().runId}/poll`);
    expect(repeated.json().status).toBe('success');
    const direct = await request('POST', `/api/v1/tools/${builtinBash.id}/test`, {
      projectId,
      arguments: { command: 'printf "approval-evidence\\n"' },
    });
    expect(direct.json().status).toBe('awaiting_approval');
    const [directApproval] = await application.db
      .select()
      .from(approvals)
      .where(eq(approvals.runId, direct.json().runId));
    expect(
      (
        await request('POST', `/api/v1/approvals/${directApproval.id}/decision`, {
          decision: 'approve',
        })
      ).json().status,
    ).toBe('approved');
    const directExecuted = await request(
      'POST',
      `/api/v1/tool-tests/${direct.json().runId}/poll`,
    );
    expect(directExecuted.json().status).toBe('success');
    const evidenceFiles = (
      await request('GET', `/api/v1/sessions/${direct.json().sessionId}/attachments`)
    ).json().data;
    expect(evidenceFiles).toHaveLength(1);
    expect(evidenceFiles[0].runId).toBe(direct.json().runId);
    const evidence = await request('GET', `/api/v1/artifacts/${evidenceFiles[0].id}/download`);
    expect(evidence.statusCode).toBe(200);
    expect(evidence.json().arguments.command).toBe('printf "approval-evidence\\n"');
    const report = (
      await request('GET', `/api/v1/projects/${projectId}/report?format=json`)
    ).json();
    expect(report.artifacts.some((file: { id: string }) => file.id === evidenceFiles[0].id)).toBe(
      true,
    );
    expect(
      report.toolCalls.some((call: { runId: string }) => call.runId === direct.json().runId),
    ).toBe(true);
    const pending = await request('POST', `/api/v1/tools/${builtinBash.id}/test`, {
      arguments: { command: 'printf "pending-approval\\n"' },
    });
    const cancelledId = pending.json().runId;
    expect(pending.json().status).toBe('awaiting_approval');
    expect(
      (await request('POST', `/api/v1/runs/${cancelledId}/control`, { action: 'cancel' }))
        .statusCode,
    ).toBe(200);
    expect((await request('POST', `/api/v1/tool-tests/${cancelledId}/poll`)).json().status).toBe(
      'cancelled',
    );
    expect((await request('GET', `/api/v1/runs/${cancelledId}`)).json().status).toBe('cancelled');
  });

  it('approves official host tools and archives versioned output evidence', async () => {
    const tool = await request('POST', '/api/v1/tools/builtin-write/test', { projectId, arguments: { path: 'output/evidence.txt', content: 'host evidence' } });
    expect(tool.statusCode, tool.body).toBe(202);
    expect(tool.json().status, tool.body).toBe('awaiting_approval');
    const { runId, sessionId } = tool.json();
    const [approval] = await application.db.select().from(approvals).where(eq(approvals.runId, runId));
    expect((await request('POST', `/api/v1/approvals/${approval.id}/decision`, { decision: 'approve' })).json().status).toBe('approved');
    const execution = await request('POST', `/api/v1/tool-tests/${runId}/poll`);
    expect(execution.json().status, execution.body).toBe('success');
    expect(await readFile(path.join(directory, 'workspaces', sessionId, 'output/evidence.txt'), 'utf8')).toBe('host evidence');
    const [run] = await application.db.select().from(runs).where(eq(runs.id, runId));
    await archiveOutputs(application.dispatcher.services, run);
    await archiveOutputs(application.dispatcher.services, run);
    const files = (await request('GET', `/api/v1/sessions/${sessionId}/attachments`)).json().data;
    const evidence = files.filter((file: { filename: string }) => file.filename === 'output/evidence.txt');
    expect(evidence).toHaveLength(1);
    expect((await request('GET', `/api/v1/artifacts/${evidence[0].id}/download`)).body).toBe('host evidence');
    expect(evidence[0].sha256).toHaveLength(64);
    await writeFile(path.join(directory, 'workspaces', sessionId, 'output/evidence.txt'), 'later run evidence');
    await archiveOutputs(application.dispatcher.services, run);
    const archivedAgain = (await request('GET', `/api/v1/sessions/${sessionId}/attachments`)).json().data;
    expect(archivedAgain.filter((file: { filename: string }) => file.filename === 'output/evidence.txt')).toHaveLength(1);
    expect((await request('GET', `/api/v1/artifacts/${evidence[0].id}/download`)).body).toBe('host evidence');
    const repeat = await request('POST', `/api/v1/tool-tests/${runId}/poll`);
    expect(repeat.json().result).toEqual(execution.json().result);
  });

  it('hands off conversation context and verifies archived image results across repeated admissions', async () => {
    if (!cookie) {
      const identity = { name: 'Runtime Test Admin', email: 'runtime-admin@example.test', password };
      expect((await request('POST', '/api/v1/setup', identity, '')).statusCode).toBe(201);
      cookie = cookies(await request('POST', '/api/auth/sign-in/email', { email: identity.email, password }, ''));
    }
    const provider = await request('POST', '/api/v1/providers', {
      name: 'Runtime integration fixture', protocol: 'openai', baseUrl: `${fixtureUrl}/v1`,
      apiKey: providerKey, models: [{ id: 'fixture-model', isDefault: true }],
    });
    const preview = (
      await request(
        'GET',
        `/api/v1/agent-run-preview?projectId=${projectId}`,
      )
    ).json();
    expect(
      preview.runtime.promptSections.map(
        (section: { key: string }) => section.key,
      ),
    ).toEqual([
      'platform',
      'core_prompt',
      'project',
      'skill_catalog',
      'deferred_tools',
      'instructions',
      'core_anchor',
    ]);
    const { id: sessionId } = (
      await request('POST', '/api/v1/sessions', {
        title: 'Runtime verification fixture',
        projectId,
      })
    ).json();
    const headers = { authorization: `Bearer ${hostRuntime.adapter.config.INTERNAL_SERVICE_TOKEN}` };
    const submit = async (input: { content: string; handoff?: string }, contextWindow?: number) => {
      const payload = { requestId: crypto.randomUUID(), providerId: provider.json().id, approvalPolicy: 'full', ...input };
      const url = `/api/v1/sessions/${sessionId}/runs`;
      const response = await request('POST', url, payload);
      expect(response.statusCode, response.body).toBe(202);
      const id = response.json().id;
      expect((await request('POST', url, payload)).json().id).toBe(id);
      const [run] = await application.db.select().from(runs).where(eq(runs.id, id));
      run.snapshot.outputBaseline = await outputBaseline(application.dispatcher.services, sessionId);
      await application.db.update(runs).set({ snapshot: run.snapshot }).where(eq(runs.id, id));
      if (input.handoff) {
        const output = path.join(directory, 'workspaces', sessionId, 'output');
        await writeFile(path.join(output, 'sample.png'), sampleImage);
        await writeFile(path.join(output, 'report.json'), '{invalid');
      }
      const runtime = await runtimeInput(run, application.dispatcher.services);
      if (contextWindow) {
        runtime.tools = [];
        runtime.providers = runtime.providers.filter((item) => item.id === runtime.model.provider);
        runtime.providers[0].models[0].tokens = contextWindow;
      }
      const start = () => hostRuntime.app.inject({ method: 'POST', url: '/internal/runs/start', headers, payload: runtime });
      expect((await start()).statusCode).toBe(200);
      let status = hostRuntime.store.get(id)?.status;
      for (
        let attempt = 0;
        attempt < 50 && !['success', 'failed'].includes(status ?? '');
        attempt++
      ) {
        await delay(200);
        status = hostRuntime.store.get(id)?.status;
      }
      const diagnosticCalls = await application.db
        .select()
        .from(toolCalls)
        .where(eq(toolCalls.runId, id));
      expect(
        status,
        JSON.stringify({
          calls: diagnosticCalls,
          events: hostRuntime.store
            .events(0, 10000)
            .filter((event) => event.runId === id),
        }),
      ).toMatch(/^(success|failed)$/);
      const statuses = hostRuntime.store.events(0, 10000).filter((event) => event.runId === id && event.type === 'run.status');
      expect(hostRuntime.store.get(id)?.status, JSON.stringify(statuses.map((event) => event.data))).toBe('success');
      expect((await start()).statusCode).toBe(200);
      return id;
    };
    const first = await submit({ content: 'PREVIOUS_PHASE_FIXTURE' });
    const [firstRun] = await application.db
      .select()
      .from(runs)
      .where(eq(runs.id, first));
    const firstRuntime = firstRun.snapshot.runtime as {
      promptSections: typeof preview.runtime.promptSections;
      instructions: string;
      context: string;
    };
    expect(firstRuntime.promptSections).toEqual(
      preview.runtime.promptSections,
    );
    expect(firstRuntime.instructions).toBe(preview.runtime.instructions);
    expect(firstRuntime.context).toBe(preview.runtime.context);
    const runtimeConfig = hostRuntime.adapter.config;
    await hostRuntime.app.close();
    hostRuntime = await buildRuntimeApp(runtimeConfig);
    await hostRuntime.app.listen({ host: '127.0.0.1', port: Number(new URL(hostRuntimeUrl).port) });
    const second = await submit({ content: 'READ_FIXTURE_IMAGE', handoff: 'MOVED_TO_IMAGE_REVIEW' });
    const handedOff = modelRequests.map((body) => JSON.stringify(body)).filter((body) => body.includes('READ_FIXTURE_IMAGE'));
    expect(handedOff.length).toBeGreaterThanOrEqual(2);
    expect(handedOff.every((body) => body.includes('MOVED_TO_IMAGE_REVIEW') && !body.includes('PREVIOUS_PHASE_FIXTURE'))).toBe(true);
    const imageReadCalls = await application.db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.runId, second));
    expect(
      imageReadCalls.find((call) => call.name === 'read')?.status,
      JSON.stringify(imageReadCalls),
    ).toBe('success');
    expect(handedOff.some((body) => body.includes(`data:image/png;base64,${sampleImage.toString('base64')}`))).toBe(true);
    const [firstCheck] = await application.db.select().from(runEvents).where(eq(runEvents.eventId, `${first}:verification`));
    expect(firstCheck.data).toMatchObject({ status: 'passed', artifacts: 0 });
    const [secondCheck] = await application.db.select().from(runEvents).where(eq(runEvents.eventId, `${second}:verification`));
    expect(secondCheck.data).toMatchObject({ status: 'failed', issues: ['无法读取证据或报告格式无效：output/report.json'] });
    const repeated = await application.app.inject({ method: 'POST', url: `/internal/runs/${second}/verify`, headers });
    expect(repeated.json()).toEqual(secondCheck.data);
    const audits = await application.db.select().from(auditLogs).where(eq(auditLogs.id, `${second}:verification`));
    expect(audits).toHaveLength(1);
    const files = (await request('GET', `/api/v1/sessions/${sessionId}/attachments`)).json().data;
    const image = files.find((file: { filename: string }) => file.filename === 'output/sample.png');
    expect(image.contentType).toBe('image/png');
    expect((await request('GET', `/api/v1/artifacts/${image.id}/preview`)).rawPayload).toEqual(sampleImage);
    expect((await request('GET', `/api/v1/sessions/${sessionId}/snapshot`)).body).toContain('PREVIOUS_PHASE_FIXTURE');
    const output = path.join(directory, 'workspaces', sessionId, 'output');
    await writeFile(path.join(output, 'codemode.txt'), 'CODEMODE_VALIDATION_OK');
    const codemodeRun = await submit({ content: 'CODEMODE_VALIDATION' });
    expect(modelRequests.some((messages) => JSON.stringify(messages).includes('CODEMODE_VALIDATION_OK'))).toBe(true);
    const codemodeCalls = await application.db
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.runId, codemodeRun));
    expect(
      codemodeCalls.find((call) => call.name === 'read'),
      JSON.stringify(codemodeCalls),
    ).toMatchObject({ name: 'read', status: 'success' });
    const savedRun = await submit({ content: 'CODEMODE_SAVE_FINDING' });
    const savedCalls = await application.db.select().from(toolCalls).where(eq(toolCalls.runId, savedRun));
    const savedFinding = savedCalls.find((call) => call.name === 'save_finding');
    expect(savedFinding, JSON.stringify(savedCalls)).toMatchObject({ status: 'success', result: { saved: true, evidenceTruncated: true } });
    expect(savedFinding?.result?.archivedEvidenceFiles).toEqual(expect.arrayContaining([expect.stringContaining('output/evidence/')]));
    const savedEvidence = (savedFinding!.result!.archivedEvidenceFiles as string[])[0].replace(/ \(\d+ bytes\)$/, '');
    expect(await readFile(path.join(directory, 'workspaces', sessionId, savedEvidence), 'utf8')).toContain('CODEMODE_VALIDATION_OK');
    const mainAgent = (await request('GET', '/api/v1/agents/main')).json().agent;
    const [mainResource] = await application.db.select().from(resources).where(eq(resources.id, mainAgent.id));
    await application.db.update(resources).set({ config: { ...mainResource.config, allowSubAgents: true } }).where(eq(resources.id, mainResource.id));
    try {
      const workerRun = await submit({ content: 'WORKER_NATIVE_VALIDATION' });
      const workerCalls = await application.db.select().from(toolCalls).where(eq(toolCalls.runId, workerRun));
      const workerRead = workerCalls.find((call) => call.name === 'read');
      expect(workerRead, JSON.stringify({ calls: workerCalls, events: hostRuntime.store.events(0, 10000).filter((event) => event.runId === workerRun) })).toMatchObject({ status: 'success' });
      expect(workerRead!.id).toContain(':w1:1:');
      const workerAudit = await application.db.select().from(auditLogs).where(eq(auditLogs.resourceId, workerRead!.id));
      expect(workerAudit.some((record) => (record.metadata.worker as { workerId?: string } | undefined)?.workerId === 'w1')).toBe(true);
    } finally {
      await application.db.update(resources).set({ config: mainResource.config }).where(eq(resources.id, mainResource.id));
    }
    const compacted = await submit({ content: `FACT-compact-fixture ${'Project notes. '.repeat(1400)}` }, 8192);
    await submit({ content: `Continue. ${'Follow-up notes. '.repeat(900)}` }, 8192);
    const compactEvents = hostRuntime.store.events(0, 10000).filter((event) =>
      event.type === 'context.compacted' && event.sessionId === sessionId);
    expect(compactEvents.length).toBeGreaterThan(0);
    expect(modelRequests.some((messages) => JSON.stringify(messages).includes('Summarize the supplied security assessment history as concise JSON only'))).toBe(true);
    expect(modelRequests.some((messages) => JSON.stringify(messages).includes('check notes'))).toBe(true);
    expect((await request('GET', `/api/v1/runs/${compacted}`)).body).toContain('FACT-compact-fixture');
  }, 30000);

  it('enforces multi-target scope and worker gateway policy with durable attribution', async () => {
    const project = (
      await request('POST', '/api/v1/projects', {
        name: 'Hardening scope',
        endpoint: 'https://example.com',
        allowedTargets: ['https://example.com', fixtureUrl],
      })
    ).json();
    const session = (
      await request('POST', '/api/v1/sessions', { title: 'Hardening scope', projectId: project.id })
    ).json();
    const provider = (
      await request('POST', '/api/v1/providers', {
        name: 'Hardening fixture',
        protocol: 'openai',
        baseUrl: `${fixtureUrl}/v1`,
        apiKey: providerKey,
        models: [{ id: 'fixture-model', isDefault: true }],
      })
    ).json();
    // Legacy HTTP definitions remain valid in run snapshots.
    const { toolConfigSchema } = await import('@sentinelforge/contracts');
    await application.db.insert(resources).values({
      id: 'scope-http-fixture',
      kind: 'tools',
      name: 'scope_http_fixture',
      enabled: true,
      config: toolConfigSchema.parse({
        executor: 'http_request',
        description: 'Scope integration fixture',
        parameters: {
          type: 'object',
          properties: { url: { type: 'string' }, method: { type: 'string' } },
          required: ['url'],
        },
        readOnly: true,
        replaySafe: true,
        scopeRequired: true,
      }),
    });
    const run = (
      await request('POST', `/api/v1/sessions/${session.id}/runs`, {
        requestId: crypto.randomUUID(),
        content: 'Scope regression',
        providerId: provider.id,
        approvalPolicy: 'confirm',
      })
    ).json();
    const [record] = await application.db.select().from(runs).where(eq(runs.id, run.id));
    expect(record.snapshot.scope).toEqual(['https://example.com', fixtureUrl]);
    const { ToolGateway } = await import('../src/tools/gateway.js');
    const gateway = new ToolGateway(application.dispatcher.services);
    const worker = { batchId: 'batch-regression', workerId: 'worker-regression', attempt: 1 };
    const invocation = {
      runId: run.id,
      callId: `${run.id}:worker-bash`,
      name: 'bash',
      arguments: { command: 'printf fixture' },
      worker,
    };
    expect(await gateway.authorize(invocation)).toMatchObject({ status: 'awaiting_approval' });
    expect(await gateway.startNative(invocation)).toMatchObject({ status: 'awaiting_approval' });
    const mutation = await gateway.execute({
      runId: run.id,
      callId: `${run.id}:worker-save`,
      name: 'save_finding',
      arguments: { title: 'Blocked mutation', description: 'Blocked', severity: 'info' },
      worker,
    });
    expect(mutation).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('子 Agent'),
    });
    expect(
      await application.db
        .select()
        .from(toolCalls)
        .where(eq(toolCalls.id, `${run.id}:worker-save`)),
    ).toHaveLength(0);
    const http = {
      runId: run.id,
      callId: `${run.id}:multi-target`,
      name: 'scope_http_fixture',
      arguments: { url: fixtureUrl, method: 'GET' },
    };
    expect(await gateway.authorize(http)).toMatchObject({ status: 'awaiting_approval' });
    await request('PATCH', `/api/v1/projects/${project.id}`, {
      allowedTargets: ['https://example.com'],
    });
    expect(await gateway.authorize({ ...http, callId: `${run.id}:narrowed` })).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('范围'),
    });
    const [pendingApproval] = await application.db
      .select()
      .from(approvals)
      .where(eq(approvals.toolCallId, invocation.callId));
    expect(pendingApproval).toBeDefined();
    const [audit] = await application.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.resourceId, invocation.callId));
    expect(audit.metadata).toMatchObject({ runId: run.id, worker });
    await application.db
      .update(resources)
      .set({ enabled: false })
      .where(eq(resources.name, 'bash'));
    try {
      expect(
        await gateway.authorize({ ...invocation, callId: `${run.id}:disabled` }),
      ).toMatchObject({ status: 'failed', error: expect.stringContaining('停用') });
    } finally {
      await application.db
        .update(resources)
        .set({ enabled: true })
        .where(eq(resources.name, 'bash'));
    }
  });

  it('keeps overview aggregates complete beyond the bounded findings list and isolates project queries', async () => {
    const project = (
      await request('POST', '/api/v1/projects', { name: 'Knowledge aggregates' })
    ).json();
    const archived = (
      await request('POST', '/api/v1/projects', { name: 'Archived aggregates' })
    ).json();
    const before = (await request('GET', '/api/v1/knowledge?view=overview')).json().summary;
    const inserted = await request('POST', `/api/v1/projects/${project.id}/knowledge`, {
      facts: [
        {
          id: crypto.randomUUID(),
          fact_key: 'AGGREGATE',
          category: 'note',
          summary: 'Aggregate fact',
        },
      ],
      findings: Array.from({ length: 105 }, (_, index) => ({
        id: crypto.randomUUID(),
        title: `Aggregate ${index}`,
        severity: 'high',
        status: 'open',
      })),
    });
    expect(inserted.statusCode, inserted.body).toBe(200);
    await request('POST', `/api/v1/projects/${archived.id}/knowledge`, {
      findings: [{ id: crypto.randomUUID(), title: 'Archived', severity: 'critical' }],
    });
    await request('PATCH', `/api/v1/projects/${archived.id}`, { archived: true });
    const overview = (await request('GET', '/api/v1/knowledge?view=overview')).json();
    expect(overview.findings).toHaveLength(100);
    expect(
      overview.summary.projectCounts.find(
        (item: { projectId: string }) => item.projectId === project.id,
      ),
    ).toMatchObject({ factCount: 1, findingCount: 105, unresolvedHigh: 105 });
    expect(overview.summary.factCount).toBe(before.factCount + 1);
    expect(
      overview.summary.projectCounts.some(
        (item: { projectId: string }) => item.projectId === archived.id,
      ),
    ).toBe(false);
    const scoped = (await request('GET', `/api/v1/knowledge?projectId=${project.id}`)).json();
    expect(scoped.findings).toHaveLength(105);
    expect(scoped.facts).toHaveLength(1);
    expect(
      scoped.findings.every((item: { project_id: string }) => item.project_id === project.id),
    ).toBe(true);
    expect((await request('GET', '/api/v1/knowledge?projectId=missing-project')).statusCode).toBe(
      404,
    );
  });

  it('validates findings before mutation and preserves committed receipts after archival failure', async () => {
    const project = (
      await request('POST', '/api/v1/projects', { name: 'Finding receipts', visibility: 'private' })
    ).json();
    const session = (
      await request('POST', '/api/v1/sessions', {
        title: 'Finding receipts',
        projectId: project.id,
      })
    ).json();
    const provider = (await request('POST', '/api/v1/providers', {
      name: 'Finding receipt fixture', protocol: 'openai', baseUrl: `${fixtureUrl}/v1`, apiKey: providerKey,
      models: [{ id: 'fixture-model', isDefault: true }],
    })).json();
    const created = await request('POST', `/api/v1/sessions/${session.id}/runs`, {
      requestId: crypto.randomUUID(),
      content: 'Output validation',
      providerId: provider.id,
      approvalPolicy: 'full',
    });
    expect(created.statusCode, created.body).toBe(202);
    const runId = created.json().id;
    const { ToolGateway } = await import('../src/tools/gateway.js');
    const blockedRoot = path.join(directory, 'blocked-artifacts-root');
    await writeFile(blockedRoot, 'forces artifact archival failure after finding commit');
    const gateway = new ToolGateway({
      ...application.dispatcher.services,
      config: { ...application.dispatcher.services.config, dataDirectory: blockedRoot },
    });
    const invocation = {
      runId,
      callId: `${runId}:save`,
      name: 'save_finding',
      arguments: {
        title: 'Atomic finding',
        description: 'Committed once',
        severity: 'info',
        evidence: 'Proof',
      },
    };
    const first = await gateway.execute(invocation);
    expect(first).toMatchObject({ status: 'success', result: { saved: true } });
    expect(await gateway.execute(invocation)).toMatchObject(first);
    expect(
      await application.db.select().from(findings).where(eq(findings.run_id, runId)),
    ).toHaveLength(1);
    const [run] = await application.db.select().from(runs).where(eq(runs.id, runId));
    const snapshotTools = (run.snapshot.tools as Array<typeof resources.$inferSelect>).map(
      (tool) =>
        tool.name === 'save_finding'
          ? {
              ...tool,
              config: {
                ...tool.config,
                structuredOutputSchema: { type: 'object', required: ['unsupportedField'] },
              },
            }
          : tool,
    );
    await application.db
      .update(runs)
      .set({ snapshot: { ...run.snapshot, tools: snapshotTools } })
      .where(eq(runs.id, runId));
    const rejected = await gateway.execute({ ...invocation, callId: `${runId}:malformed-schema` });
    expect(rejected).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('输出契约'),
    });
    expect(
      await application.db.select().from(findings).where(eq(findings.run_id, runId)),
    ).toHaveLength(1);
    await request('POST', '/api/v1/members', {
      name: 'Scoped knowledge reader',
      email: 'scoped-knowledge@example.test',
      password,
      roleId: 'auditor',
    });
    const login = await request(
      'POST',
      '/api/auth/sign-in/email',
      { email: 'scoped-knowledge@example.test', password },
      '',
    );
    expect(
      (await request('GET', `/api/v1/knowledge?projectId=${project.id}`, undefined, cookies(login)))
        .statusCode,
    ).toBe(404);
  });

  it('serializes graph compactions and rolls back partial digest writes', async () => {
    const { runProjectGraphCompaction } = await import('../src/graph-compactor.js');
    const project = (
      await request('POST', '/api/v1/projects', { name: 'Compaction transactions' })
    ).json();
    const factIds = [crypto.randomUUID(), crypto.randomUUID()];
    await request('POST', `/api/v1/projects/${project.id}/knowledge`, {
      facts: factIds.map((id, index) => ({
        id,
        fact_key: `COLD-${index}`,
        category: 'note',
        summary: `Cold ${index}`,
      })),
      edges: [
        {
          id: crypto.randomUUID(),
          source_fact_key: 'COLD-0',
          target_fact_key: 'COLD-1',
          edge_type: 'supports',
        },
      ],
    });
    const rollbackDb = {
      transaction: (callback: Parameters<typeof application.db.transaction>[0]) =>
        application.db.transaction((transaction) =>
          callback(
            new Proxy(transaction, {
              get(target, property) {
                if (property === 'insert')
                  return (table: unknown) => {
                    if (table === factEdges) throw new Error('injected cover failure');
                    return target.insert(table as typeof projectFacts);
                  };
                const value = Reflect.get(target, property);
                return typeof value === 'function' ? value.bind(target) : value;
              },
            }),
          ),
        ),
    } as typeof application.db;
    await expect(
      runProjectGraphCompaction(rollbackDb, project.id, { minColdRounds: 0 }),
    ).rejects.toThrow('injected cover failure');
    const rollbackResponse = await request('GET', `/api/v1/knowledge?projectId=${project.id}`);
    expect(rollbackResponse.statusCode, rollbackResponse.body).toBe(200);
    const rolledBack = rollbackResponse.json();
    expect(rolledBack.facts).toHaveLength(2);
    expect(
      rolledBack.facts.every(
        (fact: { cold_since_round: number | null }) => fact.cold_since_round === null,
      ),
    ).toBe(true);
    const results = await Promise.all([
      runProjectGraphCompaction(application.db, project.id, { minColdRounds: 0 }),
      runProjectGraphCompaction(application.db, project.id, { minColdRounds: 0 }),
    ]);
    const compacted = (await request('GET', `/api/v1/knowledge?projectId=${project.id}`)).json();
    expect(
      compacted.facts.filter((fact: { node_kind: string }) => fact.node_kind === 'digest'),
    ).toHaveLength(1);
    expect(
      compacted.edges.filter((edge: { edge_type: string }) => edge.edge_type === 'covers'),
    ).toHaveLength(2);
    expect(results).toHaveLength(2);
    const diagnostics = (await request('GET', '/api/v1/observability')).json().dispatcher;
    expect(diagnostics).toHaveProperty('pending.count');
    expect(diagnostics).toHaveProperty('lastSuccessfulTickAt');
  });

  it('imports Lite skills and Agent configurations without overwriting edits or changing the main Agent', async () => {
    const body = '完整技能正文\n[missing](../missing-skill/SKILL.md)\n' + '方法与证据。'.repeat(4000);
    const item = { name: 'import-fixture', title: '导入测试技能', summary: '测试摘要', body, enabled: true };
    const seed = {
      exportedAt: '2026-11-17T00:00:00Z',
      playbooks: [{ ...item, tags: 'imported,manual' }, { ...item, name: 'disabled-fixture', enabled: false, tags: 'persona' }],
      roles: [{ ...item, name: 'core-fixture', title: '导入核心配置', kind: 'core' }],
    };
    const source = { repository: 'https://github.com/chaobin0701/sentinel-forge-lite', commit: 'fixture', seedSha256: 'fixture' };
    const prepared = prepareLiteResources(seed, source);
    expect(prepared.entries[0].record.config.instructions).toContain(body);
    expect(prepared.entries[0].record.config.description).toBe('测试摘要');
    expect(Object.keys(prepared.entries[0].record.config).sort()).toEqual(['description', 'instructions']);
    expect(prepared.entries[0].missingSkills).toEqual(['missing-skill']);
    expect(() => prepareLiteResources({ ...seed, playbooks: [seed.playbooks[0], seed.playbooks[0]] }, source)).toThrow();
    expect(() => prepareLiteResources({ ...seed, playbooks: [{ ...seed.playbooks[0], body: 'x'.repeat(50001) }] }, source)).toThrow();
    const mainBefore = (await request('GET', '/api/v1/agents/main')).json();
    const imported = await importLiteResources(application.db, prepared);
    expect(imported.created).toHaveLength(3);
    expect(imported.mainAgentId).toBe(mainBefore.agent.id);
    const skills = (await request('GET', '/api/v1/resources/skills')).json().data;
    expect(skills.find((skill: { id: string }) => skill.id === 'sfl-skill-disabled-fixture').enabled).toBe(false);
    const skill = skills.find((skill: { id: string }) => skill.id === 'sfl-skill-import-fixture');
    expect((await request('PUT', `/api/v1/resources/skills/${skill.id}`, {
      name: skill.name, enabled: false, config: { ...skill.config, instructions: '用户编辑后的正文' },
    })).statusCode).toBe(200);
    const repeated = await importLiteResources(application.db, prepared);
    expect(repeated.created).toHaveLength(0);
    expect(repeated.skipped).toHaveLength(3);
    const [saved] = await application.db.select().from(resources).where(eq(resources.id, skill.id));
    expect(saved.enabled).toBe(false);
    expect(saved.config.instructions).toBe('用户编辑后的正文');
    expect((await request('GET', '/api/v1/agents/main')).json()).toEqual(mainBefore);
  });

  it('preserves login, projects and provider configuration after API restart', async () => {
    const config = readConfig();
    const databaseUrl = new URL(config.DATABASE_URL);
    databaseUrl.pathname = `/${databaseName}`;
    const restartAgent = await request('POST', '/api/v1/resources/agents', { name: 'Restart main', config: { agentRole: 'main' } });
    expect((await request('PUT', '/api/v1/agents/main', { agentId: restartAgent.json().id })).statusCode).toBe(200);
    const runtimeBefore = (await request('GET', '/api/v1/runtime-settings')).json();
    await request('PUT', '/api/v1/runtime-settings', { maxLoops: 31, logLevel: 'warn' });
    await application.app.close();
    if (!hostRuntime) {
    hostRuntime = await buildRuntimeApp({ ...config, dataDirectory: directory, NODE_ENV: 'test' });
    await hostRuntime.app.listen({ host: '127.0.0.1', port: 0 });
    const address = hostRuntime.app.server.address() as { port: number };
    hostRuntimeUrl = `http://127.0.0.1:${address.port}`;
  }
  application = await buildApp({
      ...config,
      DATABASE_URL: databaseUrl.toString(),
    RUNTIME_URL: hostRuntimeUrl,
      NODE_ENV: 'test',
      APP_URL: origin,
      OPEN_CORS: false,
      SERVE_WEB: false,
      trustedOrigins: [origin],
      LOG_LEVEL: 'info',
      dataDirectory: directory,
    });
    await application.app.ready();
    expect((await request('GET', '/api/v1/runtime-settings')).json()).toEqual({ ...runtimeBefore, maxLoops: 31, logLevel: 'warn' });
    expect(application.app.log.level).toBe('warn');
    const { webSearchKeyStatus: _keys, ...runtimePatch } = runtimeBefore;
    await request('PUT', '/api/v1/runtime-settings', runtimePatch);
    expect((await request('GET', '/api/v1/agents/main')).json().agent.id).toBe(restartAgent.json().id);
    await request('PUT', '/api/v1/agents/main', { agentId: 'agent-coordinator' });
    expect((await request('GET', '/')).statusCode).toBe(404);
    expect((await request('GET', '/api/v1/me')).statusCode).toBe(200);
    const importedSkills = (await request('GET', '/api/v1/resources/skills')).json().data;
    expect(importedSkills.find((skill: { id: string }) => skill.id === 'sfl-skill-import-fixture').config.instructions).toBe('用户编辑后的正文');
    expect((await request('GET', `/api/v1/projects/${projectId}`)).json().name).toBe(
      'Local fixture',
    );
    expect(
      (await request('GET', '/api/v1/providers'))
        .json()
        .data.some((record: { id: string }) => record.id === providerId),
    ).toBe(true);
  });
});
