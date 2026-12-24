import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download, RefreshCw, Search } from 'lucide-react';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { ErrorAlert, PermissionDeniedCard, TableRowsSkeleton } from '../components/ui/PageStates';
import { ApiError, apiClient } from '../lib/api-client';
import { ApiAuditLog, CurrentIdentity, auditActorLabel, formatLocalDateTime, hasPermission } from '../types/api';
import { PrimaryNavRoute, ToastMessage } from '../types/sentinelforge';

interface AuditLogsViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

const PAGE_SIZE = 20;

export const AuditLogsView: React.FC<AuditLogsViewProps> = ({ identity, activeRoute, onNavigate, onToast }) => {
  const [params, setParams] = useSearchParams();
  const query = params.get('q') || '';
  const requestedPage = Number(params.get('page') || '1');
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const canRead = hasPermission(identity, 'audit:read');
  const [logs, setLogs] = useState<ApiAuditLog[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!canRead) return;
    let active = true;
    setLoading(true);
    setError(null);
    setForbidden(false);
    const search = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), q: query.trim() });
    void apiClient.get<{ data: ApiAuditLog[]; total: number }>(`/api/v1/audit-logs?${search}`)
      .then((response) => {
        if (!active) return;
        setLogs(response.data);
        setTotal(response.total);
      })
      .catch((cause) => {
        if (!active) return;
        setLogs([]);
        setTotal(0);
        setForbidden(cause instanceof ApiError && cause.status === 403);
        setError(cause instanceof Error ? cause.message : '加载审计日志失败');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [canRead, page, query, refresh]);

  const setPage = (value: number) => {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value === 1) next.delete('page');
      else next.set('page', String(value));
      return next;
    });
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const search = new URLSearchParams({ q: query.trim() });
      await apiClient.download(`/api/v1/audit-logs/export?${search}`, 'secdeck-audit-logs.jsonl');
      onToast({ title: '审计日志导出成功', message: '已下载当前筛选范围的审计记录。' });
    } catch (cause) {
      onToast({ title: '导出审计日志失败', message: cause instanceof Error ? cause.message : '请稍后重试', variant: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const denied = !canRead || forbidden;
  const initialLoading = loading && logs.length === 0;
  return (
    <SystemPageContainer refreshing={loading && logs.length > 0}>
      <PageHeader
        breadcrumb={[{ label: '系统治理' }, { label: '系统审计日志' }]}
        title="系统审计日志"
        actions={
          !denied ? (
            <button
              type="button"
              onClick={handleExport}
              disabled={exporting}
              className="h-9 px-3.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <Download aria-hidden="true" className="w-3.5 h-3.5" />
              {exporting ? '导出中…' : '导出审计日志'}
            </button>
          ) : undefined
        }
      />
      {denied ? (
        <PermissionDeniedCard
          title="无审计日志查看权限"
          description="当前账号暂无审计日志查看权限，需要 audit:read 权限。"
        />
      ) : (
        <section aria-label="审计日志记录" className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full sm:w-80">
              <Search aria-hidden="true" className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input type="search" aria-label="搜索审计日志" maxLength={200} value={query}
                onChange={(event) => {
                  const value = event.target.value;
                  setParams((previous) => {
                    const next = new URLSearchParams(previous);
                    if (value) next.set('q', value);
                    else next.delete('q');
                    next.delete('page');
                    return next;
                  }, { replace: true });
                }}
                placeholder="按操作人、动作、目标或 IP 搜索"
                className="w-full h-9 pl-8 pr-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs" />
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-500">
              <span aria-live="polite">{initialLoading ? '加载中…' : `共 ${total} 条记录`}</span>
              <button type="button" disabled={loading} onClick={() => setRefresh((value) => value + 1)}
                className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer">
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>刷新</span>
              </button>
            </div>
          </div>
          {error ? (
            <div className="p-4">
              <ErrorAlert message={error} onRetry={() => setRefresh((value) => value + 1)} />
            </div>
          ) : (
            <div className="overflow-x-auto" aria-busy={loading}>
              <table className="w-full text-left text-xs">
                <caption className="sr-only">系统操作审计记录，时间使用浏览器时区</caption>
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                  <tr>{['时间', '操作主体', '动作', '源 IP', '结果'].map((label) => (
                    <th key={label} scope="col" className="py-3 px-4 whitespace-nowrap">{label}</th>
                  ))}</tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {initialLoading ? (
                    <TableRowsSkeleton rows={8} columns={5} />
                  ) : (
                    <>
                      {logs.map((log) => {
                        const timestamp = log.createdAt || log.timestamp;
                        const outcome = log.status || log.outcome || '已记录';
                        const blocked = ['blocked', 'denied', '已阻断', 'error'].includes(outcome);
                        return (
                          <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                            <td className="py-3 px-4 font-mono text-slate-500 whitespace-nowrap"><time dateTime={timestamp}>{formatLocalDateTime(timestamp)}</time></td>
                            <td className="py-3 px-4 font-medium text-slate-800 dark:text-slate-100" title={log.actorId || undefined}>{auditActorLabel(log)}</td>
                            <td className="py-3 px-4 font-mono text-slate-700 dark:text-slate-300">{log.action}</td>
                            <td className="py-3 px-4 font-mono text-slate-500 whitespace-nowrap">{log.sourceIp || log.ip || '—'}</td>
                            <td className={`py-3 px-4 whitespace-nowrap ${blocked ? 'text-rose-600' : 'text-slate-500'}`}>{outcome}</td>
                          </tr>
                        );
                      })}
                      {logs.length === 0 && (
                        <tr>
                          <td colSpan={5} className="py-10 text-center text-slate-400">
                            暂无匹配的审计日志记录
                          </td>
                        </tr>
                      )}
                    </>
                  )}
                </tbody>
              </table>
            </div>
          )}
          {(total > PAGE_SIZE || page > 1) && (
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
              <span className="text-slate-500">第 {page} 页</span>
              <div className="flex gap-2">
                <button type="button" disabled={loading || page <= 1} onClick={() => setPage(page - 1)} className="px-3 py-1.5 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer">上一页</button>
                <button type="button" disabled={loading || page * PAGE_SIZE >= total} onClick={() => setPage(page + 1)} className="px-3 py-1.5 rounded border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer">下一页</button>
              </div>
            </div>
          )}
        </section>
      )}
    </SystemPageContainer>
  );
};
