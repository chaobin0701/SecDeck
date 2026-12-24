import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Lock,
  RefreshCw,
  Search,
  Shield,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import { apiClient, ApiError } from '../../lib/api-client';
import { ApiHostCliItem, ApiHostCliResponse } from '../../types/api';
import { ToastMessage } from '../../types/sentinelforge';
import { MasterDetailLayout } from '../../components/ui/MasterDetailLayout';
import { ParsedTool } from './types';

export interface ToolsModuleProps {
  tools: ParsedTool[];
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

type SelectedItem =
  | { kind: 'tool'; id: string }
  | { kind: 'cli'; name: string };

const CLI_CATEGORY_LABEL: Record<ApiHostCliItem['category'], string> = {
  runtime: '运行环境',
  recon: '网络与资产',
  web: 'Web 安全',
  api: 'API 与协议',
  code: '代码审计',
  report: '报告与取证',
  mobile: '移动端逆向',
  utility: '辅助处理',
};

export const ToolsModule: React.FC<ToolsModuleProps> = ({ tools, onToast }) => {
  const [search, setSearch] = useState('');
  const [showUnavailableCli, setShowUnavailableCli] = useState(false);
  const [hostCli, setHostCli] = useState<ApiHostCliResponse | null>(null);
  const [loadingCli, setLoadingCli] = useState(false);
  const [selected, setSelected] = useState<SelectedItem | null>(null);

  const fetchHostCli = async (notify = false) => {
    setLoadingCli(true);
    try {
      const res = await apiClient.get<ApiHostCliResponse>('/api/v1/tools/host-cli');
      setHostCli(res);
      if (notify) {
        onToast({
          title: '宿主机 CLI 体检完成',
          message: `已检测到 ${res.installedCount} / ${res.totalCount} 项可用命令行工具。`,
        });
      }
    } catch (err) {
      if (notify) {
        onToast({
          title: 'CLI 体检失败',
          message: err instanceof ApiError ? err.message : '无法连接 Runtime 探测宿主机工具',
          variant: 'error',
        });
      }
    } finally {
      setLoadingCli(false);
    }
  };

  useEffect(() => {
    void fetchHostCli(false);
  }, []);

  // Exclude MCP-discovered tools here (they belong to the MCP module)
  const nonMcpTools = useMemo(
    () => tools.filter((t) => t.adapter !== 'mcp' && !t.id.startsWith('mcp-tool-')),
    [tools]
  );

  const q = search.trim().toLowerCase();

  const piCoreTools = useMemo(
    () =>
      showUnavailableCli
        ? []
        : nonMcpTools.filter(
            (t) =>
              t.adapter === 'native' &&
              (!q || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q))
          ),
    [nonMcpTools, q, showUnavailableCli]
  );

  const sfPlatformTools = useMemo(
    () =>
      showUnavailableCli
        ? []
        : nonMcpTools.filter(
            (t) =>
              t.adapter === 'builtin' &&
              (!q || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q))
          ),
    [nonMcpTools, q, showUnavailableCli]
  );

  const customTools = useMemo(
    () =>
      nonMcpTools.filter(
        (t) =>
          t.adapter === 'cli' &&
          (showUnavailableCli ? !t.enabled : t.enabled) &&
          (!q || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q))
      ),
    [nonMcpTools, q, showUnavailableCli]
  );

  const filteredClis = useMemo(() => {
    const list = (hostCli?.data || []).filter((item) =>
      showUnavailableCli ? !item.installed : item.installed
    );
    if (!q) return list;
    return list.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
    );
  }, [hostCli, q, showUnavailableCli]);

  useEffect(() => {
    const visibleToolIds = new Set([
      ...piCoreTools.map((t) => t.id),
      ...sfPlatformTools.map((t) => t.id),
      ...customTools.map((t) => t.id),
    ]);
    const visibleCliNames = new Set(filteredClis.map((c) => c.name));
    if (selected?.kind === 'tool' && visibleToolIds.has(selected.id)) return;
    if (selected?.kind === 'cli' && visibleCliNames.has(selected.name)) return;
    if (piCoreTools.length > 0) {
      setSelected({ kind: 'tool', id: piCoreTools[0].id });
    } else if (sfPlatformTools.length > 0) {
      setSelected({ kind: 'tool', id: sfPlatformTools[0].id });
    } else if (customTools.length > 0) {
      setSelected({ kind: 'tool', id: customTools[0].id });
    } else if (filteredClis.length > 0) {
      setSelected({ kind: 'cli', name: filteredClis[0].name });
    } else {
      setSelected(null);
    }
  }, [selected, piCoreTools, sfPlatformTools, customTools, filteredClis]);

  const selectedTool =
    selected?.kind === 'tool' ? nonMcpTools.find((t) => t.id === selected.id) || null : null;
  const selectedCli =
    selected?.kind === 'cli'
      ? (hostCli?.data || []).find((c) => c.name === selected.name) || null
      : null;

  const masterHeader = (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-500 dark:text-slate-400">
        <span>内核工具 {piCoreTools.length + sfPlatformTools.length}</span>
        <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
          CLI 就绪 {hostCli?.installedCount ?? 0}/{hostCli?.totalCount ?? 0}
        </span>
      </div>
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索核心工具或宿主机 CLI..."
          className="w-full h-8 pl-8 pr-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-brand"
        />
      </div>
      <div className="flex items-center gap-1 bg-slate-100/90 dark:bg-slate-800/80 p-0.5 rounded-lg">
        <button
          type="button"
          onClick={() => setShowUnavailableCli(false)}
          className={`flex-1 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
            !showUnavailableCli
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          可用 ({hostCli?.installedCount ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setShowUnavailableCli(true)}
          className={`flex-1 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
            showUnavailableCli
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          未安装 ({Math.max(0, (hostCli?.totalCount ?? 0) - (hostCli?.installedCount ?? 0))})
        </button>
      </div>
      <button
        type="button"
        disabled={loadingCli}
        onClick={() => void fetchHostCli(true)}
        className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-sky-300 text-[12px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
      >
        <RefreshCw className={`w-3.5 h-3.5 text-brand-text ${loadingCli ? 'animate-spin' : ''}`} />
        <span>
          {loadingCli
            ? '正在检测宿主机 CLI...'
            : `刷新宿主机 CLI 体检 (${hostCli?.installedCount ?? 0}/${hostCli?.totalCount ?? 0})`}
        </span>
      </button>
    </div>
  );

  const renderToolRow = (tool: ParsedTool) => {
    const isActive = selected?.kind === 'tool' && selected.id === tool.id;
    return (
      <button
        key={tool.id}
        type="button"
        onClick={() => setSelected({ kind: 'tool', id: tool.id })}
        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
          isActive
            ? 'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 font-semibold'
            : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
          <span className="text-[13px] font-mono truncate">{tool.name}</span>
        </span>
        {tool.adapter !== 'cli' && (
          <Lock className="w-3 h-3 text-slate-400 shrink-0" />
        )}
      </button>
    );
  };

  const master = (
    <div className="space-y-4">
      {piCoreTools.length > 0 && (
        <div className="space-y-0.5">
          <div className="px-2 py-1 text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span>Pi 核心底座（锁定）</span>
            <span className="font-mono">{piCoreTools.length}</span>
          </div>
          {piCoreTools.map(renderToolRow)}
        </div>
      )}

      {sfPlatformTools.length > 0 && (
        <div className="space-y-0.5">
          <div className="px-2 py-1 text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span>SF 平台工具（锁定）</span>
            <span className="font-mono">{sfPlatformTools.length}</span>
          </div>
          {sfPlatformTools.map(renderToolRow)}
        </div>
      )}

      <div className="space-y-0.5">
        <div className="px-2 py-1 text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between">
          <span>宿主机 CLI 探针</span>
          <span className="font-mono">
            {filteredClis.filter((c) => c.installed).length}/{filteredClis.length}
          </span>
        </div>
        {filteredClis.map((cli) => {
          const isActive = selected?.kind === 'cli' && selected.name === cli.name;
          return (
            <button
              key={cli.name}
              type="button"
              onClick={() => setSelected({ kind: 'cli', name: cli.name })}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                isActive
                  ? 'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 font-semibold'
                  : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    cli.installed ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                  }`}
                />
                <span className="text-[13px] font-mono truncate">{cli.name}</span>
              </span>
              <span
                className={`text-[11px] shrink-0 ${
                  cli.installed ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                }`}
              >
                {cli.installed ? '就绪' : '未装'}
              </span>
            </button>
          );
        })}
      </div>

      {customTools.length > 0 && (
        <div className="space-y-0.5">
          <div className="px-2 py-1 text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span>历史自定义扩展</span>
            <span className="font-mono">{customTools.length}</span>
          </div>
          {customTools.map(renderToolRow)}
        </div>
      )}
    </div>
  );

  const detail = (() => {
    if (selectedTool) {
      const isCoreLocked = selectedTool.adapter === 'native' || selectedTool.adapter === 'builtin';
      return (
        <div className="p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11.5px] font-semibold">
                  <Lock className="w-3 h-3" />
                  <span>
                    {selectedTool.adapter === 'native'
                      ? 'Pi 原生底座 · 锁定常开'
                      : isCoreLocked
                        ? 'SecDeck 核心工具 · 锁定常开'
                        : '历史自定义工具'}
                  </span>
                </span>
                {selectedTool.requiresApproval && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-[11.5px] font-medium">
                    <Shield className="w-3 h-3" />
                    <span>需审批策略校验</span>
                  </span>
                )}
                {selectedTool.readOnly && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11.5px]">
                    只读安全
                  </span>
                )}
              </div>
              <h2 className="text-[20px] font-bold font-mono text-slate-900 dark:text-white">
                {selectedTool.name}
              </h2>
              <p className="text-[14px] text-slate-600 dark:text-slate-300 leading-relaxed">
                {selectedTool.description || '内置核心工具'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: '执行器', value: selectedTool.executor },
              { label: '超时上限', value: `${selectedTool.timeoutSec}s` },
              { label: '速率限制', value: `${selectedTool.rateLimit} 次/分` },
              { label: '项目 Scope 约束', value: selectedTool.scopeRequired ? '强制校验' : '按权限' },
            ].map((meta) => (
              <div
                key={meta.label}
                className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800"
              >
                <div className="text-[11.5px] text-slate-500">{meta.label}</div>
                <div className="text-[13.5px] font-semibold font-mono text-slate-900 dark:text-white mt-0.5">
                  {meta.value}
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <h3 className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100">
              参数契约（JSON Schema · 只读）
            </h3>
            <pre className="p-4 rounded-xl bg-slate-950 text-sky-100 text-[12.5px] font-mono overflow-x-auto leading-relaxed">
              {JSON.stringify(selectedTool.parameters || {}, null, 2)}
            </pre>
          </div>
        </div>
      );
    }

    if (selectedCli) {
      return (
        <div className="p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {selectedCli.installed ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11.5px] font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>宿主机已就绪</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 text-[11.5px] font-medium">
                    <XCircle className="w-3.5 h-3.5" />
                    <span>未检测到可执行文件</span>
                  </span>
                )}
                <span className="px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/50 text-brand-text dark:text-sky-300 text-[11.5px] font-medium">
                  {CLI_CATEGORY_LABEL[selectedCli.category]}
                </span>
              </div>
              <h2 className="text-[20px] font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <span>{selectedCli.label}</span>
                <code className="text-[14px] font-mono text-slate-500">({selectedCli.name})</code>
              </h2>
              <p className="text-[14px] text-slate-600 dark:text-slate-300">
                {selectedCli.description}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800">
              <div className="text-[11.5px] text-slate-500">解析路径</div>
              <div className="text-[13px] font-mono text-slate-900 dark:text-white mt-1 break-all">
                {selectedCli.path || '未在宿主机 PATH 中找到'}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800">
              <div className="text-[11.5px] text-slate-500">检测版本</div>
              <div className="text-[13px] font-mono text-slate-900 dark:text-white mt-1 truncate">
                {selectedCli.version || (selectedCli.installed ? '已安装（无标准版本输出）' : '-')}
              </div>
            </div>
          </div>

          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900 space-y-2">
            <div className="text-[13px] font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <Terminal className="w-4 h-4 text-brand-text" />
              <span>Agent 调用方式（自动通过 bash 组合执行）</span>
            </div>
            <p className="text-[12.5px] text-slate-500 dark:text-slate-400">
              已就绪的宿主机 CLI 会在每次任务启动时自动注入运行时上下文清单，核心 Agent 无需额外配置即可直接通过 <code className="font-mono">bash</code> 调用，无需手工编写 JSON 参数表单。
            </p>
            <pre className="p-3 rounded-lg bg-slate-950 text-sky-100 text-[12.5px] font-mono overflow-x-auto">
              {selectedCli.usageHint}
            </pre>
          </div>
        </div>
      );
    }

    return (
      <div className="h-full flex flex-col items-center justify-center p-10 text-center text-slate-400 gap-2">
        <Wrench className="w-8 h-8 opacity-40" />
        <div className="text-[14px]">在左侧选择任意核心工具或宿主机 CLI 查看详情</div>
      </div>
    );
  })();

  return (
    <MasterDetailLayout
      masterHeader={masterHeader}
      master={master}
      detail={detail}
    />
  );
};
