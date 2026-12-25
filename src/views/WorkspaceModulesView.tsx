import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Bar,
  BarChart,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Edit3,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Filter,
  Globe,
  HardDrive,
  Layers,
  Lock,
  Eye,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  Sliders,
  Terminal,
  Trash2,
  Upload,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { apiClient, ApiError } from '../lib/api-client';
import {
  ApiMainAgentCapabilities,
  ApiMainAgentResponse,
  ApiProvider,
  ApiResource,
  ApiResourceKind,
  ApiRuntimeCapability,
  ApiStorage,
  ApiToolManagement,
  CurrentIdentity,
  formatLocalDateTime,
  formatRelativeTime,
  hasPermission,
} from '../types/api';
import { PrimaryNavRoute, ProjectRecord, ToastMessage } from '../types/sentinelforge';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { ScopeBadge } from '../components/ui/Primitives';
import { ConfirmModal } from '../components/ui/Modal';
import { MasterDetailLayout } from '../components/ui/MasterDetailLayout';
import {
  CardGridSkeleton,
  ListRowsSkeleton,
  TableRowsSkeleton,
} from '../components/ui/PageStates';
import {
  ParsedAgent,
  ParsedMcpServer,
  ParsedSkill,
  ParsedTool,
  SkillFileValue,
  SkillTreeEntry,
  formatBytes,
  unwrapList,
} from './workspace-modules/types';
import { AgentConfigModule } from './workspace-modules/AgentConfigModule';
import { ToolsModule } from './workspace-modules/ToolsModule';
import { McpModule } from './workspace-modules/McpModule';
import { MarkdownRenderer } from '../components/MarkdownRenderer';

interface WorkspaceModulesViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  projects: ProjectRecord[];
  onRefreshResources: () => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

function isMarkdownPath(filePath: string) {
  const normalized = filePath.toLowerCase();
  return normalized.endsWith('.md') || normalized.endsWith('.markdown');
}

async function fileToBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function parseMcpResource(res: ApiResource): ParsedMcpServer {
  const cfg = (res.config || {}) as Record<string, unknown>;
  const rawTransport = String(cfg.transport || 'http');
  const transport: 'stdio' | 'http' | 'sse' =
    rawTransport === 'stdio' || rawTransport === 'command'
      ? 'stdio'
      : rawTransport === 'sse'
      ? 'sse'
      : 'http';
  const envObj =
    cfg.env && typeof cfg.env === 'object' && !Array.isArray(cfg.env)
      ? (cfg.env as Record<string, unknown>)
      : {};
  const rawTools = Array.isArray(cfg.tools) ? cfg.tools : [];
  const tools = rawTools.map((item, idx) => {
    if (typeof item === 'string') {
      return { name: item, raw: item };
    }
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      return {
        name: String(obj.name || obj.id || `tool_${idx + 1}`),
        description: typeof obj.description === 'string' ? obj.description : undefined,
        raw: item,
      };
    }
    return { name: String(item), raw: item };
  });

  const healthRaw =
    cfg.health && typeof cfg.health === 'object'
      ? (cfg.health as Record<string, unknown>)
      : null;

  return {
    id: res.id,
    name: res.name,
    enabled: res.enabled,
    transport,
    url: typeof cfg.url === 'string' ? cfg.url : '',
    command: typeof cfg.command === 'string' ? cfg.command : '',
    args: Array.isArray(cfg.args) ? cfg.args.map((a) => String(a)) : [],
    envVars: Object.entries(envObj).map(([key, value]) => ({ key, value: String(value ?? '') })),
    timeoutSec: typeof cfg.timeoutSec === 'number' ? cfg.timeoutSec : 30,
    remark: typeof cfg.remark === 'string' ? cfg.remark : '',
    tools,
    health: healthRaw
      ? {
          ok: Boolean(healthRaw.ok),
          message: String(healthRaw.message || ''),
          checkedAt: typeof healthRaw.checkedAt === 'string' ? healthRaw.checkedAt : undefined,
          latencyMs: typeof healthRaw.latencyMs === 'number' ? healthRaw.latencyMs : undefined,
          code: typeof healthRaw.code === 'string' ? healthRaw.code : undefined,
        }
      : null,
    runtime: res.runtime,
    rawConfig: cfg,
  };
}

function parseSkillResource(res: ApiResource): ParsedSkill {
  const cfg = (res.config || {}) as Record<string, unknown>;
  return {
    id: res.id,
    name: res.name,
    enabled: res.enabled,
    description: typeof cfg.description === 'string' ? cfg.description : '',
    instructions: typeof cfg.instructions === 'string' ? cfg.instructions : '',
    updatedAt: res.updatedAt,
    directory: typeof cfg.directory === 'string' ? cfg.directory : '',
    entrypoint: typeof cfg.entrypoint === 'string' ? cfg.entrypoint : 'SKILL.md',
    digest: typeof cfg.digest === 'string' ? cfg.digest : '',
    source:
      cfg.source && typeof cfg.source === 'object' && !Array.isArray(cfg.source)
        ? (cfg.source as Record<string, unknown>)
        : null,
  };
}

function parseAgentResource(res: ApiResource): ParsedAgent {
  const cfg = (res.config || {}) as Record<string, unknown>;
  return {
    id: res.id,
    name: res.name,
    enabled: res.enabled,
    description: typeof cfg.description === 'string' ? cfg.description : '',
    instructions: typeof cfg.instructions === 'string' ? cfg.instructions : '',
    useCorePrompt: cfg.useCorePrompt !== false,
    agentRole: cfg.agentRole === 'sub' ? 'sub' : 'main',
    allowSubAgents: Boolean(cfg.allowSubAgents),
    subAgentAccessMode: cfg.subAgentAccessMode === 'selected' ? 'selected' : 'all',
    allowedSubAgentIds: Array.isArray(cfg.allowedSubAgentIds)
      ? cfg.allowedSubAgentIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [],
    maxParallelWorkers:
      typeof cfg.maxParallelWorkers === 'number'
        ? Math.min(Math.max(Math.round(cfg.maxParallelWorkers), 1), 5)
        : 3,
    workerPreset:
      cfg.workerPreset === 'verify'
        ? 'verify'
        : cfg.workerPreset === 'report'
          ? 'report'
          : 'recon',
    archived: Boolean(cfg.archived),
    enableWebSearch: Boolean(cfg.enableWebSearch),
    thinkingLevel:
      cfg.thinkingLevel === 'off' ||
      cfg.thinkingLevel === 'low' ||
      cfg.thinkingLevel === 'medium' ||
      cfg.thinkingLevel === 'high'
        ? cfg.thinkingLevel
        : null,
    workerMaxSteps: typeof cfg.workerMaxSteps === 'number' ? cfg.workerMaxSteps : null,
    workerTimeoutSec: typeof cfg.workerTimeoutSec === 'number' ? cfg.workerTimeoutSec : null,
    wrapupPrompt: typeof cfg.wrapupPrompt === 'string' ? cfg.wrapupPrompt : '',
    wrapupMaxTurns:
      typeof cfg.wrapupMaxTurns === 'number'
        ? Math.min(Math.max(Math.round(cfg.wrapupMaxTurns), 0), 10)
        : 2,
    timeoutWrapupPrompt: typeof cfg.timeoutWrapupPrompt === 'string' ? cfg.timeoutWrapupPrompt : '',
    maxLoops: typeof cfg.maxLoops === 'number' ? cfg.maxLoops : null,
    inferenceTimeout: typeof cfg.inferenceTimeout === 'number' ? cfg.inferenceTimeout : null,
    updatedAt: res.updatedAt,
    rawConfig: cfg,
  };
}

function parseToolResource(res: ApiResource): ParsedTool {
  const cfg = (res.config || {}) as Record<string, unknown>;
  const rawAdapter = String(cfg.adapter || 'builtin');
  const adapter: 'builtin' | 'native' | 'cli' | 'mcp' =
    rawAdapter === 'native' ? 'native' : rawAdapter === 'cli' ? 'cli' : rawAdapter === 'mcp' ? 'mcp' : 'builtin';
  const systemManaged = adapter === 'builtin' || adapter === 'native';
  const management: ApiToolManagement = systemManaged
    ? {
        source: 'system',
        definitionEditable: false,
        enabledEditable: false,
        deletable: false,
      }
    : res.management ||
      (res.id.startsWith('mcp-tool-') || adapter === 'mcp'
        ? {
            source: 'mcp',
            definitionEditable: false,
            enabledEditable: true,
            deletable: false,
          }
        : {
            source: 'custom',
            definitionEditable: true,
            enabledEditable: true,
            deletable: true,
          });
  const params =
    cfg.parameters && typeof cfg.parameters === 'object' && !Array.isArray(cfg.parameters)
      ? (cfg.parameters as Record<string, unknown>)
      : { type: 'object', properties: {} };

  return {
    id: res.id,
    name: res.name,
    enabled: systemManaged ? true : res.enabled,
    adapter,
    executor: typeof cfg.executor === 'string' ? cfg.executor : res.name,
    description: typeof cfg.description === 'string' ? cfg.description : '',
    parameters: params,
    requiresApproval: Boolean(cfg.requiresApproval),
    replaySafe: Boolean(cfg.replaySafe),
    readOnly: cfg.readOnly !== undefined ? Boolean(cfg.readOnly) : true,
    timeoutSec: typeof cfg.timeoutSec === 'number' ? cfg.timeoutSec : 30,
    rateLimit: typeof cfg.rateLimit === 'number' ? cfg.rateLimit : 60,
    command: Array.isArray(cfg.command) ? cfg.command.map((c) => String(c)) : [],
    serverId: typeof cfg.serverId === 'string' ? cfg.serverId : '',
    scopeRequired: adapter === 'cli' || adapter === 'native' ? false : cfg.scopeRequired !== undefined ? Boolean(cfg.scopeRequired) : false,
    targetPaths: Array.isArray(cfg.targetPaths) ? cfg.targetPaths.map((p) => String(p)) : [],
    management,
    rawConfig: cfg,
    availability: res.availability,
  };
}

function toolAdapterLabel(adapter: ParsedTool['adapter']) {
  return {
    builtin: '内置',
    native: 'Pi 原生',
    cli: '宿主 CLI',
    mcp: 'MCP 桥接',
  }[adapter];
}

const MCP_JSON_TEMPLATE = `{
  "mcpServers": {
    "example-mcp": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "/tmp"
      ],
      "env": {},
      "timeout": 30
    }
  }
}`;

export const WorkspaceModulesView: React.FC<WorkspaceModulesViewProps> = ({
  identity,
  activeRoute,
  onNavigate,
  projects,
  onRefreshResources,
  onToast,
}) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const canReadProjects = hasPermission(identity, 'projects:read');
  const canManagePlatform = hasPermission(identity, 'platform:manage');
  const canExportReports = hasPermission(identity, 'reports:export');

  // Shared loading / error states
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const updateModuleSearch = (
    updates: Record<string, string | null>,
    defaults: Record<string, string> = {}
  ) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        Object.entries(updates).forEach(([key, value]) => {
          if (!value || value === defaults[key]) next.delete(key);
          else next.set(key, value);
        });
        return next;
      },
      { replace: true }
    );
  };

  // ---------------- MCP State ----------------
  const [mcpServers, setMcpServers] = useState<ParsedMcpServer[]>([]);
  const rawMcpFilter = searchParams.get('filter');
  const mcpFilter: 'all' | 'stdio' | 'sse' | 'http' =
    rawMcpFilter === 'stdio' || rawMcpFilter === 'sse' || rawMcpFilter === 'http'
      ? rawMcpFilter
      : 'all';
  const setMcpFilter = (value: 'all' | 'stdio' | 'sse' | 'http') =>
    updateModuleSearch({ filter: value }, { filter: 'all' });
  const [connectingMcpId, setConnectingMcpId] = useState<string | null>(null);
  const [mcpModal, setMcpModal] = useState<{
    mode: 'create' | 'edit';
    inputType: 'form' | 'json';
    id?: string;
    name: string;
    remark: string;
    enabled: boolean;
    transport: 'stdio' | 'http' | 'sse';
    url: string;
    command: string;
    argsText: string;
    envVars: { key: string; value: string }[];
    timeoutSec: number;
    jsonText: string;
  } | null>(null);
  const [schemaModalServer, setSchemaModalServer] = useState<ParsedMcpServer | null>(null);

  // ---------------- Skills State ----------------
  const [skills, setSkills] = useState<ParsedSkill[]>([]);
  const skillSearch = searchParams.get('q') || '';
  const skillOnlyEnabled = searchParams.get('enabled') !== '0';
  const selectedSkillId = searchParams.get('skill') || '';
  const setSkillSearch = (value: string) => updateModuleSearch({ q: value });
  const setSkillOnlyEnabled = (value: boolean | ((previous: boolean) => boolean)) => {
    const next = typeof value === 'function' ? value(skillOnlyEnabled) : value;
    updateModuleSearch({ enabled: next ? null : '0' });
  };
  const setSelectedSkillId = (
    value: string | ((previous: string) => string)
  ) => {
    const next = typeof value === 'function' ? value(selectedSkillId) : value;
    updateModuleSearch({ skill: next || null });
  };
  const [skillDraft, setSkillDraft] = useState<
    Pick<ParsedSkill, 'name' | 'description' | 'instructions' | 'enabled'> | null
  >(null);
  const [newSkillModalOpen, setNewSkillModalOpen] = useState(false);
  const [newSkillDraft, setNewSkillDraft] = useState({
    name: '',
    description: '',
    instructions: '',
    enabled: true,
  });
  const [skillEditorMode, setSkillEditorMode] = useState<'document' | 'directory'>('document');
  const [skillTree, setSkillTree] = useState<SkillTreeEntry[]>([]);
  const [selectedSkillDirectory, setSelectedSkillDirectory] = useState('');
  const [selectedSkillPath, setSelectedSkillPath] = useState('SKILL.md');
  const [skillFile, setSkillFile] = useState<SkillFileValue | null>(null);
  const [skillFileLoading, setSkillFileLoading] = useState(false);
  const [skillDetailDialogOpen, setSkillDetailDialogOpen] = useState(false);
  const [skillDeleteCandidate, setSkillDeleteCandidate] = useState<string | null>(null);
  const [skillNewEntryPath, setSkillNewEntryPath] = useState('');
  const [skillImporting, setSkillImporting] = useState(false);
  const [skillGitModalOpen, setSkillGitModalOpen] = useState(false);
  const [skillGitUrl, setSkillGitUrl] = useState('');
  const [skillGitCandidates, setSkillGitCandidates] = useState<
    Array<{
      rootPath: string;
      name: string;
      description: string;
      fileCount: number;
      totalBytes: number;
    }>
  >([]);
  const [selectedGitSkillRoot, setSelectedGitSkillRoot] = useState('');
  const [skillGitLoading, setSkillGitLoading] = useState(false);
  const skillFolderInputRef = useRef<HTMLInputElement | null>(null);
  const skillZipInputRef = useRef<HTMLInputElement | null>(null);
  const skillAssetInputRef = useRef<HTMLInputElement | null>(null);
  const skillDetailDialogRef = useRef<HTMLDialogElement | null>(null);

  // ---------------- Agents Config State (Single Main Agent) ----------------
  const [agents, setAgents] = useState<ParsedAgent[]>([]);
  const [confirmedMainAgent, setConfirmedMainAgent] = useState<ParsedAgent | null>(null);
  const [confirmedMainAgentId, setConfirmedMainAgentId] = useState<string | null>(null);
  const [mainAgentCapabilities, setMainAgentCapabilities] =
    useState<ApiMainAgentCapabilities | null>(null);
  const [mainAgentApiReady, setMainAgentApiReady] = useState(false);
  const [mainAgentForbidden, setMainAgentForbidden] = useState(false);
  const [settingMainAgentId, setSettingMainAgentId] = useState<string | null>(null);
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [availableToolNames, setAvailableToolNames] = useState<string[]>([]);
  const [agentModal, setAgentModal] = useState<{
    mode: 'create' | 'edit';
    id?: string;
    name: string;
    enabled: boolean;
    description: string;
    instructions: string;
  } | null>(null);

  // ---------------- Tools State ----------------
  const [tools, setTools] = useState<ParsedTool[]>([]);
  const [hostPrograms, setHostPrograms] = useState<Record<string, string | null>>({});
  const [piCapabilities, setPiCapabilities] = useState<ApiRuntimeCapability[]>([]);
  const toolSearch = searchParams.get('q') || '';
  const rawToolAdapterFilter = searchParams.get('filter');
  const toolAdapterFilter: 'all' | 'builtin' | 'native' | 'cli' | 'mcp' =
    rawToolAdapterFilter === 'builtin' ||
    rawToolAdapterFilter === 'native' ||
    rawToolAdapterFilter === 'cli' ||
    rawToolAdapterFilter === 'mcp'
      ? rawToolAdapterFilter
      : 'all';
  const selectedToolId = searchParams.get('tool') || '';
  const setToolSearch = (value: string) => updateModuleSearch({ q: value });
  const setToolAdapterFilter = (
    value: 'all' | 'builtin' | 'native' | 'cli' | 'mcp'
  ) => updateModuleSearch({ filter: value }, { filter: 'all' });
  const setSelectedToolId = (
    value: string | ((previous: string) => string)
  ) => {
    const next = typeof value === 'function' ? value(selectedToolId) : value;
    updateModuleSearch({ tool: next || null });
  };
  const [toolModal, setToolModal] = useState<{
    mode: 'create' | 'edit';
    id?: string;
    name: string;
    enabled: boolean;
    adapter: 'builtin' | 'native' | 'cli' | 'mcp';
    executor: string;
    description: string;
    rateLimit: number;
    timeoutSec: number;
    requiresApproval: boolean;
    replaySafe: boolean;
    readOnly: boolean;
    scopeRequired: boolean;
    commandText: string;
      serverId: string;
    targetPathsText: string;
    parametersText: string;
    detailLevel: 'simple' | 'advanced';
    management?: ApiToolManagement;
  } | null>(null);

  // ---------------- Storage Management State ----------------
  const [storage, setStorage] = useState<ApiStorage | null>(null);
  const storageSearch = searchParams.get('q') || '';
  const parsedStoragePage = Number.parseInt(searchParams.get('page') || '1', 10);
  const storagePage =
    Number.isFinite(parsedStoragePage) && parsedStoragePage > 0 ? parsedStoragePage : 1;
  const setStorageSearch = (value: string) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set('q', value);
        else next.delete('q');
        next.delete('page');
        return next;
      },
      { replace: true }
    );
  };
  const setStoragePage = (value: number | ((previous: number) => number)) => {
    const next = typeof value === 'function' ? value(storagePage) : value;
    updateModuleSearch({ page: String(Math.max(1, next)) }, { page: '1' });
  };
  const navigate = useNavigate();
  const [expandedStorageProjectId, setExpandedStorageProjectId] = useState<string | null>(null);

  // ---------------- Fetchers ----------------
  const loadResourcesKind = useCallback(async (kind: ApiResourceKind) => {
    const res = await apiClient.get<unknown>(`/api/v1/resources/${kind}`);
    return unwrapList<ApiResource>(res);
  }, []);

  const refreshMcp = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const items = await loadResourcesKind('mcp');
      setMcpServers(items.map(parseMcpResource));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载 MCP 服务器列表失败');
    } finally {
      setLoading(false);
    }
  }, [loadResourcesKind]);

  const refreshSkills = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const items = await loadResourcesKind('skills');
      const parsed = items.map(parseSkillResource);
      setSkills(parsed);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载技能列表失败');
    } finally {
      setLoading(false);
    }
  }, [loadResourcesKind]);

  const refreshAgents = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setMainAgentForbidden(false);
    try {
      const [agentRaw, mainRes, toolRaw, providerRes] = await Promise.all([
        loadResourcesKind('agents').catch(() => [] as ApiResource[]),
        canReadProjects
          ? apiClient
              .get<ApiMainAgentResponse>('/api/v1/agents/main')
              .then((res) => ({ ok: true as const, res, error: null }))
              .catch((err) => ({ ok: false as const, res: null, error: err }))
          : Promise.resolve({
              ok: false as const,
              res: null,
              error: new ApiError(403, 'FORBIDDEN', '缺少 projects:read 权限'),
            }),
        loadResourcesKind('tools').catch(() => [] as ApiResource[]),
        apiClient.get<unknown>('/api/v1/providers').catch(() => []),
      ]);
      const parsedAgents = agentRaw.map(parseAgentResource);
      setAgents(parsedAgents);
      setAvailableToolNames(toolRaw.map((t) => t.name));
      setProviders(unwrapList<ApiProvider>(providerRes));

      if (mainRes.ok && mainRes.res) {
        const rawMainAgent = mainRes.res.agent || mainRes.res.data?.agent || null;
        const parsedMain = rawMainAgent ? parseAgentResource(rawMainAgent) : null;
        const resolvedId =
          parsedMain?.id ||
          mainRes.res.agentId ||
          mainRes.res.id ||
          mainRes.res.data?.agentId ||
          mainRes.res.data?.id ||
          null;
        const resolvedCaps =
          mainRes.res.capabilities || mainRes.res.data?.capabilities || null;

        setConfirmedMainAgent(parsedMain);
        setConfirmedMainAgentId(resolvedId);
        setMainAgentCapabilities(resolvedCaps);
        setMainAgentApiReady(Boolean(resolvedId));
      } else {
        setConfirmedMainAgent(null);
        setConfirmedMainAgentId(null);
        setMainAgentCapabilities(null);
        setMainAgentApiReady(false);
        if (mainRes.error instanceof ApiError && mainRes.error.status === 403) {
          setMainAgentForbidden(true);
        }
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载 Agent 配置失败');
    } finally {
      setLoading(false);
    }
  }, [canReadProjects, loadResourcesKind]);

  const refreshTools = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [toolRaw, mcpRaw, capabilityRes] = await Promise.all([
        loadResourcesKind('tools'),
        loadResourcesKind('mcp').catch(() => [] as ApiResource[]),
        apiClient.get<unknown>('/api/v1/runtime/capabilities').catch(() => []),
      ]);
      const parsed = toolRaw.map(parseToolResource);
      setTools(parsed);
      setMcpServers(mcpRaw.map(parseMcpResource));
      setPiCapabilities(unwrapList<ApiRuntimeCapability>(capabilityRes));
      setHostPrograms((capabilityRes as { programs?: Record<string, string | null> })?.programs ?? {});
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载工具列表失败');
    } finally {
      setLoading(false);
    }
  }, [loadResourcesKind]);

  const refreshStorage = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiClient.get<ApiStorage>('/api/v1/storage');
      setStorage(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载存储容量统计失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const probeMcpHealthQuietly = useCallback(async () => {
    try {
      const res = await apiClient.post<{
        data?: Array<{
          id: string;
          health: {
            ok: boolean;
            message: string;
            checkedAt?: string;
            latencyMs?: number;
            code?: string;
          } | null;
          runtime?: ApiResource['runtime'];
        }>;
      }>('/api/v1/mcp/health-check', {});
      const updates = Array.isArray(res?.data) ? res.data : [];
      if (updates.length === 0) return;
      const byId = new Map(updates.map((u) => [u.id, u]));
      setMcpServers((prev) =>
        prev.map((srv) => {
          const hit = byId.get(srv.id);
          if (!hit) return srv;
          return {
            ...srv,
            ...(hit.health ? { health: hit.health } : {}),
            ...(hit.runtime ? { runtime: hit.runtime } : {}),
          };
        }),
      );
    } catch {
      /* background live probe is best-effort */
    }
  }, []);

  useEffect(() => {
    setLoadError(null);
    if (activeRoute === 'mcp') {
      void refreshMcp().then(() => {
        void probeMcpHealthQuietly();
      });
    } else if (activeRoute === 'skills') {
      void refreshSkills();
    } else if (activeRoute === 'agents') {
      void Promise.all([refreshAgents(), refreshTools(), refreshSkills(), refreshMcp()]);
    } else if (activeRoute === 'tools') {
      void refreshTools();
    } else if (activeRoute === 'settings-storage') {
      void refreshStorage();
    }
  }, [
    activeRoute,
    refreshMcp,
    probeMcpHealthQuietly,
    refreshSkills,
    refreshAgents,
    refreshTools,
    refreshStorage,
  ]);

  // Sync skill draft whenever selected skill changes
  const selectedSkill = useMemo(
    () => skills.find((s) => s.id === selectedSkillId) || skills[0] || null,
    [skills, selectedSkillId]
  );

  useEffect(() => {
    if (!selectedSkill) {
      setSkillDraft(null);
      setSkillTree([]);
      setSkillFile(null);
      setSkillDetailDialogOpen(false);
      return;
    }
    setSkillDraft({
      name: selectedSkill.name,
      enabled: selectedSkill.enabled,
      description: selectedSkill.description,
      instructions: selectedSkill.instructions,
    });
    setSelectedSkillDirectory('');
    setSelectedSkillPath(selectedSkill.entrypoint || 'SKILL.md');
    setSkillFile(null);
    setSkillDeleteCandidate(null);

    // Skills list is loaded in summary mode (without full instructions);
    // hydrate full instructions on demand when viewing/editing a skill.
    if (activeRoute === 'skills' && !selectedSkill.instructions) {
      let alive = true;
      const skillId = selectedSkill.id;
      void apiClient
        .get<ApiResource>(`/api/v1/resources/skills/${encodeURIComponent(skillId)}`)
        .then((full) => {
          if (!alive) return;
          const cfg = (full.config || {}) as Record<string, unknown>;
          const fullInstructions =
            typeof cfg.instructions === 'string' ? cfg.instructions : '';
          if (!fullInstructions) return;
          setSkillDraft((prev) =>
            prev && !prev.instructions ? { ...prev, instructions: fullInstructions } : prev
          );
        })
        .catch(() => {
          /* ignore background hydration failure */
        });
      return () => {
        alive = false;
      };
    }
  }, [selectedSkill, activeRoute]);

  const loadSkillFile = useCallback(async (skillId: string, filePath: string) => {
    setSkillFileLoading(true);
    try {
      const file = await apiClient.get<SkillFileValue>(
        `/api/v1/skills/${encodeURIComponent(skillId)}/file?path=${encodeURIComponent(filePath)}`
      );
      setSelectedSkillPath(filePath);
      setSkillFile(file);
      setSkillDeleteCandidate(null);
    } catch (err) {
      onToast({
        title: '读取技能文件失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSkillFileLoading(false);
    }
  }, [onToast]);

  const refreshSkillTree = useCallback(async (
    skillId: string,
    preferredPath?: string
  ) => {
    try {
      const response = await apiClient.get<{
        files: SkillTreeEntry[];
        config: Record<string, unknown>;
      }>(`/api/v1/skills/${encodeURIComponent(skillId)}/tree`);
      setSkillTree(response.files);
      setSelectedSkillDirectory((current) =>
        !current ||
        response.files.some(
          (entry) => entry.type === 'directory' && entry.path === current
        )
          ? current
          : ''
      );
      const nextPath =
        preferredPath &&
        response.files.some(
          (entry) => entry.type === 'file' && entry.path === preferredPath
        )
          ? preferredPath
          : response.files.some(
                (entry) => entry.type === 'file' && entry.path === 'SKILL.md'
              )
            ? 'SKILL.md'
            : response.files.find((entry) => entry.type === 'file')?.path;
      if (nextPath) await loadSkillFile(skillId, nextPath);
    } catch (err) {
      onToast({
        title: '加载技能目录失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    }
  }, [loadSkillFile, onToast]);

  useEffect(() => {
    if (activeRoute !== 'skills' || skillEditorMode !== 'directory' || !selectedSkill) return;
    if (skillFile?.path === selectedSkillPath) return;
    void refreshSkillTree(selectedSkill.id, selectedSkillPath);
  }, [
    activeRoute,
    refreshSkillTree,
    selectedSkill,
    skillFile?.path,
    selectedSkillPath,
    skillEditorMode,
  ]);

  useEffect(() => {
    if (activeRoute !== 'skills') setSkillDetailDialogOpen(false);
  }, [activeRoute]);

  useEffect(() => {
    const dialog = skillDetailDialogRef.current;
    if (!dialog) return;
    if (skillDetailDialogOpen && selectedSkill && !dialog.open) dialog.showModal();
    else if (!skillDetailDialogOpen && dialog.open) dialog.close();
  }, [selectedSkill, skillDetailDialogOpen]);

  // ---------------- MCP Actions ----------------
  const openCreateMcpModal = () => {
    setMcpModal({
      mode: 'create',
      inputType: 'form',
      name: '',
      remark: '',
      enabled: true,
      transport: 'http',
      url: '',
      command: '',
      argsText: '',
      envVars: [],
      timeoutSec: 30,
      jsonText: MCP_JSON_TEMPLATE,
    });
  };

  const openEditMcpModal = (srv: ParsedMcpServer) => {
    const jsonPreview = JSON.stringify(
      {
        mcpServers: {
          [srv.name]:
            srv.transport === 'stdio'
              ? {
                  command: srv.command,
                  args: srv.args,
                  env: Object.fromEntries(srv.envVars.map((e) => [e.key, e.value])),
                  timeout: srv.timeoutSec,
                }
              : {
                  url: srv.url,
                  transport: srv.transport,
                  env: Object.fromEntries(srv.envVars.map((e) => [e.key, e.value])),
                  timeout: srv.timeoutSec,
                },
        },
      },
      null,
      2
    );
    setMcpModal({
      mode: 'edit',
      inputType: 'form',
      id: srv.id,
      name: srv.name,
      remark: srv.remark,
      enabled: srv.enabled,
      transport: srv.transport,
      url: srv.url,
      command: srv.command,
      argsText: srv.args.join(' '),
      envVars: srv.envVars.length ? [...srv.envVars] : [],
      timeoutSec: srv.timeoutSec,
      jsonText: jsonPreview,
    });
  };

  const handleSaveMcpModal = async (autoConnect = true) => {
    if (!mcpModal || saving) return;

    let name = mcpModal.name.trim();
    let enabled = mcpModal.enabled;
    let config: Record<string, unknown>;

    if (mcpModal.inputType === 'json') {
      try {
        const parsed = JSON.parse(mcpModal.jsonText);
        const entries = Object.entries(parsed?.mcpServers || {});
        if (!entries.length) {
          onToast({
            title: 'JSON 格式校验失败',
            message: '请在 mcpServers 下至少定义一个服务器。',
            variant: 'error',
          });
          return;
        }
        const [srvName, rawCfg] = entries[0] as [string, Record<string, unknown>];
        name = srvName.trim();
        const rawTransport = String(rawCfg.transport || (rawCfg.command ? 'stdio' : 'http'));
        const transport: 'stdio' | 'http' | 'sse' =
          rawTransport === 'stdio' || rawTransport === 'command'
            ? 'stdio'
            : rawTransport === 'sse'
            ? 'sse'
            : 'http';
        const envObj: Record<string, string> = {};
        if (rawCfg.env && typeof rawCfg.env === 'object') {
          for (const [k, v] of Object.entries(rawCfg.env as Record<string, unknown>)) {
            if (k.trim()) envObj[k.trim()] = String(v ?? '');
          }
        }
        config = {
          transport,
          url: typeof rawCfg.url === 'string' ? rawCfg.url : '',
          command: typeof rawCfg.command === 'string' ? rawCfg.command : '',
          args: Array.isArray(rawCfg.args) ? rawCfg.args.map((x) => String(x)) : [],
          env: envObj,
          timeoutSec: Math.min(300, Math.max(1, Number(rawCfg.timeoutSec ?? rawCfg.timeout) || 30)),
          ...(mcpModal.remark.trim() ? { remark: mcpModal.remark.trim() } : {}),
        };
      } catch {
        onToast({
          title: 'JSON 解析错误',
          message: '请检查 mcpServers JSON 语法是否正确。',
          variant: 'error',
        });
        return;
      }
    } else {
      if (!name) {
        onToast({
          title: '请填写服务器名称',
          message: '名称不能为空。',
          variant: 'error',
        });
        return;
      }
      const envObj: Record<string, string> = {};
      mcpModal.envVars.forEach((e) => {
        if (e.key.trim()) envObj[e.key.trim()] = e.value;
      });
      const argsList = mcpModal.argsText
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);

      if (mcpModal.transport === 'stdio' && !mcpModal.command.trim()) {
        onToast({
          title: '请填写启动命令',
          message: 'stdio 方式需要指定可执行命令。',
          variant: 'error',
        });
        return;
      }
      if (mcpModal.transport !== 'stdio' && !mcpModal.url.trim()) {
        onToast({
          title: '请填写服务地址',
          message: 'HTTP / SSE 方式需要提供可达的服务端 URL。',
          variant: 'error',
        });
        return;
      }

      config = {
        transport: mcpModal.transport,
        url: mcpModal.transport === 'stdio' ? '' : mcpModal.url.trim(),
        command: mcpModal.transport === 'stdio' ? mcpModal.command.trim() : '',
        args: mcpModal.transport === 'stdio' ? argsList : [],
        ...(Object.keys(envObj).length > 0 || mcpModal.mode === 'create' ? { env: envObj } : {}),
        timeoutSec: Math.min(300, Math.max(1, Number(mcpModal.timeoutSec) || 30)),
        ...(mcpModal.remark.trim() ? { remark: mcpModal.remark.trim() } : {}),
      };
    }

    setSaving(true);
    try {
      let savedId = mcpModal.id || '';
      if (mcpModal.mode === 'create') {
        const created = await apiClient.post<ApiResource>('/api/v1/resources/mcp', {
          name,
          enabled,
          config,
        });
        savedId = created?.id || '';
      } else if (mcpModal.id) {
        const existing = mcpServers.find((s) => s.id === mcpModal.id);
        await apiClient.put(`/api/v1/resources/mcp/${encodeURIComponent(mcpModal.id)}`, {
          name,
          enabled,
          config: {
            ...(existing?.rawConfig || {}),
            ...config,
          },
        });
        savedId = mcpModal.id;
      }

      if (autoConnect && enabled && savedId) {
        try {
          const connectRes = await apiClient.post<{
            health?: { ok: boolean; message: string };
            tools?: unknown[];
          }>(`/api/v1/mcp/${encodeURIComponent(savedId)}/connect`, {});
          if (connectRes?.health?.ok) {
            onToast({
              title: mcpModal.mode === 'create' ? 'MCP 已添加并发现工具' : 'MCP 已更新并同步工具',
              message: `${name}：${connectRes.health.message}`,
            });
          } else {
            onToast({
              title: 'MCP 已保存，但连接探测失败',
              message: connectRes?.health?.message || '请检查地址、启动命令或认证凭据。',
              variant: 'error',
            });
          }
        } catch (err) {
          onToast({
            title: 'MCP 已保存，但自动握手异常',
            message: err instanceof Error ? err.message : '稍后可点击「同步工具」重试。',
            variant: 'error',
          });
        }
      } else {
        onToast({
          title: mcpModal.mode === 'create' ? 'MCP 服务器已创建' : 'MCP 配置已更新',
          message: `${name} 已保存到资源库。`,
        });
      }

      setMcpModal(null);
      await refreshMcp();
      await onRefreshResources();
    } catch (err) {
      onToast({
        title: '保存 MCP 失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleMcpEnabled = async (srv: ParsedMcpServer) => {
    const nextEnabled = !srv.enabled;
    try {
      await apiClient.put(`/api/v1/resources/mcp/${encodeURIComponent(srv.id)}`, {
        name: srv.name,
        enabled: nextEnabled,
        config: srv.rawConfig,
      });
      if (nextEnabled && (srv.tools.length === 0 || srv.health?.ok === false)) {
        setConnectingMcpId(srv.id);
        try {
          const connectRes = await apiClient.post<{
            health?: { ok: boolean; message: string };
          }>(`/api/v1/mcp/${encodeURIComponent(srv.id)}/connect`, {});
          await refreshMcp();
          await onRefreshResources();
          if (connectRes?.health?.ok) {
            onToast({
              title: 'MCP 已启用并同步工具',
              message: `${srv.name}：${connectRes.health.message}`,
            });
          } else {
            onToast({
              title: 'MCP 已启用，但连接异常',
              message: connectRes?.health?.message || '请检查配置后重试。',
              variant: 'error',
            });
          }
          return;
        } finally {
          setConnectingMcpId(null);
        }
      }
      await refreshMcp();
      await onRefreshResources();
      onToast({
        title: nextEnabled ? 'MCP 已启用' : 'MCP 已停用',
        message: `${srv.name} 状态已更新。`,
      });
    } catch (err) {
      onToast({
        title: '切换状态失败',
        message: err instanceof Error ? err.message : '权限不足或请求异常',
        variant: 'error',
      });
    }
  };

  const [pendingDeleteAction, setPendingDeleteAction] = useState<{
    kind: 'mcp' | 'skill' | 'tool' | 'agent';
    id: string;
    name: string;
    skill?: ParsedSkill;
  } | null>(null);
  const [confirmDeleting, setConfirmDeleting] = useState(false);

  const handleDeleteMcp = async (srvId: string, srvName: string) => {
    try {
      await apiClient.delete(`/api/v1/resources/mcp/${encodeURIComponent(srvId)}`);
      setMcpModal(null);
      await refreshMcp();
      await onRefreshResources();
      onToast({ title: 'MCP 服务器已移除', message: `${srvName} 已删除。` });
    } catch (err) {
      onToast({
        title: '删除失败',
        message: err instanceof Error ? err.message : '权限不足或请求异常',
        variant: 'error',
      });
    }
  };

  const handleConnectMcp = async (srv: ParsedMcpServer) => {
    setConnectingMcpId(srv.id);
    try {
      const res = await apiClient.post<{
        health?: { ok: boolean; message: string };
      }>(`/api/v1/mcp/${encodeURIComponent(srv.id)}/connect`, {});
      await refreshMcp();
      await onRefreshResources();
      if (res?.health?.ok) {
        onToast({
          title: 'MCP 握手与工具同步完成',
          message: `${srv.name}：${res.health.message}`,
        });
      } else {
        onToast({
          title: 'MCP 连接异常',
          message: res?.health?.message || '无法连接目标 MCP 服务',
          variant: 'error',
        });
      }
    } catch (err) {
      onToast({
        title: 'MCP 连接失败',
        message: err instanceof Error ? err.message : '无法连接目标 MCP 服务',
        variant: 'error',
      });
    } finally {
      setConnectingMcpId(null);
    }
  };

  const handleTestAllMcp = async () => {
    const enabledList = mcpServers.filter((s) => s.enabled);
    if (enabledList.length === 0) {
      onToast({ title: '暂无已启用的 MCP 服务器', message: '请先添加或启用节点。', variant: 'info' });
      return;
    }
    setConnectingMcpId('all');
    let okCount = 0;
    let failCount = 0;
    for (const srv of enabledList) {
      try {
        const res = await apiClient.post<{ health?: { ok: boolean } }>(
          `/api/v1/mcp/${encodeURIComponent(srv.id)}/connect`,
          {},
        );
        if (res?.health?.ok) okCount += 1;
        else failCount += 1;
      } catch {
        failCount += 1;
      }
    }
    await refreshMcp();
    await onRefreshResources();
    setConnectingMcpId(null);
    onToast({
      title: '批量探测与工具同步完成',
      message: `正常 ${okCount} 项，异常 ${failCount} 项。`,
      variant: failCount > 0 ? 'error' : 'success',
    });
  };

  // ---------------- Skills Actions ----------------
  const filteredSkills = useMemo(() => {
    const q = skillSearch.trim().toLowerCase();
    return skills.filter((sk) => {
      if (skillOnlyEnabled ? !sk.enabled : sk.enabled) return false;
      if (!q) return true;
      return (
        sk.name.toLowerCase().includes(q) ||
        sk.description.toLowerCase().includes(q) ||
        sk.instructions.toLowerCase().includes(q)
      );
    });
  }, [skills, skillSearch, skillOnlyEnabled]);

  const handleSaveSelectedSkill = async () => {
    if (!selectedSkill || !skillDraft || saving) return;
    if (!skillDraft.name.trim()) {
      onToast({ title: '技能名称不能为空', message: '请填写技能名称。', variant: 'error' });
      return;
    }
    if (skillDraft.description.length > 1024) {
      onToast({ title: '描述过长', message: '短描述最多 1024 字符。', variant: 'error' });
      return;
    }

    setSaving(true);
    try {
      await apiClient.put(`/api/v1/resources/skills/${encodeURIComponent(selectedSkill.id)}`, {
        name: skillDraft.name.trim(),
        enabled: skillDraft.enabled,
        config: {
          description: skillDraft.description,
          instructions: skillDraft.instructions,
          schemaVersion: 2,
          directory: selectedSkill.directory || undefined,
          entrypoint: selectedSkill.entrypoint || 'SKILL.md',
          source: selectedSkill.source || undefined,
        },
      });
      await refreshSkills();
      await onRefreshResources();
      if (skillEditorMode === 'directory') {
        await refreshSkillTree(selectedSkill.id, selectedSkillPath);
      }
      onToast({ title: '技能已保存', message: `${skillDraft.name.trim()} 更新已生效。` });
    } catch (err) {
      onToast({
        title: '保存技能失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateSkill = async () => {
    if (saving) return;
    if (!newSkillDraft.name.trim()) {
      onToast({ title: '请填写技能名称', message: '技能名称不能为空。', variant: 'error' });
      return;
    }
    if (newSkillDraft.description.length > 1024) {
      onToast({ title: '描述过长', message: '短描述最多 1024 字符。', variant: 'error' });
      return;
    }

    setSaving(true);
    try {
      const created = await apiClient.post<ApiResource>('/api/v1/resources/skills', {
        name: newSkillDraft.name.trim(),
        enabled: newSkillDraft.enabled,
        config: {
          description: newSkillDraft.description,
          instructions: newSkillDraft.instructions,
        },
      });
      setNewSkillModalOpen(false);
      setNewSkillDraft({
        name: '',
        description: '',
        instructions: '',
        enabled: true,
      });
      await refreshSkills();
      await onRefreshResources();
      if (created?.id) setSelectedSkillId(created.id);
      onToast({ title: '技能已创建', message: `${newSkillDraft.name.trim()} 已添加到技能库。` });
    } catch (err) {
      onToast({
        title: '创建技能失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSkill = async (skill: ParsedSkill) => {
    setSaving(true);
    try {
      await apiClient.delete(`/api/v1/resources/skills/${encodeURIComponent(skill.id)}`);
      setSkillDetailDialogOpen(false);
      await refreshSkills();
      await onRefreshResources();
      onToast({ title: '技能已删除', message: `${skill.name} 已移除。` });
    } catch (err) {
      onToast({
        title: '删除技能失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleExportSkillJson = (skill: ParsedSkill) => {
    const payload = JSON.stringify(
      {
        name: skill.name,
        enabled: skill.enabled,
        config: { description: skill.description, instructions: skill.instructions },
      },
      null,
      2
    );
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${skill.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.skill.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportSkillArchive = async (skill: ParsedSkill) => {
    try {
      await apiClient.download(
        `/api/v1/skills/${encodeURIComponent(skill.id)}/export`,
        `${skill.name.replace(/[^\p{L}\p{N}._-]+/gu, '-') || 'skill'}.zip`
      );
    } catch (err) {
      onToast({
        title: '导出技能失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    }
  };

  const importSkillFiles = async (files: File[]) => {
    if (!files.length || skillImporting) return;
    setSkillImporting(true);
    try {
      const payloadFiles = await Promise.all(
        files.map(async (file) => ({
          path:
            (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
            file.name,
          content: await fileToBase64(file),
          encoding: 'base64' as const,
        }))
      );
      const created = await apiClient.post<ApiResource>('/api/v1/skills/import', {
        enabled: true,
        files: payloadFiles,
        source: { kind: 'folder' },
      });
      await refreshSkills();
      await onRefreshResources();
      setSelectedSkillId(created.id);
      onToast({
        title: '技能已导入',
        message: `${created.name} 已从目录导入，可在目录模式中编辑。`,
      });
    } catch (err) {
      onToast({
        title: '导入技能失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSkillImporting(false);
      if (skillFolderInputRef.current) skillFolderInputRef.current.value = '';
    }
  };

  const importSkillArchive = async (file: File) => {
    if (skillImporting) return;
    setSkillImporting(true);
    try {
      const created = await apiClient.post<ApiResource>('/api/v1/skills/import', {
        enabled: true,
        archive: { filename: file.name, data: await fileToBase64(file) },
        source: { kind: 'zip', path: file.name },
      });
      await refreshSkills();
      await onRefreshResources();
      setSelectedSkillId(created.id);
      onToast({
        title: '技能 ZIP 已导入',
        message: `${created.name} 已加入技能库。`,
      });
    } catch (err) {
      onToast({
        title: '导入技能失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSkillImporting(false);
      if (skillZipInputRef.current) skillZipInputRef.current.value = '';
    }
  };

  const previewGitSkill = async () => {
    if (!skillGitUrl.trim() || skillGitLoading) return;
    setSkillGitLoading(true);
    try {
      const response = await apiClient.post<{
        candidates: Array<{
          rootPath: string;
          name: string;
          description: string;
          fileCount: number;
          totalBytes: number;
        }>;
      }>('/api/v1/skills/git/preview', { url: skillGitUrl.trim() });
      setSkillGitCandidates(response.candidates);
      setSelectedGitSkillRoot(response.candidates.length === 1 ? response.candidates[0].rootPath : '');
      if (!response.candidates.length)
        onToast({
          title: '仓库中没有技能',
          message: '未找到 SKILL.md，请检查仓库地址。',
          variant: 'error',
        });
    } catch (err) {
      onToast({
        title: '读取 Git 仓库失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSkillGitLoading(false);
    }
  };

  const importGitSkill = async () => {
    if (!skillGitUrl.trim() || !selectedGitSkillRoot || skillGitLoading) return;
    setSkillGitLoading(true);
    try {
      const created = await apiClient.post<ApiResource>('/api/v1/skills/git/import', {
        url: skillGitUrl.trim(),
        rootPath: selectedGitSkillRoot,
        enabled: true,
      });
      await refreshSkills();
      await onRefreshResources();
      setSelectedSkillId(created.id);
      setSkillGitModalOpen(false);
      setSkillGitUrl('');
      setSkillGitCandidates([]);
      setSelectedGitSkillRoot('');
      onToast({ title: 'Git 技能已导入', message: `${created.name} 已加入技能库。` });
    } catch (err) {
      onToast({
        title: '导入 Git 技能失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSkillGitLoading(false);
    }
  };

  const handleSaveSkillFile = async () => {
    if (!selectedSkill || !skillFile || skillFile.encoding !== 'utf8' || saving) return;
    setSaving(true);
    try {
      const updated = await apiClient.put<SkillFileValue>(
        `/api/v1/skills/${encodeURIComponent(selectedSkill.id)}/file`,
        {
          path: skillFile.path,
          content: skillFile.content,
          encoding: 'utf8',
          baseDigest: skillFile.digest,
        }
      );
      setSkillFile(updated);
      await refreshSkills();
      await onRefreshResources();
      await refreshSkillTree(selectedSkill.id, skillFile.path);
      onToast({ title: '文件已保存', message: `${skillFile.path} 已更新。` });
    } catch (err) {
      onToast({
        title: '保存文件失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateSkillEntry = async (type: 'file' | 'directory') => {
    if (!selectedSkill || !skillNewEntryPath.trim() || saving) return;
    setSaving(true);
    try {
      const entryPath = skillNewEntryPath.trim();
      if (type === 'directory') {
        await apiClient.post(
          `/api/v1/skills/${encodeURIComponent(selectedSkill.id)}/directory`,
          { path: entryPath }
        );
        setSelectedSkillDirectory(entryPath);
      } else {
        await apiClient.put(
          `/api/v1/skills/${encodeURIComponent(selectedSkill.id)}/file`,
          { path: entryPath, content: '', encoding: 'utf8' }
        );
      }
      setSkillNewEntryPath('');
      await refreshSkillTree(selectedSkill.id, type === 'file' ? entryPath : selectedSkillPath);
      onToast({
        title: type === 'directory' ? '目录已创建' : '文件已创建',
        message: entryPath,
      });
    } catch (err) {
      onToast({
        title: '创建失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSkillFile = async (filePath: string) => {
    if (!selectedSkill || saving) return;
    setSaving(true);
    try {
      await apiClient.delete(
        `/api/v1/skills/${encodeURIComponent(selectedSkill.id)}/file?path=${encodeURIComponent(filePath)}`
      );
      setSkillDeleteCandidate(null);
      setSkillFile(null);
      await refreshSkillTree(selectedSkill.id, selectedSkill.entrypoint || 'SKILL.md');
      onToast({ title: '文件已删除', message: filePath });
    } catch (err) {
      onToast({
        title: '删除文件失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleUploadSkillAsset = async (file: File) => {
    if (!selectedSkill || saving) return;
    setSaving(true);
    try {
      const targetPath = selectedSkillDirectory
        ? `${selectedSkillDirectory}/${file.name}`
        : file.name;
      await apiClient.put(
        `/api/v1/skills/${encodeURIComponent(selectedSkill.id)}/file`,
        { path: targetPath, content: await fileToBase64(file), encoding: 'base64' }
      );
      await refreshSkillTree(selectedSkill.id, targetPath);
      onToast({ title: '文件已上传', message: targetPath });
    } catch (err) {
      onToast({
        title: '上传文件失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
      if (skillAssetInputRef.current) skillAssetInputRef.current.value = '';
    }
  };

  const handleExportAgentMarkdown = (agent: ParsedAgent) => {
    const markdown = [
      `# ${agent.name}`,
      '',
      agent.description || '',
      '',
      '## 系统指令与路由约束',
      '',
      agent.instructions || '',
      '',
    ].join('\n');
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${agent.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.agent.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ---------------- Agents Actions (Single Main Agent) ----------------
  const mainAgentResolution = useMemo(() => {
    if (mainAgentApiReady && (confirmedMainAgent || confirmedMainAgentId)) {
      const matchedFromList = confirmedMainAgentId
        ? agents.find((a) => a.id === confirmedMainAgentId) || null
        : null;
      const confirmed = matchedFromList || confirmedMainAgent;
      if (confirmed) {
        return {
          mode: 'confirmed' as const,
          confirmedAgent: confirmed,
          fallbackAgent: null as ParsedAgent | null,
          protectedMainAgentId: confirmed.id,
        };
      }
    }
    const byFlag = agents.find((a) => Boolean(a.rawConfig?.isMain)) || null;
    if (byFlag) {
      return {
        mode: 'fallback-isMain' as const,
        confirmedAgent: null as ParsedAgent | null,
        fallbackAgent: byFlag,
        protectedMainAgentId: byFlag.id,
      };
    }
    const byCoordinator =
      agents.find((a) => a.id === 'agent-coordinator' && a.enabled) ||
      agents.find((a) => a.id === 'agent-coordinator') ||
      null;
    if (byCoordinator) {
      return {
        mode: 'fallback-coordinator' as const,
        confirmedAgent: null as ParsedAgent | null,
        fallbackAgent: byCoordinator,
        protectedMainAgentId: byCoordinator.id,
      };
    }
    const byFirstEnabled = agents.find((a) => a.enabled) || agents[0] || null;
    if (byFirstEnabled) {
      return {
        mode: 'fallback-first-enabled' as const,
        confirmedAgent: null as ParsedAgent | null,
        fallbackAgent: byFirstEnabled,
        // Do not lock or elevate first-enabled fallback as confirmed runtime executor
        protectedMainAgentId: null as string | null,
      };
    }
    return {
      mode: 'none' as const,
      confirmedAgent: null as ParsedAgent | null,
      fallbackAgent: null as ParsedAgent | null,
      protectedMainAgentId: null as string | null,
    };
  }, [agents, confirmedMainAgent, confirmedMainAgentId, mainAgentApiReady]);

  const handleSetMainAgent = async (ag: ParsedAgent) => {
    if (!canManagePlatform) {
      onToast({
        title: '权限不足（切换尚未保存）',
        message: '切换主 Agent 需要管理员权限，当前账号仅支持查询查看。',
        variant: 'error',
      });
      return;
    }
    if (!ag.enabled) {
      onToast({
        title: '无法设为主 Agent',
        message: `「${ag.name}」当前处于已停用状态，请先启用后再设为主 Agent。`,
        variant: 'error',
      });
      return;
    }
    setSettingMainAgentId(ag.id);
    try {
      const putRes = await apiClient.put<ApiMainAgentResponse>('/api/v1/agents/main', {
        agentId: ag.id,
      });
      if (putRes?.agent) {
        setConfirmedMainAgent(parseAgentResource(putRes.agent));
        setConfirmedMainAgentId(putRes.agent.id);
        setMainAgentCapabilities(putRes.capabilities || null);
        setMainAgentApiReady(true);
      }
      await refreshAgents();
      await onRefreshResources();
      onToast({
        title: '主 Agent 切换已保存',
        message: `「${ag.name}」已持久化设为工作空间唯一主 Agent，后续运行将自动使用该配置。`,
      });
    } catch (err) {
      if (err instanceof ApiError && [404, 405, 501].includes(err.status)) {
        onToast({
          title: '切换尚未保存',
          message: `后端尚未提供 PUT /api/v1/agents/main 接口（HTTP ${err.status}），「${ag.name}」未被保存为主 Agent，实际运行时仍沿用后端默认配置。`,
          variant: 'error',
        });
      } else if (err instanceof ApiError && err.status === 409) {
        onToast({
          title: '切换被后端拒绝（尚未保存）',
          message: err.message || '后端主 Agent 切换发生冲突，原配置保持不变。',
          variant: 'error',
        });
      } else {
        onToast({
          title: '切换尚未保存',
          message: `${err instanceof Error ? err.message : '请求失败'}。原主 Agent 配置保持不变。`,
          variant: 'error',
        });
      }
    } finally {
      setSettingMainAgentId(null);
    }
  };

  const handleSaveAgentModal = async () => {
    if (!agentModal || saving) return;
    if (!agentModal.name.trim()) {
      onToast({ title: '请输入 Agent 名称', message: 'Agent 名称不能为空。', variant: 'error' });
      return;
    }
    if (
      agentModal.mode === 'edit' &&
      agentModal.id &&
      agentModal.id === mainAgentResolution.protectedMainAgentId &&
      !agentModal.enabled
    ) {
      onToast({
        title: '不可直接停用主 Agent',
        message: '停用前必须先将其他已启用的 Agent 设为主 Agent。',
        variant: 'error',
      });
      return;
    }

    const config: Record<string, unknown> = {
      instructions: agentModal.instructions,
      description: agentModal.description.trim(),
    };

    setSaving(true);
    try {
      if (agentModal.mode === 'create') {
        await apiClient.post('/api/v1/resources/agents', {
          name: agentModal.name.trim(),
          enabled: agentModal.enabled,
          config,
        });
        onToast({
          title: 'Agent 配置已创建',
          message: `「${agentModal.name.trim()}」已保存（仅配置留档，可随时设为主 Agent）。`,
        });
      } else if (agentModal.id) {
        await apiClient.put(`/api/v1/resources/agents/${encodeURIComponent(agentModal.id)}`, {
          name: agentModal.name.trim(),
          enabled: agentModal.enabled,
          config,
        });
        onToast({ title: 'Agent 配置已更新', message: `${agentModal.name.trim()} 已保存。` });
      }
      setAgentModal(null);
      await refreshAgents();
      await onRefreshResources();
    } catch (err) {
      onToast({
        title: err instanceof ApiError && err.status === 409 ? '操作被后端冲突保护拦截' : '保存 Agent 失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleAgentEnabled = async (ag: ParsedAgent) => {
    if (ag.id === mainAgentResolution.protectedMainAgentId && ag.enabled) {
      onToast({
        title: '不可直接停用主 Agent',
        message: '停用前必须先将其他已启用的 Agent 设为主 Agent。',
        variant: 'error',
      });
      return;
    }
    try {
      await apiClient.put(`/api/v1/resources/agents/${encodeURIComponent(ag.id)}`, {
        name: ag.name,
        enabled: !ag.enabled,
        config: ag.rawConfig,
      });
      await refreshAgents();
      await onRefreshResources();
      onToast({
        title: !ag.enabled ? 'Agent 已启用' : 'Agent 已停用',
        message: `${ag.name} 配置状态已更新。`,
      });
    } catch (err) {
      onToast({
        title: err instanceof ApiError && err.status === 409 ? '停用被后端冲突保护拦截' : '更新状态失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    }
  };

  const handleDeleteAgent = async (agId: string, agName: string) => {
    if (agId === mainAgentResolution.protectedMainAgentId) {
      onToast({
        title: '不可直接删除主 Agent',
        message: '删除前必须先将其他已启用的 Agent 设为主 Agent。',
        variant: 'error',
      });
      return;
    }
    setSaving(true);
    try {
      await apiClient.delete(`/api/v1/resources/agents/${encodeURIComponent(agId)}`);
      setAgentModal(null);
      await refreshAgents();
      await onRefreshResources();
      onToast({ title: 'Agent 配置已删除', message: `${agName} 已移除。` });
    } catch (err) {
      onToast({
        title: err instanceof ApiError && err.status === 409 ? '删除被后端冲突保护拦截' : '删除失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  // ---------------- Tool Details and Configuration ----------------
  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    return tools.filter((t) => {
      if (toolAdapterFilter !== 'all' && t.adapter !== toolAdapterFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.executor.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
      );
    });
  }, [tools, toolSearch, toolAdapterFilter]);

  const selectedTool = useMemo(
    () => filteredTools.find((t) => t.id === selectedToolId) || filteredTools[0] || null,
    [filteredTools, selectedToolId]
  );

  const handleSelectTool = (tool: ParsedTool) => {
    setSelectedToolId(tool.id);
  };

  const toolAvailable = (tool: ParsedTool) => {
    if (tool.availability) return tool.availability.available;
    if (tool.adapter === 'native') return piCapabilities.some((capability) => capability.name === tool.name && capability.installed);
    const program = tool.executor === 'python' ? 'python3' : ['nmap', 'nuclei'].includes(tool.executor) ? tool.executor : tool.adapter === 'cli' ? tool.command[0] : null;
    return !program || !Object.hasOwn(hostPrograms, program) || Boolean(hostPrograms[program]);
  };

  const handleSaveToolModal = async () => {
    if (!toolModal || saving) return;
    const originalTool =
      toolModal.mode === 'edit' && toolModal.id
        ? tools.find((tool) => tool.id === toolModal.id)
        : undefined;
    if (
      originalTool &&
      !originalTool.management.definitionEditable &&
      !originalTool.management.enabledEditable
    ) {
      onToast({
        title: '系统工具不可修改',
        message: `${originalTool.name} 始终启用，由系统维护。`,
        variant: 'error',
      });
      return;
    }
    const creatingSimpleCli =
      toolModal.mode === 'create' &&
      toolModal.detailLevel === 'simple' &&
      toolModal.adapter === 'cli';
    const effectiveExecutor = creatingSimpleCli ? 'cli' : toolModal.executor.trim();
    if (!toolModal.name.trim() || (!creatingSimpleCli && !effectiveExecutor)) {
      onToast({
        title: '请填写必填字段',
        message: '工具名称不能为空。',
        variant: 'error',
      });
      return;
    }
    if (toolModal.mode === 'create' && toolModal.adapter === 'cli' && !toolModal.commandText.trim()) {
      onToast({
        title: '请填写宿主命令',
        message: 'CLI 工具至少需要一条可执行命令。',
        variant: 'error',
      });
      return;
    }

    let parameters: Record<string, unknown> = { type: 'object', properties: {} };
    try {
      const parsed = JSON.parse(toolModal.parametersText || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('parameters 必须为 JSON 对象');
      }
      parameters = parsed as Record<string, unknown>;
    } catch (err) {
      onToast({
        title: '参数 Schema JSON 格式错误',
        message: err instanceof Error ? err.message : '请检查 JSON 语法',
        variant: 'error',
      });
      return;
    }

    let command: string[];
    try {
      command = toolModal.commandText.trim().startsWith('[')
        ? JSON.parse(toolModal.commandText)
        : toolModal.commandText.split(/\s+/).filter(Boolean);
      if (!Array.isArray(command) || command.some((argument) => typeof argument !== 'string')) throw new Error('命令必须为字符串数组');
    } catch {
      onToast({ title: '命令格式无效', message: '请填写命令或 JSON 字符串数组。', variant: 'error' });
      return;
    }
    if (creatingSimpleCli) {
      const placeholders = Array.from(
        new Set(Array.from(toolModal.commandText.matchAll(/\{([a-zA-Z0-9_]+)\}/g)).map((match) => match[1])),
      );
      if (placeholders.length) {
        parameters = {
          type: 'object',
          properties: Object.fromEntries(
            placeholders.map((name) => [name, { type: 'string' }]),
          ),
          required: placeholders,
          additionalProperties: false,
        };
      }
    }
    const targetPaths = toolModal.targetPathsText
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const config: Record<string, unknown> = {
      adapter: toolModal.adapter,
      executor: effectiveExecutor,
      description: toolModal.description.trim(),
      parameters,
      requiresApproval: toolModal.requiresApproval,
      replaySafe: toolModal.replaySafe,
      readOnly: toolModal.readOnly,
      timeoutSec: Math.min(600, Math.max(1, Number(toolModal.timeoutSec) || 30)),
      rateLimit: Math.min(10000, Math.max(1, Number(toolModal.rateLimit) || 60)),
      command,
      scopeRequired: toolModal.scopeRequired,
      targetPaths,
      ...(toolModal.adapter === 'mcp' && toolModal.serverId.trim()
        ? { serverId: toolModal.serverId.trim() }
        : {}),
    };

    setSaving(true);
    try {
      if (toolModal.mode === 'create') {
        const created = await apiClient.post<ApiResource>('/api/v1/resources/tools', {
          name: toolModal.name.trim(),
          enabled: toolModal.enabled,
          config,
        });
        await refreshTools();
        await onRefreshResources();
        if (created?.id) setSelectedToolId(created.id);
        onToast({ title: 'Tool 已注册', message: `${toolModal.name.trim()} 已写入工具注册表。` });
      } else if (toolModal.id) {
        const savedConfig =
          originalTool && !originalTool.management.definitionEditable
            ? { ...originalTool.rawConfig, requiresApproval: toolModal.requiresApproval }
            : config;
        await apiClient.put(`/api/v1/resources/tools/${encodeURIComponent(toolModal.id)}`, {
          name: toolModal.name.trim(),
          enabled: toolModal.enabled,
          config: savedConfig,
        });
        await refreshTools();
        await onRefreshResources();
        onToast({ title: 'Tool 配置已更新', message: `${toolModal.name.trim()} 已保存。` });
      }
      setToolModal(null);
    } catch (err) {
      onToast({
        title: '保存 Tool 失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTool = async (toolId: string, toolName: string) => {
    setSaving(true);
    try {
      await apiClient.delete(`/api/v1/resources/tools/${encodeURIComponent(toolId)}`);
      setToolModal(null);
      await refreshTools();
      await onRefreshResources();
      onToast({ title: 'Tool 已删除', message: `${toolName} 已从工具库移除。` });
    } catch (err) {
      onToast({
        title: '删除 Tool 失败',
        message: err instanceof Error ? err.message : '请求失败',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  // ---------------- Storage Actions ----------------
  const handleDownloadProjectArchive = async (projectId: string, projectName: string) => {
    try {
      await apiClient.download(
        `/api/v1/projects/${encodeURIComponent(projectId)}/report?format=archive`,
        `${projectName.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}-archive.zip`
      );
      onToast({ title: '证据归档包已导出', message: `${projectName} ZIP 归档下载已开始。` });
    } catch (err) {
      onToast({
        title: '导出归档失败',
        message: err instanceof Error ? err.message : '无导出权限或后端暂无产物',
        variant: 'error',
      });
    }
  };

  // Filtered MCP Servers
  const visibleMcpServers = mcpServers.filter((s) =>
    mcpFilter === 'all' ? true : s.transport === mcpFilter
  );
  const stdioCount = mcpServers.filter((s) => s.transport === 'stdio').length;
  const sseCount = mcpServers.filter((s) => s.transport === 'sse').length;
  const httpCount = mcpServers.filter((s) => s.transport === 'http').length;
  const onlineMcpCount = mcpServers.filter((s) => s.enabled).length;

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>();
    projects.forEach((p) => map.set(p.id, p.name));
    return map;
  }, [projects]);

  const ReadOnlyBanner = () =>
    !canManagePlatform ? (
      <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-2.5 flex items-center gap-2.5 text-[12px] text-amber-800 dark:text-amber-300">
        <Lock className="w-4 h-4 shrink-0" />
        <span>
          {activeRoute === 'agents' ? (
            <>
              当前账号角色 ({identity?.user?.roleId || 'guest'}) 具备主 Agent 与运行能力查询权限（
              <code className="font-mono font-semibold">projects:read</code>），但缺少{' '}
              <code className="font-mono font-semibold">platform:manage</code>{' '}
              管理员权限，切换主 Agent、修改或删除配置保持只读。
            </>
          ) : (
            <>
              当前账号角色 ({identity?.user?.roleId || 'guest'}) 缺少{' '}
              <code className="font-mono font-semibold">platform:manage</code>{' '}
              权限，配置项处于只读查看模式，编辑与删除操作将被后端拒绝。
            </>
          )}
        </span>
      </div>
    ) : null;

  const hasActiveModuleData =
    (activeRoute === 'settings-storage' && Boolean(storage)) ||
    (activeRoute === 'mcp' && mcpServers.length > 0) ||
    (activeRoute === 'skills' && skills.length > 0) ||
    (activeRoute === 'agents' && agents.length > 0) ||
    (activeRoute === 'tools' && tools.length > 0);

  return (
    <SystemPageContainer refreshing={loading && hasActiveModuleData}>
        {loadError && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 flex items-center justify-between gap-3 text-[12px] text-rose-700 dark:text-rose-300">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{loadError}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (activeRoute === 'mcp') void refreshMcp();
                else if (activeRoute === 'skills') void refreshSkills();
                else if (activeRoute === 'agents') void refreshAgents();
                else if (activeRoute === 'tools') void refreshTools();
                else if (activeRoute === 'settings-storage') void refreshStorage();
              }}
              className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 font-semibold cursor-pointer"
            >
              重试
            </button>
          </div>
        )}

        {/* ==================== STORAGE MANAGEMENT ==================== */}
        {activeRoute === 'settings-storage' && (() => {
          const capacityBytes = storage?.capacityBytes || 0;
          const availableBytes = storage?.availableBytes || 0;
          const runtimeBytes = storage?.runtimeBytes || 0;
          const artifactBytes = storage?.artifactBytes || 0;
          const workspaceBytes = storage?.workspaceBytes || 0;
          const breakdownBytes = runtimeBytes + artifactBytes + workspaceBytes;
          const totalUsedBytes =
            capacityBytes > 0 ? Math.max(breakdownBytes, capacityBytes - availableBytes) : breakdownBytes;
          const denomBytes = capacityBytes > 0 ? capacityBytes : Math.max(totalUsedBytes, 1);

          const usedPct = ((totalUsedBytes / denomBytes) * 100).toFixed(1);
          const breakdownDenom = Math.max(breakdownBytes, 1);
          const pieData = [
            {
              name: 'Runtime 运行时',
              value: runtimeBytes,
              color: '#0369a1',
              pct: ((runtimeBytes / breakdownDenom) * 100).toFixed(1),
            },
            {
              name: '会话工作目录',
              value: workspaceBytes,
              color: '#475569',
              pct: ((workspaceBytes / breakdownDenom) * 100).toFixed(1),
            },
            {
              name: '产物与附件库',
              value: artifactBytes,
              color: '#4f46e5',
              pct: ((artifactBytes / breakdownDenom) * 100).toFixed(1),
            },
          ].filter((item) => item.value > 0);
          const chartPieData =
            pieData.length > 0
              ? pieData
              : [{ name: '暂无已用数据', value: 1, color: '#cbd5e1', pct: '0.0' }];

          const storageProjects = [...(storage?.projects || [])].sort(
            (a, b) =>
              b.bytes - a.bytes ||
              new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
          );
          const standaloneStorage = storage?.standalone;
          const totalArtifactCount =
            storageProjects.reduce((sum, p) => sum + (p.artifactCount ?? p.count ?? 0), 0) +
            (standaloneStorage?.artifactCount ?? 0);

          const topBarData = [
            ...storageProjects.slice(0, 6).map((p) => ({
              name: p.name.length > 10 ? `${p.name.slice(0, 10)}…` : p.name,
              fullName: p.name,
              bytes: p.bytes,
              count: p.artifactCount ?? p.count ?? 0,
            })),
            ...(standaloneStorage && standaloneStorage.bytes > 0
              ? [
                  {
                    name: '独立对话',
                    fullName: '独立对话（未绑定项目）',
                    bytes: standaloneStorage.bytes,
                    count: standaloneStorage.artifactCount,
                  },
                ]
              : []),
          ].filter((item) => item.bytes > 0);

          const filteredStorage = storageProjects.filter((item) => {
            const q = storageSearch.trim().toLowerCase();
            if (!q) return true;
            return (
              item.name.toLowerCase().includes(q) ||
              (item.conversations || []).some((c) => c.title.toLowerCase().includes(q)) ||
              item.id.toLowerCase().includes(q)
            );
          });
          const pageSize = 6;
          const totalPages = Math.max(1, Math.ceil(filteredStorage.length / pageSize));
          const safePage = Math.min(storagePage, totalPages);
          const pagedStorage = filteredStorage.slice(
            (safePage - 1) * pageSize,
            safePage * pageSize
          );

          return (
            <div className="space-y-5">
              <ReadOnlyBanner />

              <PageHeader
                breadcrumb={[{ label: '系统治理' }, { label: '存储管理' }]}
                title="存储管理与数据留存"
                actions={
                  <div className="flex items-center gap-2">
                    <ScopeBadge
                      scope={storage?.scope === 'workspace' ? 'workspace' : 'me'}
                      title={
                        storage?.scope === 'workspace'
                          ? '当前统计包含全工作空间项目与所有成员的独立会话产物'
                          : '当前统计仅包含您有权限的项目与个人独立会话产物'
                      }
                    />
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void refreshStorage()}
                      className="h-9 px-3.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-slate-700 dark:text-slate-200 text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                      <span>刷新</span>
                    </button>
                  </div>
                }
              />

              {/* 4 KPI Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 border-t-2 border-t-brand p-4 shadow-2xs flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between text-[12px] text-slate-500 dark:text-slate-400 font-medium">
                    <span>已用总容量</span>
                    <HardDrive className="w-4 h-4 text-brand-text" />
                  </div>
                  <div className="flex items-baseline gap-1.5 font-display tabular-nums">
                    <span className="text-[24px] font-extrabold text-slate-900 dark:text-white leading-none">
                      {formatBytes(totalUsedBytes)}
                    </span>
                    <span className="text-[12px] font-medium text-slate-400">
                      / {capacityBytes > 0 ? formatBytes(capacityBytes) : '未知上限'}
                    </span>
                  </div>
                  <div className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 flex items-center justify-between text-[11px]">
                    <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-700 dark:text-slate-200">
                      <span className="w-1.5 h-1.5 rounded-full bg-brand" />
                      占用率 {usedPct}%
                    </span>
                    <span className="px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 font-semibold">
                      可用 {formatBytes(availableBytes)}
                    </span>
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 border-t-2 border-t-indigo-600 p-4 shadow-2xs flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between text-[12px] text-slate-500 dark:text-slate-400 font-medium">
                    <span>审计产物与附件库</span>
                    <ShieldCheck className="w-4 h-4 text-indigo-600" />
                  </div>
                  <div className="flex items-baseline gap-1.5 font-display tabular-nums">
                    <span className="text-[24px] font-extrabold text-slate-900 dark:text-white leading-none">
                      {formatBytes(artifactBytes)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                    <FileText className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span>共关联 {totalArtifactCount} 份产物/上传附件</span>
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 border-t-2 border-t-sky-500 p-4 shadow-2xs flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between text-[12px] text-slate-500 dark:text-slate-400 font-medium">
                    <span>Runtime 运行时状态</span>
                    <Activity className="w-4 h-4 text-sky-600" />
                  </div>
                  <div className="flex items-baseline gap-1.5 font-display tabular-nums">
                    <span className="text-[24px] font-extrabold text-slate-900 dark:text-white leading-none">
                      {formatBytes(runtimeBytes)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                    <Shield className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                    <span>执行会话日志与上下文缓存</span>
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 border-t-2 border-t-slate-400 p-4 shadow-2xs flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between text-[12px] text-slate-500 dark:text-slate-400 font-medium">
                    <span>会话工作目录</span>
                    <Layers className="w-4 h-4 text-slate-500" />
                  </div>
                  <div className="flex items-baseline gap-1.5 font-display tabular-nums">
                    <span className="text-[24px] font-extrabold text-slate-900 dark:text-white leading-none">
                      {formatBytes(workspaceBytes)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                    <Server className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>容器临时挂载目录与工具环境</span>
                  </div>
                </div>
              </div>

              {/* Analytics Row: Donut Breakdown + Top Projects Bar */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-6 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-2xs flex flex-col justify-between gap-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display font-bold text-[15px] text-slate-900 dark:text-white">
                      容量细分结构
                    </h2>
                    <span className="text-[11.5px] font-mono text-slate-500 dark:text-slate-400">
                      磁盘可用 {formatBytes(availableBytes)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 items-center gap-4">
                    <div className="relative h-48 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={chartPieData}
                            dataKey="value"
                            nameKey="name"
                            cx="50%"
                            cy="50%"
                            innerRadius={54}
                            outerRadius={78}
                            paddingAngle={pieData.length > 1 ? 3 : 0}
                            stroke="none"
                          >
                            {chartPieData.map((entry) => (
                              <Cell key={entry.name} fill={entry.color} />
                            ))}
                          </Pie>
                          <Tooltip
                            formatter={(value) => formatBytes(Number(value || 0))}
                            contentStyle={{
                              borderRadius: '0.75rem',
                              border: '1px solid #e2e8f0',
                              fontSize: '12px',
                            }}
                          />
                        </PieChart>
                      </ResponsiveContainer>
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                        <span className="text-[11px] text-slate-400">数据总计</span>
                        <span className="font-display text-[15px] font-bold text-slate-900 dark:text-white tabular-nums">
                          {formatBytes(breakdownBytes)}
                        </span>
                      </div>
                    </div>

                    <div className="space-y-2.5 text-[12px]">
                      {[
                        {
                          label: 'Runtime 运行时',
                          bytes: runtimeBytes,
                          color: 'bg-brand',
                          pct: ((runtimeBytes / breakdownDenom) * 100).toFixed(1),
                        },
                        {
                          label: '会话工作目录',
                          bytes: workspaceBytes,
                          color: 'bg-slate-600',
                          pct: ((workspaceBytes / breakdownDenom) * 100).toFixed(1),
                        },
                        {
                          label: '产物与附件库',
                          bytes: artifactBytes,
                          color: 'bg-indigo-600',
                          pct: ((artifactBytes / breakdownDenom) * 100).toFixed(1),
                        },
                      ].map((row) => (
                        <div
                          key={row.label}
                          className="flex items-center justify-between gap-2 rounded-lg bg-slate-50/80 dark:bg-slate-800/60 px-3 py-2"
                        >
                          <span className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
                            <span className={`w-2.5 h-2.5 rounded-xs shrink-0 ${row.color}`} />
                            <span>{row.label}</span>
                          </span>
                          <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                            {formatBytes(row.bytes)}
                            <span className="ml-1 text-[11px] font-normal text-slate-400">
                              {breakdownBytes > 0 ? `${row.pct}%` : ''}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-6 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-2xs flex flex-col justify-between gap-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display font-bold text-[15px] text-slate-900 dark:text-white">
                      项目产物占用排行
                    </h2>
                    {standaloneStorage && (
                      <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                        独立对话
                        {storage?.scope === 'workspace'
                          ? `（全工作空间${standaloneStorage.userCount ? ` · ${standaloneStorage.userCount} 人` : ''}）`
                          : '（仅个人）'}
                        ：{standaloneStorage.conversationCount} 个 /{' '}
                        {formatBytes(standaloneStorage.bytes)}
                      </span>
                    )}
                  </div>

                  {topBarData.length > 0 ? (
                    <div className="h-48 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={topBarData}
                          layout="vertical"
                          margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
                        >
                          <XAxis
                            type="number"
                            tickFormatter={(v) => formatBytes(Number(v || 0))}
                            tick={{ fontSize: 11, fill: '#94a3b8' }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <YAxis
                            type="category"
                            dataKey="name"
                            width={96}
                            tick={{ fontSize: 11.5, fill: '#64748b' }}
                            axisLine={false}
                            tickLine={false}
                          />
                          <Tooltip
                            formatter={(value) => formatBytes(Number(value || 0))}
                            labelFormatter={(_label, payload) =>
                              (payload?.[0]?.payload as { fullName?: string } | undefined)?.fullName || ''
                            }
                            contentStyle={{
                              borderRadius: '0.75rem',
                              border: '1px solid #e2e8f0',
                              fontSize: '12px',
                            }}
                          />
                          <Bar dataKey="bytes" fill="#0369a1" radius={[0, 6, 6, 0]} barSize={16} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="h-48 flex items-center justify-center text-[12.5px] text-slate-400">
                      暂无项目产物占用数据
                    </div>
                  )}
                </div>
              </div>

              {/* Per-Project Footprint Table Card */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-2xs space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display font-bold text-[15px] text-slate-900 dark:text-white">
                      项目存储占用分布
                    </h2>
                  </div>

                  <div className="relative w-full sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={storageSearch}
                      onChange={(e) => setStorageSearch(e.target.value)}
                      placeholder="搜索项目名称或关联对话..."
                      className="w-full h-9 pl-8 pr-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-800">
                  <table className="w-full text-left border-collapse text-[12px]">
                    <thead>
                      <tr className="bg-slate-50/90 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-500 font-semibold">
                        <th className="py-3 px-4">项目名称</th>
                        <th className="py-3 px-4">关联对话</th>
                        <th className="py-3 px-4">产物/附件数</th>
                        <th className="py-3 px-4">占用大小</th>
                        <th className="py-3 px-4">创建时间</th>
                        <th className="py-3 px-4 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {pagedStorage.map((proj) => {
                        const convs = proj.conversations || [];
                        const convCount = proj.conversationCount ?? convs.length;
                        const artifactCount = proj.artifactCount ?? proj.count ?? 0;
                        const isExpanded = expandedStorageProjectId === proj.id;
                        return (
                          <React.Fragment key={proj.id}>
                            <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                              <td className="py-3.5 px-4 font-bold text-slate-900 dark:text-white">
                                {proj.name}
                              </td>
                              <td className="py-3.5 px-4">
                                {convCount > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedStorageProjectId((prev) =>
                                        prev === proj.id ? null : proj.id
                                      )
                                    }
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-50/80 dark:bg-sky-950/40 hover:bg-sky-100/80 dark:hover:bg-sky-900/50 text-brand-text dark:text-sky-300 font-medium text-[11.5px] cursor-pointer transition-colors"
                                  >
                                    <MessageSquare className="w-3 h-3 shrink-0" />
                                    <span>{convCount} 个对话</span>
                                    <ChevronDown
                                      className={`w-3 h-3 transition-transform ${
                                        isExpanded ? 'rotate-180' : ''
                                      }`}
                                    />
                                  </button>
                                ) : (
                                  <span className="text-slate-400">暂无对话</span>
                                )}
                              </td>
                              <td className="py-3.5 px-4 font-mono text-slate-700 dark:text-slate-200 tabular-nums">
                                {artifactCount} 份
                              </td>
                              <td className="py-3.5 px-4 font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                                {formatBytes(proj.bytes)}
                              </td>
                              <td
                                className="py-3.5 px-4 text-slate-500 dark:text-slate-400 tabular-nums"
                                title={proj.createdAt ? formatLocalDateTime(proj.createdAt) : ''}
                              >
                                {proj.createdAt ? formatLocalDateTime(proj.createdAt) : '—'}
                              </td>
                              <td className="py-3.5 px-4 text-right">
                                <button
                                  type="button"
                                  disabled={!canExportReports}
                                  onClick={() => void handleDownloadProjectArchive(proj.id, proj.name)}
                                  className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                                >
                                  <Download className="w-3 h-3" />
                                  <span>归档包导出</span>
                                </button>
                              </td>
                            </tr>
                            {isExpanded && convs.length > 0 && (
                              <tr className="bg-slate-50/60 dark:bg-slate-950/40">
                                <td colSpan={6} className="px-4 py-2.5">
                                  <div className="space-y-1.5 pl-2 border-l-2 border-sky-200 dark:border-sky-800">
                                    {convs.map((conv) => (
                                      <div
                                        key={conv.id}
                                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 px-3 py-1.5 text-[12px]"
                                      >
                                        <button
                                          type="button"
                                          onClick={() =>
                                            navigate(
                                              `/sessions/${encodeURIComponent(conv.id)}?project=${encodeURIComponent(proj.id)}`
                                            )
                                          }
                                          className="inline-flex items-center gap-1.5 font-medium text-brand-text dark:text-sky-400 hover:underline truncate max-w-md cursor-pointer"
                                        >
                                          <MessageSquare className="w-3 h-3 shrink-0" />
                                          <span className="truncate">{conv.title}</span>
                                        </button>
                                        <div className="flex items-center gap-4 text-[11.5px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                          <span>{conv.artifactCount} 份产物</span>
                                          <span className="font-semibold text-slate-700 dark:text-slate-200">
                                            {formatBytes(conv.bytes)}
                                          </span>
                                          {conv.updatedAt && (
                                            <span>{formatRelativeTime(conv.updatedAt)}</span>
                                          )}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                      {pagedStorage.length === 0 && (
                        loading ? (
                          <TableRowsSkeleton rows={5} columns={6} />
                        ) : (
                          <tr>
                            <td colSpan={6} className="py-8 text-center text-slate-400">
                              暂无项目存储占用记录
                            </td>
                          </tr>
                        )
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px] text-slate-500">
                  <span>
                    显示第 {filteredStorage.length === 0 ? 0 : (safePage - 1) * pageSize + 1} 至{' '}
                    {Math.min(safePage * pageSize, filteredStorage.length)} 项，共{' '}
                    {filteredStorage.length} 个项目
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setStoragePage((p) => Math.max(1, p - 1))}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 text-[12px] cursor-pointer inline-flex items-center gap-1"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>上一页</span>
                    </button>
                    {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setStoragePage(p)}
                        className={`w-7 h-7 rounded-lg text-[12px] font-semibold cursor-pointer ${
                          safePage === p
                            ? 'bg-brand text-brand-fg'
                            : 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        {p}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setStoragePage((p) => Math.min(totalPages, p + 1))}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 text-[12px] cursor-pointer inline-flex items-center gap-1"
                    >
                      <span>下一页</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* ==================== MCP SERVERS ==================== */}
        {activeRoute === 'mcp' && (
          <>
            <ReadOnlyBanner />

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <PageHeader
                breadcrumb={[{ label: '能力编排' }, { label: 'MCP 服务' }]}
                title="MCP 服务连接中心"
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={connectingMcpId !== null || !canManagePlatform}
                  onClick={() => void handleTestAllMcp()}
                  className="h-9 px-3.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[12px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-slate-500 ${connectingMcpId === 'all' ? 'animate-spin' : ''}`} />
                  <span>{connectingMcpId === 'all' ? '正在同步...' : '批量同步工具'}</span>
                </button>
                <button
                  type="button"
                  disabled={!canManagePlatform}
                  onClick={openCreateMcpModal}
                  className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>添加 MCP 服务器</span>
                </button>
              </div>
            </div>

            {loading && mcpServers.length === 0 ? (
              <ListRowsSkeleton rows={5} />
            ) : (
              <McpModule
                servers={mcpServers}
                canManagePlatform={canManagePlatform}
                connectingMcpId={connectingMcpId}
                onTestMcp={handleConnectMcp}
                onToggleMcp={handleToggleMcpEnabled}
                onEditMcp={openEditMcpModal}
                onDeleteMcp={(srv) =>
                  setPendingDeleteAction({ kind: 'mcp', id: srv.id, name: srv.name })
                }
                onCreateMcp={openCreateMcpModal}
              />
            )}
          </>
        )}

        {/* ==================== SKILLS MANAGEMENT ==================== */}
        {activeRoute === 'skills' && (
          <>
            <ReadOnlyBanner />

            <div className="flex flex-wrap items-center justify-between gap-4">
              <PageHeader
                breadcrumb={[{ label: '能力编排' }, { label: '技能管理' }]}
                title="Skills 技能知识库管理"
              />
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={skillFolderInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  aria-label="选择技能目录"
                  {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                  onChange={(event) =>
                    void importSkillFiles(Array.from(event.target.files || []))
                  }
                />
                <input
                  ref={skillZipInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  className="hidden"
                  aria-label="选择技能 ZIP"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void importSkillArchive(file);
                  }}
                />
                <button
                  type="button"
                  disabled={!canManagePlatform || skillImporting}
                  onClick={() => skillFolderInputRef.current?.click()}
                  className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[12px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>导入目录</span>
                </button>
                <button
                  type="button"
                  disabled={!canManagePlatform || skillImporting}
                  onClick={() => skillZipInputRef.current?.click()}
                  className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[12px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>导入 ZIP</span>
                </button>
                <button
                  type="button"
                  disabled={!canManagePlatform || skillImporting}
                  onClick={() => setSkillGitModalOpen(true)}
                  className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[12px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>从 Git 导入</span>
                </button>
                <button
                  type="button"
                  disabled={!canManagePlatform}
                  onClick={() => setNewSkillModalOpen(true)}
                  className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>新建技能</span>
                </button>
              </div>
            </div>

            {loading && skills.length === 0 ? (
              <ListRowsSkeleton rows={5} />
            ) : (
              <MasterDetailLayout
                masterHeader={
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={skillSearch}
                        onChange={(e) => setSkillSearch(e.target.value)}
                        placeholder="搜索技能名称或描述..."
                        className="w-full h-8 pl-8 pr-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-brand"
                      />
                    </div>
                    <div className="flex items-center gap-1 bg-slate-100/90 dark:bg-slate-800/80 p-0.5 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setSkillOnlyEnabled(true)}
                        className={`flex-1 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                          skillOnlyEnabled
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                            : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        已启用 ({skills.filter((s) => s.enabled).length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSkillOnlyEnabled(false)}
                        className={`flex-1 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                          !skillOnlyEnabled
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                            : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                      >
                        已停用 ({skills.filter((s) => !s.enabled).length})
                      </button>
                    </div>
                  </div>
                }
                master={
                  filteredSkills.length === 0 ? (
                    <div className="px-3 py-8 text-center text-[12.5px] text-slate-400">
                      {skills.length === 0 ? '暂无技能，点击右上角新建或导入' : '没有匹配的技能'}
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {filteredSkills.map((sk) => {
                        const isSelected = selectedSkill?.id === sk.id;
                        return (
                          <button
                            key={sk.id}
                            type="button"
                            onClick={() => {
                              setSelectedSkillId(sk.id);
                              setSkillDeleteCandidate(null);
                            }}
                            className={`w-full text-left px-2.5 py-2.5 rounded-lg transition-colors cursor-pointer space-y-0.5 ${
                              isSelected
                                ? 'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300'
                                : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    sk.enabled
                                      ? 'bg-emerald-500'
                                      : 'bg-slate-300 dark:bg-slate-600'
                                  }`}
                                />
                                <span className="text-[13.5px] font-semibold truncate">
                                  {sk.name}
                                </span>
                              </span>
                              <span className="text-[11px] text-slate-400 shrink-0">
                                {formatRelativeTime(sk.updatedAt)}
                              </span>
                            </div>
                            {sk.description && (
                              <div className="pl-4 text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
                                {sk.description}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )
                }
                masterFooter={
                  <div className="flex items-center justify-between">
                    <span>目录化技能库</span>
                    <span className="font-mono">
                      {skills.filter((s) => s.enabled).length}/{skills.length} 已启用
                    </span>
                  </div>
                }
                detail={
                  selectedSkill && skillDraft ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSaveSelectedSkill();
                    }}
                    className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-white dark:bg-slate-900"
                  >
                    <h2 id="skill-detail-dialog-title" className="sr-only">
                      编辑技能 {selectedSkill.name}
                    </h2>
                    <div className="shrink-0 border-b border-slate-200 px-5 py-3 dark:border-slate-700">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <label htmlFor="skill-name" className="sr-only">
                            技能名称
                          </label>
                          <input
                            id="skill-name"
                            name="name"
                            type="text"
                            required
                            maxLength={100}
                            disabled={!canManagePlatform}
                            value={skillDraft.name}
                            onChange={(e) =>
                              setSkillDraft((d) => (d ? { ...d, name: e.target.value } : d))
                            }
                            className="w-full min-w-0 bg-transparent font-display text-[18px] font-bold text-slate-900 focus-visible:outline-2 focus-visible:outline-sky-600 dark:text-white"
                          />
                          {skillEditorMode === 'directory' && skillDraft.description && (
                            <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                              {skillDraft.description}
                            </p>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <div
                            role="group"
                            aria-label="技能编辑模式"
                            className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800"
                          >
                            <button
                              type="button"
                              aria-pressed={skillEditorMode === 'document'}
                              onClick={() => setSkillEditorMode('document')}
                              className={`h-7 rounded-md px-3 text-[11px] font-semibold transition-colors cursor-pointer ${
                                skillEditorMode === 'document'
                                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              文档模式
                            </button>
                            <button
                              type="button"
                              aria-pressed={skillEditorMode === 'directory'}
                              onClick={() => setSkillEditorMode('directory')}
                              className={`h-7 rounded-md px-3 text-[11px] font-semibold transition-colors cursor-pointer ${
                                skillEditorMode === 'directory'
                                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              目录模式
                            </button>
                          </div>
                          <button
                            type="button"
                            disabled={!canManagePlatform}
                            role="switch"
                            aria-checked={skillDraft.enabled}
                            aria-label="启用技能"
                            onClick={() =>
                              setSkillDraft((d) => (d ? { ...d, enabled: !d.enabled } : d))
                            }
                            className={`h-5 w-10 rounded-full p-0.5 transition-colors disabled:opacity-50 cursor-pointer ${
                              skillDraft.enabled ? 'bg-brand' : 'bg-slate-300 dark:bg-slate-700'
                            }`}
                          >
                            <div
                              className={`h-4 w-4 rounded-full bg-white transition-transform ${
                                skillDraft.enabled ? 'translate-x-5' : 'translate-x-0'
                              }`}
                            />
                          </button>
                        </div>
                      </div>

                      {skillEditorMode === 'document' && (
                        <div className="mt-3 space-y-1">
                          <label
                            htmlFor="skill-description"
                            className="text-[11px] font-semibold text-slate-700 dark:text-slate-300"
                          >
                            短描述
                          </label>
                          <textarea
                            id="skill-description"
                            name="description"
                            rows={2}
                            maxLength={1024}
                            aria-describedby="skill-description-limit"
                            disabled={!canManagePlatform}
                            value={skillDraft.description}
                            onChange={(e) =>
                              setSkillDraft((d) =>
                                d ? { ...d, description: e.target.value } : d
                              )
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[12px] focus-visible:outline-2 focus-visible:outline-sky-600 dark:border-slate-700 dark:bg-slate-800"
                          />
                          <p
                            id="skill-description-limit"
                            className="text-right text-[10px] text-slate-400"
                          >
                            {skillDraft.description.length} / 1024
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="min-h-0 flex-1 overflow-hidden p-4 sm:p-5">
                    {skillEditorMode === 'document' ? (
                      <div className="h-full space-y-2 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]">
                        <div className="flex items-center justify-between text-[12px]">
                          <label htmlFor="skill-instructions" className="font-bold text-slate-800 dark:text-slate-200">
                            入口正文
                          </label>
                          <span className="text-[11px] text-slate-400 font-mono">SKILL.md</span>
                        </div>
                        <textarea
                          id="skill-instructions"
                          name="instructions"
                          rows={22}
                          maxLength={50000}
                          disabled={!canManagePlatform}
                          value={skillDraft.instructions}
                          onChange={(e) =>
                            setSkillDraft((d) => (d ? { ...d, instructions: e.target.value } : d))
                          }
                          className="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 font-mono text-[12px] leading-relaxed text-slate-700 dark:text-slate-200 focus-visible:outline-2 focus-visible:outline-sky-600"
                        />
                      </div>
                    ) : (
                      <div className="flex h-full min-h-0 flex-col gap-3">
                        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="text-[12px] font-bold text-slate-800 dark:text-slate-200">
                              技能目录
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {selectedSkill.directory || '正在初始化目录'} · {skillTree.filter((entry) => entry.type === 'file').length} 个文件
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={skillNewEntryPath}
                              onChange={(event) => setSkillNewEntryPath(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault();
                                  void handleCreateSkillEntry('file');
                                }
                              }}
                              placeholder="references/example.md"
                              aria-label="新文件或目录路径"
                              className="h-8 w-44 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px]"
                            />
                            <button
                              type="button"
                              disabled={!skillNewEntryPath.trim() || saving}
                              onClick={() => void handleCreateSkillEntry('file')}
                              className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                            >
                              <FileText className="w-3 h-3" />
                              文件
                            </button>
                            <button
                              type="button"
                              disabled={!skillNewEntryPath.trim() || saving}
                              onClick={() => void handleCreateSkillEntry('directory')}
                              className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                            >
                              <FolderPlus className="w-3 h-3" />
                              目录
                            </button>
                            <input
                              ref={skillAssetInputRef}
                              type="file"
                              className="hidden"
                              aria-label="上传技能文件"
                              onChange={(event) => {
                                const file = event.target.files?.[0];
                                if (file) void handleUploadSkillAsset(file);
                              }}
                            />
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => skillAssetInputRef.current?.click()}
                              className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                              aria-label={`上传文件到 ${selectedSkillDirectory || '技能根目录'}`}
                            >
                              <Upload className="w-3 h-3" />
                              <span className="max-w-[180px] truncate">
                                上传到 {selectedSkillDirectory || '根目录'}
                              </span>
                            </button>
                          </div>
                        </div>

                        <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(160px,30%)_minmax(0,1fr)] overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700 lg:grid-cols-[300px_minmax(0,1fr)] lg:grid-rows-1">
                          <nav
                            aria-label="技能文件目录"
                            aria-busy={skillFileLoading}
                            className="min-h-0 overflow-y-auto overscroll-contain border-b border-slate-200 bg-slate-50 p-2 [scrollbar-gutter:stable] dark:border-slate-700 dark:bg-slate-800/60 lg:border-b-0 lg:border-r"
                          >
                            <ul className="space-y-0.5">
                            <li>
                              <button
                                type="button"
                                aria-pressed={selectedSkillDirectory === ''}
                                onClick={() => setSelectedSkillDirectory('')}
                                className={`w-full flex items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
                                  selectedSkillDirectory === ''
                                    ? 'bg-slate-200/80 text-slate-800 dark:bg-slate-700 dark:text-slate-100'
                                    : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700'
                                }`}
                              >
                                <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                                <span>技能根目录</span>
                              </button>
                            </li>
                            {skillTree.map((entry) => (
                              <li key={`${entry.type}:${entry.path}`}>
                                {entry.type === 'directory' ? (
                                  <button
                                    type="button"
                                    aria-pressed={selectedSkillDirectory === entry.path}
                                    onClick={() => setSelectedSkillDirectory(entry.path)}
                                    className={`w-full flex items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
                                      selectedSkillDirectory === entry.path
                                        ? 'bg-slate-200/80 text-slate-800 dark:bg-slate-700 dark:text-slate-100'
                                        : 'text-slate-500 dark:text-slate-400 hover:bg-white dark:hover:bg-slate-700'
                                    }`}
                                  >
                                    <Folder className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{entry.path.split('/').at(-1)}</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void loadSkillFile(selectedSkill.id, entry.path)
                                    }
                                    aria-current={selectedSkillPath === entry.path ? 'true' : undefined}
                                    className={`w-full flex items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer ${
                                      selectedSkillPath === entry.path
                                        ? 'bg-sky-100 text-[#075985] dark:bg-sky-950/70 dark:text-sky-200'
                                        : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700'
                                    }`}
                                  >
                                    <FileText className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{entry.path}</span>
                                  </button>
                                )}
                              </li>
                            ))}
                            </ul>
                            {skillFileLoading && (
                              <div role="status" className="px-2 py-2 text-[11px] text-slate-400">
                                正在读取文件...
                              </div>
                            )}
                          </nav>

                          <div className="min-h-0 min-w-0 overflow-hidden bg-white dark:bg-slate-900">
                            {skillFile ? (
                              <div className="flex h-full min-h-0 flex-col">
                                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-700">
                                  <div className="min-w-0">
                                    <div className="truncate font-mono text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                                      {skillFile.path}
                                    </div>
                                    <div className="text-[10px] text-slate-400">
                                      {formatBytes(skillFile.size)} · {skillFile.contentType}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    {canManagePlatform &&
                                      skillFile.path !==
                                        (selectedSkill.entrypoint || 'SKILL.md') && (
                                        <button
                                          type="button"
                                          disabled={saving}
                                          onClick={() =>
                                            setSkillDeleteCandidate(skillFile.path)
                                          }
                                          className="h-8 rounded-lg px-2.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-40 dark:hover:bg-rose-950/40"
                                        >
                                          删除文件
                                        </button>
                                      )}
                                    {!isMarkdownPath(skillFile.path) &&
                                      skillFile.encoding === 'utf8' && (
                                        <button
                                          type="button"
                                          disabled={!canManagePlatform || saving}
                                          onClick={() => void handleSaveSkillFile()}
                                          className="h-8 rounded-lg bg-brand px-3 text-[11px] font-semibold text-white disabled:opacity-40"
                                        >
                                          {saving ? '保存中...' : '保存文件'}
                                        </button>
                                      )}
                                  </div>
                                </div>

                                {skillDeleteCandidate === skillFile.path && (
                                  <div
                                    role="alert"
                                    className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2 text-[11px] text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-200"
                                  >
                                    <span>确认删除 {skillFile.path}？此操作不会进入版本历史。</span>
                                    <span className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        disabled={saving}
                                        onClick={() => setSkillDeleteCandidate(null)}
                                        className="h-7 rounded-md border border-rose-200 px-2.5 font-semibold dark:border-rose-800"
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        disabled={saving}
                                        onClick={() => void handleDeleteSkillFile(skillFile.path)}
                                        className="h-7 rounded-md bg-rose-600 px-2.5 font-semibold text-white disabled:opacity-50"
                                      >
                                        {saving ? '删除中...' : '确认删除'}
                                      </button>
                                    </span>
                                  </div>
                                )}

                                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
                                  {skillFile.encoding === 'utf8' ? (
                                    isMarkdownPath(skillFile.path) ? (
                                      <div className="p-5">
                                        <MarkdownRenderer
                                          content={skillFile.content}
                                          emptyText="文件内容为空"
                                        />
                                      </div>
                                    ) : (
                                      <textarea
                                        aria-label={`编辑 ${skillFile.path}`}
                                        value={skillFile.content}
                                        disabled={!canManagePlatform}
                                        onChange={(event) =>
                                          setSkillFile((current) =>
                                            current
                                              ? { ...current, content: event.target.value }
                                              : current
                                          )
                                        }
                                        className="block min-h-full w-full resize-none bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-slate-100 focus-visible:outline-2 focus-visible:outline-sky-500"
                                        spellCheck
                                      />
                                    )
                                  ) : skillFile.contentType.startsWith('image/') ? (
                                    <div className="flex min-h-full items-center justify-center p-4">
                                      <img
                                        src={`data:${skillFile.contentType};base64,${skillFile.content}`}
                                        alt={skillFile.path}
                                        className="max-h-[430px] max-w-full rounded-lg border border-slate-200 object-contain dark:border-slate-700"
                                      />
                                    </div>
                                  ) : (
                                    <div className="p-6 text-[12px] text-slate-500">
                                      此文件类型不支持在线预览，可通过技能导出下载完整文件。
                                    </div>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <div className="flex h-full items-center justify-center p-6 text-[12px] text-slate-400">
                                {skillFileLoading ? '正在读取文件...' : '从文件目录中选择文件'}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                    </div>

                    <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-700">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleExportSkillArchive(selectedSkill)}
                          className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer"
                        >
                          导出 ZIP
                        </button>
                        {canManagePlatform && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() =>
                              setPendingDeleteAction({
                                kind: 'skill',
                                id: selectedSkill.id,
                                name: selectedSkill.name,
                                skill: selectedSkill,
                              })
                            }
                            className="h-8 px-2.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[12px] font-medium cursor-pointer"
                          >
                            删除
                          </button>
                        )}
                      </div>
                      <button
                        type="submit"
                        disabled={!canManagePlatform || saving}
                        className="h-8 px-3.5 rounded-lg bg-brand text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{saving ? '保存中...' : '保存变更'}</span>
                      </button>
                    </div>
                  </form>
                  ) : (
                    <div className="h-full flex flex-col items-center justify-center p-10 text-center text-slate-400 gap-3">
                      <Zap className="w-8 h-8 opacity-40" />
                      <div className="text-[14px]">在左侧选择任意技能查看或编辑目录文件</div>
                      {canManagePlatform && (
                        <button
                          type="button"
                          onClick={() => setNewSkillModalOpen(true)}
                          className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[13px] font-semibold cursor-pointer"
                        >
                          新建技能
                        </button>
                      )}
                    </div>
                  )
                }
              />
            )}
          </>
        )}

        {/* ==================== AGENT CONFIG (SINGLE MAIN AGENT) ==================== */}
        {activeRoute === 'agents' && (() => {
          const { mode, confirmedAgent, fallbackAgent } = mainAgentResolution;
          const spotlightAgent =
            mode === 'confirmed'
              ? confirmedAgent
              : mode === 'fallback-isMain' || mode === 'fallback-coordinator'
              ? fallbackAgent
              : agents[0] || null;

          return (
            <>
              <ReadOnlyBanner />

              <div className="flex flex-wrap items-center justify-between gap-4">
                <PageHeader
                  breadcrumb={[{ label: '能力编排' }, { label: 'Agent 配置' }]}
                  title="核心 Agent 配置"
                />
              </div>

              {loading && agents.length === 0 ? (
                <ListRowsSkeleton rows={4} />
              ) : (
                <AgentConfigModule
                  agents={agents}
                  mainAgent={spotlightAgent}
                  canManagePlatform={canManagePlatform}
                  tools={tools}
                  skills={skills}
                  mcpServers={mcpServers}
                  counts={{
                    builtinTools: tools.filter(
                      (t) => t.adapter === 'native' || t.adapter === 'builtin'
                    ).length,
                    enabledSkills: skills.filter((s) => s.enabled).length,
                    totalSkills: skills.length,
                    enabledMcp: mcpServers.filter((m) => m.enabled).length,
                    totalMcp: mcpServers.length,
                  }}
                  onNavigateRoute={onNavigate}
                  onRefreshAgents={async () => {
                    await refreshAgents();
                    await onRefreshResources();
                  }}
                  onSwitchMainAgent={async (agentId) => {
                    const target = agents.find((a) => a.id === agentId);
                    if (target) await handleSetMainAgent(target);
                  }}
                  onToast={onToast}
                />
              )}
            </>
          );
        })()}

        {/* ==================== TOOLS REGISTRY ==================== */}
        {activeRoute === 'tools' && (
          <>
            <ReadOnlyBanner />

            <div className="flex flex-wrap items-center justify-between gap-4">
              <PageHeader
                breadcrumb={[{ label: '能力编排' }, { label: 'Tool 基础工具' }]}
                title="核心工具与宿主机 CLI"
              />
            </div>

            {loading && tools.length === 0 ? (
              <ListRowsSkeleton rows={5} />
            ) : (
              <ToolsModule tools={tools} onToast={onToast} />
            )}
          </>
        )}

      {/* ==================== MODAL: ADD / EDIT MCP SERVER ==================== */}
      {mcpModal && (
        <div
          onClick={() => setMcpModal(null)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-4xl w-full p-5 sm:p-6 space-y-5 max-h-[92vh] overflow-y-auto"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200">
                  <Server className="w-4 h-4" />
                </div>
                <h3 className="font-display font-bold text-[16px] text-slate-900 dark:text-white">
                  {mcpModal.mode === 'create' ? '添加 MCP 服务器' : `编辑 MCP 服务器: ${mcpModal.name}`}
                </h3>
              </div>

              <div className="flex items-center gap-2.5">
                <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setMcpModal((m) => (m ? { ...m, inputType: 'form' } : m))}
                    className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                      mcpModal.inputType === 'form'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                        : 'text-slate-500'
                    }`}
                  >
                    表单
                  </button>
                  <button
                    type="button"
                    onClick={() => setMcpModal((m) => (m ? { ...m, inputType: 'json' } : m))}
                    className={`px-2.5 py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                      mcpModal.inputType === 'json'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                        : 'text-slate-500'
                    }`}
                  >
                    JSON
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setMcpModal(null)}
                  className="text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {mcpModal.inputType === 'json' ? (
              <div className="space-y-2">
                <div className="text-[12px] text-slate-500">
                  在此粘贴或编辑 mcpServers JSON 格式配置：
                </div>
                <textarea
                  rows={14}
                  value={mcpModal.jsonText}
                  onChange={(e) =>
                    setMcpModal((m) => (m ? { ...m, jsonText: e.target.value } : m))
                  }
                  className="w-full p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px] leading-relaxed focus:outline-none focus:border-brand"
                />
              </div>
            ) : (
              <div className="space-y-4 text-[13px]">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">名称</label>
                  <input
                    type="text"
                    value={mcpModal.name}
                    onChange={(e) =>
                      setMcpModal((m) => (m ? { ...m, name: e.target.value } : m))
                    }
                    placeholder="例如 github-mcp"
                    className="sm:col-span-3 w-full h-9 px-3 rounded-lg bg-sky-50/50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">备注</label>
                  <input
                    type="text"
                    value={mcpModal.remark}
                    onChange={(e) =>
                      setMcpModal((m) => (m ? { ...m, remark: e.target.value } : m))
                    }
                    placeholder="用途说明（可选）"
                    className="sm:col-span-3 w-full h-9 px-3 rounded-lg bg-sky-50/50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">传输协议</label>
                  <div className="sm:col-span-3 inline-flex items-center p-1 rounded-lg bg-sky-50/70 dark:bg-slate-800 gap-1 w-fit">
                    {(
                      [
                        { key: 'http', label: 'HTTP' },
                        { key: 'sse', label: 'SSE' },
                        { key: 'stdio', label: 'STDIO' },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.key}
                        type="button"
                        onClick={() =>
                          setMcpModal((m) => (m ? { ...m, transport: t.key } : m))
                        }
                        className={`px-3 py-1 rounded-md text-[12px] font-medium cursor-pointer ${
                          mcpModal.transport === t.key
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-semibold shadow-2xs'
                            : 'text-slate-500'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {mcpModal.transport === 'stdio' ? (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                      <label className="text-slate-600 dark:text-slate-300 font-medium">命令</label>
                      <input
                        type="text"
                        value={mcpModal.command}
                        onChange={(e) =>
                          setMcpModal((m) => (m ? { ...m, command: e.target.value } : m))
                        }
                        placeholder="npx"
                        className="sm:col-span-3 w-full h-9 px-3 rounded-lg bg-sky-50/50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px]"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                      <label className="text-slate-600 dark:text-slate-300 font-medium">参数</label>
                      <input
                        type="text"
                        value={mcpModal.argsText}
                        onChange={(e) =>
                          setMcpModal((m) => (m ? { ...m, argsText: e.target.value } : m))
                        }
                        placeholder="-y @modelcontextprotocol/server-github"
                        className="sm:col-span-3 w-full h-9 px-3 rounded-lg bg-sky-50/50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px]"
                      />
                    </div>
                  </>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                    <label className="text-slate-600 dark:text-slate-300 font-medium">服务 URL</label>
                    <input
                      type="text"
                      value={mcpModal.url}
                      onChange={(e) =>
                        setMcpModal((m) => (m ? { ...m, url: e.target.value } : m))
                      }
                      placeholder="https://mcp.internal/sse"
                      className="sm:col-span-3 w-full h-9 px-3 rounded-lg bg-sky-50/50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px]"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-start">
                  <label className="sm:pt-1.5 text-slate-600 dark:text-slate-300 font-medium">
                    环境变量
                  </label>
                  <div className="sm:col-span-3 space-y-2">
                    <button
                      type="button"
                      onClick={() =>
                        setMcpModal((m) =>
                          m ? { ...m, envVars: [...m.envVars, { key: '', value: '' }] } : m
                        )
                      }
                      className="h-8 px-3 rounded-lg bg-sky-50/70 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> 添加变量
                    </button>

                    {mcpModal.envVars.map((env, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={env.key}
                          onChange={(e) =>
                            setMcpModal((m) =>
                              m
                                ? {
                                    ...m,
                                    envVars: m.envVars.map((item, i) =>
                                      i === idx ? { ...item, key: e.target.value } : item
                                    ),
                                  }
                                : m
                            )
                          }
                          placeholder="KEY_NAME"
                          className="flex-1 h-9 px-3 rounded-lg bg-sky-50/40 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px]"
                        />
                        <input
                          type="text"
                          value={env.value}
                          onChange={(e) =>
                            setMcpModal((m) =>
                              m
                                ? {
                                    ...m,
                                    envVars: m.envVars.map((item, i) =>
                                      i === idx ? { ...item, value: e.target.value } : item
                                    ),
                                  }
                                : m
                            )
                          }
                          placeholder="VALUE"
                          className="flex-1 h-9 px-3 rounded-lg bg-sky-50/40 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setMcpModal((m) =>
                              m
                                ? {
                                    ...m,
                                    envVars: m.envVars.filter((_, i) => i !== idx),
                                  }
                                : m
                            )
                          }
                          className="w-8 h-8 rounded-lg hover:bg-rose-50 text-slate-400 hover:text-rose-600 flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-center">
                  <label className="text-slate-600 dark:text-slate-300 font-medium">超时 (秒)</label>
                  <input
                    type="number"
                    min={1}
                    max={300}
                    value={mcpModal.timeoutSec}
                    onChange={(e) =>
                      setMcpModal((m) =>
                        m ? { ...m, timeoutSec: Number(e.target.value) || 30 } : m
                      )
                    }
                    className="w-28 h-9 px-3 rounded-lg bg-sky-50/50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[13px]"
                  />
                </div>
              </div>
            )}

            <div className="pt-2 flex items-center justify-between gap-3 border-t border-slate-100 dark:border-slate-800">
              {mcpModal.mode === 'edit' && mcpModal.id ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    setPendingDeleteAction({
                      kind: 'mcp',
                      id: mcpModal.id!,
                      name: mcpModal.name,
                    })
                  }
                  className="px-3 py-1.5 rounded-lg text-rose-600 hover:bg-rose-50 text-[12px] font-semibold cursor-pointer"
                >
                  移除服务器
                </button>
              ) : (
                <div />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMcpModal(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] font-medium text-slate-600 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveMcpModal(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[12px] font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
                >
                  仅保存
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveMcpModal(true)}
                  className="px-4 py-2 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {saving
                    ? '保存并探测中...'
                    : mcpModal.enabled
                      ? '保存并发现工具'
                      : mcpModal.mode === 'create'
                        ? '确认添加'
                        : '保存修改'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: MCP SCHEMA ==================== */}
      {schemaModalServer && (
        <div
          onClick={() => setSchemaModalServer(null)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-lg w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-[16px] text-slate-900 dark:text-white">
                {schemaModalServer.name} · 配置与工具详情
              </h3>
              <button
                type="button"
                onClick={() => setSchemaModalServer(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <pre className="p-3.5 rounded-xl bg-[#0f172a] text-sky-200 font-mono text-[11px] overflow-x-auto max-h-80">
              <code>{JSON.stringify(schemaModalServer.rawConfig, null, 2)}</code>
            </pre>
          </div>
        </div>
      )}

      {/* ==================== MODAL: GIT SKILL IMPORT ==================== */}
      {skillGitModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setSkillGitModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="git-skill-import-title"
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900 space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3
                  id="git-skill-import-title"
                  className="font-display text-[16px] font-bold text-slate-900 dark:text-white"
                >
                  从 Git 仓库导入技能
                </h3>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  支持 HTTPS Git 地址。系统会先扫描仓库中的 SKILL.md，再选择具体技能导入。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSkillGitModalOpen(false)}
                aria-label="关闭 Git 技能导入"
                className="min-h-8 min-w-8 rounded-lg text-slate-500 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-sky-600 dark:hover:bg-slate-800"
              >
                <X className="mx-auto h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={(event) => {
                event.preventDefault();
                void previewGitSkill();
              }}
              className="space-y-3"
            >
              <div>
                <label
                  htmlFor="git-skill-url"
                  className="text-[12px] font-semibold text-slate-700 dark:text-slate-300"
                >
                  Git 仓库地址
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    id="git-skill-url"
                    name="git-skill-url"
                    type="url"
                    required
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    value={skillGitUrl}
                    onChange={(event) => {
                      setSkillGitUrl(event.target.value);
                      setSkillGitCandidates([]);
                      setSelectedGitSkillRoot('');
                    }}
                    placeholder="https://github.com/owner/repo.git"
                    className="h-9 min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 text-[12px] dark:border-slate-700 dark:bg-slate-800"
                  />
                  <button
                    type="submit"
                    disabled={skillGitLoading || !skillGitUrl.trim()}
                    className="h-9 rounded-lg bg-slate-900 px-3 text-[12px] font-semibold text-white disabled:opacity-50 dark:bg-slate-700 cursor-pointer"
                  >
                    {skillGitLoading ? '扫描中...' : '扫描仓库'}
                  </button>
                </div>
              </div>

              {skillGitCandidates.length > 0 && (
                <fieldset className="space-y-2">
                  <legend className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    选择要导入的技能
                  </legend>
                  <div className="max-h-72 space-y-2 overflow-y-auto">
                    {skillGitCandidates.map((candidate) => (
                      <label
                        key={candidate.rootPath || 'root'}
                        className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${
                          selectedGitSkillRoot === candidate.rootPath
                            ? 'border-sky-600 bg-sky-50 dark:bg-sky-950/40'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <input
                          type="radio"
                          name="git-skill-candidate"
                          value={candidate.rootPath}
                          checked={selectedGitSkillRoot === candidate.rootPath}
                          onChange={() => setSelectedGitSkillRoot(candidate.rootPath)}
                          className="mt-1 accent-brand"
                        />
                        <span className="min-w-0">
                          <span className="block text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                            {candidate.name}
                          </span>
                          <span className="block truncate font-mono text-[10px] text-slate-400">
                            {candidate.rootPath || '仓库根目录'}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-slate-500 dark:text-slate-400">
                            {candidate.description || '暂无描述'} · {candidate.fileCount} 个文件
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setSkillGitModalOpen(false)}
                  className="h-8 rounded-lg border border-slate-200 px-3 text-[12px] font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!selectedGitSkillRoot || skillGitLoading}
                  onClick={() => void importGitSkill()}
                  className="h-8 rounded-lg bg-brand px-3 text-[12px] font-semibold text-white disabled:opacity-50 cursor-pointer"
                >
                  {skillGitLoading ? '导入中...' : '导入所选技能'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: NEW SKILL ==================== */}
      {newSkillModalOpen && (
        <div
          onClick={() => setNewSkillModalOpen(false)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-lg w-full p-5 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-[16px] text-slate-900 dark:text-white">
                新建技能目录
              </h3>
              <button
                type="button"
                onClick={() => setNewSkillModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              id="new-skill-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleCreateSkill();
              }}
              className="space-y-3 text-[13px]"
            >
              <div>
                <label htmlFor="new-skill-name" className="font-semibold text-slate-700 dark:text-slate-300">
                  名称
                </label>
                <input
                  id="new-skill-name"
                  name="name"
                  type="text"
                  required
                  maxLength={100}
                  value={newSkillDraft.name}
                  onChange={(e) => setNewSkillDraft((d) => ({ ...d, name: e.target.value }))}
                  className="mt-1 w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                />
              </div>
              <div>
                <label htmlFor="new-skill-description" className="font-semibold text-slate-700 dark:text-slate-300">
                  短描述
                </label>
                <textarea
                  id="new-skill-description"
                  name="description"
                  rows={3}
                  maxLength={1024}
                  aria-describedby="new-skill-description-limit"
                  value={newSkillDraft.description}
                  onChange={(e) => setNewSkillDraft((d) => ({ ...d, description: e.target.value }))}
                  className="mt-1 w-full p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                />
                <p id="new-skill-description-limit" className="text-[11px] text-slate-400 text-right">
                  {newSkillDraft.description.length} / 1024
                </p>
              </div>
              <div>
                <label htmlFor="new-skill-instructions" className="font-semibold text-slate-700 dark:text-slate-300">
                  指令正文 · Markdown
                </label>
                <textarea
                  id="new-skill-instructions"
                  name="instructions"
                  rows={8}
                  maxLength={50000}
                  value={newSkillDraft.instructions}
                  onChange={(e) => setNewSkillDraft((d) => ({ ...d, instructions: e.target.value }))}
                  className="mt-1 w-full p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px]"
                />
              </div>
              <label className="inline-flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-300">
                <input
                  name="enabled"
                  type="checkbox"
                  checked={newSkillDraft.enabled}
                  onChange={(e) => setNewSkillDraft((d) => ({ ...d, enabled: e.target.checked }))}
                  className="accent-brand w-4 h-4"
                />
                启用
              </label>
            </form>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setNewSkillModalOpen(false)}
                className="px-3.5 py-1.5 rounded-lg border border-slate-200 text-[12px] text-slate-600 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                form="new-skill-form"
                disabled={saving}
                className="px-4 py-1.5 rounded-lg bg-brand text-brand-fg text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
              >
                {saving ? '创建中...' : '创建技能'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: CREATE / EDIT AGENT ==================== */}
      {agentModal && (
        <div
          onClick={() => setAgentModal(null)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-xl w-full p-5 sm:p-6 space-y-5 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 flex items-center justify-center">
                  <Bot className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-[16px] text-slate-900 dark:text-white">
                    {agentModal.mode === 'create' ? '创建领域子代理' : '编辑 Agent 配置'}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAgentModal(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4 text-[13px]">
              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-200">Agent 名称</label>
                <input
                  type="text"
                  value={agentModal.name}
                  onChange={(e) =>
                    setAgentModal((m) => (m ? { ...m, name: e.target.value } : m))
                  }
                  placeholder="例如: API 越权渗透专员"
                  className="mt-1.5 w-full h-10 px-3 rounded-xl bg-sky-50/50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-200">描述</label>
                <input
                  type="text"
                  value={agentModal.description}
                  onChange={(e) =>
                    setAgentModal((m) => (m ? { ...m, description: e.target.value } : m))
                  }
                  placeholder="一句话说明该 Agent 的适用场景或职责"
                  className="mt-1.5 w-full h-10 px-3 rounded-xl bg-sky-50/50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-200">
                  系统指令与路由约束
                </label>
                <textarea
                  rows={18}
                  value={agentModal.instructions}
                  onChange={(e) =>
                    setAgentModal((m) => (m ? { ...m, instructions: e.target.value } : m))
                  }
                  placeholder="描述该 Agent 的安全检测职责与输出规范..."
                  className="mt-1.5 w-full min-h-[360px] p-4 rounded-xl bg-sky-50/50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12.5px] leading-relaxed"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              {agentModal.mode === 'edit' && agentModal.id ? (
                <button
                  type="button"
                  disabled={
                    saving || agentModal.id === mainAgentResolution.protectedMainAgentId
                  }
                  title={
                    agentModal.id === mainAgentResolution.protectedMainAgentId
                      ? '当前为主 Agent，删除前请先指定其他主 Agent'
                      : '删除该 Agent 配置'
                  }
                  onClick={() =>
                    setPendingDeleteAction({
                      kind: 'agent',
                      id: agentModal.id!,
                      name: agentModal.name,
                    })
                  }
                  className="px-3 py-2 rounded-lg text-rose-600 hover:bg-rose-50 disabled:opacity-40 text-[12px] font-semibold cursor-pointer"
                >
                  删除 Agent
                </button>
              ) : (
                <div />
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setAgentModal(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] font-medium text-slate-600 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveAgentModal()}
                  className="px-4 py-2 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {saving ? '保存中...' : agentModal.mode === 'create' ? '确认创建' : '保存修改'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: CREATE / EDIT TOOL ==================== */}
      {toolModal && (
        <div
          onClick={() => setToolModal(null)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-xl w-full p-5 sm:p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-brand-text flex items-center justify-center">
                  <Wrench className="w-4 h-4" />
                </div>
                <h3 className="font-display font-bold text-[16px] text-slate-900 dark:text-white">
                  {toolModal.mode === 'create'
                    ? '注册 CLI 工具'
                    : toolModal.management?.definitionEditable
                      ? `编辑工具: ${toolModal.name}`
                      : `查看工具: ${toolModal.name}`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setToolModal(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {toolModal.mode === 'create' && (
              <div
                role="group"
                aria-label="创建表单详细程度"
                className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-slate-800"
              >
                {(['simple', 'advanced'] as const).map((level) => (
                  <button
                    key={level}
                    type="button"
                    aria-pressed={toolModal.detailLevel === level}
                    onClick={() =>
                      setToolModal((current) =>
                        current ? { ...current, detailLevel: level } : current,
                      )
                    }
                    className={`px-3 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                      toolModal.detailLevel === level
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-500'
                    }`}
                  >
                    {level === 'simple' ? '简单' : '高级'}
                  </button>
                ))}
              </div>
            )}

            {toolModal.management && !toolModal.management.definitionEditable && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-[11px] text-slate-500 flex items-start gap-2">
                <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  该工具由
                  {toolModal.management.source === 'system' ? ' SecDeck 系统' : ' MCP 连接'}
                  维护。定义参数不可修改，可以调整启用状态。
                </span>
              </div>
            )}

            <div className="space-y-3 text-[13px]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div
                  className={
                    toolModal.detailLevel === 'simple' ? 'sm:col-span-2' : undefined
                  }
                >
                  <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    工具名称 *
                  </label>
                  <input
                    type="text"
                    value={toolModal.name}
                    onChange={(e) =>
                      setToolModal((m) => (m ? { ...m, name: e.target.value } : m))
                    }
                    disabled={!toolModal.management?.definitionEditable && toolModal.mode === 'edit'}
                    placeholder="例如: custom_http_probe"
                    className="mt-1 w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px] disabled:opacity-70"
                  />
                </div>
                {toolModal.detailLevel === 'advanced' && (
                  <div>
                  <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    执行器 *
                  </label>
                  <input
                    type="text"
                    value={toolModal.executor}
                    onChange={(e) =>
                      setToolModal((m) => (m ? { ...m, executor: e.target.value } : m))
                    }
                    disabled={toolModal.mode === 'edit'}
                    placeholder="例如: http_fetch"
                    className="mt-1 w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px] disabled:opacity-70"
                  />
                  </div>
                )}
              </div>

              {toolModal.detailLevel === 'advanced' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    适配器类型
                  </label>
                  <select
                    value={toolModal.adapter}
                    disabled={toolModal.mode === 'edit'}
                    onChange={(e) =>
                      setToolModal((m) =>
                        m ? { ...m, adapter: e.target.value as 'builtin' | 'native' | 'cli' | 'mcp' } : m
                      )
                    }
                    className="mt-1 w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] disabled:opacity-70"
                  >
                    <option value="cli">宿主 CLI</option>
                    {toolModal.mode === 'edit' && <option value="builtin">System</option>}
                    {toolModal.mode === 'edit' && <option value="mcp">MCP</option>}
                  </select>
                </div>
                <div>
                  <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    限流 (次/分)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={toolModal.rateLimit}
                    onChange={(e) =>
                      setToolModal((m) =>
                        m ? { ...m, rateLimit: Number(e.target.value) || 60 } : m
                      )
                    }
                    disabled={!toolModal.management?.definitionEditable && toolModal.mode === 'edit'}
                    className="mt-1 w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px] disabled:opacity-70"
                  />
                </div>
                <div>
                  <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    超时 (秒)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={600}
                    value={toolModal.timeoutSec}
                    onChange={(e) =>
                      setToolModal((m) =>
                        m ? { ...m, timeoutSec: Number(e.target.value) || 30 } : m
                      )
                    }
                    disabled={!toolModal.management?.definitionEditable && toolModal.mode === 'edit'}
                    className="mt-1 w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px] disabled:opacity-70"
                  />
                </div>
                </div>
              )}

              <div>
                <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                  功能说明
                </label>
                <input
                  type="text"
                  value={toolModal.description}
                  onChange={(e) =>
                    setToolModal((m) => (m ? { ...m, description: e.target.value } : m))
                  }
                  disabled={!toolModal.management?.definitionEditable && toolModal.mode === 'edit'}
                  className="mt-1 w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
                />
              </div>

              {toolModal.adapter === 'cli' && (
                <div
                  className={
                    toolModal.detailLevel === 'advanced'
                      ? 'grid grid-cols-1 sm:grid-cols-2 gap-3'
                      : 'space-y-3'
                  }
                >
                  <div>
                    <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                      宿主命令模板 *
                    </label>
                    <input
                      type="text"
                      value={toolModal.commandText}
                      onChange={(e) =>
                        setToolModal((m) => (m ? { ...m, commandText: e.target.value } : m))
                      }
                      disabled={!toolModal.management?.definitionEditable && toolModal.mode === 'edit'}
                      placeholder="例如: curl {url}"
                      className="mt-1 w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12px] disabled:opacity-70"
                    />
                    <p className="mt-1 text-[10px] text-slate-400">
                      参数占位符使用 {'{name}'}，例如 curl {'{url}'}。
                    </p>
                  </div>
                </div>
              )}

              {toolModal.adapter === 'mcp' && toolModal.detailLevel === 'advanced' && (
                <div>
                  <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    关联 MCP Server ID
                  </label>
                  <select
                    value={toolModal.serverId}
                    onChange={(e) =>
                      setToolModal((m) => (m ? { ...m, serverId: e.target.value } : m))
                    }
                    className="mt-1 w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
                  >
                    <option value="">选择 MCP 节点</option>
                    {mcpServers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.id})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex flex-wrap gap-4 pt-1 text-[12px]">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={toolModal.requiresApproval}
                    onChange={(e) =>
                      setToolModal((m) =>
                        m ? { ...m, requiresApproval: e.target.checked } : m
                      )
                    }
                    disabled={!canManagePlatform}
                    className="accent-brand w-4 h-4"
                  />
                  <span>执行前人工审批</span>
                </label>
                {toolModal.detailLevel === 'advanced' && (
                  <>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={toolModal.readOnly}
                        onChange={(e) =>
                          setToolModal((m) => (m ? { ...m, readOnly: e.target.checked } : m))
                        }
                        disabled={
                          !toolModal.management?.definitionEditable && toolModal.mode === 'edit'
                        }
                        className="accent-brand w-4 h-4"
                      />
                      <span>只读操作</span>
                    </label>
                    {toolModal.adapter === 'mcp' && (
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={toolModal.scopeRequired}
                        onChange={(e) =>
                          setToolModal((m) =>
                            m ? { ...m, scopeRequired: e.target.checked } : m
                          )
                        }
                        disabled={
                          !toolModal.management?.definitionEditable && toolModal.mode === 'edit'
                        }
                        className="accent-brand w-4 h-4"
                      />
                      <span>校验项目 Scope</span>
                    </label>
                    )}
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={toolModal.replaySafe}
                        onChange={(e) =>
                          setToolModal((m) =>
                            m ? { ...m, replaySafe: e.target.checked } : m
                          )
                        }
                        disabled={
                          !toolModal.management?.definitionEditable && toolModal.mode === 'edit'
                        }
                        className="accent-brand w-4 h-4"
                      />
                      <span>可安全重放</span>
                    </label>
                  </>
                )}
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={toolModal.enabled}
                    onChange={(e) =>
                      setToolModal((m) => (m ? { ...m, enabled: e.target.checked } : m))
                    }
                    className="accent-brand w-4 h-4"
                  />
                  <span>启用</span>
                </label>
              </div>

              {toolModal.detailLevel === 'advanced' && (
                <div>
                  <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-300">
                    参数 JSON Schema
                  </label>
                  <textarea
                    rows={5}
                    value={toolModal.parametersText}
                    onChange={(e) =>
                      setToolModal((m) => (m ? { ...m, parametersText: e.target.value } : m))
                    }
                    disabled={!toolModal.management?.definitionEditable && toolModal.mode === 'edit'}
                    className="mt-1 w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[11px] disabled:opacity-70"
                  />
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              {toolModal.mode === 'edit' && toolModal.id && toolModal.management?.deletable ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    setPendingDeleteAction({
                      kind: 'tool',
                      id: toolModal.id!,
                      name: toolModal.name,
                    })
                  }
                  className="px-3 py-2 rounded-lg text-rose-600 hover:bg-rose-50 text-[12px] font-semibold cursor-pointer"
                >
                  删除 Tool
                </button>
              ) : (
                <div className="text-[11px] text-slate-400">
                  {toolModal.mode === 'edit' && !toolModal.management?.deletable
                    ? '系统与 MCP 工具不可删除'
                    : ''}
                </div>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setToolModal(null)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] font-medium text-slate-600 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveToolModal()}
                  className="px-4 py-2 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {saving
                    ? '保存中...'
                    : toolModal.mode === 'create'
                      ? '确认注册'
                      : toolModal.management?.definitionEditable
                        ? '保存修改'
                        : '保存设置'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(pendingDeleteAction)}
        onClose={() => setPendingDeleteAction(null)}
        busy={confirmDeleting || saving}
        onConfirm={async () => {
          if (!pendingDeleteAction || confirmDeleting) return;
          const action = pendingDeleteAction;
          setConfirmDeleting(true);
          try {
            if (action.kind === 'mcp') {
              await handleDeleteMcp(action.id, action.name);
            } else if (action.kind === 'skill' && action.skill) {
              await handleDeleteSkill(action.skill);
            } else if (action.kind === 'tool') {
              await handleDeleteTool(action.id, action.name);
            } else if (action.kind === 'agent') {
              await handleDeleteAgent(action.id, action.name);
            }
            setPendingDeleteAction(null);
          } finally {
            setConfirmDeleting(false);
          }
        }}
        title={
          pendingDeleteAction?.kind === 'mcp'
            ? '确认删除 MCP 服务'
            : pendingDeleteAction?.kind === 'skill'
              ? '确认删除 Skill 技能'
              : pendingDeleteAction?.kind === 'tool'
                ? '确认删除自定义工具'
                : '确认删除 Agent 角色'
        }
        description={
          <>
            确定永久删除
            {pendingDeleteAction?.kind === 'mcp'
              ? ' MCP 服务'
              : pendingDeleteAction?.kind === 'skill'
                ? '技能'
                : pendingDeleteAction?.kind === 'tool'
                  ? '自定义工具'
                  : '角色'}
            「<strong className="text-slate-900 dark:text-white">{pendingDeleteAction?.name}</strong>
            」吗？此操作不可恢复。
          </>
        }
      />

    </SystemPageContainer>
  );
};
