import { describe, expect, it } from 'vitest';
import {
  applyRunStatus,
  applyWorkerEvent,
  isRunStatus,
  upsertCommittedMessage,
} from '../../../src/lib/dialogue-events.js';
import type { SessionEvent } from '../../../src/lib/api-client.js';
import type { ApiMessage, ApiRun } from '../../../src/types/api.js';

const event = (type: string, data: Record<string, unknown>, id = 1): SessionEvent => ({
  id,
  type,
  data,
  runId: 'run',
  sessionId: 'session',
  createdAt: '2026-12-17T00:00:01.000Z',
});

describe('dialogue event application', () => {
  it('upserts committed messages without duplication or mutation', () => {
    const message: ApiMessage = {
      id: 'message',
      conversationId: 'session',
      runId: 'run',
      role: 'assistant',
      content: 'first',
      createdAt: '2026-12-17T00:00:00.000Z',
    };
    const previous = Object.freeze([Object.freeze(message)]) as unknown as ApiMessage[];
    const next = upsertCommittedMessage(previous, { ...message, content: 'complete' });
    expect(next).toHaveLength(1);
    expect(next[0].content).toBe('complete');
    expect(previous[0].content).toBe('first');
    expect(upsertCommittedMessage([], message)).toEqual([message]);
  });

  it('rejects unknown run statuses and late updates to terminal runs', () => {
    const previous: ApiRun[] = [
      {
        id: 'run',
        status: 'success',
        content: '',
        createdAt: event('', {}).createdAt,
        updatedAt: event('', {}).createdAt,
      },
    ];
    expect(applyRunStatus(previous, event('run.status', { status: 'running' }), 'session')).toBe(
      previous,
    );
    expect(applyRunStatus(previous, event('run.status', { status: 'unknown' }), 'session')).toBe(
      previous,
    );
    expect(isRunStatus('unknown')).toBe(false);
    const running = applyRunStatus([], event('run.status', { status: 'running' }), 'session');
    expect(
      applyRunStatus(running, event('run.status', { status: 'success' }), 'session')[0].status,
    ).toBe('success');
    const stale = {
      ...event('run.status', { status: 'awaiting_approval' }),
      createdAt: '2026-12-16T00:00:00.000Z',
    };
    expect(applyRunStatus(running, stale, 'session')).toBe(running);
  });

  it('preserves completed worker batches across duplicate and out-of-order events', () => {
    const started = applyWorkerEvent(
      {},
      event('worker.batch.start', {
        batchId: 'batch',
        tasks: [{ workerId: 'w1', title: 'Inspect' }],
      }),
    );
    const copy = structuredClone(started);
    const done = applyWorkerEvent(
      started,
      event('worker.status', {
        batchId: 'batch',
        workerId: 'w1',
        status: 'success',
        summary: 'Complete',
      }),
    );
    expect(started).toEqual(copy);
    expect(
      applyWorkerEvent(done, event('worker.batch.start', { batchId: 'batch', tasks: [] })),
    ).toBe(done);
    expect(
      applyWorkerEvent(
        done,
        event('worker.status', { batchId: 'batch', workerId: 'w1', status: 'running' }),
      ).batch.workers[0].status,
    ).toBe('success');
    expect(applyWorkerEvent(done, event('unknown', { batchId: 'batch' }))).toBe(done);
    expect(applyWorkerEvent(done, event('worker.status', {}))).toBe(done);
  });

  it('deduplicates tool updates and prevents completed tools from returning to running', () => {
    let state = applyWorkerEvent(
      {},
      event('worker.batch.start', { batchId: 'batch', tasks: [{ workerId: 'w1' }] }),
    );
    const data = {
      batchId: 'batch',
      workerId: 'w1',
      toolCallId: 'tool',
      toolName: 'read',
      toolCallCount: 1,
    };
    state = applyWorkerEvent(
      state,
      event('worker.tool', { ...data, status: 'done', resultPreview: 'found' }),
    );
    state = applyWorkerEvent(state, event('worker.tool', { ...data, status: 'start' }));
    expect(state.batch.workers[0].liveTools).toHaveLength(1);
    expect(state.batch.workers[0].liveTools![0]).toMatchObject({
      status: 'done',
      resultPreview: 'found',
    });
  });
});
