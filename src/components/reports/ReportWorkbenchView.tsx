import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  GitBranch,
  History,
  Image as ImageIcon,
  List,
  Loader2,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { apiClient, ApiError } from '../../lib/api-client';
import {
  ApiProjectReportDetail,
  ApiReportSyncDiff,
  ApiReportVersion,
  formatRelativeTime,
} from '../../types/api';
import { ToastMessage } from '../../types/sentinelforge';
import { SelectionQuoteToolbar } from '../dialogue/SelectionQuoteToolbar';
import { SideQuestionPanel, SideQuoteReference } from '../dialogue/SideQuestionPanel';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { Modal } from '../ui/Modal';

export interface ReportWorkbenchViewProps {
  reportId: string;
  projectId: string;
  projectName: string;
  canExport: boolean;
  initialPrompt?: string | null;
  onInitialPromptConsumed?: () => void;
  onBack: () => void;
  onBackToProject: () => void;
  onOpenMobileProjects?: () => void;
  projectsSidebarCollapsed?: boolean;
  onToggleProjectsSidebar?: () => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

type ExportFormat = 'docx' | 'pdf' | 'md';

const EXPORT_FIELDS_CACHE_PREFIX = 'sd_report_export_fields:';

function readRememberedExportFields(projectId: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(`${EXPORT_FIELDS_CACHE_PREFIX}${projectId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeRememberedExportFields(projectId: string, values: Record<string, string>) {
  try {
    window.localStorage.setItem(`${EXPORT_FIELDS_CACHE_PREFIX}${projectId}`, JSON.stringify(values));
  } catch {
    // ignore storage quota errors
  }
}

function extractHeadings(markdown: string): Array<{ level: number; text: string; index: number }> {
  const result: Array<{ level: number; text: string; index: number }> = [];
  let inCode = false;
  let headingIdx = 0;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('```')) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const m = line.match(/^(#{1,3})\s+(.+)$/);
    if (m) {
      result.push({
        level: m[1]!.length,
        text: m[2]!.replace(/[#*_`]/g, '').trim(),
        index: headingIdx,
      });
      headingIdx += 1;
    }
  }
  return result;
}

function extractLeftoverPlaceholders(markdown: string): string[] {
  if (!markdown.trim()) return [];
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\r\n]+`/g, ' ');
  const seen = new Set<string>();
  const matches: string[] = [];
  const regex = /\{\{[^{}\r\n]{1,60}\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stripped)) !== null) {
    const token = match[0].trim();
    if (token && !seen.has(token)) {
      seen.add(token);
      matches.push(token);
    }
  }
  return matches;
}

const SEVERITY_LABEL_ZH: Record<string, string> = {
  critical: '严重',
  high: '高危',
  medium: '中危',
  low: '低危',
  info: '信息',
};

function buildSyncDiffPrompt(diff: ApiReportSyncDiff): string {
  const lines: string[] = [
    '检测到项目在最近一次报告更新后有以下新增/变更内容，请你核查后使用局部修订（propose_report_patch）或整篇更新（propose_report_update）将关键变化增量同步到当前报告中：',
  ];
  if (diff.addedFindings.length > 0) {
    lines.push(
      `\n1. 新增漏洞（${diff.addedFindings.length} 条）：`,
      ...diff.addedFindings
        .slice(0, 12)
        .map(
          (f) =>
            `- [${SEVERITY_LABEL_ZH[f.severity.toLowerCase()] ?? f.severity}] ${f.title}（状态：${f.status}，ID：${f.id}）`,
        ),
    );
  }
  if (diff.updatedFindings.length > 0) {
    lines.push(
      `\n2. 漏洞状态/内容更新（${diff.updatedFindings.length} 条）：`,
      ...diff.updatedFindings.slice(0, 12).map((f) => {
        const transitions: string[] = [];
        if (f.prevStatus && f.prevStatus !== f.status) {
          transitions.push(`状态 ${f.prevStatus} → ${f.status}`);
        }
        if (f.prevSeverity && f.prevSeverity !== f.severity) {
          transitions.push(`等级 ${f.prevSeverity} → ${f.severity}`);
        }
        return `- ${f.title}（${transitions.join('，') || '内容已更新'}，ID：${f.id}）`;
      }),
    );
  }
  if (diff.removedFindingsCount > 0) {
    lines.push(`\n- 项目中已移除 ${diff.removedFindingsCount} 条旧漏洞记录，请核对报告正文是否需要同步剔除。`);
  }
  if (diff.addedFacts.length > 0 || diff.updatedFacts.length > 0 || diff.edgesDelta > 0) {
    lines.push(
      `\n3. 探索链路更新（新增节点 ${diff.addedFacts.length} 个、状态更新 ${diff.updatedFacts.length} 个、新增关联边 ${diff.edgesDelta} 条）：`,
      ...diff.addedFacts
        .slice(0, 8)
        .map((n) => `- [新增 ${n.nodeKind}/${n.state}] ${n.factKey}：${n.summary}`),
      ...diff.updatedFacts
        .slice(0, 6)
        .map(
          (n) =>
            `- [更新 ${n.nodeKind}] ${n.factKey}（${n.prevState ? `${n.prevState} → ` : ''}${n.state}）：${n.summary}`,
        ),
    );
  }
  if (diff.addedImages.length > 0) {
    lines.push(
      `\n4. 新增图片资产（${diff.addedImages.length} 张）：`,
      ...diff.addedImages
        .slice(0, 6)
        .map((img) => `- ${img.note || img.filename}：![${img.note || img.filename}](${img.previewUrl})`),
    );
  }
  lines.push('\n请按需调用 get_findings_batch / list_project_facts 拉取完整细节，并保持原有模板格式和其余章节完整不变。');
  return lines.join('\n');
}

export const ReportWorkbenchView: React.FC<ReportWorkbenchViewProps> = ({
  reportId,
  projectId,
  projectName,
  canExport,
  initialPrompt,
  onInitialPromptConsumed,
  onBack,
  onBackToProject,
  onOpenMobileProjects,
  projectsSidebarCollapsed,
  onToggleProjectsSidebar,
  onToast,
}) => {
  const [report, setReport] = useState<ApiProjectReportDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [previewOpen, setPreviewOpen] = useState(true);

  // History restore modal (replaces noisy v1/v2/v3 picker)
  const [historyOpen, setHistoryOpen] = useState(false);
  const [restoringVersionId, setRestoringVersionId] = useState<string | null>(null);

  // Live incremental preview state (updated via SSE while AI is writing)
  const [livePreviewMarkdown, setLivePreviewMarkdown] = useState<string | null>(null);
  const [livePreviewSummary, setLivePreviewSummary] = useState<string | null>(null);

  // TOC popover
  const [tocOpen, setTocOpen] = useState(false);
  const tocRef = useRef<HTMLDivElement | null>(null);

  // Project sync updates popover
  const [syncPopoverOpen, setSyncPopoverOpen] = useState(false);
  const syncPopoverRef = useRef<HTMLDivElement | null>(null);

  // Leftover placeholder self-check popover
  const [placeholderPopoverOpen, setPlaceholderPopoverOpen] = useState(false);
  const placeholderPopoverRef = useRef<HTMLDivElement | null>(null);

  // Online PDF preview modal
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false);
  const [pdfPreviewLoading, setPdfPreviewLoading] = useState(false);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null);
  const [pdfPreviewError, setPdfPreviewError] = useState<string | null>(null);

  // Export dropdown & inline cover fields panel (no blocking modal)
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingType, setExportingType] = useState<ExportFormat | null>(null);
  const [coverFieldValues, setCoverFieldValues] = useState<Record<string, string>>({});
  const [fieldsPanelOpen, setFieldsPanelOpen] = useState(false);
  const [fieldsHighlightMissing, setFieldsHighlightMissing] = useState(false);
  const [savingFields, setSavingFields] = useState(false);
  const [aiFillPrompt, setAiFillPrompt] = useState<string | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  // Right preview selection quote -> left AI chat (reuses main dialogue SelectionQuoteToolbar)
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const [pendingQuote, setPendingQuote] = useState<SideQuoteReference | null>(null);
  const [previewImage, setPreviewImage] = useState<{ url: string; filename: string } | null>(null);

  const closePdfPreview = useCallback(() => {
    setPdfPreviewOpen(false);
    setPdfPreviewError(null);
    setPdfPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      setPdfPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, []);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const detail = await apiClient.get<ApiProjectReportDetail>(
        `/api/v1/reports/${encodeURIComponent(reportId)}`,
      );
      setReport(detail);
      setLivePreviewMarkdown(null);
      setLivePreviewSummary(null);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '加载报告工作台失败';
      setLoadError(msg);
      onToast({ variant: 'error', title: '加载失败', message: msg });
    } finally {
      setLoading(false);
    }
  }, [reportId, onToast]);

  useEffect(() => {
    setPreviewOpen(true);
    setHistoryOpen(false);
    setTocOpen(false);
    setSyncPopoverOpen(false);
    setPlaceholderPopoverOpen(false);
    setLivePreviewMarkdown(null);
    setLivePreviewSummary(null);
    closePdfPreview();
    void loadReport();
  }, [loadReport, closePdfPreview]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [exportMenuOpen]);

  useEffect(() => {
    if (!tocOpen && !syncPopoverOpen && !placeholderPopoverOpen) return;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (tocOpen && tocRef.current && !tocRef.current.contains(target)) {
        setTocOpen(false);
      }
      if (syncPopoverOpen && syncPopoverRef.current && !syncPopoverRef.current.contains(target)) {
        setSyncPopoverOpen(false);
      }
      if (
        placeholderPopoverOpen &&
        placeholderPopoverRef.current &&
        !placeholderPopoverRef.current.contains(target)
      ) {
        setPlaceholderPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [tocOpen, syncPopoverOpen, placeholderPopoverOpen]);

  const latestVersion: ApiReportVersion | null = report?.versions?.[0] ?? null;
  const currentMarkdown = latestVersion?.markdownContent ?? '';
  const displayedMarkdown = livePreviewMarkdown ?? currentMarkdown;
  const hasContent = Boolean(displayedMarkdown.trim().length > 0);
  const canExportCurrent = Boolean(
    latestVersion && currentMarkdown.trim().length > 0 && livePreviewMarkdown === null,
  );
  const headings = useMemo(() => extractHeadings(displayedMarkdown), [displayedMarkdown]);
  const leftoverPlaceholders = useMemo(
    () => extractLeftoverPlaceholders(displayedMarkdown),
    [displayedMarkdown],
  );
  const syncDiff = report?.syncDiff;

  const versionLayout = latestVersion?.wordSnapshot
    ? latestVersion.wordSnapshot.layout
    : report?.template?.wordLayout;

  const customFieldNames = useMemo(
    () =>
      Object.entries(versionLayout?.fields ?? {})
        .filter(([, source]) => source === 'custom')
        .map(([name]) => name),
    [versionLayout],
  );

  // Sync inline cover field values whenever report/version/project changes
  useEffect(() => {
    if (customFieldNames.length === 0) return;
    const remembered = readRememberedExportFields(projectId);
    const saved = latestVersion?.wordSnapshot?.fieldValues ?? {};
    const merged: Record<string, string> = {};
    for (const name of customFieldNames) {
      merged[name] = (saved[name] ?? remembered[name] ?? '').trim();
    }
    setCoverFieldValues(merged);
  }, [projectId, latestVersion?.id, latestVersion?.wordSnapshot?.fieldValues, customFieldNames]);

  const missingFieldNames = useMemo(
    () => customFieldNames.filter((name) => !(coverFieldValues[name] ?? '').trim()),
    [customFieldNames, coverFieldValues],
  );
  const filledFieldCount = customFieldNames.length - missingFieldNames.length;

  const handleSaveCoverFields = async () => {
    if (!report || savingFields) return;
    setSavingFields(true);
    try {
      writeRememberedExportFields(projectId, coverFieldValues);
      const updated = await apiClient.patch<ApiProjectReportDetail>(
        `/api/v1/reports/${encodeURIComponent(report.id)}/field-values`,
        { values: coverFieldValues },
      );
      setReport(updated);
      setFieldsHighlightMissing(false);
      onToast({ variant: 'success', title: '封面字段已保存', message: '导出 Word / PDF 时将自动套用。' });
    } catch (err) {
      onToast({
        variant: 'error',
        title: '保存失败',
        message: err instanceof ApiError ? err.message : '无法保存封面字段',
      });
    } finally {
      setSavingFields(false);
    }
  };

  const handleAskAiFillFields = () => {
    const targetFields = missingFieldNames.length > 0 ? missingFieldNames : customFieldNames;
    setAiFillPrompt(
      `请根据当前项目和报告上下文，调用 update_report_fields 帮我填写以下模板封面字段：${targetFields.join('、')}。如果某些信息（如工程师姓名或客户名称）无法确定，可以先填入合理占位或简短向我确认。`,
    );
  };

  const handleRestoreVersion = async (ver: ApiReportVersion) => {
    if (!report || restoringVersionId) return;
    setRestoringVersionId(ver.id);
    try {
      await apiClient.post<ApiReportVersion>(
        `/api/v1/reports/${encodeURIComponent(report.id)}/versions/manual`,
        {
          markdownContent: ver.markdownContent,
          changeSummary: `恢复历史记录（${ver.changeSummary || formatRelativeTime(ver.createdAt)}）`,
        },
      );
      await loadReport();
      setHistoryOpen(false);
      onToast({ variant: 'success', title: '已恢复历史内容', message: '报告正文已还原。' });
    } catch (err) {
      onToast({
        variant: 'error',
        title: '恢复失败',
        message: err instanceof ApiError ? err.message : '无法恢复该历史记录',
      });
    } finally {
      setRestoringVersionId(null);
    }
  };

  const triggerPdfPreview = async () => {
    if (!report || !latestVersion || pdfPreviewLoading) return;
    setExportMenuOpen(false);

    let explicitValues: Record<string, string> | undefined;
    if (customFieldNames.length > 0) {
      if (missingFieldNames.length > 0) {
        setPreviewOpen(true);
        setFieldsPanelOpen(true);
        setFieldsHighlightMissing(true);
        onToast({
          variant: 'info',
          title: `还有 ${missingFieldNames.length} 项封面字段待填写`,
          message: '请先在右侧「封面字段」面板补全，或点击「让 AI 填写」后再预览 PDF。',
        });
        return;
      }
      explicitValues = coverFieldValues;
    }

    setPdfPreviewOpen(true);
    setPdfPreviewLoading(true);
    setPdfPreviewError(null);
    setPdfPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });

    const url = `/api/v1/reports/${encodeURIComponent(report.id)}/versions/${encodeURIComponent(latestVersion.id)}/file?type=pdf&inline=1`;
    try {
      const response = explicitValues
        ? await apiClient.request(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'snapshot', values: explicitValues }),
          })
        : await apiClient.request(url, { method: 'GET' });
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      setPdfPreviewUrl(objectUrl);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'PDF 在线预览生成失败';
      setPdfPreviewError(msg);
      onToast({ variant: 'error', title: 'PDF 预览失败', message: msg });
    } finally {
      setPdfPreviewLoading(false);
    }
  };

  const triggerExport = async (type: ExportFormat) => {
    if (!report || !latestVersion || exportingType) return;
    setExportMenuOpen(false);

    let explicitValues: Record<string, string> | undefined;
    if (type !== 'md' && customFieldNames.length > 0) {
      if (missingFieldNames.length > 0) {
        setPreviewOpen(true);
        setFieldsPanelOpen(true);
        setFieldsHighlightMissing(true);
        onToast({
          variant: 'info',
          title: `还有 ${missingFieldNames.length} 项封面字段待填写`,
          message: '请在右侧顶部「封面字段」面板补全，或点击「让 AI 填写」自动补齐后再导出。',
        });
        return;
      }
      explicitValues = coverFieldValues;
    }

    setExportingType(type);
    const filename = `${report.title}.${type}`;
    const url = `/api/v1/reports/${encodeURIComponent(report.id)}/versions/${encodeURIComponent(latestVersion.id)}/file?type=${type}`;
    try {
      if (explicitValues && type !== 'md') {
        writeRememberedExportFields(projectId, explicitValues);
        await apiClient.downloadPost(url, { mode: 'snapshot', values: explicitValues }, filename);
      } else {
        await apiClient.download(url, filename);
      }
      onToast({ variant: 'success', title: '导出成功', message: `已下载 ${filename}` });
    } catch (err) {
      onToast({
        variant: 'error',
        title: '导出失败',
        message: err instanceof ApiError ? err.message : `暂无法导出 ${type.toUpperCase()}`,
      });
    } finally {
      setExportingType(null);
    }
  };

  const scrollToHeading = (headingIndex: number, headingText: string) => {
    setTocOpen(false);
    requestAnimationFrame(() => {
      const root = previewContainerRef.current;
      if (!root) return;
      const nodes = Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3, h4'));
      if (nodes.length === 0) return;
      const normalize = (s: string) =>
        s.replace(/\s+/g, '').replace(/[#*_`：:]/g, '').toLowerCase();
      const wanted = normalize(headingText);
      const indexedNode = nodes[headingIndex];
      const target =
        (indexedNode && normalize(indexedNode.textContent ?? '') === wanted
          ? indexedNode
          : nodes.find((n) => normalize(n.textContent ?? '') === wanted) ??
            nodes.find((n) => normalize(n.textContent ?? '').includes(wanted)) ??
            indexedNode) ?? null;
      if (target) {
        const rootRect = root.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const nextTop = Math.max(0, targetRect.top - rootRect.top + root.scrollTop - 20);
        root.scrollTo({ top: nextTop, behavior: 'smooth' });
      }
    });
  };

  const handlePreviewQuote = useCallback(
    (payload: { text: string; note?: string }) => {
      const cleaned = payload.text.trim();
      if (!cleaned) return;
      setPendingQuote({
        id: `rq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        text: cleaned,
        ...(payload.note?.trim() ? { note: payload.note.trim() } : {}),
      });
    },
    [],
  );

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden bg-white dark:bg-slate-950">
      {/* Compact 44px Top Workbench Bar */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 sm:px-5">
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
          {onToggleProjectsSidebar && (
            <button
              type="button"
              onClick={onToggleProjectsSidebar}
              title={projectsSidebarCollapsed ? '展开左侧项目列表' : '收起左侧项目列表'}
              aria-label={projectsSidebarCollapsed ? '展开左侧项目列表' : '收起左侧项目列表'}
              className={`hidden md:inline-flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-lg border transition cursor-pointer ${
                projectsSidebarCollapsed
                  ? 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white'
                  : 'border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/60 text-brand-text dark:text-sky-300'
              }`}
            >
              {projectsSidebarCollapsed ? (
                <PanelLeftOpen className="h-3.5 w-3.5" />
              ) : (
                <PanelLeftClose className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition cursor-pointer shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>报告列表</span>
          </button>
          <span className="text-slate-300 dark:text-slate-700 shrink-0">/</span>
          <button
            type="button"
            onClick={onBackToProject}
            className="hidden sm:inline-block truncate max-w-[140px] rounded-md px-1.5 py-0.5 text-[12px] text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200 transition cursor-pointer shrink-0"
          >
            {projectName}
          </button>
          <span className="hidden sm:inline text-slate-300 dark:text-slate-700 shrink-0">/</span>
          <span className="truncate text-[13px] font-semibold text-slate-900 dark:text-slate-100">
            {report?.title || '安全评估报告'}
          </span>
          {report?.templateTitle && (
            <span className="hidden xl:inline-flex items-center rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200/70 dark:border-sky-800/70 px-1.5 py-0.5 text-[10.5px] font-medium text-brand-text dark:text-sky-300 shrink-0">
              {report.templateTitle}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Lightweight History Rollback Button (only shown when there are historical snapshots) */}
          {(report?.versions?.length ?? 0) > 1 && (
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              title="历史修订记录与恢复"
              className="inline-flex h-7.5 items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 text-[12px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
            >
              <History className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">历史</span>
            </button>
          )}

          {/* Collapse / Expand Right Report Preview Toggle */}
          <button
            type="button"
            onClick={() => setPreviewOpen((v) => !v)}
            title={previewOpen ? '收起右侧报告预览，让对话全宽展示' : '展开右侧报告预览'}
            className={`inline-flex h-7.5 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition cursor-pointer ${
              previewOpen
                ? 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700'
                : 'border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 hover:bg-sky-100/70 dark:hover:bg-sky-900/60'
            }`}
          >
            {previewOpen ? (
              <>
                <PanelRightClose className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">收起预览</span>
              </>
            ) : (
              <>
                <PanelRightOpen className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">展开预览</span>
              </>
            )}
          </button>

          {/* Unified Export dropdown in top bar (always same style whether preview is expanded or collapsed) */}
          {canExport && (
            <div ref={exportMenuRef} className="relative">
              <button
                type="button"
                disabled={!canExportCurrent || Boolean(exportingType)}
                title={
                  livePreviewMarkdown !== null
                    ? '正在实时生成报告正文，请等待本轮完成后导出'
                    : canExportCurrent
                      ? '在线预览或导出报告文件（Word / PDF / Markdown）'
                      : '请先通过对话生成报告正文后再导出'
                }
                onClick={() => setExportMenuOpen((v) => !v)}
                className="inline-flex h-7.5 items-center gap-1 rounded-lg bg-brand hover:bg-brand-hover px-2.5 text-[12px] font-semibold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {exportingType ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>{exportingType ? '导出中...' : '导出'}</span>
                <ChevronDown className="h-3 w-3 opacity-80" />
              </button>

              {exportMenuOpen && canExportCurrent && (
                <div className="absolute right-0 top-full mt-1.5 z-40 w-48 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 shadow-xl">
                  <button
                    type="button"
                    onClick={() => void triggerPdfPreview()}
                    className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium text-brand-text dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/60 cursor-pointer"
                  >
                    <Eye className="h-3.5 w-3.5 text-brand" />
                    <span>在线预览 PDF</span>
                  </button>
                  <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                  <button
                    type="button"
                    onClick={() => void triggerExport('docx')}
                    className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-brand" />
                    <span>导出 Word (.docx)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void triggerExport('pdf')}
                    className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <FileText className="h-3.5 w-3.5 text-rose-500" />
                    <span>导出 PDF (.pdf)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void triggerExport('md')}
                    className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-slate-500" />
                    <span>导出 Markdown</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Main Dual-Pane Workbench: LEFT = AI Chat (full width when right collapsed), RIGHT = Collapsible Report Preview/Editor */}
      {loading && !report ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin text-brand" />
          <span>正在打开报告工作台...</span>
        </div>
      ) : loadError && !report ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <FileText className="h-8 w-8 text-slate-300" />
          <div className="text-[14px] font-medium text-slate-700 dark:text-slate-200">
            {loadError}
          </div>
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg border border-slate-200 dark:border-slate-700 px-3.5 py-1.5 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            返回报告列表
          </button>
        </div>
      ) : (
        <div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden">
          {/* LEFT PANE: Dedicated Report AI Conversation */}
          <div
            className={`flex flex-col overflow-hidden transition-[width] duration-200 ${
              previewOpen
                ? 'w-full lg:w-[440px] xl:w-[480px] h-[45%] lg:h-full shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800'
                : 'flex-1 w-full h-full min-w-0'
            }`}
          >
            <SideQuestionPanel
              open
              mode="embedded"
              sessionKey={`report:${reportId}`}
              title="报告 AI 助手"
              subtitle={
                report?.templateTitle
                  ? `已载入模板「${report.templateTitle}」与项目漏洞库`
                  : '多轮对话生成与局部润色，生成后自动展开右侧预览'
              }
              contextHint={{
                badge: '安全报告',
                title: report?.title || '安全评估报告',
                subtitle: report?.templateTitle ? `模板：${report.templateTitle}` : undefined,
              }}
              initialQuestion={initialPrompt}
              onInitialQuestionConsumed={onInitialPromptConsumed}
              draftAppendText={aiFillPrompt}
              onDraftAppendConsumed={() => setAiFillPrompt(null)}
              pendingQuoteToAdd={pendingQuote}
              onPendingQuoteConsumed={() => setPendingQuote(null)}
              onReportUpdated={(updated) => {
                setReport(updated);
                setLivePreviewMarkdown(null);
                setLivePreviewSummary(null);
                setPreviewOpen(true);
              }}
              onReportLivePreview={({ markdownContent, summary, changedHeading }) => {
                setLivePreviewMarkdown(markdownContent);
                setLivePreviewSummary(summary || null);
                setPreviewOpen(true);
                if (changedHeading) {
                  scrollToHeading(-1, changedHeading);
                }
              }}
              onReportAutoApplied={(changedHeading) => {
                void loadReport().then(() => {
                  if (changedHeading) {
                    scrollToHeading(-1, changedHeading);
                  }
                });
                setPreviewOpen(true);
              }}
              onToast={onToast}
            />
          </div>

          {/* RIGHT PANE: Collapsible Live Document Preview with Dedicated Export Toolbar */}
          {previewOpen && (
            <div className="flex flex-1 min-w-0 flex-col overflow-hidden bg-[#f8fafc] dark:bg-slate-950">
              {/* Right Pane Document Toolbar */}
              <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 px-4">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-200 shrink-0">
                    <Eye className="h-3.5 w-3.5 text-brand" />
                    <span>报告预览</span>
                  </span>

                  {/* Section TOC Popover */}
                  {headings.length > 0 && (
                    <div ref={tocRef} className="relative">
                      <button
                        type="button"
                        onClick={() => setTocOpen((v) => !v)}
                        title="章节目录"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 text-[11.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                      >
                        <List className="h-3.5 w-3.5" />
                        <span>目录</span>
                      </button>
                      {tocOpen && (
                        <div className="absolute left-0 top-full mt-1.5 z-40 w-64 max-h-80 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1.5 shadow-xl space-y-0.5">
                          {headings.map((h) => (
                            <button
                              key={`${h.index}-${h.text}`}
                              type="button"
                              onClick={() => scrollToHeading(h.index, h.text)}
                              style={{ paddingLeft: `${(h.level - 1) * 10 + 8}px` }}
                              className="w-full rounded-lg py-1.5 pr-2 text-left text-[12px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 truncate cursor-pointer"
                            >
                              {h.text}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {livePreviewMarkdown !== null ? (
                    <span
                      title={livePreviewSummary || '正在实时同步 AI 最新修订'}
                      className="inline-flex items-center gap-1.5 rounded-full bg-sky-50 dark:bg-sky-950/60 border border-sky-200/80 dark:border-sky-800/70 px-2 py-0.5 text-[11px] font-medium text-brand-text dark:text-sky-300 shrink-0"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-brand animate-pulse" />
                      <span>实时同步中</span>
                    </span>
                  ) : hasContent ? (
                    <span className="hidden md:inline text-[11px] text-slate-400 truncate">
                      约 {displayedMarkdown.length.toLocaleString()} 字
                    </span>
                  ) : null}
                </div>

                {/* Right Toolbar Actions: Sync Updates + Placeholder Self-Check + Cover Fields */}
                <div className="flex items-center gap-1.5 shrink-0">
                  {/* Project Data Change Awareness Badge */}
                  {syncDiff?.hasUpdates && (
                    <div ref={syncPopoverRef} className="relative">
                      <button
                        type="button"
                        onClick={() => {
                          setSyncPopoverOpen((v) => !v);
                          setPlaceholderPopoverOpen(false);
                        }}
                        title="项目在本次出稿后有新的漏洞、探索图谱或图片更新"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-sky-200 dark:border-sky-800/80 bg-sky-50/90 dark:bg-sky-950/50 px-2 text-[11.5px] font-medium text-brand-text dark:text-sky-300 hover:bg-sky-100/80 dark:hover:bg-sky-900/60 transition cursor-pointer"
                      >
                        <RefreshCw className="h-3 w-3 shrink-0" />
                        <span>项目有更新</span>
                        <span className="rounded-full bg-brand px-1.5 py-0.2 text-[10px] font-semibold text-white tabular-nums">
                          {syncDiff.totalChanges}
                        </span>
                      </button>

                      {syncPopoverOpen && (
                        <div className="absolute right-0 top-full mt-1.5 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 shadow-xl space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                              自上次出稿以来的项目更新
                            </div>
                            {syncDiff.baselineCapturedAt && (
                              <span className="text-[10.5px] text-slate-400 shrink-0">
                                基线 {formatRelativeTime(syncDiff.baselineCapturedAt)}
                              </span>
                            )}
                          </div>

                          <div className="max-h-60 overflow-y-auto space-y-2 pr-0.5 text-[11.5px]">
                            {(syncDiff.addedFindings.length > 0 ||
                              syncDiff.updatedFindings.length > 0 ||
                              syncDiff.removedFindingsCount > 0) && (
                              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-2 space-y-1">
                                <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                                  <ShieldAlert className="h-3.5 w-3.5 text-rose-500" />
                                  <span>
                                    漏洞库变动（+{syncDiff.addedFindings.length} / 更新{' '}
                                    {syncDiff.updatedFindings.length}
                                    {syncDiff.removedFindingsCount > 0
                                      ? ` / 移除 ${syncDiff.removedFindingsCount}`
                                      : ''}
                                    ）
                                  </span>
                                </div>
                                {syncDiff.addedFindings.slice(0, 4).map((f) => (
                                  <div
                                    key={f.id}
                                    className="truncate text-slate-600 dark:text-slate-300 pl-5"
                                  >
                                    + [{SEVERITY_LABEL_ZH[f.severity.toLowerCase()] ?? f.severity}]{' '}
                                    {f.title}
                                  </div>
                                ))}
                                {syncDiff.updatedFindings.slice(0, 4).map((f) => (
                                  <div
                                    key={f.id}
                                    className="truncate text-slate-600 dark:text-slate-300 pl-5"
                                  >
                                    ↻ {f.title}
                                    {f.prevStatus && f.prevStatus !== f.status
                                      ? `（${f.prevStatus} → ${f.status}）`
                                      : ''}
                                  </div>
                                ))}
                              </div>
                            )}

                            {(syncDiff.addedFacts.length > 0 ||
                              syncDiff.updatedFacts.length > 0 ||
                              syncDiff.edgesDelta > 0) && (
                              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-2 space-y-1">
                                <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                                  <GitBranch className="h-3.5 w-3.5 text-brand" />
                                  <span>
                                    探索链路（+{syncDiff.addedFacts.length} 节点 / 更新{' '}
                                    {syncDiff.updatedFacts.length}
                                    {syncDiff.edgesDelta > 0 ? ` / +${syncDiff.edgesDelta} 连线` : ''}）
                                  </span>
                                </div>
                                {syncDiff.addedFacts.slice(0, 3).map((n) => (
                                  <div
                                    key={n.factKey}
                                    className="truncate text-slate-600 dark:text-slate-300 pl-5"
                                  >
                                    + {n.summary}
                                  </div>
                                ))}
                                {syncDiff.updatedFacts.slice(0, 3).map((n) => (
                                  <div
                                    key={n.factKey}
                                    className="truncate text-slate-600 dark:text-slate-300 pl-5"
                                  >
                                    ↻ {n.summary}
                                    {n.prevState && n.prevState !== n.state
                                      ? `（${n.prevState} → ${n.state}）`
                                      : ''}
                                  </div>
                                ))}
                              </div>
                            )}

                            {syncDiff.addedImages.length > 0 && (
                              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-2 space-y-1">
                                <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                                  <ImageIcon className="h-3.5 w-3.5 text-emerald-600" />
                                  <span>新增图片资料（{syncDiff.addedImages.length} 张）</span>
                                </div>
                                {syncDiff.addedImages.slice(0, 3).map((img) => (
                                  <div
                                    key={img.id}
                                    className="truncate text-slate-600 dark:text-slate-300 pl-5"
                                  >
                                    + {img.note || img.filename}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              setAiFillPrompt(buildSyncDiffPrompt(syncDiff));
                              setSyncPopoverOpen(false);
                              onToast({
                                variant: 'info',
                                title: '已生成增量同步指令',
                                message: '已填入左侧对话输入框，按 Enter 即可让 AI 增量优化报告。',
                              });
                            }}
                            className="w-full inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-brand hover:bg-brand-hover px-3 text-[12px] font-semibold text-white transition cursor-pointer"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            <span>让 AI 按更新增量优化报告</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Pre-Delivery Leftover Placeholder Self-Check Pill */}
                  {leftoverPlaceholders.length > 0 && (
                    <div ref={placeholderPopoverRef} className="relative">
                      <button
                        type="button"
                        onClick={() => {
                          setPlaceholderPopoverOpen((v) => !v);
                          setSyncPopoverOpen(false);
                        }}
                        title="交付前自检：报告正文中仍存在未替换的占位符"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/40 px-2 text-[11.5px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-100/70 transition cursor-pointer"
                      >
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span>占位符 {leftoverPlaceholders.length}</span>
                      </button>

                      {placeholderPopoverOpen && (
                        <div className="absolute right-0 top-full mt-1.5 z-40 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 shadow-xl space-y-2.5">
                          <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                            检测到 {leftoverPlaceholders.length} 处残留占位符
                          </div>
                          <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
                            {leftoverPlaceholders.map((token) => (
                              <span
                                key={token}
                                className="rounded-md border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/50 px-1.5 py-0.5 font-mono text-[11px] text-amber-800 dark:text-amber-300"
                              >
                                {token}
                              </span>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setAiFillPrompt(
                                `交付前自检发现报告正文中仍有以下未替换占位符：${leftoverPlaceholders.join('、')}。请结合项目与漏洞上下文使用 propose_report_patch 逐一补齐或清理这些占位符（无法确定的项目信息请向我简短确认）。`,
                              );
                              setPlaceholderPopoverOpen(false);
                              onToast({
                                variant: 'info',
                                title: '已填入占位符清理指令',
                                message: '已填入左侧输入框，按 Enter 即可让 AI 自动补齐。',
                              });
                            }}
                            className="w-full inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 px-3 text-[12px] font-semibold text-white transition cursor-pointer"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            <span>让 AI 清理 / 补齐</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Inline Cover Fields Status Trigger (replaces blocking modal) */}
                  {customFieldNames.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setFieldsPanelOpen((v) => !v)}
                      title="查看或填写模板封面字段"
                      className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-medium transition cursor-pointer ${
                        missingFieldNames.length > 0
                          ? 'border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 hover:bg-amber-100/70'
                          : 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/60'
                      }`}
                    >
                      {missingFieldNames.length > 0 ? (
                        <SlidersHorizontal className="h-3 w-3 shrink-0" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                      )}
                      <span>
                        封面字段 {filledFieldCount}/{customFieldNames.length}
                      </span>
                      <ChevronDown
                        className={`h-3 w-3 transition-transform ${fieldsPanelOpen ? 'rotate-180' : ''}`}
                      />
                    </button>
                  )}
                </div>
              </div>

              {/* Collapsible Inline Cover Fields Panel (supports both manual edit & AI auto-fill) */}
              {customFieldNames.length > 0 && fieldsPanelOpen && (
                <div className="shrink-0 border-b border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[12px] text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        模板封面字段
                      </span>
                      <span className="ml-1.5 text-[11.5px]">
                        {missingFieldNames.length > 0
                          ? `还差 ${missingFieldNames.length} 项待填写（保存后自动同步导出与项目默认值）`
                          : '已全部就绪，导出 Word / PDF 时自动套用'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleAskAiFillFields}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/60 px-2.5 text-[11.5px] font-medium text-brand-text dark:text-sky-300 hover:bg-sky-100/70 transition cursor-pointer"
                      >
                        <Sparkles className="h-3 w-3" />
                        <span>让 AI 填写</span>
                      </button>
                      <button
                        type="button"
                        disabled={savingFields}
                        onClick={() => void handleSaveCoverFields()}
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-brand hover:bg-brand-hover px-2.5 text-[11.5px] font-semibold text-white transition cursor-pointer disabled:opacity-50"
                      >
                        {savingFields ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Check className="h-3 w-3" />
                        )}
                        <span>{savingFields ? '保存中...' : '保存字段'}</span>
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {customFieldNames.map((name) => {
                      const val = coverFieldValues[name] ?? '';
                      const isMissing = !val.trim();
                      return (
                        <label key={name} className="block space-y-1">
                          <span className="flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                            <span className="truncate">{name}</span>
                            {isMissing && (
                              <span className="text-[10px] text-amber-600 dark:text-amber-400">
                                待填
                              </span>
                            )}
                          </span>
                          <input
                            type="text"
                            value={val}
                            onChange={(e) =>
                              setCoverFieldValues((prev) => ({ ...prev, [name]: e.target.value }))
                            }
                            placeholder={`输入${name}...`}
                            className={`w-full h-8 px-2.5 rounded-lg border text-[12px] bg-slate-50/70 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-brand transition ${
                              fieldsHighlightMissing && isMissing
                                ? 'border-amber-400 dark:border-amber-500 ring-1 ring-amber-400/40'
                                : 'border-slate-200 dark:border-slate-700'
                            }`}
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Right Pane Scrollable Body */}
              <div
                ref={previewContainerRef}
                className="relative flex-1 min-h-0 overflow-y-auto p-4 sm:p-6"
              >
                <SelectionQuoteToolbar
                  containerRef={previewContainerRef}
                  onQuote={handlePreviewQuote}
                  onCopied={() => onToast({ variant: 'success', title: '已复制选中文本', message: '' })}
                />
                {!displayedMarkdown.trim() ? (
                  <div className="mx-auto my-8 flex max-w-lg flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 px-8 py-16 text-center space-y-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand/10 dark:bg-sky-950/70 text-brand dark:text-sky-300">
                      <Sparkles className="h-5 w-5" />
                    </div>
                    <div className="text-[14.5px] font-semibold text-slate-800 dark:text-slate-100">
                      报告预览区准备就绪
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                      在左侧通过 AI 对话生成初稿后，完整报告会自动呈现在这里并支持一键导出 Word / PDF / Markdown；你也可以随时划词选中任意段落「添加到对话」让 AI 局部润色。
                    </p>
                  </div>
                ) : (
                  <article className="mx-auto max-w-4xl rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 sm:px-10 py-7 sm:py-9 shadow-2xs">
                    <MarkdownRenderer
                      content={displayedMarkdown}
                      imagePresentation="document"
                      onPreviewImage={(url, filename) => setPreviewImage({ url, filename })}
                    />
                  </article>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Lightweight History Restore Modal */}
      <Modal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title="报告历史记录"
        size="md"
        bodyClassName="p-0"
      >
        <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[440px] overflow-y-auto">
          {(report?.versions ?? []).map((ver, idx) => (
            <div key={ver.id} className="px-5 py-3.5 flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 dark:text-slate-300 shrink-0">
                    {ver.source === 'ai' ? 'AI' : '人工'}
                  </span>
                  <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                    {ver.changeSummary || '报告更新'}
                  </span>
                  {idx === 0 && (
                    <span className="rounded bg-sky-50 dark:bg-sky-950/60 px-1.5 py-0.5 text-[10px] font-medium text-brand-text dark:text-sky-300 shrink-0">
                      当前
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-400">
                  {formatRelativeTime(ver.createdAt)} · {ver.markdownContent.length.toLocaleString()} 字
                </div>
              </div>
              {idx > 0 && (
                <button
                  type="button"
                  disabled={Boolean(restoringVersionId)}
                  onClick={() => void handleRestoreVersion(ver)}
                  className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11.5px] font-medium text-slate-600 dark:text-slate-300 hover:border-brand hover:text-brand-text cursor-pointer disabled:opacity-45"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>{restoringVersionId === ver.id ? '恢复中...' : '恢复'}</span>
                </button>
              )}
            </div>
          ))}
        </div>
      </Modal>

      {/* Online PDF Preview Modal */}
      <Modal
        open={pdfPreviewOpen}
        onClose={closePdfPreview}
        title={
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="h-4 w-4 text-rose-500 shrink-0" />
            <span className="truncate">{report?.title || '安全评估报告'} — PDF 在线预览</span>
          </div>
        }
        size="2xl"
        className="max-w-5xl h-[88dvh]"
        bodyClassName="p-0 flex-1 flex flex-col min-h-0 overflow-hidden"
        footer={
          <div className="flex items-center justify-between gap-2 w-full">
            <span className="text-[11.5px] text-slate-400">
              预览与实际导出 PDF 采用同一套渲染引擎与模板套版
            </span>
            <div className="flex items-center gap-2">
              {pdfPreviewUrl && (
                <a
                  href={pdfPreviewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 text-[12px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>新标签页打开</span>
                </a>
              )}
              <button
                type="button"
                disabled={Boolean(exportingType)}
                onClick={() => {
                  closePdfPreview();
                  void triggerExport('pdf');
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand hover:bg-brand-hover px-3 text-[12px] font-semibold text-white transition cursor-pointer disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>下载 PDF</span>
              </button>
            </div>
          </div>
        }
      >
        {pdfPreviewLoading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-[13px] text-slate-500 dark:text-slate-400 min-h-[420px]">
            <Loader2 className="h-6 w-6 animate-spin text-brand" />
            <span>正在按当前模板排版渲染 PDF，请稍候...</span>
          </div>
        ) : pdfPreviewError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center min-h-[360px]">
            <AlertTriangle className="h-7 w-7 text-amber-500" />
            <div className="text-[13.5px] font-medium text-slate-700 dark:text-slate-200">
              {pdfPreviewError}
            </div>
            <button
              type="button"
              onClick={() => void triggerPdfPreview()}
              className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-[12px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              重新生成预览
            </button>
          </div>
        ) : pdfPreviewUrl ? (
          <iframe
            src={pdfPreviewUrl}
            title="PDF 在线预览"
            className="w-full flex-1 min-h-[540px] border-0 bg-slate-100 dark:bg-slate-950"
          />
        ) : null}
      </Modal>

      {/* Document Image Lightbox */}
      {previewImage && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="relative max-h-[90dvh] max-w-[92vw] overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-2.5 text-[12.5px] text-slate-200">
              <span className="truncate">{previewImage.filename}</span>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                aria-label="关闭预览"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex max-h-[calc(90dvh-44px)] items-center justify-center bg-slate-950 p-3">
              <img
                src={previewImage.url}
                alt={previewImage.filename}
                className="max-h-[calc(90dvh-68px)] max-w-full object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
