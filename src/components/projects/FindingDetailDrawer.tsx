import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  GitBranch,
  Loader2,
  PanelLeft,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { apiClient, ApiError } from '../../lib/api-client';
import { runOptimistic } from '../../lib/optimistic';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { ProjectGraphCanvas } from '../ProjectGraphCanvas';
import { SideQuestionPanel } from '../dialogue/SideQuestionPanel';
import {
  ApiFindingLineage,
  ApiFindingRetest,
} from '../../types/api';
import {
  ProjectFactEdgeItem,
  ProjectFactItem,
  ProjectVulnerabilityItem,
  ToastMessage,
  VulnerabilityStatus,
} from '../../types/sentinelforge';

export interface FindingDetailContentProps {
  findingId: string;
  initialFinding?: ProjectVulnerabilityItem | null;
  projectId: string;
  projectName?: string;
  canWrite: boolean;
  variant: 'page' | 'drawer';
  onBack?: () => void;
  onBackToProject?: () => void;
  onOpenMobileProjects?: () => void;
  navIndex?: number;
  navTotal?: number;
  onPrev?: () => void;
  onNext?: () => void;
  onClose?: () => void;
  onOpenFullPage?: () => void;
  onUpdated: (updated: ProjectVulnerabilityItem) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

interface FindingDetailDrawerProps {
  open: boolean;
  finding: ProjectVulnerabilityItem | null;
  projectId: string;
  canWrite: boolean;
  onClose: () => void;
  onOpenFullPage?: (projectId: string, findingId: string) => void;
  onUpdated: (updated: ProjectVulnerabilityItem) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

export const FINDING_STATUS_META: Record<
  VulnerabilityStatus,
  { label: string; badgeClass: string }
> = {
  open: { label: '待处理', badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700' },
  pending: { label: '待研判', badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700' },
  in_progress: { label: '验证中', badgeClass: 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800' },
  confirmed: { label: '已确认', badgeClass: 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800' },
  resolved: { label: '已解决', badgeClass: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' },
  fixed: { label: '已修复', badgeClass: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' },
  false_positive: { label: '误报', badgeClass: 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800' },
  ignored: { label: '已忽略', badgeClass: 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700' },
  duplicate: { label: '重复', badgeClass: 'bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800' },
  risk_accepted: { label: '风险接受', badgeClass: 'bg-orange-50 dark:bg-orange-950/50 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800' },
};

const ALL_LIFECYCLE_STATUSES: VulnerabilityStatus[] = [
  'pending',
  'in_progress',
  'confirmed',
  'resolved',
  'fixed',
  'false_positive',
  'ignored',
  'duplicate',
  'risk_accepted',
];

/**
 * Legacy plain-text evidence compatibility:
 * - If text already contains Markdown headings or fenced code blocks, pass through untouched.
 * - Otherwise, promote standalone lines like `【1. ...】` or `[1. ...]` into `### 1. ...` headings
 *   with surrounding blank lines for readable visual separation.
 */
function formatEvidenceMarkdown(raw: string): string {
  const text = raw.replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  if (/^#{1,4}\s/m.test(text) || /^```/m.test(text)) {
    return text;
  }
  return text
    .replace(/^[ \t]*(?:【([^】\n]{1,120})】|\[(\d+[.、)）]?[^\]\n]{1,120})\])[ \t]*$/gm, (_, zh, en) => {
      const heading = (zh || en || '').trim();
      return `\n### ${heading}\n`;
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const VERDICT_META: Record<ApiFindingRetest['verdict'], { label: string; cls: string }> = {
  pending: { label: '待结论', cls: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300' },
  reproduced: { label: '仍可复现', cls: 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300' },
  fixed: { label: '已验证修复', cls: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300' },
  inconclusive: { label: '无法确定', cls: 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300' },
};

function parseReproductionSteps(raw?: string | null): string[] {
  if (!raw || !raw.trim()) return [];
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const steps: string[] = [];
  for (const line of lines) {
    const match = line.match(/^(?:步骤\s*\d+[:：.\s]*|\d+[.)、]\s*|[-*]\s+)(.+)$/);
    if (match) {
      steps.push(match[1].trim());
    } else if (steps.length > 0) {
      steps[steps.length - 1] += `\n${line}`;
    } else {
      steps.push(line);
    }
  }
  return steps;
}

export const FindingDetailContent: React.FC<FindingDetailContentProps> = ({
  findingId,
  initialFinding,
  projectId,
  projectName,
  canWrite,
  variant,
  onBack,
  onBackToProject,
  onOpenMobileProjects,
  navIndex,
  navTotal,
  onPrev,
  onNext,
  onClose,
  onOpenFullPage,
  onUpdated,
  onToast,
}) => {
  const [activeTab, setActiveTab] = useState<'overview' | 'report' | 'retests' | 'lineage'>('overview');
  const [detail, setDetail] = useState<ProjectVulnerabilityItem | null>(initialFinding ?? null);
  const [retests, setRetests] = useState<ApiFindingRetest[]>([]);
  const [lineage, setLineage] = useState<ApiFindingLineage | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [status, setStatus] = useState<VulnerabilityStatus>(initialFinding?.status ?? 'pending');
  const [remark, setRemark] = useState(initialFinding?.remark ?? '');
  const [reportMarkdown, setReportMarkdown] = useState(initialFinding?.report_markdown ?? '');
  const [reportPreview, setReportPreview] = useState(false);
  const [saving, setSaving] = useState(false);

  // New retest form
  const [newRetestVerdict, setNewRetestVerdict] = useState<ApiFindingRetest['verdict']>('pending');
  const [newRetestNotes, setNewRetestNotes] = useState('');
  const [newRetestEvidence, setNewRetestEvidence] = useState('');
  const [creatingRetest, setCreatingRetest] = useState(false);

  // Entity AI chat panel (docked side-by-side in page mode; floating card in drawer mode)
  const [chatOpen, setChatOpen] = useState(false);
  const [lineageViewMode, setLineageViewMode] = useState<'graph' | 'list'>('graph');

  const loadFullDetail = useCallback(
    async (targetId: string) => {
      if (!targetId) return;
      setLoading(true);
      setLoadError(null);
      try {
        const [detailRes, lineageRes] = await Promise.all([
          apiClient.get<{ finding: ProjectVulnerabilityItem; retests: ApiFindingRetest[] }>(
            `/api/v1/findings/${encodeURIComponent(targetId)}`,
          ),
          apiClient
            .get<ApiFindingLineage>(`/api/v1/findings/${encodeURIComponent(targetId)}/lineage`)
            .catch(() => null),
        ]);
        const f = detailRes.finding;
        setDetail(f);
        setRetests(detailRes.retests ?? []);
        setStatus(f.status);
        setRemark(f.remark ?? '');
        setReportMarkdown(f.report_markdown ?? '');
        setLineage(lineageRes);
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : '加载漏洞详情失败';
        setLoadError(msg);
        onToast({ variant: 'error', title: '加载失败', message: msg });
      } finally {
        setLoading(false);
      }
    },
    [onToast],
  );

  // Close floating AI chat when switching findings inside drawer mode; keep docked AI chat open in page mode
  useEffect(() => {
    if (variant === 'drawer') {
      setChatOpen(false);
    }
  }, [variant, findingId]);

  useEffect(() => {
    if (!findingId) return;
    if (initialFinding && initialFinding.id === findingId) {
      setDetail(initialFinding);
      setStatus(initialFinding.status);
      setRemark(initialFinding.remark ?? '');
      setReportMarkdown(initialFinding.report_markdown ?? '');
    } else {
      setDetail((prev) => (prev?.id === findingId ? prev : null));
    }
    setActiveTab('overview');
    setRetests([]);
    setLineage(null);
    void loadFullDetail(findingId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findingId, loadFullDetail]);

  const reproSteps = useMemo(
    () => parseReproductionSteps(detail?.reproduction_steps),
    [detail?.reproduction_steps],
  );

  const isReportDirty = useMemo(() => {
    if (!detail) return false;
    const ev = detail.evidence_version ?? 1;
    const repEv = detail.report_evidence_version ?? 0;
    return Boolean(detail.report_markdown && ev > repEv);
  }, [detail]);

  const handleSaveLifecycle = async () => {
    if (!detail?.id || !canWrite || saving) return;
    const prevDetail = detail;
    const optimisticDetail: ProjectVulnerabilityItem = {
      ...detail,
      status,
      remark,
    };
    setSaving(true);
    await runOptimistic({
      snapshot: () => prevDetail,
      apply: () => {
        setDetail(optimisticDetail);
        onUpdated(optimisticDetail);
      },
      request: async () => {
        const res = await apiClient.patch<
          { finding?: ProjectVulnerabilityItem; reportOutdated?: boolean } | ProjectVulnerabilityItem
        >(`/api/v1/findings/${encodeURIComponent(detail.id)}`, { status, remark });
        return 'finding' in res && res.finding ? res.finding : (res as ProjectVulnerabilityItem);
      },
      onSuccess: (updated) => {
        setDetail(updated);
        setStatus(updated.status);
        setRemark(updated.remark ?? '');
        onUpdated(updated);
        onToast({ variant: 'success', title: '已保存', message: '漏洞状态与备注已更新。' });
      },
      rollback: (prev) => {
        setDetail(prev);
        onUpdated(prev);
      },
      onError: (err) => {
        const msg = err instanceof ApiError ? err.message : '保存失败';
        onToast({ variant: 'error', title: '保存失败', message: msg });
      },
    });
    setSaving(false);
  };

  const handleSaveReport = async () => {
    if (!detail?.id || !canWrite || saving) return;
    setSaving(true);
    try {
      const res = await apiClient.patch<
        { finding?: ProjectVulnerabilityItem; reportOutdated?: boolean } | ProjectVulnerabilityItem
      >(`/api/v1/findings/${encodeURIComponent(detail.id)}`, {
        report_markdown: reportMarkdown,
        syncReportEvidenceVersion: true,
      });
      const updated = 'finding' in res && res.finding ? res.finding : (res as ProjectVulnerabilityItem);
      setDetail(updated);
      setReportMarkdown(updated.report_markdown ?? '');
      onUpdated(updated);
      onToast({ variant: 'success', title: '单漏洞报告已保存', message: '已与当前证据版本对齐。' });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '保存失败';
      onToast({ variant: 'error', title: '保存失败', message: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateRetest = async () => {
    if (!detail || !canWrite || creatingRetest) return;
    setCreatingRetest(true);
    try {
      const created = await apiClient.post<ApiFindingRetest>(
        `/api/v1/findings/${encodeURIComponent(detail.id)}/retests`,
        {
          notes: [
            newRetestNotes.trim(),
            newRetestEvidence.trim() ? `证据：\n${newRetestEvidence.trim()}` : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
          launchAgent: false,
        },
      );
      if (newRetestVerdict !== 'pending') {
        await apiClient.patch(
          `/api/v1/findings/${encodeURIComponent(detail.id)}/retests/${encodeURIComponent(created.id)}`,
          { verdict: newRetestVerdict },
        );
      }
      setNewRetestNotes('');
      setNewRetestEvidence('');
      await loadFullDetail(detail.id);
      onToast({ variant: 'success', title: '复测记录已创建', message: '已同步记录复测结论。' });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '创建复测失败';
      onToast({ variant: 'error', title: '创建失败', message: msg });
    } finally {
      setCreatingRetest(false);
    }
  };

  const handleUpdateRetestVerdict = async (
    retestId: string,
    verdict: ApiFindingRetest['verdict'],
  ) => {
    if (!detail || !canWrite) return;
    const targetId = detail.id;
    await runOptimistic({
      snapshot: () => retests,
      apply: () => {
        setRetests((prev) => prev.map((r) => (r.id === retestId ? { ...r, verdict } : r)));
      },
      request: () =>
        apiClient.patch<ApiFindingRetest>(
          `/api/v1/findings/${encodeURIComponent(targetId)}/retests/${encodeURIComponent(retestId)}`,
          { verdict },
        ),
      onSuccess: (updated) => {
        setRetests((prev) => prev.map((r) => (r.id === retestId ? updated : r)));
        void loadFullDetail(targetId).catch(() => {});
        onToast({
          variant: 'success',
          title: '复测结论已更新',
          message: `已标记为「${VERDICT_META[verdict].label}」`,
        });
      },
      rollback: (prevRetests) => {
        setRetests(prevRetests);
      },
      onError: (err) => {
        const msg = err instanceof ApiError ? err.message : '更新复测失败';
        onToast({ variant: 'error', title: '更新失败', message: msg });
      },
    });
  };

  const lineageGraphData = useMemo(() => {
    if (!detail || !lineage || lineage.nodes.length === 0) {
      return { facts: [] as ProjectFactItem[], edges: [] as ProjectFactEdgeItem[] };
    }
    const anchorId = detail.node_id || lineage.nodes[0]?.id;
    const mappedFacts: ProjectFactItem[] = lineage.nodes.map((n) => ({
      ...(n as unknown as ProjectFactItem),
      related_vulnerability_id:
        n.related_vulnerability_id || (n.id === anchorId ? detail.id : null),
    }));
    const mappedEdges: ProjectFactEdgeItem[] = lineage.edges.map((e) => ({
      ...(e as unknown as ProjectFactEdgeItem),
    }));
    return { facts: mappedFacts, edges: mappedEdges };
  }, [detail, lineage]);

  const mainPane = !detail ? (
    <div className="flex flex-1 flex-col bg-white dark:bg-slate-900">
      {variant === 'page' && onBack && (
        <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-800 px-5 py-2.5 shrink-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回漏洞列表</span>
          </button>
        </div>
      )}
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        {loading ? (
          <>
            <Loader2 className="h-6 w-6 animate-spin text-brand" />
            <div className="text-[13px] text-slate-500 dark:text-slate-400">正在加载漏洞详情...</div>
          </>
        ) : (
          <>
            <ShieldAlert className="h-8 w-8 text-slate-300 dark:text-slate-600" />
            <div className="text-[14px] font-medium text-slate-700 dark:text-slate-200">
              {loadError || '未找到该漏洞记录'}
            </div>
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>返回漏洞列表</span>
              </button>
            )}
          </>
        )}
      </div>
    </div>
  ) : (
    <div className="flex flex-1 min-w-0 flex-col overflow-hidden bg-white dark:bg-slate-900">
      {variant === 'page' ? (
        /* Page Mode: Ultra-compact 2-tier header + sub-tabs */
        <div className="shrink-0 border-b border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
          {/* Tier 1: Breadcrumb + Pager + AI 追问 (44px) */}
          <div className="flex items-center justify-between gap-2 px-4 sm:px-6 h-11 border-b border-slate-100 dark:border-slate-800/80">
            <div className="flex items-center gap-1.5 min-w-0">
              {onOpenMobileProjects && (
                <button
                  type="button"
                  onClick={onOpenMobileProjects}
                  aria-label="项目列表"
                  className="md:hidden h-7.5 w-7.5 shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer"
                >
                  <PanelLeft className="h-3.5 w-3.5" />
                </button>
              )}
              {onBack && (
                <button
                  type="button"
                  onClick={onBack}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition cursor-pointer shrink-0"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>漏洞列表</span>
                </button>
              )}
              {projectName && (
                <>
                  <span className="text-slate-300 dark:text-slate-700 shrink-0">/</span>
                  <button
                    type="button"
                    onClick={onBackToProject ?? onBack}
                    title={`返回项目「${projectName}」`}
                    className="truncate max-w-[200px] sm:max-w-[280px] rounded-md px-1.5 py-0.5 text-[12.5px] font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200 transition cursor-pointer"
                  >
                    {projectName}
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {typeof navTotal === 'number' &&
                navTotal > 1 &&
                typeof navIndex === 'number' &&
                navIndex >= 0 && (
                  <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 p-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                    <button
                      type="button"
                      disabled={!onPrev}
                      onClick={onPrev}
                      title="上一条漏洞"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="px-1.5 font-mono text-[11px] tabular-nums">
                      {navIndex + 1}/{navTotal}
                    </span>
                    <button
                      type="button"
                      disabled={!onNext}
                      onClick={onNext}
                      title="下一条漏洞"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              <button
                type="button"
                onClick={() => setChatOpen((prev) => !prev)}
                className={`inline-flex h-7.5 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition cursor-pointer ${
                  chatOpen
                    ? 'border-brand bg-brand text-white hover:bg-brand-hover'
                    : 'border-brand/30 bg-brand-soft text-brand-text hover:bg-brand/15'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>AI 追问</span>
              </button>
            </div>
          </div>

          {/* Tier 2: Inline Badges + Title + Target */}
          <div className="px-4 sm:px-6 pt-2.5 pb-1.5 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 text-[10.5px] font-semibold uppercase text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 shrink-0">
                <ShieldAlert className="h-3 w-3" />
                {detail.severity}
              </span>
              <span
                className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10.5px] font-medium shrink-0 ${
                  FINDING_STATUS_META[detail.status]?.badgeClass ?? 'bg-slate-100 text-slate-700'
                }`}
              >
                {FINDING_STATUS_META[detail.status]?.label ?? detail.status}
              </span>
              <h3 className="text-[15px] font-semibold leading-snug text-slate-900 dark:text-slate-100 min-w-0">
                {detail.title}
              </h3>
            </div>
            {(detail.target || detail.type) && (
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-400 dark:text-slate-500">
                {detail.target && (
                  <span className="truncate font-mono text-slate-500 dark:text-slate-400">
                    {detail.target}
                  </span>
                )}
                {detail.type && (
                  <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.2 text-[10.5px] text-slate-500 dark:text-slate-400 shrink-0">
                    {detail.type}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Sub-tabs (compact 36px) */}
          <div className="flex items-center gap-1 px-4 sm:px-6 overflow-x-auto">
            {[
              { id: 'overview' as const, label: '概览与复现', icon: ShieldAlert },
              { id: 'report' as const, label: '单漏洞报告', icon: FileText, warn: isReportDirty },
              { id: 'retests' as const, label: `复测记录 (${retests.length})`, icon: RefreshCw },
              {
                id: 'lineage' as const,
                label: `发现路径 (${lineage?.nodes.length ?? 0})`,
                icon: GitBranch,
              },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12px] font-medium whitespace-nowrap transition cursor-pointer ${
                    active
                      ? 'border-brand text-brand-text'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                  {tab.warn && (
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title="证据已更新，报告待同步" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        /* Drawer Mode Header + Sub-tabs */
        <>
          <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 dark:border-slate-800 px-4 sm:px-6 py-3.5 shrink-0 bg-white dark:bg-slate-900">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 dark:bg-rose-950/60 px-2.5 py-0.5 text-[11px] font-semibold uppercase text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                  <ShieldAlert className="h-3 w-3" />
                  {detail.severity}
                </span>
                <span
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    FINDING_STATUS_META[detail.status]?.badgeClass ?? 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {FINDING_STATUS_META[detail.status]?.label ?? detail.status}
                </span>
                {detail.type && (
                  <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                    {detail.type}
                  </span>
                )}
              </div>
              <h3 className="mt-2 text-[15.5px] font-semibold leading-snug text-slate-900 dark:text-slate-100">
                {detail.title}
              </h3>
              {detail.target && (
                <p className="mt-1 truncate font-mono text-[12px] text-slate-500 dark:text-slate-400">
                  {detail.target}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {onOpenFullPage && (
                <button
                  type="button"
                  onClick={onOpenFullPage}
                  title="在独立详情页打开"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-[12px] font-medium text-slate-600 dark:text-slate-300 transition hover:border-brand/60 hover:text-brand-text cursor-pointer"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">详情页</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setChatOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-brand/30 bg-brand-soft px-3 py-1.5 text-[12px] font-medium text-brand-text transition hover:bg-brand/15 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>AI 追问</span>
              </button>
              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 border-b border-slate-200/80 dark:border-slate-800 px-4 sm:px-6 bg-slate-50/50 dark:bg-slate-900/80 shrink-0 overflow-x-auto">
            {[
              { id: 'overview' as const, label: '概览与复现', icon: ShieldAlert },
              { id: 'report' as const, label: '单漏洞报告', icon: FileText, warn: isReportDirty },
              { id: 'retests' as const, label: `复测记录 (${retests.length})`, icon: RefreshCw },
              {
                id: 'lineage' as const,
                label: `发现路径 (${lineage?.nodes.length ?? 0})`,
                icon: GitBranch,
              },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[12.5px] font-medium whitespace-nowrap transition cursor-pointer ${
                    active
                      ? 'border-brand text-brand-text'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                  {tab.warn && (
                    <span className="h-2 w-2 rounded-full bg-amber-500" title="证据已更新，报告待同步" />
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 bg-white dark:bg-slate-900">
        <div className={variant === 'page' ? 'max-w-5xl space-y-4' : 'space-y-4'}>
          {loading && (
            <div className="flex items-center gap-2 text-[12px] text-slate-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在同步最新详情...
            </div>
          )}

          {activeTab === 'overview' && (
            <div className="space-y-4">
              {/* Compact Inline Lifecycle Status & Remark Bar */}
              <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[12px] font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      处置状态
                    </span>
                    <select
                      value={status}
                      disabled={!canWrite}
                      onChange={(e) => setStatus(e.target.value as VulnerabilityStatus)}
                      className="h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-[12px] text-slate-900 dark:text-slate-100 outline-none focus:border-brand"
                    >
                      {ALL_LIFECYCLE_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {FINDING_STATUS_META[st].label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    type="text"
                    value={remark}
                    disabled={!canWrite}
                    onChange={(e) => setRemark(e.target.value)}
                    placeholder="人工研判备注（排期、对接人、缓解措施或误报说明，不污染报告正文）..."
                    className="h-8 flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-[12px] text-slate-900 dark:text-slate-100 outline-none focus:border-brand placeholder:text-slate-400"
                  />
                  {canWrite && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveLifecycle()}
                      className="h-8 shrink-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-brand px-3 text-[12px] font-medium text-white transition hover:bg-brand-hover disabled:opacity-50 cursor-pointer"
                    >
                      {saving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      <span>保存</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Description */}
              {detail.description && (
                <div className="space-y-2">
                  <div className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">
                    漏洞描述
                  </div>
                  <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 p-4 text-[13px] leading-relaxed text-slate-800 dark:text-slate-200">
                    <MarkdownRenderer content={detail.description} />
                  </div>
                </div>
              )}

              {/* Structured Reproduction Steps */}
              {reproSteps.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">
                    结构化复现步骤 ({reproSteps.length})
                  </div>
                  <div className="space-y-2">
                    {reproSteps.map((step, idx) => (
                      <div
                        key={idx}
                        className="flex gap-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 p-3.5"
                      >
                        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[11.5px] font-semibold text-brand-text">
                          {idx + 1}
                        </div>
                        <div className="min-w-0 flex-1 whitespace-pre-wrap text-[12.5px] leading-relaxed text-slate-800 dark:text-slate-200">
                          {step}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Evidence */}
              {detail.evidence && (
                <div className="space-y-2">
                  <div className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">
                    验证证据 (v{detail.evidence_version ?? 1})
                  </div>
                  <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 p-4 text-[12.5px] text-slate-800 dark:text-slate-200">
                    <MarkdownRenderer content={formatEvidenceMarkdown(detail.evidence)} />
                  </div>
                </div>
              )}

              {/* Recommendation */}
              {detail.recommendation && (
                <div className="space-y-2">
                  <div className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">
                    修复建议
                  </div>
                  <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 p-4 text-[12.5px] text-slate-800 dark:text-slate-200">
                    <MarkdownRenderer content={detail.recommendation} />
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'report' && (
            <div className="space-y-3">
              {isReportDirty && (
                <div className="flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 px-3.5 py-2.5 text-[12px] text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                  <span>
                    漏洞证据已更新至 v{detail.evidence_version}（当前报告基于 v
                    {detail.report_evidence_version ?? 0}），建议核对并重新保存单漏洞报告。
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5">
                  <button
                    type="button"
                    onClick={() => setReportPreview(false)}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium cursor-pointer ${
                      !reportPreview
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    编辑 Markdown
                  </button>
                  <button
                    type="button"
                    onClick={() => setReportPreview(true)}
                    className={`rounded-md px-3 py-1 text-[12px] font-medium cursor-pointer ${
                      reportPreview
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    预览效果
                  </button>
                </div>
                {canWrite && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveReport()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-brand-hover disabled:opacity-50 cursor-pointer"
                  >
                    {saving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    保存报告
                  </button>
                )}
              </div>
              {reportPreview ? (
                <div className="min-h-[340px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 p-4 text-[13px] text-slate-800 dark:text-slate-200">
                  {reportMarkdown.trim() ? (
                    <MarkdownRenderer content={reportMarkdown} />
                  ) : (
                    <div className="py-12 text-center text-[12.5px] text-slate-400">
                      暂无单漏洞报告内容，可点击「AI 追问」让 AI 协助起草或直接编辑。
                    </div>
                  )}
                </div>
              ) : (
                <textarea
                  value={reportMarkdown}
                  disabled={!canWrite}
                  onChange={(e) => setReportMarkdown(e.target.value)}
                  rows={16}
                  placeholder="# 单漏洞技术报告&#10;&#10;## 1. 漏洞概要&#10;## 2. 复现步骤与请求包&#10;## 3. 业务影响评估&#10;## 4. 修复方案与回归验证..."
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/50 p-4 font-mono text-[12.5px] leading-relaxed text-slate-900 dark:text-slate-100 outline-none focus:border-brand focus:bg-white dark:focus:bg-slate-900"
                />
              )}
            </div>
          )}

          {activeTab === 'retests' && (
            <div className="space-y-4">
              {canWrite && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                      新增复测验证记录
                    </span>
                    <select
                      value={newRetestVerdict}
                      onChange={(e) =>
                        setNewRetestVerdict(e.target.value as ApiFindingRetest['verdict'])
                      }
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[12px] text-slate-800 dark:text-slate-200"
                    >
                      <option value="pending">待结论</option>
                      <option value="reproduced">仍可复现</option>
                      <option value="fixed">已验证修复</option>
                      <option value="inconclusive">无法确定</option>
                    </select>
                  </div>
                  <textarea
                    value={newRetestNotes}
                    onChange={(e) => setNewRetestNotes(e.target.value)}
                    rows={2}
                    placeholder="复测环境、验证过程与结论说明..."
                    className="w-full resize-none rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-[12.5px] text-slate-900 dark:text-slate-100 outline-none focus:border-brand placeholder:text-slate-400"
                  />
                  <textarea
                    value={newRetestEvidence}
                    onChange={(e) => setNewRetestEvidence(e.target.value)}
                    rows={2}
                    placeholder="可选：粘贴复测请求/响应证据片段..."
                    className="w-full resize-none rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-[12px] text-slate-900 dark:text-slate-100 outline-none focus:border-brand placeholder:text-slate-400"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={creatingRetest}
                      onClick={() => void handleCreateRetest()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-brand-hover disabled:opacity-50 cursor-pointer"
                    >
                      {creatingRetest ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" />
                      )}
                      提交复测记录
                    </button>
                  </div>
                </div>
              )}

              {retests.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 py-10 text-center text-[12.5px] text-slate-400">
                  暂无复测记录
                </div>
              ) : (
                <div className="space-y-2.5">
                  {retests.map((rt) => (
                    <div
                      key={rt.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 p-3.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                            (VERDICT_META[rt.verdict ?? 'pending'] ?? VERDICT_META.pending).cls
                          }`}
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          {(VERDICT_META[rt.verdict ?? 'pending'] ?? VERDICT_META.pending).label}
                        </span>
                        <div className="flex items-center gap-2">
                          {canWrite && (
                            <select
                              value={rt.verdict ?? 'pending'}
                              onChange={(e) =>
                                void handleUpdateRetestVerdict(
                                  rt.id,
                                  e.target.value as ApiFindingRetest['verdict'],
                                )
                              }
                              className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-[11px] text-slate-700 dark:text-slate-300"
                            >
                              <option value="pending">待结论</option>
                              <option value="reproduced">仍可复现</option>
                              <option value="fixed">已验证修复</option>
                              <option value="inconclusive">无法确定</option>
                            </select>
                          )}
                          <span className="text-[11px] text-slate-400">
                            {new Date(rt.createdAt).toLocaleString()}
                          </span>
                        </div>
                      </div>
                      {rt.notes && (
                        <p className="whitespace-pre-wrap text-[12.5px] text-slate-800 dark:text-slate-200">
                          {rt.notes}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'lineage' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12px] text-slate-500 dark:text-slate-400">
                  展示该漏洞在项目探索图谱中的上游因果溯源路径（目标 / 意图 / 线索 / 证明链）。
                </p>
                {lineage && lineage.nodes.length > 0 && (
                  <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setLineageViewMode('graph')}
                      className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                        lineageViewMode === 'graph'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs'
                          : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
                      }`}
                    >
                      链路图表
                    </button>
                    <button
                      type="button"
                      onClick={() => setLineageViewMode('list')}
                      className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                        lineageViewMode === 'list'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs'
                          : 'text-slate-500 hover:text-slate-700 dark:text-slate-400'
                      }`}
                    >
                      节点列表
                    </button>
                  </div>
                )}
              </div>
              {!lineage || lineage.nodes.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 py-12 text-center text-[12.5px] text-slate-400">
                  <GitBranch className="mx-auto mb-2 h-6 w-6 opacity-50" />
                  当前漏洞尚未关联图谱节点（可在探索过程中由 Agent 自动绑定或通过关联事实建立因果边）。
                </div>
              ) : lineageViewMode === 'graph' ? (
                <ProjectGraphCanvas
                  projectId={projectId || detail.project_id}
                  facts={lineageGraphData.facts}
                  factEdges={lineageGraphData.edges}
                  vulnerabilities={[detail]}
                  embedded
                  heightClassName={variant === 'page' ? 'h-[460px]' : 'h-[400px]'}
                  onOpenFact={() => {
                    setLineageViewMode('list');
                  }}
                  onOpenVuln={() => {
                    setActiveTab('overview');
                  }}
                  onToast={onToast}
                />
              ) : (
                <div className="space-y-2.5">
                  {lineage.nodes.map((node, i) => (
                    <div
                      key={node.id}
                      className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 p-3.5"
                    >
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-brand-soft px-1.5 py-0.5 text-[10.5px] font-semibold uppercase text-brand-text">
                          {node.node_kind || node.category}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {node.fact_key}
                        </span>
                        {i === 0 && (
                          <span className="ml-auto rounded-full bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 text-[10.5px] text-rose-700 dark:text-rose-300">
                            关联终点
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 text-[13px] font-medium text-slate-900 dark:text-slate-100">
                        {node.summary}
                      </div>
                      {node.body && (
                        <p className="mt-1 line-clamp-3 text-[12px] text-slate-600 dark:text-slate-400">
                          {node.body}
                        </p>
                      )}
                    </div>
                  ))}
                  {lineage.edges.length > 0 && (
                    <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
                      <div className="mb-1.5 text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                        因果边 ({lineage.edges.length})
                      </div>
                      <div className="space-y-1 font-mono text-[11.5px] text-slate-600 dark:text-slate-400">
                        {lineage.edges.map((e) => (
                          <div key={e.id}>
                            {e.source_fact_key}{' '}
                            <span className="text-brand-text">--[{e.edge_type}]--&gt;</span>{' '}
                            {e.target_fact_key}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (variant === 'page') {
    return (
      <div className="flex flex-1 min-h-0 overflow-hidden bg-[#f8fafc] dark:bg-slate-950">
        {mainPane}
        {detail && chatOpen && (
          <SideQuestionPanel
            open={chatOpen}
            mode="docked"
            sessionKey={`finding:${detail.id}`}
            title="漏洞 AI 追问"
            subtitle="结合当前漏洞详情与项目证据独立解答"
            contextHint={{
              badge: '漏洞',
              title: detail.title,
              subtitle: detail.target || detail.type || undefined,
              severity: detail.severity,
              status: detail.status,
            }}
            onClose={() => setChatOpen(false)}
            onToast={onToast}
          />
        )}
      </div>
    );
  }

  return (
    <>
      {mainPane}
      {detail && (
        <SideQuestionPanel
          open={chatOpen}
          mode="floating"
          sessionKey={`finding:${detail.id}`}
          title="漏洞 AI 追问"
          subtitle="结合当前漏洞详情与项目证据独立解答"
          contextHint={{
            badge: '漏洞',
            title: detail.title,
            subtitle: detail.target || detail.type || undefined,
            severity: detail.severity,
            status: detail.status,
          }}
          onClose={() => setChatOpen(false)}
          onToast={onToast}
        />
      )}
    </>
  );
};

export const FindingDetailDrawer: React.FC<FindingDetailDrawerProps> = ({
  open,
  finding,
  projectId,
  canWrite,
  onClose,
  onOpenFullPage,
  onUpdated,
  onToast,
}) => {
  if (!open || !finding) return null;

  const targetProjectId = projectId || finding.project_id;

  return (
    <div
      className="fixed inset-0 z-[60] flex justify-end bg-slate-950/40 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[740px] flex-col border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl"
      >
        <FindingDetailContent
          findingId={finding.id}
          initialFinding={finding}
          projectId={targetProjectId}
          canWrite={canWrite}
          variant="drawer"
          onClose={onClose}
          onOpenFullPage={
            onOpenFullPage && targetProjectId
              ? () => {
                  onClose();
                  onOpenFullPage(targetProjectId, finding.id);
                }
              : undefined
          }
          onUpdated={onUpdated}
          onToast={onToast}
        />
      </div>
    </div>
  );
};
