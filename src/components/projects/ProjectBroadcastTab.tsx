import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bug,
  ChevronDown,
  ChevronRight,
  Compass,
  FlaskConical,
  Layers,
  Lightbulb,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  Target,
} from 'lucide-react';
import { apiClient } from '../../lib/api-client';
import { ApiProjectBroadcastItem, formatRelativeTime } from '../../types/api';

interface ProjectBroadcastTabProps {
  projectId: string;
}

type BroadcastFilterKind = 'goal' | 'intent' | 'fact' | 'finding' | 'hint' | 'digest';

const KIND_META: Record<
  BroadcastFilterKind,
  {
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    dotBg: string;
    tagCls: string;
    filterActive: string;
  }
> = {
  goal: {
    label: '目标',
    icon: Target,
    dotBg: 'bg-emerald-500 text-white',
    tagCls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
    filterActive: 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
  },
  intent: {
    label: '意图',
    icon: Compass,
    dotBg: 'bg-blue-500 text-white',
    tagCls: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800',
    filterActive: 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-700 dark:bg-blue-950/50 dark:text-blue-300',
  },
  fact: {
    label: '事实',
    icon: FlaskConical,
    dotBg: 'bg-amber-500 text-white',
    tagCls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    filterActive: 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300',
  },
  finding: {
    label: '漏洞',
    icon: Bug,
    dotBg: 'bg-rose-500 text-white',
    tagCls: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
    filterActive: 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-700 dark:bg-rose-950/50 dark:text-rose-300',
  },
  hint: {
    label: '提示',
    icon: Lightbulb,
    dotBg: 'bg-violet-500 text-white',
    tagCls: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/50 dark:text-violet-300 dark:border-violet-800',
    filterActive: 'border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-700 dark:bg-violet-950/50 dark:text-violet-300',
  },
  digest: {
    label: '压缩',
    icon: Layers,
    dotBg: 'bg-teal-500 text-white',
    tagCls: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
    filterActive: 'border-teal-300 bg-teal-50 text-teal-700 dark:border-teal-700 dark:bg-teal-950/50 dark:text-teal-300',
  },
};

const ALL_KINDS: BroadcastFilterKind[] = ['goal', 'intent', 'fact', 'finding', 'hint', 'digest'];

const STATE_META: Record<string, { label: string; dot: string; pill: string }> = {
  testing: { label: '执行中', dot: 'bg-blue-500', pill: 'bg-blue-50 text-blue-700 border-blue-200/80 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800' },
  in_progress: { label: '验证中', dot: 'bg-blue-500', pill: 'bg-blue-50 text-blue-700 border-blue-200/80 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800' },
  open: { label: '待处理', dot: 'bg-slate-400', pill: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
  pending: { label: '待研判', dot: 'bg-slate-400', pill: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
  unexplored: { label: '待探索', dot: 'bg-slate-400', pill: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
  confirmed: { label: '已确认', dot: 'bg-rose-500', pill: 'bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800' },
  met: { label: '已完成', dot: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800' },
  fixed: { label: '已修复', dot: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800' },
  resolved: { label: '已解决', dot: 'bg-emerald-500', pill: 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800' },
  adopted: { label: '已采纳', dot: 'bg-violet-500', pill: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
  compacted: { label: '已压缩', dot: 'bg-teal-500', pill: 'bg-teal-50 text-teal-700 border-teal-200/80 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-800' },
  ruled_out: { label: '已排除', dot: 'bg-slate-400', pill: 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700' },
  blocked: { label: '受阻', dot: 'bg-amber-500', pill: 'bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800' },
};

function formatDayHeading(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未知日期';
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${d.getMonth() + 1}月${d.getDate()}日 ${weekdays[d.getDay()]}`;
}

function formatHms(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export const ProjectBroadcastTab: React.FC<ProjectBroadcastTabProps> = ({ projectId }) => {
  const [selectedKinds, setSelectedKinds] = useState<BroadcastFilterKind[]>([]);
  const [query, setQuery] = useState('');
  const [live, setLive] = useState(true);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<ApiProjectBroadcastItem[]>([]);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const isAllMode = selectedKinds.length === 0;

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (selectedKinds.length > 0) {
        params.set('kinds', selectedKinds.join(','));
      }
      if (query.trim()) params.set('q', query.trim());
      params.set('limit', '120');
      const res = await apiClient.get<{ items: ApiProjectBroadcastItem[] }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/broadcast?${params.toString()}`,
      );
      setItems(res.items ?? []);
    } finally {
      setLoading(false);
    }
  }, [projectId, selectedKinds, query]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => {
      void load();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [live, load]);

  const handleToggleKind = (kind: BroadcastFilterKind) => {
    setSelectedKinds((prev) => {
      if (prev.length === 0) return [kind];
      if (prev.includes(kind)) return prev.filter((k) => k !== kind);
      const next = [...prev, kind];
      return next.length === ALL_KINDS.length ? [] : next;
    });
  };

  const groupedByDay = useMemo(() => {
    const groups: Array<{ day: string; items: ApiProjectBroadcastItem[] }> = [];
    for (const item of items) {
      const day = formatDayHeading(item.timestamp);
      const last = groups[groups.length - 1];
      if (last && last.day === day) {
        last.items.push(item);
      } else {
        groups.push({ day, items: [item] });
      }
    }
    return groups;
  }, [items]);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-100 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索内容 / 来源 / 节点 id"
              className="h-8 pl-8 pr-3 w-52 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] text-slate-800 dark:text-slate-100 focus:outline-none focus:border-brand"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setSelectedKinds([])}
              className={`px-2.5 py-1 rounded-lg border text-[12px] font-medium transition-colors cursor-pointer ${
                isAllMode
                  ? 'border-brand bg-brand text-brand-fg'
                  : 'border-transparent text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              全部
            </button>
            {ALL_KINDS.map((kind) => {
              const meta = KIND_META[kind];
              const active = selectedKinds.includes(kind);
              return (
                <button
                  key={kind}
                  type="button"
                  onClick={() => handleToggleKind(kind)}
                  className={`px-2.5 py-1 rounded-lg border text-[12px] font-medium transition-colors cursor-pointer ${
                    active
                      ? meta.filterActive
                      : 'border-transparent text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLive((v) => !v)}
            className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border text-[12px] font-medium cursor-pointer ${
              live
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                : 'border-slate-200 dark:border-slate-700 text-slate-500'
            }`}
          >
            {live ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{live ? '实时轮询' : '已暂停'}</span>
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Connected Timeline Body */}
      <div className="px-5 py-5">
        {loading && items.length === 0 ? (
          <div className="py-12 flex items-center justify-center gap-2 text-[13px] text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>加载探索播报...</span>
          </div>
        ) : items.length === 0 ? (
          <div className="py-12 text-center text-[13px] text-slate-400">
            当前筛选条件下暂无战况记录。
          </div>
        ) : (
          <div className="space-y-6">
            {groupedByDay.map((group) => (
              <div key={group.day} className="space-y-3">
                <div className="pl-[104px] text-[12px] font-medium text-slate-500 dark:text-slate-400">
                  {group.day}
                </div>

                <ol className="relative space-y-4 before:absolute before:left-[88px] before:top-3 before:bottom-3 before:w-[1.5px] before:bg-slate-200 dark:before:bg-slate-800">
                  {group.items.map((item) => {
                    const resolvedKind: BroadcastFilterKind =
                      item.kind in KIND_META
                        ? (item.kind as BroadcastFilterKind)
                        : 'fact';
                    const meta = KIND_META[resolvedKind];
                    const Icon = meta.icon;
                    const st = STATE_META[item.state] ?? {
                      label: item.state,
                      dot: 'bg-slate-400',
                      pill: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
                    };
                    const expandable = Boolean(item.detail || item.summary);
                    const expanded = Boolean(expandedIds[item.id]);

                    return (
                      <li key={item.id} className="relative flex items-start gap-3">
                        {/* Left time column */}
                        <div className="w-[64px] shrink-0 text-right pt-0.5 select-none">
                          <div className="text-[11.5px] font-mono text-slate-600 dark:text-slate-300 leading-tight">
                            {formatHms(item.timestamp)}
                          </div>
                          <div className="text-[10.5px] text-slate-400 mt-0.5">
                            {formatRelativeTime(item.timestamp)}
                          </div>
                        </div>

                        {/* Center connected solid icon node */}
                        <span
                          className={`relative z-10 mt-0.5 inline-flex items-center justify-center w-7 h-7 rounded-full shadow-xs ring-4 ring-white dark:ring-slate-900 shrink-0 ${meta.dotBg}`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                        </span>

                        {/* Right content row */}
                        <div className="min-w-0 flex-1 pt-0.5">
                          <button
                            type="button"
                            disabled={!expandable}
                            onClick={() =>
                              expandable &&
                              setExpandedIds((prev) => ({
                                ...prev,
                                [item.id]: !prev[item.id],
                              }))
                            }
                            className={`w-full text-left group ${expandable ? 'cursor-pointer' : 'cursor-default'}`}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              {expandable ? (
                                expanded ? (
                                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-slate-600 shrink-0" />
                                )
                              ) : (
                                <span className="w-3.5 shrink-0" />
                              )}

                              <span
                                className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium leading-none ${meta.tagCls}`}
                              >
                                {meta.label}
                              </span>

                              {item.nodeKey && (
                                <span className="inline-flex items-center rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 leading-none">
                                  #{item.nodeKey}
                                </span>
                              )}

                              <span
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none ${st.pill}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                                <span>{st.label}</span>
                              </span>

                              {item.badge && item.badge !== item.state && (
                                <span className="inline-flex items-center rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500 dark:text-slate-400 leading-none">
                                  {item.badge}
                                </span>
                              )}
                            </div>

                            <div className="pl-5 mt-1 text-[13.5px] font-medium text-slate-900 dark:text-slate-100 leading-snug break-words group-hover:text-brand-text transition-colors">
                              {item.title}
                            </div>
                          </button>

                          {expanded && (item.detail || item.summary) && (
                            <div className="ml-5 mt-2 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2.5 text-[12px] leading-relaxed text-slate-600 dark:text-slate-300 whitespace-pre-wrap break-all">
                              {item.detail || item.summary}
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
