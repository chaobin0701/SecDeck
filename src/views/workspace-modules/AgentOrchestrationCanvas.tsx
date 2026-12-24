import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Cpu,
  Database,
  GitBranch,
  Globe,
  Link2,
  Link2Off,
  Loader2,
  Maximize2,
  Plug,
  Settings2,
  Shield,
  Sparkles,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiClient, ApiError } from '../../lib/api-client';
import { ApiAgentCapabilitiesResponse, ApiAgentCapabilityItem } from '../../types/api';
import { InfoTooltip } from '../../components/ui/Primitives';
import { ToastMessage } from '../../types/sentinelforge';
import { ParsedAgent, ParsedMcpServer, ParsedSkill, ParsedTool } from './types';

export interface AgentCapabilitySummary {
  enabledSkillCount: number;
  totalSkillCount: number;
  sampleSkillNames: string[];
  enabledMcpNames: string[];
  disabledToolCount: number;
  totalToolCount: number;
  hasCustomRules: boolean;
}

interface TopologyApiResponse {
  mainAgentId: string | null;
  summaries: Record<string, AgentCapabilitySummary>;
  totals: {
    skills: number;
    tools: number;
    mcpServers: number;
  };
}

interface AgentOrchestrationCanvasProps {
  agents: ParsedAgent[];
  mainAgent: ParsedAgent | null;
  tools: ParsedTool[];
  skills: ParsedSkill[];
  mcpServers: ParsedMcpServer[];
  canManagePlatform: boolean;
  onSelectAgentConfig: (agentId: string, tab?: 'basic' | 'prompt' | 'tools' | 'skills' | 'mcp') => void;
  onRefreshAgents: () => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

const SUB_ACCENT_PALETTE = [
  {
    accent: 'from-sky-500 to-cyan-500',
    stroke: '#0284c7',
    badge: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800',
    dot: 'bg-sky-500',
  },
  {
    accent: 'from-indigo-500 to-violet-500',
    stroke: '#4f46e5',
    badge: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800',
    dot: 'bg-indigo-500',
  },
  {
    accent: 'from-amber-500 to-orange-500',
    stroke: '#d97706',
    badge: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
    dot: 'bg-amber-500',
  },
  {
    accent: 'from-emerald-500 to-teal-500',
    stroke: '#059669',
    badge: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
    dot: 'bg-emerald-500',
  },
] as const;

function subAccent(idx: number) {
  return SUB_ACCENT_PALETTE[idx % SUB_ACCENT_PALETTE.length];
}

const THINKING_LABEL: Record<string, string> = {
  off: '关闭思考',
  low: '轻量思考',
  medium: '均衡思考',
  high: '深度思考',
};

function bezierPath(x1: number, y1: number, x2: number, y2: number) {
  const dx = Math.max(Math.abs(x2 - x1) * 0.48, 56);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export const AgentOrchestrationCanvas: React.FC<AgentOrchestrationCanvasProps> = ({
  agents,
  mainAgent,
  tools,
  skills,
  mcpServers,
  canManagePlatform,
  onSelectAgentConfig,
  onRefreshAgents,
  onToast,
}) => {
  const activeAgents = useMemo(() => agents.filter((a) => !a.archived), [agents]);
  const mainAgents = useMemo(
    () =>
      activeAgents
        .filter((a) => a.agentRole === 'main')
        .sort((a, b) => {
          if (a.id === mainAgent?.id) return -1;
          if (b.id === mainAgent?.id) return 1;
          if (a.allowSubAgents !== b.allowSubAgents) return a.allowSubAgents ? -1 : 1;
          return a.name.localeCompare(b.name, 'zh-CN');
        }),
    [activeAgents, mainAgent?.id],
  );
  const subAgents = useMemo(
    () =>
      activeAgents
        .filter((a) => a.agentRole === 'sub')
        .sort((a, b) => {
          const order = { recon: 0, verify: 1, report: 2 };
          if (order[a.workerPreset] !== order[b.workerPreset]) {
            return order[a.workerPreset] - order[b.workerPreset];
          }
          return a.name.localeCompare(b.name, 'zh-CN');
        }),
    [activeAgents],
  );

  const [focusedMainId, setFocusedMainId] = useState<string>(
    () =>
      mainAgents.find((a) => a.allowSubAgents)?.id ||
      mainAgent?.id ||
      mainAgents[0]?.id ||
      '',
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [hoveredSubId, setHoveredSubId] = useState<string | null>(null);
  const [topology, setTopology] = useState<TopologyApiResponse | null>(null);
  const [loadingTopo, setLoadingTopo] = useState(false);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  // Read-only inspector drawer state (overview / enabled tools / enabled skills / enabled MCPs)
  const [inspectorTab, setInspectorTab] = useState<'overview' | 'tools' | 'skills' | 'mcp'>('overview');
  const [inspectorCapItems, setInspectorCapItems] = useState<ApiAgentCapabilityItem[]>([]);
  const [inspectorCapLoading, setInspectorCapLoading] = useState(false);

  useEffect(() => {
    if (!mainAgents.some((a) => a.id === focusedMainId) && mainAgents.length > 0) {
      setFocusedMainId(mainAgents.find((a) => a.allowSubAgents)?.id || mainAgents[0].id);
    }
  }, [mainAgents, focusedMainId]);

  const fetchTopology = async () => {
    setLoadingTopo(true);
    try {
      const res = await apiClient.get<TopologyApiResponse>('/api/v1/orchestrations/topology');
      setTopology(res);
    } catch {
      // Non-blocking fallback
    } finally {
      setLoadingTopo(false);
    }
  };

  useEffect(() => {
    void fetchTopology();
  }, [agents.length, focusedMainId]);

  const focusedMain = useMemo(
    () => mainAgents.find((a) => a.id === focusedMainId) ?? mainAgents[0] ?? null,
    [mainAgents, focusedMainId],
  );

  const isSubAuthorized = (sub: ParsedAgent): boolean => {
    if (!focusedMain || !focusedMain.allowSubAgents || !sub.enabled) return false;
    if (focusedMain.subAgentAccessMode === 'selected') {
      return focusedMain.allowedSubAgentIds.includes(sub.id);
    }
    return true;
  };

  const handleToggleOrchestrationEnabled = async () => {
    if (!focusedMain || !canManagePlatform || mutatingId) return;
    setMutatingId(focusedMain.id);
    try {
      await apiClient.put(`/api/v1/resources/agents/${encodeURIComponent(focusedMain.id)}`, {
        name: focusedMain.name,
        enabled: focusedMain.enabled,
        config: {
          ...focusedMain.rawConfig,
          allowSubAgents: !focusedMain.allowSubAgents,
        },
      });
      await onRefreshAgents();
      await fetchTopology();
      onToast({
        title: !focusedMain.allowSubAgents ? '已开启多 Agent 编排' : '已切换为单兵模式',
        message: `「${focusedMain.name}」编排状态已实时更新。`,
      });
    } catch (err) {
      onToast({
        title: '更新失败',
        message: err instanceof ApiError ? err.message : '无法更新主控编排开关',
        variant: 'error',
      });
    } finally {
      setMutatingId(null);
    }
  };

  const handleToggleSubAuthorization = async (sub: ParsedAgent) => {
    if (!focusedMain || !canManagePlatform || mutatingId) return;
    setMutatingId(sub.id);
    try {
      const currentlyEnabledSubs = subAgents.filter((s) => s.enabled).map((s) => s.id);
      const currentAllowed =
        focusedMain.subAgentAccessMode === 'selected'
          ? focusedMain.allowedSubAgentIds
          : currentlyEnabledSubs;
      const isConnected = focusedMain.allowSubAgents && currentAllowed.includes(sub.id);
      const nextAllowed = isConnected
        ? currentAllowed.filter((id) => id !== sub.id)
        : Array.from(new Set([...currentAllowed, sub.id]));

      await apiClient.put(`/api/v1/resources/agents/${encodeURIComponent(focusedMain.id)}`, {
        name: focusedMain.name,
        enabled: focusedMain.enabled,
        config: {
          ...focusedMain.rawConfig,
          allowSubAgents: true,
          subAgentAccessMode: 'selected',
          allowedSubAgentIds: nextAllowed,
        },
      });
      await onRefreshAgents();
      await fetchTopology();
      onToast({
        title: isConnected ? '已断开子 Agent 授权连线' : '已授权调用该子 Agent',
        message: `主控「${focusedMain.name}」${isConnected ? '不再调用' : '现在可调用'}「${sub.name}」。`,
      });
    } catch (err) {
      onToast({
        title: '更新授权连线失败',
        message: err instanceof ApiError ? err.message : '无法保存白名单变更',
        variant: 'error',
      });
    } finally {
      setMutatingId(null);
    }
  };

  // Layout geometry
  const SUB_CARD_W = 290;
  const SUB_CARD_H = 124;
  const SUB_GAP = 22;
  const MAIN_X = 48;
  const MAIN_W = 280;
  const MAIN_H = 178;
  const SUB_X = 452;
  const HUB_X = 858;
  const HUB_W = 248;

  const subCount = Math.max(subAgents.length, 1);
  const totalSubHeight = subCount * SUB_CARD_H + (subCount - 1) * SUB_GAP;
  const canvasHeight = Math.max(totalSubHeight + 100, 480);
  const canvasWidth = 1156;
  const subStartY = Math.max(46, Math.round((canvasHeight - totalSubHeight) / 2));
  const mainY = Math.round((canvasHeight - MAIN_H) / 2);

  const mainOutX = MAIN_X + MAIN_W;
  const mainOutY = mainY + MAIN_H / 2;

  const hubCards = [
    {
      id: 'hub-skills',
      title: '专属技能隔离池',
      subtitle: `${topology?.totals.skills ?? 0} 项启用 Skill · 按子 Agent 独立授权`,
      icon: Sparkles,
      accent: 'text-violet-600 dark:text-violet-400',
      border: 'border-violet-200/80 dark:border-violet-800/70',
      bg: 'bg-violet-50/40 dark:bg-violet-950/20',
      y: Math.round(canvasHeight / 2 - 156),
    },
    {
      id: 'hub-mcp',
      title: 'MCP 扩展能力总线',
      subtitle:
        mcpServers.filter((m) => m.enabled).length > 0
          ? mcpServers
              .filter((m) => m.enabled)
              .map((m) => m.name)
              .join(' · ')
          : `${mcpServers.length} 个已预置（可在 MCP 管理启用）`,
      icon: Plug,
      accent: 'text-sky-600 dark:text-sky-400',
      border: 'border-sky-200/80 dark:border-sky-800/70',
      bg: 'bg-sky-50/40 dark:bg-sky-950/20',
      y: Math.round(canvasHeight / 2 - 44),
    },
    {
      id: 'hub-blackboard',
      title: '项目共享黑板',
      subtitle: 'Goals · 约束 · 双图谱 · 情报 · 漏洞（主控审核落库）',
      icon: Database,
      accent: 'text-emerald-600 dark:text-emerald-400',
      border: 'border-emerald-200/80 dark:border-emerald-800/70',
      bg: 'bg-emerald-50/40 dark:bg-emerald-950/20',
      y: Math.round(canvasHeight / 2 + 68),
    },
  ];
  const HUB_H = 88;

  const authorizedCount = subAgents.filter((s) => isSubAuthorized(s)).length;
  const selectedAgentObj = useMemo(
    () => activeAgents.find((a) => a.id === selectedNodeId) ?? null,
    [activeAgents, selectedNodeId],
  );

  useEffect(() => {
    setInspectorTab('overview');
    if (!selectedAgentObj) {
      setInspectorCapItems([]);
      return;
    }
    let cancelled = false;
    setInspectorCapLoading(true);
    apiClient
      .get<ApiAgentCapabilitiesResponse>(
        `/api/v1/agents/${encodeURIComponent(selectedAgentObj.id)}/capabilities`,
      )
      .then((res) => {
        if (!cancelled) setInspectorCapItems(res.items ?? []);
      })
      .catch(() => {
        if (!cancelled) setInspectorCapItems([]);
      })
      .finally(() => {
        if (!cancelled) setInspectorCapLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedAgentObj?.id]);

  const inspectorCapMap = useMemo(() => {
    const map = new Map<string, ApiAgentCapabilityItem>();
    for (const item of inspectorCapItems) {
      map.set(`${item.resourceKind}:${item.resourceId}:${item.subToolName}`, item);
    }
    return map;
  }, [inspectorCapItems]);

  const inspectorEnabledTools = useMemo(() => {
    return tools
      .filter((t) => {
        if (t.adapter === 'mcp' || !t.enabled) return false;
        const rule =
          inspectorCapMap.get(`tool:${t.id}:`) ?? inspectorCapMap.get(`tool:${t.name}:`);
        return rule ? rule.enabled : true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [tools, inspectorCapMap]);

  const inspectorEnabledSkills = useMemo(() => {
    return skills
      .filter((s) => {
        if (!s.enabled) return false;
        const rule = inspectorCapMap.get(`skill:${s.id}:`);
        return rule ? rule.enabled : true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [skills, inspectorCapMap]);

  const inspectorEnabledMcps = useMemo(() => {
    return mcpServers
      .filter((m) => {
        if (!m.enabled) return false;
        const rule = inspectorCapMap.get(`mcp:${m.id}:`);
        return rule ? rule.enabled : true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [mcpServers, inspectorCapMap]);

  const renderCapabilityFooter = (agentId: string, summary?: AgentCapabilitySummary) => (
    <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 text-[10.5px]">
      <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSelectAgentConfig(agentId, 'skills');
          }}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-50/80 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 hover:underline cursor-pointer shrink-0"
        >
          <Sparkles className="w-2.5 h-2.5" />
          <span>
            {summary ? `${summary.enabledSkillCount}/${summary.totalSkillCount}` : 'Skills'}
          </span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSelectAgentConfig(agentId, 'mcp');
          }}
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:underline cursor-pointer min-w-0 ${
            summary && summary.enabledMcpNames.length > 0
              ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
          }`}
        >
          <Plug className="w-2.5 h-2.5 shrink-0" />
          <span className="truncate max-w-[82px]">
            {summary && summary.enabledMcpNames.length > 0
              ? summary.enabledMcpNames.join(',')
              : '无 MCP'}
          </span>
        </button>
        {summary && summary.disabledToolCount > 0 && (
          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 shrink-0">
            <Wrench className="w-2.5 h-2.5" />-{summary.disabledToolCount}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSelectAgentConfig(agentId, 'basic');
        }}
        className="inline-flex items-center gap-1 text-brand-text dark:text-sky-400 hover:underline font-semibold cursor-pointer shrink-0"
      >
        <Settings2 className="w-3 h-3" />
        <span>配置</span>
      </button>
    </div>
  );

  return (
    <div className="space-y-3.5">
      {/* Top Bar: Main Agent selector + Live controls + External API copy */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-2xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 mr-1">
            主控视角
          </span>
          {mainAgents.map((ag) => {
            const active = focusedMain?.id === ag.id;
            return (
              <button
                key={ag.id}
                type="button"
                onClick={() => {
                  setFocusedMainId(ag.id);
                  setSelectedNodeId(ag.id);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-semibold transition-all cursor-pointer border ${
                  active
                    ? 'bg-brand text-brand-fg border-brand shadow-xs'
                    : 'bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-brand/50'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    ag.allowSubAgents
                      ? active
                        ? 'bg-emerald-300'
                        : 'bg-emerald-500'
                      : 'bg-slate-400'
                  }`}
                />
                <span className="truncate max-w-[160px]">{ag.name}</span>
                {ag.id === mainAgent?.id && (
                  <span
                    className={`px-1.5 py-0.2 rounded text-[10px] ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-sky-100 dark:bg-sky-900/60 text-brand-text dark:text-sky-300'
                    }`}
                  >
                    默认
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {focusedMain && canManagePlatform && (
            <button
              type="button"
              disabled={mutatingId === focusedMain.id}
              onClick={() => void handleToggleOrchestrationEnabled()}
              className={`h-8 px-3 rounded-lg border text-[12px] font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                focusedMain.allowSubAgents
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {mutatingId === focusedMain.id ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <GitBranch className="w-3.5 h-3.5" />
              )}
              <span>
                {focusedMain.allowSubAgents
                  ? `编排已启用 (${authorizedCount}/${subAgents.length})`
                  : '开启多 Agent 编排'}
              </span>
            </button>
          )}

          <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.1).toFixed(2))))}
              className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              title="缩小"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.35, Number((z + 0.1).toFixed(2))))}
              className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              title="放大"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer border-l border-slate-200 dark:border-slate-700"
              title="重置视图"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Interactive Live Topology Canvas */}
      <div
        className="relative rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-[#f8fafd] dark:bg-[#0b1220] overflow-hidden select-none"
        style={{
          height: 'min(640px, 68vh)',
          backgroundImage:
            'radial-gradient(circle, rgba(148, 163, 184, 0.28) 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button, [data-node-card]')) return;
          dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          setPan({
            x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
            y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
          });
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onPointerLeave={() => {
          dragRef.current = null;
        }}
      >
        {/* Subtle Legend Tooltip */}
        <div className="absolute top-3 left-3 z-20 flex items-center gap-2">
          <InfoTooltip
            side="bottom"
            align="left"
            content={
              <div className="space-y-1">
                <div>实线：主控已授权实时调用该子角色</div>
                <div>虚线：未授权（点击子角色卡片右上角「授权 / 已连线」即刻生效）</div>
                <div>点击任意节点卡片可在右下角查看配置详情与已启用能力</div>
              </div>
            }
          >
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/90 dark:bg-slate-900/90 backdrop-blur border border-slate-200/80 dark:border-slate-700/80 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 shadow-2xs">
              <span className="w-2 h-0.5 rounded bg-sky-600" />
              <span>连线说明</span>
            </span>
          </InfoTooltip>
          {loadingTopo && (
            <span className="inline-flex items-center gap-1 rounded-full bg-white/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-[11px] text-slate-500">
              <Loader2 className="w-3 h-3 animate-spin" />
              同步能力状态...
            </span>
          )}
        </div>

        {/* Transformable World */}
        <div
          className="origin-top-left transition-transform duration-75"
          style={{
            width: canvasWidth,
            height: canvasHeight,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          {/* SVG Connections Layer */}
          <svg
            width={canvasWidth}
            height={canvasHeight}
            className="absolute inset-0 pointer-events-none"
          >
            <defs>
              <filter id="edge-glow" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="2" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Main -> Sub-Agent Edges */}
            {focusedMain &&
              subAgents.map((sub, idx) => {
                const subY = subStartY + idx * (SUB_CARD_H + SUB_GAP);
                const targetX = SUB_X;
                const targetY = subY + SUB_CARD_H / 2;
                const pathD = bezierPath(mainOutX, mainOutY, targetX, targetY);
                const authorized = isSubAuthorized(sub);
                const style = subAccent(idx);
                const isEmphasized =
                  !hoveredSubId || hoveredSubId === sub.id || selectedNodeId === sub.id;

                return (
                  <g key={`edge-main-${sub.id}`} opacity={isEmphasized ? 1 : 0.25}>
                    <path
                      d={pathD}
                      fill="none"
                      stroke={authorized ? style.stroke : '#94a3b8'}
                      strokeWidth={authorized ? 2.4 : 1.5}
                      strokeDasharray={authorized ? undefined : '6 5'}
                      strokeOpacity={authorized ? 0.85 : 0.45}
                    />
                    {authorized && (
                      <circle r="3.2" fill={style.stroke} filter="url(#edge-glow)">
                        <animateMotion
                          dur={`${2.6 + (idx % 3) * 0.5}s`}
                          repeatCount="indefinite"
                          path={pathD}
                        />
                      </circle>
                    )}
                    {/* Midpoint badge */}
                    <g
                      transform={`translate(${(mainOutX + targetX) / 2}, ${(mainOutY + targetY) / 2})`}
                    >
                      <rect
                        x="-28"
                        y="-10"
                        width="56"
                        height="20"
                        rx="10"
                        className={
                          authorized
                            ? 'fill-white dark:fill-slate-900 stroke-slate-200 dark:stroke-slate-700'
                            : 'fill-slate-100/90 dark:fill-slate-900/80 stroke-slate-200/70 dark:stroke-slate-800'
                        }
                        strokeWidth="1"
                      />
                      <text
                        textAnchor="middle"
                        dy="3.5"
                        className="text-[9.5px] font-mono font-semibold"
                        fill={authorized ? style.stroke : '#94a3b8'}
                      >
                        {authorized ? '已授权' : '未连线'}
                      </text>
                    </g>
                  </g>
                );
              })}

            {/* Sub-Agent -> Capability / Blackboard Hub Edges */}
            {subAgents.map((sub, idx) => {
              const authorized = isSubAuthorized(sub);
              if (!authorized) return null;
              const subY = subStartY + idx * (SUB_CARD_H + SUB_GAP);
              const fromX = SUB_X + SUB_CARD_W;
              const fromY = subY + SUB_CARD_H / 2;
              const summary = topology?.summaries[sub.id];
              const isEmphasized = !hoveredSubId || hoveredSubId === sub.id;

              const targets = [
                ...(summary && summary.enabledSkillCount > 0 ? [hubCards[0]] : []),
                ...(summary && summary.enabledMcpNames.length > 0 ? [hubCards[1]] : []),
                hubCards[2],
              ];
              return targets.map((hub) => {
                const toX = HUB_X;
                const toY = hub.y + HUB_H / 2;
                const d = bezierPath(fromX, fromY, toX, toY);
                return (
                  <path
                    key={`edge-sub-${sub.id}-${hub.id}`}
                    d={d}
                    fill="none"
                    stroke={
                      hub.id === 'hub-skills'
                        ? '#8b5cf6'
                        : hub.id === 'hub-mcp'
                          ? '#0284c7'
                          : '#10b981'
                    }
                    strokeWidth={1.4}
                    strokeOpacity={isEmphasized ? 0.45 : 0.12}
                    strokeDasharray={hub.id === 'hub-blackboard' ? '4 4' : undefined}
                  />
                );
              });
            })}
          </svg>

          {/* Column 1: Focused Main Orchestrator Card */}
          {focusedMain && (
            <div
              data-node-card
              onClick={() => setSelectedNodeId(focusedMain.id)}
              style={{ left: MAIN_X, top: mainY, width: MAIN_W, minHeight: MAIN_H }}
              className={`absolute rounded-2xl bg-white dark:bg-slate-900 border-2 transition-all shadow-md cursor-pointer overflow-hidden ${
                selectedNodeId === focusedMain.id
                  ? 'border-brand ring-4 ring-brand/15'
                  : 'border-sky-200 dark:border-sky-800/80 hover:border-brand/70'
              }`}
            >
              <div className="h-1.5 w-full bg-gradient-to-r from-[#026aa7] via-[#0ea5e9] to-[#38bdf8]" />
              <div className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-sky-50 dark:bg-sky-950/70 border border-sky-200/80 dark:border-sky-800 flex items-center justify-center shrink-0">
                      <Bot className="w-4.5 h-4.5 text-brand-text dark:text-sky-300" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-bold text-slate-900 dark:text-white truncate">
                        {focusedMain.name}
                      </div>
                      <div className="font-mono text-[10px] text-slate-400 truncate">
                        主控编排中枢 · {focusedMain.id}
                      </div>
                    </div>
                  </div>
                </div>

                <p className="text-[11.5px] text-slate-500 dark:text-slate-400 line-clamp-2 leading-relaxed">
                  {focusedMain.description || '负责目标拆解、并发调度与结果审核落库。'}
                </p>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 text-[10.5px] font-semibold">
                    <Cpu className="w-3 h-3" />
                    并发上限 {focusedMain.maxParallelWorkers}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10.5px] font-medium">
                    <Shield className="w-3 h-3" />
                    {focusedMain.subAgentAccessMode === 'selected' ? '严格白名单' : '全部子角色'}
                  </span>
                  {focusedMain.enableWebSearch && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-medium">
                      <Globe className="w-3 h-3" />
                      联网搜索
                    </span>
                  )}
                </div>

                {renderCapabilityFooter(focusedMain.id, topology?.summaries[focusedMain.id])}
              </div>

              {/* Right output port */}
              <div className="absolute -right-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-brand border-2 border-white dark:border-slate-900 shadow-xs" />
            </div>
          )}

          {/* Column 2: Sub-Agent Cards */}
          {subAgents.map((sub, idx) => {
            const top = subStartY + idx * (SUB_CARD_H + SUB_GAP);
            const authorized = isSubAuthorized(sub);
            const style = subAccent(idx);
            const summary = topology?.summaries[sub.id];
            const isSelected = selectedNodeId === sub.id;

            return (
              <div
                key={sub.id}
                data-node-card
                onMouseEnter={() => setHoveredSubId(sub.id)}
                onMouseLeave={() => setHoveredSubId(null)}
                onClick={() => setSelectedNodeId(sub.id)}
                style={{ left: SUB_X, top, width: SUB_CARD_W, height: SUB_CARD_H }}
                className={`absolute rounded-2xl bg-white dark:bg-slate-900 border transition-all cursor-pointer overflow-hidden flex flex-col justify-between ${
                  isSelected
                    ? 'border-brand ring-4 ring-brand/15 shadow-md'
                    : authorized
                      ? 'border-slate-200/90 dark:border-slate-700/90 shadow-sm hover:border-brand/60'
                      : 'border-dashed border-slate-300 dark:border-slate-700 opacity-75 hover:opacity-100'
                }`}
              >
                <div className={`h-1 w-full bg-gradient-to-r ${authorized ? style.accent : 'from-slate-300 to-slate-400'}`} />
                <div className="px-3.5 py-2.5 flex-1 flex flex-col justify-between">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${authorized ? style.dot : 'bg-slate-400'}`} />
                        <span className="text-[13px] font-bold text-slate-900 dark:text-white truncate">
                          {sub.name}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span className={`px-1.5 py-0.2 rounded border text-[10px] font-semibold ${style.badge}`}>
                          专职子 Agent
                        </span>
                        {sub.thinkingLevel && (
                          <span className="text-[10px] text-slate-500 dark:text-slate-400">
                            {THINKING_LABEL[sub.thinkingLevel] ?? sub.thinkingLevel}
                          </span>
                        )}
                        {sub.workerMaxSteps && (
                          <span className="text-[10px] font-mono text-slate-400">
                            ≤{sub.workerMaxSteps}步
                          </span>
                        )}
                      </div>
                    </div>

                    {canManagePlatform && focusedMain && sub.enabled && (
                      <button
                        type="button"
                        disabled={mutatingId === sub.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggleSubAuthorization(sub);
                        }}
                        title={authorized ? '点击断开授权连线' : '点击授权主控调用此子 Agent'}
                        className={`shrink-0 h-6.5 px-2 rounded-lg text-[10.5px] font-semibold inline-flex items-center gap-1 transition cursor-pointer border ${
                          authorized
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-rose-50 hover:border-rose-200 hover:text-rose-600 dark:bg-emerald-950/50 dark:border-emerald-800 dark:text-emerald-300'
                            : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-sky-50 hover:border-sky-300 hover:text-brand-text dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {mutatingId === sub.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : authorized ? (
                          <>
                            <Link2 className="w-3 h-3" />
                            <span>已连线</span>
                          </>
                        ) : (
                          <>
                            <Link2Off className="w-3 h-3" />
                            <span>授权</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {/* Capability pills row */}
                  {renderCapabilityFooter(sub.id, summary)}
                </div>

                {/* Left input port */}
                <div
                  className={`absolute -left-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900 ${
                    authorized ? style.dot : 'bg-slate-300 dark:bg-slate-600'
                  }`}
                />
                {/* Right output port */}
                {authorized && (
                  <div className="absolute -right-1.5 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-slate-400 dark:bg-slate-500 border-2 border-white dark:border-slate-900" />
                )}
              </div>
            );
          })}

          {/* Column 3: Capability & Shared Blackboard Hubs */}
          {hubCards.map((hub) => {
            const Icon = hub.icon;
            return (
              <div
                key={hub.id}
                style={{ left: HUB_X, top: hub.y, width: HUB_W, height: HUB_H }}
                className={`absolute rounded-2xl border ${hub.border} ${hub.bg} backdrop-blur-xs px-3.5 py-3 flex flex-col justify-center gap-1 shadow-2xs`}
              >
                <div className="flex items-center gap-2">
                  <Icon className={`w-4 h-4 shrink-0 ${hub.accent}`} />
                  <span className="text-[12.5px] font-bold text-slate-800 dark:text-slate-100">
                    {hub.title}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug line-clamp-2">
                  {hub.subtitle}
                </p>
                <div className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-slate-300 dark:bg-slate-600 border-2 border-white dark:border-slate-900" />
              </div>
            );
          })}
        </div>

        {/* Bottom-right Read-Only Detailed Inspector Card */}
        {selectedAgentObj && (
          <div
            data-node-card
            className="absolute bottom-3 right-3 z-20 w-[360px] max-w-[calc(100%-1.5rem)] max-h-[calc(100%-1.5rem)] flex flex-col rounded-2xl border border-slate-200/90 dark:border-slate-700/90 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md p-3.5 shadow-xl space-y-2.5 select-text"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      selectedAgentObj.enabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                    }`}
                  />
                  <div className="text-[13px] font-bold text-slate-900 dark:text-white truncate">
                    {selectedAgentObj.name}
                  </div>
                </div>
                <div className="font-mono text-[10.5px] text-slate-400 truncate mt-0.5">
                  {selectedAgentObj.agentRole === 'main' ? '主控角色' : '专职子角色'} · {selectedAgentObj.id}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {canManagePlatform &&
                  selectedAgentObj.agentRole === 'sub' &&
                  focusedMain &&
                  selectedAgentObj.enabled && (
                    <button
                      type="button"
                      disabled={mutatingId === selectedAgentObj.id}
                      onClick={() => void handleToggleSubAuthorization(selectedAgentObj)}
                      className={`h-6.5 px-2 rounded-md border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition ${
                        isSubAuthorized(selectedAgentObj)
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-rose-50 hover:border-rose-200 hover:text-rose-600 dark:bg-emerald-950/50 dark:border-emerald-800 dark:text-emerald-300'
                          : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-sky-50 hover:border-sky-300 hover:text-brand-text dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {mutatingId === selectedAgentObj.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : isSubAuthorized(selectedAgentObj) ? (
                        <>
                          <Link2 className="w-3 h-3" />
                          <span>已授权</span>
                        </>
                      ) : (
                        <>
                          <Link2Off className="w-3 h-3" />
                          <span>授权</span>
                        </>
                      )}
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setSelectedNodeId(null)}
                  title="关闭"
                  className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Compact Read-Only View Tabs */}
            <div className="flex items-center gap-1 rounded-lg bg-slate-100/90 dark:bg-slate-800/80 p-0.5 shrink-0 text-[11px]">
              {(
                [
                  { id: 'overview', label: '概览' },
                  { id: 'tools', label: `Tool (${inspectorEnabledTools.length})` },
                  { id: 'skills', label: `Skill (${inspectorEnabledSkills.length})` },
                  { id: 'mcp', label: `MCP (${inspectorEnabledMcps.length})` },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setInspectorTab(t.id)}
                  className={`flex-1 py-1 px-1.5 rounded-md font-medium transition-colors cursor-pointer truncate ${
                    inspectorTab === t.id
                      ? 'bg-white dark:bg-slate-900 text-brand-text dark:text-sky-300 shadow-2xs font-semibold'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Tab Content (Read-Only) */}
            <div className="overflow-y-auto pr-0.5 space-y-2.5 min-h-[120px] max-h-[260px]">
              {inspectorTab === 'overview' && (
                <>
                  {selectedAgentObj.description && (
                    <p className="text-[11.5px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      {selectedAgentObj.description}
                    </p>
                  )}

                  <div className="flex flex-wrap gap-1 text-[10.5px]">
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {selectedAgentObj.useCorePrompt ? '核心提示词: 开' : '核心提示词: 关'}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {selectedAgentObj.enableWebSearch ? '联网搜索: 开' : '联网搜索: 关'}
                    </span>
                    {selectedAgentObj.agentRole === 'main' ? (
                      <>
                        <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/50 text-brand-text dark:text-sky-300">
                          {selectedAgentObj.allowSubAgents
                            ? `并行上限 ${selectedAgentObj.maxParallelWorkers}`
                            : '单兵模式'}
                        </span>
                        {selectedAgentObj.allowSubAgents && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {selectedAgentObj.subAgentAccessMode === 'selected'
                              ? `白名单 ${selectedAgentObj.allowedSubAgentIds.length} 个子角色`
                              : '全部子角色'}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300">
                          {selectedAgentObj.thinkingLevel
                            ? THINKING_LABEL[selectedAgentObj.thinkingLevel] ??
                              selectedAgentObj.thinkingLevel
                            : '思考跟随全局'}
                        </span>
                        {selectedAgentObj.workerMaxSteps && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-slate-600 dark:text-slate-300">
                            ≤{selectedAgentObj.workerMaxSteps} 步
                          </span>
                        )}
                        {selectedAgentObj.workerTimeoutSec && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-slate-600 dark:text-slate-300">
                            {selectedAgentObj.workerTimeoutSec}s 超时
                          </span>
                        )}
                      </>
                    )}
                    {selectedAgentObj.wrapupMaxTurns > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        收尾 {selectedAgentObj.wrapupMaxTurns} 轮
                      </span>
                    )}
                  </div>

                  {selectedAgentObj.instructions && (
                    <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50 px-2.5 py-2">
                      <div className="text-[10px] font-semibold text-slate-400 mb-1">
                        角色提示词（只读预览）
                      </div>
                      <pre className="whitespace-pre-wrap break-words font-mono text-[10.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                        {selectedAgentObj.instructions}
                      </pre>
                    </div>
                  )}
                </>
              )}

              {inspectorTab === 'tools' && (
                inspectorCapLoading ? (
                  <div className="py-8 flex items-center justify-center text-[11.5px] text-slate-400 gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>加载已启用工具...</span>
                  </div>
                ) : inspectorEnabledTools.length === 0 ? (
                  <div className="py-8 text-center text-[11.5px] text-slate-400">
                    当前角色暂无已启用的内置工具
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800/80 rounded-lg border border-slate-200/80 dark:border-slate-800 overflow-hidden">
                    {inspectorEnabledTools.map((tool) => (
                      <div key={tool.id} className="px-2.5 py-1.5 bg-slate-50/50 dark:bg-slate-900/50">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                            {tool.name}
                          </span>
                          <span className="px-1.5 py-0.2 rounded bg-slate-200/70 dark:bg-slate-800 text-[9.5px] text-slate-500 shrink-0">
                            {tool.adapter}
                          </span>
                        </div>
                        {tool.description && (
                          <div className="text-[10.5px] text-slate-500 dark:text-slate-400 line-clamp-1 mt-0.5">
                            {tool.description}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )
              )}

              {inspectorTab === 'skills' && (
                inspectorCapLoading ? (
                  <div className="py-8 flex items-center justify-center text-[11.5px] text-slate-400 gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>加载已启用 Skill...</span>
                  </div>
                ) : inspectorEnabledSkills.length === 0 ? (
                  <div className="py-8 text-center text-[11.5px] text-slate-400">
                    当前角色暂无已启用的 Skill
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800/80 rounded-lg border border-slate-200/80 dark:border-slate-800 overflow-hidden">
                    {inspectorEnabledSkills.map((skill) => (
                      <div key={skill.id} className="px-2.5 py-1.5 bg-slate-50/50 dark:bg-slate-900/50">
                        <div className="text-[11.5px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                          {skill.name}
                        </div>
                        {skill.description && (
                          <div className="text-[10.5px] text-slate-500 dark:text-slate-400 line-clamp-1 mt-0.5">
                            {skill.description}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )
              )}

              {inspectorTab === 'mcp' && (
                inspectorCapLoading ? (
                  <div className="py-8 flex items-center justify-center text-[11.5px] text-slate-400 gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>加载已启用 MCP...</span>
                  </div>
                ) : inspectorEnabledMcps.length === 0 ? (
                  <div className="py-8 text-center text-[11.5px] text-slate-400">
                    当前角色暂无已启用的 MCP 服务
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {inspectorEnabledMcps.map((server) => {
                      const srvTools = tools.filter(
                        (t) => t.adapter === 'mcp' && t.serverId === server.id && t.enabled,
                      );
                      return (
                        <div
                          key={server.id}
                          className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50 px-2.5 py-2 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11.5px] font-bold text-slate-800 dark:text-slate-100 truncate">
                              {server.name}
                            </span>
                            <div className="flex items-center gap-1 shrink-0">
                              <span className="px-1.5 py-0.2 rounded bg-slate-200/70 dark:bg-slate-800 font-mono text-[9.5px] text-slate-500">
                                {server.transport}
                              </span>
                              <span className="px-1.5 py-0.2 rounded bg-sky-50 dark:bg-sky-950/50 text-[9.5px] text-sky-700 dark:text-sky-300">
                                {srvTools.length} 工具
                              </span>
                            </div>
                          </div>
                          {srvTools.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {srvTools.map((t) => (
                                <span
                                  key={t.id}
                                  className="px-1.5 py-0.2 rounded bg-white dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700 font-mono text-[9.5px] text-slate-600 dark:text-slate-300"
                                >
                                  {t.name}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )
              )}
            </div>

            {/* Footer: Jump to full config detail page */}
            <div className="flex items-center gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800 shrink-0">
              <button
                type="button"
                onClick={() =>
                  onSelectAgentConfig(
                    selectedAgentObj.id,
                    inspectorTab === 'overview' ? 'basic' : inspectorTab,
                  )
                }
                className="flex-1 h-7.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
              >
                <Settings2 className="w-3 h-3" />
                <span>前往配置详情页</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
