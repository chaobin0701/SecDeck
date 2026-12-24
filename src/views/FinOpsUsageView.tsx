import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Box,
  Calendar,
  ChevronDown,
  Download,
  FileText,
  Filter,
  FolderKanban,
  MessageSquare,
  RefreshCw,
  Users,
  Zap,
} from 'lucide-react';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { FormCardSkeleton, Skeleton } from '../components/ui/PageStates';
import { ScopeBadge } from '../components/ui/Primitives';
import { ApiError, apiClient } from '../lib/api-client';
import { ApiUsage, CurrentIdentity, formatRelativeTime, hasPermission } from '../types/api';
import { PrimaryNavRoute, ToastMessage } from '../types/sentinelforge';

interface FinOpsUsageViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

function formatTokenShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

type UsageTimeframe =
  | 'today'
  | 'yesterday'
  | 'last24h'
  | '7d'
  | '14d'
  | '30d'
  | 'mtd'
  | 'lastMonth'
  | 'custom';

const TIMEFRAME_OPTIONS: Array<{ id: UsageTimeframe; label: string }> = [
  { id: 'today', label: '今天' },
  { id: 'yesterday', label: '昨天' },
  { id: 'last24h', label: '近24小时' },
  { id: '7d', label: '近 7 天' },
  { id: '14d', label: '近 14 天' },
  { id: '30d', label: '近 30 天' },
  { id: 'mtd', label: '本月' },
  { id: 'lastMonth', label: '上月' },
  { id: 'custom', label: '自定义' },
];

function toLocalInputDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function atLocalStart(date: Date): Date {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

function atLocalEnd(date: Date): Date {
  const result = new Date(date);
  result.setHours(23, 59, 59, 999);
  return result;
}

function fromLocalDateInput(value: string, endOfDay = false): Date | null {
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return null;

  const date = new Date(year, month - 1, day);
  if (endOfDay) date.setHours(23, 59, 59, 999);
  return Number.isNaN(date.getTime()) ? null : date;
}

function resolveUsageRange(
  timeframe: UsageTimeframe,
  customFrom: string,
  customTo: string,
  now: Date
) {
  const today = atLocalStart(now);
  if (timeframe === 'today') return { from: today, to: now };
  if (timeframe === 'yesterday') {
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    return { from: yesterday, to: atLocalEnd(yesterday) };
  }
  if (timeframe === 'last24h') {
    return { from: new Date(now.getTime() - 24 * 60 * 60 * 1000), to: now };
  }
  if (timeframe === '7d' || timeframe === '14d' || timeframe === '30d') {
    const days = timeframe === '7d' ? 7 : timeframe === '14d' ? 14 : 30;
    return { from: new Date(now.getTime() - days * 24 * 60 * 60 * 1000), to: now };
  }
  if (timeframe === 'mtd') {
    return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: now };
  }
  if (timeframe === 'lastMonth') {
    return {
      from: new Date(now.getFullYear(), now.getMonth() - 1, 1),
      to: new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999),
    };
  }

  const from = fromLocalDateInput(customFrom) ?? today;
  const to = fromLocalDateInput(customTo, true) ?? now;
  return from <= to ? { from, to } : { from: to, to: from };
}

const USAGE_PREFS_STORAGE_KEY = 'sentinel-forge:usage-prefs';

interface StoredUsagePrefs {
  range?: UsageTimeframe;
  from?: string;
  to?: string;
}

function loadUsagePrefs(): StoredUsagePrefs {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(USAGE_PREFS_STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? (parsed as StoredUsagePrefs) : {};
  } catch {
    return {};
  }
}

export const FinOpsUsageView: React.FC<FinOpsUsageViewProps> = ({
  identity,
  activeRoute,
  onNavigate,
  onToast,
}) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [storedPrefs] = useState<StoredUsagePrefs>(loadUsagePrefs);
  const defaultFrom = toLocalInputDate(new Date(Date.now() - 86400_000));
  const defaultTo = toLocalInputDate(new Date());
  const rawTimeframe = searchParams.get('range') || storedPrefs.range || null;
  const timeframe: UsageTimeframe = TIMEFRAME_OPTIONS.some(
    (option) => option.id === rawTimeframe
  )
    ? (rawTimeframe as UsageTimeframe)
    : 'last24h';
  const customFrom = searchParams.get('from') || storedPrefs.from || defaultFrom;
  const customTo = searchParams.get('to') || storedPrefs.to || defaultTo;
  const modelFilter = searchParams.get('model') || '';
  const userFilter = searchParams.get('user') || 'all';
  const projectFilter = searchParams.get('project') || 'all';

  useEffect(() => {
    try {
      window.localStorage.setItem(
        USAGE_PREFS_STORAGE_KEY,
        JSON.stringify({ range: timeframe, from: customFrom, to: customTo })
      );
    } catch {
      // Ignore storage errors when unavailable.
    }
  }, [timeframe, customFrom, customTo]);

  const updateUsageSearch = (
    updates: Record<string, string | null>,
    defaults: Record<string, string> = {}
  ) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        Object.entries(updates).forEach(([key, value]) => {
          if (!value || value === defaults[key]) next.delete(key);
          else next.set(key, value);
        });
        return next;
      },
      { replace: true }
    );
  };

  const setTimeframe = (value: UsageTimeframe) =>
    updateUsageSearch({ range: value }, { range: 'last24h' });
  const setCustomRange = (from: string, to: string) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set('range', 'custom');
        next.set('from', from);
        next.set('to', to);
        return next;
      },
      { replace: true }
    );
  };
  const setCustomFrom = (value: string) => setCustomRange(value, customTo);
  const setCustomTo = (value: string) => setCustomRange(customFrom, value);
  const setModelFilter = (value: string) => updateUsageSearch({ model: value });
  const setUserFilter = (value: string) => {
    setSessionFilter('all');
    updateUsageSearch({ user: value }, { user: 'all' });
  };
  const setProjectFilter = (value: string) => {
    setSessionFilter('all');
    updateUsageSearch({ project: value }, { project: 'all' });
  };

  const [usage, setUsage] = useState<ApiUsage | null>(null);
  const canViewAllUsers =
    usage?.canViewAllUsers ??
    (identity?.user.roleId === 'admin' || hasPermission(identity, 'members:manage'));
  const [loading, setLoading] = useState(true);
  const [sessionFilter, setSessionFilter] = useState<string>('all');
  const lastFetchAtRef = useRef(0);

  const fetchUsage = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const now = new Date();
        const { from: fromDate, to: toDate } = resolveUsageRange(
          timeframe,
          customFrom,
          customTo,
          now
        );
        const params = new URLSearchParams({
          from: fromDate.toISOString(),
          to: toDate.toISOString(),
        });
        if (userFilter !== 'all') {
          params.set('userId', userFilter === 'me' && identity?.user.id ? identity.user.id : userFilter);
        }
        if (projectFilter !== 'all') {
          params.set('projectId', projectFilter);
        }

        const data = await apiClient.get<ApiUsage>(`/api/v1/usage?${params.toString()}`);
        lastFetchAtRef.current = Date.now();
        setUsage(data);
      } catch (err) {
        if (!silent) {
          onToast({
            title: '获取用量数据失败',
            message: err instanceof ApiError ? err.message : '请检查网络与接口状态',
            variant: 'error',
          });
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [timeframe, customFrom, customTo, userFilter, projectFilter, identity?.user.id, onToast]
  );

  useEffect(() => {
    void fetchUsage(false);
  }, [fetchUsage]);

  useEffect(() => {
    const refreshIfStale = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastFetchAtRef.current < 4000) return;
      void fetchUsage(true);
    };
    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('focus', refreshIfStale);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchUsage(true);
      }
    }, 30000);
    return () => {
      document.removeEventListener('visibilitychange', refreshIfStale);
      window.removeEventListener('focus', refreshIfStale);
      window.clearInterval(timer);
    };
  }, [fetchUsage]);

  const totalInput = usage?.input || 0;
  const totalOutput = usage?.output || 0;
  const totalCacheRead = usage?.cacheRead || 0;
  const totalPromptTokens = totalInput + totalCacheRead;
  const cacheHitRate = totalPromptTokens > 0 ? (totalCacheRead / totalPromptTokens) * 100 : 0;
  const totalTokens = totalInput + totalOutput + totalCacheRead;
  const granularity = usage?.granularity ?? (timeframe === 'today' || timeframe === 'yesterday' || timeframe === 'last24h' ? 'hour' : 'day');

  const dailySeries = usage?.daily || [];
  const models = usage?.models || [];
  const details = usage?.details || [];

  const totalRequests = usage?.requests ?? details.length;

  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.modelId.toLowerCase().includes(q) ||
        (m.providerName || '').toLowerCase().includes(q) ||
        (m.providerId || '').toLowerCase().includes(q)
    );
  }, [models, modelFilter]);

  const sessionOptions = useMemo(() => {
    const map = new Map<string, { id: string; title: string; projectName?: string | null }>();
    for (const d of details) {
      if (!d.sessionId) continue;
      if (!map.has(d.sessionId)) {
        map.set(d.sessionId, {
          id: d.sessionId,
          title: d.sessionTitle || `会话 ${d.sessionId.slice(0, 8)}`,
          projectName: d.projectName,
        });
      }
    }
    return [...map.values()];
  }, [details]);

  const filteredDetails = useMemo(() => {
    if (sessionFilter === 'all') return details;
    return details.filter((d) => d.sessionId === sessionFilter);
  }, [details, sessionFilter]);
  const timeframeLabel =
    TIMEFRAME_OPTIONS.find((option) => option.id === timeframe)?.label || '近24小时';
  const resolvedRange = resolveUsageRange(timeframe, customFrom, customTo, new Date());
  const displayedFrom = toLocalInputDate(resolvedRange.from);
  const displayedTo = toLocalInputDate(resolvedRange.to);

  const trendChartData = useMemo(
    () =>
      dailySeries.map((pt) => {
        const inp = pt.input || 0;
        const out = pt.output || 0;
        const cache = pt.cacheRead || 0;
        const total = inp + out + cache;
        const promptTotal = inp + cache;
        const hitRate = promptTotal > 0 ? Number(((cache / promptTotal) * 100).toFixed(1)) : 0;
        return {
          label: granularity === 'hour' ? pt.date : pt.date.slice(5),
          fullDate: pt.date,
          input: inp,
          output: out,
          cacheRead: cache,
          total,
          hitRate,
        };
      }),
    [dailySeries, granularity]
  );

  const MODEL_PIE_COLORS = ['#0369a1', '#4f46e5', '#0d9488', '#d97706', '#64748b', '#8b5cf6'];
  const modelPieData = useMemo(() => {
    const sorted = [...models]
      .map((m) => ({
        name: m.modelId,
        provider: m.providerName || m.providerId || '-',
        value: m.input + m.output + (m.cacheRead || 0),
      }))
      .filter((m) => m.value > 0)
      .sort((a, b) => b.value - a.value);
    if (sorted.length <= 5) {
      return sorted.map((item, idx) => ({
        ...item,
        color: MODEL_PIE_COLORS[idx % MODEL_PIE_COLORS.length],
      }));
    }
    const top = sorted.slice(0, 5);
    const otherBytes = sorted.slice(5).reduce((sum, item) => sum + item.value, 0);
    return [
      ...top,
      { name: '其他模型', provider: '汇总', value: otherBytes },
    ].map((item, idx) => ({
      ...item,
      color: MODEL_PIE_COLORS[idx % MODEL_PIE_COLORS.length],
    }));
  }, [models]);

  const handleExportCsv = () => {
    const header =
      'ProviderName,ProviderId,ModelId,Requests,InputTokens,OutputTokens,CacheReadTokens\n';
    const rows = models
      .map(
        (m) =>
          `"${(m.providerName || '').replace(/"/g, '""')}","${m.providerId || ''}","${m.modelId}",${m.runs},${m.input},${m.output},${
            m.cacheRead || 0
          }`
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `secdeck-usage-${timeframe}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast({
      title: '用量明细已导出',
      message: '已生成当前统计周期的模型调用与 Token 明细 CSV。',
    });
  };

  return (
    <SystemPageContainer refreshing={loading && Boolean(usage)}>
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <PageHeader
            breadcrumb={[{ label: '系统治理' }, { label: '模型用量' }]}
            title="模型用量监控"
          />
          <ScopeBadge
            scope={
              !canViewAllUsers
                ? 'me'
                : userFilter !== 'all' || projectFilter !== 'all' || modelFilter.trim() !== ''
                  ? 'filtered'
                  : 'workspace'
            }
            label={
              !canViewAllUsers
                ? '仅个人'
                : userFilter !== 'all' || projectFilter !== 'all' || modelFilter.trim() !== ''
                  ? '已筛选'
                  : '全工作空间'
            }
            className="mt-4"
          />
        </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {(userFilter !== 'all' ||
              projectFilter !== 'all' ||
              modelFilter.trim() !== '' ||
              sessionFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSessionFilter('all');
                  updateUsageSearch(
                    { user: 'all', project: 'all', model: '' },
                    { user: 'all', project: 'all', model: '' }
                  );
                }}
                className="h-9 px-2.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 text-[12px] font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors cursor-pointer whitespace-nowrap"
              >
                重置筛选
              </button>
            )}
            {canViewAllUsers && (
              <label className="inline-flex items-center gap-1.5 h-9 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xs text-[12px] text-slate-700 dark:text-slate-200">
                <Users className="w-3.5 h-3.5 text-brand-text shrink-0" />
                <span className="sr-only">按人员筛选模型用量</span>
                <select
                  aria-label="按人员筛选模型用量"
                  value={userFilter}
                  onChange={(e) => setUserFilter(e.target.value)}
                  className="bg-transparent text-[12px] font-medium focus:outline-none cursor-pointer max-w-36"
                >
                  <option value="all">全部成员</option>
                  {identity?.user.id && (
                    <option value={identity.user.id}>仅自己 ({identity.user.name})</option>
                  )}
                  {(usage?.filters?.users || [])
                    .filter((u) => u.id !== identity?.user.id)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                </select>
              </label>
            )}

            <label className="inline-flex items-center gap-1.5 h-9 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xs text-[12px] text-slate-700 dark:text-slate-200">
              <FolderKanban className="w-3.5 h-3.5 text-brand-text shrink-0" />
              <span className="sr-only">按项目筛选模型用量</span>
              <select
                aria-label="按项目筛选模型用量"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                className="bg-transparent text-[12px] font-medium focus:outline-none cursor-pointer max-w-44"
              >
                <option value="all">全部项目</option>
                <option value="standalone">独立会话（未绑定项目）</option>
                {(usage?.filters?.projects || []).map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.name}
                  </option>
                ))}
              </select>
            </label>

            <search aria-label="模型用量时间范围" className="relative">
              <details className="group relative">
                <summary className="h-9 min-w-36 px-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xs text-[12px] font-semibold text-slate-700 dark:text-slate-200 flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
                  <span className="inline-flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-brand-text" />
                    {timeframeLabel}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 transition-transform group-open:rotate-180" />
                </summary>
                <div className="absolute left-0 top-11 z-30 w-[min(92vw,420px)] rounded-xl border border-slate-200 bg-white p-3 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                  <form
                    aria-labelledby="usage-date-range-title"
                    method="get"
                    action="/settings/usage"
                    onSubmit={(event) => {
                      event.preventDefault();
                      event.currentTarget.closest('details')?.removeAttribute('open');
                    }}
                  >
                    <h2 id="usage-date-range-title" className="sr-only">
                      设置自定义时间范围
                    </h2>
                    <input type="hidden" name="range" value={timeframe} />
                    <fieldset>
                      <legend className="sr-only">预设时间范围</legend>
                      <div className="grid grid-cols-2 gap-1.5">
                        {TIMEFRAME_OPTIONS.filter((option) => option.id !== 'custom').map(
                          (option) => (
                            <button
                              key={option.id}
                              type="button"
                              aria-pressed={timeframe === option.id}
                              onClick={(event) => {
                                setTimeframe(option.id);
                                event.currentTarget
                                  .closest('details')
                                  ?.removeAttribute('open');
                              }}
                              className={`min-h-10 rounded-lg px-3 py-2 text-[12px] font-medium transition-colors cursor-pointer ${
                                timeframe === option.id
                                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                              }`}
                            >
                              {option.label}
                            </button>
                          )
                        )}
                      </div>
                    </fieldset>
                    <fieldset className="mt-3 border-t border-slate-200 pt-3 dark:border-slate-700">
                      <legend className="sr-only">自定义起止日期</legend>
                      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
                        <label className="space-y-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          <span>开始日期</span>
                          <input
                            type="date"
                            name="from"
                            value={displayedFrom}
                            max={displayedTo}
                            onChange={(event) => setCustomFrom(event.target.value)}
                            className="h-10 w-full rounded-lg border border-slate-300 bg-white px-2 font-mono text-[12px] text-slate-800 focus:border-sky-500 focus:outline-none dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                          />
                        </label>
                        <span className="pb-2.5 text-slate-400" aria-hidden="true">
                          →
                        </span>
                        <label className="space-y-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          <span>结束日期</span>
                          <input
                            type="date"
                            name="to"
                            value={displayedTo}
                            min={displayedFrom}
                            onChange={(event) => setCustomTo(event.target.value)}
                            className="h-10 w-full rounded-lg border border-slate-300 bg-white px-2 font-mono text-[12px] text-slate-800 focus:border-sky-500 focus:outline-none dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                          />
                        </label>
                      </div>
                    </fieldset>
                    <button
                      type="submit"
                      className="mt-3 h-10 w-full rounded-lg bg-brand text-[12px] font-semibold text-white cursor-pointer hover:bg-brand-hover"
                    >
                      应用时间范围
                    </button>
                  </form>
                </div>
              </details>
            </search>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void fetchUsage(false)}
                disabled={loading}
                className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-[12px] font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>刷新</span>
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="h-9 px-3.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-[12px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span>导出用量</span>
              </button>
            </div>
          </div>
        </div>

        {/* Usage summary */}
        {loading && !usage ? (
          <div role="status" aria-live="polite" aria-label="正在加载模型用量数据" className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[0, 1].map((i) => (
                <div
                  key={i}
                  className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                >
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-8 w-28" />
                  <Skeleton className="h-3.5 w-44" />
                </div>
              ))}
            </div>
            <FormCardSkeleton fields={4} />
          </div>
        ) : (
        <>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-slate-500 dark:text-slate-400">
                总请求数
              </span>
              <span className="w-8 h-8 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-400 flex items-center justify-center">
                <FileText className="w-4 h-4" />
              </span>
            </div>
            <div>
              <div className="font-display text-[28px] font-extrabold text-slate-900 dark:text-white leading-none tabular-nums">
                {totalRequests.toLocaleString('zh-CN')}
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-1.5">
                活跃模型 {models.length} 个 · 会话 {sessionOptions.length} 个
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-slate-500 dark:text-slate-400">
                总 Token
              </span>
              <span className="w-8 h-8 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                <Box className="w-4 h-4" />
              </span>
            </div>
            <div>
              <div className="font-display text-[28px] font-extrabold text-slate-900 dark:text-white leading-none tabular-nums">
                {formatTokenShort(totalTokens)}
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-1.5">
                输入 {formatTokenShort(totalInput)} · 输出 {formatTokenShort(totalOutput)} · 缓存{' '}
                {formatTokenShort(totalCacheRead)}
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-slate-500 dark:text-slate-400">
                缓存命中率
              </span>
              <span className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <Zap className="w-4 h-4" />
              </span>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-display text-[28px] font-extrabold text-emerald-600 dark:text-emerald-400 leading-none tabular-nums">
                  {cacheHitRate.toFixed(1)}%
                </span>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  命中 {formatTokenShort(totalCacheRead)} / {formatTokenShort(totalPromptTokens)}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{ width: `${Math.min(100, cacheHitRate)}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Charts Row: Adaptive Token Trend + Model Share Donut */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-8 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-2xs flex flex-col justify-between gap-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <h2 className="font-display font-bold text-[15px] text-slate-900 dark:text-white">
                  Token 消耗趋势
                </h2>
                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {granularity === 'hour' ? '按小时' : '按天'}
                </span>
              </div>
              <div className="flex items-center gap-3 text-[11px] text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-brand" />
                  总 Tokens
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#4f46e5]" />
                  输入
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                  缓存命中
                </span>
              </div>
            </div>

            {trendChartData.length === 0 ? (
              <div className="h-[230px] flex items-center justify-center text-[12px] text-slate-400">
                当前时间窗口内暂无模型用量数据
              </div>
            ) : (
              <div className="h-[230px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={trendChartData}
                    margin={{ top: 8, right: 12, left: 0, bottom: 0 }}
                  >
                    <defs>
                      <linearGradient id="finopsTotalArea" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#0369a1" stopOpacity={0.22} />
                        <stop offset="95%" stopColor="#0369a1" stopOpacity={0.01} />
                      </linearGradient>
                      <linearGradient id="finopsCacheArea" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.22} />
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 11, fill: '#94a3b8' }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={20}
                    />
                    <YAxis
                      tickFormatter={(v) => formatTokenShort(Number(v || 0))}
                      tick={{ fontSize: 11, fill: '#94a3b8' }}
                      axisLine={false}
                      tickLine={false}
                      width={52}
                    />
                    <Tooltip
                      labelFormatter={(_label, payload) => {
                        const row = payload?.[0]?.payload as
                          | { fullDate?: string; hitRate?: number }
                          | undefined;
                        return row
                          ? `${row.fullDate || ''}（缓存命中率 ${row.hitRate ?? 0}%）`
                          : '';
                      }}
                      formatter={(value, name) => {
                        const labelMap: Record<string, string> = {
                          total: '总 Tokens',
                          input: '输入',
                          cacheRead: '缓存命中',
                        };
                        return [formatTokenShort(Number(value || 0)), labelMap[String(name)] || name];
                      }}
                      contentStyle={{
                        borderRadius: '0.75rem',
                        border: '1px solid #e2e8f0',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="total"
                      stroke="#0369a1"
                      strokeWidth={2.2}
                      fill="url(#finopsTotalArea)"
                    />
                    <Area
                      type="monotone"
                      dataKey="input"
                      stroke="#4f46e5"
                      strokeWidth={1.6}
                      fill="none"
                    />
                    <Area
                      type="monotone"
                      dataKey="cacheRead"
                      stroke="#10b981"
                      strokeWidth={1.8}
                      fill="url(#finopsCacheArea)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div className="lg:col-span-4 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-2xs flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display font-bold text-[15px] text-slate-900 dark:text-white">
                模型用量占比
              </h2>
              <span className="text-[11px] font-mono text-slate-400">{models.length} 个模型</span>
            </div>

            {modelPieData.length === 0 ? (
              <div className="h-[230px] flex items-center justify-center text-[12px] text-slate-400">
                暂无模型分布数据
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="relative h-40 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={modelPieData}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={44}
                        outerRadius={66}
                        paddingAngle={modelPieData.length > 1 ? 3 : 0}
                        stroke="none"
                      >
                        {modelPieData.map((entry) => (
                          <Cell key={entry.name} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(value) => formatTokenShort(Number(value || 0))}
                        contentStyle={{
                          borderRadius: '0.75rem',
                          border: '1px solid #e2e8f0',
                          fontSize: '12px',
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-[10.5px] text-slate-400">总计</span>
                    <span className="font-display text-[14px] font-bold text-slate-900 dark:text-white tabular-nums">
                      {formatTokenShort(totalTokens)}
                    </span>
                  </div>
                </div>
                <div className="space-y-1.5 text-[11.5px]">
                  {modelPieData.slice(0, 4).map((item) => {
                    const pct = totalTokens > 0 ? ((item.value / totalTokens) * 100).toFixed(1) : '0.0';
                    return (
                      <div key={item.name} className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: item.color }}
                          />
                          <span className="truncate font-mono text-slate-700 dark:text-slate-200">
                            {item.name}
                          </span>
                        </span>
                        <span className="font-mono text-slate-500 tabular-nums shrink-0">
                          {pct}%
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Model Usage Table */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-2xs overflow-hidden">
          <div className="p-4 sm:px-5 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2.5">
                <h2
                  id="model-usage-summary-heading"
                  className="font-display font-bold text-[15px] text-slate-900 dark:text-white"
                >
                  模型用量汇总表
                </h2>
                <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                  {filteredModels.length} 个模型
                </span>
              </div>
            </div>

            <search aria-label="过滤模型用量" className="relative w-full sm:w-56">
              <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
              <input
                type="search"
                name="model"
                value={modelFilter}
                onChange={(e) => setModelFilter(e.target.value)}
                placeholder="过滤模型或服务商..."
                className="w-full h-8 pl-8 pr-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
              />
            </search>
          </div>

          <div
            className="overflow-x-auto"
            role="region"
            aria-labelledby="model-usage-summary-heading"
            tabIndex={0}
          >
            <table className="w-full text-left border-collapse text-[12px]">
              <caption className="sr-only">按模型和服务商汇总的调用次数与 Token 用量</caption>
              <thead>
                <tr className="bg-slate-50/80 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 font-semibold">
                  <th className="py-3 px-4">模型 ID</th>
                  <th className="py-3 px-4">服务商</th>
                  <th className="py-3 px-4">调用次数</th>
                  <th className="py-3 px-4">输入 Tokens</th>
                  <th className="py-3 px-4">输出 Tokens</th>
                  <th className="py-3 px-4">缓存命中</th>
                  <th className="py-3 px-4">缓存命中率</th>
                  <th className="py-3 px-4 text-right">总 Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredModels.map((m, idx) => {
                  const cache = m.cacheRead || 0;
                  const promptSum = m.input + cache;
                  const hitRate = promptSum > 0 ? ((cache / promptSum) * 100).toFixed(1) : '0.0';
                  return (
                    <tr
                      key={`${m.providerId || ''}-${m.modelId}-${idx}`}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                    >
                      <td className="py-3 px-4 font-mono font-bold text-slate-900 dark:text-white">
                        {m.modelId}
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-200 font-medium" title={m.providerId || undefined}>
                        {m.providerName || m.providerId || '-'}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums">{m.runs}</td>
                      <td className="py-3 px-4 font-mono tabular-nums">
                        {formatTokenShort(m.input)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums">
                        {formatTokenShort(m.output)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-500">
                        {formatTokenShort(cache)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums">
                        <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-semibold">
                          {hitRate}%
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold tabular-nums text-brand-text dark:text-sky-400">
                        {formatTokenShort(m.input + m.output + cache)}
                      </td>
                    </tr>
                  );
                })}
                {filteredModels.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-400">
                      暂无模型用量记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Call History Table */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-2xs overflow-hidden">
          <div className="p-4 sm:px-5 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2
                id="model-call-history-heading"
                className="font-display font-bold text-[15px] text-slate-900 dark:text-white"
              >
                调用历史
              </h2>
              <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                {filteredDetails.length} 条记录
              </span>
            </div>

            {sessionOptions.length > 0 && (
              <div className="flex items-center gap-2">
                <MessageSquare className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <select
                  aria-label="按会话筛选调用历史"
                  value={sessionFilter}
                  onChange={(e) => setSessionFilter(e.target.value)}
                  className="h-8 max-w-64 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] text-slate-700 dark:text-slate-200 focus:outline-none focus:border-brand cursor-pointer"
                >
                  <option value="all">全部会话 ({details.length})</option>
                  {sessionOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.projectName ? `[${opt.projectName}] ` : ''}
                      {opt.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div
            className="overflow-x-auto"
            role="region"
            aria-labelledby="model-call-history-heading"
            tabIndex={0}
          >
            <table className="w-full text-left border-collapse text-[12px]">
              <caption className="sr-only">所选时间范围内的模型调用历史</caption>
              <thead>
                <tr className="bg-slate-50/80 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 font-semibold">
                  <th className="py-2.5 px-4">时间</th>
                  {canViewAllUsers && <th className="py-2.5 px-3">成员</th>}
                  <th className="py-2.5 px-3">所属会话</th>
                  <th className="py-2.5 px-3">模型 ID</th>
                  <th className="py-2.5 px-3">服务商</th>
                  <th className="py-2.5 px-3">输入</th>
                  <th className="py-2.5 px-3">输出</th>
                  <th className="py-2.5 px-3">缓存</th>
                  <th className="py-2.5 px-4 text-right">总 Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredDetails.slice(0, 50).map((d, i) => {
                  const canOpenSession =
                    Boolean(d.sessionId) && (!d.userId || d.userId === identity?.user.id);
                  return (
                  <tr key={d.id || d.runId || i} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {formatRelativeTime(d.createdAt)}
                    </td>
                    {canViewAllUsers && (
                      <td className="py-2.5 px-3 text-[12px] text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {d.userName || '-'}
                      </td>
                    )}
                    <td className="py-2.5 px-3 max-w-64">
                      {d.sessionId ? (
                        canOpenSession ? (
                          <button
                            type="button"
                            onClick={() => navigate(`/sessions/${encodeURIComponent(d.sessionId!)}`)}
                            title={`打开会话：${d.sessionTitle || d.sessionId}`}
                            className="inline-flex items-center gap-1.5 max-w-full text-left text-slate-800 dark:text-slate-100 hover:text-brand-text dark:hover:text-sky-300 transition-colors cursor-pointer"
                          >
                            {d.projectName && (
                              <span className="px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-[10.5px] font-medium text-slate-600 dark:text-slate-300 shrink-0 max-w-24 truncate">
                                {d.projectName}
                              </span>
                            )}
                            <span className="truncate font-medium">
                              {d.sessionTitle || d.sessionId.slice(0, 8)}
                            </span>
                          </button>
                        ) : (
                          <span
                            title={`由 ${d.userName || '其他成员'} 发起的会话（仅统计用量）`}
                            className="inline-flex items-center gap-1.5 max-w-full text-left text-slate-600 dark:text-slate-300"
                          >
                            {d.projectName && (
                              <span className="px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-[10.5px] font-medium text-slate-600 dark:text-slate-300 shrink-0 max-w-24 truncate">
                                {d.projectName}
                              </span>
                            )}
                            <span className="truncate font-medium">
                              {d.sessionTitle || d.sessionId.slice(0, 8)}
                            </span>
                          </span>
                        )
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold text-slate-800 dark:text-slate-100">
                      {d.modelId || '-'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-200 font-medium" title={d.providerId || undefined}>
                      {d.providerName || d.providerId || '-'}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {formatTokenShort(d.input)}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {formatTokenShort(d.output)}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500">
                      {formatTokenShort(d.cacheRead || 0)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-semibold tabular-nums text-brand-text dark:text-sky-400">
                      {formatTokenShort(d.input + d.output + (d.cacheRead || 0))}
                    </td>
                  </tr>
                  );
                })}
                {filteredDetails.length === 0 && (
                  <tr>
                    <td colSpan={canViewAllUsers ? 9 : 8} className="py-10 text-center text-slate-400">
                      所选时间范围内暂无调用记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        </>
        )}
    </SystemPageContainer>
  );
};
