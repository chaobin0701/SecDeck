import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from '@sentinelforge/database';
import {
  conversations,
  factEdges,
  findings,
  messages,
  projectFacts,
  projects,
  providers,
  reportTemplateReviews,
  reportTemplates,
  sideQuestionRequests,
  sideQuestionSessions,
} from '@sentinelforge/database/schema';
import { encryptSecret } from '@sentinelforge/shared/crypto';
import { readConfig } from '@sentinelforge/shared/config';
import { buildApp } from '../src/app.js';

let application: Awaited<ReturnType<typeof buildApp>>;
let adminPool: ReturnType<typeof createDatabase>['pool'];
let directory: string;
let cookie = '';
let userId = '';
let projectId = '';
let convId = '';
let findingId = '';
let factId = '';

const databaseName = `sentinelforge_sideq_${randomBytes(6).toString('hex')}`;
const origin = 'http://localhost:5174';

function extractCookies(response: { headers: Record<string, unknown> }) {
  const raw = response.headers['set-cookie'];
  return (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .map((item) => String(item).split(';')[0])
    .join('; ');
}

beforeAll(async () => {
  const config = readConfig();
  ({ pool: adminPool } = createDatabase(config.DATABASE_URL));
  await adminPool.query(`CREATE DATABASE "${databaseName}"`);
  const databaseUrl = new URL(config.DATABASE_URL);
  databaseUrl.pathname = `/${databaseName}`;
  directory = await mkdtemp(path.join(tmpdir(), 'sentinelforge-sideq-'));

  application = await buildApp({
    ...config,
    DATABASE_URL: databaseUrl.toString(),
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

  const setup = await application.app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    payload: {
      name: 'SideQ Tester',
      email: 'sideq@example.com',
      password: 'Strong-Password-123!',
    },
    headers: { origin },
  });
  expect(setup.statusCode, setup.body).toBe(201);
  const login = await application.app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    payload: {
      email: 'sideq@example.com',
      password: 'Strong-Password-123!',
    },
    headers: { origin },
  });
  expect(login.statusCode, login.body).toBe(200);
  cookie = extractCookies(login);
  userId = login.json().user.id;

  projectId = randomUUID();
  convId = randomUUID();
  findingId = randomUUID();
  factId = randomUUID();

  await application.db.insert(projects).values({
    id: projectId,
    name: 'SideQ 测试项目',
    endpoint: 'https://target.example.com',
    createdBy: userId,
  });

  await application.db.insert(conversations).values({
    id: convId,
    title: '主渗透对话',
    projectId,
    createdBy: userId,
  });

  await application.db.insert(messages).values([
    { id: randomUUID(), conversationId: convId, role: 'user', content: '开始测绘 target.example.com' },
    { id: randomUUID(), conversationId: convId, role: 'assistant', content: '已完成首轮端口与目录探测' },
  ]);

  await application.db.insert(findings).values({
    id: findingId,
    project_id: projectId,
    conversation_id: convId,
    title: '缺少安全响应头',
    severity: 'low',
    status: 'open',
    type: 'Misconfiguration',
    target: 'https://target.example.com/',
    description: '未配置 CSP 和 HSTS',
    evidence: 'HTTP/1.1 200 OK',
    recommendation: '配置严格的响应头',
  });

  await application.db.insert(projectFacts).values([
    {
      id: factId,
      project_id: projectId,
      fact_key: 'FACT-001',
      category: 'asset',
      summary: '登录接口暴露详细报错',
      body: '返回数据库堆栈片段',
      node_kind: 'fact',
      exploration_state: 'confirmed',
      source_conversation_id: convId,
    },
    {
      id: randomUUID(),
      project_id: projectId,
      fact_key: 'FACT-002',
      category: 'intent',
      summary: '验证是否存在 SQL 注入',
      node_kind: 'intent',
      exploration_state: 'testing',
    },
  ]);

  await application.db.insert(factEdges).values({
    id: randomUUID(),
    project_id: projectId,
    source_fact_key: 'FACT-001',
    target_fact_key: 'FACT-002',
    edge_type: 'leads_to',
    description: '堆栈暴露引导注入测试',
  });

  // Seed legacy thread + new named thread for finding
  const legacyKey = `finding:${findingId}`;
  const threadKey = `finding:${findingId}::t:thread01`;
  await application.db.insert(sideQuestionSessions).values([
    { sessionKey: legacyKey, generation: 0, snapshot: { scopeKey: legacyKey } },
    {
      sessionKey: threadKey,
      generation: 0,
      snapshot: { scopeKey: legacyKey, title: '起草修复建议' },
    },
  ]);
  await application.db.insert(sideQuestionRequests).values([
    {
      id: randomUUID(),
      sessionKey: legacyKey,
      generation: 0,
      question: '解释一下这个漏洞',
      answer: '该漏洞说明缺少安全响应头。',
      status: 'completed',
    },
    {
      id: randomUUID(),
      sessionKey: threadKey,
      generation: 0,
      question: '给出 Nginx 修复配置',
      answer: 'add_header Content-Security-Policy ...',
      status: 'completed',
    },
  ]);
});

afterAll(async () => {
  await application?.app.close();
  if (adminPool) {
    await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminPool.end();
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe('Side Questions multi-thread history & context metadata', () => {
  it('lists legacy + named threads for a finding and returns rich contextMeta', async () => {
    const scope = `finding:${findingId}`;
    const res = await application.app.inject({
      method: 'GET',
      url: `/api/v1/side-questions/threads?scope=${encodeURIComponent(scope)}`,
      headers: { origin, cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json();
    expect(data.scopeKey).toBe(scope);
    expect(data.threads).toHaveLength(2);
    expect(data.threads.map((t: { sessionKey: string }) => t.sessionKey)).toEqual(
      expect.arrayContaining([scope, `${scope}::t:thread01`]),
    );
    expect(data.contextMeta.badge).toBe('漏洞');
    expect(data.contextMeta.title).toBe('缺少安全响应头');
    expect(data.contextMeta.severity).toBe('low');
    expect(data.contextMeta.includedSections).toEqual(
      expect.arrayContaining(['漏洞描述', '验证证据', '修复建议', '来源会话只读查证']),
    );
    expect(data.contextMeta.availableTools).toEqual(
      expect.arrayContaining([
        'search_conversation_messages',
        'read_conversation_messages',
        'get_fact_neighbors',
        'get_finding',
        'get_findings_batch',
      ]),
    );
  });

  it('loads single thread messages and deletes only that thread without touching siblings', async () => {
    const scope = `finding:${findingId}`;
    const threadKey = `${scope}::t:thread01`;

    const getRes = await application.app.inject({
      method: 'GET',
      url: `/api/v1/side-questions/${encodeURIComponent(threadKey)}`,
      headers: { origin, cookie },
    });
    expect(getRes.statusCode, getRes.body).toBe(200);
    expect(getRes.json().items).toHaveLength(1);
    expect(getRes.json().items[0].question).toBe('给出 Nginx 修复配置');
    expect(getRes.json().contextMeta.title).toBe('缺少安全响应头');

    const delRes = await application.app.inject({
      method: 'DELETE',
      url: `/api/v1/side-questions/${encodeURIComponent(threadKey)}`,
      headers: { origin, cookie },
    });
    expect(delRes.statusCode, delRes.body).toBe(200);
    expect(delRes.json().deleted).toBe(true);

    const listAfter = await application.app.inject({
      method: 'GET',
      url: `/api/v1/side-questions/threads?scope=${encodeURIComponent(scope)}`,
      headers: { origin, cookie },
    });
    expect(listAfter.statusCode).toBe(200);
    expect(listAfter.json().threads).toHaveLength(1);
    expect(listAfter.json().threads[0].sessionKey).toBe(scope);
  });

  it('returns conversation message window stats and fact neighbor metadata', async () => {
    const convRes = await application.app.inject({
      method: 'GET',
      url: `/api/v1/side-questions/threads?scope=${encodeURIComponent(`conv:${convId}`)}`,
      headers: { origin, cookie },
    });
    expect(convRes.statusCode, convRes.body).toBe(200);
    const convMeta = convRes.json().contextMeta;
    expect(convMeta.badge).toBe('主对话');
    expect(convMeta.totalMessages).toBe(2);
    expect(convMeta.windowMessages).toBe(2);
    expect(convMeta.availableTools).toEqual(
      expect.arrayContaining(['search_conversation_messages', 'read_conversation_messages']),
    );

    const factRes = await application.app.inject({
      method: 'GET',
      url: `/api/v1/side-questions/threads?scope=${encodeURIComponent(`fact:${factId}`)}`,
      headers: { origin, cookie },
    });
    expect(factRes.statusCode, factRes.body).toBe(200);
    const factMeta = factRes.json().contextMeta;
    expect(factMeta.badge).toBe('图谱节点');
    expect(factMeta.factKey).toBe('FACT-001');
    expect(factMeta.includedSections).toEqual(
      expect.arrayContaining(['节点摘要与属性', '节点详情正文', '关联图谱边（1 条）']),
    );
    expect(factMeta.availableTools).toContain('get_fact_neighbors');
  });

  it('supports template side-chat scope and applies side-chat draft with revision history', async () => {
    const templateId = randomUUID();
    const draftReqId = randomUUID();
    const tplScope = `template:${templateId}`;
    const tplThreadKey = `${tplScope}::t:opt01`;

    await application.db.insert(reportTemplates).values({
      id: templateId,
      title: '测试报告标准模板',
      description: '基础模板',
      filename: 'std-template.md',
      contentType: 'text/markdown',
      size: 2048,
      sha256: 'deadbeef',
      storageKey: `templates/${templateId}.md`,
      markdownSpec: '# 旧规范\n\n原始骨架',
      aiOptimized: false,
      createdBy: userId,
    });
    await application.db.insert(reportTemplateReviews).values({
      id: randomUUID(),
      templateId,
      kind: 'comment',
      status: 'open',
      authorType: 'ai',
      summary: '实测反馈：统一风险等级口径',
      content: '建议统一使用高/中/低三级口径',
      createdBy: userId,
    });
    await application.db.insert(sideQuestionSessions).values({
      sessionKey: tplThreadKey,
      generation: 0,
      snapshot: { scopeKey: tplScope, title: '优化内容规范' },
    });
    await application.db.insert(sideQuestionRequests).values({
      id: draftReqId,
      sessionKey: tplThreadKey,
      generation: 0,
      question: '请优化当前内容规范',
      answer: '已整理新的编写规范草案，请点击应用。',
      status: 'completed',
      modelMeta: {
        templateDraft: {
          templateId,
          summary: '收敛风险等级口径并完善章节结构',
          markdownSpec: '# 新规范\n\n## 1. 摘要\n## 2. 漏洞清单',
        },
      },
    });

    const threadsRes = await application.app.inject({
      method: 'GET',
      url: `/api/v1/side-questions/threads?scope=${encodeURIComponent(tplScope)}`,
      headers: { origin, cookie },
    });
    expect(threadsRes.statusCode, threadsRes.body).toBe(200);
    expect(threadsRes.json().contextMeta.badge).toBe('报告模板');
    expect(threadsRes.json().contextMeta.title).toBe('测试报告标准模板');
    expect(threadsRes.json().contextMeta.includedSections).toEqual(
      expect.arrayContaining(['当前内容规范', '历史实测反馈（1 条）']),
    );

    const applyRes = await application.app.inject({
      method: 'POST',
      url: `/api/v1/report-templates/${encodeURIComponent(templateId)}/apply-side-draft`,
      payload: {
        summary: '收敛风险等级口径并完善章节结构',
        markdownSpec: '# 新规范\n\n## 1. 摘要\n## 2. 漏洞清单',
        requestId: draftReqId,
      },
      headers: { origin, cookie },
    });
    expect(applyRes.statusCode, applyRes.body).toBe(200);
    const updatedTpl = applyRes.json();
    expect(updatedTpl.aiOptimized).toBe(true);
    expect(updatedTpl.markdownSpec).toContain('## 2. 漏洞清单');

    const threadGet = await application.app.inject({
      method: 'GET',
      url: `/api/v1/side-questions/${encodeURIComponent(tplThreadKey)}`,
      headers: { origin, cookie },
    });
    expect(threadGet.statusCode).toBe(200);
    expect(threadGet.json().items[0].modelMeta.templateDraft.appliedAt).toBeTruthy();
  });

  it('supports report workbench side-chat scope and applies report draft cleanly', async () => {
    const createRes = await application.app.inject({
      method: 'POST',
      url: '/api/v1/reports',
      payload: {
        projectId,
        title: '测试报告工作台交付稿',
      },
      headers: { origin, cookie },
    });
    expect(createRes.statusCode, createRes.body).toBe(201);
    const createdReport = createRes.json();
    const reportId = createdReport.id as string;
    const reportScope = `report:${reportId}`;
    const reportThreadKey = `${reportScope}::t:rep01`;
    const draftReqId = randomUUID();

    await application.db.insert(sideQuestionSessions).values({
      sessionKey: reportThreadKey,
      generation: 0,
      snapshot: { scopeKey: reportScope, title: '生成初稿' },
    });
    await application.db.insert(sideQuestionRequests).values({
      id: draftReqId,
      sessionKey: reportThreadKey,
      generation: 0,
      question: '生成安全评估报告初稿',
      answer: '已生成初稿草案。',
      status: 'completed',
      modelMeta: {
        reportDraft: {
          reportId,
          summary: '生成安全评估报告初稿',
          markdownContent: '# 测试报告工作台交付稿\n\n## 1. 管理层摘要\n\n核心发现总结。',
          mode: 'full',
        },
      },
    });

    const threadsRes = await application.app.inject({
      method: 'GET',
      url: `/api/v1/side-questions/threads?scope=${encodeURIComponent(reportScope)}`,
      headers: { origin, cookie },
    });
    expect(threadsRes.statusCode, threadsRes.body).toBe(200);
    expect(threadsRes.json().contextMeta.badge).toBe('安全报告');
    expect(threadsRes.json().contextMeta.title).toBe('测试报告工作台交付稿');

    const applyRes = await application.app.inject({
      method: 'POST',
      url: `/api/v1/reports/${encodeURIComponent(reportId)}/apply-side-draft`,
      payload: {
        summary: '生成安全评估报告初稿',
        markdownContent: '# 测试报告工作台交付稿\n\n## 1. 管理层摘要\n\n核心发现总结。',
        requestId: draftReqId,
      },
      headers: { origin, cookie },
    });
    expect(applyRes.statusCode, applyRes.body).toBe(200);
    const updated = applyRes.json();
    expect(updated.currentVersion).toBe(1);
    expect(updated.versions).toHaveLength(1);
    expect(updated.versions[0].markdownContent).toContain('核心发现总结');

    const threadAfter = await application.app.inject({
      method: 'GET',
      url: `/api/v1/side-questions/${encodeURIComponent(reportThreadKey)}`,
      headers: { origin, cookie },
    });
    expect(threadAfter.statusCode).toBe(200);
    expect(threadAfter.json().items[0].modelMeta.reportDraft.appliedAt).toBeTruthy();
  });

  it('streams SSE reasoning, tool_start/tool_end (get_findings_batch), content_delta, and persists reasoning', async () => {
    let llmCallCount = 0;
    let secondTurnAssistantHadReasoning = false;
    let secondTurnToolResultHadFinding = false;

    const mockLlm = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on('end', () => {
        llmCallCount += 1;
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: Array<Record<string, unknown>>;
        };
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        if (llmCallCount === 1) {
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { reasoning_content: '先批量获取项目漏洞详情。' } }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: '我先批量读取项目内的漏洞详情。' } }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_batch_1',
                        type: 'function',
                        function: { name: 'get_findings_batch', arguments: '{"limit":10}' },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        const msgs = body.messages ?? [];
        secondTurnAssistantHadReasoning = msgs.some(
          (m) => m.role === 'assistant' && m.reasoning_content === '先批量获取项目漏洞详情。',
        );
        secondTurnToolResultHadFinding = msgs.some(
          (m) => m.role === 'tool' && typeof m.content === 'string' && m.content.includes('缺少安全响应头'),
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { reasoning_content: '已读取漏洞，整理结论。' } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '共查到 1 条漏洞：' } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '缺少安全响应头。' } }],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockLlm.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const providerId = randomUUID();
      const config = readConfig();
      await application.db.insert(providers).values({
        id: providerId,
        name: 'Mock SSE Provider',
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        encryptedKey: encryptSecret('sk-test-sse', config.ENCRYPTION_KEY),
        enabled: true,
        isDefault: true,
        models: [
          {
            id: 'mock-reasoner',
            alias: 'mock-reasoner',
            tokens: 128000,
            isDefault: true,
            enabled: true,
            desc: 'Mock SSE reasoning model',
          },
        ],
      });

      const streamThreadKey = `finding:${findingId}::t:sse01`;
      const streamRes = await application.app.inject({
        method: 'POST',
        url: `/api/v1/side-questions/${encodeURIComponent(streamThreadKey)}/stream`,
        payload: {
          question: '请核查项目内所有漏洞',
          providerId,
          modelId: 'mock-reasoner',
        },
        headers: { origin, cookie },
      });

      expect(streamRes.statusCode, streamRes.body).toBe(200);
      expect(String(streamRes.headers['content-type'])).toContain('text/event-stream');
      expect(streamRes.body).toContain('event: start');
      expect(streamRes.body).toContain('event: step_start');
      expect(streamRes.body).toContain('event: reasoning_delta');
      expect(streamRes.body).toContain('event: tool_start');
      expect(streamRes.body).toContain('get_findings_batch');
      expect(streamRes.body).toContain('event: tool_end');
      expect(streamRes.body).toContain('event: content_delta');
      expect(streamRes.body).toContain('event: done');
      expect(secondTurnAssistantHadReasoning).toBe(true);
      expect(secondTurnToolResultHadFinding).toBe(true);

      const getRes = await application.app.inject({
        method: 'GET',
        url: `/api/v1/side-questions/${encodeURIComponent(streamThreadKey)}`,
        headers: { origin, cookie },
      });
      expect(getRes.statusCode).toBe(200);
      const savedItem = getRes.json().items[0];
      expect(savedItem.answer).toBe('共查到 1 条漏洞：缺少安全响应头。');
      expect(savedItem.modelMeta.reasoning).toContain('先批量获取项目漏洞详情');
      expect(savedItem.modelMeta.reasoning).toContain('已读取漏洞，整理结论');
      expect(savedItem.modelMeta.durationMs).toBeGreaterThanOrEqual(0);
      expect(savedItem.modelMeta.timeline.map((e: { kind: string }) => e.kind)).toEqual([
        'thought',
        'narration',
        'tool',
        'thought',
      ]);
      expect(savedItem.modelMeta.timeline[1].text).toContain('批量读取项目内的漏洞详情');
      expect(savedItem.modelMeta.timeline[2].name).toBe('get_findings_batch');
      expect(savedItem.modelMeta.timeline[2].status).toBe('success');
    } finally {
      await new Promise<void>((resolve) => mockLlm.close(() => resolve()));
    }
  });
});
