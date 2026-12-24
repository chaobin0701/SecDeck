import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  ArrowRight,
  Cpu,
  FolderKanban,
  MessageSquarePlus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { apiClient } from '../lib/api-client';
import {
  ApiAuditLog,
  ApiKnowledgeResponse,
  ApiKnowledgeSummary,
  ApiPlatformHealth,
  ApiStats,
  ApiUsage,
  CurrentIdentity,
  formatRelativeTime,
  hasPermission,
} from '../types/api';
import {
  LlmProviderConfig,
  PrimaryNavRoute,
  ProjectFactEdgeItem,
  ProjectFactItem,
  ProjectRecord,
  ProjectVulnerabilityItem,
  SessionItem,
  VulnerabilitySeverity,
  VulnerabilityStatus,
} from '../types/sentinelforge';
import { VULN_SEVERITY_META, VULN_STATUS_META } from '../utils/projectMeta';
import { PageHeader, PageShell } from '../components/ui/PageLayout';
import { DashboardSkeleton } from '../components/ui/PageStates';
import { ScopeBadge } from '../components/ui/Primitives';

interface DashboardViewProps {
  identity: CurrentIdentity | null;
  stats: ApiStats | null;
  platformHealth: ApiPlatformHealth | null;
  usageSummary: ApiUsage | null;
  auditLogs: ApiAuditLog[];
  auditForbidden: boolean;
  projects: ProjectRecord[];
  vulns: ProjectVulnerabilityItem[];
  facts: ProjectFactItem[];
  knowledgeSummary?: ApiKnowledgeSummary;
  factEdges: ProjectFactEdgeItem[];
  sessions: SessionItem[];
  providers: LlmProviderConfig[];
  initializing?: boolean;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onNavigate: (route: PrimaryNavRoute) => void;
  onOpenSession: (session: SessionItem) => void;
  onOpenProject: (
    projectId: string,
    tab?: 'vulns' | 'facts' | 'graph' | 'sessions',
    vulnId?: string
  ) => void;
}

type VulnFilterTab = 'pending' | 'high_critical' | 'all' | 'fixed';

const SEVERITY_ORDER: Record<VulnerabilitySeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const SEVERITY_DOT: Record<VulnerabilitySeverity, string> = {
  critical: 'bg-rose-600',
  high: 'bg-orange-500',
  medium: 'bg-amber-500',
  low: 'bg-sky-500',
  info: 'bg-slate-400',
};

const SEVERITY_TEXT: Record<VulnerabilitySeverity, string> = {
  critical: 'text-rose-700 dark:text-rose-400',
  high: 'text-orange-700 dark:text-orange-400',
  medium: 'text-amber-700 dark:text-amber-400',
  low: 'text-sky-700 dark:text-sky-400',
  info: 'text-slate-500 dark:text-slate-400',
};

function formatTokenShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  identity,
  stats,
  usageSummary,
  projects,
  vulns,
  facts,
  knowledgeSummary,
  initializing = false,
  loading,
  onRefresh,
  onNavigate,
  onOpenProject,
}) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const canViewAllUsers =
    stats?.canViewAllUsers ??
    (identity?.user.roleId === 'admin' || hasPermission(identity, 'members:manage'));
  const rawScope = searchParams.get('scope');
  const dashboardScope: 'workspace' | 'me' = canViewAllUsers
    ? rawScope === 'me'
      ? 'me'
      : 'workspace'
    : 'me';
  const rawVulnFilter = searchParams.get('vulns');
  const vulnFilter: VulnFilterTab =
    rawVulnFilter === 'high_critical' || rawVulnFilter === 'all' || rawVulnFilter === 'fixed'
      ? rawVulnFilter
      : 'pending';
  const vulnQuery = searchParams.get('q') || '';
  const rawTrendRange = searchParams.get('range');
  const trendRange: '7d' | '30d' | 'mtd' =
    rawTrendRange === '30d' || rawTrendRange === 'mtd' ? rawTrendRange : '7d';

  const updateDashboardSearch = (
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
  const setVulnFilter = (value: VulnFilterTab) =>
    updateDashboardSearch({ vulns: value }, { vulns: 'pending' });
  const setVulnQuery = (value: string) =>
    updateDashboardSearch({ q: value }, { q: '' });
  const setTrendRange = (value: '7d' | '30d' | 'mtd') =>
    updateDashboardSearch({ range: value }, { range: '7d' });

  const [rangeUsage, setRangeUsage] = useState<ApiUsage | null>(null);
  const [scopedStats, setScopedStats] = useState<ApiStats | null>(null);
  const [showAllVulns, setShowAllVulns] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setRangeUsage(usageSummary);
  }, [usageSummary]);

  useEffect(() => {
    setScopedStats(stats);
  }, [stats]);

  const fetchDashboardScopeData = async (
    nextRange: '7d' | '30d' | 'mtd',
    nextScope: 'workspace' | 'me'
  ) => {
    const now = new Date();
    const fromDate =
      nextRange === '7d'
        ? new Date(now.getTime() - 7 * 86400_000)
        : nextRange === '30d'
          ? new Date(now.getTime() - 30 * 86400_000)
          : new Date(now.getFullYear(), now.getMonth(), 1);
    const usageParams = new URLSearchParams({
      from: fromDate.toISOString(),
      to: now.toISOString(),
    });
    if (nextScope === 'me' && identity?.user.id) {
      usageParams.set('userId', identity.user.id);
    }
    const [usageRes, statsRes] = await Promise.allSettled([
      apiClient.get<ApiUsage>(`/api/v1/usage?${usageParams.toString()}`),
      apiClient.get<ApiStats>(`/api/v1/stats?scope=${nextScope}`),
    ]);
    if (usageRes.status === 'fulfilled') setRangeUsage(usageRes.value);
    if (statsRes.status === 'fulfilled') setScopedStats(statsRes.value);
  };

  const handleRangeChange = async (next: '7d' | '30d' | 'mtd') => {
    setTrendRange(next);
    await fetchDashboardScopeData(next, dashboardScope);
  };

  const handleScopeChange = async (nextScope: 'workspace' | 'me') => {
    if (nextScope === dashboardScope) return;
    updateDashboardSearch({ scope: nextScope }, { scope: 'workspace' });
    setRefreshing(true);
    try {
      await fetchDashboardScopeData(trendRange, nextScope);
    } finally {
      setRefreshing(false);
    }
  };

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const [fullKnowledge, setFullKnowledge] = useState<ApiKnowledgeResponse | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const needsFullList = showAllVulns || vulnFilter !== 'pending' || Boolean(vulnQuery.trim());
  useEffect(() => {
    setFullKnowledge(null);
  }, [vulns]);
  useEffect(() => {
    if (!needsFullList || fullKnowledge) return;
    const controller = new AbortController();
    setListLoading(true);
    setListError(null);
    void apiClient
      .json<ApiKnowledgeResponse>('/api/v1/knowledge', { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setFullKnowledge(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setListError(error instanceof Error ? error.message : '加载失败');
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false);
      });
    return () => controller.abort();
  }, [needsFullList, fullKnowledge, vulns]);

  // Strictly scope overview data to active (non-archived) projects
  const activeProjects = useMemo(() => projects.filter((p) => !p.archived), [projects]);

  const activeProjectMap = useMemo(() => {
    const map = new Map<string, ProjectRecord>();
    activeProjects.forEach((p) => map.set(p.id, p));
    return map;
  }, [activeProjects]);

  const activeVulns = useMemo(
    () => (fullKnowledge?.findings ?? vulns).filter((v) => activeProjectMap.has(v.project_id)),
    [vulns, fullKnowledge, activeProjectMap]
  );

  const activeFacts = useMemo(
    () => facts.filter((f) => f.status === 'active' && activeProjectMap.has(f.project_id)),
    [facts, activeProjectMap]
  );

  const vulnStats = useMemo(() => {
    const countsBySeverity: Record<VulnerabilitySeverity, number> = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      info: 0,
    };
    const countsByStatus: Record<VulnerabilityStatus, number> = {
      open: 0,
      pending: 0,
      in_progress: 0,
      confirmed: 0,
      resolved: 0,
      fixed: 0,
      ignored: 0,
      duplicate: 0,
      risk_accepted: 0,
      false_positive: 0,
    };
    let unresolvedHighCritical = 0;

    const groups =
      knowledgeSummary?.findingCounts ??
      activeVulns.map((v) => ({ severity: v.severity, status: v.status, count: 1 }));
    groups.forEach((v) => {
      if (countsBySeverity[v.severity] !== undefined) countsBySeverity[v.severity] += v.count;
      if (countsByStatus[v.status] !== undefined) countsByStatus[v.status] += v.count;
      if (
        (v.severity === 'critical' || v.severity === 'high') &&
        ['open', 'pending', 'in_progress', 'confirmed'].includes(v.status)
      ) {
        unresolvedHighCritical += v.count;
      }
    });
    const total = groups.reduce((sum, row) => sum + row.count, 0);
    const resolved = countsByStatus.fixed + countsByStatus.ignored + countsByStatus.false_positive;
    const remediationRate = total > 0 ? Math.round((resolved / total) * 100) : 0;

    return {
      total,
      resolved,
      unresolvedHighCritical,
      pendingTotal: countsByStatus.open + countsByStatus.confirmed,
      countsBySeverity,
      remediationRate,
    };
  }, [activeVulns, knowledgeSummary]);

  const topActiveProjects = useMemo(() => {
    return activeProjects
      .map((p) => {
        const pv = activeVulns.filter((v) => v.project_id === p.id);
        const pf = activeFacts.filter((f) => f.project_id === p.id);
        const unresolvedHigh = pv.filter(
          (v) =>
            (v.severity === 'critical' || v.severity === 'high') &&
            (v.status === 'open' || v.status === 'confirmed')
        ).length;
        const summary = knowledgeSummary?.projectCounts.find((item) => item.projectId === p.id);
        return {
          project: p,
          vulnCount: summary?.findingCount ?? pv.length,
          unresolvedHigh: summary?.unresolvedHigh ?? unresolvedHigh,
          factCount: summary?.factCount ?? pf.length,
        };
      })
      .sort((a, b) => b.unresolvedHigh - a.unresolvedHigh || b.vulnCount - a.vulnCount)
      .slice(0, 6);
  }, [activeProjects, activeVulns, activeFacts, knowledgeSummary]);

  const filteredVulns = useMemo(() => {
    const q = vulnQuery.trim().toLowerCase();
    return [...activeVulns]
      .filter((v) => {
        if (vulnFilter === 'pending' && v.status !== 'open' && v.status !== 'confirmed') {
          return false;
        }
        if (
          vulnFilter === 'high_critical' &&
          v.severity !== 'critical' &&
          v.severity !== 'high'
        ) {
          return false;
        }
        if (vulnFilter === 'fixed' && v.status !== 'fixed') {
          return false;
        }
        if (!q) return true;
        const projName = activeProjectMap.get(v.project_id)?.name.toLowerCase() || '';
        return v.title.toLowerCase().includes(q) || projName.includes(q);
      })
      .sort(
        (a, b) =>
          SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
          new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
      );
  }, [activeVulns, vulnFilter, vulnQuery, activeProjectMap]);

  const matchingVulnCount =
    knowledgeSummary && !vulnQuery.trim()
      ? knowledgeSummary.findingCounts.reduce((sum, row) => {
          const matches =
            vulnFilter === 'all' ||
            (vulnFilter === 'pending' && ['open', 'confirmed'].includes(row.status)) ||
            (vulnFilter === 'high_critical' && ['high', 'critical'].includes(row.severity)) ||
            (vulnFilter === 'fixed' && row.status === 'fixed');
          return sum + (matches ? row.count : 0);
        }, 0)
      : filteredVulns.length;

  const activeUsage = rangeUsage || usageSummary;
  const effectiveStats = scopedStats || stats;
  const totalTokens =
    (activeUsage?.input || 0) + (activeUsage?.output || 0) + (activeUsage?.cacheRead || 0);
  const kpiTokens = totalTokens;
  const kpiCacheDenom = (activeUsage?.input || 0) + (activeUsage?.cacheRead || 0);
  const kpiCacheRate =
    kpiCacheDenom > 0 ? Math.round(((activeUsage?.cacheRead || 0) / kpiCacheDenom) * 100) : 0;

  const chartSeries = useMemo(() => {
    const rows = (activeUsage?.daily || []).map((d) => ({
      date: d.date,
      shortDate: d.date.slice(5),
      total: (d.input || 0) + (d.output || 0) + (d.cacheRead || 0),
    }));
    const maxTotal = Math.max(...rows.map((r) => r.total), 1);
    return { rows, maxTotal };
  }, [activeUsage]);

  return (
    <PageShell size="wide" refreshing={!initializing && (refreshing || loading)}>
      <PageHeader
        title="安全总览"
        actions={
          <>
            <ScopeBadge
              scope={effectiveStats?.scope ?? dashboardScope}
              title={
                (effectiveStats?.scope ?? dashboardScope) === 'workspace'
                  ? '当前总览展示全工作空间成员汇总口径'
                  : '当前总览仅展示您个人的会话与模型消耗口径'
              }
            />
            {canViewAllUsers && (
              <div
                role="group"
                aria-label="总览统计口径"
                className="inline-flex items-center rounded-lg p-0.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
              >
                {(
                  [
                    { id: 'workspace', label: '全工作空间' },
                    { id: 'me', label: '仅自己' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={dashboardScope === opt.id}
                    onClick={() => void handleScopeChange(opt.id)}
                    className={`h-8 px-2.5 rounded-md text-[12px] font-semibold transition-colors cursor-pointer ${
                      dashboardScope === opt.id
                        ? 'bg-white dark:bg-slate-900 text-brand-text dark:text-sky-300 shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshing || loading}
              className="h-9 px-3 rounded-lg text-[13px] font-medium bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1.5"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-slate-500 ${refreshing || loading ? 'animate-spin' : ''}`}
              />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('dialogue')}
              className="h-9 px-4 rounded-lg text-[13px] font-semibold bg-brand hover:bg-brand-hover text-brand-fg transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1.5 shadow-xs"
            >
              <MessageSquarePlus className="w-4 h-4" />
              <span>进入对话</span>
            </button>
          </>
        }
      />

      {initializing ? (
        <DashboardSkeleton />
      ) : (
        <div className="space-y-6">
          {/* 4 Clean KPI Cards */}
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
            <button
              type="button"
              onClick={() => setVulnFilter('high_critical')}
              className="text-left bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-xl p-5 hover:border-sky-300 dark:hover:border-sky-700 transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-[13px] text-slate-500 dark:text-slate-400">
                <span>待处置严重 / 高危</span>
                <ShieldAlert className="w-4 h-4 text-slate-400 dark:text-slate-500" />
              </div>
              <div className="mt-3 font-mono tabular-nums text-[30px] font-bold tracking-tight text-slate-900 dark:text-white leading-none">
                {vulnStats.unresolvedHighCritical}
              </div>
              <div className="mt-2.5 text-[12px] text-slate-500 dark:text-slate-400">
                待处置漏洞共 {vulnStats.pendingTotal} 条
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('projects')}
              className="text-left bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-xl p-5 hover:border-sky-300 dark:hover:border-sky-700 transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-[13px] text-slate-500 dark:text-slate-400">
                <span>活跃项目</span>
                <FolderKanban className="w-4 h-4 text-slate-400 dark:text-slate-500" />
              </div>
              <div className="mt-3 font-mono tabular-nums text-[30px] font-bold tracking-tight text-slate-900 dark:text-white leading-none">
                {activeProjects.length}
              </div>
              <div className="mt-2.5 text-[12px] text-slate-500 dark:text-slate-400">
                已沉淀有效事实 {knowledgeSummary?.factCount ?? activeFacts.length} 条
              </div>
            </button>

            <button
              type="button"
              onClick={() => setVulnFilter('fixed')}
              className="text-left bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-xl p-5 hover:border-sky-300 dark:hover:border-sky-700 transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-[13px] text-slate-500 dark:text-slate-400">
                <span>漏洞闭环率</span>
                <ShieldCheck className="w-4 h-4 text-slate-400 dark:text-slate-500" />
              </div>
              <div className="mt-3 font-mono tabular-nums text-[30px] font-bold tracking-tight text-slate-900 dark:text-white leading-none">
                {vulnStats.remediationRate}%
              </div>
              <div className="mt-2.5 space-y-1.5">
                <div className="h-1 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-emerald-500/80 transition-all"
                    style={{ width: `${Math.min(100, Math.max(0, vulnStats.remediationRate))}%` }}
                  />
                </div>
                <div className="text-[12px] text-slate-500 dark:text-slate-400">
                  已闭环 {vulnStats.resolved} / {vulnStats.total} 条
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('settings-usage')}
              className="text-left bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-xl p-5 hover:border-sky-300 dark:hover:border-sky-700 transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-[13px] text-slate-500 dark:text-slate-400">
                <span>模型推理消耗</span>
                <Cpu className="w-4 h-4 text-slate-400 dark:text-slate-500" />
              </div>
              <div className="mt-3 font-mono tabular-nums text-[30px] font-bold tracking-tight text-slate-900 dark:text-white leading-none">
                {formatTokenShort(kpiTokens)}
              </div>
              <div className="mt-2.5 text-[12px] text-slate-500 dark:text-slate-400">
                累计 {usageSummary?.requests || 0} 次调用 · 缓存命中 {kpiCacheRate}%
              </div>
            </button>
          </div>

          {/* Main 12-Col Layout: 8-Col Vulnerability Queue + 4-Col Projects & Trend */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left 8 Columns: Active Projects Vulnerability Queue */}
            <section className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15.5px] font-bold text-slate-900 dark:text-white">
                    活跃项目漏洞
                  </h2>
                  <span className="text-[13px] font-mono text-slate-400">
                    {matchingVulnCount}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={vulnQuery}
                      onChange={(e) => setVulnQuery(e.target.value)}
                      placeholder="搜索漏洞或项目..."
                      className="pl-8 pr-3 h-8 text-[12.5px] rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-brand w-44 sm:w-52"
                    />
                  </div>
                  <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5">
                    {(
                      [
                        { id: 'pending', label: '待处置' },
                        { id: 'high_critical', label: '严重/高危' },
                        { id: 'all', label: '全部' },
                        { id: 'fixed', label: '已修复' },
                      ] as { id: VulnFilterTab; label: string }[]
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setVulnFilter(tab.id)}
                        className={`px-2.5 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          vulnFilter === tab.id
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {listLoading ? <p role="status" className="px-5 py-8 text-sm">正在加载完整漏洞列表…</p> : listError ? (
                <div role="alert" className="px-5 py-8 text-sm text-red-600">
                  {listError} <button type="button" onClick={() => void onRefresh()}>重新加载</button>
                </div>
              ) : filteredVulns.length === 0 ? (
                <div className="px-5 py-14 text-center space-y-2">
                  <ShieldCheck className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                  <p className="text-[14px] font-medium text-slate-700 dark:text-slate-300">
                    {activeVulns.length === 0
                      ? '活跃项目暂无漏洞记录'
                      : '当前筛选条件下暂无漏洞'}
                  </p>
                  {activeVulns.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setVulnFilter('all');
                        setVulnQuery('');
                      }}
                      className="mt-1 px-3 py-1.5 rounded-lg text-[12.5px] font-medium text-brand-text hover:bg-sky-50 dark:hover:bg-sky-950/40 transition-colors cursor-pointer"
                    >
                      查看全部活跃项目漏洞
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {(showAllVulns ? filteredVulns : filteredVulns.slice(0, 7)).map((v) => {
                      const sev = VULN_SEVERITY_META[v.severity] || VULN_SEVERITY_META.info;
                      const st = VULN_STATUS_META[v.status] || VULN_STATUS_META.open;
                      const proj = activeProjectMap.get(v.project_id);
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => onOpenProject(v.project_id, 'vulns', v.id)}
                          className="w-full text-left px-5 py-3 hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors flex items-center justify-between gap-4 cursor-pointer group"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 opacity-75 ${SEVERITY_DOT[v.severity]}`}
                              />
                              <span
                                className={`text-[12px] font-medium shrink-0 whitespace-nowrap opacity-80 ${SEVERITY_TEXT[v.severity]}`}
                              >
                                {sev.label}
                              </span>
                              <span className="text-[13.5px] font-medium text-slate-900 dark:text-slate-100 truncate group-hover:text-brand-text dark:group-hover:text-sky-400 transition-colors">
                                {v.title}
                              </span>
                            </div>
                            <div className="mt-1 pl-3.5 flex items-center gap-2 text-[11.5px] text-slate-400 dark:text-slate-500">
                              <span className="truncate max-w-[240px]">
                                {proj?.name || v.project_id}
                              </span>
                              <span>·</span>
                              <span className="font-mono tabular-nums shrink-0">
                                {formatRelativeTime(v.updated_at)}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <span className="text-[12px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              {st.label}
                            </span>
                            <ArrowRight className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 group-hover:text-brand-text transition-colors" />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  {(filteredVulns.length > 7 || (!fullKnowledge && vulnStats.pendingTotal > 7)) && (
                    <div className="px-5 py-2.5 border-t border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-slate-900/50">
                      <button
                        type="button"
                        onClick={() => setShowAllVulns((prev) => !prev)}
                        className="text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:text-brand-text dark:hover:text-sky-400 cursor-pointer"
                      >
                        {showAllVulns ? '收起' : `查看全部 ${matchingVulnCount} 条漏洞`}
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>

            {/* Right 4 Columns: Active Projects Risk + Token Trend */}
            <div className="lg:col-span-4 space-y-5">
              {/* Active Projects Risk Summary */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-bold text-slate-900 dark:text-white">
                    活跃项目分布
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('projects')}
                    className="text-[12.5px] font-medium text-brand-text dark:text-sky-400 hover:underline cursor-pointer"
                  >
                    全部项目 →
                  </button>
                </div>

                {/* Severity Proportion Bar */}
                <div className="space-y-2">
                  <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden flex">
                    {vulnStats.total > 0 && (
                      <>
                        {vulnStats.countsBySeverity.critical > 0 && (
                          <div
                            title={`严重 ${vulnStats.countsBySeverity.critical}`}
                            style={{
                              width: `${(vulnStats.countsBySeverity.critical / vulnStats.total) * 100}%`,
                            }}
                            className="bg-rose-500/85 h-full"
                          />
                        )}
                        {vulnStats.countsBySeverity.high > 0 && (
                          <div
                            title={`高危 ${vulnStats.countsBySeverity.high}`}
                            style={{
                              width: `${(vulnStats.countsBySeverity.high / vulnStats.total) * 100}%`,
                            }}
                            className="bg-orange-400/90 h-full"
                          />
                        )}
                        {vulnStats.countsBySeverity.medium > 0 && (
                          <div
                            title={`中危 ${vulnStats.countsBySeverity.medium}`}
                            style={{
                              width: `${(vulnStats.countsBySeverity.medium / vulnStats.total) * 100}%`,
                            }}
                            className="bg-amber-400/90 h-full"
                          />
                        )}
                        {vulnStats.countsBySeverity.low + vulnStats.countsBySeverity.info > 0 && (
                          <div
                            title={`低/信 ${vulnStats.countsBySeverity.low + vulnStats.countsBySeverity.info}`}
                            style={{
                              width: `${
                                ((vulnStats.countsBySeverity.low + vulnStats.countsBySeverity.info) /
                                  vulnStats.total) *
                                100
                              }%`,
                            }}
                            className="bg-sky-400/85 h-full"
                          />
                        )}
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[12px] font-mono text-slate-600 dark:text-slate-400">
                    <span>严重 {vulnStats.countsBySeverity.critical}</span>
                    <span>高危 {vulnStats.countsBySeverity.high}</span>
                    <span>中危 {vulnStats.countsBySeverity.medium}</span>
                    <span>
                      低/信 {vulnStats.countsBySeverity.low + vulnStats.countsBySeverity.info}
                    </span>
                  </div>
                </div>

                {/* Active Projects List */}
                <div className="border-t border-slate-100 dark:border-slate-800 pt-2 divide-y divide-slate-100 dark:divide-slate-800/80">
                  {topActiveProjects.length === 0 ? (
                    <div className="py-6 text-center text-[13px] text-slate-400">
                      暂无活跃项目
                    </div>
                  ) : (
                    topActiveProjects.map((item) => (
                      <button
                        key={item.project.id}
                        type="button"
                        onClick={() => onOpenProject(item.project.id, 'vulns')}
                        className="w-full py-2.5 text-left flex items-center justify-between gap-3 hover:text-brand-text transition-colors cursor-pointer group"
                      >
                        <span className="text-[13.5px] font-medium text-slate-900 dark:text-slate-100 group-hover:text-brand-text dark:group-hover:text-sky-400 truncate">
                          {item.project.name}
                        </span>
                        <span className="font-mono tabular-nums text-[12px] text-slate-400 dark:text-slate-500 shrink-0">
                          <span className="text-slate-600 dark:text-slate-300 font-medium">
                            {item.vulnCount} 漏洞
                          </span>
                          {' · '}
                          {item.factCount} 事实
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </section>

              {/* Daily Inference Token Trend */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Activity className="w-4 h-4 text-brand-text dark:text-sky-400" />
                    <h2 className="text-[15px] font-bold text-slate-900 dark:text-white">
                      推理消耗趋势
                    </h2>
                  </div>
                  <div className="inline-flex rounded-md bg-slate-100 dark:bg-slate-800 p-0.5">
                    {(
                      [
                        { id: '7d', label: '7天' },
                        { id: '30d', label: '30天' },
                        { id: 'mtd', label: '本月' },
                      ] as { id: '7d' | '30d' | 'mtd'; label: string }[]
                    ).map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => handleRangeChange(r.id)}
                        className={`px-2 py-0.5 rounded text-[11.5px] font-medium transition-colors cursor-pointer ${
                          trendRange === r.id
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                            : 'text-slate-500 dark:text-slate-400 hover:text-slate-800'
                        }`}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-baseline justify-between">
                  <div>
                    <span className="font-mono tabular-nums text-[22px] font-bold text-slate-900 dark:text-white">
                      {formatTokenShort(totalTokens)}
                    </span>
                    <span className="ml-1.5 text-[12px] text-slate-500">Tokens</span>
                  </div>
                  <span className="font-mono text-[12px] text-slate-500">
                    {activeUsage?.requests || 0} 次调用
                  </span>
                </div>

                {chartSeries.rows.length === 0 ? (
                  <div className="h-36 flex items-center justify-center text-[12.5px] text-slate-400">
                    暂无调用记录
                  </div>
                ) : (
                  <div className="h-36 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={chartSeries.rows}
                        margin={{ top: 6, right: 4, left: -12, bottom: 0 }}
                      >
                        <CartesianGrid
                          strokeDasharray="3 3"
                          vertical={false}
                          stroke="#e2e8f0"
                          strokeOpacity={0.7}
                        />
                        <XAxis
                          dataKey="shortDate"
                          tick={{ fontSize: 10.5, fill: '#94a3b8' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          width={44}
                          tick={{ fontSize: 10.5, fill: '#94a3b8' }}
                          axisLine={false}
                          tickLine={false}
                          tickFormatter={(val) => formatTokenShort(Number(val))}
                        />
                        <Tooltip
                          cursor={{ fill: 'rgba(148, 163, 184, 0.12)' }}
                          contentStyle={{
                            borderRadius: '10px',
                            border: '1px solid #e2e8f0',
                            fontSize: '12px',
                            padding: '6px 10px',
                            boxShadow: '0 4px 12px rgba(15, 23, 42, 0.08)',
                          }}
                          formatter={(value: unknown) => [
                            `${formatTokenShort(Number(value))} Tokens`,
                            '推理消耗',
                          ]}
                          labelFormatter={(_label, payload) => {
                            const row = payload?.[0]?.payload as { date?: string } | undefined;
                            return row?.date || String(_label);
                          }}
                        />
                        <Bar
                          dataKey="total"
                          fill="#0369a1"
                          fillOpacity={0.85}
                          radius={[4, 4, 0, 0]}
                          maxBarSize={24}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => onNavigate('settings-usage')}
                    className="text-[12.5px] font-medium text-brand-text dark:text-sky-400 hover:underline cursor-pointer"
                  >
                    用量明细 →
                  </button>
                </div>
              </section>
            </div>
          </div>
        </div>
      )}
    </PageShell>
  );
};
