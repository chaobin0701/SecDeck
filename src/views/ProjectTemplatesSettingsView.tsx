import React, { useCallback, useEffect, useState } from 'react';
import {
  BookTemplate,
  Loader2,
  Pencil,
  Plus,
  Save,
  ShieldAlert,
  Target,
  Trash2,
} from 'lucide-react';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { ConfirmModal, Modal } from '../components/ui/Modal';
import { apiClient, ApiError } from '../lib/api-client';
import { ApiProjectTemplate, CurrentIdentity, hasPermission } from '../types/api';
import { PrimaryNavRoute, ToastMessage } from '../types/sentinelforge';

interface ProjectTemplatesSettingsViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

interface TemplateFormState {
  name: string;
  description: string;
  defaultProjectName: string;
  goal: string;
  constraints: string;
  remark: string;
}

const EMPTY_FORM: TemplateFormState = {
  name: '',
  description: '',
  defaultProjectName: '',
  goal: '',
  constraints: '',
  remark: '',
};

export const ProjectTemplatesSettingsView: React.FC<ProjectTemplatesSettingsViewProps> = ({
  identity,
  onToast,
}) => {
  const canWrite = hasPermission(identity, 'projects:write');
  const [templates, setTemplates] = useState<ApiProjectTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<TemplateFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{ data: ApiProjectTemplate[] }>('/api/v1/project-templates');
      setTemplates(res.data ?? []);
    } catch (err) {
      onToast({
        title: '加载项目模板库失败',
        message: err instanceof ApiError ? err.message : '请稍后重试',
        variant: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setModalOpen(true);
  };

  const openEdit = (tpl: ApiProjectTemplate) => {
    setEditingId(tpl.id);
    setForm({
      name: tpl.name,
      description: tpl.description || '',
      defaultProjectName: tpl.defaultProjectName || '',
      goal: tpl.goal || '',
      constraints: tpl.constraints || '',
      remark: tpl.remark || '',
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || saving || !form.name.trim()) return;
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
        defaultProjectName: form.defaultProjectName.trim(),
        goal: form.goal.trim(),
        constraints: form.constraints.trim(),
        remark: form.remark.trim(),
      };
      if (editingId) {
        const updated = await apiClient.patch<ApiProjectTemplate>(
          `/api/v1/project-templates/${encodeURIComponent(editingId)}`,
          payload,
        );
        setTemplates((prev) => prev.map((item) => (item.id === editingId ? updated : item)));
        onToast({ title: '模板已更新', message: `「${updated.name}」已保存。`, variant: 'success' });
      } else {
        const created = await apiClient.post<ApiProjectTemplate>(
          '/api/v1/project-templates',
          payload,
        );
        setTemplates((prev) => [created, ...prev]);
        onToast({
          title: '模板已创建',
          message: `「${created.name}」可在新建项目时一键套用。`,
          variant: 'success',
        });
      }
      setModalOpen(false);
    } catch (err) {
      onToast({
        title: '保存模板失败',
        message: err instanceof ApiError ? err.message : '操作失败，请稍后重试',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const [pendingDeleteTemplate, setPendingDeleteTemplate] = useState<ApiProjectTemplate | null>(null);
  const [deletingTemplate, setDeletingTemplate] = useState(false);

  const handleDelete = (tpl: ApiProjectTemplate) => {
    if (!canWrite) return;
    setPendingDeleteTemplate(tpl);
  };

  const confirmDelete = async () => {
    if (!pendingDeleteTemplate || deletingTemplate) return;
    setDeletingTemplate(true);
    try {
      await apiClient.delete(
        `/api/v1/project-templates/${encodeURIComponent(pendingDeleteTemplate.id)}`,
      );
      setTemplates((prev) => prev.filter((item) => item.id !== pendingDeleteTemplate.id));
      onToast({
        title: '已删除模板',
        message: `「${pendingDeleteTemplate.name}」已移除。`,
        variant: 'success',
      });
      setPendingDeleteTemplate(null);
    } catch (err) {
      onToast({
        title: '删除失败',
        message: err instanceof ApiError ? err.message : '无法删除模板',
        variant: 'error',
      });
    } finally {
      setDeletingTemplate(false);
    }
  };

  return (
    <SystemPageContainer>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader
          breadcrumb={[{ label: '能力编排' }, { label: '项目模板库' }]}
          title="项目模板库"
          subtitle="维护常用的安全评估项目预设（默认名称、测试目标、操作约束与备注），新建项目时可一键套用并覆盖。"
        />
        {canWrite && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[13px] font-semibold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>新建模板</span>
          </button>
        )}
      </div>

      {loading ? (
        <div className="py-16 flex items-center justify-center gap-2 text-[13px] text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>加载项目模板...</span>
        </div>
      ) : templates.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 py-14 text-center space-y-2">
          <BookTemplate className="w-7 h-7 mx-auto text-slate-300 dark:text-slate-600" />
          <div className="text-[13.5px] font-medium text-slate-700 dark:text-slate-200">
            暂无项目模板
          </div>
          <p className="text-[12px] text-slate-400">
            点击右上角「新建模板」添加常用渗透测试或代码审计模板。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col justify-between gap-3"
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <BookTemplate className="w-4 h-4 text-brand-text shrink-0" />
                      <h3 className="text-[14.5px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {tpl.name}
                      </h3>
                    </div>
                    {tpl.description && (
                      <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
                        {tpl.description}
                      </p>
                    )}
                    {tpl.defaultProjectName && (
                      <div className="mt-1.5 inline-flex items-center gap-1 rounded bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                        默认项目名：{tpl.defaultProjectName}
                      </div>
                    )}
                  </div>
                  {canWrite && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(tpl)}
                        title="编辑模板"
                        className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-brand-text cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(tpl)}
                        title="删除模板"
                        className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {tpl.goal && (
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800 p-2.5">
                    <div className="flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 mb-1">
                      <Target className="w-3 h-3" />
                      <span>测试目标</span>
                    </div>
                    <p className="whitespace-pre-wrap line-clamp-3 text-[12px] text-slate-600 dark:text-slate-300">
                      {tpl.goal}
                    </p>
                  </div>
                )}

                {tpl.constraints && (
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800 p-2.5">
                    <div className="flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300 mb-1">
                      <ShieldAlert className="w-3 h-3" />
                      <span>操作约束</span>
                    </div>
                    <p className="whitespace-pre-wrap line-clamp-3 text-[12px] text-slate-600 dark:text-slate-300">
                      {tpl.constraints}
                    </p>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingId ? '编辑项目模板' : '新建项目模板'}
        size="lg"
        bodyClassName="p-5 max-h-[82vh] overflow-y-auto"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
                模板名称 *
              </label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="例如：Web / API 常规渗透评估"
                className="w-full h-9.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13.5px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
                默认项目名称（选填，套用时覆盖）
              </label>
              <input
                type="text"
                value={form.defaultProjectName}
                onChange={(e) => setForm((f) => ({ ...f, defaultProjectName: e.target.value }))}
                placeholder="例如：XX 业务线安全评估项目"
                className="w-full h-9.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13.5px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
              模板简述（选填）
            </label>
            <input
              type="text"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="简短说明适用场景..."
              className="w-full h-9.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
              默认测试目标
            </label>
            <textarea
              rows={4}
              value={form.goal}
              onChange={(e) => setForm((f) => ({ ...f, goal: e.target.value }))}
              placeholder="套用模板时自动填入的测试目标..."
              className="w-full p-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand resize-y"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
              默认操作约束
            </label>
            <textarea
              rows={4}
              value={form.constraints}
              onChange={(e) => setForm((f) => ({ ...f, constraints: e.target.value }))}
              placeholder="套用模板时自动填入的操作约束..."
              className="w-full p-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand resize-y"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
              默认备注（选填）
            </label>
            <textarea
              rows={3}
              value={form.remark}
              onChange={(e) => setForm((f) => ({ ...f, remark: e.target.value }))}
              placeholder="套用模板时自动填入的备注说明..."
              className="w-full p-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand resize-y"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="h-9 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-[13px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving || !form.name.trim()}
              className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[13px] font-semibold disabled:opacity-60 cursor-pointer"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>{saving ? '保存中...' : '保存模板'}</span>
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(pendingDeleteTemplate)}
        onClose={() => setPendingDeleteTemplate(null)}
        onConfirm={confirmDelete}
        busy={deletingTemplate}
        title="确认删除项目模板"
        description={
          <>
            确定删除项目模板「
            <strong className="text-slate-900 dark:text-white">
              {pendingDeleteTemplate?.name}
            </strong>
            」吗？此操作不可恢复，但不影响已基于该模板创建的项目。
          </>
        }
      />
    </SystemPageContainer>
  );
};
