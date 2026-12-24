import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from '@sentinelforge/database';
import { readConfig } from '@sentinelforge/shared/config';
import { buildApp } from '../src/app.js';
import { buildRuntimeApp } from '../../runtime/src/app.js';

const config = readConfig();
const { pool } = createDatabase(config.DATABASE_URL);
const databaseName = `sentinelforge_browser_${randomBytes(8).toString('hex')}`;
const directory = await mkdtemp(path.join(tmpdir(), 'sentinelforge-browser-'));
await pool.query(`CREATE DATABASE "${databaseName}"`);
const databaseUrl = new URL(config.DATABASE_URL);
databaseUrl.pathname = `/${databaseName}`;
const origin = 'http://127.0.0.1:3010';
const testConfig = {
  ...config,
  DATABASE_URL: databaseUrl.toString(),
  NODE_ENV: 'test' as const,
  APP_URL: origin,
  SERVE_WEB: true,
  trustedOrigins: [origin],
  API_PORT: 3010,
  LOG_LEVEL: 'silent' as const,
  dataDirectory: directory,
  RUNTIME_URL: 'http://127.0.0.1:3012',
  INTERNAL_API_URL: origin,
};
const { app, db, dispatcher } = await buildApp(testConfig);
let runtime = await buildRuntimeApp(testConfig);

await migrate(db, {
  migrationsFolder: fileURLToPath(
    new URL('../../../packages/database/migrations', import.meta.url),
  ),
});
const fixture = createServer(async (request, response) => {
  if (request.headers.authorization !== 'Bearer browser-fixture-key') {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end('{"error":"invalid fixture key"}');
    return;
  }
  if (request.url?.endsWith('/models')) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ id: 'browser-model' }] }));
    return;
  }
  let raw = '';
  for await (const chunk of request) raw += chunk.toString();
  const input = JSON.parse(raw || '{}');
  if (!input.stream) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' } }] }));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const messages = input.messages as Array<{ role: string; content?: unknown }>;
  let lastUserIndex = messages.length - 1;
  while (lastUserIndex >= 0 && messages[lastUserIndex].role !== 'user') lastUserIndex--;
  const userContent = messages[lastUserIndex]?.content;
  const prompt = Array.isArray(userContent)
    ? userContent
        .filter((part): part is { type: 'text'; text: string } => part?.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('')
    : String(userContent ?? '');
  const afterTool = messages.slice(lastUserIndex).some((message) => message.role === 'tool');
  const send = (choices: unknown[], usage?: unknown) =>
    response.write(
      `data: ${JSON.stringify({ id: 'browser-response', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'browser-model', choices, ...(usage ? { usage } : {}) })}\n\n`,
    );
  const hostCalls = messages.slice(lastUserIndex).filter((message) => message.role === 'tool').length;
  const inputPath = messages.map((message) => String(message.content ?? '')).join('\n').match(/input\/[a-f0-9-]+-openapi\.json/)?.[0] ?? 'input/missing.json';
  const hostSteps = [
    { name: 'read', arguments: { path: inputPath } },
    { name: 'write', arguments: { path: 'output/report.txt', content: 'initial evidence' } },
    { name: 'edit', arguments: { path: 'output/report.txt', edits: [{ oldText: 'initial', newText: 'verified' }] } },
    { name: 'bash', arguments: { command: "printf 'host command ready\\n'; cat output/report.txt" } },
  ];
  const gatewayArgs = {
    command:
      "printf 'executed once\\n' >> output/gateway-recovery.txt && printf 'gateway approval recovered\\n'",
  };
  if (prompt.includes('GATEWAY_VALIDATION') && hostCalls < 1) {
    const step = { name: 'bash', arguments: gatewayArgs };
    send([{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call-${crypto.randomUUID()}`, type: 'function', function: { name: step.name, arguments: JSON.stringify(step.arguments) } }] }, finish_reason: null }]);
    send([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
  } else if (prompt.includes('HOST_VALIDATION') && hostCalls < hostSteps.length) {
    const step = hostSteps[hostCalls];
    send([{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call-${crypto.randomUUID()}`, type: 'function', function: { name: step.name, arguments: JSON.stringify(step.arguments) } }] }, finish_reason: null }]);
    send([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
  } else if (prompt.includes('TOOL_VALIDATION') && !afterTool) {
    send([
      {
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `call-${crypto.randomUUID()}`,
              type: 'function',
              function: {
                name: 'list_projects',
                arguments: '{}',
              },
            },
          ],
        },
        finish_reason: null,
      },
    ]);
    send([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]);
  } else {
    send([
      { index: 0, delta: { role: 'assistant', content: 'SentinelForge ' }, finish_reason: null },
    ]);
    if (prompt.includes('PAUSE_VALIDATION') || prompt.includes('SECOND_RUN_VALIDATION'))
      await new Promise((resolve) => setTimeout(resolve, 5000));
    send([
      {
        index: 0,
        delta: {
          content: prompt.includes('HOST_VALIDATION')
            ? '宿主机文件与命令执行已完成'
            : prompt.includes('GATEWAY_VALIDATION')
              ? 'Gateway 审批恢复执行已完成'
            : prompt.includes('SECOND_RUN_VALIDATION')
              ? '第二轮流式回答已完成'
              : afterTool
                ? '工具调用已完成'
                : '流式回答已完成',
        },
        finish_reason: null,
      },
    ]);
    send([{ index: 0, delta: {}, finish_reason: 'stop' }]);
  }
  send([], { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 });
  response.end('data: [DONE]\n\n');
});
app.post('/__test/runtime/restart', async () => {
  await runtime.app.close();
  runtime = await buildRuntimeApp(testConfig);
  await runtime.app.listen({ port: 3012, host: '127.0.0.1' });
  return { restarted: true };
});

let stopping = false;
async function cleanup() {
  if (stopping) return;
  stopping = true;
  await app.close();
  await runtime.app.close();
  await new Promise<void>((resolve) => fixture.close(() => resolve()));
  await pool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await pool.end();
  await rm(directory, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void cleanup().then(() => process.exit(0));
  });
}
try {
  fixture.listen(3011, '127.0.0.1');
  await once(fixture, 'listening');
  await runtime.app.listen({ port: 3012, host: '127.0.0.1' });
  await app.listen({ port: 3010, host: '127.0.0.1' });
  dispatcher.start();
  console.log(`Browser test server ready at ${origin}`);
} catch (error) {
  await cleanup();
  throw error;
}
