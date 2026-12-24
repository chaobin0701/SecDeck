import React, { useCallback, useEffect, useState } from 'react';
import type { RunPreview } from '@sentinelforge/contracts';
import { RefreshCw } from 'lucide-react';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { FormCardSkeleton } from '../components/ui/PageStates';
import { ApiError, apiClient } from '../lib/api-client';
import { CurrentIdentity } from '../types/api';
import { PrimaryNavRoute, ProjectRecord, ToastMessage } from '../types/sentinelforge';

interface AgentDebugViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  projects: ProjectRecord[];
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

export function AgentDebugView({ identity, activeRoute, onNavigate, projects, onToast }: AgentDebugViewProps) {
  const [projectId, setProjectId] = useState<string>('');
  const [preview, setPreview] = useState<RunPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeSectionKey, setActiveSectionKey] = useState('');

  const loadPreview = useCallback(async (selectedProjectId: string) => {
    setLoading(true);
    setError(null);
    try {
      const query = selectedProjectId ? `?projectId=${encodeURIComponent(selectedProjectId)}` : '';
      const result = await apiClient.get<RunPreview>(`/api/v1/agent-run-preview${query}`);
      setPreview(result);
    } catch (err) {
      setPreview(null);
      setError(err instanceof ApiError ? err.message : '加载 Agent 预览失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPreview(projectId);
  }, [loadPreview, projectId]);

  useEffect(() => {
    const sections = preview?.runtime.promptSections ?? [];
    if (!sections.some((section) => section.key === activeSectionKey))
      setActiveSectionKey(sections[0]?.key ?? '');
  }, [activeSectionKey, preview]);

  const promptSections = preview?.runtime.promptSections ?? [];
  const activeSection =
    promptSections.find((section) => section.key === activeSectionKey) ??
    promptSections[0] ??
    null;
  const sectionLabel = (key: string) => {
    if (key === 'platform') return '平台与运行时规则';
    if (key === 'runtime') return '运行时说明';
    if (key === 'project') return '项目动态上下文';
    if (key === 'skill_catalog') return '技能目录';
    if (key === 'instructions') return 'Agent 角色配置';
    if (key.startsWith('skill_')) return `选中技能 ${key.slice(6)}`;
    if (key.startsWith('legacy_')) return `旧版上下文 ${key.slice(7)}`;
    return key;
  };

  return (
    <SystemPageContainer refreshing={loading && Boolean(preview)}>
      <PageHeader
        breadcrumb={[{ label: '能力编排' }, { label: '调试' }]}
        title="Agent 调试"
        subtitle="检查当前主 Agent 在项目会话中实际使用的上下文与能力"
      />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void loadPreview(projectId);
        }}
        className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-[minmax(220px,1fr)_auto] gap-3 items-end">
          <div className="space-y-1.5">
            <label htmlFor="debug-project" className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
              项目
            </label>
            <select
              id="debug-project"
              name="projectId"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
            >
              <option value="">独立会话</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadPreview(projectId)}
              className="h-9 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              type="submit"
              disabled={loading}
              className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-60 text-brand-fg text-[12px] font-semibold cursor-pointer"
            >
              查看预览
            </button>
          </div>
        </div>
      </form>

      {loading && !preview && <FormCardSkeleton fields={4} />}

      {error && !loading && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 dark:bg-rose-950/40 p-4 text-[13px] text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {preview && (
        <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <section className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                <h2 className="text-[13px] font-bold text-slate-900 dark:text-white mb-2">主 Agent</h2>
                <div className="text-[13px] font-semibold">{preview.agent.name}</div>
                <div className="text-[12px] text-slate-500">{preview.agent.description || '无描述'}</div>
              </section>
              <section className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                <h2 className="text-[13px] font-bold text-slate-900 dark:text-white mb-2">项目范围</h2>
                <div className="text-[13px]">{preview.project.name}</div>
                <div className="text-[12px] font-mono text-slate-500 break-all">
                  {preview.project.scope.join(', ') || '无 Scope'}
                </div>
              </section>
              <section className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                <h2 className="text-[13px] font-bold text-slate-900 dark:text-white mb-2">默认模型</h2>
                <div className="text-[13px]">{preview.model.providerName || '未配置服务商'}</div>
                <div className="text-[12px] font-mono text-slate-500">{preview.model.modelName || '未配置模型'}</div>
              </section>
            </div>

            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
                <h2 className="text-[13px] font-bold text-slate-900 dark:text-white">
                  实际 Prompt Sections
                </h2>
                <p className="mt-1 text-[11.5px] text-slate-500">
                  按模型请求顺序展示。Agent 角色配置由 Pi 作为保留的 instructions Section 最后渲染。
                </p>
              </div>
              {promptSections.length > 0 ? (
                <div className="grid min-h-[420px] grid-cols-1 md:grid-cols-[220px_minmax(0,1fr)]">
                  <nav
                    aria-label="Prompt Sections"
                    className="border-b border-slate-200 bg-slate-50/70 p-2 dark:border-slate-800 dark:bg-slate-950/30 md:border-b-0 md:border-r"
                  >
                    <ol className="space-y-1">
                      {promptSections.map((promptSection, index) => (
                        <li key={`${promptSection.key}-${index}`}>
                          <button
                            type="button"
                            aria-pressed={activeSection?.key === promptSection.key}
                            onClick={() => setActiveSectionKey(promptSection.key)}
                            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors ${
                              activeSection?.key === promptSection.key
                                ? 'bg-white font-semibold text-slate-900 shadow-2xs dark:bg-slate-800 dark:text-white'
                                : 'text-slate-600 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-800/70'
                            }`}
                          >
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-slate-200 font-mono text-[10px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                              {index + 1}
                            </span>
                            <span className="min-w-0 flex-1 truncate">
                              {sectionLabel(promptSection.key)}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-slate-400">
                              {promptSection.content.length}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ol>
                  </nav>
                  <div className="min-w-0">
                    {activeSection && (
                      <>
                        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">
                          <code className="text-[11px] text-slate-500">
                            {activeSection.tagged
                              ? `<${activeSection.key}>…</${activeSection.key}>`
                              : activeSection.key}
                          </code>
                          <span className="text-[11px] text-slate-400">
                            {activeSection.content.length.toLocaleString()} 字符
                          </span>
                        </div>
                        <pre
                          role="region"
                          tabIndex={0}
                          aria-label={`${sectionLabel(activeSection.key)} 内容`}
                          className="max-h-[520px] overflow-auto whitespace-pre-wrap break-words p-4 text-[12px] leading-relaxed text-slate-700 dark:text-slate-200"
                        >
                          {activeSection.content || '（空 Section）'}
                        </pre>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="p-4 text-[12px] text-slate-500">
                  当前后端未返回 Prompt Sections。
                </div>
              )}
            </section>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                <h2 className="text-[13px] font-bold mb-3">工具 ({preview.tools.length})</h2>
                <div className="max-h-96 overflow-auto space-y-2">
                  {preview.tools.map((tool) => (
                    <div key={tool.id} className="p-3 rounded-lg border border-slate-100 dark:border-slate-800">
                      <div className="font-semibold text-[13px]">{tool.name}</div>
                      <div className="text-[12px] text-slate-500 line-clamp-2">{tool.description}</div>
                    </div>
                  ))}
                </div>
              </section>
              <section className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4">
                <h2 className="text-[13px] font-bold mb-3">Skills ({preview.skills.length})</h2>
                <div className="max-h-96 overflow-auto space-y-2">
                  {preview.skills.map((skill) => (
                    <div key={skill.id} className="p-3 rounded-lg border border-slate-100 dark:border-slate-800">
                      <div className="font-semibold text-[13px]">{skill.name}</div>
                      <div className="text-[12px] text-slate-500 line-clamp-2">{skill.description || '无描述'}</div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>
        )}
    </SystemPageContainer>
  );
}

export default AgentDebugView;
