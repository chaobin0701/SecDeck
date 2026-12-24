import React, { useEffect, useMemo, useState } from 'react';
import { Check, Globe, Lock, Plus, Users, X } from 'lucide-react';
import { Modal } from './ui/Modal';
import { apiClient, ApiError } from '../lib/api-client';
import {
  ApiMemberDirectoryItem,
  ApiProject,
  ApiProjectTemplate,
  CurrentIdentity,
  hasPermission,
} from '../types/api';
import { ProjectRecord, ProjectVisibility, ToastMessage } from '../types/sentinelforge';
import { mapApiProjectToRecord } from '../lib/mappers';
import { parseTargetListInput } from '../utils/projectTargets';

export interface ProjectFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  project?: ProjectRecord | null;
  identity?: CurrentIdentity | null;
  readOnly?: boolean;
  onClose: () => void;
  onSaved: (saved: ProjectRecord, mode: 'create' | 'edit') => void | Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

const VISIBILITY_OPTIONS: Array<{
  id: ProjectVisibility;
  label: string;
  desc: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    id: 'workspace',
    label: '全员可见',
    desc: '团队内所有成员均可访问与协作',
    icon: Globe,
  },
  {
    id: 'shared',
    label: '指定成员',
    desc: '仅创建者与选定的协作成员可见',
    icon: Users,
  },
  {
    id: 'private',
    label: '仅自己',
    desc: '仅自己（及管理员）可见，不打扰他人',
    icon: Lock,
  },
];

export const ProjectFormModal: React.FC<ProjectFormModalProps> = ({
  open,
  mode,
  project,
  identity,
  readOnly = false,
  onClose,
  onSaved,
  onToast,
}) => {
  const [name, setName] = useState('');
  const [targets, setTargets] = useState<string[]>([]);
  const [targetDraft, setTargetDraft] = useState('');
  const [visibility, setVisibility] = useState<ProjectVisibility>('workspace');
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [directory, setDirectory] = useState<ApiMemberDirectoryItem[]>([]);
  const [memberSearch, setMemberSearch] = useState('');
  const [goal, setGoal] = useState('');
  const [constraints, setConstraints] = useState('');
  const [remark, setRemark] = useState('');
  const [saving, setSaving] = useState(false);

  // Project templates (create mode)
  const [templates, setTemplates] = useState<ApiProjectTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [pendingTemplate, setPendingTemplate] = useState<ApiProjectTemplate | null>(null);

  const isAdmin =
    identity?.user.roleId === 'admin' || hasPermission(identity, 'members:manage');
  const canManageVisibility =
    !readOnly &&
    (mode === 'create' ||
      !project?.createdBy ||
      project.createdBy === identity?.user.id ||
      isAdmin);

  useEffect(() => {
    if (!open) return;
    if (mode === 'edit' && project) {
      setName(project.name || '');
      const initialTargets = Array.from(
        new Set(
          [
            ...(project.allowedTargets || []),
            ...(project.endpoint ? [project.endpoint] : []),
          ]
            .map((t) => t.trim())
            .filter(Boolean)
        )
      );
      setTargets(initialTargets);
      setTargetDraft('');
      setVisibility(project.visibility || 'workspace');
      setMemberIds(project.memberIds || []);
      setMemberSearch('');
      setGoal(project.goal || '');
      setConstraints(project.constraints || '');
      setRemark(project.remark || '');
      setSelectedTemplateId('');
      setPendingTemplate(null);
    } else {
      setName('');
      setTargets([]);
      setTargetDraft('');
      setVisibility('workspace');
      setMemberIds([]);
      setMemberSearch('');
      setGoal('');
      setConstraints('');
      setRemark('');
      setSelectedTemplateId('');
      setPendingTemplate(null);
    }
  }, [open, mode, project]);

  useEffect(() => {
    if (!open || mode !== 'create' || readOnly) return;
    let alive = true;
    void apiClient
      .get<{ data: ApiProjectTemplate[] }>('/api/v1/project-templates')
      .then((res) => {
        if (alive) setTemplates(res.data || []);
      })
      .catch(() => {
        // ignore template fetch error
      });
    return () => {
      alive = false;
    };
  }, [open, mode, readOnly]);

  const applyTemplateValues = (tpl: ApiProjectTemplate) => {
    setSelectedTemplateId(tpl.id);
    if (tpl.defaultProjectName.trim()) {
      setName(tpl.defaultProjectName.trim());
    }
    setGoal(tpl.goal || '');
    setConstraints(tpl.constraints || '');
    setRemark(tpl.remark || '');
    setPendingTemplate(null);
  };

  const handleSelectTemplate = (templateId: string) => {
    if (!templateId) {
      setSelectedTemplateId('');
      return;
    }
    const tpl = templates.find((t) => t.id === templateId);
    if (!tpl) return;
    const hasExistingContent = Boolean(
      name.trim() || goal.trim() || constraints.trim() || remark.trim()
    );
    if (hasExistingContent) {
      setPendingTemplate(tpl);
    } else {
      applyTemplateValues(tpl);
    }
  };

  useEffect(() => {
    if (!open || visibility !== 'shared' || directory.length > 0) return;
    let alive = true;
    void apiClient
      .get<{ data: ApiMemberDirectoryItem[] }>('/api/v1/members/directory')
      .then((res) => {
        if (alive) setDirectory(res.data || []);
      })
      .catch(() => {
        // ignore directory fetch failures
      });
    return () => {
      alive = false;
    };
  }, [open, visibility, directory.length]);

  const selectableMembers = useMemo(() => {
    const ownerId = mode === 'edit' ? project?.createdBy : identity?.user.id;
    const q = memberSearch.trim().toLowerCase();
    return directory.filter((m) => {
      if (ownerId && m.id === ownerId) return false;
      if (!q) return true;
      return m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q);
    });
  }, [directory, memberSearch, mode, project?.createdBy, identity?.user.id]);

  const toggleMember = (userId: string) => {
    if (!canManageVisibility) return;
    setMemberIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const commitTargetDraft = () => {
    const parsed = parseTargetListInput(targetDraft);
    if (parsed.length === 0) return;
    setTargets((prev) => Array.from(new Set([...prev, ...parsed])));
    setTargetDraft('');
  };

  const handleRemoveTarget = (target: string) => {
    setTargets((prev) => prev.filter((item) => item !== target));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || saving || !name.trim()) return;
    const pendingTargets = parseTargetListInput(targetDraft);
    const finalTargets = Array.from(new Set([...targets, ...pendingTargets]));
    const primaryEndpoint = finalTargets[0] || '';
    setSaving(true);
    try {
      let apiResult: ApiProject;
      if (mode === 'edit' && project) {
        apiResult = await apiClient.patch<ApiProject>(
          `/api/v1/projects/${encodeURIComponent(project.id)}`,
          {
            name: name.trim(),
            endpoint: primaryEndpoint,
            allowedTargets: finalTargets,
            goal: goal.trim(),
            constraints: constraints.trim(),
            remark: remark.trim(),
            ...(canManageVisibility
              ? {
                  visibility,
                  memberIds: visibility === 'shared' ? memberIds : [],
                }
              : {}),
          }
        );
      } else {
        apiResult = await apiClient.post<ApiProject>('/api/v1/projects', {
          name: name.trim(),
          endpoint: primaryEndpoint,
          allowedTargets: finalTargets,
          visibility,
          memberIds: visibility === 'shared' ? memberIds : [],
          goal: goal.trim(),
          constraints: constraints.trim(),
          remark: remark.trim(),
        });
      }
      const mapped = mapApiProjectToRecord(apiResult);
      await onSaved(mapped, mode);
      onClose();
    } catch (err) {
      onToast({
        title: mode === 'edit' ? '保存项目失败' : '创建项目失败',
        message: err instanceof ApiError ? err.message : '操作失败，请稍后重试',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={mode === 'edit' ? (readOnly ? '查看项目设置' : '编辑项目设置') : '新建评估项目'}
      size="lg"
      bodyClassName="p-5 max-h-[82vh] overflow-y-auto"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Project Template Selector (Create Mode) */}
        {mode === 'create' && !readOnly && (
          <div className="space-y-1.5">
            <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
              项目模板（可选）
            </label>
            <select
              value={selectedTemplateId}
              onChange={(e) => handleSelectTemplate(e.target.value)}
              className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[14px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand cursor-pointer"
            >
              <option value="">不使用模板</option>
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="space-y-1.5">
          <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
            项目名称 *
          </label>
          <input
            type="text"
            required
            autoFocus={!readOnly}
            disabled={readOnly}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：XX 集团 2026 授权渗透测试"
            className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[14px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand disabled:opacity-70"
          />
        </div>

        {/* Visibility & Collaborators */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
              可见范围
            </label>
            {!canManageVisibility && mode === 'edit' && (
              <span className="text-[11.5px] text-slate-400">
                仅项目创建者或管理员可调整可见范围
              </span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {VISIBILITY_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = visibility === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={!canManageVisibility}
                  onClick={() => setVisibility(opt.id)}
                  title={opt.desc}
                  className={`h-9 px-3 rounded-xl border inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold transition-all ${
                    active
                      ? 'border-brand bg-sky-50/80 dark:bg-sky-950/50 text-brand-text dark:text-sky-300 shadow-2xs'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-slate-300'
                  } ${!canManageVisibility ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          {visibility === 'shared' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/60 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  选择协作成员（已选 {memberIds.length} 人）
                </span>
                <input
                  type="text"
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  placeholder="搜索同事姓名或邮箱..."
                  className="h-7.5 w-44 px-2.5 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] focus:outline-none focus:border-brand"
                />
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1">
                {selectableMembers.length === 0 ? (
                  <p className="text-[12px] text-slate-400 py-2 text-center">
                    暂无可选的其他团队成员
                  </p>
                ) : (
                  selectableMembers.map((m) => {
                    const checked = memberIds.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={!canManageVisibility}
                        onClick={() => toggleMember(m.id)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] transition-colors ${
                          checked
                            ? 'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 font-medium'
                            : 'hover:bg-white dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                        } ${!canManageVisibility ? 'cursor-not-allowed' : 'cursor-pointer'}`}
                      >
                        <span className="truncate">
                          {m.name}
                          <span className="ml-1.5 text-[11px] text-slate-400">{m.email}</span>
                        </span>
                        <span
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                            checked
                              ? 'bg-brand border-brand text-white'
                              : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" />}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        <div className="space-y-2">
          <label className="block text-[13px] font-semibold text-slate-700 dark:text-slate-200">
            关联目标
          </label>

          {!readOnly && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={targetDraft}
                onChange={(e) => setTargetDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitTargetDraft();
                  }
                }}
                onPaste={(e) => {
                  const text = e.clipboardData.getData('text');
                  if (/[\n,;，；]/.test(text)) {
                    e.preventDefault();
                    const parsed = parseTargetListInput(text);
                    if (parsed.length > 0) {
                      setTargets((prev) => Array.from(new Set([...prev, ...parsed])));
                    }
                  }
                }}
                placeholder="https://example.com"
                className="flex-1 h-9.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13.5px] font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand"
              />
              <button
                type="button"
                onClick={commitTargetDraft}
                disabled={!targetDraft.trim()}
                className="h-9.5 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加</span>
              </button>
            </div>
          )}

          {targets.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-0.5 max-h-32 overflow-y-auto">
              {targets.map((target) => (
                <span
                  key={target}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-50/80 dark:bg-sky-950/50 border border-sky-200/80 dark:border-sky-800/70 text-[12.5px] font-mono text-brand-text dark:text-sky-300"
                >
                  <Globe className="w-3 h-3 shrink-0 opacity-75" />
                  <span className="max-w-[320px] truncate">{target}</span>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => handleRemoveTarget(target)}
                      className="text-sky-500 hover:text-rose-500 cursor-pointer"
                      aria-label={`移除目标 ${target}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
            测试目标（可选）
          </label>
          <textarea
            rows={3}
            disabled={readOnly}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="例如：重点验证核心业务接口越权（IDOR）、登录鉴权绕过与高危注入..."
            className="w-full min-h-[84px] p-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand resize-y disabled:opacity-75"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
            操作约束（可选）
          </label>
          <textarea
            rows={3}
            disabled={readOnly}
            value={constraints}
            onChange={(e) => setConstraints(e.target.value)}
            placeholder="例如：禁止删库或破坏性写操作、禁止高频爆破、仅限授权靶标内只读验证..."
            className="w-full min-h-[84px] p-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand resize-y disabled:opacity-75"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
              备注说明（可选）
            </label>
            <span className="text-[11.5px] text-slate-400">
              支持记录多站点说明、测试账号与交接背景
            </span>
          </div>
          <textarea
            rows={4}
            disabled={readOnly}
            value={remark}
            onChange={(e) => setRemark(e.target.value)}
            placeholder="例如：各站点测试账号 / Cookie 说明、业务背景与其他注意事项..."
            className="w-full min-h-[96px] p-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand resize-y disabled:opacity-75"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-[13px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            {readOnly ? '关闭' : '取消'}
          </button>
          {!readOnly && (
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[13px] font-semibold cursor-pointer disabled:opacity-60"
            >
              {saving ? '保存中...' : mode === 'edit' ? '保存修改' : '确认创建'}
            </button>
          )}
        </div>
      </form>

      {/* Overwrite Confirmation Modal when applying template onto non-empty form */}
      <Modal
        open={Boolean(pendingTemplate)}
        onClose={() => setPendingTemplate(null)}
        title="确认覆盖当前内容"
        size="sm"
        bodyClassName="p-5 space-y-4"
      >
        <p className="text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
          当前表单已填写部分内容。应用模板「
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {pendingTemplate?.name}
          </span>
          」将覆盖现有的项目名称、测试目标、操作约束与备注说明，是否继续？
        </p>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setPendingTemplate(null)}
            className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => pendingTemplate && applyTemplateValues(pendingTemplate)}
            className="h-8.5 px-3.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold cursor-pointer"
          >
            确认覆盖
          </button>
        </div>
      </Modal>
    </Modal>
  );
};
