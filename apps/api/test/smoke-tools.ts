import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import { apikey, members, projects } from '@sentinelforge/database/schema';
import { readConfig } from '@sentinelforge/shared/config';
import { internalFetch } from '@sentinelforge/shared/internal';
import { buildApp } from '../src/app.js';

const config = readConfig();
const { app, db, auth } = await buildApp({ ...config, NODE_ENV: 'test', LOG_LEVEL: 'silent' });
await app.ready();
const [administrator] = await db.select().from(members).where(eq(members.roleId, 'admin')).limit(1);
assert(administrator, 'Initialize an administrator first');
const credential = await auth.api.createApiKey({
  body: { userId: administrator.userId, name: 'Tool validation', expiresIn: 86400 },
});
const headers = { 'x-api-key': credential.key };
let projectId: string | undefined;
try {
  const project = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers,
    payload: {
      name: `工具联调验收 ${new Date().toISOString()}`,
      endpoint: `http://127.0.0.1:3080`,
    },
  });
  assert.equal(project.statusCode, 201);
  projectId = project.json().id;
  const tools = (
    await app.inject({ method: 'GET', url: '/api/v1/resources/tools', headers })
  ).json().data as Array<{ id: string; name: string }>;
  for (const retiredName of [
    'http_request_crafted',
    'jwt_token_decode',
    'python_sandbox_exec',
    'nmap_scan_port',
    'nuclei_template_runner',
  ])
    assert(!tools.some((tool) => tool.name === retiredName), `Retired tool still seeded: ${retiredName}`);
  const bashTool = tools.find((tool) => tool.name === 'bash');
  assert(bashTool, 'Missing native bash tool');
  {
    const scenario = {
      name: 'bash',
      arguments: { command: 'printf "SentinelForge host ready\\n"' },
      verify: (result: any) => assert.match(result.output, /SentinelForge host ready/),
    };
    const tool = bashTool;
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/tools/${tool.id}/test`,
      headers,
      payload: { projectId, arguments: scenario.arguments },
    });
    assert.equal(response.statusCode, 202);
    let result = response.json();
    const runId = result.runId as string;
    for (
      let attempt = 0;
      attempt < 120 && !['success', 'failed', 'cancelled', 'interrupted'].includes(result.status);
      attempt++
    ) {
      if (result.status === 'awaiting_approval') {
        const approvals = (
          await app.inject({ method: 'GET', url: '/api/v1/approvals', headers })
        ).json().data;
        const approval = approvals.find(
          (approval: { runId: string; status: string }) =>
            approval.runId === runId && approval.status === 'pending',
        );
        if (approval) {
          const decision = await app.inject({
            method: 'POST',
            url: `/api/v1/approvals/${approval.id}/decision`,
            headers,
            payload: { decision: 'approve', reason: 'Repository fixture validation' },
          });
          assert.equal(decision.statusCode, 200);
        }
      }
      await delay(500);
      result = (
        await app.inject({ method: 'POST', url: `/api/v1/tool-tests/${runId}/poll`, headers })
      ).json();
    }
    assert.equal(result.status, 'success', `${scenario.name} failed`);
    scenario.verify(result.result);
    const files = (
      await app.inject({
        method: 'GET',
        url: `/api/v1/sessions/${response.json().sessionId}/attachments`,
        headers,
      })
    ).json().data;
    assert(
      files.some((file: { runId: string }) => file.runId === runId),
      'Missing evidence artifact',
    );
    console.log(`${scenario.name}: passed, evidence saved`);
  }
  {
    const cancellable = await app.inject({
      method: 'POST',
      url: `/api/v1/tools/${bashTool.id}/test`,
      headers,
      payload: { projectId, arguments: { command: 'sleep 30' } },
    });
    const cancelRunId = cancellable.json().runId as string;
    const approvalRecords = (
      await app.inject({ method: 'GET', url: '/api/v1/approvals', headers })
    ).json().data;
    const cancelApproval = approvalRecords.find(
      (approval: { runId: string }) => approval.runId === cancelRunId,
    );
    assert(cancelApproval, 'Missing cancellation validation approval');
    await app.inject({
      method: 'POST',
      url: `/api/v1/approvals/${cancelApproval.id}/decision`,
      headers,
      payload: { decision: 'approve' },
    });
    const execution = app
      .inject({ method: 'POST', url: `/api/v1/tool-tests/${cancelRunId}/poll`, headers })
      .then((response) => response.json());
    let callId: string | undefined;
    for (let attempt = 0; attempt < 40; attempt++) {
      const calls = (
        await app.inject({ method: 'GET', url: `/api/v1/runs/${cancelRunId}/tools`, headers })
      ).json().data;
      const call = calls.find((call: { status: string }) => call.status === 'running');
      if (call) {
        callId = call.id;
        break;
      }
      await delay(100);
    }
    assert(callId, 'Bash cancellation validation did not start');
    const cancelled = await app.inject({
      method: 'POST',
      url: `/api/v1/runs/${cancelRunId}/control`,
      headers,
      payload: { action: 'cancel' },
    });
    assert.equal(cancelled.statusCode, 200);
    assert.equal((await execution).status, 'cancelled');
    assert.equal(
      (await app.inject({ method: 'GET', url: `/api/v1/runs/${cancelRunId}`, headers })).json()
        .status,
      'cancelled',
    );
    const cancelledJob = await internalFetch<{ status: string }>(
      config.RUNTIME_URL,
      `/internal/jobs/${encodeURIComponent(callId)}`,
      config.INTERNAL_SERVICE_TOKEN,
    );
    assert.equal(cancelledJob.status, 'cancelled');
    console.log('Running Bash cancellation: passed, host process stopped');
  }
  const report = await app.inject({
    method: 'GET',
    url: `/api/v1/projects/${projectId}/report?format=archive`,
    headers,
  });
  assert.equal(report.statusCode, 200);
  assert.match(String(report.headers['content-type']), /application\/zip/);
  console.log('Project evidence archive: passed');
} finally {
  if (projectId)
    await db.update(projects).set({ archived: true }).where(eq(projects.id, projectId));
  await db.delete(apikey).where(eq(apikey.id, credential.id));
  await app.close();
}
