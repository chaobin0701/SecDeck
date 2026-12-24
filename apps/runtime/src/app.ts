import Fastify from 'fastify';
import type { AppConfig } from '@sentinelforge/shared/config';
import { validServiceToken } from '@sentinelforge/shared/internal';
import { runtimeRunSchema } from '@sentinelforge/contracts';
import { z } from 'zod';
import path from 'node:path';
import { readdir, stat } from 'node:fs/promises';
import { HostJobs, hostJobSchema } from './host-jobs.js';
import { RuntimeStore } from './store.js';
import { PiRuntimeAdapter } from './adapter.js';

export async function buildRuntimeApp(config: AppConfig) {
  const store = new RuntimeStore(path.join(config.dataDirectory, 'runtime'));
  const jobs = new HostJobs(config, store);
  await jobs.capabilities();
  const adapter = new PiRuntimeAdapter(config, store, jobs);
  const app = Fastify({ logger: false, bodyLimit: 32 * 1024 * 1024 });
  const bootId = crypto.randomUUID();
  async function directoryBytes(directory: string): Promise<number> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const sizes = await Promise.all(
      entries.map(async (entry) => {
        const filename = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) return 0;
        return entry.isDirectory() ? directoryBytes(filename) : (await stat(filename)).size;
      }),
    );
    return sizes.reduce((total, size) => total + size, 0);
  }
  app.addHook('preHandler', async (request, reply) => {
    if (!validServiceToken(request.headers.authorization, config.INTERNAL_SERVICE_TOKEN))
      return reply.code(401).send({ error: 'Unauthorized' });
  });
  app.get('/health/ready', async () => ({
    status: 'ok',
    service: 'runtime',
    bootId,
    instanceId: store.instanceId,
    active: adapter.active.size,
    executionMode: 'host',
    storageBytes: await directoryBytes(path.join(config.dataDirectory, 'runtime')),
  }));
  app.get('/internal/capabilities', (request) => {
    const query = z
      .object({
        programs: z.string().max(20000).default('[]'),
        pythonModules: z.string().max(20000).default('[]'),
        nodeModules: z.string().max(20000).default('[]'),
      })
      .parse(request.query);
    return jobs.capabilities(
      z.array(z.string().min(1).max(300)).max(100).parse(JSON.parse(query.programs)),
      {
        pythonModules: z
          .array(z.string().min(1).max(200))
          .max(100)
          .parse(JSON.parse(query.pythonModules)),
        nodeModules: z
          .array(z.string().min(1).max(200))
          .max(100)
          .parse(JSON.parse(query.nodeModules)),
      },
    );
  });
  app.post('/internal/native-tools/test', async (request) => {
    const input = z
      .object({
        runId: z.uuid(),
        sessionId: z.uuid(),
        callId: z.string().min(1).max(200),
        name: z.string().min(1).max(100),
        arguments: z.record(z.string(), z.unknown()),
      })
      .parse(request.body);
    return adapter.launchNativeTest(input);
  });
  app.post('/internal/native-tools/:id/cancel', async (request) =>
    adapter.cancelNativeTest(
      z.object({ id: z.string().min(1).max(200) }).parse(request.params).id,
    ),
  );
  app.post('/internal/jobs', async (request, reply) => {
    try { return reply.code(202).send(await jobs.start(hostJobSchema.parse(request.body))); }
    catch (error) { if (error instanceof Error && error.message === 'Job input conflict') return reply.code(409).send({ error: error.message }); throw error; }
  });
  app.get('/internal/jobs/:id', async (request, reply) => jobs.get(z.object({ id: z.string() }).parse(request.params).id) ?? reply.code(404).send({ error: 'Job not found' }));
  app.post('/internal/jobs/:id/cancel', async (request, reply) => await jobs.cancel(z.object({ id: z.string() }).parse(request.params).id) ?? reply.code(404).send({ error: 'Job not found' }));
  app.get('/internal/events', async (request) => {
    const { after } = z
      .object({ after: z.coerce.number().int().nonnegative().default(0) })
      .parse(request.query);
    return { instanceId: store.instanceId, events: store.events(after) };
  });
  app.post('/internal/runs/start', async (request, reply) => {
    const input = runtimeRunSchema.parse(request.body);
    if (!adapter.start(input, input.maxConcurrentTasks))
      return reply.code(409).send({ error: 'Runtime busy' });
    return { accepted: true, status: store.get(input.runId)?.status };
  });
  app.post('/internal/runs/:id/control', async (request, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const { action } = z
      .object({ action: z.enum(['pause', 'resume', 'cancel', 'compact']) })
      .parse(request.body);
    if (!store.get(id)) return reply.code(409).send({ error: 'Run has not been admitted' });
    await adapter.control(id, action);
    return { status: store.get(id)?.status ?? 'queued' };
  });
  app.post('/internal/runs/:id/steer', async (request, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const { content } = z
      .object({ content: z.string().trim().min(1).max(50000) })
      .parse(request.body);
    if (!store.get(id)) return reply.code(409).send({ error: 'Run has not been admitted' });
    const steered = await adapter.steer(id, content);
    if (!steered) return reply.code(409).send({ error: 'Run is no longer busy' });
    return { steered: true };
  });
  app.addHook('onClose', async () => {
    await jobs.close();
    await adapter.close();
    store.close();
  });

  return { app, store, adapter, jobs };
}
