import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig } from '@sentinelforge/shared/config';
import { sessionWorkspace } from '@sentinelforge/shared/workspaces';
import { RuntimeStore } from '../../runtime/src/store.js';
import { HostJobs, hostJobSchema, type HostJobInput } from '../../runtime/src/host-jobs.js';

let directory: string;
let store: RuntimeStore;
let jobs: HostJobs;
const sessionId = crypto.randomUUID();
const runId = crypto.randomUUID();

async function execute(input: Partial<HostJobInput>) {
  const job = hostJobSchema.parse({
    id: crypto.randomUUID(),
    runId,
    sessionId,
    timeoutSec: 5,
    ...input,
  });
  await jobs.start(job);
  while (jobs.get(job.id)?.status === 'running') await delay(10);
  return jobs.get(job.id)!;
}

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'sentinelforge-host-'));
  store = new RuntimeStore(path.join(directory, 'runtime'));
  jobs = new HostJobs({ ...readConfig(), dataDirectory: directory }, store);
});

afterAll(async () => {
  await jobs.close();
  store.close();
  await rm(directory, { recursive: true, force: true });
});

describe('host command execution', () => {
  it('executes argv in the session cwd without inheriting service credentials', async () => {
    process.env.SENTINEL_HOST_TEST_SECRET = 'must-not-inherit';
    try {
      const job = await execute({
        command: [
          'python3',
          '-c',
          'import os; print(os.getcwd()); print(os.environ.get("SENTINEL_HOST_TEST_SECRET", "unset"))',
        ],
      });
      expect(job.status).toBe('success');
      expect(job.result.output).toContain(sessionId);
      expect(job.result.output).toContain('unset');
      expect(JSON.stringify(job.result)).not.toContain('must-not-inherit');
    } finally {
      delete process.env.SENTINEL_HOST_TEST_SECRET;
    }
  });

  it('reports missing programs clearly', async () => {
    const missing = await execute({ command: ['sentinelforge-missing-program'] });
    expect(missing.status).toBe('failed');
    expect(missing.error).toContain('未安装依赖程序');
  });

  it('cancels a command and its child process', async () => {
    const cwd = await sessionWorkspace(directory, sessionId);
    const input = hostJobSchema.parse({
      id: crypto.randomUUID(),
      runId,
      sessionId,
      timeoutSec: 30,
      command: [
        '/bin/bash',
        '-c',
        'sleep 30 & echo $! > output/child.pid; wait',
      ],
    });
    await jobs.start(input);
    let pid = 0;
    for (let attempt = 0; attempt < 100 && !pid; attempt++) {
      pid = Number(
        await readFile(path.join(cwd, 'output/child.pid'), 'utf8').catch(() => '0'),
      );
      await delay(10);
    }
    expect(pid).toBeGreaterThan(0);
    await jobs.cancel(input.id);
    expect(jobs.get(input.id)?.status).toBe('cancelled');
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('stops commands at the aggregate output limit', async () => {
    const large = await execute({
      command: [
        'python3',
        '-c',
        'import sys; sys.stdout.write("x" * (11 * 1024 * 1024))',
      ],
    });
    expect(large.status).toBe('failed');
    expect(large.error).toContain('10 MiB');
  });

  it('reuses durable results and marks unfinished jobs interrupted on restart', async () => {
    const id = crypto.randomUUID();
    const input = { id, command: ['python3', '-c', 'print("once")'] };
    const first = await execute(input);
    expect(
      (await jobs.start(hostJobSchema.parse({ runId, sessionId, timeoutSec: 5, ...input })))
        .result,
    ).toEqual(first.result);

    const interruptedId = crypto.randomUUID();
    store.database
      .prepare(
        'INSERT INTO host_jobs (id,runId,sessionId,digest,status) VALUES (?,?,?,?,?)',
      )
      .run(interruptedId, runId, sessionId, 'test', 'running');
    const reopened = new HostJobs(
      { ...readConfig(), dataDirectory: directory },
      store,
    );
    expect(reopened.get(interruptedId)?.status).toBe('interrupted');
    await reopened.close();
  });
});
