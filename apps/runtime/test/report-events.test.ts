import { describe, expect, it } from 'vitest';
import type { Report } from '@earendil-works/pi-durable';
import { projectHarnessReport } from '../src/report-events.js';

const task = {
  id: 12,
  kind: 'pi.tool',
  conversationId: 1,
} as Extract<Report, { task: unknown }>['task'];

describe('projectHarnessReport', () => {
  it.each([
    [
      { kind: 'task_interrupted', task, reason: 'interrupted', restarts: 1, error: new Error('cut off') },
      'run.interrupted',
      '上次执行被 Runtime 中断，结果不确定，请人工核对后重试',
    ],
    [
      { kind: 'task_outdated', task, reason: 'missing_task', error: new Error('missing') },
      'run.blocked',
      '任务因 missing_task 无法恢复',
    ],
    [
      { kind: 'migration_failed', task, error: new Error('migration') },
      'run.blocked',
      '任务因 migration_failed 无法恢复',
    ],
    [
      { kind: 'extension_error', task, extension: 'fixture', error: new Error('extension') },
      'runtime.extension_error',
      null,
    ],
    [
      { kind: 'storage_failed', error: new Error('storage') },
      'runtime.storage_failed',
      'Runtime 存储失败，任务已停止',
    ],
    [
      { kind: 'task_error', task, error: new Error('task') },
      'run.report',
      null,
    ],
  ] satisfies Array<[Report, string, string | null]>)(
    'projects $0.kind',
    (report, type, failure) => {
      expect(projectHarnessReport(report)).toMatchObject({
        type,
        failure,
        data: {
          kind: report.kind,
          message: report.error.message,
        },
      });
    },
  );
});
