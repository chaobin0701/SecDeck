import React, { useEffect, useMemo, useState } from 'react';
import {
  Download,
  Eye,
  FileCode2,
  FileText,
  History,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiClient, ApiError } from '../../lib/api-client';
import {
  ApiReportTemplate,
  ApiReportTemplateReview,
  formatRelativeTime,
} from '../../types/api';
import { LlmProviderConfig, ToastMessage } from '../../types/sentinelforge';
import { SideQuestionPanel, type SideQuestionModelOption } from '../dialogue/SideQuestionPanel';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { ConfirmModal, Modal } from '../ui/Modal';
import { WordTemplateSettings } from './WordTemplateSettings';

export interface TemplateLibraryPanelProps {
  templates: ApiReportTemplate[];
  loading: boolean;
  canExport: boolean;
  providers: LlmProviderConfig[];
  onTemplatesChange: React.Dispatch<React.SetStateAction<ApiReportTemplate[]>>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

type DetailTab = 'spec' | 'layout';

export const TemplateLibraryPanel: React.FC<TemplateLibraryPanelProps> = ({
  templates,
  loading,
  canExport,
  providers,
  onTemplatesChange,
  onToast,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('spec');

  // Detail draft fields
  const [titleDraft, setTitleDraft] = useState('');
  const [descDraft, setDescDraft] = useState('');
  const [specDraft, setSpecDraft] = useState('');
  const [specPreviewMode, setSpecPreviewMode] = useState<'edit' | 'preview'>('edit');
  const [saving, setSaving] = useState(false);
  const [requantizing, setRequantizing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Lightweight revision history modal (rollback only)
  const [revisions, setRevisions] = useState<ApiReportTemplateReview[]>([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);

  // Pure upload modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [tplTitle, setTplTitle] = useState('');
  const [tplDesc, setTplDesc] = useState('');
  const [tplFile, setTplFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Floating AI optimization side-chat
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [pendingDeleteTemplate, setPendingDeleteTemplate] = useState<ApiReportTemplate | null>(null);

  const sideModels = useMemo<SideQuestionModelOption[]>(() => {
    const list: SideQuestionModelOption[] = [];
    for (const p of providers) {
      if (!p.enabled) continue;
      for (const m of p.models) {
        if (m.enabled === false) continue;
        list.push({
          providerId: p.id,
          providerName: p.name,
          modelId: m.id,
          modelName: m.alias || m.id,
          isDefault: Boolean(p.isDefault && m.isDefault),
        });
      }
    }
    return list;
  }, [providers]);

  const selectedTemplate = useMemo(() => {
    if (!templates.length) return null;
    return templates.find((t) => t.id === selectedId) || templates[0] || null;
  }, [templates, selectedId]);

  const isSelectedMarkdown = Boolean(
    selectedTemplate && /\.m(?:ark)?d(?:own)?$/i.test(selectedTemplate.filename),
  );

  const rollbackableRevisions = useMemo(
    () => revisions.filter((r) => r.kind === 'revision'),
    [revisions],
  );

  const loadRevisions = async (tplId: string) => {
    setLoadingRevisions(true);
    try {
      const res = await apiClient.get<{ data: ApiReportTemplateReview[] }>(
        `/api/v1/report-templates/${encodeURIComponent(tplId)}/reviews`,
      );
      setRevisions(res.data || []);
    } catch {
      setRevisions([]);
    } finally {
      setLoadingRevisions(false);
    }
  };

  useEffect(() => {
    setAiChatOpen(false);
    setHistoryModalOpen(false);
    if (!selectedTemplate) {
      setTitleDraft('');
      setDescDraft('');
      setSpecDraft('');
      setRevisions([]);
      return;
    }
    setSelectedId(selectedTemplate.id);
    setTitleDraft(selectedTemplate.title);
    setDescDraft(selectedTemplate.description || '');
    setSpecDraft(selectedTemplate.markdownSpec || '');
    if (
      /\.m(?:ark)?d(?:own)?$/i.test(selectedTemplate.filename) &&
      detailTab === 'layout'
    ) {
      setDetailTab('spec');
    }
    void loadRevisions(selectedTemplate.id);
  }, [selectedTemplate?.id]);

  const isDirty = useMemo(() => {
    if (!selectedTemplate) return false;
    return (
      titleDraft !== selectedTemplate.title ||
      descDraft !== (selectedTemplate.description || '') ||
      specDraft !== (selectedTemplate.markdownSpec || '')
    );
  }, [selectedTemplate, titleDraft, descDraft, specDraft]);

  const closeUploadModal = () => {
    setUploadOpen(false);
    setTplTitle('');
    setTplDesc('');
    setTplFile(null);
  };

  const handleUploadTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tplFile || uploading) return;
    setUploading(true);
    try {
      const created = await apiClient.uploadReportTemplate<ApiReportTemplate>(
        tplFile,
        tplTitle.trim(),
        tplDesc.trim(),
        false,
      );
      onTemplatesChange((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setTitleDraft(created.title);
      setDescDraft(created.description || '');
      setSpecDraft(created.markdownSpec || '');
      setDetailTab('spec');
      closeUploadModal();
      onToast({
        title: '模板已创建',
        message: `「${created.title}」已添加到模板库，可点击右上角「AI 优化」通过对话完善规范。`,
      });
    } catch (err) {
      onToast({
        title: '上传模板失败',
        message: err instanceof ApiError ? err.message : '请上传有效的 .docx 或 .md 文件',
        variant: 'error',
      });
    } finally {
      setUploading(false);
    }
  };

  const handleSaveDetail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTemplate || saving || !titleDraft.trim()) return;
    setSaving(true);
    try {
      const updated = await apiClient.patch<ApiReportTemplate>(
        `/api/v1/report-templates/${encodeURIComponent(selectedTemplate.id)}`,
        {
          title: titleDraft.trim(),
          description: descDraft.trim(),
          markdownSpec: specDraft,
        },
      );
      onTemplatesChange((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      void loadRevisions(updated.id);
      onToast({ title: '模板已保存', message: `「${updated.title}」规范与说明已更新。` });
    } catch (err) {
      onToast({
        title: '保存失败',
        message: err instanceof ApiError ? err.message : '无法保存模板设置',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRequantize = async () => {
    if (!selectedTemplate || requantizing) return;
    setRequantizing(true);
    try {
      const updated = await apiClient.post<ApiReportTemplate>(
        `/api/v1/report-templates/${encodeURIComponent(selectedTemplate.id)}/requantize`,
        {},
      );
      onTemplatesChange((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      setSpecDraft(updated.markdownSpec || '');
      onToast({
        title: '重新识别完成',
        message: `已提取 ${updated.structureSummary?.headings?.length ?? 0} 个章节、${updated.structureSummary?.tables?.length ?? 0} 个表格。`,
      });
    } catch (err) {
      onToast({
        title: '重新识别失败',
        message: err instanceof ApiError ? err.message : '无法解析模板文件',
        variant: 'error',
      });
    } finally {
      setRequantizing(false);
    }
  };

  const handleRollbackReview = async (reviewId: string) => {
    if (!selectedTemplate || rollingBackId) return;
    setRollingBackId(reviewId);
    try {
      const updatedTpl = await apiClient.post<ApiReportTemplate>(
        `/api/v1/report-templates/${encodeURIComponent(selectedTemplate.id)}/reviews/${encodeURIComponent(reviewId)}/rollback`,
        {},
      );
      onTemplatesChange((prev) => prev.map((t) => (t.id === updatedTpl.id ? updatedTpl : t)));
      setSpecDraft(updatedTpl.markdownSpec || '');
      void loadRevisions(updatedTpl.id);
      setHistoryModalOpen(false);
      onToast({ title: '已恢复历史版本', message: '已恢复至该次修订前的 Markdown 内容规范。' });
    } catch (err) {
      onToast({
        title: '回滚失败',
        message: err instanceof ApiError ? err.message : '无法回滚',
        variant: 'error',
      });
    } finally {
      setRollingBackId(null);
    }
  };

  const handleDeleteTemplate = async (tpl: ApiReportTemplate) => {
    if (deletingId) return;
    setDeletingId(tpl.id);
    try {
      await apiClient.delete(`/api/v1/report-templates/${encodeURIComponent(tpl.id)}`);
      onTemplatesChange((prev) => prev.filter((t) => t.id !== tpl.id));
      if (selectedId === tpl.id) {
        setSelectedId(null);
        setAiChatOpen(false);
      }
      setPendingDeleteTemplate(null);
      onToast({ title: '已删除模板', message: `「${tpl.title}」已从模板库移除。` });
    } catch (err) {
      onToast({
        title: '删除失败',
        message: err instanceof ApiError ? err.message : '无法删除模板',
        variant: 'error',
      });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
      {/* Left: Template List */}
      <aside className="w-full md:w-[280px] lg:w-[300px] shrink-0 border-b md:border-b-0 md:border-r border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col max-h-[260px] md:max-h-none">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-brand-text" />
            <span className="text-[13.5px] font-bold text-slate-800 dark:text-slate-100">
              模板列表 ({templates.length})
            </span>
          </div>
          {canExport && (
            <button
              type="button"
              onClick={() => setUploadOpen(true)}
              className="h-8 px-2.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>上传模板</span>
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {loading ? (
            <div className="py-10 text-center text-[12.5px] text-slate-400">加载模板中...</div>
          ) : templates.length === 0 ? (
            <div className="py-12 px-4 text-center space-y-2">
              <FileText className="w-8 h-8 mx-auto text-slate-300" />
              <div className="text-[13px] font-medium text-slate-600 dark:text-slate-300">
                暂无报告模板
              </div>
              <p className="text-[12px] text-slate-400">支持上传 .docx 或 .md 模板文件</p>
            </div>
          ) : (
            templates.map((tpl) => {
              const selected = tpl.id === selectedTemplate?.id;
              const headingCount = tpl.structureSummary?.headings?.length ?? 0;
              const tableCount = tpl.structureSummary?.tables?.length ?? 0;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setSelectedId(tpl.id)}
                  className={`w-full text-left rounded-xl px-3 py-2.5 transition-colors cursor-pointer border ${
                    selected
                      ? 'bg-sky-50/90 dark:bg-sky-950/50 border-sky-200/90 dark:border-sky-800'
                      : 'bg-transparent border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-[13px] font-semibold truncate ${
                        selected
                          ? 'text-brand-text dark:text-sky-300'
                          : 'text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      {tpl.title}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11.5px] text-slate-400">
                    <span className="truncate font-mono">{tpl.filename}</span>
                    <span className="shrink-0">
                      {headingCount}章 · {tableCount}表
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right: Streamlined 2-Tab Template Detail */}
      <section className="flex-1 min-w-0 overflow-y-auto bg-[#f8fafc] dark:bg-slate-950 p-5 md:p-6">
        {!selectedTemplate ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 space-y-3 py-16">
            <Layers className="w-10 h-10 opacity-35" />
            <div className="text-[14px] font-medium text-slate-600 dark:text-slate-300">
              选择左侧模板查看详情，或上传新模板
            </div>
            {canExport && (
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                className="h-9 px-4 rounded-xl bg-brand hover:bg-brand-hover text-brand-fg text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span>上传模板</span>
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={handleSaveDetail} className="max-w-4xl mx-auto space-y-4">
            {/* Compact Top Header + Optional 2-Tab Bar */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs overflow-hidden">
              <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-brand-text shrink-0" />
                    <span className="text-[14.5px] font-bold text-slate-900 dark:text-white truncate">
                      {selectedTemplate.title}
                    </span>
                    {selectedTemplate.aiOptimized && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1 shrink-0">
                        <Sparkles className="w-3 h-3" />
                        <span>已 AI 优化</span>
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-400">
                    <span className="font-mono">{selectedTemplate.filename}</span>
                    <span>·</span>
                    <span>更新于 {formatRelativeTime(selectedTemplate.updatedAt)}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {canExport && (
                    <button
                      type="button"
                      onClick={() => setAiChatOpen(true)}
                      className={`h-8.5 px-3 rounded-lg border text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                        !selectedTemplate.aiOptimized
                          ? 'border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100/80 dark:hover:bg-sky-900/60 text-brand-text dark:text-sky-300'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-brand/60 hover:text-brand-text text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5 text-brand dark:text-sky-400" />
                      <span>AI 优化</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void apiClient.download(
                        `/api/v1/report-templates/${encodeURIComponent(selectedTemplate.id)}/download`,
                        selectedTemplate.filename,
                      )
                    }
                    className="h-8.5 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>下载原文件</span>
                  </button>
                  {canExport && (
                    <>
                      <button
                        type="button"
                        disabled={deletingId === selectedTemplate.id}
                        onClick={() => setPendingDeleteTemplate(selectedTemplate)}
                        className="h-8.5 px-2.5 rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-[12.5px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>删除</span>
                      </button>
                      {detailTab === 'spec' && (
                        <button
                          type="submit"
                          disabled={saving || !isDirty || !titleDraft.trim()}
                          className="h-8.5 px-3.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>{saving ? '保存中...' : '保存修改'}</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* 2-Tab Bar (Word templates only; Markdown templates show spec directly) */}
              {!isSelectedMarkdown && (
                <div className="px-5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setDetailTab('spec')}
                    className={`px-3 py-2.5 text-[12.5px] font-semibold border-b-2 inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      detailTab === 'spec'
                        ? 'border-brand text-brand-text dark:text-sky-300'
                        : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    <span>内容规范</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDetailTab('layout')}
                    className={`px-3 py-2.5 text-[12.5px] font-semibold border-b-2 inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      detailTab === 'layout'
                        ? 'border-brand text-brand-text dark:text-sky-300'
                        : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>排版设置</span>
                  </button>
                </div>
              )}
            </div>

            {/* Gentle guidance banner for newly uploaded templates */}
            {canExport && !selectedTemplate.aiOptimized && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sky-200/80 dark:border-sky-800/70 bg-sky-50/70 dark:bg-sky-950/35 px-4 py-3">
                <div className="flex items-center gap-2.5 min-w-0 text-[12.5px] text-slate-700 dark:text-slate-200">
                  <Sparkles className="w-4 h-4 text-brand dark:text-sky-400 shrink-0" />
                  <span>
                    模板已解析完成，点击「AI 优化」可通过侧边对话快速完善编写规范与排版配置。
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setAiChatOpen(true)}
                  className="h-8 px-3 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>开始 AI 优化</span>
                </button>
              </div>
            )}

            {/* TAB 1: Name/Desc + Markdown Spec */}
            {detailTab === 'spec' && (
              <>
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 grid grid-cols-1 md:grid-cols-2 gap-4 shadow-2xs">
                  <div className="space-y-1.5">
                    <label className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                      模板名称
                    </label>
                    <input
                      type="text"
                      required
                      disabled={!canExport}
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      className="w-full h-9.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:border-brand disabled:opacity-65"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                      模板说明
                    </label>
                    <input
                      type="text"
                      disabled={!canExport}
                      value={descDraft}
                      onChange={(e) => setDescDraft(e.target.value)}
                      placeholder="适用场景、交付对象或规范补充说明..."
                      className="w-full h-9.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:border-brand disabled:opacity-65"
                    />
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden shadow-2xs">
                  <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                    <div className="text-[13.5px] font-bold text-slate-800 dark:text-slate-100">
                      内容规范
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {rollbackableRevisions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setHistoryModalOpen(true)}
                          className="h-7.5 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/70 text-[12px] font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <History className="w-3.5 h-3.5 text-slate-400" />
                          <span>历史版本</span>
                          <span className="font-mono text-[11px] text-slate-400">
                            {rollbackableRevisions.length}
                          </span>
                        </button>
                      )}
                      <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5">
                        <button
                          type="button"
                          onClick={() => setSpecPreviewMode('edit')}
                          className={`px-2.5 py-1 rounded-md text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                            specPreviewMode === 'edit'
                              ? 'bg-white dark:bg-slate-900 text-brand-text dark:text-sky-300 shadow-2xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          <FileCode2 className="w-3.5 h-3.5" />
                          <span>编辑</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSpecPreviewMode('preview')}
                          className={`px-2.5 py-1 rounded-md text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer ${
                            specPreviewMode === 'preview'
                              ? 'bg-white dark:bg-slate-900 text-brand-text dark:text-sky-300 shadow-2xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>预览</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  {specPreviewMode === 'edit' ? (
                    <textarea
                      rows={18}
                      disabled={!canExport}
                      value={specDraft}
                      onChange={(e) => setSpecDraft(e.target.value)}
                      placeholder="在此定义或微调模板的 Markdown 章节骨架与字段规范..."
                      className="w-full p-5 bg-transparent font-mono text-[13px] leading-relaxed text-slate-800 dark:text-slate-100 focus:outline-none resize-y disabled:opacity-70"
                    />
                  ) : (
                    <div className="p-6 max-h-[560px] overflow-y-auto">
                      <MarkdownRenderer content={specDraft || '_暂无内容规范_'} />
                    </div>
                  )}
                </div>
              </>
            )}

            {/* TAB 2: Word Layout & Extracted Style Rules */}
            {detailTab === 'layout' && !isSelectedMarkdown && (
              <div className="space-y-4">
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 space-y-3 shadow-2xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[13.5px] font-bold text-slate-800 dark:text-slate-100">
                      文档样式摘要
                    </div>
                    {canExport && (
                      <button
                        type="button"
                        disabled={requantizing}
                        onClick={() => void handleRequantize()}
                        className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-[12px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${requantizing ? 'animate-spin' : ''}`} />
                        <span>{requantizing ? '识别中...' : '重新识别'}</span>
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 text-[12px]">
                    <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {selectedTemplate.structureSummary?.headings?.length ?? 0} 个章节
                    </span>
                    <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {selectedTemplate.structureSummary?.tables?.length ?? 0} 个表格
                    </span>
                    {selectedTemplate.exportRules?.fontFamily && (
                      <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        字体：{selectedTemplate.exportRules.fontFamily}
                      </span>
                    )}
                    {selectedTemplate.exportRules?.headingColor && (
                      <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5">
                        <span>标题主色：{selectedTemplate.exportRules.headingColor}</span>
                        <span
                          className="w-3 h-3 rounded-xs border border-slate-300 inline-block"
                          style={{
                            backgroundColor: selectedTemplate.exportRules.headingColor.startsWith('#')
                              ? selectedTemplate.exportRules.headingColor
                              : `#${selectedTemplate.exportRules.headingColor}`,
                          }}
                        />
                      </span>
                    )}
                    {selectedTemplate.exportRules?.tableHeaderBg && (
                      <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5">
                        <span>表头底色：{selectedTemplate.exportRules.tableHeaderBg}</span>
                        <span
                          className="w-3 h-3 rounded-xs border border-slate-300 inline-block"
                          style={{
                            backgroundColor: selectedTemplate.exportRules.tableHeaderBg.startsWith('#')
                              ? selectedTemplate.exportRules.tableHeaderBg
                              : `#${selectedTemplate.exportRules.tableHeaderBg}`,
                          }}
                        />
                      </span>
                    )}
                    {selectedTemplate.exportRules?.pageHeader && (
                      <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        页眉：{selectedTemplate.exportRules.pageHeader}
                      </span>
                    )}
                    {selectedTemplate.exportRules?.pageFooter && (
                      <span className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        页脚：{selectedTemplate.exportRules.pageFooter}
                      </span>
                    )}
                  </div>
                </div>

                <WordTemplateSettings
                  key={`${selectedTemplate.id}-${selectedTemplate.updatedAt}`}
                  template={selectedTemplate}
                  canEdit={canExport}
                  onApplied={(updated) => {
                    onTemplatesChange((prev) =>
                      prev.map((item) => (item.id === updated.id ? updated : item)),
                    );
                    void loadRevisions(updated.id);
                    onToast({ title: 'Word 套版配置已保存', message: '新报告版本将使用该配置。' });
                  }}
                />
              </div>
            )}
          </form>
        )}
      </section>

      {/* Pure Upload Template Modal */}
      <Modal
        open={uploadOpen}
        onClose={closeUploadModal}
        title="上传报告模板"
        size="md"
        bodyClassName="p-5"
      >
        <form onSubmit={handleUploadTemplate} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
              选择 .docx 或 .md 文件 *
            </label>
            <label className="h-10 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-dashed border-slate-300 dark:border-slate-600 hover:border-brand flex items-center justify-between gap-2 text-[12.5px] text-slate-600 dark:text-slate-300 cursor-pointer">
              <span className="truncate">
                {tplFile ? tplFile.name : '点击选择 .docx 或 .md 模板文件...'}
              </span>
              <Upload className="w-4 h-4 shrink-0 text-brand-text" />
              <input
                type="file"
                accept=".docx,.md,.markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/markdown"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  setTplFile(file);
                  if (file && !tplTitle.trim()) {
                    setTplTitle(file.name.replace(/\.(?:docx|markdown|md)$/i, ''));
                  }
                }}
              />
            </label>
          </div>
          <div className="space-y-1.5">
            <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
              模板名称
            </label>
            <input
              type="text"
              value={tplTitle}
              onChange={(e) => setTplTitle(e.target.value)}
              placeholder="例如：政企标准渗透测试报告模板"
              className="w-full h-9.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:border-brand"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
              模板说明（可选）
            </label>
            <textarea
              rows={2}
              value={tplDesc}
              onChange={(e) => setTplDesc(e.target.value)}
              placeholder="适用范围、章节特点或交付要求..."
              className="w-full p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12.5px] focus:outline-none focus:border-brand"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={closeUploadModal}
              className="h-9 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-[13px] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!tplFile || uploading}
              className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{uploading ? '上传中...' : '创建模板'}</span>
            </button>
          </div>
        </form>
      </Modal>

      {/* Lightweight Revision Rollback Modal */}
      <Modal
        open={historyModalOpen}
        onClose={() => setHistoryModalOpen(false)}
        title={`历史版本 · ${selectedTemplate?.title ?? ''}`}
        size="md"
        bodyClassName="p-0"
      >
        <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[460px] overflow-y-auto">
          {loadingRevisions ? (
            <div className="py-10 text-center text-[12.5px] text-slate-400">加载历史版本中...</div>
          ) : rollbackableRevisions.length === 0 ? (
            <div className="py-10 text-center text-[12.5px] text-slate-400">暂无可恢复的历史版本</div>
          ) : (
            rollbackableRevisions.map((rev) => (
              <div key={rev.id} className="px-5 py-3.5 flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 dark:text-slate-300 shrink-0">
                      {rev.authorType === 'ai' ? 'AI' : '人工'}
                    </span>
                    <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                      {rev.summary}
                    </span>
                  </div>
                  {rev.content && rev.content !== rev.summary && (
                    <p className="text-[12px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {rev.content}
                    </p>
                  )}
                  <div className="text-[11px] text-slate-400">
                    {formatRelativeTime(rev.createdAt)}
                  </div>
                </div>
                {rev.previousSpec !== null && canExport && (
                  <button
                    type="button"
                    disabled={rollingBackId === rev.id}
                    onClick={() => void handleRollbackReview(rev.id)}
                    title="恢复到此修订之前的规范内容"
                    className="shrink-0 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11.5px] font-medium text-slate-600 dark:text-slate-300 hover:border-brand hover:text-brand-text inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{rollingBackId === rev.id ? '恢复中...' : '回滚'}</span>
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </Modal>

      {/* Floating Side-Chat for Report Template AI Optimization */}
      {selectedTemplate && canExport && (
        <SideQuestionPanel
          open={aiChatOpen}
          mode="floating"
          sessionKey={`template:${selectedTemplate.id}`}
          title="报告模板 AI 优化"
          subtitle="对话打磨内容规范与排版配置，支持一键应用"
          contextHint={{
            badge: '报告模板',
            title: selectedTemplate.title,
            subtitle: selectedTemplate.filename,
          }}
          availableModels={sideModels}
          onTemplateApplied={(updated) => {
            onTemplatesChange((prev) =>
              prev.map((item) => (item.id === updated.id ? updated : item)),
            );
            if (selectedTemplate.id === updated.id) {
              setTitleDraft(updated.title);
              setDescDraft(updated.description || '');
              setSpecDraft(updated.markdownSpec || '');
              void loadRevisions(updated.id);
            }
          }}
          onClose={() => setAiChatOpen(false)}
          onToast={onToast}
        />
      )}

      <ConfirmModal
        open={Boolean(pendingDeleteTemplate)}
        onClose={() => setPendingDeleteTemplate(null)}
        onConfirm={() => {
          if (pendingDeleteTemplate) return handleDeleteTemplate(pendingDeleteTemplate);
        }}
        busy={Boolean(deletingId)}
        title="确认删除报告模板"
        description={
          <>
            确定永久删除报告模板「
            <strong className="text-slate-900 dark:text-white">
              {pendingDeleteTemplate?.title}
            </strong>
            」吗？删除后原模板文件与内容规范将不可恢复。
          </>
        }
      />
    </div>
  );
};
