import React from 'react';
import { AlertTriangle, Lock, RefreshCw } from 'lucide-react';

export const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div
    aria-hidden="true"
    className={`animate-pulse rounded-lg bg-slate-200/75 dark:bg-slate-800/80 ${className}`}
  />
);

export const PageContentSkeleton: React.FC<{ compact?: boolean }> = ({ compact = false }) => (
  <div
    role="status"
    aria-live="polite"
    aria-label="正在加载页面内容"
    className={`mx-auto w-full px-4 sm:px-6 lg:px-7 py-5 sm:py-6 space-y-5 ${
      compact ? 'max-w-[1360px]' : 'max-w-[1440px]'
    }`}
  >
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-28" />
        <Skeleton className="h-7 w-52" />
      </div>
      <div className="flex items-center gap-2">
        <Skeleton className="h-9 w-24" />
        <Skeleton className="h-9 w-28" />
      </div>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-3 w-36" />
        </div>
      ))}
    </div>
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
      <Skeleton className="h-5 w-40" />
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-11 w-full" />
      ))}
    </div>
  </div>
);

export const DialoguePageSkeleton: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    aria-label="正在加载对话与运行工作台"
    className="flex h-[calc(100vh-4rem)] bg-white dark:bg-slate-950 overflow-hidden"
  >
    {/* Left Session Sidebar Skeleton */}
    <aside className="hidden lg:flex w-[272px] shrink-0 flex-col bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 p-3 space-y-3">
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-8 w-full" />
      <div className="space-y-2 pt-1">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="rounded-lg border border-slate-100 dark:border-slate-800 p-2.5 space-y-2">
            <Skeleton className="h-3.5 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        ))}
      </div>
    </aside>

    {/* Main Chat Area Skeleton */}
    <div className="flex-1 min-w-0 flex flex-col">
      <div className="h-12 px-4 sm:px-6 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-20" />
          <Skeleton className="h-7 w-7" />
        </div>
      </div>

      <div className="flex-1 overflow-hidden px-4 sm:px-6 py-6">
        <div className="max-w-4xl mx-auto space-y-5">
          <div className="flex justify-end">
            <Skeleton className="h-12 w-2/3 sm:w-1/2 rounded-2xl rounded-tr-md" />
          </div>
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-5/6" />
            <Skeleton className="h-20 w-full rounded-xl" />
          </div>
        </div>
      </div>

      <div className="px-4 sm:px-6 pb-5 pt-2 shrink-0">
        <div className="max-w-4xl mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-3">
          <Skeleton className="h-10 w-full" />
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Skeleton className="h-7 w-24" />
              <Skeleton className="h-7 w-20" />
            </div>
            <Skeleton className="h-8 w-20" />
          </div>
        </div>
      </div>
    </div>
  </div>
);

export const ProjectsPageSkeleton: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    aria-label="正在加载项目管理页面"
    className="min-h-[calc(100vh-4rem)] bg-[#f4f7fb] dark:bg-slate-950 py-5 sm:py-6 px-4 sm:px-6"
  >
    <div className="max-w-[1440px] mx-auto space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-2">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-7 w-48" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-9 w-24" />
          <Skeleton className="h-9 w-28" />
        </div>
      </div>
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <Skeleton className="h-9 flex-1 min-w-[220px]" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-9 w-36" />
          <Skeleton className="h-9 w-32" />
          <Skeleton className="h-9 w-16" />
        </div>
      </div>
      <div className="space-y-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex items-center justify-between gap-4"
          >
            <div className="space-y-2 flex-1 min-w-0">
              <Skeleton className="h-4 w-52" />
              <Skeleton className="h-3.5 w-80 max-w-full" />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Skeleton className="h-8 w-20" />
              <Skeleton className="h-8 w-20" />
            </div>
          </div>
        ))}
      </div>
    </div>
  </div>
);

export const DashboardSkeleton: React.FC = () => (
  <div role="status" aria-live="polite" aria-label="正在加载安全总览数据" className="space-y-5">
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-4 w-4 rounded-full" />
          </div>
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-3.5 w-32" />
        </div>
      ))}
    </div>
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
      <div className="xl:col-span-8 space-y-5">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-7 w-24" />
          </div>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3.5">
          <Skeleton className="h-5 w-36" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 w-full" />
            ))}
          </div>
        </div>
      </div>
      <div className="xl:col-span-4 space-y-5">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <Skeleton className="h-5 w-32" />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      </div>
    </div>
  </div>
);

export const CardGridSkeleton: React.FC<{ count?: number; columns?: string }> = ({
  count = 6,
  columns = 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3',
}) => (
  <div
    role="status"
    aria-live="polite"
    aria-label="正在加载列表数据"
    className={`grid ${columns} gap-4`}
  >
    {Array.from({ length: count }).map((_, idx) => (
      <div
        key={idx}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3.5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-2 flex-1">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-3.5 w-1/2" />
          </div>
          <Skeleton className="h-6 w-14 rounded-full" />
        </div>
        <Skeleton className="h-9 w-full" />
        <div className="flex items-center justify-between pt-1">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-20" />
        </div>
      </div>
    ))}
  </div>
);

export const TableRowsSkeleton: React.FC<{ rows?: number; columns?: number }> = ({
  rows = 5,
  columns = 5,
}) => (
  <>
    {Array.from({ length: rows }).map((_, rowIdx) => (
      <tr key={rowIdx} aria-hidden="true">
        {Array.from({ length: columns }).map((__, colIdx) => (
          <td key={colIdx} className="py-3.5 px-4">
            <Skeleton
              className={`h-4 ${
                colIdx === 0 ? 'w-32' : colIdx === columns - 1 ? 'w-16' : 'w-24'
              }`}
            />
          </td>
        ))}
      </tr>
    ))}
  </>
);

export const ListRowsSkeleton: React.FC<{ rows?: number }> = ({ rows = 4 }) => (
  <div role="status" aria-live="polite" aria-label="正在加载数据" className="space-y-3">
    {Array.from({ length: rows }).map((_, idx) => (
      <div
        key={idx}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex items-center justify-between gap-4"
      >
        <div className="space-y-2 flex-1 min-w-0">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-3.5 w-72 max-w-full" />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-8 w-20" />
        </div>
      </div>
    ))}
  </div>
);

export const FormCardSkeleton: React.FC<{ fields?: number }> = ({ fields = 4 }) => (
  <div
    role="status"
    aria-live="polite"
    aria-label="正在加载配置"
    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5"
  >
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
      {Array.from({ length: fields }).map((_, idx) => (
        <div key={idx} className="space-y-2">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-3 w-40" />
        </div>
      ))}
    </div>
    <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
      <Skeleton className="h-9 w-24" />
      <Skeleton className="h-9 w-28" />
    </div>
  </div>
);

export const ErrorAlert: React.FC<{
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}> = ({ message, onRetry, retryLabel = '重试' }) => (
  <div
    role="alert"
    className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 flex items-center justify-between gap-3 text-[12.5px] text-rose-700 dark:text-rose-300"
  >
    <div className="flex items-center gap-2 min-w-0">
      <AlertTriangle className="w-4 h-4 shrink-0" />
      <span className="break-words">{message}</span>
    </div>
    {onRetry && (
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 h-8 px-3 rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 hover:bg-rose-50 dark:hover:bg-rose-950/60 text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
      >
        <RefreshCw className="w-3.5 h-3.5" />
        <span>{retryLabel}</span>
      </button>
    )}
  </div>
);

export const PermissionDeniedCard: React.FC<{
  title?: string;
  description: string;
}> = ({ title = '暂无访问权限', description }) => (
  <div
    role="alert"
    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-2"
  >
    <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 mx-auto flex items-center justify-center">
      <Lock className="w-4 h-4 text-slate-500 dark:text-slate-400" />
    </div>
    <div className="text-[14px] font-semibold text-slate-800 dark:text-slate-100">{title}</div>
    <p className="text-[12.5px] text-slate-500 dark:text-slate-400 max-w-md mx-auto">
      {description}
    </p>
  </div>
);
