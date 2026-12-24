import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Archive,
  ArrowUpRight,
  Bot,
  Eye,
  Folder,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  User,
  Wrench,
  X,
} from 'lucide-react';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { ListRowsSkeleton } from '../components/ui/PageStates';
import { ApiError, apiClient } from '../lib/api-client';
import { runOptimistic } from '../lib/optimistic';
import { mapApiSessionToItem } from '../lib/mappers';
import {
  ApiMessage,
  ApiRun,
  ApiSession,
  ApiSessionSnapshot,
  CurrentIdentity,
  EXECUTION_STATE_LABELS,
  formatShortTime,
} from '../types/api';
import {
  PrimaryNavRoute,
  ProjectRecord,
  SessionItem,
  ToastMessage,
} from '../types/sentinelforge';

interface ArchivedSessionsViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  projects: ProjectRecord[];
  onRefreshSessions: () => Promise<void>;
  onOpenDialogue: (projectName: string, sessionId: string, projectId?: string | null) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

export const ArchivedSessionsView: React.FC<ArchivedSessionsViewProps> = ({
  identity,
  activeRoute,
  onNavigate,
  projects,
  onRefreshSessions,
  onOpenDialogue,
  onToast,
}) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState<SessionItem[]>([]);
  const [total, setTotal] = useState(0);
  const pageSize = 20;
  const parsedPage = Number.parseInt(searchParams.get('page') || '1', 10);
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const query = searchParams.get('q') || '';
  const [searchInput, setSearchInput] = useState(query);
  const updateArchivedSearch = (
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
  const setPage = (next: number | ((previous: number) => number)) => {
    const value = typeof next === 'function' ? next(page) : next;
    updateArchivedSearch({ page: String(value) }, { page: '1' });
  };
  const setQuery = (value: string) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set('q', value);
        else next.delete('q');
        next.delete('page');
        return next;
      },
      { replace: true }
    );
  };
  const [loading, setLoading] = useState(true);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  // Snapshot preview modal state
  const [previewSession, setPreviewSession] = useState<SessionItem | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewMessages, setPreviewMessages] = useState<ApiMessage[]>([]);
  const [previewRuns, setPreviewRuns] = useState<ApiRun[]>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const projectMap = useMemo(() => {
    const map = new Map<string, ProjectRecord>();
    projects.forEach((p) => map.set(p.id, p));
    return map;
  }, [projects]);

  const fetchArchivedSessions = useCallback(
    async (pageNum = page, q = query) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          archived: 'true',
          page: String(pageNum),
          pageSize: String(pageSize),
        });
        if (q.trim()) {
          params.set('q', q.trim());
        }
        const res = await apiClient.get<
          { data?: ApiSession[]; total?: number; page?: number; pageSize?: number } | ApiSession[]
        >(`/api/v1/sessions?${params.toString()}`);

        const rawList = Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
        const totalCount = Array.isArray(res)
          ? rawList.length
          : typeof res?.total === 'number'
          ? res.total
          : rawList.length;

        setItems(rawList.map((s) => mapApiSessionToItem(s, projectMap)));
        setTotal(totalCount);
      } catch (err) {
        onToast({
          title: '加载已归档对话失败',
          message: err instanceof ApiError ? err.message : '请检查网络连通性与接口权限',
          variant: 'error',
        });
      } finally {
        setLoading(false);
      }
    },
    [page, query, projectMap, onToast]
  );

  useEffect(() => {
    void fetchArchivedSessions(page, query);
  }, [fetchArchivedSessions, page, query]);

  useEffect(() => {
    setSearchInput(query);
  }, [query]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(searchInput);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewSession(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleOpenPreview = async (session: SessionItem) => {
    setPreviewSession(session);
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewMessages([]);
    setPreviewRuns([]);
    try {
      const snap = await apiClient.get<ApiSessionSnapshot>(
        `/api/v1/sessions/${encodeURIComponent(session.id)}/snapshot`
      );
      setPreviewMessages(Array.isArray(snap?.messages) ? snap.messages : []);
      setPreviewRuns(Array.isArray(snap?.runs) ? snap.runs : []);
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : '读取会话记录失败');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleRestoreSession = async (session: SessionItem, openAfterRestore = false) => {
    setRestoringId(session.id);
    await runOptimistic({
      snapshot: () => ({ prevItems: items, prevTotal: total, prevPreview: previewSession }),
      apply: () => {
        setItems((prev) => prev.filter((item) => item.id !== session.id));
        setTotal((prev) => Math.max(0, prev - 1));
        if (previewSession?.id === session.id) {
          setPreviewSession(null);
        }
      },
      request: () =>
        apiClient.patch(`/api/v1/sessions/${encodeURIComponent(session.id)}`, {
          archived: false,
        }),
      onSuccess: () => {
        void onRefreshSessions().catch(() => {});
        void fetchArchivedSessions(page, query).catch(() => {});
        onToast({
          title: '已恢复对话',
          message: openAfterRestore
            ? `「${session.title}」已恢复并跳转至对话工作台。`
            : `「${session.title}」已恢复至「对话与运行」列表。`,
        });
        if (openAfterRestore) {
          onOpenDialogue(session.project, session.id, session.projectId);
        }
      },
      rollback: (prev) => {
        setItems(prev.prevItems);
        setTotal(prev.prevTotal);
        setPreviewSession(prev.prevPreview);
      },
      onError: (err) => {
        onToast({
          title: '恢复对话失败',
          message: err instanceof ApiError ? err.message : '操作请求失败，请稍后重试',
          variant: 'error',
        });
      },
    });
    setRestoringId(null);
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);

  return (
    <SystemPageContainer refreshing={loading && items.length > 0}>
      <PageHeader
        breadcrumb={[{ label: '系统治理' }, { label: '已归档对话' }]}
        title="已归档对话"
        badge={
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/60 border border-sky-200/80 dark:border-sky-800 text-brand-text dark:text-sky-300 font-mono text-[11px] font-semibold">
            {total} 条记录
          </span>
        }
        actions={
          <button
            type="button"
            onClick={() => void fetchArchivedSessions(page, query)}
            disabled={loading}
            className="h-9 px-3.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-[12px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-slate-500 ${loading ? 'animate-spin' : ''}`} />
            <span>刷新列表</span>
          </button>
        }
      />

        {/* Search Bar */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-2.5 flex items-center gap-2.5 shadow-2xs">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="按会话标题关键字检索已归档对话..."
              className="w-full h-9 pl-9 pr-8 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:border-brand"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Archived Sessions List */}
        {loading && items.length === 0 ? (
          <ListRowsSkeleton rows={5} />
        ) : (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 shadow-2xs overflow-hidden">
          {items.length === 0 ? (
            <div className="py-14 px-4 text-center space-y-2">
              <Archive className="w-9 h-9 text-slate-300 dark:text-slate-600 mx-auto" />
              <div className="text-[14px] font-semibold text-slate-700 dark:text-slate-200">
                {query.trim() ? `未找到匹配 "${query.trim()}" 的已归档对话` : '暂无已归档对话'}
              </div>
              <p className="text-[12px] text-slate-400">
                归档的对话会显示在这里。
              </p>
            </div>
          ) : (
            items.map((session) => {
              const isRestoring = restoringId === session.id;
              return (
                <div
                  key={session.id}
                  className="px-4 py-3.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <Archive className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <button
                        type="button"
                        onClick={() => void handleOpenPreview(session)}
                        className="font-display font-bold text-[14px] text-slate-900 dark:text-white hover:text-brand-text dark:hover:text-sky-400 transition-colors truncate text-left cursor-pointer"
                      >
                        {session.title}
                      </button>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 shrink-0">
                        <Folder className="w-3 h-3 text-brand-text" />
                        <span>{session.projectId ? session.project : '独立自由对话'}</span>
                      </span>
                      <span className="inline-flex items-center px-2 py-0.5 rounded bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 font-mono text-[10.5px] font-semibold shrink-0">
                        {EXECUTION_STATE_LABELS[session.status] || session.statusLabel}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-slate-500 dark:text-slate-400">
                      <span className="truncate max-w-xl">{session.subtitle}</span>
                      {session.model && (
                        <span className="font-mono text-[11px] text-slate-400 shrink-0">
                          模型: {session.model}
                        </span>
                      )}
                      <span className="font-mono text-[11px] text-slate-400 shrink-0">
                        归档/更新: {session.updatedAt ? formatShortTime(session.updatedAt) : session.timeLabel}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleOpenPreview(session)}
                      className="h-8 px-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[12px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5 text-slate-400" />
                      <span>查看记录</span>
                    </button>
                    <button
                      type="button"
                      disabled={isRestoring}
                      onClick={() => void handleRestoreSession(session, false)}
                      className="h-8 px-3 rounded-lg bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-800 hover:bg-sky-50 dark:hover:bg-sky-950/50 disabled:opacity-50 text-[12px] font-semibold text-brand-text dark:text-sky-300 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {isRestoring ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="w-3.5 h-3.5" />
                      )}
                      <span>取消归档</span>
                    </button>
                    <button
                      type="button"
                      disabled={isRestoring}
                      onClick={() => void handleRestoreSession(session, true)}
                      className="h-8 px-3 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>恢复并打开</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
        )}

        {/* Pagination */}
        {total > 0 && (
          <div className="flex items-center justify-between text-[12px] text-slate-500">
            <span>
              显示 {(safePage - 1) * pageSize + 1} - {Math.min(safePage * pageSize, total)} 条，共 {total} 条
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-8 px-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
              >
                上一页
              </button>
              <span className="px-2 font-mono">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="h-8 px-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
              >
                下一页
              </button>
            </div>
          </div>
        )}

      {/* Read-only Transcript Preview Modal */}
      {previewSession && (
        <div
          onClick={() => setPreviewSession(null)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-4xl w-full max-h-[86vh] flex flex-col overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10.5px] font-medium">
                    已归档只读快照
                  </span>
                  <h2 className="font-display font-bold text-[15px] text-slate-900 dark:text-white truncate">
                    {previewSession.title}
                  </h2>
                </div>
                <div className="text-[11.5px] text-slate-500 mt-0.5 flex items-center gap-2">
                  <span>{previewSession.projectId ? previewSession.project : '独立自由对话'}</span>
                  <span>·</span>
                  <span>共 {previewMessages.length} 条消息</span>
                  <span>·</span>
                  <span>{previewRuns.length} 次运行</span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={restoringId === previewSession.id}
                  onClick={() => void handleRestoreSession(previewSession, true)}
                  className="h-8 px-3 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>恢复并继续对话</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewSession(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-[#f8fafc] dark:bg-slate-950/60">
              {previewLoading ? (
                <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400 text-[13px]">
                  <Loader2 className="w-6 h-6 animate-spin text-brand-text" />
                  <span>正在加载历史对话快照...</span>
                </div>
              ) : previewError ? (
                <div className="py-10 text-center text-rose-600 text-[13px]">{previewError}</div>
              ) : previewMessages.length === 0 ? (
                <div className="py-12 text-center space-y-1.5 text-slate-400">
                  <MessageSquare className="w-8 h-8 mx-auto text-slate-300" />
                  <div className="text-[13px]">暂无历史消息</div>
                </div>
              ) : (
                previewMessages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const isTool = msg.role === 'tool';
                  return (
                    <div
                      key={msg.id}
                      className={`rounded-xl border p-3.5 ${
                        isUser
                          ? 'bg-sky-50/70 dark:bg-sky-950/30 border-sky-200/80 dark:border-sky-800/50'
                          : isTool
                          ? 'bg-slate-100/80 dark:bg-slate-900 border-slate-200 dark:border-slate-800 font-mono text-[12px]'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2 text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                          {isUser ? (
                            <>
                              <User className="w-3.5 h-3.5 text-brand-text" />
                              <span>安全评估员</span>
                            </>
                          ) : isTool ? (
                            <>
                              <Wrench className="w-3.5 h-3.5 text-amber-600" />
                              <span>工具返回 {msg.toolName ? `· ${msg.toolName}` : ''}</span>
                            </>
                          ) : (
                            <>
                              <Bot className="w-3.5 h-3.5 text-brand-text" />
                              <span>SecDeck Agent</span>
                            </>
                          )}
                        </span>
                        <span className="font-mono">{formatShortTime(msg.createdAt)}</span>
                      </div>

                      {isTool ? (
                        <pre className="whitespace-pre-wrap break-all text-slate-700 dark:text-slate-300 text-[11.5px] leading-relaxed">
                          {msg.content}
                        </pre>
                      ) : (
                        <div className="text-[13px] text-slate-800 dark:text-slate-200 leading-relaxed">
                          <MarkdownRenderer content={msg.content || ''} />
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </SystemPageContainer>
  );
};
