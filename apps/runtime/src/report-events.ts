import type { Report } from '@earendil-works/pi-durable';

export type RuntimeReportEventType =
  | 'run.report'
  | 'run.interrupted'
  | 'run.blocked'
  | 'runtime.extension_error'
  | 'runtime.storage_failed';

export interface RuntimeReportProjection {
  type: RuntimeReportEventType;
  key: string;
  data: {
    kind: string;
    taskType: string | null;
    reason: string | null;
    extension: string | null;
    callback: string | null;
    message: string;
  };
  failure: string | null;
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message.slice(0, 1000);
  return String(error).slice(0, 1000);
}

export function projectHarnessReport(report: Report): RuntimeReportProjection {
  const task = 'task' in report ? report.task : undefined;
  const reason = 'reason' in report ? report.reason : null;
  const data = {
    kind: report.kind,
    taskType: task?.kind ?? null,
    reason,
    extension: 'extension' in report ? report.extension ?? null : null,
    callback: 'callback' in report ? report.callback : null,
    message: errorMessage(report.error).slice(0, 500),
  };
  const type: RuntimeReportEventType =
    report.kind === 'task_interrupted'
      ? 'run.interrupted'
      : report.kind === 'task_outdated' || report.kind === 'migration_failed'
        ? 'run.blocked'
        : report.kind === 'extension_error'
          ? 'runtime.extension_error'
          : report.kind === 'storage_failed'
            ? 'runtime.storage_failed'
            : 'run.report';
  const failure =
    report.kind === 'task_interrupted'
      ? '上次执行被 Runtime 中断，结果不确定，请人工核对后重试'
      : report.kind === 'storage_failed'
        ? 'Runtime 存储失败，任务已停止'
        : report.kind === 'task_outdated' || report.kind === 'migration_failed'
          ? `任务因 ${reason ?? report.kind} 无法恢复`
          : null;
  return {
    type,
    key: [report.kind, task?.id ?? 'session', reason ?? ''].join(':'),
    data,
    failure,
  };
}
