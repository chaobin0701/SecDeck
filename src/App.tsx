import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import {
  Activity,
  Archive,
  CheckCircle2,
  Database,
  FileText,
  FolderKanban,
  Layers,
  LayoutDashboard,
  Loader2,
  MessageSquare,
  Search,
  Settings,
  ShieldAlert,
  Sliders,
  UserCheck,
  X,
} from 'lucide-react';
import { TopNav } from './components/TopNav';
import { SystemLayout } from './components/SystemSidebar';
import { Modal } from './components/ui/Modal';
import {
  DialoguePageSkeleton,
  PageContentSkeleton,
  ProjectsPageSkeleton,
} from './components/ui/PageStates';
import { ApiError, apiClient } from './lib/api-client';
import { notifyUser } from './lib/browserNotifications';
import {
  ROUTE_PATHS,
  clearLastProjectLocation,
  clearLastSession,
  isSystemRoute,
  loadLastProjectLocation,
  loadLastSession,
  loadLastSystemPath,
  loginPathForCurrentLocation,
  primaryRouteFromPath,
  projectPath,
  sanitizeReturnTo,
  saveLastSession,
  saveLastSystemPath,
  sessionPath,
} from './lib/navigation';
import {
  mapApiProjectToRecord,
  mapApiProviderToConfig,
  mapApiSessionToItem,
} from './lib/mappers';
import {
  ApiApproval,
  ApiAuditLog,
  ApiKnowledgeResponse,
  ApiPlatformHealth,
  ApiProject,
  ApiProvider,
  ApiResource,
  ApiSession,
  ApiStats,
  ApiUsage,
  CurrentIdentity,
  hasPermission,
} from './types/api';
import {
  LlmProviderConfig,
  PrimaryNavRoute,
  ProjectFactEdgeItem,
  ProjectFactItem,
  ProjectRecord,
  ProjectVulnerabilityItem,
  SessionItem,
  ToastMessage,
} from './types/sentinelforge';

const loadAuthView = () => import('./views/AuthView');
const loadDashboardView = () => import('./views/DashboardView');
const loadDialogueView = () => import('./views/DialogueView');
const loadProjectsSplitView = () => import('./views/ProjectsSplitView');
const loadReportTemplatesView = () => import('./views/ReportTemplatesView');
const loadFinOpsUsageView = () => import('./views/FinOpsUsageView');
const loadProvidersSettingsView = () => import('./views/ProvidersSettingsView');
const loadRuntimeSettingsView = () => import('./views/RuntimeSettingsView');
const loadProjectTemplatesSettingsView = () => import('./views/ProjectTemplatesSettingsView');
const loadAuditLogsView = () => import('./views/AuditLogsView');
const loadAgentDebugView = () => import('./views/AgentDebugView');
const loadPermissionsView = () => import('./views/PermissionsView');
const loadArchivedSessionsView = () => import('./views/ArchivedSessionsView');
const loadWorkspaceModulesView = () => import('./views/WorkspaceModulesView');

const AuthView = lazy(() => loadAuthView().then((m) => ({ default: m.AuthView })));
const DashboardView = lazy(() => loadDashboardView().then((m) => ({ default: m.DashboardView })));
const DialogueView = lazy(() => loadDialogueView().then((m) => ({ default: m.DialogueView })));
const ProjectsSplitView = lazy(() =>
  loadProjectsSplitView().then((m) => ({ default: m.ProjectsSplitView }))
);
const ReportTemplatesView = lazy(() =>
  loadReportTemplatesView().then((m) => ({ default: m.ReportTemplatesView }))
);
const FinOpsUsageView = lazy(() =>
  loadFinOpsUsageView().then((m) => ({ default: m.FinOpsUsageView }))
);
const ProvidersSettingsView = lazy(() =>
  loadProvidersSettingsView().then((m) => ({ default: m.ProvidersSettingsView }))
);
const RuntimeSettingsView = lazy(() =>
  loadRuntimeSettingsView().then((m) => ({ default: m.RuntimeSettingsView }))
);
const ProjectTemplatesSettingsView = lazy(() =>
  loadProjectTemplatesSettingsView().then((m) => ({ default: m.ProjectTemplatesSettingsView }))
);
const AuditLogsView = lazy(() => loadAuditLogsView().then((m) => ({ default: m.AuditLogsView })));
const AgentDebugView = lazy(() =>
  loadAgentDebugView().then((m) => ({ default: m.AgentDebugView }))
);
const PermissionsView = lazy(() =>
  loadPermissionsView().then((m) => ({ default: m.PermissionsView }))
);
const ArchivedSessionsView = lazy(() =>
  loadArchivedSessionsView().then((m) => ({ default: m.ArchivedSessionsView }))
);
const WorkspaceModulesView = lazy(() =>
  loadWorkspaceModulesView().then((m) => ({ default: m.WorkspaceModulesView }))
);

function prefetchRouteChunk(route: PrimaryNavRoute) {
  switch (route) {
    case 'dashboard':
      void loadDashboardView();
      break;
    case 'dialogue':
      void loadDialogueView();
      break;
    case 'projects':
      void loadProjectsSplitView();
      break;
    case 'settings-providers':
      void loadProvidersSettingsView();
      break;
    case 'settings-usage':
      void loadFinOpsUsageView();
      break;
    case 'settings-runtime':
      void loadRuntimeSettingsView();
      break;
    case 'settings-project-templates':
      void loadProjectTemplatesSettingsView();
      break;
    case 'settings-audit':
      void loadAuditLogsView();
      break;
    case 'settings-debug':
      void loadAgentDebugView();
      break;
    case 'settings-permissions':
      void loadPermissionsView();
      break;
    case 'settings-archived-sessions':
      void loadArchivedSessionsView();
      break;
    default:
      void loadWorkspaceModulesView();
      break;
  }
}

const COMMAND_ITEMS: {
  route: PrimaryNavRoute;
  title: string;
  subtitle: string;
  icon: React.ReactNode;
}[] = [
  {
    route: 'dashboard',
    title: '安全总览 · 仪表盘',
    subtitle: '待处置漏洞优先队列、项目风险图谱覆盖、运行会话与服务商健康概览',
    icon: <LayoutDashboard className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'dialogue',
    title: '对话与运行',
    subtitle: '新建安全测试、任务状态追踪、人工审批与 POC 复现',
    icon: <MessageSquare className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'projects',
    title: '项目管理与资产详情',
    subtitle: '项目列表、所属漏洞清单、审计事实库与关联安全对话',
    icon: <FolderKanban className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'mcp',
    title: '系统管理 · 能力中心',
    subtitle: 'MCP 服务器接入、渗透技能库、主 Agent 配置与基础工具沙箱',
    icon: <Layers className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'agents',
    title: 'Agent 配置 · 主 Agent 管理',
    subtitle: '查看与切换工作空间唯一主 Agent，维护 Agent 模型与指令配置',
    icon: <LayoutDashboard className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'settings-permissions',
    title: '权限治理与成员管理',
    subtitle: '成员账户管理与角色权限配置',
    icon: <UserCheck className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'settings-archived-sessions',
    title: '已归档对话管理',
    subtitle: '查看已归档的安全评估历史快照，或一键恢复至对话工作台',
    icon: <Archive className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'settings-usage',
    title: '模型用量监控',
    subtitle: 'Token 每日趋势、模型调用汇总与调用历史',
    icon: <Activity className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'settings-providers',
    title: '模型服务商配置',
    subtitle: 'DeepSeek / OpenAI 凭证管理、连通测试与上下文窗口配置',
    icon: <Sliders className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'settings-runtime',
    title: '运行参数',
    subtitle: '执行步数、模型与工具超时、任务并发设置',
    icon: <Settings className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'settings-project-templates',
    title: '项目模板库',
    subtitle: '维护评估项目预设名称、测试目标、操作约束与备注模板',
    icon: <FileText className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'settings-audit',
    title: '系统审计日志',
    subtitle: '查询与导出操作记录',
    icon: <FileText className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'settings-debug',
    title: 'Agent 调试',
    subtitle: '检查项目上下文、主 Agent 指令、工具与 Skills 预览',
    icon: <Search className="w-4 h-4 text-brand-text" />,
  },
  {
    route: 'settings-storage',
    title: '存储管理与数据留存',
    subtitle: '审计事实库、证据归档与项目存储占用分布',
    icon: <Database className="w-4 h-4 text-brand-text" />,
  },
];

function unwrapList<T>(res: { data?: T[] } | T[] | null | undefined): T[] {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (Array.isArray(res.data)) return res.data;
  return [];
}

function LegacyAuditRedirect() {
  const [params] = useSearchParams();
  const next = new URLSearchParams();
  if (params.get('auditQ')) next.set('q', params.get('auditQ')!);
  if (params.get('auditPage')) next.set('page', params.get('auditPage')!);
  const query = next.toString();
  return <Navigate to={`${ROUTE_PATHS['settings-audit']}${query ? `?${query}` : ''}`} replace />;
}

function ViewLoading({ fullScreen = false }: { fullScreen?: boolean }) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-slate-300 ${
        fullScreen ? 'min-h-[100dvh]' : 'min-h-[55vh]'
      }`}
      role="status"
      aria-live="polite"
    >
      <Loader2 className="h-6 w-6 animate-spin text-brand-text" aria-hidden="true" />
      <span className="text-[12.5px] font-medium">正在加载页面...</span>
    </div>
  );
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const activeRoute = primaryRouteFromPath(location.pathname);
  const [authState, setAuthState] = useState<'checking' | 'unauthenticated' | 'authenticated'>(
    'checking'
  );
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [identity, setIdentity] = useState<CurrentIdentity | null>(null);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('sf-theme');
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  });

  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceInitialized, setWorkspaceInitialized] = useState(false);
  const [stats, setStats] = useState<ApiStats | null>(null);
  const [platformHealth, setPlatformHealth] = useState<ApiPlatformHealth | null>(null);
  const [usageSummary, setUsageSummary] = useState<ApiUsage | null>(null);
  const [auditLogs, setAuditLogs] = useState<ApiAuditLog[]>([]);
  const [auditForbidden, setAuditForbidden] = useState(false);

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [projectFacts, setProjectFacts] = useState<ProjectFactItem[]>([]);
  const [factEdges, setFactEdges] = useState<ProjectFactEdgeItem[]>([]);
  const [projectVulns, setProjectVulns] = useState<ProjectVulnerabilityItem[]>([]);
  const [overviewKnowledge, setOverviewKnowledge] = useState<ApiKnowledgeResponse>({
    facts: [],
    edges: [],
    findings: [],
  });
  const knowledgeRequests = useRef(
    new Map<string, { controller: AbortController; promise: Promise<void> }>(),
  );
  const knowledgeLoadedAt = useRef(new Map<string, number>());
  const knowledgeEpoch = useRef(0);

  const loadProjectKnowledge = useCallback((projectId: string, force = false): Promise<void> => {
    const loadedAt = knowledgeLoadedAt.current.get(projectId);
    if (!force && loadedAt && Date.now() - loadedAt < 30_000) {
      knowledgeLoadedAt.current.delete(projectId);
      knowledgeLoadedAt.current.set(projectId, loadedAt);
      return Promise.resolve();
    }
    const existing = knowledgeRequests.current.get(projectId);
    if (existing && !force) return existing.promise;
    existing?.controller.abort();
    const controller = new AbortController();
    const epoch = knowledgeEpoch.current;
    const promise = apiClient
      .json<ApiKnowledgeResponse>(`/api/v1/knowledge?projectId=${encodeURIComponent(projectId)}`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
      })
      .then((data) => {
        if (controller.signal.aborted || epoch !== knowledgeEpoch.current) return;
        setProjectFacts((previous) => [
          ...previous.filter((item) => item.project_id !== projectId),
          ...data.facts,
        ]);
        setFactEdges((previous) => [
          ...previous.filter((item) => item.project_id !== projectId),
          ...data.edges,
        ]);
        setProjectVulns((previous) => [
          ...previous.filter((item) => item.project_id !== projectId),
          ...data.findings,
        ]);
        knowledgeLoadedAt.current.delete(projectId);
        knowledgeLoadedAt.current.set(projectId, Date.now());
        if (knowledgeLoadedAt.current.size > 8) {
          const oldestId = knowledgeLoadedAt.current.keys().next().value!;
          knowledgeLoadedAt.current.delete(oldestId);
          setProjectFacts((items) => items.filter((item) => item.project_id !== oldestId));
          setFactEdges((items) => items.filter((item) => item.project_id !== oldestId));
          setProjectVulns((items) => items.filter((item) => item.project_id !== oldestId));
        }
      })
      .finally(() => {
        if (knowledgeRequests.current.get(projectId)?.controller === controller)
          knowledgeRequests.current.delete(projectId);
      });
    knowledgeRequests.current.set(projectId, { controller, promise });
    return promise;
  }, []);
  const [providers, setProviders] = useState<LlmProviderConfig[]>([]);
  const [approvals, setApprovals] = useState<ApiApproval[]>([]);
  const prevApprovalIdsRef = useRef<Set<string> | null>(null);
  const prevSessionStatusRef = useRef<Map<string, SessionItem['status']> | null>(null);

  const [resources, setResources] = useState<{
    agents: ApiResource[];
    skills: ApiResource[];
    tools: ApiResource[];
    mcp: ApiResource[];
  }>({
    agents: [],
    skills: [],
    tools: [],
    mcp: [],
  });

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');

  const addToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-2), { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3600);
  }, []);

  const clearWorkspaceData = useCallback(() => {
    knowledgeEpoch.current += 1;
    for (const request of knowledgeRequests.current.values()) request.controller.abort();
    knowledgeRequests.current.clear();
    knowledgeLoadedAt.current.clear();
    setOverviewKnowledge({ facts: [], edges: [], findings: [] });
    setIdentity(null);
    setStats(null);
    setPlatformHealth(null);
    setUsageSummary(null);
    setAuditLogs([]);
    setAuditForbidden(false);
    setProjects([]);
    setSessions([]);
    setProjectFacts([]);
    setFactEdges([]);
    setProjectVulns([]);
    setProviders([]);
    setApprovals([]);
    setResources({ agents: [], skills: [], tools: [], mcp: [] });
    setWorkspaceInitialized(false);
    clearLastSession();
  }, []);

  const fetchWorkspaceCollections = useCallback(
    async (me: CurrentIdentity, route: PrimaryNavRoute) => {
      const epoch = knowledgeEpoch.current;
      const now = new Date();
      const sevenDaysAgo = new Date(now.getTime() - 7 * 86400_000);

      const corePromise = Promise.allSettled([
        apiClient.get<{ data: ApiProject[] } | ApiProject[]>(
          '/api/v1/projects?page=1&pageSize=100'
        ),
        apiClient.get<{ data: ApiSession[] } | ApiSession[]>(
          '/api/v1/sessions?archived=false&page=1&pageSize=100'
        ),
        apiClient.get<ApiKnowledgeResponse>('/api/v1/knowledge?view=overview'),
        apiClient.get<{ data: ApiProvider[] } | ApiProvider[]>('/api/v1/providers'),
        apiClient.get<{ data: ApiApproval[] } | ApiApproval[]>('/api/v1/approvals'),
      ]).then(([projectsRes, sessionsRes, knowledgeRes, providersRes, approvalsRes]) => {
        if (epoch !== knowledgeEpoch.current) return;
        const mappedProjects =
          projectsRes.status === 'fulfilled'
            ? unwrapList(projectsRes.value).map(mapApiProjectToRecord)
            : [];
        if (projectsRes.status === 'fulfilled') {
          setProjects(mappedProjects);
        }

        const projMap = new Map<string, ProjectRecord>();
        mappedProjects.forEach((p) => projMap.set(p.id, p));

        if (sessionsRes.status === 'fulfilled') {
          setSessions(
            unwrapList(sessionsRes.value).map((s) => mapApiSessionToItem(s, projMap))
          );
        }

        if (knowledgeRes.status === 'fulfilled' && knowledgeRes.value) {
          setOverviewKnowledge(knowledgeRes.value);
        }

        if (providersRes.status === 'fulfilled') {
          setProviders(unwrapList(providersRes.value).map(mapApiProviderToConfig));
        }

        if (approvalsRes.status === 'fulfilled') {
          setApprovals(unwrapList(approvalsRes.value));
        }
      });

      const secondaryPromise = Promise.allSettled([
        apiClient.get<ApiStats>('/api/v1/stats'),
        apiClient.get<ApiPlatformHealth>('/api/v1/platform/health'),
        apiClient.get<ApiUsage>(
          `/api/v1/usage?from=${encodeURIComponent(
            sevenDaysAgo.toISOString()
          )}&to=${encodeURIComponent(now.toISOString())}`
        ),
        apiClient.get<{ data: ApiResource[] } | ApiResource[]>('/api/v1/resources/agents'),
        apiClient.get<{ data: ApiResource[] } | ApiResource[]>('/api/v1/resources/skills?view=summary'),
        apiClient.get<{ data: ApiResource[] } | ApiResource[]>('/api/v1/resources/tools'),
        apiClient.get<{ data: ApiResource[] } | ApiResource[]>('/api/v1/resources/mcp'),
        hasPermission(me, 'audit:read')
          ? apiClient.get<{ data: ApiAuditLog[] } | ApiAuditLog[]>(
              '/api/v1/audit-logs?page=1&pageSize=12'
            )
          : Promise.reject(new ApiError(403, 'FORBIDDEN', '当前账号无审计日志访问权限')),
      ]).then(
        ([statsRes, healthRes, usageRes, agentsRes, skillsRes, toolsRes, mcpRes, auditRes]) => {
          if (epoch !== knowledgeEpoch.current) return;
          if (statsRes.status === 'fulfilled') setStats(statsRes.value);
          if (healthRes.status === 'fulfilled') setPlatformHealth(healthRes.value);
          if (usageRes.status === 'fulfilled') setUsageSummary(usageRes.value);

          setResources((prev) => ({
            agents: agentsRes.status === 'fulfilled' ? unwrapList(agentsRes.value) : prev.agents,
            skills: skillsRes.status === 'fulfilled' ? unwrapList(skillsRes.value) : prev.skills,
            tools: toolsRes.status === 'fulfilled' ? unwrapList(toolsRes.value) : prev.tools,
            mcp: mcpRes.status === 'fulfilled' ? unwrapList(mcpRes.value) : prev.mcp,
          }));

          if (auditRes.status === 'fulfilled') {
            setAuditLogs(unwrapList(auditRes.value));
            setAuditForbidden(false);
          } else if (auditRes.reason instanceof ApiError && auditRes.reason.status === 403) {
            setAuditLogs([]);
            setAuditForbidden(true);
          }
        }
      );

      if (route === 'dashboard') {
        await Promise.all([corePromise, secondaryPromise]);
      } else {
        await corePromise;
        void secondaryPromise;
      }
    },
    []
  );

  const loadWorkspace = useCallback(async () => {
    setWorkspaceLoading(true);
    try {
      const me = await apiClient.get<CurrentIdentity>('/api/v1/me', true);
      setIdentity(me);
      setAuthState('authenticated');
      setAuthNotice(null);
      await fetchWorkspaceCollections(me, activeRoute);
      setWorkspaceInitialized(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearWorkspaceData();
        setAuthState('unauthenticated');
        throw err;
      }
      if (!identity) {
        setAuthState('unauthenticated');
        throw err;
      }
      addToast({
        title: '部分工作区数据刷新失败',
        message: err instanceof Error ? err.message : '请检查网络连通性',
        variant: 'error',
      });
    } finally {
      setWorkspaceLoading(false);
    }
  }, [activeRoute, addToast, clearWorkspaceData, fetchWorkspaceCollections, identity]);

  const refreshProjectsAndKnowledge = useCallback(async () => {
    const epoch = knowledgeEpoch.current;
    const loadedIds = [...new Set([...knowledgeLoadedAt.current.keys(), ...knowledgeRequests.current.keys()])];
    knowledgeLoadedAt.current.clear();
    await Promise.allSettled(loadedIds.map((id) => loadProjectKnowledge(id, true)));
    const [projectsRes, knowledgeRes, statsRes] = await Promise.allSettled([
      apiClient.get<{ data: ApiProject[] } | ApiProject[]>('/api/v1/projects?page=1&pageSize=100'),
      apiClient.get<ApiKnowledgeResponse>('/api/v1/knowledge?view=overview'),
      apiClient.get<ApiStats>('/api/v1/stats'),
    ]);
    if (epoch !== knowledgeEpoch.current) return;
    if (projectsRes.status === 'fulfilled') {
      setProjects(unwrapList(projectsRes.value).map(mapApiProjectToRecord));
    }
    if (knowledgeRes.status === 'fulfilled' && knowledgeRes.value) {
      setOverviewKnowledge(knowledgeRes.value);
    }
    if (statsRes.status === 'fulfilled') {
      setStats(statsRes.value);
    }
  }, [loadProjectKnowledge]);

  const refreshSessionsAndApprovals = useCallback(async () => {
    const [sessionsRes, approvalsRes, statsRes] = await Promise.allSettled([
      apiClient.get<{ data: ApiSession[] } | ApiSession[]>(
        '/api/v1/sessions?archived=false&page=1&pageSize=100'
      ),
      apiClient.get<{ data: ApiApproval[] } | ApiApproval[]>('/api/v1/approvals'),
      apiClient.get<ApiStats>('/api/v1/stats'),
    ]);
    if (sessionsRes.status === 'fulfilled') {
      const projMap = new Map<string, ProjectRecord>();
      projects.forEach((p) => projMap.set(p.id, p));
      setSessions(unwrapList(sessionsRes.value).map((s) => mapApiSessionToItem(s, projMap)));
    }
    if (approvalsRes.status === 'fulfilled') {
      setApprovals(unwrapList(approvalsRes.value));
    }
    if (statsRes.status === 'fulfilled') {
      setStats(statsRes.value);
    }
  }, [projects]);

  const refreshProviders = useCallback(async () => {
    const providersRes = await apiClient.get<{ data: ApiProvider[] } | ApiProvider[]>(
      '/api/v1/providers'
    );
    setProviders(unwrapList(providersRes).map(mapApiProviderToConfig));
  }, []);

  const refreshResources = useCallback(async () => {
    const [agentsRes, skillsRes, toolsRes, mcpRes] = await Promise.allSettled([
      apiClient.get<{ data: ApiResource[] } | ApiResource[]>('/api/v1/resources/agents'),
      apiClient.get<{ data: ApiResource[] } | ApiResource[]>('/api/v1/resources/skills?view=summary'),
      apiClient.get<{ data: ApiResource[] } | ApiResource[]>('/api/v1/resources/tools'),
      apiClient.get<{ data: ApiResource[] } | ApiResource[]>('/api/v1/resources/mcp'),
    ]);
    setResources((prev) => ({
      agents: agentsRes.status === 'fulfilled' ? unwrapList(agentsRes.value) : prev.agents,
      skills: skillsRes.status === 'fulfilled' ? unwrapList(skillsRes.value) : prev.skills,
      tools: toolsRes.status === 'fulfilled' ? unwrapList(toolsRes.value) : prev.tools,
      mcp: mcpRes.status === 'fulfilled' ? unwrapList(mcpRes.value) : prev.mcp,
    }));
  }, []);

  useEffect(() => {
    const unsubscribe = apiClient.onUnauthorized(() => {
      clearWorkspaceData();
      setAuthNotice('登录凭证已失效或已在其他终端撤销，请重新登录');
      setAuthState('unauthenticated');
    });
    return unsubscribe;
  }, [clearWorkspaceData]);

  useEffect(() => {
    loadWorkspace().catch(() => {
      setAuthState('unauthenticated');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    document.documentElement.style.colorScheme = darkMode ? 'dark' : 'light';
  }, [darkMode]);

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return;
    const handleChange = (event: MediaQueryListEvent) => {
      try {
        const saved = localStorage.getItem('sf-theme');
        if (!saved) {
          setDarkMode(event.matches);
        }
      } catch {
        setDarkMode(event.matches);
      }
    };
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, []);

  const handleToggleDarkMode = useCallback(() => {
    setDarkMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('sf-theme', next ? 'dark' : 'light');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (authState !== 'authenticated') return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authState]);

  const handleLogout = async () => {
    try {
      await apiClient.logout();
    } finally {
      clearWorkspaceData();
      setAuthNotice(null);
      setAuthState('unauthenticated');
    }
  };

  // Persist the active dialogue session so returning to "对话与运行" restores it
  useEffect(() => {
    if (authState !== 'authenticated') return;
    const match = location.pathname.match(/^\/sessions\/([^/]+)/);
    if (!match?.[1]) return;
    const sid = decodeURIComponent(match[1]);
    const matched = sessions.find((s) => s.id === sid);
    const paramProject = searchParams.get('project');
    const resolvedProjectId =
      matched?.projectId ?? (paramProject && paramProject !== 'none' ? paramProject : null);
    saveLastSession(sid, resolvedProjectId);
  }, [authState, location.pathname, searchParams, sessions]);

  // Persist last visited System Management route so TopNav "系统管理" returns to it
  useEffect(() => {
    if (authState !== 'authenticated') return;
    if (!isSystemRoute(activeRoute)) return;
    saveLastSystemPath(`${location.pathname}${location.search}`);
  }, [authState, activeRoute, location.pathname, location.search]);

  const navigateToRoute = useCallback(
    (route: PrimaryNavRoute) => {
      if (route === 'projects') {
        const savedProject = loadLastProjectLocation();
        if (savedProject?.projectId) {
          const matched = projects.find((p) => p.id === savedProject.projectId);
          if (matched || !workspaceInitialized) {
            navigate(projectPath(savedProject.projectId, savedProject.tab));
            return;
          }
          clearLastProjectLocation(savedProject.projectId);
        }
        navigate(ROUTE_PATHS.projects);
        return;
      }
      if (route === 'dialogue') {
        // Priority 1: Pending human approval takes highest execution priority
        const pendingApproval = approvals.find((a) => a.status === 'pending' && a.sessionId);
        if (pendingApproval?.sessionId) {
          const matched = sessions.find((s) => s.id === pendingApproval.sessionId);
          navigate(sessionPath(pendingApproval.sessionId, matched?.projectId ?? null));
          return;
        }
        // Priority 2: Restore user's last visited active session from browser storage
        const saved = loadLastSession();
        if (saved?.sessionId) {
          const matched = sessions.find((s) => s.id === saved.sessionId);
          if (matched) {
            navigate(sessionPath(matched.id, matched.projectId ?? saved.projectId ?? null));
            return;
          }
          if (!workspaceInitialized) {
            navigate(sessionPath(saved.sessionId, saved.projectId ?? null));
            return;
          }
          clearLastSession(saved.sessionId);
        }
        // Priority 3: Any currently running/queued session
        const activeRunSession = sessions.find(
          (s) => s.status === 'running' || s.status === 'queued'
        );
        if (activeRunSession) {
          navigate(sessionPath(activeRunSession.id, activeRunSession.projectId ?? null));
          return;
        }
      }
      navigate(ROUTE_PATHS[route]);
    },
    [approvals, navigate, projects, sessions, workspaceInitialized]
  );

  const handleNavigateTopSection = useCallback(
    (section: 'dashboard' | 'dialogue' | 'projects' | 'system') => {
      if (section === 'system') {
        const savedSystemPath = loadLastSystemPath();
        navigate(savedSystemPath || ROUTE_PATHS['settings-providers']);
        return;
      }
      if (section === 'projects') {
        navigateToRoute('projects');
        return;
      }
      if (section === 'dialogue') {
        navigateToRoute('dialogue');
        return;
      }
      navigateToRoute('dashboard');
    },
    [navigate, navigateToRoute]
  );

  const handleOpenSessionById = useCallback(
    (sessionId: string) => {
      const matched = sessions.find((s) => s.id === sessionId);
      navigate(sessionPath(sessionId, matched?.projectId ?? null));
    },
    [navigate, sessions]
  );

  // Notify when background approvals arrive or background sessions finish
  useEffect(() => {
    if (authState !== 'authenticated' || !workspaceInitialized) {
      prevApprovalIdsRef.current = null;
      prevSessionStatusRef.current = null;
      return;
    }

    const currentPending = approvals.filter((a) => a.status === 'pending');
    const currentPendingIds = new Set(currentPending.map((a) => a.id));
    if (prevApprovalIdsRef.current === null) {
      prevApprovalIdsRef.current = currentPendingIds;
    } else {
      for (const ap of currentPending) {
        if (!prevApprovalIdsRef.current.has(ap.id)) {
          const matchedSession = sessions.find((s) => s.id === ap.sessionId);
          const isViewingSameSession =
            Boolean(ap.sessionId) && location.pathname.includes(ap.sessionId);
          notifyUser({
            tag: `sf-approval-${ap.id}`,
            title: '需要人工审批授权',
            body: matchedSession
              ? `「${matchedSession.title}」中 ${ap.toolName} 等待审批授权`
              : `${ap.toolName} 等待审批授权`,
            titlePrefix: '【待审批】',
            sessionId: ap.sessionId,
            isCurrentSessionVisible: isViewingSameSession,
            onOpenSession: handleOpenSessionById,
            onFallbackToast: addToast,
          });
        }
      }
      prevApprovalIdsRef.current = currentPendingIds;
    }

    const currentStatusMap = new Map<string, SessionItem['status']>();
    sessions.forEach((s) => currentStatusMap.set(s.id, s.status));
    if (prevSessionStatusRef.current === null) {
      prevSessionStatusRef.current = currentStatusMap;
    } else {
      for (const s of sessions) {
        const prevStatus = prevSessionStatusRef.current.get(s.id);
        const wasActive =
          prevStatus === 'running' ||
          prevStatus === 'queued' ||
          prevStatus === 'awaiting_approval';
        const isViewingSameSession = location.pathname.includes(s.id);
        if (wasActive && !isViewingSameSession) {
          if (s.status === 'success') {
            notifyUser({
              tag: `sf-session-done-${s.id}-${s.updatedAt}`,
              title: '后台响应已完成',
              body: `「${s.title}」已完成本轮分析与响应`,
              titlePrefix: '【已完成】',
              sessionId: s.id,
              isCurrentSessionVisible: false,
              onOpenSession: handleOpenSessionById,
              onFallbackToast: addToast,
            });
          } else if (s.status === 'failed') {
            notifyUser({
              tag: `sf-session-err-${s.id}-${s.updatedAt}`,
              title: '后台任务执行异常',
              body: `「${s.title}」执行中断或失败，点击查看详情`,
              titlePrefix: '【异常】',
              sessionId: s.id,
              isCurrentSessionVisible: false,
              onOpenSession: handleOpenSessionById,
              onFallbackToast: addToast,
              variant: 'error',
            });
          }
        }
      }
      prevSessionStatusRef.current = currentStatusMap;
    }
  }, [
    addToast,
    approvals,
    authState,
    handleOpenSessionById,
    location.pathname,
    sessions,
    workspaceInitialized,
  ]);

  const handleStartDialogueFromProject = (
    projectName: string,
    sessionId?: string,
    projectId?: string | null
  ) => {
    const matchedProj =
      (projectId ? projects.find((p) => p.id === projectId) : undefined) ||
      projects.find((p) => p.name === projectName);
    navigate(sessionPath(sessionId, matchedProj?.id ?? projectId ?? null));
  };

  const handleOpenProjectFromDashboard = (
    projectId: string,
    tab: 'vulns' | 'facts' | 'graph' | 'sessions' = 'vulns',
    vulnId?: string
  ) => {
    const extra = new URLSearchParams();
    if (vulnId) extra.set('vuln', vulnId);
    navigate(projectPath(projectId, tab, extra));
  };

  const runningCount = sessions.filter(
    (s) => s.status === 'running' || s.status === 'queued'
  ).length;
  const approvalCount = approvals.filter((a) => a.status === 'pending').length;
  const activeTaskText =
    approvalCount > 0
      ? `${approvalCount} 个操作等待人工审批`
      : runningCount > 0
      ? `${runningCount} 个任务运行中`
      : '服务正常 · 集群空闲';

  const filteredCmds = COMMAND_ITEMS.filter((item) => {
    const q = cmdQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q)
    );
  });

  if (authState === 'checking') {
    return (
      <div className="min-h-[100dvh] bg-[#f4f7fb] dark:bg-slate-950 flex flex-col items-center justify-center gap-3 text-slate-600 dark:text-slate-300">
        <Loader2 className="w-7 h-7 animate-spin text-brand-text" />
        <p className="text-[13px] font-medium">正在验证工作台登录会话...</p>
      </div>
    );
  }

  if (authState === 'unauthenticated') {
    return (
      <Suspense fallback={<ViewLoading fullScreen />}>
        <Routes>
          <Route
            path="/login"
            element={
              <>
                <AuthView onAuthenticated={loadWorkspace} initialMessage={authNotice} />
                <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 pointer-events-none">
                  {toasts.map((t) => (
                    <div
                      key={t.id}
                      className="pointer-events-auto px-4 py-3 rounded-xl bg-slate-900 text-white shadow-xl border border-slate-700 flex items-start gap-2.5 max-w-sm"
                    >
                      {t.variant === 'error' ? (
                        <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                      )}
                      <div className="text-[12px]">
                        <div className="font-semibold text-white">{t.title}</div>
                        <div className="text-slate-300 text-[11px] mt-0.5">{t.message}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            }
          />
          <Route path="*" element={<Navigate to={loginPathForCurrentLocation()} replace />} />
        </Routes>
      </Suspense>
    );
  }

  return (
    <Routes>
      <Route
        path="/login"
        element={
          <Navigate
            to={sanitizeReturnTo(searchParams.get('returnTo')) || ROUTE_PATHS.dashboard}
            replace
          />
        }
      />
      <Route
        path="*"
        element={
          <div className="min-h-[100dvh] bg-[#f4f7fb] dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors">
            <TopNav
        activeRoute={activeRoute}
        onNavigate={navigateToRoute}
        onNavigateSection={handleNavigateTopSection}
        onPrefetchRoute={prefetchRouteChunk}
        darkMode={darkMode}
        onToggleDarkMode={handleToggleDarkMode}
        activeTaskText={activeTaskText}
        onOpenCommandPalette={() => {
          setCmdQuery('');
          setCmdOpen(true);
        }}
        identity={identity}
        approvals={approvals}
        onOpenSessionById={handleOpenSessionById}
        onLogout={handleLogout}
      />

      <div className={identity?.impersonation?.active ? 'pt-[104px]' : 'pt-16'}>
        <Suspense
          fallback={
            activeRoute === 'dialogue' ? (
              <DialoguePageSkeleton />
            ) : activeRoute === 'projects' ? (
              <ProjectsPageSkeleton />
            ) : (
              <PageContentSkeleton />
            )
          }
        >
          <Routes>
              <Route
                path="/"
                element={
                  <DashboardView
            identity={identity}
            stats={stats}
            platformHealth={platformHealth}
            usageSummary={usageSummary}
            auditLogs={auditLogs}
            auditForbidden={auditForbidden}
            projects={projects}
            vulns={overviewKnowledge.findings}
            facts={overviewKnowledge.facts}
            factEdges={overviewKnowledge.edges}
            knowledgeSummary={overviewKnowledge.summary}
            sessions={sessions}
            providers={providers}
            initializing={!workspaceInitialized}
            loading={workspaceLoading}
            onRefresh={loadWorkspace}
            onNavigate={navigateToRoute}
            onOpenSession={(session) =>
              handleStartDialogueFromProject(session.project, session.id, session.projectId)
            }
            onOpenProject={handleOpenProjectFromDashboard}
                  />
                }
              />
              <Route path="/dashboard" element={<Navigate to="/" replace />} />
              <Route
                path="/sessions/:sessionId?"
                element={
                  <DialogueView
            identity={identity}
            projects={projects}
            onUpdateProjects={setProjects}
            sessions={sessions}
            onUpdateSessions={setSessions}
            onRefreshSessions={refreshSessionsAndApprovals}
            onRefreshKnowledge={refreshProjectsAndKnowledge}
            onLoadProjectKnowledge={loadProjectKnowledge}
            approvals={approvals}
            providers={providers}
            agents={resources.agents}
            skills={resources.skills}
            facts={projectFacts}
            vulns={projectVulns}
            onToast={addToast}
            onNavigateToSettings={() => navigateToRoute('settings-providers')}
            onOpenProject={(projectId) => handleOpenProjectFromDashboard(projectId, 'vulns')}
                  />
                }
              />
              <Route
                path="/projects/:projectId?/:tab?/:itemId?"
                element={
                  <ProjectsSplitView
                    identity={identity}
                    projects={projects}
                    onUpdateProjects={setProjects}
                    facts={projectFacts}
                    onUpdateFacts={setProjectFacts}
                    factEdges={factEdges}
                    onUpdateFactEdges={setFactEdges}
                    vulns={projectVulns}
                    onUpdateVulns={setProjectVulns}
                    sessions={sessions}
                    onUpdateSessions={setSessions}
                    onRefreshSessions={refreshSessionsAndApprovals}
                    approvals={approvals}
                    providers={providers}
                    agents={resources.agents}
                    skills={resources.skills}
                    onNavigateToSettings={() => navigateToRoute('settings-providers')}
                    onRefreshAll={refreshProjectsAndKnowledge}
                    onLoadProjectKnowledge={loadProjectKnowledge}
                    onStartDialogue={(projectName, sessionId, projectId) =>
                      handleStartDialogueFromProject(projectName, sessionId, projectId)
                    }
                    onToast={addToast}
                  />
                }
              />
              <Route path="/projects-split/*" element={<Navigate to="/projects" replace />} />
              <Route path="/reports/*" element={<Navigate to="/projects" replace />} />
              <Route
                element={
                  <SystemLayout
                    activeRoute={activeRoute}
                    onNavigate={navigateToRoute}
                    identity={identity}
                  />
                }
              >
                <Route
                  path="/settings/usage"
                  element={
                    <FinOpsUsageView
                      identity={identity}
                      activeRoute={activeRoute}
                      onNavigate={navigateToRoute}
                      onToast={addToast}
                    />
                  }
                />
                <Route
                  path="/settings/providers"
                  element={
                    <ProvidersSettingsView
                      identity={identity}
                      activeRoute={activeRoute}
                      onNavigate={navigateToRoute}
                      providers={providers}
                      initializing={!workspaceInitialized}
                      onRefreshProviders={refreshProviders}
                      onToast={addToast}
                    />
                  }
                />
                <Route
                  path="/settings/platform"
                  element={
                    searchParams.get('tab') === 'audit' ? (
                      <LegacyAuditRedirect />
                    ) : (
                      <Navigate to={ROUTE_PATHS['settings-runtime']} replace />
                    )
                  }
                />
                <Route
                  path="/settings/runtime"
                  element={
                    <RuntimeSettingsView
                      identity={identity}
                      activeRoute={activeRoute}
                      onNavigate={navigateToRoute}
                      onToast={addToast}
                    />
                  }
                />
                <Route
                  path="/settings/project-templates"
                  element={
                    <ProjectTemplatesSettingsView
                      identity={identity}
                      activeRoute={activeRoute}
                      onNavigate={navigateToRoute}
                      onToast={addToast}
                    />
                  }
                />
                <Route
                  path="/settings/audit"
                  element={
                    <AuditLogsView
                      identity={identity}
                      activeRoute={activeRoute}
                      onNavigate={navigateToRoute}
                      onToast={addToast}
                    />
                  }
                />
                <Route
                  path="/settings/debug"
                  element={
                    <AgentDebugView
                      identity={identity}
                      activeRoute={activeRoute}
                      onNavigate={navigateToRoute}
                      projects={projects}
                      onToast={addToast}
                    />
                  }
                />
                <Route
                  path="/settings/permissions"
                  element={
                    <PermissionsView
                      identity={identity}
                      activeRoute={activeRoute}
                      onNavigate={navigateToRoute}
                      onToast={addToast}
                    />
                  }
                />
                <Route
                  path="/settings/archived-sessions"
                  element={
                    <ArchivedSessionsView
                      identity={identity}
                      activeRoute={activeRoute}
                      onNavigate={navigateToRoute}
                      projects={projects}
                      onRefreshSessions={refreshSessionsAndApprovals}
                      onOpenDialogue={(projectName, sessionId, projectId) =>
                        handleStartDialogueFromProject(projectName, sessionId, projectId)
                      }
                      onToast={addToast}
                    />
                  }
                />
                <Route
                  path={ROUTE_PATHS['report-templates']}
                  element={
                    <ReportTemplatesView
                      identity={identity}
                      activeRoute={activeRoute}
                      onNavigate={navigateToRoute}
                      providers={providers}
                      onToast={addToast}
                    />
                  }
                />
                {[
                  ROUTE_PATHS['settings-storage'],
                  ROUTE_PATHS.mcp,
                  ROUTE_PATHS.skills,
                  ROUTE_PATHS.agents,
                  ROUTE_PATHS.tools,
                ].map((path) => (
                  <Route
                    key={path}
                    path={path}
                    element={
                      <WorkspaceModulesView
                        key={path}
                        identity={identity}
                        activeRoute={activeRoute}
                        onNavigate={navigateToRoute}
                        projects={projects}
                        onRefreshResources={refreshResources}
                        onToast={addToast}
                      />
                    }
                  />
                ))}
              </Route>
              <Route path="*" element={<Navigate to={ROUTE_PATHS.dashboard} replace />} />
          </Routes>
        </Suspense>
      </div>

      {/* Global Command Palette (Cmd+K) */}
      <Modal
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        alignTop
        showHeader={false}
        size="lg"
        ariaLabel="快速搜索工作台页面"
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-100 dark:border-slate-800">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            autoFocus
            type="text"
            value={cmdQuery}
            onChange={(e) => setCmdQuery(e.target.value)}
            placeholder="搜索工作台页面、项目管理、能力中心或系统治理..."
            className="flex-1 bg-transparent text-[13px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setCmdOpen(false)}
            aria-label="关闭快速搜索"
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-2 max-h-80 overflow-y-auto space-y-1">
          {filteredCmds.map((item) => (
            <button
              key={item.route}
              type="button"
              onMouseEnter={() => prefetchRouteChunk(item.route)}
              onClick={() => {
                navigateToRoute(item.route);
                setCmdOpen(false);
              }}
              className={`w-full flex items-start gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer ${
                activeRoute === item.route
                  ? 'bg-sky-50 dark:bg-sky-950/60'
                  : 'hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <span className="mt-0.5 shrink-0">{item.icon}</span>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-slate-900 dark:text-white">
                  {item.title}
                </div>
                <div className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {item.subtitle}
                </div>
              </div>
            </button>
          ))}
          {filteredCmds.length === 0 && (
            <div className="py-8 text-center text-[12px] text-slate-400">
              没有匹配的功能模块
            </div>
          )}
        </div>
      </Modal>

      {/* Toast Stack */}
      <div className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto px-4 py-3 rounded-xl bg-slate-900 text-white shadow-xl border border-slate-700 flex items-start gap-2.5 max-w-sm"
          >
            {t.variant === 'error' ? (
              <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            )}
            <div className="text-[12px]">
              <div className="font-semibold text-white">{t.title}</div>
              <div className="text-slate-300 text-[11px] mt-0.5">{t.message}</div>
            </div>
          </div>
        ))}
      </div>
          </div>
        }
      />
    </Routes>
  );
}
