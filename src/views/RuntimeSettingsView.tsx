import React, { useCallback, useEffect, useState } from 'react';
import { runtimeSettingsDefaults } from '@sentinelforge/contracts/runtime-defaults';
import { Brain, ChevronDown, Cpu, FileText, Globe, HelpCircle, Loader2, Save, Shield, Wifi } from 'lucide-react';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { ErrorAlert, FormCardSkeleton, PermissionDeniedCard } from '../components/ui/PageStates';
import { ApiError, apiClient } from '../lib/api-client';
import { ApiRuntimeSettings, CurrentIdentity, hasPermission } from '../types/api';
import { PrimaryNavRoute, ToastMessage } from '../types/sentinelforge';

interface RuntimeSettingsViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

const executionFields = [
  {
    key: 'maxLoops',
    label: '单次运行最大步数',
    min: 1,
    max: 999,
    hint: '限制单次 Run 可执行的模型与工具循环次数（1–999），应用于新建任务。',
  },
  {
    key: 'inferenceTimeout',
    label: '模型调用超时（秒）',
    min: 5,
    max: 600,
    hint: '单次大模型推理请求的超时上限（5–600 秒），应用于新建任务。',
  },
  {
    key: 'toolTimeout',
    label: '工具执行超时（秒）',
    min: 1,
    max: 600,
    hint: '全局工具执行超时上限（1–600 秒），与具体工具的超时限制取较小值。',
  },
  {
    key: 'maxConcurrentTasks',
    label: '最大并发任务数',
    min: 1,
    max: 10,
    hint: '工作空间同时运行的任务上限（1–10），应用于新建任务。',
  },
  {
    key: 'toolMemoryLimitMb',
    label: '单命令内存上限（MiB）',
    min: 0,
    max: 16384,
    hint: '单条宿主机命令的最大内存上限（默认 2048 MiB；填 0 关闭内存限制）。Linux 优先走 cgroup v2 硬限制，其他环境自动回退进程树 RSS 监控。',
  },
  {
    key: 'toolPidsLimit',
    label: '单命令进程数上限（PID）',
    min: 0,
    max: 4096,
    hint: '单条宿主机命令允许派生的最大子进程/线程数（默认 256；填 0 关闭进程数限制），防止 Fork 炸弹或失控并发。',
  },
  {
    key: 'workerMaxSteps',
    label: '子 Agent 默认步数上限',
    min: 5,
    max: 50,
    hint: '并行子 Agent 默认最大推理轮次（默认 20，范围 5–50）。触达上限后会自动进入软收尾阶段输出结构化结论，避免零产出。',
  },
  {
    key: 'workerTimeoutSec',
    label: '子 Agent 默认超时（秒）',
    min: 30,
    max: 900,
    hint: '单个并行子 Agent 的默认墙钟超时秒数（默认 300 秒，范围 30–900 秒），最后 30 秒自动切入收尾保护。',
  },
  {
    key: 'sideQuestionMaxSteps',
    label: '旁路问答最大 LLM 请求数',
    min: 1,
    max: 12,
    hint: '旁路问答（问我）单次提问允许的最大模型调用轮次（默认 5，范围 1–12）。开启只读查证工具后，模型可多轮查阅工具日志、漏洞证据与项目资料，最后一轮自动输出结论。',
  },
] as const;

const WEB_SEARCH_BACKENDS = [
  { value: 'ddgs', label: 'DuckDuckGo（免费免 Key）', needsKey: false },
  { value: 'tavily', label: 'Tavily Search API', needsKey: true },
  { value: 'brave', label: 'Brave Search API', needsKey: true },
  { value: 'deepseek', label: 'DeepSeek 官方搜索', needsKey: true },
] as const;

const RUNTIME_TOGGLES = [
  {
    key: 'enableAskUser',
    label: '交互式提问',
    hint: '允许 AI 遇到关键决策分叉或缺失必要输入时，主动发起选择题/自定义输入提问。',
  },
  {
    key: 'enableGenerativeForm',
    label: '生成式表单',
    hint: '允许 AI 在回复末尾渲染可交互表单，用户填写提交后自动拼接为消息发送。',
  },
  {
    key: 'enableTaskProgress',
    label: '长任务进度与锚定摘要',
    hint: '允许 AI 在 3 个及以上阶段的复杂长任务中维护进度条与上下文锚定摘要（简单任务不触发）。',
  },
  {
    key: 'enableAutoTitle',
    label: '首轮智能命名',
    hint: '首轮对话完成时，由 AI 根据用户意图自动精炼会话标题；后续对话与手动改名后不再修改。',
  },
] as const;

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
const RETRY_COUNT_OPTIONS = [1, 2, 3, 4, 5] as const;
const THINKING_LEVEL_OPTIONS = [
  { value: 'off', label: '关闭' },
  { value: 'low', label: '轻量' },
  { value: 'medium', label: '均衡' },
  { value: 'high', label: '深度' },
] as const;
const WORKER_THINKING_POLICY_OPTIONS = [
  { value: 'downgrade', label: '自动降一档（推荐）' },
  { value: 'inherit', label: '跟随主对话' },
  { value: 'low', label: '固定轻量' },
  { value: 'off', label: '固定关闭' },
] as const;
const SIDE_QUESTION_TOOL_MODE_OPTIONS = [
  { value: 'readonly', label: '只读查证（推荐：项目证据 + 工具日志 + 技能）' },
  { value: 'readonly_files', label: '只读查证 + 会话产物（可额外读 output/）' },
  { value: 'none', label: '仅纯问答（不调用工具）' },
] as const;

function isValidRuntimeSettings(config: ApiRuntimeSettings): boolean {
  return (
    executionFields.every((field) => {
      const value = config[field.key];
      return Number.isInteger(value) && value >= field.min && value <= field.max;
    }) &&
    Number.isInteger(config.maxRetries) &&
    config.maxRetries >= 1 &&
    config.maxRetries <= 5 &&
    THINKING_LEVEL_OPTIONS.some((item) => item.value === (config.defaultThinkingLevel ?? 'medium')) &&
    WORKER_THINKING_POLICY_OPTIONS.some((item) => item.value === (config.workerThinkingPolicy ?? 'downgrade')) &&
    SIDE_QUESTION_TOOL_MODE_OPTIONS.some((item) => item.value === (config.sideQuestionToolMode ?? 'readonly')) &&
    LOG_LEVELS.includes(config.logLevel) &&
    config.systemInstructions.length <= 50000
  );
}

export function RuntimeSettingsView({
  identity,
  onToast,
}: RuntimeSettingsViewProps) {
  const canManage = hasPermission(identity, 'platform:manage');
  const [config, setConfig] = useState<ApiRuntimeSettings>(runtimeSettingsDefaults);
  const [savedConfig, setSavedConfig] = useState<ApiRuntimeSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [openHintKey, setOpenHintKey] = useState<string | null>(null);
  const [apiKeyDrafts, setApiKeyDrafts] = useState<{
    tavily?: string;
    brave?: string;
    deepseek?: string;
  }>({});
  const [testingSearch, setTestingSearch] = useState(false);
  const [searchTestResult, setSearchTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [limitsExpanded, setLimitsExpanded] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setForbidden(false);
    try {
      const saved = await apiClient.get<ApiRuntimeSettings>('/api/v1/runtime-settings');
      setConfig(saved);
      setSavedConfig(saved);
    } catch (error) {
      setForbidden(error instanceof ApiError && error.status === 403);
      setLoadError(error instanceof Error ? error.message : '加载运行参数失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const hasApiKeyDraft = Object.keys(apiKeyDrafts).length > 0;
  const changed =
    savedConfig !== null &&
    (JSON.stringify(config) !== JSON.stringify(savedConfig) || hasApiKeyDraft);

  const handleTestWebSearch = async () => {
    setTestingSearch(true);
    setSearchTestResult(null);
    const backend = config.webSearchBackend ?? 'ddgs';
    const draftKey =
      backend !== 'ddgs' ? apiKeyDrafts[backend as 'tavily' | 'brave' | 'deepseek'] : undefined;
    try {
      const res = await apiClient.post<{
        ok: boolean;
        backend: string;
        resultCount: number;
        latencyMs: number;
        sampleTitle?: string;
        message?: string;
      }>('/api/v1/runtime-settings/web-search/test', {
        backend,
        proxy: config.webSearchProxy ?? '',
        ...(draftKey ? { apiKey: draftKey } : {}),
      });
      if (res.ok) {
        setSearchTestResult({
          ok: true,
          message: `连接成功（${res.latencyMs}ms，返回 ${res.resultCount} 条结果${res.sampleTitle ? `，如「${res.sampleTitle.slice(0, 36)}」` : ''}）`,
        });
      } else {
        setSearchTestResult({
          ok: false,
          message: res.message || '连接失败，请检查 Key 或代理设置',
        });
      }
    } catch (error) {
      setSearchTestResult({
        ok: false,
        message: error instanceof Error ? error.message : '测试请求失败',
      });
    } finally {
      setTestingSearch(false);
    }
  };

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManage || !savedConfig || saving) return;
    if (!isValidRuntimeSettings(config)) {
      onToast({ title: '请检查参数', message: '请填写范围内的整数。', variant: 'error' });
      return;
    }
    setSaving(true);
    try {
      const patch: Record<string, unknown> = Object.fromEntries(
        Object.entries(config).filter(
          ([key, value]) =>
            key !== 'webSearchKeyStatus' &&
            value !== savedConfig[key as keyof ApiRuntimeSettings]
        )
      );
      if (hasApiKeyDraft) {
        patch.webSearchApiKeys = apiKeyDrafts;
      }
      const saved = await apiClient.put<ApiRuntimeSettings>('/api/v1/runtime-settings', patch);
      setConfig(saved);
      setSavedConfig(saved);
      setApiKeyDrafts({});
      onToast({ title: '运行参数已保存', message: '新任务使用更新后的参数。' });
    } catch (error) {
      onToast({
        title: '保存运行参数失败',
        message: error instanceof Error ? error.message : '请稍后重试',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const renderHint = (key: string, label: string, hint: string) => {
    const hintOpen = openHintKey === key;
    return (
      <div
        className="relative inline-flex items-center group/tip"
        onMouseLeave={() => setOpenHintKey((prev) => (prev === key ? null : prev))}
      >
        <button
          type="button"
          aria-label={`${label} 说明`}
          aria-expanded={hintOpen}
          onClick={() => setOpenHintKey((prev) => (prev === key ? null : key))}
          className="inline-flex items-center justify-center text-slate-400 hover:text-brand-text dark:hover:text-sky-400 transition-colors cursor-pointer"
        >
          <HelpCircle className="w-3.5 h-3.5" />
        </button>
        <div
          role="tooltip"
          className={`absolute left-0 bottom-full mb-2 z-30 w-[min(16rem,calc(100vw-2rem))] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-200 shadow-lg transition-opacity ${
            hintOpen
              ? 'opacity-100 pointer-events-auto'
              : 'opacity-0 pointer-events-none group-hover/tip:opacity-100'
          }`}
        >
          {hint}
        </div>
      </div>
    );
  };

  const executionFieldMap = Object.fromEntries(executionFields.map((f) => [f.key, f])) as Record<
    (typeof executionFields)[number]['key'],
    (typeof executionFields)[number]
  >;

  const renderNumericField = (key: (typeof executionFields)[number]['key']) => {
    const field = executionFieldMap[key];
    return (
      <div key={field.key} className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <label
            htmlFor={`runtime-${field.key}`}
            className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100"
          >
            {field.label}
          </label>
          {renderHint(field.key, field.label, field.hint)}
        </div>
        <input
          id={`runtime-${field.key}`}
          type="number"
          required
          min={field.min}
          max={field.max}
          step={1}
          value={Number.isFinite(config[field.key]) ? config[field.key] : ''}
          onChange={(event) =>
            setConfig({ ...config, [field.key]: event.target.valueAsNumber })
          }
          className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-[13px] text-slate-900 dark:text-white focus:outline-none focus:border-brand"
        />
      </div>
    );
  };

  return (
    <SystemPageContainer>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader
          breadcrumb={[{ label: '能力编排' }, { label: '运行参数' }]}
          title="运行参数"
        />
        {!loading && !forbidden && !loadError && canManage && (
          <button
            type="submit"
            form="runtime-settings-form"
            disabled={saving || !changed}
            className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? '保存中...' : '保存配置'}</span>
          </button>
        )}
      </div>

      <div className="max-w-5xl">
        {loading ? (
          <FormCardSkeleton fields={4} />
        ) : forbidden || !canManage ? (
          <PermissionDeniedCard
            title="无运行参数管理权限"
            description="当前账号暂无运行参数管理权限，需要 platform:manage 权限。"
          />
        ) : loadError ? (
          <ErrorAlert message={loadError} onRetry={() => void load()} />
        ) : (
          <form id="runtime-settings-form" onSubmit={save} className="space-y-4">
            <fieldset disabled={saving} className="space-y-4 disabled:opacity-60">
              <legend className="sr-only">运行参数配置</legend>

              {/* Card 1: 推理与对话体验 */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-2xs space-y-4">
                <div className="flex items-center gap-2">
                  <Brain className="w-4 h-4 text-brand-text dark:text-sky-400" />
                  <span className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                    推理与对话体验
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        id="runtime-default-thinking-label"
                        className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100"
                      >
                        主对话默认思考强度
                      </span>
                      {renderHint(
                        'defaultThinkingLevel',
                        '主对话默认思考强度',
                        '新发起对话时的默认推理深度（可在对话输入框随时覆盖）：关闭最低延迟、轻量适合常规排查、均衡适合日常渗透、深度适合复杂越权与代码审计。'
                      )}
                    </div>
                    <div
                      role="radiogroup"
                      aria-labelledby="runtime-default-thinking-label"
                      className="grid grid-cols-4 gap-1.5 h-9"
                    >
                      {THINKING_LEVEL_OPTIONS.map((opt) => {
                        const selected = (config.defaultThinkingLevel ?? 'medium') === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() =>
                              setConfig({
                                ...config,
                                defaultThinkingLevel: opt.value,
                              })
                            }
                            className={`rounded-lg border text-[12px] font-semibold transition-colors cursor-pointer ${
                              selected
                                ? 'border-brand bg-brand text-brand-fg shadow-2xs'
                                : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-brand/60'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        id="runtime-max-retries-label"
                        className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100"
                      >
                        异常自动重试次数
                      </span>
                      {renderHint(
                        'maxRetries',
                        '异常自动重试次数',
                        '当模型服务超时、触发限流 (429)、返回 5xx 或流式连接中断时，从当前断点自动退避重试的上限（1–5 次，默认 3 次），不会重新开始整个任务；只读 HTTP/MCP 工具超时也会复用该次数。'
                      )}
                    </div>
                    <div
                      role="radiogroup"
                      aria-labelledby="runtime-max-retries-label"
                      className="grid grid-cols-5 gap-1.5 h-9"
                    >
                      {RETRY_COUNT_OPTIONS.map((count) => {
                        const selected = (config.maxRetries ?? 3) === count;
                        return (
                          <button
                            key={count}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => setConfig({ ...config, maxRetries: count })}
                            className={`rounded-lg border text-[12.5px] font-mono font-semibold transition-colors cursor-pointer ${
                              selected
                                ? 'border-brand bg-brand text-brand-fg shadow-2xs'
                                : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-brand/60'
                            }`}
                          >
                            {count}次
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {RUNTIME_TOGGLES.map((item) => {
                    const enabled = config[item.key] !== false;
                    return (
                      <div
                        key={item.key}
                        className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/70 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 px-3 py-2"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                            {item.label}
                          </span>
                          {renderHint(item.key, item.label, item.hint)}
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          aria-label={item.label}
                          onClick={() =>
                            setConfig({
                              ...config,
                              [item.key]: !enabled,
                            })
                          }
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                            enabled
                              ? 'bg-brand dark:bg-sky-600'
                              : 'bg-slate-300 dark:bg-slate-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                              enabled ? 'translate-x-4.5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Card 2: 子 Agent 与旁路问答 */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-2xs space-y-4">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-brand-text dark:text-sky-400" />
                  <span className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                    子 Agent 与旁路问答
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <label
                        htmlFor="runtime-worker-thinking-policy"
                        className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100"
                      >
                        子 Agent 思考策略
                      </label>
                      {renderHint(
                        'workerThinkingPolicy',
                        '子 Agent 思考策略',
                        '并发拉起子任务（侦察/校验/整理）时的思考强度降档策略。默认「自动降一档」（如主对话深度 → 子任务均衡），有效控制并发 Token 消耗与超时风险。'
                      )}
                    </div>
                    <select
                      id="runtime-worker-thinking-policy"
                      value={config.workerThinkingPolicy ?? 'downgrade'}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          workerThinkingPolicy:
                            e.target.value as ApiRuntimeSettings['workerThinkingPolicy'],
                        })
                      }
                      className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[12.5px] text-slate-900 dark:text-white focus:outline-none focus:border-brand"
                    >
                      {WORKER_THINKING_POLICY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {renderNumericField('workerMaxSteps')}
                  {renderNumericField('workerTimeoutSec')}
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1.5 sm:col-span-2">
                    <div className="flex items-center gap-1.5">
                      <label
                        htmlFor="runtime-side-question-tool-mode"
                        className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100"
                      >
                        旁路问答工具模式
                      </label>
                      {renderHint(
                        'sideQuestionToolMode',
                        '旁路问答工具模式',
                        '控制旁路问答（问我）是否可调用只读查询工具按需核查主会话工具日志、子 Agent 回执、漏洞证据、图谱节点与项目资料。所有工具均严格只读，不会干扰主任务状态。'
                      )}
                    </div>
                    <select
                      id="runtime-side-question-tool-mode"
                      value={config.sideQuestionToolMode ?? 'readonly'}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          sideQuestionToolMode:
                            e.target.value as ApiRuntimeSettings['sideQuestionToolMode'],
                        })
                      }
                      className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[12.5px] text-slate-900 dark:text-white focus:outline-none focus:border-brand"
                    >
                      {SIDE_QUESTION_TOOL_MODE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {renderNumericField('sideQuestionMaxSteps')}
                </div>
              </div>

              {/* Card 3: 执行限制与系统防护（可折叠） */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs overflow-hidden">
                <button
                  type="button"
                  onClick={() => setLimitsExpanded((v) => !v)}
                  className="w-full flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-left hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <Shield className="w-4 h-4 text-brand-text dark:text-sky-400" />
                    <span className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                      执行限制与系统防护
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="hidden sm:inline-flex items-center gap-2 text-[11.5px] font-mono text-slate-500 dark:text-slate-400">
                      <span>步数 {config.maxLoops}</span>
                      <span>·</span>
                      <span>并发 {config.maxConcurrentTasks}</span>
                      <span>·</span>
                      <span>内存 {config.toolMemoryLimitMb} MiB</span>
                      <span>·</span>
                      <span>日志 {config.logLevel}</span>
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 transition-transform ${
                        limitsExpanded ? 'rotate-180' : ''
                      }`}
                    />
                  </div>
                </button>

                {limitsExpanded && (
                  <div className="px-5 pb-5 pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {renderNumericField('maxLoops')}
                    {renderNumericField('inferenceTimeout')}
                    {renderNumericField('toolTimeout')}
                    {renderNumericField('maxConcurrentTasks')}
                    {renderNumericField('toolMemoryLimitMb')}
                    {renderNumericField('toolPidsLimit')}

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <label
                          htmlFor="runtime-log-level"
                          className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100"
                        >
                          日志级别
                        </label>
                        {renderHint(
                          'logLevel',
                          '日志级别',
                          '控制 API 与 Runtime 服务输出的日志详细程度。'
                        )}
                      </div>
                      <select
                        id="runtime-log-level"
                        value={config.logLevel}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            logLevel: e.target.value as ApiRuntimeSettings['logLevel'],
                          })
                        }
                        className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-[13px] text-slate-900 dark:text-white focus:outline-none focus:border-brand"
                      >
                        {LOG_LEVELS.map((lv) => (
                          <option key={lv} value={lv}>
                            {lv}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            </fieldset>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-2xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-brand-text dark:text-sky-400" />
                  <span className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                    联网搜索与公网抓取
                  </span>
                  {renderHint(
                    'webSearch',
                    '联网搜索总开关',
                    '开启后，同时在 Agent 配置中勾选「允许联网搜索」的角色可使用 web_search 与 web_fetch 检索 CVE、PoC 与公开文档。'
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={testingSearch || saving}
                    onClick={() => void handleTestWebSearch()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[12px] font-medium text-slate-700 dark:text-slate-200 hover:border-brand/60 transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {testingSearch ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Wifi className="w-3.5 h-3.5" />
                    )}
                    测试连通性
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(config.webSearchEnabled)}
                    aria-label="启用联网搜索"
                    onClick={() =>
                      setConfig({
                        ...config,
                        webSearchEnabled: !config.webSearchEnabled,
                      })
                    }
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      config.webSearchEnabled
                        ? 'bg-brand dark:bg-sky-600'
                        : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        config.webSearchEnabled ? 'translate-x-4.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="runtime-web-search-backend"
                    className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100"
                  >
                    搜索引擎后端
                  </label>
                  <select
                    id="runtime-web-search-backend"
                    disabled={saving}
                    value={config.webSearchBackend ?? 'ddgs'}
                    onChange={(e) => {
                      setSearchTestResult(null);
                      setConfig({
                        ...config,
                        webSearchBackend: e.target.value as ApiRuntimeSettings['webSearchBackend'],
                      });
                    }}
                    className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[12.5px] text-slate-900 dark:text-white focus:outline-none focus:border-brand"
                  >
                    {WEB_SEARCH_BACKENDS.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="runtime-web-search-key"
                      className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100"
                    >
                      搜索引擎 API Key
                    </label>
                    {config.webSearchBackend &&
                      config.webSearchBackend !== 'ddgs' &&
                      config.webSearchKeyStatus?.[
                        config.webSearchBackend as 'tavily' | 'brave' | 'deepseek'
                      ] && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                          <Shield className="w-3 h-3" /> 已加密存储
                        </span>
                      )}
                  </div>
                  {config.webSearchBackend === 'ddgs' || !config.webSearchBackend ? (
                    <div className="h-9 px-3 rounded-lg border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 flex items-center text-[12px] text-slate-500">
                      DuckDuckGo 无需配置 API Key
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <input
                        id="runtime-web-search-key"
                        type="password"
                        disabled={saving}
                        value={
                          apiKeyDrafts[
                            config.webSearchBackend as 'tavily' | 'brave' | 'deepseek'
                          ] ?? ''
                        }
                        placeholder={
                          config.webSearchKeyStatus?.[
                            config.webSearchBackend as 'tavily' | 'brave' | 'deepseek'
                          ]
                            ? '留空保持已存密钥，输入新密钥可覆盖'
                            : `输入 ${config.webSearchBackend.toUpperCase()} API Key`
                        }
                        onChange={(e) => {
                          const backendKey = config.webSearchBackend as
                            | 'tavily'
                            | 'brave'
                            | 'deepseek';
                          setApiKeyDrafts((prev) => ({
                            ...prev,
                            [backendKey]: e.target.value,
                          }));
                        }}
                        className="flex-1 h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[12.5px] text-slate-900 dark:text-white focus:outline-none focus:border-brand"
                      />
                      {config.webSearchKeyStatus?.[
                        config.webSearchBackend as 'tavily' | 'brave' | 'deepseek'
                      ] && (
                        <button
                          type="button"
                          onClick={() => {
                            const backendKey = config.webSearchBackend as
                              | 'tavily'
                              | 'brave'
                              | 'deepseek';
                            setApiKeyDrafts((prev) => ({ ...prev, [backendKey]: '' }));
                          }}
                          className="h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11.5px] text-slate-500 hover:text-rose-600 cursor-pointer"
                        >
                          清除
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="runtime-web-search-proxy"
                    className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100"
                  >
                    独立搜索代理（可选）
                  </label>
                  <input
                    id="runtime-web-search-proxy"
                    type="text"
                    disabled={saving}
                    value={config.webSearchProxy ?? ''}
                    placeholder="http://127.0.0.1:7890 或 socks5://..."
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        webSearchProxy: e.target.value,
                      })
                    }
                    className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-[12px] text-slate-900 dark:text-white focus:outline-none focus:border-brand"
                  />
                </div>
              </div>

              {searchTestResult && (
                <div
                  className={`rounded-lg px-3 py-2 text-[12px] ${
                    searchTestResult.ok
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                      : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                  }`}
                >
                  {searchTestResult.message}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-2xs space-y-2.5">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-brand-text dark:text-sky-400" />
                <label
                  htmlFor="runtime-system-instructions"
                  className="text-[13.5px] font-bold text-slate-900 dark:text-white"
                >
                  平台固定补充规则
                </label>
                {renderHint(
                  'systemInstructions',
                  '平台固定补充规则',
                  '每次执行任务时自动注入的系统级约定提示词，对所有角色生效。'
                )}
              </div>
              <textarea
                id="runtime-system-instructions"
                required
                rows={10}
                disabled={saving}
                value={config.systemInstructions}
                onChange={(event) =>
                  setConfig({ ...config, systemInstructions: event.target.value })
                }
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-3.5 text-[12.5px] leading-relaxed font-mono text-slate-900 dark:text-white focus:outline-none focus:border-brand"
              />
            </div>
          </form>
        )}
      </div>
    </SystemPageContainer>
  );
}
