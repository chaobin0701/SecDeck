import type { SessionEvent } from './api-client.js';
import type { ApiMessage, ApiRun } from '../types/api.js';
import type { ExecutionState } from '../types/sentinelforge.js';
import type { WorkerBatchViewData, WorkerConversationRecord } from '../types/workers.js';

const terminalRuns = new Set<ExecutionState>(['success', 'failed', 'cancelled']);
export const OPTIMISTIC_ID_PREFIX = 'optimistic:';

export function isOptimisticId(id?: string | null): boolean {
  return Boolean(id && id.startsWith(OPTIMISTIC_ID_PREFIX));
}
const runStatuses = new Set<ExecutionState>([
  'queued',
  'running',
  'awaiting_approval',
  'pausing',
  'paused',
  'cancelling',
  'success',
  'failed',
  'cancelled',
]);

export function isRunStatus(value: unknown): value is ExecutionState {
  return typeof value === 'string' && runStatuses.has(value as ExecutionState);
}

export function applyRunStatus(
  previous: ApiRun[],
  event: SessionEvent,
  conversationId: string,
): ApiRun[] {
  if (!isRunStatus(event.data?.status)) return previous;
  const status = event.data.status;
  const existing = previous.find((run) => run.id === event.runId);
  if (!existing) {
    const optimisticIdx = previous.findIndex(
      (run) => isOptimisticId(run.id) && run.conversationId === conversationId,
    );
    const optimisticRun = optimisticIdx >= 0 ? previous[optimisticIdx] : null;
    const nextRun: ApiRun = {
      id: event.runId,
      conversationId,
      status,
      content: optimisticRun?.content ?? '',
      createdAt: event.createdAt,
      updatedAt: event.createdAt,
    };
    if (optimisticIdx >= 0) {
      return previous.map((run, idx) => (idx === optimisticIdx ? nextRun : run));
    }
    return [...previous, nextRun];
  }
  if (
    terminalRuns.has(existing.status) ||
    Date.parse(event.createdAt) < Date.parse(existing.updatedAt)
  )
    return previous;
  return previous.map((run) =>
    run.id === event.runId
      ? {
          ...run,
          status,
          error: typeof event.data.error === 'string' ? event.data.error : run.error,
          updatedAt: event.createdAt,
        }
      : run,
  );
}

export function upsertCommittedMessage(previous: ApiMessage[], message: ApiMessage): ApiMessage[] {
  const index = previous.findIndex((item) => item.id === message.id);
  if (index >= 0) {
    return previous.map((item, position) => (position === index ? { ...item, ...message } : item));
  }
  if (message.role === 'user') {
    const normalized = message.content.trim();
    const optimisticIdx = previous.findIndex(
      (item) =>
        isOptimisticId(item.id) &&
        item.role === 'user' &&
        (item.content.trim() === normalized || !normalized),
    );
    if (optimisticIdx >= 0) {
      return previous.map((item, position) =>
        position === optimisticIdx ? { ...message } : item,
      );
    }
  }
  return [...previous, message];
}

export function applyWorkerEvent(
  previous: Record<string, WorkerBatchViewData>,
  event: SessionEvent,
): Record<string, WorkerBatchViewData> {
  const data = event.data ?? {};
  const batchId = typeof data.batchId === 'string' ? data.batchId : '';
  if (!batchId) return previous;
  if (event.type === 'worker.batch.start') {
    if (previous[batchId]) return previous;
    const tasks = Array.isArray(data.tasks)
      ? data.tasks.filter(
          (task): task is Record<string, unknown> => Boolean(task) && typeof task === 'object',
        )
      : [];
    return {
      ...previous,
      [batchId]: {
        batchId,
        workers: tasks.map((task, index) => ({
          workerId: String(task.workerId || `w${index + 1}`),
          title: String(task.title || task.workerId || `子任务 ${index + 1}`),
          role: String(task.role || 'recon'),
          subAgentName: typeof task.subAgentName === 'string' ? task.subAgentName : null,
          intent: typeof task.intent === 'string' ? task.intent : undefined,
          status: 'running',
          toolCallCount: 0,
          liveTools: [],
        })),
      },
    };
  }
  const workerId = typeof data.workerId === 'string' ? data.workerId : '';
  if (!workerId) return previous;
  if (event.type === 'worker.status') {
    const existing = previous[batchId];
    if (!existing) return previous;
    if (!['running', 'success', 'failed', 'timeout', 'cancelled'].includes(String(data.status)))
      return previous;
    const nextWorkers = existing.workers.map((w) =>
      w.workerId === workerId && w.status === 'running'
        ? {
            ...w,
            status: (data.status as WorkerConversationRecord['status']) || w.status,
            durationMs: typeof data.durationMs === 'number' ? data.durationMs : w.durationMs,
            toolCallCount:
              typeof data.toolCallCount === 'number'
                ? Math.max(w.toolCallCount, data.toolCallCount)
                : w.toolCallCount,
            conclusion: typeof data.summary === 'string' ? data.summary : w.conclusion,
            discoveredAssetsCount:
              typeof data.discoveredAssetsCount === 'number'
                ? data.discoveredAssetsCount
                : w.discoveredAssetsCount,
            findingsCount:
              typeof data.findingsCount === 'number' ? data.findingsCount : w.findingsCount,
          }
        : w,
    );
    return { ...previous, [batchId]: { ...existing, workers: nextWorkers } };
  }
  if (event.type === 'worker.tool') {
    if (!['start', 'done', 'error'].includes(String(data.status))) return previous;
    const toolCallId = String(
      data.toolCallId || `${batchId}:${workerId}:${data.toolCallCount ?? event.id}`,
    );
    const toolName = String(data.toolName || 'tool');
    const toolStatus = data.status as 'start' | 'done' | 'error';

    const existing = previous[batchId];
    if (!existing) return previous;
    const nextWorkers = existing.workers.map((w) => {
      if (w.workerId !== workerId || w.status !== 'running') return w;
      const live = [...(w.liveTools ?? [])];
      const idx = live.findIndex((item) => item.id === toolCallId);
      if (idx >= 0 && live[idx].status !== 'start') return w;
      if (idx >= 0) {
        live[idx] = {
          ...live[idx],
          status: toolStatus,
          ...(typeof data.argsPreview === 'string' ? { argsPreview: data.argsPreview } : {}),
          ...(typeof data.resultPreview === 'string' ? { resultPreview: data.resultPreview } : {}),
        };
      } else {
        live.push({
          id: toolCallId,
          toolName,
          argsPreview: typeof data.argsPreview === 'string' ? data.argsPreview : undefined,
          resultPreview: typeof data.resultPreview === 'string' ? data.resultPreview : undefined,
          status: toolStatus,
          toolCallCount:
            typeof data.toolCallCount === 'number' ? data.toolCallCount : live.length + 1,
        });
      }
      return {
        ...w,
        toolCallCount:
          typeof data.toolCallCount === 'number'
            ? Math.max(w.toolCallCount, data.toolCallCount)
            : w.toolCallCount,
        liveTools: live,
      };
    });
    return { ...previous, [batchId]: { ...existing, workers: nextWorkers } };
  }
  return previous;
}
