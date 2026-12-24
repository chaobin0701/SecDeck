import { eq } from 'drizzle-orm';
import { readConfig } from '@sentinelforge/shared/config';
import { conversations, members, apikey } from '@sentinelforge/database/schema';
import { buildApp } from '../src/app.js';
import { setTimeout as delay } from 'node:timers/promises';

const config = readConfig();
const { app, db, auth } = await buildApp({ ...config, NODE_ENV: 'test', LOG_LEVEL: 'silent' });
await app.ready();
const [administrator] = await db.select().from(members).where(eq(members.roleId, 'admin')).limit(1);
if (!administrator) throw new Error('Initialize an administrator first');
const credential = await auth.api.createApiKey({
  body: { userId: administrator.userId, name: 'Runtime validation', expiresIn: 86400 },
});
let sessionId: string | undefined;
try {
  const headers = { 'x-api-key': credential.key };
  const session = await app.inject({
    method: 'POST',
    url: '/api/v1/sessions',
    headers,
    payload: { title: 'Runtime 联调验收' },
  });
  if (session.statusCode !== 201) throw new Error('Could not create validation session');
  sessionId = session.json().id;
  const started = await app.inject({
    method: 'POST',
    url: `/api/v1/sessions/${sessionId}/runs`,
    headers,
    payload: {
      requestId: crypto.randomUUID(),
      content: process.argv.includes('--tools')
        ? '请调用 bash 工具，仅执行 printf "SentinelForge host ready\\n"。工具完成后简短报告输出。'
        : '这是本地运行时连通验收。请仅回复“SentinelForge Runtime 已连通”，不要调用工具。',
      approvalPolicy: process.argv.includes('--tools') ? 'confirm' : 'smart',
    },
  });
  if (started.statusCode !== 202) throw new Error(`Could not start run (${started.statusCode})`);
  const runId = started.json().id;
  for (let attempt = 0; attempt < 120; attempt++) {
    const response = await app.inject({ method: 'GET', url: `/api/v1/runs/${runId}`, headers });
    const run = response.json();
    if (process.argv.includes('--tools') && run.status === 'awaiting_approval') {
      const approvalResponse = await app.inject({
        method: 'GET',
        url: '/api/v1/approvals',
        headers,
      });
      for (const approval of approvalResponse
        .json()
        .data.filter(
          (approval: { runId: string; status: string }) =>
            approval.runId === runId && approval.status === 'pending',
        )) {
        const command = String(approval.arguments?.command ?? '').trim();
        const expected =
          approval.toolName === 'bash' &&
          command.includes('SentinelForge host ready');
        await app.inject({
          method: 'POST',
          url: `/api/v1/approvals/${approval.id}/decision`,
          headers,
          payload: { decision: expected ? 'approve' : 'reject' },
        });
      }
    }
    if (['success', 'failed', 'cancelled'].includes(run.status)) {
      console.log(
        JSON.stringify({
          status: run.status,
          model: run.modelId,
          output: run.output,
          error: run.error,
          usage: run.usage,
        }),
      );
      if (run.status !== 'success') process.exitCode = 1;
      break;
    }
    if (attempt === 119) {
      console.log('Validation timed out');
      process.exitCode = 1;
    }
    await delay(1000);
  }
} finally {
  if (sessionId)
    await db.update(conversations).set({ archived: true }).where(eq(conversations.id, sessionId));
  await db.delete(apikey).where(eq(apikey.id, credential.id));
  await app.close();
}
