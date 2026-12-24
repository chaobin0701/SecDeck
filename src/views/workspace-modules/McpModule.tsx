import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Edit3,
  Layers,
  Power,
  RefreshCw,
  Search,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { MasterDetailLayout } from '../../components/ui/MasterDetailLayout';
import { ParsedMcpServer } from './types';

export interface McpModuleProps {
  servers: ParsedMcpServer[];
  canManagePlatform: boolean;
  connectingMcpId: string | null;
  onTestMcp: (server: ParsedMcpServer) => Promise<void>;
  onToggleMcp: (server: ParsedMcpServer) => Promise<void>;
  onEditMcp: (server: ParsedMcpServer) => void;
  onDeleteMcp: (server: ParsedMcpServer) => void;
  onCreateMcp: () => void;
}

function getMcpStatusMeta(server: ParsedMcpServer, isConnecting: boolean) {
  if (!server.enabled) {
    return {
      label: '已停用',
      dotClass: 'bg-slate-300 dark:bg-slate-600',
      badgeClass:
        'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500',
    };
  }
  if (isConnecting || server.runtime?.state === 'connecting') {
    return {
      label: '探测中',
      dotClass: 'bg-sky-500 animate-pulse',
      badgeClass:
        'bg-sky-50 dark:bg-sky-950/50 border-sky-200 dark:border-sky-800 text-brand-text dark:text-sky-300',
    };
  }
  if (server.health?.ok === false) {
    return {
      label: '连接异常',
      dotClass: 'bg-rose-500',
      badgeClass:
        'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300',
    };
  }
  if (server.runtime?.state === 'connected') {
    return {
      label: '已连接（运行中）',
      dotClass: 'bg-emerald-500 ring-2 ring-emerald-500/25',
      badgeClass:
        'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
    };
  }
  if (server.health?.ok) {
    return server.transport === 'stdio'
      ? {
          label: '就绪（按需启动）',
          dotClass: 'bg-teal-500',
          badgeClass:
            'bg-teal-50 dark:bg-teal-950/50 border-teal-200 dark:border-teal-800 text-teal-700 dark:text-teal-300',
        }
      : {
          label: '已就绪',
          dotClass: 'bg-emerald-500',
          badgeClass:
            'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300',
        };
  }
  return {
    label: '待检测',
    dotClass: 'bg-amber-400',
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300',
  };
}

function getLifecycleHint(transport: ParsedMcpServer['transport']): string {
  if (transport === 'stdio') {
    return '本地子进程 · 闲置 10 分钟自动休眠释放内存，调用时透明拉起';
  }
  if (transport === 'sse') {
    return 'SSE 长连接 · 空闲自动心跳保活，断连自动自愈重连';
  }
  return '流式 HTTP · 按需探活，断连自动自愈重连';
}

function formatCheckedAt(iso?: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export const McpModule: React.FC<McpModuleProps> = ({
  servers,
  canManagePlatform,
  connectingMcpId,
  onTestMcp,
  onToggleMcp,
  onEditMcp,
  onDeleteMcp,
  onCreateMcp,
}) => {
  const [search, setSearch] = useState('');
  const [showDisabled, setShowDisabled] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const enabledCount = useMemo(() => servers.filter((s) => s.enabled).length, [servers]);
  const disabledCount = servers.length - enabledCount;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return servers.filter((s) => {
      if (showDisabled ? s.enabled : !s.enabled) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.url.toLowerCase().includes(q) ||
        s.command.toLowerCase().includes(q) ||
        s.remark.toLowerCase().includes(q)
      );
    });
  }, [servers, search, showDisabled]);

  useEffect(() => {
    if (selectedId && filtered.some((s) => s.id === selectedId)) return;
    setSelectedId(filtered[0]?.id ?? null);
  }, [filtered, selectedId]);

  const selected = filtered.find((s) => s.id === selectedId) || null;
  const selectedStatus = selected
    ? getMcpStatusMeta(selected, connectingMcpId === selected.id || connectingMcpId === 'all')
    : null;
  const checkedAtLabel = selected ? formatCheckedAt(selected.health?.checkedAt) : null;

  const masterHeader = (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-slate-500 dark:text-slate-400">
        <span>单机实例</span>
        <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
          {enabledCount}/{servers.length} 已启用
        </span>
      </div>
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索 MCP 服务..."
          className="w-full h-8 pl-8 pr-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-brand"
        />
      </div>
      <div className="flex items-center gap-1 bg-slate-100/90 dark:bg-slate-800/80 p-0.5 rounded-lg">
        <button
          type="button"
          onClick={() => setShowDisabled(false)}
          className={`flex-1 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
            !showDisabled
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          已启用 ({enabledCount})
        </button>
        <button
          type="button"
          onClick={() => setShowDisabled(true)}
          className={`flex-1 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
            showDisabled
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
          }`}
        >
          已停用 ({disabledCount})
        </button>
      </div>
    </div>
  );

  const master =
    filtered.length === 0 ? (
      <div className="px-3 py-8 text-center text-[12.5px] text-slate-400">
        {servers.length === 0 ? '暂无 MCP 服务连接' : '没有匹配的 MCP 服务'}
      </div>
    ) : (
      <div className="space-y-0.5">
        {filtered.map((server) => {
          const isActive = server.id === selected?.id;
          const status = getMcpStatusMeta(
            server,
            connectingMcpId === server.id || (connectingMcpId === 'all' && server.enabled),
          );
          return (
            <button
              key={server.id}
              type="button"
              onClick={() => setSelectedId(server.id)}
              title={`${server.name} · ${status.label}`}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-2.5 rounded-lg text-left transition-colors cursor-pointer ${
                isActive
                  ? 'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300'
                  : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className={`w-2 h-2 rounded-full shrink-0 ${status.dotClass}`} />
                <span className="text-[13.5px] font-medium truncate">{server.name}</span>
              </span>
              <span className="inline-flex items-center gap-1 shrink-0">
                <span className="px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-[10.5px] font-mono uppercase text-slate-500">
                  {server.transport}
                </span>
                <span className="text-[11px] font-mono text-slate-400">
                  {server.tools.length}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    );

  const detail = selected && selectedStatus ? (
    <div className="p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11.5px] font-semibold border ${selectedStatus.badgeClass}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${selectedStatus.dotClass}`} />
              {selectedStatus.label}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11.5px] font-mono uppercase">
              {selected.transport}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/50 text-brand-text dark:text-sky-300 text-[11.5px] font-mono">
              {selected.tools.length} 个工具
            </span>
          </div>
          <h2 className="text-[20px] font-bold text-slate-900 dark:text-white">
            {selected.name}
          </h2>
          {selected.remark && (
            <p className="text-[13.5px] text-slate-500 dark:text-slate-400">{selected.remark}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!canManagePlatform || connectingMcpId !== null}
            onClick={() => void onTestMcp(selected)}
            title="重新握手连接并同步最新工具清单"
            className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-300 hover:text-brand-text text-[12.5px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${connectingMcpId === selected.id ? 'animate-spin' : ''}`}
            />
            <span>{connectingMcpId === selected.id ? '同步中...' : '同步工具'}</span>
          </button>
          <button
            type="button"
            disabled={!canManagePlatform || connectingMcpId !== null}
            onClick={() => void onToggleMcp(selected)}
            className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-300 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Power className="w-3.5 h-3.5" />
            <span>{selected.enabled ? '停用' : '启用'}</span>
          </button>
          <button
            type="button"
            disabled={!canManagePlatform}
            onClick={() => onEditMcp(selected)}
            className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-300 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Edit3 className="w-3.5 h-3.5" />
            <span>编辑</span>
          </button>
          <button
            type="button"
            disabled={!canManagePlatform}
            onClick={() => onDeleteMcp(selected)}
            title="删除 MCP 服务"
            className="h-8 w-8 rounded-lg border border-transparent hover:border-rose-200 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-400 hover:text-rose-600 inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Health Status & Lifecycle */}
      <div
        className={`p-3.5 rounded-xl border text-[13px] space-y-1.5 ${
          !selected.health
            ? 'bg-amber-50/60 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-800/60 text-amber-800 dark:text-amber-300'
            : selected.health.ok
              ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {!selected.health ? (
              <Activity className="w-4 h-4 shrink-0" />
            ) : selected.health.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <XCircle className="w-4 h-4 shrink-0" />
            )}
            <span className="min-w-0 break-all font-medium">
              {selected.health
                ? selected.health.message
                : '尚未完成首次工具发现，点击右上角「同步工具」即可探测并导入工具'}
            </span>
          </div>
          {checkedAtLabel && (
            <span className="inline-flex items-center gap-1 text-[11.5px] opacity-75 font-mono shrink-0">
              <Clock className="w-3 h-3" />
              {checkedAtLabel}
            </span>
          )}
        </div>
        <div className="text-[11.5px] opacity-80 pl-6">
          {getLifecycleHint(selected.transport)}
        </div>
      </div>

      {/* Connection Config */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800">
          <div className="text-[11.5px] text-slate-500">
            {selected.transport === 'stdio' ? '启动命令' : '服务地址'}
          </div>
          <div className="text-[13px] font-mono text-slate-900 dark:text-white mt-1 break-all">
            {selected.transport === 'stdio'
              ? `${selected.command} ${selected.args.join(' ')}`.trim()
              : selected.url || '-'}
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800">
          <div className="text-[11.5px] text-slate-500">超时与环境变量</div>
          <div className="text-[13px] font-mono text-slate-900 dark:text-white mt-1">
            超时 {selected.timeoutSec}s · 环境变量 {selected.envVars.length} 项
          </div>
        </div>
      </div>

      {/* Discovered Tools */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-[14px] font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
            <Wrench className="w-4 h-4 text-brand-text" />
            <span>已发现的 MCP 工具 ({selected.tools.length})</span>
          </h3>
        </div>
        {selected.tools.length === 0 ? (
          <div className="p-6 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-[13px] text-slate-400">
            尚未发现工具，点击上方「同步工具」以拉取此 MCP 服务提供的工具清单。
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            {selected.tools.map((tool) => (
              <div key={tool.name} className="px-4 py-3 bg-white dark:bg-slate-900">
                <div className="text-[13.5px] font-mono font-semibold text-slate-900 dark:text-white">
                  {tool.name}
                </div>
                {tool.description && (
                  <div className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                    {tool.description}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  ) : (
    <div className="h-full flex flex-col items-center justify-center p-10 text-center text-slate-400 gap-3">
      <Layers className="w-8 h-8 opacity-40" />
      <div className="text-[14px]">暂无 MCP 服务配置</div>
      {canManagePlatform && (
        <button
          type="button"
          onClick={onCreateMcp}
          className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[13px] font-semibold cursor-pointer"
        >
          添加第一个 MCP 服务器
        </button>
      )}
    </div>
  );

  return (
    <MasterDetailLayout
      masterHeader={masterHeader}
      master={master}
      detail={detail}
    />
  );
};
