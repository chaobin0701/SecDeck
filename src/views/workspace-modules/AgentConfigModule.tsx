import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  GitBranch,
  Globe,
  Loader2,
  Lock,
  Plug,
  Plus,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Wrench,
} from 'lucide-react';
import { apiClient, ApiError } from '../../lib/api-client';
import { copyToClipboard } from '../../lib/clipboard';
import {
  ApiAgentCapabilitiesResponse,
  ApiAgentCapabilityItem,
  ApiCapabilityUsageItem,
} from '../../types/api';
import { PrimaryNavRoute, ToastMessage } from '../../types/sentinelforge';
import { MasterDetailLayout } from '../../components/ui/MasterDetailLayout';
import { Modal } from '../../components/ui/Modal';
import { InfoTooltip } from '../../components/ui/Primitives';
import { AgentOrchestrationCanvas } from './AgentOrchestrationCanvas';
import { ParsedAgent, ParsedMcpServer, ParsedSkill, ParsedTool } from './types';

export interface AgentConfigModuleProps {
  agents: ParsedAgent[];
  mainAgent: ParsedAgent | null;
  canManagePlatform: boolean;
  tools: ParsedTool[];
  skills: ParsedSkill[];
  mcpServers: ParsedMcpServer[];
  counts: {
    builtinTools: number;
    enabledSkills: number;
    totalSkills: number;
    enabledMcp: number;
    totalMcp: number;
  };
  onNavigateRoute: (route: PrimaryNavRoute) => void;
  onRefreshAgents: () => Promise<void>;
  onSwitchMainAgent: (agentId: string) => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

type AgentEditorTab = 'basic' | 'prompt' | 'tools' | 'skills' | 'mcp';
type AgentModuleViewMode = 'topology' | 'config';

export const AgentConfigModule: React.FC<AgentConfigModuleProps> = ({
  agents,
  mainAgent,
  canManagePlatform,
  tools,
  skills,
  mcpServers,
  counts,
  onNavigateRoute,
  onRefreshAgents,
  onSwitchMainAgent,
  onToast,
}) => {
  const [selectedKey, setSelectedKey] = useState<string>(
    () => mainAgent?.id || agents[0]?.id || ''
  );
  const [showArchived, setShowArchived] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{
    type: 'archive' | 'delete' | 'set-default';
    agent: ParsedAgent;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Selected agent form state
  const [viewMode, setViewMode] = useState<AgentModuleViewMode>('topology');
  const [agentSearch, setAgentSearch] = useState('');
  const [copiedId, setCopiedId] = useState(false);
  const [activeTab, setActiveTab] = useState<AgentEditorTab>('basic');
  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftInstructions, setDraftInstructions] = useState('');
  const [draftUseCorePrompt, setDraftUseCorePrompt] = useState(true);
  const [draftAgentRole, setDraftAgentRole] = useState<'main' | 'sub'>('main');
  const [draftAllowSubAgents, setDraftAllowSubAgents] = useState(false);
  const [draftSubAgentAccessMode, setDraftSubAgentAccessMode] = useState<'all' | 'selected'>('all');
  const [draftAllowedSubAgentIds, setDraftAllowedSubAgentIds] = useState<string[]>([]);
  const [draftMaxParallelWorkers, setDraftMaxParallelWorkers] = useState(3);
  const [draftWorkerPreset, setDraftWorkerPreset] = useState<'recon' | 'verify' | 'report'>('recon');
  const [draftThinkingLevel, setDraftThinkingLevel] = useState<'off' | 'low' | 'medium' | 'high' | ''>('');
  const [draftWorkerMaxSteps, setDraftWorkerMaxSteps] = useState<string>('');
  const [draftWorkerTimeoutSec, setDraftWorkerTimeoutSec] = useState<string>('');
  const [draftEnableWebSearch, setDraftEnableWebSearch] = useState(false);
  const [draftWrapupPrompt, setDraftWrapupPrompt] = useState('');
  const [draftWrapupMaxTurns, setDraftWrapupMaxTurns] = useState(2);
  const [savingAgent, setSavingAgent] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Per-agent capability matrix state
  const [capItems, setCapItems] = useState<ApiAgentCapabilityItem[]>([]);
  const [capUsage, setCapUsage] = useState<ApiCapabilityUsageItem[]>([]);
  const [capLoading, setCapLoading] = useState(false);
  const [capSaving, setCapSaving] = useState(false);
  const [capDirty, setCapDirty] = useState(false);
  const [skillQuery, setSkillQuery] = useState('');
  const [toolQuery, setToolQuery] = useState('');

  // Create role modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newInstructions, setNewInstructions] = useState('');
  const [newUseCorePrompt, setNewUseCorePrompt] = useState(true);
  const [newAgentRole, setNewAgentRole] = useState<'main' | 'sub'>('main');
  const [newAllowSubAgents, setNewAllowSubAgents] = useState(false);
  const [newMaxParallelWorkers, setNewMaxParallelWorkers] = useState(3);
  const [newWorkerPreset, setNewWorkerPreset] = useState<'recon' | 'verify' | 'report'>('recon');
  const [creating, setCreating] = useState(false);

  const activeAgentsCount = agents.filter((a) => !a.archived).length;
  const archivedAgentsCount = agents.filter((a) => a.archived).length;
  const activeMainCount = agents.filter((a) => !a.archived && a.agentRole !== 'sub').length;
  const activeSubCount = agents.filter((a) => !a.archived && a.agentRole === 'sub').length;

  const sortedAgents = React.useMemo(() => {
    const q = agentSearch.trim().toLowerCase();
    return agents
      .filter((a) => (showArchived ? a.archived : !a.archived))
      .filter(
        (a) =>
          !q ||
          a.name.toLowerCase().includes(q) ||
          a.id.toLowerCase().includes(q) ||
          a.description.toLowerCase().includes(q),
      )
      .sort((a, b) => {
        const aDefault = a.id === mainAgent?.id ? 1 : 0;
        const bDefault = b.id === mainAgent?.id ? 1 : 0;
        if (aDefault !== bDefault) return bDefault - aDefault;
        const aEnabled = a.enabled ? 1 : 0;
        const bEnabled = b.enabled ? 1 : 0;
        if (aEnabled !== bEnabled) return bEnabled - aEnabled;
        return 0;
      });
  }, [agents, mainAgent?.id, showArchived, agentSearch]);

  const groupedAgents = React.useMemo(() => {
    return {
      main: sortedAgents.filter((a) => a.agentRole !== 'sub'),
      sub: sortedAgents.filter((a) => a.agentRole === 'sub'),
    };
  }, [sortedAgents]);

  const handleCopyAgentId = async (id: string) => {
    const ok = await copyToClipboard(id);
    if (ok) {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1500);
      onToast({ title: '已复制 Agent ID', message: id });
    }
  };

  const selectedAgent =
    sortedAgents.find((a) => a.id === selectedKey) ||
    agents.find((a) => a.id === selectedKey) ||
    sortedAgents[0] ||
    null;

  useEffect(() => {
    if (!agents.some((a) => a.id === selectedKey)) {
      setSelectedKey(mainAgent?.id || agents[0]?.id || '');
    }
  }, [agents, mainAgent?.id, selectedKey]);

  useEffect(() => {
    if (!selectedAgent) return;
    setDraftName(selectedAgent.name);
    setDraftDesc(selectedAgent.description);
    setDraftInstructions(selectedAgent.instructions);
    setDraftUseCorePrompt(selectedAgent.useCorePrompt);
    setDraftAgentRole(selectedAgent.agentRole);
    setDraftAllowSubAgents(selectedAgent.allowSubAgents);
    setDraftSubAgentAccessMode(selectedAgent.subAgentAccessMode);
    setDraftAllowedSubAgentIds(selectedAgent.allowedSubAgentIds);
    setDraftMaxParallelWorkers(selectedAgent.maxParallelWorkers);
    setDraftWorkerPreset(selectedAgent.workerPreset);
    setDraftThinkingLevel(selectedAgent.thinkingLevel ?? '');
    setDraftWorkerMaxSteps(
      selectedAgent.workerMaxSteps != null ? String(selectedAgent.workerMaxSteps) : '',
    );
    setDraftWorkerTimeoutSec(
      selectedAgent.workerTimeoutSec != null ? String(selectedAgent.workerTimeoutSec) : '',
    );
    setDraftEnableWebSearch(selectedAgent.enableWebSearch);
    setDraftWrapupPrompt(selectedAgent.wrapupPrompt);
    setDraftWrapupMaxTurns(selectedAgent.wrapupMaxTurns);
  }, [selectedAgent?.id, selectedAgent?.updatedAt]);

  useEffect(() => {
    if (!selectedAgent || !canManagePlatform) {
      setCapItems([]);
      setCapUsage([]);
      setCapDirty(false);
      return;
    }
    let alive = true;
    setCapLoading(true);
    apiClient
      .get<ApiAgentCapabilitiesResponse>(
        `/api/v1/agents/${encodeURIComponent(selectedAgent.id)}/capabilities`,
      )
      .then((res) => {
        if (!alive) return;
        setCapItems(res.items ?? []);
        setCapUsage(res.usage ?? []);
        setCapDirty(false);
      })
      .catch(() => {
        if (!alive) return;
        setCapItems([]);
        setCapUsage([]);
      })
      .finally(() => {
        if (alive) setCapLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedAgent?.id, canManagePlatform]);

  const capMap = useMemo(() => {
    const map = new Map<string, ApiAgentCapabilityItem>();
    for (const item of capItems) {
      map.set(`${item.resourceKind}:${item.resourceId}:${item.subToolName}`, item);
    }
    return map;
  }, [capItems]);

  const enabledSkillsList = useMemo(() => skills.filter((s) => s.enabled), [skills]);

  const visibleSkillCount = useMemo(() => {
    return enabledSkillsList.filter((s) => {
      const rule = capMap.get(`skill:${s.id}:`);
      return rule ? rule.enabled : true;
    }).length;
  }, [enabledSkillsList, capMap]);

  const enabledMcpList = useMemo(() => mcpServers.filter((m) => m.enabled), [mcpServers]);

  const visibleMcpCount = useMemo(() => {
    const target = enabledMcpList.length > 0 ? enabledMcpList : mcpServers;
    return target.filter((m) => {
      const rule = capMap.get(`mcp:${m.id}:`);
      return rule ? rule.enabled : true;
    }).length;
  }, [enabledMcpList, mcpServers, capMap]);

  const sortedFilteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    return skills
      .filter(
        (s) =>
          !q ||
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q),
      )
      .sort((a, b) => {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  }, [skills, skillQuery]);

  const sortedMcpServers = useMemo(() => {
    return [...mcpServers].sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [mcpServers]);

  const visibleBuiltinToolCount = useMemo(() => {
    return tools.filter((t) => {
      if (t.adapter === 'mcp' || !t.enabled) return false;
      const rule = capMap.get(`tool:${t.id}:`) ?? capMap.get(`tool:${t.name}:`);
      return rule ? rule.enabled : true;
    }).length;
  }, [tools, capMap]);

  const usageMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of capUsage) {
      map.set(`${item.kind}:${item.capabilityKey}`, item.count);
    }
    return map;
  }, [capUsage]);

  const upsertCapRule = (
    kind: 'tool' | 'skill' | 'mcp',
    resourceId: string,
    subToolName: string,
    patch: Partial<Pick<ApiAgentCapabilityItem, 'enabled' | 'deferred' | 'gateSkillId'>>,
  ) => {
    setCapItems((prev) => {
      const key = `${kind}:${resourceId}:${subToolName}`;
      const existing = prev.find(
        (item) => `${item.resourceKind}:${item.resourceId}:${item.subToolName}` === key,
      );
      const nextItem: ApiAgentCapabilityItem = {
        resourceKind: kind,
        resourceId,
        subToolName,
        enabled: patch.enabled ?? existing?.enabled ?? true,
        deferred: patch.deferred ?? existing?.deferred ?? false,
        gateSkillId:
          patch.gateSkillId !== undefined ? patch.gateSkillId : (existing?.gateSkillId ?? null),
      };
      if (existing) {
        return prev.map((item) =>
          `${item.resourceKind}:${item.resourceId}:${item.subToolName}` === key ? nextItem : item,
        );
      }
      return [...prev, nextItem];
    });
    setCapDirty(true);
  };

  const toggleMcpServerRule = (serverId: string, enabled: boolean) => {
    setCapItems((prev) => {
      const withoutSubRules = prev.filter(
        (item) =>
          !(
            item.resourceKind === 'mcp' &&
            item.resourceId === serverId &&
            item.subToolName !== ''
          ),
      );
      const key = `mcp:${serverId}:`;
      const existing = withoutSubRules.find(
        (item) => `${item.resourceKind}:${item.resourceId}:${item.subToolName}` === key,
      );
      const nextItem: ApiAgentCapabilityItem = {
        resourceKind: 'mcp',
        resourceId: serverId,
        subToolName: '',
        enabled,
        deferred: existing?.deferred ?? false,
        gateSkillId: existing?.gateSkillId ?? null,
      };
      if (existing) {
        return withoutSubRules.map((item) =>
          `${item.resourceKind}:${item.resourceId}:${item.subToolName}` === key ? nextItem : item,
        );
      }
      return [...withoutSubRules, nextItem];
    });
    setCapDirty(true);
  };

  const handleSaveCapabilities = async () => {
    if (!selectedAgent || !canManagePlatform || capSaving) return;
    setCapSaving(true);
    try {
      const res = await apiClient.put<{ agentId: string; items: ApiAgentCapabilityItem[] }>(
        `/api/v1/agents/${encodeURIComponent(selectedAgent.id)}/capabilities`,
        { items: capItems },
      );
      setCapItems(res.items ?? []);
      setCapDirty(false);
      onToast({
        title: '能力矩阵已保存',
        message: `「${selectedAgent.name}」的 Tool / Skill / MCP 可见性与延迟加载规则已生效。`,
      });
    } catch (err) {
      onToast({
        title: '保存能力矩阵失败',
        message: err instanceof ApiError ? err.message : '无法保存能力配置',
        variant: 'error',
      });
    } finally {
      setCapSaving(false);
    }
  };

  const handleSaveAgent = async () => {
    if (!selectedAgent || !canManagePlatform || savingAgent) return;
    setSavingAgent(true);
    try {
      await apiClient.put(`/api/v1/resources/agents/${encodeURIComponent(selectedAgent.id)}`, {
        name: draftName.trim() || selectedAgent.name,
        enabled: selectedAgent.enabled,
        config: {
          ...selectedAgent.rawConfig,
          description: draftDesc.trim(),
          instructions: draftInstructions,
          useCorePrompt: draftUseCorePrompt,
          agentRole: draftAgentRole,
          allowSubAgents: draftAgentRole === 'main' ? draftAllowSubAgents : false,
          subAgentAccessMode: draftAgentRole === 'main' ? draftSubAgentAccessMode : 'all',
          allowedSubAgentIds:
            draftAgentRole === 'main' && draftSubAgentAccessMode === 'selected'
              ? draftAllowedSubAgentIds
              : [],
          maxParallelWorkers: draftMaxParallelWorkers,
          workerPreset: draftWorkerPreset,
          thinkingLevel: draftThinkingLevel || null,
          workerMaxSteps:
            draftAgentRole === 'sub' && draftWorkerMaxSteps.trim()
              ? Math.min(Math.max(Number(draftWorkerMaxSteps) || 20, 5), 50)
              : null,
          workerTimeoutSec:
            draftAgentRole === 'sub' && draftWorkerTimeoutSec.trim()
              ? Math.min(Math.max(Number(draftWorkerTimeoutSec) || 300, 30), 900)
              : null,
          enableWebSearch: draftEnableWebSearch,
          wrapupPrompt: draftWrapupPrompt,
          wrapupMaxTurns: draftWrapupMaxTurns,
        },
      });
      await onRefreshAgents();
      onToast({
        title: '角色配置已保存',
        message: `「${draftName.trim() || selectedAgent.name}」配置已更新。`,
      });
    } catch (err) {
      onToast({
        title: '保存失败',
        message: err instanceof ApiError ? err.message : '无法保存角色配置',
        variant: 'error',
      });
    } finally {
      setSavingAgent(false);
    }
  };

  const handleToggleAgentEnabled = async (agent: ParsedAgent) => {
    if (!canManagePlatform) return;
    if (agent.id === mainAgent?.id && agent.enabled) {
      onToast({
        title: '无法停用默认角色',
        message: '请先将其他角色设为默认角色后再停用。',
        variant: 'error',
      });
      return;
    }
    try {
      await apiClient.put(`/api/v1/resources/agents/${encodeURIComponent(agent.id)}`, {
        name: agent.name,
        enabled: !agent.enabled,
        config: agent.rawConfig,
      });
      await onRefreshAgents();
      onToast({
        title: !agent.enabled ? '角色已启用' : '角色已停用',
        message: `「${agent.name}」状态已更新。`,
      });
    } catch (err) {
      onToast({
        title: '操作失败',
        message: err instanceof ApiError ? err.message : '无法更新角色状态',
        variant: 'error',
      });
    }
  };

  const handleArchiveAgent = async (agent: ParsedAgent, nextArchived: boolean) => {
    if (!canManagePlatform) return;
    if (nextArchived && agent.id === mainAgent?.id) {
      onToast({
        title: '无法归档默认角色',
        message: '请先将其他角色设为默认角色后再归档。',
        variant: 'error',
      });
      return;
    }
    setConfirmBusy(true);
    try {
      await apiClient.put(`/api/v1/resources/agents/${encodeURIComponent(agent.id)}`, {
        name: agent.name,
        enabled: nextArchived ? false : true,
        config: {
          ...agent.rawConfig,
          archived: nextArchived,
        },
      });
      await onRefreshAgents();
      setConfirmAction(null);
      if (nextArchived && selectedKey === agent.id) {
        setSelectedKey(mainAgent?.id || '');
      }
      onToast({
        title: nextArchived ? '角色已归档' : '角色已恢复并启用',
        message: nextArchived
          ? `「${agent.name}」已停用并移入已归档列表。`
          : `「${agent.name}」已恢复至活跃列表。`,
      });
    } catch (err) {
      onToast({
        title: '操作失败',
        message: err instanceof ApiError ? err.message : '无法更新角色归档状态',
        variant: 'error',
      });
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleDeleteAgent = async (agent: ParsedAgent) => {
    if (!canManagePlatform || deletingId) return;
    if (agent.id === mainAgent?.id) {
      onToast({
        title: '无法删除默认角色',
        message: '请先将其他角色设为默认角色后再删除。',
        variant: 'error',
      });
      return;
    }
    setDeletingId(agent.id);
    setConfirmBusy(true);
    try {
      await apiClient.delete(`/api/v1/resources/agents/${encodeURIComponent(agent.id)}`);
      await onRefreshAgents();
      setConfirmAction(null);
      if (selectedKey === agent.id) {
        setSelectedKey(mainAgent?.id || '__runtime__');
      }
      onToast({ title: '已彻底删除角色', message: `「${agent.name}」已永久移除。` });
    } catch (err) {
      onToast({
        title: '删除失败',
        message: err instanceof ApiError ? err.message : '无法删除角色',
        variant: 'error',
      });
    } finally {
      setDeletingId(null);
      setConfirmBusy(false);
    }
  };

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !canManagePlatform || creating) return;
    setCreating(true);
    try {
      const created = await apiClient.post<{ id: string }>('/api/v1/resources/agents', {
        name: newName.trim(),
        enabled: true,
        config: {
          description: newDesc.trim(),
          instructions: newInstructions,
          useCorePrompt: newUseCorePrompt,
          agentRole: newAgentRole,
          allowSubAgents: newAgentRole === 'main' ? newAllowSubAgents : false,
          maxParallelWorkers: newMaxParallelWorkers,
          workerPreset: newWorkerPreset,
        },
      });
      await onRefreshAgents();
      setCreateOpen(false);
      setNewName('');
      setNewDesc('');
      setNewInstructions('');
      setNewUseCorePrompt(true);
      setNewAgentRole('main');
      setNewAllowSubAgents(false);
      setNewMaxParallelWorkers(3);
      setNewWorkerPreset('recon');
      if (created?.id) setSelectedKey(created.id);
      onToast({ title: '角色已创建', message: `已添加角色「${newName.trim()}」。` });
    } catch (err) {
      onToast({
        title: '创建失败',
        message: err instanceof ApiError ? err.message : '无法创建角色',
        variant: 'error',
      });
    } finally {
      setCreating(false);
    }
  };

  const renderAgentSidebarCard = (agent: ParsedAgent) => {
    const isSelected = selectedKey === agent.id;
    const isDefault = mainAgent?.id === agent.id;
    const isSub = agent.agentRole === 'sub';

    return (
      <button
        key={agent.id}
        type="button"
        onClick={() => setSelectedKey(agent.id)}
        className={`w-full text-left px-3 py-2.5 rounded-xl border transition-all cursor-pointer space-y-1 ${
          isSelected
            ? 'bg-sky-50/95 dark:bg-sky-950/60 border-brand/45 dark:border-sky-500/60 shadow-xs'
            : 'bg-white dark:bg-slate-900 border-slate-200/80 dark:border-slate-800 hover:border-sky-300 dark:hover:border-sky-700'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                agent.enabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
              }`}
            />
            <span
              className={`text-[13px] truncate ${
                isSelected
                  ? 'font-bold text-brand-text dark:text-sky-300'
                  : 'font-semibold text-slate-900 dark:text-white'
              }`}
            >
              {agent.name}
            </span>
          </span>
          <span className="flex items-center gap-1 shrink-0">
            {isDefault && (
              <span className="px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-900/60 text-brand-text dark:text-sky-300 text-[10px] font-semibold">
                默认
              </span>
            )}
            {!isSub && agent.allowSubAgents && (
              <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-medium">
                {agent.subAgentAccessMode === 'selected'
                  ? `控 ${agent.allowedSubAgentIds.length} 子`
                  : '全子角色'}
              </span>
            )}
            {!agent.enabled && (
              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 text-[10px]">
                停用
              </span>
            )}
          </span>
        </div>
        {agent.description && (
          <div className="text-[11.5px] text-slate-500 dark:text-slate-400 line-clamp-1 pl-3.5">
            {agent.description}
          </div>
        )}
      </button>
    );
  };

  const isAgentFormTab = activeTab === 'basic' || activeTab === 'prompt';

  return (
    <div className="space-y-3.5 w-full min-w-0">
      {/* Top View Switcher & Global Orchestration Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 shadow-2xs w-full min-w-0">
        <div className="inline-flex items-center p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/90 border border-slate-200/70 dark:border-slate-700/70 shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('topology')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition-all cursor-pointer ${
              viewMode === 'topology'
                ? 'bg-white dark:bg-slate-900 text-brand-text dark:text-sky-300 shadow-2xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>编排拓扑画布</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('config')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition-all cursor-pointer ${
              viewMode === 'config'
                ? 'bg-white dark:bg-slate-900 text-brand-text dark:text-sky-300 shadow-2xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>角色与能力配置</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="hidden xl:flex items-center gap-2 text-[11.5px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/70 rounded-lg px-2.5 py-1.5">
            <span>
              主控 <strong className="text-slate-800 dark:text-slate-100">{activeMainCount}</strong>
            </span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span>
              子角色 <strong className="text-slate-800 dark:text-slate-100">{activeSubCount}</strong>
            </span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span>
              Skill <strong className="text-slate-800 dark:text-slate-100">{counts.enabledSkills}/{counts.totalSkills}</strong>
            </span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span>
              MCP <strong className="text-slate-800 dark:text-slate-100">{counts.enabledMcp}/{counts.totalMcp}</strong>
            </span>
          </div>

          {canManagePlatform && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="h-8.5 px-3.5 rounded-xl bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建角色</span>
            </button>
          )}
        </div>
      </div>

      {viewMode === 'topology' ? (
        <AgentOrchestrationCanvas
          agents={agents}
          mainAgent={mainAgent}
          tools={tools}
          skills={skills}
          mcpServers={mcpServers}
          canManagePlatform={canManagePlatform}
          onSelectAgentConfig={(agentId, tab) => {
            setSelectedKey(agentId);
            if (tab) setActiveTab(tab);
            setViewMode('config');
          }}
          onRefreshAgents={onRefreshAgents}
          onToast={onToast}
        />
      ) : (
      <MasterDetailLayout
        masterWidthClass="lg:w-[276px] xl:w-[296px]"
        className="lg:h-[calc(100dvh-13.5rem)] lg:min-h-[620px]"
        masterHeader={
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={agentSearch}
                onChange={(e) => setAgentSearch(e.target.value)}
                placeholder="搜索角色名称或 ID..."
                className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] focus:outline-none focus:border-brand"
              />
            </div>

            <div className="flex items-center gap-1 bg-slate-100/90 dark:bg-slate-800/80 p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => setShowArchived(false)}
                className={`flex-1 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                  !showArchived
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                活跃 ({activeAgentsCount})
              </button>
              <button
                type="button"
                onClick={() => setShowArchived(true)}
                className={`flex-1 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                  showArchived
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                已归档 ({archivedAgentsCount})
              </button>
            </div>
          </div>
        }
        master={
          <div className="space-y-3 p-0.5">
            {sortedAgents.length === 0 && (
              <div className="py-10 px-3 text-center text-[12.5px] text-slate-400">
                {agentSearch.trim()
                  ? '未找到匹配的角色'
                  : showArchived
                    ? '暂无已归档角色'
                    : '暂无活跃角色'}
              </div>
            )}

            {groupedAgents.main.length > 0 && (
              <div className="space-y-1.5">
                <div className="px-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                  <span>主控角色</span>
                  <span>{groupedAgents.main.length}</span>
                </div>
                {groupedAgents.main.map(renderAgentSidebarCard)}
              </div>
            )}

            {groupedAgents.sub.length > 0 && (
              <div className="space-y-1.5">
                <div className="px-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                  <span>专职子角色</span>
                  <span>{groupedAgents.sub.length}</span>
                </div>
                {groupedAgents.sub.map(renderAgentSidebarCard)}
              </div>
            )}
          </div>
        }
        detail={
          selectedAgent ? (
            <div className="w-full p-5 sm:p-6 space-y-5">
              {/* Role Header */}
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3.5 pb-4 border-b border-slate-100 dark:border-slate-800">
                <div className="space-y-1.5 flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <h2 className="text-[18px] font-bold text-slate-900 dark:text-white truncate">
                      {selectedAgent.name}
                    </h2>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                        selectedAgent.agentRole === 'sub'
                          ? 'bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300'
                          : 'bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 text-brand-text dark:text-sky-300'
                      }`}
                    >
                      {selectedAgent.agentRole === 'sub' ? '专职子 Agent' : '主控 Agent'}
                    </span>
                    {mainAgent?.id === selectedAgent.id && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold shrink-0">
                        默认角色
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => void handleCopyAgentId(selectedAgent.id)}
                      title="点击复制 Agent ID（用于外部 Agent 编排接口）"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-[11px] font-mono text-slate-600 dark:text-slate-300 transition-colors cursor-pointer shrink-0"
                    >
                      <span>{selectedAgent.id}</span>
                      {copiedId ? (
                        <Check className="w-3 h-3 text-emerald-500" />
                      ) : (
                        <Copy className="w-3 h-3 text-slate-400" />
                      )}
                    </button>
                    {selectedAgent.description && (
                      <span className="text-[12px] text-slate-500 dark:text-slate-400 truncate">
                        {selectedAgent.description}
                      </span>
                    )}
                  </div>
                </div>

                {canManagePlatform && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {selectedAgent.archived ? (
                      <>
                        <button
                          type="button"
                          disabled={confirmBusy}
                          onClick={() => void handleArchiveAgent(selectedAgent, false)}
                          className="h-8.5 px-3 rounded-lg border border-sky-200 bg-sky-50 text-brand-text hover:bg-sky-100 text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>恢复并启用</span>
                        </button>
                        {mainAgent?.id !== selectedAgent.id && (
                          <button
                            type="button"
                            disabled={deletingId === selectedAgent.id}
                            onClick={() =>
                              setConfirmAction({ type: 'delete', agent: selectedAgent })
                            }
                            className="h-8.5 px-3 rounded-lg border border-rose-200 hover:bg-rose-50 text-rose-600 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>彻底删除</span>
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        {mainAgent?.id !== selectedAgent.id &&
                          selectedAgent.enabled &&
                          selectedAgent.agentRole !== 'sub' && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmAction({ type: 'set-default', agent: selectedAgent })
                            }
                            className="h-8.5 px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-sky-300 hover:text-brand-text text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Star className="w-3.5 h-3.5" />
                            <span>设为默认</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleToggleAgentEnabled(selectedAgent)}
                          className={`h-8.5 px-3 rounded-lg border text-[12px] font-medium cursor-pointer ${
                            selectedAgent.enabled
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                              : 'border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          {selectedAgent.enabled ? '已启用' : '已停用'}
                        </button>
                        {mainAgent?.id !== selectedAgent.id && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmAction({ type: 'archive', agent: selectedAgent })
                            }
                            title="归档此角色"
                            className="h-8.5 px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-amber-300 hover:bg-amber-50/70 text-slate-600 hover:text-amber-700 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Archive className="w-3.5 h-3.5" />
                            <span>归档</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isAgentFormTab ? savingAgent : capSaving || !capDirty}
                          onClick={() =>
                            void (isAgentFormTab
                              ? handleSaveAgent()
                              : handleSaveCapabilities())
                          }
                          className="h-8.5 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-60 text-brand-fg text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>
                            {isAgentFormTab
                              ? savingAgent
                                ? '保存中...'
                                : '保存配置'
                              : capSaving
                                ? '保存中...'
                                : '保存能力矩阵'}
                          </span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* 5-Tab Bar */}
              <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 dark:border-slate-800 pb-2.5">
                {(
                  [
                    { id: 'basic', label: '基础与编排', icon: Bot },
                    { id: 'prompt', label: '角色提示词', icon: FileText },
                    {
                      id: 'tools',
                      label: `内置工具 (${visibleBuiltinToolCount})`,
                      icon: Wrench,
                    },
                    { id: 'skills', label: `Skill (${visibleSkillCount})`, icon: Sparkles },
                    { id: 'mcp', label: `MCP (${visibleMcpCount})`, icon: Plug },
                  ] as const
                ).map((tabItem) => {
                  const Icon = tabItem.icon;
                  const active = activeTab === tabItem.id;
                  return (
                    <button
                      key={tabItem.id}
                      type="button"
                      onClick={() => setActiveTab(tabItem.id)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-brand text-brand-fg shadow-2xs'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{tabItem.label}</span>
                    </button>
                  );
                })}
                {capDirty && !isAgentFormTab && (
                  <span className="ml-auto text-[11.5px] font-medium text-amber-600 dark:text-amber-400">
                    有未保存的能力矩阵变更
                  </span>
                )}
              </div>

              {activeTab === 'basic' && (
              <>
              {/* Basic Info */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                    角色名称
                  </label>
                  <input
                    type="text"
                    disabled={!canManagePlatform}
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:border-brand"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                    角色简介
                  </label>
                  <input
                    type="text"
                    disabled={!canManagePlatform}
                    value={draftDesc}
                    onChange={(e) => setDraftDesc(e.target.value)}
                    placeholder="简述该角色擅长的场景..."
                    className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:border-brand"
                  />
                </div>
              </div>

              {/* Main / Sub-Agent Orchestration Settings */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3.5 bg-slate-50/60 dark:bg-slate-900/40">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13.5px] font-semibold text-slate-900 dark:text-white">
                      {draftAgentRole === 'main' ? '主控编排与子角色授权' : '专职子 Agent 执行预算'}
                    </span>
                    <InfoTooltip
                      align="left"
                      content={
                        draftAgentRole === 'main'
                          ? '角色定位在创建时锁定，不可直接切换为主/子角色，避免破坏默认主控、会话绑定或编排白名单。'
                          : '角色定位在创建时锁定；运行时严格遵循「内置工具 / Skill / MCP」页签中的独立权限矩阵。'
                      }
                    />
                  </div>
                  <InfoTooltip
                    align="right"
                    content="角色定位在创建时确定，如需变更请新建对应类型角色"
                  >
                    <span
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border text-[12px] font-semibold shrink-0 ${
                        draftAgentRole === 'sub'
                          ? 'border-indigo-200 dark:border-indigo-800 bg-indigo-50/80 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                          : 'border-sky-200 dark:border-sky-800 bg-sky-50/80 dark:bg-sky-950/50 text-brand-text dark:text-sky-300'
                      }`}
                    >
                      <Lock className="w-3 h-3 opacity-75" />
                      <span>{draftAgentRole === 'sub' ? '专职子 Agent' : '主控 Agent'}</span>
                    </span>
                  </InfoTooltip>
                </div>

                {draftAgentRole === 'main' ? (
                  <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-3">
                    <label className="flex items-center justify-between gap-4 cursor-pointer">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
                          允许调用子 Agent
                        </span>
                        <InfoTooltip
                          align="left"
                          content="开启后，该主 Agent 可通过 dispatch_workers 并行派发只读侦察与单点验真子任务。"
                        />
                      </div>
                      <span className="relative inline-flex items-center shrink-0">
                        <input
                          type="checkbox"
                          disabled={!canManagePlatform}
                          checked={draftAllowSubAgents}
                          onChange={(e) => setDraftAllowSubAgents(e.target.checked)}
                          className="sr-only peer"
                        />
                        <span className="w-10 h-5.5 bg-slate-200 dark:bg-slate-700 rounded-full peer peer-checked:bg-brand after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-4.5 after:w-4.5 after:transition-all peer-checked:after:translate-x-4.5" />
                      </span>
                    </label>

                    {draftAllowSubAgents && (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-4">
                          <label className="text-[12.5px] font-medium text-slate-700 dark:text-slate-300">
                            单批最大并行子 Agent 数量（1–5）
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={5}
                            disabled={!canManagePlatform}
                            value={draftMaxParallelWorkers}
                            onChange={(e) =>
                              setDraftMaxParallelWorkers(
                                Math.min(Math.max(Number(e.target.value) || 1, 1), 5),
                              )
                            }
                            className="w-20 h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] text-center focus:outline-none focus:border-brand"
                          />
                        </div>

                        <div className="space-y-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[12.5px] font-medium text-slate-700 dark:text-slate-300">
                              允许调用的子 Agent 范围
                            </span>
                            <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                              {(
                                [
                                  ['all', '全部已启用子 Agent'],
                                  ['selected', '仅指定白名单'],
                                ] as const
                              ).map(([modeKey, label]) => (
                                <button
                                  key={modeKey}
                                  type="button"
                                  disabled={!canManagePlatform}
                                  onClick={() => setDraftSubAgentAccessMode(modeKey)}
                                  className={`px-2.5 py-0.5 rounded-md text-[11.5px] font-medium cursor-pointer transition-colors ${
                                    draftSubAgentAccessMode === modeKey
                                      ? 'bg-white dark:bg-slate-900 text-brand-text dark:text-sky-300 shadow-2xs font-semibold'
                                      : 'text-slate-600 dark:text-slate-400'
                                  }`}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>

                          {draftSubAgentAccessMode === 'selected' && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                              {agents
                                .filter((a) => !a.archived && a.agentRole === 'sub')
                                .map((sub) => {
                                  const checked = draftAllowedSubAgentIds.includes(sub.id);
                                  return (
                                    <label
                                      key={sub.id}
                                      className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[12px] cursor-pointer transition-colors ${
                                        checked
                                          ? 'border-brand/50 bg-sky-50/70 dark:bg-sky-950/40'
                                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/60'
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        disabled={!canManagePlatform}
                                        checked={checked}
                                        onChange={() =>
                                          setDraftAllowedSubAgentIds((prev) =>
                                            prev.includes(sub.id)
                                              ? prev.filter((id) => id !== sub.id)
                                              : [...prev, sub.id],
                                          )
                                        }
                                        className="mt-0.5 rounded border-slate-300 text-brand focus:ring-brand"
                                      />
                                      <div className="min-w-0">
                                        <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                                          {sub.name}
                                        </div>
                                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                          {sub.description || (sub.enabled ? '已启用专职子 Agent' : '已停用')}
                                        </div>
                                      </div>
                                    </label>
                                  );
                                })}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                          独立思考档位
                        </label>
                        <select
                          disabled={!canManagePlatform}
                          value={draftThinkingLevel}
                          onChange={(e) =>
                            setDraftThinkingLevel(
                              e.target.value as '' | 'off' | 'low' | 'medium' | 'high',
                            )
                          }
                          className="w-full h-8 px-2 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] focus:outline-none focus:border-brand"
                        >
                          <option value="">跟随全局子任务策略</option>
                          <option value="off">关闭</option>
                          <option value="low">轻量</option>
                          <option value="medium">均衡</option>
                          <option value="high">深度</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                          独立最大步数（5–50）
                        </label>
                        <input
                          type="number"
                          min={5}
                          max={50}
                          placeholder="跟随全局默认"
                          disabled={!canManagePlatform}
                          value={draftWorkerMaxSteps}
                          onChange={(e) => setDraftWorkerMaxSteps(e.target.value)}
                          className="w-full h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] focus:outline-none focus:border-brand"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                          独立超时秒数（30–900）
                        </label>
                        <input
                          type="number"
                          min={30}
                          max={900}
                          placeholder="跟随全局默认"
                          disabled={!canManagePlatform}
                          value={draftWorkerTimeoutSec}
                          onChange={(e) => setDraftWorkerTimeoutSec(e.target.value)}
                          className="w-full h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] focus:outline-none focus:border-brand"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Web Search & Wrapup Prompt */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4 bg-slate-50/60 dark:bg-slate-900/40">
                <label className="flex items-center justify-between gap-4 cursor-pointer">
                  <div className="flex items-center gap-2">
                    <Globe className="w-4 h-4 text-brand-text dark:text-sky-400 shrink-0" />
                    <span className="text-[13px] font-semibold text-slate-900 dark:text-white">
                      允许联网搜索
                    </span>
                    <InfoTooltip
                      align="left"
                      content="需同时在「系统管理 → 运行设置」开启全局联网搜索总开关后生效。"
                    />
                  </div>
                  <span className="relative inline-flex items-center shrink-0">
                    <input
                      type="checkbox"
                      disabled={!canManagePlatform}
                      checked={draftEnableWebSearch}
                      onChange={(e) => setDraftEnableWebSearch(e.target.checked)}
                      className="sr-only peer"
                    />
                    <span className="w-10 h-5.5 bg-slate-200 dark:bg-slate-700 rounded-full peer peer-checked:bg-brand after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-4.5 after:w-4.5 after:transition-all peer-checked:after:translate-x-4.5" />
                  </span>
                </label>

                <div className="pt-3 border-t border-slate-200/80 dark:border-slate-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5">
                      <Clock className="w-4 h-4 text-slate-500" />
                      <span className="text-[13px] font-semibold text-slate-900 dark:text-white">
                        收尾提示词机制
                      </span>
                      <InfoTooltip
                        align="left"
                        content="触及最大步数上限前预留指定轮数（0 表示关闭），引导 Agent 停止新探测并将已确认的漏洞与事实落库后输出总结；留空则使用平台默认收尾词。"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[12px] text-slate-500">预留轮数</span>
                      <input
                        type="number"
                        min={0}
                        max={10}
                        disabled={!canManagePlatform}
                        value={draftWrapupMaxTurns}
                        onChange={(e) =>
                          setDraftWrapupMaxTurns(
                            Math.min(Math.max(Number(e.target.value) || 0, 0), 10),
                          )
                        }
                        className="w-16 h-8 px-2 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12.5px] font-mono text-center"
                      />
                    </div>
                  </div>
                  <textarea
                    rows={3}
                    disabled={!canManagePlatform}
                    value={draftWrapupPrompt}
                    onChange={(e) => setDraftWrapupPrompt(e.target.value)}
                    placeholder="留空使用平台默认收尾提示词：当触达最大步数上限时，引导 Agent 停止新扫描并将已确认发现/事实落库后输出总结..."
                    className="w-full p-3 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12.5px] leading-relaxed focus:outline-none focus:border-brand"
                  />
                </div>
              </div>
              </>
              )}

              {activeTab === 'prompt' && (
                <div className="space-y-4">
                  {/* Core Prompt Toggle */}
                  <label className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 px-4 py-3 cursor-pointer">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[13.5px] font-semibold text-slate-900 dark:text-white">
                        使用系统核心提示词
                      </span>
                      <InfoTooltip
                        align="left"
                        content="开启后将注入 SecDeck 平台标准安全作业规范与工具协作准则；专职汇报或纯问答角色可按需关闭。"
                      />
                    </div>
                    <span className="relative inline-flex items-center shrink-0">
                      <input
                        type="checkbox"
                        disabled={!canManagePlatform}
                        checked={draftUseCorePrompt}
                        onChange={(e) => setDraftUseCorePrompt(e.target.checked)}
                        className="sr-only peer"
                      />
                      <span className="w-10 h-5.5 bg-slate-200 dark:bg-slate-700 rounded-full peer peer-checked:bg-brand after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-4.5 after:w-4.5 after:transition-all peer-checked:after:translate-x-4.5" />
                    </span>
                  </label>

                  {/* Role Instructions */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                        角色专属指令
                      </label>
                      <span className="text-[11.5px] font-mono text-slate-400">
                        {draftInstructions.length} 字符
                      </span>
                    </div>
                    <textarea
                      rows={18}
                      disabled={!canManagePlatform}
                      value={draftInstructions}
                      onChange={(e) => setDraftInstructions(e.target.value)}
                      placeholder="定义该角色的思维方式、工作流重点、输出风格..."
                      className="w-full p-4 rounded-xl bg-slate-50 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 font-mono text-[13px] leading-relaxed focus:outline-none focus:border-brand"
                    />
                  </div>
                </div>
              )}

              {activeTab === 'tools' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative flex-1 min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={toolQuery}
                        onChange={(e) => setToolQuery(e.target.value)}
                        placeholder="搜索内置/原生/CLI 工具..."
                        className="w-full h-8.5 pl-8.5 pr-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12.5px]"
                      />
                    </div>
                    {capLoading && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    {tools
                      .filter(
                        (t) =>
                          t.adapter !== 'mcp' &&
                          t.enabled &&
                          (!toolQuery.trim() ||
                            t.name.toLowerCase().includes(toolQuery.trim().toLowerCase()) ||
                            t.description.toLowerCase().includes(toolQuery.trim().toLowerCase())),
                      )
                      .map((tool) => {
                        const rule =
                          capMap.get(`tool:${tool.id}:`) ?? capMap.get(`tool:${tool.name}:`);
                        const visible = rule ? rule.enabled : true;
                        const used = usageMap.get(`tool:${tool.name}`) ?? 0;
                        return (
                          <label
                            key={tool.id}
                            className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-white dark:bg-slate-900 hover:bg-slate-50/80 dark:hover:bg-slate-800/50 cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-[12.5px] font-semibold text-slate-900 dark:text-white">
                                  {tool.name}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10.5px] text-slate-500">
                                  {tool.adapter}
                                </span>
                                {used > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/50 text-[10.5px] font-medium text-sky-700 dark:text-sky-300">
                                    已调用 {used} 次
                                  </span>
                                )}
                              </div>
                              <div className="text-[11.5px] text-slate-500 truncate">
                                {tool.description}
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              disabled={!canManagePlatform}
                              checked={visible}
                              onChange={(e) =>
                                upsertCapRule('tool', tool.id, '', { enabled: e.target.checked })
                              }
                              className="h-4 w-4 rounded accent-brand shrink-0 cursor-pointer"
                            />
                          </label>
                        );
                      })}
                  </div>
                </div>
              )}

              {activeTab === 'skills' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="relative flex-1 min-w-[200px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={skillQuery}
                        onChange={(e) => setSkillQuery(e.target.value)}
                        placeholder="按名称或简介筛选 Skill..."
                        className="w-full h-8.5 pl-8.5 pr-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12.5px]"
                      />
                    </div>
                    {canManagePlatform && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            skills.forEach((s) =>
                              upsertCapRule('skill', s.id, '', { enabled: s.enabled }),
                            )
                          }
                          className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          已启用全选
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            skills.forEach((s) =>
                              upsertCapRule('skill', s.id, '', { enabled: false }),
                            )
                          }
                          className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11.5px] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          全部隐藏
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    {sortedFilteredSkills.map((skill, idx) => {
                      const prevSkill = idx > 0 ? sortedFilteredSkills[idx - 1] : null;
                      const showDisabledDivider =
                        !skill.enabled && (idx === 0 || Boolean(prevSkill?.enabled));
                      const disabledCount = sortedFilteredSkills.filter((s) => !s.enabled).length;
                      const rule = capMap.get(`skill:${skill.id}:`);
                      const visible = rule ? rule.enabled : true;
                      const used = usageMap.get(`skill:${skill.name}`) ?? 0;
                      return (
                        <React.Fragment key={skill.id}>
                          {showDisabledDivider && (
                            <div className="px-3.5 py-1.5 bg-slate-100/90 dark:bg-slate-800/80 text-[11px] font-semibold text-slate-500 dark:text-slate-400 flex items-center justify-between">
                              <span>全局已停用（不参与运行）</span>
                              <span>{disabledCount} 项</span>
                            </div>
                          )}
                          <label
                            className={`relative flex items-center justify-between gap-3 px-3.5 py-2.5 cursor-pointer transition-colors ${
                              skill.enabled
                                ? 'bg-white dark:bg-slate-900 hover:bg-slate-50/80 dark:hover:bg-slate-800/50'
                                : 'bg-slate-100/80 dark:bg-slate-900/60 opacity-55 hover:opacity-75'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`text-[12.5px] font-semibold ${
                                    skill.enabled
                                      ? 'text-slate-900 dark:text-white'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {skill.name}
                                </span>
                                {!skill.enabled && (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-[10.5px] text-slate-500 dark:text-slate-400">
                                    全局已停用
                                  </span>
                                )}
                                {used > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/50 text-[10.5px] font-medium text-sky-700 dark:text-sky-300">
                                    已调用 {used} 次
                                  </span>
                                )}
                              </div>
                              <div className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
                                {skill.description || '无简介'}
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              disabled={!canManagePlatform}
                              checked={visible}
                              onChange={(e) =>
                                upsertCapRule('skill', skill.id, '', { enabled: e.target.checked })
                              }
                              className="h-4 w-4 rounded accent-brand shrink-0 cursor-pointer"
                            />
                          </label>
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>
              )}

              {activeTab === 'mcp' && (
                <div className="space-y-3">
                  {mcpServers.length === 0 ? (
                    <div className="py-10 text-center text-[12.5px] text-slate-400 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                      暂未配置外部 MCP 服务，请前往「MCP 服务」模块添加。
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {sortedMcpServers.map((server) => {
                        const serverRule = capMap.get(`mcp:${server.id}:`);
                        const serverEnabled = serverRule ? serverRule.enabled : true;
                        const serverTools = tools.filter(
                          (t) => t.adapter === 'mcp' && t.serverId === server.id,
                        );
                        const totalUsed = serverTools.reduce(
                          (acc, t) => acc + (usageMap.get(`mcp:${server.id}:${t.name}`) ?? 0),
                          0,
                        );
                        return (
                          <label
                            key={server.id}
                            className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 px-4 py-3.5 cursor-pointer transition-all ${
                              server.enabled
                                ? 'bg-white dark:bg-slate-900 hover:border-sky-300 dark:hover:border-sky-700'
                                : 'bg-slate-100/80 dark:bg-slate-900/60 opacity-60 hover:opacity-80'
                            }`}
                          >
                            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                              <span className="text-[13.5px] font-bold text-slate-900 dark:text-white">
                                {server.name}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700 text-[10.5px] font-mono text-slate-600 dark:text-slate-300">
                                {server.transport}
                              </span>
                              {serverTools.length > 0 && (
                                <InfoTooltip
                                  align="left"
                                  content={
                                    <div className="space-y-1">
                                      <div className="font-semibold text-white">
                                        包含 {serverTools.length} 个工具（整组开关控制）
                                      </div>
                                      <div className="font-mono text-[10.5px] text-slate-300 break-all">
                                        {serverTools
                                          .slice(0, 8)
                                          .map((t) => t.name)
                                          .join('、')}
                                        {serverTools.length > 8
                                          ? ` 等 ${serverTools.length} 项`
                                          : ''}
                                      </div>
                                    </div>
                                  }
                                >
                                  <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10.5px] text-slate-500">
                                    {serverTools.length} 个工具
                                  </span>
                                </InfoTooltip>
                              )}
                              {totalUsed > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/50 text-[10.5px] text-sky-700 dark:text-sky-300">
                                  已调用 {totalUsed} 次
                                </span>
                              )}
                              {!server.enabled && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-[10.5px] text-slate-500 dark:text-slate-400">
                                  全局已停用
                                </span>
                              )}
                            </div>
                            <span className="relative inline-flex items-center shrink-0">
                              <input
                                type="checkbox"
                                disabled={!canManagePlatform}
                                checked={serverEnabled}
                                onChange={(e) => toggleMcpServerRule(server.id, e.target.checked)}
                                className="sr-only peer"
                              />
                              <span className="w-10 h-5.5 bg-slate-200 dark:bg-slate-700 rounded-full peer peer-checked:bg-brand after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-4.5 after:w-4.5 after:transition-all peer-checked:after:translate-x-4.5" />
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="py-16 text-center text-[13px] text-slate-400">
              暂无可用角色，点击左侧「新建角色」开始配置。
            </div>
          )
        }
      />
      )}

      {/* Create Role Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建 Agent 角色"
        size="lg"
        bodyClassName="p-5"
      >
        <form onSubmit={handleCreateAgent} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                角色名称 *
              </label>
              <input
                required
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="例如：代码审计专家 / 漏洞验真子角色"
                className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:border-brand"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                  角色定位
                </label>
                <InfoTooltip
                  align="right"
                  content="角色定位在创建后将锁定；专职子 Agent 创建后可在「内置工具 / Skill / MCP」页签精细配置独立权限矩阵。"
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                {(
                  [
                    ['main', '主控 Agent'],
                    ['sub', '专职子 Agent'],
                  ] as const
                ).map(([roleKey, label]) => (
                  <button
                    key={roleKey}
                    type="button"
                    onClick={() => setNewAgentRole(roleKey)}
                    className={`h-7 rounded-md text-[12px] font-semibold transition-colors cursor-pointer ${
                      newAgentRole === roleKey
                        ? 'bg-white dark:bg-slate-900 text-brand-text dark:text-sky-300 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {newAgentRole === 'main' && (
            <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2.5 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
              <div className="flex items-center gap-1.5">
                <span className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                  允许调用子 Agent（并行编排）
                </span>
                <InfoTooltip
                  align="left"
                  content="开启后可在拓扑画布中直接勾选授权该主控调用哪些专职子 Agent。"
                />
              </div>
              <input
                type="checkbox"
                checked={newAllowSubAgents}
                onChange={(e) => setNewAllowSubAgents(e.target.checked)}
                className="h-4 w-4 accent-brand"
              />
            </label>
          )}

          <div className="space-y-1.5">
            <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
              角色简介
            </label>
            <input
              type="text"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="简述该角色适用场景..."
              className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:border-brand"
            />
          </div>

          <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-700 p-3 cursor-pointer">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
                使用系统核心提示词
              </span>
              <InfoTooltip
                align="left"
                content="渗透与审计角色建议开启；通用问答或报告润色角色可关闭。"
              />
            </div>
            <input
              type="checkbox"
              checked={newUseCorePrompt}
              onChange={(e) => setNewUseCorePrompt(e.target.checked)}
              className="h-4 w-4 accent-brand"
            />
          </label>

          <div className="space-y-1.5">
            <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
              角色专属指令
            </label>
            <textarea
              rows={6}
              value={newInstructions}
              onChange={(e) => setNewInstructions(e.target.value)}
              placeholder="定义该角色的职责、工作流重点或输出要求..."
              className="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12.5px] focus:outline-none focus:border-brand"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="h-9 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-[13px] text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={creating || !newName.trim()}
              className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{creating ? '创建中...' : '创建角色'}</span>
            </button>
          </div>
        </form>
      </Modal>
      {/* Archive / Delete / Set-Default Confirmation Modal */}
      <Modal
        open={Boolean(confirmAction)}
        onClose={() => {
          if (!confirmBusy) setConfirmAction(null);
        }}
        title={
          confirmAction?.type === 'delete'
            ? '确认彻底删除角色'
            : confirmAction?.type === 'set-default'
              ? '确认切换默认角色'
              : '确认归档角色'
        }
        size="sm"
        bodyClassName="p-5 space-y-4"
      >
        {confirmAction && (
          <>
            <p className="text-[13.5px] text-slate-600 dark:text-slate-300 leading-relaxed">
              {confirmAction.type === 'set-default' ? (
                <>
                  确定将「
                  <strong className="text-slate-900 dark:text-white">
                    {confirmAction.agent.name}
                  </strong>
                  」设为默认角色吗？后续新建对话将默认使用该角色。
                </>
              ) : confirmAction.type === 'archive' ? (
                <>
                  确定归档角色「
                  <strong className="text-slate-900 dark:text-white">
                    {confirmAction.agent.name}
                  </strong>
                  」吗？归档后将自动停用并从活跃列表与对话选择器中隐藏，可随时在「已归档」中恢复。
                </>
              ) : (
                <>
                  确定永久删除角色「
                  <strong className="text-slate-900 dark:text-white">
                    {confirmAction.agent.name}
                  </strong>
                  」吗？此操作不可恢复。
                </>
              )}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={confirmBusy}
                onClick={() => setConfirmAction(null)}
                className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={confirmBusy}
                onClick={async () => {
                  if (confirmAction.type === 'set-default') {
                    setConfirmBusy(true);
                    try {
                      await onSwitchMainAgent(confirmAction.agent.id);
                      setConfirmAction(null);
                    } finally {
                      setConfirmBusy(false);
                    }
                  } else if (confirmAction.type === 'archive') {
                    await handleArchiveAgent(confirmAction.agent, true);
                  } else {
                    await handleDeleteAgent(confirmAction.agent);
                  }
                }}
                className={`h-8.5 px-4 rounded-lg text-white text-[12.5px] font-semibold cursor-pointer disabled:opacity-50 ${
                  confirmAction.type === 'delete'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : confirmAction.type === 'set-default'
                      ? 'bg-brand hover:bg-brand-hover'
                      : 'bg-amber-600 hover:bg-amber-700'
                }`}
              >
                {confirmBusy
                  ? '处理中...'
                  : confirmAction.type === 'delete'
                    ? '确认删除'
                    : confirmAction.type === 'set-default'
                      ? '确认切换'
                      : '确认归档'}
              </button>
            </div>
          </>
        )}
      </Modal>
    </div>
  );
};
