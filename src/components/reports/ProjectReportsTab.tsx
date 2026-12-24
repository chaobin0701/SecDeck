import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowRight,
  Check,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiClient, ApiError } from '../../lib/api-client';
import { runOptimistic } from '../../lib/optimistic';
import {
  ApiProjectReport,
  ApiProjectReportDetail,
  ApiReportTemplate,
  formatRelativeTime,
} from '../../types/api';
import {
  ProjectVulnerabilityItem,
  ToastMessage,
  VulnerabilitySeverity,
} from '../../types/sentinelforge';
import { ConfirmModal, Modal } from '../ui/Modal';

export interface ProjectReportsTabProps {
  projectId: string;
  projectName: string;
  vulns: ProjectVulnerabilityItem[];
  canExport: boolean;
  onQuickExportDefault?: () => void;
  onOpenReport: (reportId: string, initialPrompt?: string) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
  onCountChange?: (count: number) => void;
}

const SEV_DOT: Record<VulnerabilitySeverity, string> = {
  critical: 'bg-rose-600',
  high: 'bg-orange-500',
  medium: 'bg-amber-500',
  low: 'bg-sky-500',
  info: 'bg-slate-400',
};

const SEV_LABEL: Record<VulnerabilitySeverity, string> = {
  critical: '严重',
  high: '高危',
  medium: '中危',
  low: '低危',
  info: '信息',
};

const EXCLUDED_BY_DEFAULT_STATUSES = new Set(['false_positive', 'duplicate', 'ignored']);

function defaultSelectedFindingIds(vulns: ProjectVulnerabilityItem[]): string[] {
  const confirmed = vulns.filter((v) => v.status === 'confirmed');
  if (confirmed.length > 0) return confirmed.map((v) => v.id);
  return vulns
    .filter((v) => !EXCLUDED_BY_DEFAULT_STATUSES.has(v.status))
    .map((v) => v.id);
}

export const ProjectReportsTab: React.FC<ProjectReportsTabProps> = ({
  projectId,
  projectName,
  vulns,
  canExport,
  onQuickExportDefault,
  onOpenReport,
  onToast,
  onCountChange,
}) => {
  const [reports, setReports] = useState<ApiProjectReport[]>([]);
  const [templates, setTemplates] = useState<ApiReportTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusTab, setStatusTab] = useState<'active' | 'archived'>('active');

  // Archive / delete confirmation state
  const [pendingArchiveReport, setPendingArchiveReport] = useState<ApiProjectReport | null>(null);
  const [archivingReport, setArchivingReport] = useState(false);
  const [pendingDeleteReport, setPendingDeleteReport] = useState<ApiProjectReport | null>(null);
  const [deletingReport, setDeletingReport] = useState(false);

  // Smart Generate Report Modal
  const [generateOpen, setGenerateOpen] = useState(false);
  const [genTitle, setGenTitle] = useState(`${projectName} 安全评估报告`);
  const [genTemplateId, setGenTemplateId] = useState('');
  const [selectedVulnIds, setSelectedVulnIds] = useState<string[]>([]);
  const [genExtraNote, setGenExtraNote] = useState('');
  const [creating, setCreating] = useState(false);

  const fetchReports = useCallback(async () => {
    setLoading(true);
    try {
      const [repRes, tplRes] = await Promise.all([
        apiClient.get<{ data: ApiProjectReport[] }>(
          `/api/v1/reports?projectId=${encodeURIComponent(projectId)}`,
        ),
        apiClient.get<{ data: ApiReportTemplate[] }>('/api/v1/report-templates'),
      ]);
      setReports(repRes.data || []);
      setTemplates(tplRes.data || []);
    } catch (err) {
      onToast({
        title: '加载项目报告失败',
        message: err instanceof ApiError ? err.message : '无法读取项目报告列表',
        variant: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [projectId, onToast]);

  useEffect(() => {
    void fetchReports();
  }, [fetchReports]);

  const activeReports = useMemo(() => reports.filter((r) => !r.archived), [reports]);
  const archivedReports = useMemo(() => reports.filter((r) => Boolean(r.archived)), [reports]);
  const visibleReports = statusTab === 'active' ? activeReports : archivedReports;

  useEffect(() => {
    onCountChange?.(activeReports.length);
  }, [activeReports.length, onCountChange]);

  const openGenerateModal = () => {
    setGenTitle(`${projectName} 渗透测试报告`);
    const preferredTpl = templates.find((t) => t.aiOptimized) || templates[0] || null;
    setGenTemplateId(preferredTpl?.id ?? '');
    setSelectedVulnIds(defaultSelectedFindingIds(vulns));
    setGenExtraNote('');
    setGenerateOpen(true);
  };

  const toggleVulnSelection = (id: string) => {
    setSelectedVulnIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSmartGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!genTitle.trim() || creating) return;
    setCreating(true);
    try {
      const created = await apiClient.post<ApiProjectReportDetail>('/api/v1/reports', {
        projectId,
        templateId: genTemplateId || null,
        title: genTitle.trim(),
      });
      setReports((prev) => [created, ...prev]);
      setGenerateOpen(false);

      const pickedVulns = vulns.filter((v) => selectedVulnIds.includes(v.id));
      const tpl = templates.find((t) => t.id === genTemplateId);
      const promptLines = [
        `请为项目「${projectName}」撰写完整的安全评估报告《${created.title}》，并调用 propose_report_update 提交初稿。`,
        tpl
          ? `请严格遵循已绑定的报告模板「${tpl.title}」的章节结构与编写规范。`
          : '请按专业渗透测试报告标准结构组织章节。',
        pickedVulns.length > 0
          ? `本次报告请纳入以下已选定的 ${pickedVulns.length} 条漏洞（不要遗漏，也不要编造未选中的漏洞，如需详情请调用 get_finding 核查完整证据与复现步骤）：\n${pickedVulns
              .map((v, i) => `${i + 1}. [${SEV_LABEL[v.severity] || v.severity}] ${v.title} (id=${v.id})`)
              .join('\n')}`
          : '当前未指定特定漏洞清单，请基于项目现有记录整理评估摘要与测试情况。',
        genExtraNote.trim() ? `补充要求：${genExtraNote.trim()}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      onOpenReport(created.id, promptLines);
    } catch (err) {
      onToast({
        title: '创建报告失败',
        message: err instanceof ApiError ? err.message : '无法进入报告工作台',
        variant: 'error',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmArchiveReport = async () => {
    if (!pendingArchiveReport || archivingReport) return;
    const target = pendingArchiveReport;
    const nextArchived = !target.archived;
    setArchivingReport(true);
    await runOptimistic({
      snapshot: () => reports,
      apply: () => {
        setReports((prev) =>
          prev.map((r) => (r.id === target.id ? { ...r, archived: nextArchived } : r)),
        );
        setPendingArchiveReport(null);
      },
      request: () =>
        apiClient.patch<ApiProjectReport>(`/api/v1/reports/${encodeURIComponent(target.id)}`, {
          archived: nextArchived,
        }),
      onSuccess: (updated) => {
        setReports((prev) => prev.map((r) => (r.id === target.id ? { ...r, ...updated } : r)));
        onToast({
          title: nextArchived ? '报告已归档' : '报告已恢复',
          message: `「${target.title}」已移至${nextArchived ? '已归档' : '活跃'}列表。`,
          variant: 'success',
        });
      },
      rollback: (prev) => setReports(prev),
      onError: (err) => {
        onToast({
          title: '操作失败',
          message: err instanceof ApiError ? err.message : '无法更新报告归档状态',
          variant: 'error',
        });
      },
    });
    setArchivingReport(false);
  };

  const handleConfirmDeleteReport = async () => {
    if (!pendingDeleteReport || deletingReport) return;
    const target = pendingDeleteReport;
    setDeletingReport(true);
    try {
      await apiClient.delete(`/api/v1/reports/${encodeURIComponent(target.id)}`);
      setReports((prev) => prev.filter((r) => r.id !== target.id));
      setPendingDeleteReport(null);
      onToast({ title: '报告已彻底删除', message: `「${target.title}」已永久移除。` });
    } catch (err) {
      onToast({
        title: '删除失败',
        message: err instanceof ApiError ? err.message : '无法删除报告',
        variant: 'error',
      });
    } finally {
      setDeletingReport(false);
    }
  };

  return (
    <div className="max-w-5xl space-y-4">
      {/* Clean Top Toolbar: Filter + Quick Default Export + Single Smart Generate CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5">
            <button
              type="button"
              onClick={() => setStatusTab('active')}
              className={`px-3 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                statusTab === 'active'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              活跃 ({activeReports.length})
            </button>
            <button
              type="button"
              onClick={() => setStatusTab('archived')}
              className={`px-3 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                statusTab === 'archived'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              已归档 ({archivedReports.length})
            </button>
          </div>
          <button
            type="button"
            onClick={() => void fetchReports()}
            title="刷新列表"
            className="h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center text-slate-500 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onQuickExportDefault && (
            <button
              type="button"
              onClick={onQuickExportDefault}
              className="h-8.5 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-brand hover:text-brand-text text-[12.5px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出默认报告</span>
            </button>
          )}
          {canExport && (
            <button
              type="button"
              onClick={openGenerateModal}
              className="h-8.5 px-3.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>智能生成报告</span>
            </button>
          )}
        </div>
      </div>

      {/* Report List */}
      {loading ? (
        <div className="py-14 text-center text-[13px] text-slate-400">加载项目报告中...</div>
      ) : visibleReports.length === 0 ? (
        <div className="py-14 px-6 text-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 space-y-2.5 bg-white/60 dark:bg-slate-900/40">
          <FileText className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600" />
          <div className="text-[13.5px] font-medium text-slate-600 dark:text-slate-300">
            {statusTab === 'active' ? '暂无活跃报告' : '暂无已归档报告'}
          </div>
          {statusTab === 'active' && (
            <p className="text-[12px] text-slate-400 max-w-md mx-auto">
              点击「导出默认报告」可秒级打包现有漏洞清单；点击「智能生成报告」可选择已优化模板进入独立报告工作台多轮精修与导出。
            </p>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden bg-white dark:bg-slate-900">
          {visibleReports.map((rep) => (
            <div
              key={rep.id}
              onClick={() => onOpenReport(rep.id)}
              className="px-4 py-3.5 hover:bg-slate-50/90 dark:hover:bg-slate-800/60 transition-colors flex items-center justify-between gap-4 cursor-pointer group"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-brand-text shrink-0" />
                  <span className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100 truncate group-hover:text-brand-text">
                    {rep.title}
                  </span>
                  {rep.currentVersion === 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 text-[10.5px] font-medium shrink-0">
                      待生成
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-400">
                  <span>模板：{rep.templateTitle || '标准规范'}</span>
                  <span>·</span>
                  <span>更新于 {formatRelativeTime(rep.updatedAt)}</span>
                </div>
              </div>

              <div
                className="flex items-center gap-1 shrink-0"
                onClick={(e) => e.stopPropagation()}
              >
                {canExport && (
                  <button
                    type="button"
                    onClick={() => setPendingArchiveReport(rep)}
                    title={rep.archived ? '取消归档' : '归档报告'}
                    className="h-7.5 w-7.5 rounded-lg text-slate-400 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40 inline-flex items-center justify-center transition cursor-pointer"
                  >
                    {rep.archived ? (
                      <RotateCcw className="w-3.5 h-3.5" />
                    ) : (
                      <Archive className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
                {canExport && rep.archived && (
                  <button
                    type="button"
                    onClick={() => setPendingDeleteReport(rep)}
                    title="彻底删除报告"
                    className="h-7.5 w-7.5 rounded-lg text-slate-400 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center justify-center transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onOpenReport(rep.id)}
                  title="打开报告工作台"
                  className="h-7.5 w-7.5 rounded-lg text-slate-300 group-hover:text-brand-text inline-flex items-center justify-center cursor-pointer"
                >
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Smart Generate Report Setup Modal: 1. Choose Template + 2. Pick Findings */}
      <Modal
        open={generateOpen}
        onClose={() => !creating && setGenerateOpen(false)}
        title="智能生成报告"
        size="lg"
        bodyClassName="p-5"
      >
        <form onSubmit={handleSmartGenerate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                报告标题
              </label>
              <input
                type="text"
                required
                value={genTitle}
                onChange={(e) => setGenTitle(e.target.value)}
                placeholder="例如：XX 系统渗透测试报告"
                className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:border-brand"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                1. 选择报告模板
              </label>
              <select
                value={genTemplateId}
                onChange={(e) => setGenTemplateId(e.target.value)}
                className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:border-brand"
              >
                <option value="">通用标准报告结构（不绑定模板）</option>
                {templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.title}
                    {tpl.aiOptimized ? '（已 AI 优化）' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Step 2: Select Findings Scope */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                2. 勾选要纳入的漏洞范围（已选 {selectedVulnIds.length} / {vulns.length}）
              </label>
              {vulns.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSelectedVulnIds(defaultSelectedFindingIds(vulns))}
                    className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-0.5 text-slate-600 dark:text-slate-300 hover:border-brand hover:text-brand-text cursor-pointer"
                  >
                    已确认
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedVulnIds(
                        vulns
                          .filter(
                            (v) =>
                              !EXCLUDED_BY_DEFAULT_STATUSES.has(v.status) &&
                              ['critical', 'high', 'medium'].includes(v.severity),
                          )
                          .map((v) => v.id),
                      )
                    }
                    className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-0.5 text-slate-600 dark:text-slate-300 hover:border-brand hover:text-brand-text cursor-pointer"
                  >
                    仅高中危
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedVulnIds(vulns.map((v) => v.id))}
                    className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-0.5 text-slate-600 dark:text-slate-300 hover:border-brand hover:text-brand-text cursor-pointer"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedVulnIds([])}
                    className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-0.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                  >
                    清空
                  </button>
                </div>
              )}
            </div>

            {vulns.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 py-5 text-center text-[12px] text-slate-400">
                当前项目暂无漏洞记录，仍可进入工作台生成评估说明报告。
              </div>
            ) : (
              <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800 bg-slate-50/40 dark:bg-slate-900/50">
                {vulns.map((v) => {
                  const checked = selectedVulnIds.includes(v.id);
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => toggleVulnSelection(v.id)}
                      className={`w-full flex items-center justify-between gap-3 px-3 py-2 text-left transition cursor-pointer ${
                        checked
                          ? 'bg-sky-50/60 dark:bg-sky-950/30'
                          : 'hover:bg-slate-100/60 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                            checked
                              ? 'border-brand bg-brand text-white'
                              : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800'
                          }`}
                        >
                          {checked && <Check className="h-3 w-3" />}
                        </span>
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${SEV_DOT[v.severity]}`} />
                        <span className="shrink-0 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          {SEV_LABEL[v.severity]}
                        </span>
                        <span className="truncate text-[12.5px] font-medium text-slate-800 dark:text-slate-100">
                          {v.title}
                        </span>
                      </div>
                      <span className="shrink-0 text-[11px] text-slate-400">{v.status}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
              补充要求（可选）
            </label>
            <input
              type="text"
              value={genExtraNote}
              onChange={(e) => setGenExtraNote(e.target.value)}
              placeholder="例如：面向管理层精简摘要、将缺失响应头类低危合并描述..."
              className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12.5px] focus:outline-none focus:border-brand"
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <span className="text-[11.5px] text-slate-400">
              进入后将在「左侧对话 · 右侧预览」独立工作台自动起草并支持多轮微调
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={creating}
                onClick={() => setGenerateOpen(false)}
                className="h-9 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={creating || !genTitle.trim()}
                className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {creating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>{creating ? '创建中...' : '进入报告工作台'}</span>
              </button>
            </div>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(pendingArchiveReport)}
        onClose={() => !archivingReport && setPendingArchiveReport(null)}
        onConfirm={handleConfirmArchiveReport}
        busy={archivingReport}
        tone={pendingArchiveReport?.archived ? 'primary' : 'warning'}
        confirmLabel={pendingArchiveReport?.archived ? '确认恢复' : '确认归档'}
        title={pendingArchiveReport?.archived ? '恢复已归档报告' : '确认归档报告'}
        description={
          pendingArchiveReport?.archived ? (
            <>
              确定将报告「
              <strong className="text-slate-900 dark:text-white">
                {pendingArchiveReport.title}
              </strong>
              」恢复到活跃列表吗？
            </>
          ) : (
            <>
              确定归档报告「
              <strong className="text-slate-900 dark:text-white">
                {pendingArchiveReport?.title}
              </strong>
              」吗？归档后内容仍完整保留，如需彻底删除可在「已归档」列表中操作。
            </>
          )
        }
      />

      <ConfirmModal
        open={Boolean(pendingDeleteReport)}
        onClose={() => !deletingReport && setPendingDeleteReport(null)}
        onConfirm={handleConfirmDeleteReport}
        busy={deletingReport}
        title="确认彻底删除报告"
        description={
          <>
            确定永久删除已归档报告「
            <strong className="text-slate-900 dark:text-white">
              {pendingDeleteReport?.title}
            </strong>
            」及其全部内容吗？此操作不可撤销。
          </>
        }
      />
    </div>
  );
};
