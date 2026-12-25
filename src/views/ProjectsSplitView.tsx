import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Archive,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  MessageSquare,
  Network,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  RotateCcw,
  Save,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { apiClient, ApiError } from '../lib/api-client';
import { runOptimistic } from '../lib/optimistic';
import { copyToClipboard } from '../lib/clipboard';
import {
  normalizeProjectTab,
  projectFindingPath,
  projectPath,
  projectReportPath,
  saveLastProjectLocation,
  type ProjectTabKey,
} from '../lib/navigation';
import { ProjectReportsTab } from '../components/reports/ProjectReportsTab';
import { ReportWorkbenchView } from '../components/reports/ReportWorkbenchView';
import { ProjectBroadcastTab } from '../components/projects/ProjectBroadcastTab';
import { type WorkerBatchViewData } from '../components/dialogue/WorkerConversationPanel';
import { DialogueView } from './DialogueView';
import {
  FindingDetailContent,
  FindingDetailDrawer,
} from '../components/projects/FindingDetailDrawer';
import { ProjectIntelligenceTab } from '../components/projects/ProjectIntelligenceTab';
import {
  ApiApproval,
  ApiMemberDirectoryItem,
  ApiProjectFile,
  ApiResource,
  CurrentIdentity,
  formatLocalDateTime,
  formatRelativeTime,
  hasPermission,
} from '../types/api';
import {
  FactEdgeType,
  LlmProviderConfig,
  ProjectFactEdgeItem,
  ProjectFactItem,
  ProjectRecord,
  ProjectVisibility,
  ProjectVulnerabilityItem,
  SessionItem,
  ToastMessage,
  VulnerabilitySeverity,
  VulnerabilityStatus,
} from '../types/sentinelforge';
import { createUuid } from '../lib/uuid';
import {
  FACT_CATEGORY_META,
  FACT_CONFIDENCE_META,
  VULN_SEVERITY_META,
  VULN_STATUS_META,
} from '../utils/projectMeta';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { ProjectGraphCanvas } from '../components/ProjectGraphCanvas';
import { ProjectFormModal } from '../components/ProjectFormModal';
import { ProjectExportModal } from '../components/ProjectExportModal';
import { ConfirmModal, Modal } from '../components/ui/Modal';
import {
  buildVulnerabilityMarkdown,
  downloadVulnerabilityJson,
  downloadVulnerabilityMarkdown,
} from '../utils/exportFinding';
import {
  extractHostFromFact,
  extractHostFromVuln,
  parseTargetListInput,
} from '../utils/projectTargets';

export interface ProjectsSplitViewProps {
  identity: CurrentIdentity | null;
  projects: ProjectRecord[];
  onUpdateProjects: React.Dispatch<React.SetStateAction<ProjectRecord[]>>;
  facts: ProjectFactItem[];
  onUpdateFacts: React.Dispatch<React.SetStateAction<ProjectFactItem[]>>;
  factEdges: ProjectFactEdgeItem[];
  onUpdateFactEdges: React.Dispatch<React.SetStateAction<ProjectFactEdgeItem[]>>;
  vulns: ProjectVulnerabilityItem[];
  onUpdateVulns: React.Dispatch<React.SetStateAction<ProjectVulnerabilityItem[]>>;
  sessions: SessionItem[];
  onUpdateSessions?: React.Dispatch<React.SetStateAction<SessionItem[]>>;
  onRefreshSessions?: () => Promise<void>;
  approvals?: ApiApproval[];
  providers?: LlmProviderConfig[];
  agents?: ApiResource[];
  skills?: ApiResource[];
  onNavigateToSettings?: () => void;
  onRefreshAll: () => Promise<void>;
  onLoadProjectKnowledge: (projectId: string) => Promise<void>;
  onStartDialogue: (projectName: string, sessionId?: string, projectId?: string | null) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

type SplitTab =
  | 'sessions'
  | 'broadcast'
  | 'vulns'
  | 'graph'
  | 'intelligence'
  | 'files'
  | 'reports';

const SEVERITY_ORDER: Record<VulnerabilitySeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const SEVERITY_DOT: Record<VulnerabilitySeverity, string> = {
  critical: 'bg-rose-600',
  high: 'bg-orange-500',
  medium: 'bg-amber-500',
  low: 'bg-sky-500',
  info: 'bg-slate-400',
};

const SEVERITY_TEXT: Record<VulnerabilitySeverity, string> = {
  critical: 'text-rose-700 dark:text-rose-400',
  high: 'text-orange-700 dark:text-orange-400',
  medium: 'text-amber-700 dark:text-amber-400',
  low: 'text-sky-700 dark:text-sky-400',
  info: 'text-slate-500 dark:text-slate-400',
};

const SEVERITY_TINY: Record<VulnerabilitySeverity, string> = {
  critical: '危',
  high: '高',
  medium: '中',
  low: '低',
  info: '信',
};

function formatFileSize(size: number): string {
  if (!Number.isFinite(size) || size < 1024) return `${Math.max(0, size)} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const ProjectsSplitView: React.FC<ProjectsSplitViewProps> = ({
  identity,
  projects,
  onUpdateProjects,
  facts,
  onUpdateFacts,
  factEdges,
  onUpdateFactEdges,
  vulns,
  onUpdateVulns,
  sessions,
  onUpdateSessions,
  onRefreshSessions,
  approvals = [],
  providers = [],
  agents = [],
  skills = [],
  onNavigateToSettings,
  onRefreshAll,
  onLoadProjectKnowledge,
  onStartDialogue,
  onToast,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    projectId: projectIdParam,
    tab: tabParam,
    itemId: itemIdParam,
  } = useParams<{
    projectId?: string;
    tab?: string;
    itemId?: string;
  }>();
  const [searchParams] = useSearchParams();
  const resolvedUrlTab = normalizeProjectTab(tabParam || searchParams.get('tab'));
  const activeFindingId = resolvedUrlTab === 'vulns' && itemIdParam ? itemIdParam : null;
  const activeReportId = resolvedUrlTab === 'reports' && itemIdParam ? itemIdParam : null;
  const routeInitialReportPrompt =
    (location.state as { initialPrompt?: string } | null)?.initialPrompt ?? null;
  const canWriteProject = hasPermission(identity, 'projects:write');
  const canWriteFindings = hasPermission(identity, 'findings:write');
  const canExportReport = hasPermission(identity, 'reports:export');

  // Left sidebar state
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<'all' | 'mine' | 'private'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(projectIdParam ?? null);
  const [loadedKnowledgeIds, setLoadedKnowledgeIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!selectedId) return;
    let alive = true;
    void onLoadProjectKnowledge(selectedId)
      .then(() => {
        if (!alive) return;
        setLoadedKnowledgeIds((prev) => {
          if (prev.has(selectedId)) return prev;
          const next = new Set(prev);
          next.add(selectedId);
          return next;
        });
      })
      .catch((error) =>
        onToast({
          title: '项目知识加载失败',
          message: error instanceof Error ? error.message : '请重试',
          variant: 'error',
        }),
      );
    return () => {
      alive = false;
    };
  }, [selectedId, onLoadProjectKnowledge, onToast]);

  const REPORT_KEEP_SIDEBAR_KEY = 'sd_report_keep_project_sidebar_open';
  const readReportKeepSidebarOpen = () => {
    try {
      return window.localStorage.getItem(REPORT_KEEP_SIDEBAR_KEY) === '1';
    } catch {
      return false;
    }
  };
  const writeReportKeepSidebarOpen = (keepOpen: boolean) => {
    try {
      window.localStorage.setItem(REPORT_KEEP_SIDEBAR_KEY, keepOpen ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  };

  const [mobileProjectsOpen, setMobileProjectsOpen] = useState(false);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState<boolean>(
    () => Boolean(activeReportId) && !readReportKeepSidebarOpen(),
  );
  const prevReportModeRef = useRef<boolean>(Boolean(activeReportId));

  // Right workspace state
  const [activeTab, setActiveTab] = useState<SplitTab>(resolvedUrlTab as SplitTab);
  const [embeddedSessionId, setEmbeddedSessionId] = useState<string | null>(null);
  const [embeddedNewChatMode, setEmbeddedNewChatMode] = useState(false);
  const [embeddedWorkers, setEmbeddedWorkers] = useState<WorkerBatchViewData[]>([]);
  const [embeddedOpenWorkerReq, setEmbeddedOpenWorkerReq] = useState<{
    batchId: string;
    workerId?: string;
    nonce: number;
  } | null>(null);
  const [compactSessionsOpen, setCompactSessionsOpen] = useState(false);

  useEffect(() => {
    const inReport = Boolean(activeReportId);
    if (prevReportModeRef.current !== inReport) {
      prevReportModeRef.current = inReport;
      // Only auto-collapse outer project list sidebar when entering Report Workbench,
      // unless the user previously expanded it manually in Report Workbench.
      setDesktopSidebarCollapsed(inReport ? !readReportKeepSidebarOpen() : false);
    }
  }, [activeReportId]);

  useEffect(() => {
    setMobileProjectsOpen(false);
    setEmbeddedNewChatMode(false);
    setEmbeddedWorkers([]);
    setEmbeddedOpenWorkerReq(null);
    setCompactSessionsOpen(false);
  }, [selectedId]);
  const [drawerFinding, setDrawerFinding] = useState<ProjectVulnerabilityItem | null>(null);
  const [vulnSearch, setVulnSearch] = useState('');
  const [vulnStatusFilter, setVulnStatusFilter] = useState<'pending' | 'all' | 'fixed'>('pending');
  const [vulnSeverityFilter, setVulnSeverityFilter] = useState<VulnerabilitySeverity | null>(null);
  const [vulnHostFilter, setVulnHostFilter] = useState<string | null>(null);
  const [factSearch, setFactSearch] = useState('');
  const [factHostFilter, setFactHostFilter] = useState<string | null>(null);
  const [fileSearch, setFileSearch] = useState('');
  const [exportModalOpen, setExportModalOpen] = useState(false);

  // Detail modals
  const [activeVuln, setActiveVuln] = useState<ProjectVulnerabilityItem | null>(null);
  const [updatingVulnStatus, setUpdatingVulnStatus] = useState(false);
  const [activeFact, setActiveFact] = useState<ProjectFactItem | null>(null);

  // Create project modal
  const [createOpen, setCreateOpen] = useState(false);
  const [editProjectOpen, setEditProjectOpen] = useState(false);
  const [overviewRefreshKey, setOverviewRefreshKey] = useState(0);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [deleteProjectConfirmOpen, setDeleteProjectConfirmOpen] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);
  const [pendingDeleteFile, setPendingDeleteFile] = useState<ApiProjectFile | null>(null);

  // Settings inline draft
  const [draftName, setDraftName] = useState('');
  const [draftTargets, setDraftTargets] = useState<string[]>([]);
  const [draftTargetInput, setDraftTargetInput] = useState('');
  const [draftVisibility, setDraftVisibility] = useState<ProjectVisibility>('workspace');
  const [draftMemberIds, setDraftMemberIds] = useState<string[]>([]);
  const [memberDirectory, setMemberDirectory] = useState<ApiMemberDirectoryItem[]>([]);
  const [draftGoal, setDraftGoal] = useState('');
  const [draftConstraints, setDraftConstraints] = useState('');
  const [draftRemark, setDraftRemark] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  // Project files & report count state
  const [projectFiles, setProjectFiles] = useState<ApiProjectFile[]>([]);
  const [projectReportCount, setProjectReportCount] = useState<number>(0);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);

  useEffect(() => {
    if (projectIdParam) setSelectedId(projectIdParam);
  }, [projectIdParam]);

  useEffect(() => {
    const nextTab = normalizeProjectTab(tabParam || searchParams.get('tab')) as SplitTab;
    setActiveTab(nextTab);
  }, [tabParam, searchParams]);

  // Canonicalize legacy ?tab= or bare /projects/:id URLs and remember last visited project+tab
  useEffect(() => {
    if (!selectedId) return;
    if (!projects.some((p) => p.id === selectedId)) return;
    saveLastProjectLocation(selectedId, activeTab as ProjectTabKey);
    if (!itemIdParam && (!projectIdParam || !tabParam || searchParams.has('tab'))) {
      const canonicalTab = normalizeProjectTab(tabParam || searchParams.get('tab'));
      navigate(projectPath(projectIdParam || selectedId, canonicalTab, searchParams), { replace: true });
    }
  }, [selectedId, activeTab, projectIdParam, tabParam, itemIdParam, searchParams, projects, navigate]);

  const activeProjectsCount = useMemo(
    () => projects.filter((p) => !p.archived).length,
    [projects]
  );
  const archivedProjectsCount = useMemo(
    () => projects.filter((p) => p.archived).length,
    [projects]
  );

  const filteredProjects = useMemo(() => {
    const q = sidebarSearch.trim().toLowerCase();
    const myId = identity?.user.id;
    return projects
      .filter((p) => Boolean(p.archived) === showArchived)
      .filter((p) => {
        if (scopeFilter === 'mine') return Boolean(myId && p.createdBy === myId);
        if (scopeFilter === 'private') return (p.visibility || 'workspace') === 'private';
        return true;
      })
      .filter((p) => {
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          (p.endpoint || '').toLowerCase().includes(q) ||
          (p.remark || '').toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) =>
          new Date(b.updatedAt || b.createdAt || 0).getTime() -
          new Date(a.updatedAt || a.createdAt || 0).getTime()
      );
  }, [projects, showArchived, scopeFilter, sidebarSearch, identity?.user.id]);

  // Auto-select first project in current filter if none selected
  useEffect(() => {
    if (selectedId && projects.some((p) => p.id === selectedId)) return;
    const first = filteredProjects[0] || projects[0] || null;
    if (first) setSelectedId(first.id);
  }, [selectedId, filteredProjects, projects]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedId) || null,
    [projects, selectedId]
  );

  const selectProject = (project: ProjectRecord) => {
    setSelectedId(project.id);
    setVulnSeverityFilter(null);
    setVulnHostFilter(null);
    setFactHostFilter(null);
    setExportModalOpen(false);
    saveLastProjectLocation(project.id, activeTab as ProjectTabKey);
    navigate(projectPath(project.id, activeTab as ProjectTabKey));
  };

  const selectTab = (tab: SplitTab) => {
    setActiveTab(tab);
    if (selectedProject) {
      saveLastProjectLocation(selectedProject.id, tab as ProjectTabKey);
      navigate(projectPath(selectedProject.id, tab as ProjectTabKey));
    }
  };

  // Sync settings draft & fetch project files / report count when selectedProject changes
  useEffect(() => {
    if (!selectedProject) {
      setProjectFiles([]);
      setProjectReportCount(0);
      return;
    }
    setDraftName(selectedProject.name);
    setDraftTargets(
      Array.from(
        new Set(
          [
            ...(selectedProject.allowedTargets || []),
            ...(selectedProject.endpoint ? [selectedProject.endpoint] : []),
          ]
            .map((item) => item.trim())
            .filter(Boolean)
        )
      )
    );
    setDraftTargetInput('');
    setDraftVisibility(selectedProject.visibility || 'workspace');
    setDraftMemberIds(selectedProject.memberIds || []);
    setDraftGoal(selectedProject.goal || '');
    setDraftConstraints(selectedProject.constraints || '');
    setDraftRemark(selectedProject.remark || '');

    let alive = true;
    setLoadingFiles(true);
    setProjectReportCount(0);
    void apiClient
      .get<{ data: ApiProjectFile[] }>(
        `/api/v1/projects/${encodeURIComponent(selectedProject.id)}/files`
      )
      .then((res) => {
        if (alive) setProjectFiles(res.data || []);
      })
      .catch(() => {
        if (alive) setProjectFiles([]);
      })
      .finally(() => {
        if (alive) setLoadingFiles(false);
      });
    void apiClient
      .get<{ data: { id: string }[] }>(
        `/api/v1/reports?projectId=${encodeURIComponent(selectedProject.id)}`
      )
      .then((res) => {
        if (alive) setProjectReportCount((res.data || []).length);
      })
      .catch(() => {
        if (alive) setProjectReportCount(0);
      });
    return () => {
      alive = false;
    };
  }, [selectedProject?.id]);

  // Per-project counts map for left sidebar:
  // Use live in-memory records for projects whose knowledge has been loaded,
  // and fall back to server-aggregated counts from /api/v1/projects for unloaded projects.
  const sidebarMetrics = useMemo(() => {
    const map = new Map<
      string,
      { vulns: number; highCrit: number; facts: number; sessions: number }
    >();
    const hasLiveData = new Set<string>(loadedKnowledgeIds);
    vulns.forEach((v) => hasLiveData.add(v.project_id));
    facts.forEach((f) => hasLiveData.add(f.project_id));

    projects.forEach((p) => {
      const useLive = hasLiveData.has(p.id);
      map.set(p.id, {
        vulns: useLive ? 0 : (p.findingsCount ?? 0),
        highCrit: useLive ? 0 : (p.highCritFindingsCount ?? 0),
        facts: useLive ? 0 : (p.factsCount ?? 0),
        sessions: sessions.length > 0 ? 0 : (p.sessionsCount ?? 0),
      });
    });
    vulns.forEach((v) => {
      if (!hasLiveData.has(v.project_id)) return;
      const m = map.get(v.project_id);
      if (!m) return;
      m.vulns += 1;
      if (
        (v.severity === 'critical' || v.severity === 'high') &&
        (v.status === 'open' || v.status === 'confirmed')
      ) {
        m.highCrit += 1;
      }
    });
    facts.forEach((f) => {
      if (f.status !== 'active' || !hasLiveData.has(f.project_id)) return;
      const m = map.get(f.project_id);
      if (m) m.facts += 1;
    });
    if (sessions.length > 0) {
      sessions.forEach((s) => {
        if (!s.projectId) return;
        const m = map.get(s.projectId);
        if (m) m.sessions += 1;
      });
    }
    return map;
  }, [projects, vulns, facts, sessions, loadedKnowledgeIds]);

  const projectVulns = useMemo(
    () =>
      selectedProject ? vulns.filter((v) => v.project_id === selectedProject.id) : [],
    [vulns, selectedProject]
  );

  const projectFacts = useMemo(
    () =>
      selectedProject
        ? facts.filter((f) => f.project_id === selectedProject.id && f.status === 'active')
        : [],
    [facts, selectedProject]
  );

  const projectEdges = useMemo(
    () => (selectedProject ? factEdges.filter((e) => e.project_id === selectedProject.id) : []),
    [factEdges, selectedProject]
  );

  const handleAddEdge = (payload: {
    source_fact_key: string;
    target_fact_key: string;
    edge_type: FactEdgeType;
    description?: string;
  }): { ok: boolean; error?: string } => {
    if (!selectedProject || !canWriteFindings) {
      return { ok: false, error: '当前账号缺少知识图谱编辑权限' };
    }
    if (payload.source_fact_key === payload.target_fact_key) {
      return { ok: false, error: '不能将事实关联到自身' };
    }
    const created: ProjectFactEdgeItem = {
      id: createUuid(),
      project_id: selectedProject.id,
      source_fact_key: payload.source_fact_key,
      target_fact_key: payload.target_fact_key,
      edge_type: payload.edge_type,
      description: payload.description?.trim() || '',
      created_at: new Date().toISOString(),
    };
    onUpdateFactEdges((prev) => [...prev, created]);
    void apiClient
      .post(`/api/v1/projects/${encodeURIComponent(selectedProject.id)}/knowledge`, {
        edges: [
          {
            id: created.id,
            sourceFactKey: created.source_fact_key,
            targetFactKey: created.target_fact_key,
            edgeType: created.edge_type,
            description: created.description || '',
          },
        ],
      })
      .catch((err) => {
        onToast({
          title: '保存关系失败',
          message: err instanceof ApiError ? err.message : '操作失败',
          variant: 'error',
        });
        void onRefreshAll();
      });
    return { ok: true };
  };

  const handleUpdateEdge = (
    edgeId: string,
    patch: { edge_type: FactEdgeType; description?: string }
  ): { ok: boolean; error?: string } => {
    if (!selectedProject || !canWriteFindings) {
      return { ok: false, error: '当前账号缺少知识图谱编辑权限' };
    }
    const target = projectEdges.find((e) => e.id === edgeId);
    if (!target) return { ok: false, error: '关系不存在' };
    const updated: ProjectFactEdgeItem = {
      ...target,
      edge_type: patch.edge_type,
      description: patch.description?.trim() || '',
    };
    onUpdateFactEdges((prev) => prev.map((e) => (e.id === edgeId ? updated : e)));
    void apiClient
      .post(`/api/v1/projects/${encodeURIComponent(selectedProject.id)}/knowledge`, {
        edges: [
          {
            id: updated.id,
            sourceFactKey: updated.source_fact_key,
            targetFactKey: updated.target_fact_key,
            edgeType: updated.edge_type,
            description: updated.description || '',
          },
        ],
      })
      .catch(() => void onRefreshAll());
    return { ok: true };
  };

  const handleDeleteEdge = (edgeId: string) => {
    if (!selectedProject || !canWriteFindings) return;
    onUpdateFactEdges((prev) => prev.filter((e) => e.id !== edgeId));
    void apiClient
      .post(`/api/v1/projects/${encodeURIComponent(selectedProject.id)}/knowledge`, {
        deletedEdges: [edgeId],
      })
      .catch(() => void onRefreshAll());
  };

  const handleUnlinkVulnFromFact = (factId: string) => {
    if (!selectedProject || !canWriteFindings) return;
    const target = projectFacts.find((f) => f.id === factId);
    if (!target) return;
    const updated: ProjectFactItem = { ...target, related_vulnerability_id: null };
    onUpdateFacts((prev) => prev.map((f) => (f.id === factId ? updated : f)));
    void apiClient
      .post(`/api/v1/projects/${encodeURIComponent(selectedProject.id)}/knowledge`, {
        facts: [
          {
            id: updated.id,
            factKey: updated.fact_key,
            category: updated.category,
            summary: updated.summary,
            body: updated.body,
            confidence: updated.confidence,
            status: updated.status,
            pinned: updated.pinned,
            relatedVulnerabilityId: null,
          },
        ],
      })
      .catch(() => void onRefreshAll());
  };

  const projectSessions = useMemo(
    () =>
      selectedProject
        ? sessions.filter((s) => s.projectId === selectedProject.id && !s.archived)
        : [],
    [sessions, selectedProject]
  );

  const severityCounts = useMemo(() => {
    const order: VulnerabilitySeverity[] = ['critical', 'high', 'medium', 'low', 'info'];
    return order
      .map((sev) => ({
        severity: sev,
        count: projectVulns.filter((v) => v.severity === sev).length,
      }))
      .filter((x) => x.count > 0);
  }, [projectVulns]);

  const vulnHostCounts = useMemo(() => {
    const counts = new Map<string, number>();
    projectVulns.forEach((v) => {
      const host = extractHostFromVuln(v);
      if (host) counts.set(host, (counts.get(host) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([host, count]) => ({ host, count }))
      .sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
  }, [projectVulns]);

  const knownProjectHosts = useMemo(
    () => vulnHostCounts.map((item) => item.host),
    [vulnHostCounts]
  );

  const factHostCounts = useMemo(() => {
    const counts = new Map<string, number>();
    projectFacts.forEach((f) => {
      const host = extractHostFromFact(f, knownProjectHosts);
      if (host) counts.set(host, (counts.get(host) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([host, count]) => ({ host, count }))
      .sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
  }, [projectFacts, knownProjectHosts]);

  const filteredVulns = useMemo(() => {
    const q = vulnSearch.trim().toLowerCase();
    return [...projectVulns]
      .filter((v) => {
        if (vulnStatusFilter === 'pending' && v.status !== 'open' && v.status !== 'confirmed') {
          return false;
        }
        if (vulnStatusFilter === 'fixed' && v.status !== 'fixed') return false;
        if (vulnSeverityFilter && v.severity !== vulnSeverityFilter) return false;
        if (vulnHostFilter && extractHostFromVuln(v) !== vulnHostFilter) return false;
        if (!q) return true;
        return (
          v.title.toLowerCase().includes(q) ||
          (v.target || '').toLowerCase().includes(q) ||
          (v.type || '').toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) =>
          SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
          new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
      );
  }, [projectVulns, vulnSearch, vulnStatusFilter, vulnSeverityFilter, vulnHostFilter]);

  const filteredFacts = useMemo(() => {
    const q = factSearch.trim().toLowerCase();
    return projectFacts.filter((f) => {
      if (factHostFilter && extractHostFromFact(f, knownProjectHosts) !== factHostFilter) {
        return false;
      }
      if (!q) return true;
      return f.summary.toLowerCase().includes(q) || f.body.toLowerCase().includes(q);
    });
  }, [projectFacts, factSearch, factHostFilter, knownProjectHosts]);

  const filteredFiles = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    if (!q) return projectFiles;
    return projectFiles.filter((f) => f.filename.toLowerCase().includes(q));
  }, [projectFiles, fileSearch]);

  // Actions
  const handleProjectCreated = async (created: ProjectRecord) => {
    await onRefreshAll();
    setShowArchived(false);
    setSelectedId(created.id);
    navigate(`/projects/${encodeURIComponent(created.id)}`, { replace: true });
    onToast({ title: '项目已创建', message: `已创建项目「${created.name}」。` });
  };

  const commitDraftTargetInput = () => {
    const parsed = parseTargetListInput(draftTargetInput);
    if (parsed.length === 0) return;
    setDraftTargets((prev) => Array.from(new Set([...prev, ...parsed])));
    setDraftTargetInput('');
  };

  const canManageSelectedVisibility = useMemo(() => {
    if (!selectedProject || !canWriteProject) return false;
    const isAdmin =
      identity?.user.roleId === 'admin' || hasPermission(identity, 'members:manage');
    return !selectedProject.createdBy || selectedProject.createdBy === identity?.user.id || isAdmin;
  }, [selectedProject, canWriteProject, identity]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject || !canWriteProject || savingSettings) return;
    const pendingTargets = parseTargetListInput(draftTargetInput);
    const finalTargets = Array.from(new Set([...draftTargets, ...pendingTargets]));
    const primaryEndpoint = finalTargets[0] || '';
    setSavingSettings(true);
    try {
      await apiClient.patch(`/api/v1/projects/${encodeURIComponent(selectedProject.id)}`, {
        name: draftName.trim() || selectedProject.name,
        endpoint: primaryEndpoint,
        allowedTargets: finalTargets,
        goal: draftGoal.trim(),
        constraints: draftConstraints.trim(),
        remark: draftRemark.trim(),
        ...(canManageSelectedVisibility
          ? {
              visibility: draftVisibility,
              memberIds: draftVisibility === 'shared' ? draftMemberIds : [],
            }
          : {}),
      });
      setDraftTargets(finalTargets);
      setDraftTargetInput('');
      onUpdateProjects((prev) =>
        prev.map((p) =>
          p.id === selectedProject.id
            ? {
                ...p,
                name: draftName.trim() || p.name,
                endpoint: primaryEndpoint,
                allowedTargets: finalTargets,
                ...(canManageSelectedVisibility
                  ? {
                      visibility: draftVisibility,
                      memberIds: draftVisibility === 'shared' ? draftMemberIds : [],
                    }
                  : {}),
                goal: draftGoal.trim(),
                constraints: draftConstraints.trim(),
                remark: draftRemark.trim(),
              }
            : p
        )
      );
      onToast({ title: '项目设置已保存', message: '基础信息、可见范围与关联目标已更新。' });
    } catch (err) {
      onToast({
        title: '保存失败',
        message: err instanceof ApiError ? err.message : '无法更新项目设置',
        variant: 'error',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleArchive = async () => {
    if (!selectedProject || !canWriteProject) return;
    const targetProject = selectedProject;
    const prevArchived = Boolean(targetProject.archived);
    const nextArchived = !prevArchived;
    await runOptimistic({
      snapshot: () => prevArchived,
      apply: () => {
        onUpdateProjects((prev) =>
          prev.map((p) => (p.id === targetProject.id ? { ...p, archived: nextArchived } : p))
        );
      },
      request: () =>
        apiClient.patch(`/api/v1/projects/${encodeURIComponent(targetProject.id)}`, {
          archived: nextArchived,
        }),
      onSuccess: () => {
        onToast({
          title: nextArchived ? '项目已归档' : '项目已恢复活跃',
          message: `「${targetProject.name}」状态已更新。`,
        });
      },
      rollback: (wasArchived) => {
        onUpdateProjects((prev) =>
          prev.map((p) => (p.id === targetProject.id ? { ...p, archived: wasArchived } : p))
        );
      },
      onError: (err) => {
        onToast({
          title: '操作失败',
          message: err instanceof ApiError ? err.message : '无法更新归档状态',
          variant: 'error',
        });
      },
    });
  };

  const handleConfirmDeleteProject = async () => {
    if (!selectedProject || !selectedProject.archived || !canWriteProject || deletingProject) return;
    const target = selectedProject;
    setDeletingProject(true);
    try {
      await apiClient.delete(`/api/v1/projects/${encodeURIComponent(target.id)}`);
      onUpdateProjects((prev) => prev.filter((p) => p.id !== target.id));
      setDeleteProjectConfirmOpen(false);
      onToast({
        title: '项目已彻底删除',
        message: `「${target.name}」及相关漏洞、事实、资料与报告已永久移除。`,
      });
    } catch (err) {
      onToast({
        title: '删除项目失败',
        message: err instanceof ApiError ? err.message : '无法删除项目',
        variant: 'error',
      });
    } finally {
      setDeletingProject(false);
    }
  };

  const handleQuickVulnStatusChange = async (
    vuln: ProjectVulnerabilityItem,
    nextStatus: VulnerabilityStatus
  ) => {
    if (!canWriteFindings || updatingVulnStatus) return;
    const prevStatus = vuln.status;
    setUpdatingVulnStatus(true);
    await runOptimistic({
      snapshot: () => prevStatus,
      apply: () => {
        onUpdateVulns((prev) =>
          prev.map((v) => (v.id === vuln.id ? { ...v, status: nextStatus } : v))
        );
        setActiveVuln((prev) => (prev && prev.id === vuln.id ? { ...prev, status: nextStatus } : prev));
      },
      request: () =>
        apiClient.post(`/api/v1/projects/${encodeURIComponent(vuln.project_id)}/knowledge`, {
          findings: [
            {
              id: vuln.id,
              title: vuln.title,
              description: vuln.description,
              severity: vuln.severity,
              status: nextStatus,
              type: vuln.type,
              target: vuln.target,
              preconditions: vuln.preconditions || '',
              reproductionSteps: vuln.reproduction_steps || '',
              evidence: vuln.evidence || '',
              impact: vuln.impact || '',
              recommendation: vuln.recommendation || '',
              retestNotes: vuln.retest_notes || '',
            },
          ],
        }),
      onSuccess: () => {
        onToast({
          title: '漏洞状态已更新',
          message: `已标记为「${VULN_STATUS_META[nextStatus].label}」。`,
        });
      },
      rollback: (oldStatus) => {
        onUpdateVulns((prev) =>
          prev.map((v) => (v.id === vuln.id ? { ...v, status: oldStatus } : v))
        );
        setActiveVuln((prev) => (prev && prev.id === vuln.id ? { ...prev, status: oldStatus } : prev));
      },
      onError: (err) => {
        onToast({
          title: '更新状态失败',
          message: err instanceof ApiError ? err.message : '操作失败',
          variant: 'error',
        });
      },
    });
    setUpdatingVulnStatus(false);
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    if (!selectedProject || !canWriteProject) return;
    const list = Array.from(fileList);
    if (list.length === 0) return;
    setUploadingFiles(true);
    try {
      for (const file of list) {
        const created = await apiClient.uploadProjectFile<ApiProjectFile>(selectedProject.id, file);
        setProjectFiles((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      }
      onToast({
        title: '上传成功',
        message: `已存入项目资料库，本项目下所有会话均可直接读取。`,
      });
    } catch (err) {
      onToast({
        title: '上传失败',
        message: err instanceof ApiError ? err.message : '无法上传文件',
        variant: 'error',
      });
    } finally {
      setUploadingFiles(false);
    }
  };

  const handleDeleteFile = async (file: ApiProjectFile) => {
    if (!selectedProject || !canWriteProject || deletingFileId) return;
    const projectId = selectedProject.id;
    setDeletingFileId(file.id);
    await runOptimistic({
      snapshot: () => projectFiles,
      apply: () => {
        setProjectFiles((prev) => prev.filter((item) => item.id !== file.id));
      },
      request: () =>
        apiClient.delete(
          `/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(
            file.id
          )}`
        ),
      onSuccess: () => {
        onToast({ title: '已删除文件', message: `${file.filename} 已从资料库移除。` });
      },
      rollback: (prevFiles) => {
        setProjectFiles(prevFiles);
      },
      onError: (err) => {
        onToast({
          title: '删除失败',
          message: err instanceof ApiError ? err.message : '无法删除文件',
          variant: 'error',
        });
      },
    });
    setDeletingFileId(null);
  };

  return (
    <div className="flex h-[calc(100dvh-4rem)] w-full overflow-hidden bg-white dark:bg-slate-950">
      {/* Mobile Project Drawer Backdrop */}
      {mobileProjectsOpen && (
        <div
          className="fixed inset-0 top-16 z-40 bg-slate-950/35 backdrop-blur-[1px] md:hidden"
          onClick={() => setMobileProjectsOpen(false)}
        />
      )}

      {/* LEFT MASTER SIDEBAR: Instant Project Switcher (slide-over drawer on < md, smoothly collapsible on >= md) */}
      <aside
        className={`${
          mobileProjectsOpen
            ? 'fixed inset-y-0 left-0 top-16 z-50 flex w-[min(260px,85vw)] shadow-2xl'
            : 'hidden'
        } md:static md:inset-auto md:top-auto md:z-auto md:flex md:shadow-none ${
          desktopSidebarCollapsed
            ? 'md:w-0 md:opacity-0 md:border-r-0 md:pointer-events-none'
            : 'md:w-[236px] md:opacity-100 md:border-r'
        } shrink-0 overflow-hidden border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex-col transition-[width,opacity,border-color] duration-200 ease-out`}
      >
        <div className="flex h-full w-full md:w-[236px] shrink-0 flex-col min-h-0">
        <div className="p-2.5 space-y-2 border-b border-slate-100 dark:border-slate-800/80 shrink-0">
          <div className="flex items-center gap-1.5">
            {canWriteProject && (
              <button
                type="button"
                onClick={() => {
                  setMobileProjectsOpen(false);
                  setCreateOpen(true);
                }}
                className="flex-1 h-9 px-3 rounded-xl bg-brand hover:bg-brand-hover text-brand-fg text-[13.5px] font-semibold inline-flex items-center justify-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>新建项目</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setDesktopSidebarCollapsed(true);
                if (activeReportId) writeReportKeepSidebarOpen(false);
              }}
              title="收起项目列表"
              aria-label="收起项目列表"
              className="hidden md:flex h-9 w-9 shrink-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 items-center justify-center transition-colors cursor-pointer ml-auto"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setMobileProjectsOpen(false)}
              aria-label="关闭项目列表"
              className="md:hidden h-9 w-9 shrink-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 flex items-center justify-center cursor-pointer ml-auto"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={sidebarSearch}
              onChange={(e) => setSidebarSearch(e.target.value)}
              placeholder="快速定位项目..."
              className="w-full h-8.5 pl-8.5 pr-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-brand"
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
              活跃 ({activeProjectsCount})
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
              已归档 ({archivedProjectsCount})
            </button>
          </div>

          <div className="flex items-center gap-1">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'mine', label: '我创建的' },
                { id: 'private', label: '仅自己' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setScopeFilter(item.id)}
                className={`px-2 py-0.5 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                  scopeFilter === item.id
                    ? 'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 border border-sky-200/80 dark:border-sky-800'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 border border-transparent'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-2 bg-slate-50/70 dark:bg-slate-950/40">
          {filteredProjects.length === 0 ? (
            <div className="py-12 px-4 text-center text-[13px] text-slate-400">
              {sidebarSearch ? '没有匹配的项目' : showArchived ? '暂无已归档项目' : '暂无活跃项目'}
            </div>
          ) : (
            filteredProjects.map((project) => {
              const isSelected = project.id === selectedProject?.id;
              const m = sidebarMetrics.get(project.id) || {
                vulns: 0,
                highCrit: 0,
                facts: 0,
                sessions: 0,
              };
              return (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => selectProject(project)}
                  className={`relative overflow-hidden w-full text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-[#e8ecf1] dark:bg-slate-800 border-slate-300/80 dark:border-slate-700'
                      : 'bg-white dark:bg-slate-900 border-slate-200/70 dark:border-slate-800 hover:bg-slate-50/90 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`truncate inline-flex items-center gap-1.5 min-w-0 ${
                        isSelected
                          ? 'text-[14.5px] font-semibold text-slate-900 dark:text-white'
                          : 'text-[14px] font-medium text-slate-800 dark:text-slate-100'
                      }`}
                    >
                      {project.visibility === 'private' && (
                        <Lock
                          className="w-3.5 h-3.5 text-amber-500 shrink-0"
                          aria-label="仅自己可见"
                        />
                      )}
                      {project.visibility === 'shared' && (
                        <Users
                          className="w-3.5 h-3.5 text-sky-500 shrink-0"
                          aria-label="指定成员协作"
                        />
                      )}
                      <span className="truncate">{project.name}</span>
                    </span>
                    {m.vulns > 0 && (
                      <span
                        title={
                          m.highCrit > 0
                            ? `共 ${m.vulns} 个漏洞（含 ${m.highCrit} 个严重/高危）`
                            : `共 ${m.vulns} 个漏洞`
                        }
                        className="inline-flex items-center text-[12px] font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0"
                      >
                        <span className={isSelected ? 'text-slate-700 dark:text-slate-200 font-medium' : ''}>
                          {m.vulns}
                        </span>
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 flex items-center gap-2 text-[11.5px] text-slate-400 dark:text-slate-500 tabular-nums">
                    <span>
                      <strong
                        className={`font-mono ${
                          m.vulns > 0
                            ? 'text-slate-600 dark:text-slate-300 font-medium'
                            : 'font-normal text-slate-400'
                        }`}
                      >
                        {m.vulns}
                      </strong>{' '}
                      漏洞
                    </span>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      <strong
                        className={`font-mono ${
                          m.facts > 0
                            ? 'text-slate-600 dark:text-slate-300 font-medium'
                            : 'font-normal text-slate-400'
                        }`}
                      >
                        {m.facts}
                      </strong>{' '}
                      事实
                    </span>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      <strong
                        className={`font-mono ${
                          m.sessions > 0
                            ? 'text-slate-600 dark:text-slate-300 font-medium'
                            : 'font-normal text-slate-400'
                        }`}
                      >
                        {m.sessions}
                      </strong>{' '}
                      会话
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
        </div>
      </aside>

      {/* RIGHT WORKSPACE: Instant Detail & Operations */}
      <main className="flex-1 min-w-0 flex flex-col overflow-hidden bg-white dark:bg-slate-950">
        {!selectedProject ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-400 gap-3 p-6 text-center">
            <FolderKanban className="w-10 h-10 opacity-30" />
            <div className="text-[14.5px]">选择一个项目，或新建项目开始安全评估</div>
            <button
              type="button"
              onClick={() => setMobileProjectsOpen(true)}
              className="md:hidden inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-[13px] font-semibold text-white cursor-pointer"
            >
              <PanelLeft className="w-4 h-4" />
              <span>打开项目列表</span>
            </button>
          </div>
        ) : activeTab === 'vulns' && activeFindingId ? (
          /* Full-Page Finding Detail: hides redundant project header/tabs to maximize vertical viewport */
          (() => {
            const navList = filteredVulns.some((v) => v.id === activeFindingId)
              ? filteredVulns
              : projectVulns;
            const navIndex = navList.findIndex((v) => v.id === activeFindingId);
            const prevFinding = navIndex > 0 ? navList[navIndex - 1] : null;
            const nextFinding =
              navIndex >= 0 && navIndex < navList.length - 1 ? navList[navIndex + 1] : null;
            const initialFinding = projectVulns.find((v) => v.id === activeFindingId) ?? null;
            return (
              <FindingDetailContent
                findingId={activeFindingId}
                initialFinding={initialFinding}
                projectId={selectedProject.id}
                projectName={selectedProject.name}
                canWrite={canWriteFindings}
                variant="page"
                onBack={() => navigate(projectPath(selectedProject.id, 'vulns'))}
                onBackToProject={() => navigate(projectPath(selectedProject.id, 'sessions'))}
                onOpenMobileProjects={() => setMobileProjectsOpen(true)}
                navIndex={navIndex}
                navTotal={navList.length}
                onPrev={
                  prevFinding
                    ? () => navigate(projectFindingPath(selectedProject.id, prevFinding.id))
                    : undefined
                }
                onNext={
                  nextFinding
                    ? () => navigate(projectFindingPath(selectedProject.id, nextFinding.id))
                    : undefined
                }
                onUpdated={(updated) => {
                  onUpdateVulns((prev) =>
                    prev.some((item) => item.id === updated.id)
                      ? prev.map((item) => (item.id === updated.id ? updated : item))
                      : [updated, ...prev],
                  );
                }}
                onToast={onToast}
              />
            );
          })()
        ) : activeTab === 'reports' && activeReportId ? (
          /* Full-Page Report Workbench: Left AI Chat + Right Live Preview */
          <ReportWorkbenchView
            reportId={activeReportId}
            projectId={selectedProject.id}
            projectName={selectedProject.name}
            canExport={hasPermission(identity, 'projects:read')}
            initialPrompt={routeInitialReportPrompt}
            onInitialPromptConsumed={() =>
              navigate(projectReportPath(selectedProject.id, activeReportId), {
                replace: true,
                state: null,
              })
            }
            onBack={() => navigate(projectPath(selectedProject.id, 'reports'))}
            onBackToProject={() => navigate(projectPath(selectedProject.id, 'sessions'))}
            onOpenMobileProjects={() => setMobileProjectsOpen(true)}
            projectsSidebarCollapsed={desktopSidebarCollapsed}
            onToggleProjectsSidebar={() =>
              setDesktopSidebarCollapsed((prev) => {
                const next = !prev;
                if (activeReportId) writeReportKeepSidebarOpen(!next);
                return next;
              })
            }
            onToast={onToast}
          />
        ) : (
          <>
            {/* Compact Project Header */}
            <header className="px-3.5 sm:px-6 pt-3 sm:pt-4 pb-0 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0 space-y-2.5 sm:space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => setMobileProjectsOpen(true)}
                    aria-label="切换项目"
                    title="项目列表"
                    className="md:hidden h-8.5 w-8.5 shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer"
                  >
                    <PanelLeft className="w-4 h-4" />
                  </button>
                  {desktopSidebarCollapsed && (
                    <button
                      type="button"
                      onClick={() => setDesktopSidebarCollapsed(false)}
                      aria-label="展开项目列表"
                      title="展开项目列表"
                      className="hidden md:flex h-8 w-8 shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 items-center justify-center transition-colors cursor-pointer"
                    >
                      <PanelLeftOpen className="w-4 h-4" />
                    </button>
                  )}
                  <h1 className="text-[16px] sm:text-[18px] font-bold text-slate-900 dark:text-white truncate">
                    {selectedProject.name}
                  </h1>
                  {selectedProject.archived && (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 text-[11.5px] font-medium shrink-0">
                      已归档
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {canWriteProject && (
                    <button
                      type="button"
                      onClick={() => setEditProjectOpen(true)}
                      title="编辑项目配置（名称、目标、约束与可见范围）"
                      className="h-8.5 px-2.5 rounded-lg text-[12.5px] font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">配置</span>
                    </button>
                  )}

                  {canWriteProject && (
                    <button
                      type="button"
                      onClick={() => setArchiveConfirmOpen(true)}
                      title={selectedProject.archived ? '恢复为活跃项目' : '归档项目'}
                      className="h-8.5 px-2.5 rounded-lg text-[12.5px] font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {selectedProject.archived ? (
                        <>
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>恢复</span>
                        </>
                      ) : (
                        <>
                          <Archive className="w-3.5 h-3.5" />
                          <span>归档</span>
                        </>
                      )}
                    </button>
                  )}

                  {canWriteProject && selectedProject.archived && (
                    <button
                      type="button"
                      onClick={() => setDeleteProjectConfirmOpen(true)}
                      title="彻底删除已归档项目"
                      className="h-8.5 px-2.5 rounded-lg text-[12.5px] font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>彻底删除</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      onStartDialogue(selectedProject.name, undefined, selectedProject.id)
                    }
                    className="h-8.5 px-3.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer"
                  >
                    <Bot className="w-3.5 h-3.5" />
                    <span>发起对话</span>
                  </button>
                </div>
              </div>

              {/* Compact Tab Strip */}
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-2">
                {(
                  [
                    {
                      id: 'sessions',
                      label: '对话',
                      count: projectSessions.length || null,
                      icon: <MessageSquare className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      id: 'broadcast',
                      label: '战况播报',
                      count: null,
                      icon: <Radio className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      id: 'vulns',
                      label: '漏洞',
                      count: projectVulns.length,
                      icon: <ShieldAlert className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      id: 'graph',
                      label: '探索链路',
                      count: null,
                      icon: <Network className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      id: 'intelligence',
                      label: '情报',
                      count: null,
                      icon: <KeyRound className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      id: 'files',
                      label: '文件',
                      count: null,
                      icon: <FileText className="w-3.5 h-3.5 shrink-0" />,
                    },
                    {
                      id: 'reports',
                      label: '报告',
                      count: null,
                      icon: <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />,
                    },
                  ] as const
                ).map((tab) => {
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => selectTab(tab.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-[13px] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-brand-soft text-brand-text dark:bg-sky-950/60 dark:text-sky-300 font-semibold'
                          : 'text-slate-600 dark:text-slate-300 font-medium hover:bg-slate-100/80 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {tab.icon}
                      <span>{tab.label}</span>
                      {tab.count !== null && (
                        <span
                          className={`text-[11.5px] font-mono tabular-nums ${
                            active
                              ? 'text-brand-text dark:text-sky-300 font-semibold'
                              : 'text-slate-400 dark:text-slate-500 font-normal'
                          }`}
                        >
                          {tab.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </header>

            {/* Tab Content Area */}
            <div
              className={
                activeTab === 'sessions'
                  ? 'flex-1 min-h-0 flex overflow-hidden'
                  : 'flex-1 overflow-y-auto px-3.5 sm:px-6 py-4 sm:py-5'
              }
            >
              {/* TAB: INTELLIGENCE (Restored standalone tab from old Overview) */}
              {activeTab === 'intelligence' && (
                <section className="w-full rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <KeyRound className="w-4 h-4 text-brand-text shrink-0" />
                    <h3 className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
                      项目情报库
                    </h3>
                    <span className="text-[11px] text-slate-400 truncate">
                      凭证 / 敏感数据 / 线索
                    </span>
                  </div>
                  <ProjectIntelligenceTab
                    projectId={selectedProject.id}
                    canWrite={canWriteFindings}
                    onToast={onToast}
                  />
                </section>
              )}

              {/* TAB: FILES (Restored standalone tab from old Overview) */}
              {activeTab === 'files' && (
                <section className="w-full rounded-xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <FileText className="w-4 h-4 text-brand-text shrink-0" />
                          <h3 className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
                            项目资料库
                          </h3>
                          {projectFiles.length > 0 && (
                            <span className="text-[11.5px] text-slate-400 font-mono tabular-nums">
                              ({filteredFiles.length}/{projectFiles.length})
                            </span>
                          )}
                        </div>
                        <div className="relative w-full sm:w-44">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="text"
                            value={fileSearch}
                            onChange={(e) => setFileSearch(e.target.value)}
                            placeholder="筛选文件名..."
                            className="w-full h-7.5 pl-7.5 pr-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] focus:outline-none focus:border-brand"
                          />
                        </div>
                      </div>

                      {loadingFiles ? (
                        <div className="py-6 text-center text-[12.5px] text-slate-400">加载中...</div>
                      ) : filteredFiles.length === 0 ? (
                        <div className="py-6 text-center text-[12.5px] text-slate-400 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/40">
                          {fileSearch ? '没有匹配的文件' : '该项目资料库暂无文件'}
                        </div>
                      ) : (
                        <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden max-h-[360px] overflow-y-auto">
                          {filteredFiles.map((file) => (
                            <div
                              key={file.id}
                              className="group px-3 py-2 flex items-center justify-between gap-3 hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <FileText className="w-3.5 h-3.5 text-brand-text shrink-0" />
                                <div className="min-w-0">
                                  <div className="text-[13px] font-medium text-slate-900 dark:text-white truncate">
                                    {file.filename}
                                  </div>
                                  <div className="text-[11px] text-slate-400 font-mono">
                                    {formatFileSize(file.size)} · {formatLocalDateTime(file.createdAt)}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void apiClient
                                      .download(
                                        `/api/v1/projects/${encodeURIComponent(
                                          selectedProject.id
                                        )}/files/${encodeURIComponent(file.id)}/download`,
                                        file.filename
                                      )
                                      .catch((err) =>
                                        onToast({
                                          title: '下载失败',
                                          message:
                                            err instanceof ApiError ? err.message : '无法下载文件',
                                          variant: 'error',
                                        })
                                      )
                                  }
                                  title="下载文件"
                                  className="h-7 w-7 rounded-md hover:bg-sky-50 dark:hover:bg-sky-950/40 text-slate-400 hover:text-brand-text inline-flex items-center justify-center cursor-pointer"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </button>
                                {canWriteProject && (
                                  <button
                                    type="button"
                                    disabled={deletingFileId === file.id}
                                    onClick={() => setPendingDeleteFile(file)}
                                    title="删除文件"
                                    className="h-7 w-7 rounded-md hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-400 hover:text-rose-600 inline-flex items-center justify-center cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {canWriteProject && (
                        <label
                          onDragOver={(e) => {
                            e.preventDefault();
                            setDraggingFiles(true);
                          }}
                          onDragLeave={() => setDraggingFiles(false)}
                          onDrop={(e) => {
                            e.preventDefault();
                            setDraggingFiles(false);
                            if (e.dataTransfer.files?.length) {
                              void handleUploadFiles(e.dataTransfer.files);
                            }
                          }}
                          className={`flex items-center justify-between gap-3 rounded-xl border border-dashed px-3.5 py-2.5 transition-colors cursor-pointer ${
                            draggingFiles
                              ? 'border-brand bg-sky-50/60 dark:bg-sky-950/30'
                              : 'border-slate-200 dark:border-slate-700 hover:border-sky-300'
                          }`}
                        >
                          <input
                            type="file"
                            multiple
                            disabled={uploadingFiles}
                            className="hidden"
                            onChange={(e) => {
                              if (e.target.files?.length) void handleUploadFiles(e.target.files);
                              e.target.value = '';
                            }}
                          />
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-7 h-7 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-brand-text flex items-center justify-center shrink-0">
                              {uploadingFiles ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Upload className="w-3.5 h-3.5" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="text-[12.5px] font-semibold text-slate-900 dark:text-white truncate">
                                {uploadingFiles
                                  ? '正在上传...'
                                  : '拖拽或点击上传资料（最大 500 MB）'}
                              </div>
                              <div className="text-[11px] text-slate-400 truncate">
                                自动挂载至 <code className="font-mono">project-assets/</code>
                              </div>
                            </div>
                          </div>
                          <span className="h-7 px-2.5 rounded-lg bg-brand text-brand-fg text-[11.5px] font-semibold inline-flex items-center gap-1 shrink-0">
                            <Plus className="w-3 h-3" />
                            <span>上传</span>
                          </span>
                        </label>
                      )}
                    </section>
              )}

              {/* TAB 0.5: BROADCAST */}
              {activeTab === 'broadcast' && (
                <div className="w-full">
                  <ProjectBroadcastTab projectId={selectedProject.id} />
                </div>
              )}

              {/* TAB 1: VULNS */}
              {activeTab === 'vulns' && (
                <div className="w-full space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={vulnSearch}
                          onChange={(e) => setVulnSearch(e.target.value)}
                          placeholder="筛选漏洞标题..."
                          className="h-8 pl-8 pr-3 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12.5px] w-52 focus:outline-none focus:border-brand"
                        />
                      </div>

                      {severityCounts.map(({ severity, count }) => {
                        const isSelected = vulnSeverityFilter === severity;
                        return (
                          <button
                            key={severity}
                            type="button"
                            onClick={() =>
                              setVulnSeverityFilter((prev) =>
                                prev === severity ? null : severity
                              )
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[12px] font-medium transition-all cursor-pointer ${
                              isSelected
                                ? 'border-brand bg-sky-50 dark:bg-sky-950/60 text-brand-text'
                                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-slate-300'
                            }`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${SEVERITY_DOT[severity]}`} />
                            <span>{SEVERITY_TINY[severity]}</span>
                            <span className="font-mono">{count}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5">
                      {(
                        [
                          { id: 'pending', label: '待处置' },
                          { id: 'all', label: '全部' },
                          { id: 'fixed', label: '已修复' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setVulnStatusFilter(tab.id)}
                          className={`px-2.5 py-1 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                            vulnStatusFilter === tab.id
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {vulnHostCounts.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11.5px] text-slate-400 mr-0.5">按站点筛选:</span>
                      <button
                        type="button"
                        onClick={() => setVulnHostFilter(null)}
                        className={`px-2.5 py-1 rounded-lg border text-[12px] font-medium transition-colors cursor-pointer ${
                          vulnHostFilter === null
                            ? 'border-brand bg-sky-50 dark:bg-sky-950/60 text-brand-text'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                        }`}
                      >
                        全部站点
                      </button>
                      {vulnHostCounts.map(({ host, count }) => (
                        <button
                          key={host}
                          type="button"
                          onClick={() =>
                            setVulnHostFilter((prev) => (prev === host ? null : host))
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[12px] font-mono transition-colors cursor-pointer ${
                            vulnHostFilter === host
                              ? 'border-brand bg-sky-50 dark:bg-sky-950/60 text-brand-text'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                          }`}
                        >
                          <Globe className="w-3 h-3 opacity-70" />
                          <span>{host}</span>
                          <span className="opacity-70">{count}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {filteredVulns.length === 0 ? (
                    <div className="py-16 text-center text-[13.5px] text-slate-400">
                      {projectVulns.length === 0 ? '该项目暂无漏洞记录' : '当前筛选下无漏洞'}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden">
                      {filteredVulns.map((v) => {
                        const sev = VULN_SEVERITY_META[v.severity] || VULN_SEVERITY_META.info;
                        const st = VULN_STATUS_META[v.status] || VULN_STATUS_META.open;
                        return (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => navigate(projectFindingPath(selectedProject.id, v.id))}
                            className="w-full text-left px-4 py-3.5 hover:bg-slate-50/90 dark:hover:bg-slate-900 transition-colors flex items-center justify-between gap-4 cursor-pointer group"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 opacity-75 ${SEVERITY_DOT[v.severity]}`}
                              />
                              <span
                                className={`text-[12px] font-medium shrink-0 whitespace-nowrap opacity-80 ${SEVERITY_TEXT[v.severity]}`}
                              >
                                {sev.label}
                              </span>
                              <span className="text-[14px] font-medium text-slate-900 dark:text-slate-100 truncate group-hover:text-brand-text dark:group-hover:text-sky-400">
                                {v.title}
                              </span>
                            </div>
                            <div className="flex items-center gap-3 shrink-0 text-[12px] text-slate-500">
                              <span className="whitespace-nowrap">{st.label}</span>
                              <span className="font-mono text-slate-400 hidden sm:inline">
                                {formatRelativeTime(v.updated_at)}
                              </span>
                              <ArrowRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-brand-text" />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2.5: EXPLORATION GRAPH */}
              {activeTab === 'graph' && (
                <ProjectGraphCanvas
                  projectId={selectedProject.id}
                  facts={projectFacts}
                  factEdges={projectEdges}
                  vulnerabilities={projectVulns}
                  focusRequest={null}
                  onOpenFact={(factId) => {
                    const matched = projectFacts.find((f) => f.id === factId);
                    if (matched) setActiveFact(matched);
                  }}
                  onOpenVuln={(vulnId) => {
                    const matched = projectVulns.find((v) => v.id === vulnId);
                    if (matched) setDrawerFinding(matched);
                  }}
                  onToast={onToast}
                />
              )}

              {/* TAB 4: REPORTS */}
              {activeTab === 'reports' && (
                <ProjectReportsTab
                  projectId={selectedProject.id}
                  projectName={selectedProject.name}
                  vulns={projectVulns}
                  canExport={hasPermission(identity, 'projects:read')}
                  onQuickExportDefault={
                    canExportReport ? () => setExportModalOpen(true) : undefined
                  }
                  onOpenReport={(reportId, initialPrompt) =>
                    navigate(projectReportPath(selectedProject.id, reportId), {
                      state: initialPrompt ? { initialPrompt } : undefined,
                    })
                  }
                  onToast={onToast}
                  onCountChange={setProjectReportCount}
                />
              )}

              {/* TAB: SESSIONS (ARTEX-style dual-pane reusing real DialogueView in embedded mode) */}
              {activeTab === 'sessions' && (() => {
                const resolvedEmbeddedSessionId = embeddedNewChatMode
                  ? null
                  : embeddedSessionId &&
                      projectSessions.some((s) => s.id === embeddedSessionId)
                    ? embeddedSessionId
                    : (projectSessions[0]?.id ?? null);
                const workerList = embeddedWorkers.flatMap((batch) =>
                  batch.workers.map((w) => ({ batchId: batch.batchId, worker: w })),
                );
                const activeEmbeddedSession = resolvedEmbeddedSessionId
                  ? projectSessions.find((s) => s.id === resolvedEmbeddedSessionId) ?? null
                  : null;

                const renderSessionsAndWorkersList = (closeOnPick = false) => (
                  <div className="space-y-4">
                    {/* Main Agent Sessions */}
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-1 px-1.5">
                        <span className="text-[11px] font-semibold text-slate-400">
                          主会话 ({projectSessions.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEmbeddedNewChatMode(true);
                            setEmbeddedSessionId(null);
                            setEmbeddedWorkers([]);
                            if (closeOnPick) setCompactSessionsOpen(false);
                          }}
                          className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-brand-text dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/60 transition cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>新建</span>
                        </button>
                      </div>

                      {projectSessions.length === 0 ? (
                        <div className="px-2 py-2.5 text-[11.5px] text-slate-400">
                          暂无对话，在对话区直接发起
                        </div>
                      ) : (
                        <div className="space-y-0.5">
                          {projectSessions.map((sess) => {
                            const isSelected = resolvedEmbeddedSessionId === sess.id;
                            const isRunning = sess.status === 'running';
                            return (
                              <button
                                key={sess.id}
                                type="button"
                                onClick={() => {
                                  setEmbeddedNewChatMode(false);
                                  setEmbeddedSessionId(sess.id);
                                  if (closeOnPick) setCompactSessionsOpen(false);
                                }}
                                className={`w-full text-left rounded-lg px-2.5 py-2 transition cursor-pointer border ${
                                  isSelected
                                    ? 'bg-white dark:bg-slate-900 border-slate-200/90 dark:border-slate-700 text-slate-900 dark:text-white shadow-2xs font-medium'
                                    : 'border-transparent text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-900/60'
                                }`}
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  {isRunning && (
                                    <Loader2 className="w-3 h-3 animate-spin text-brand shrink-0" />
                                  )}
                                  <span className="truncate text-[12.5px]">{sess.title}</span>
                                </div>
                                <div className="mt-0.5 text-[10.5px] text-slate-400 font-mono">
                                  {sess.timeLabel || formatRelativeTime(sess.updatedAt)}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Sub-Agent Workers for Active Session */}
                    {workerList.length > 0 && (
                      <div className="space-y-1">
                        <div className="px-1.5 text-[11px] font-semibold text-slate-400">
                          Workers ({workerList.length})
                        </div>
                        <div className="space-y-0.5">
                          {workerList.map(({ batchId, worker }, idx) => {
                            const statusLower = (worker.status || '').toLowerCase();
                            const isRunning =
                              statusLower === 'running' || statusLower === 'queued';
                            const isFailed =
                              statusLower === 'failed' ||
                              statusLower === 'error' ||
                              statusLower === 'timeout' ||
                              statusLower === 'cancelled';
                            return (
                              <button
                                key={`${batchId}-${worker.workerId}`}
                                type="button"
                                onClick={() => {
                                  setEmbeddedOpenWorkerReq({
                                    batchId,
                                    workerId: worker.workerId,
                                    nonce: Date.now(),
                                  });
                                  if (closeOnPick) setCompactSessionsOpen(false);
                                }}
                                title={worker.intent || worker.title}
                                className="w-full flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-left hover:bg-white dark:hover:bg-slate-900/80 transition cursor-pointer"
                              >
                                {isRunning ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-brand shrink-0 mt-0.5" />
                                ) : isFailed ? (
                                  <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />
                                ) : (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                                )}
                                <span className="min-w-0 flex-1 text-[11.5px] leading-snug text-slate-600 dark:text-slate-300 line-clamp-2">
                                  <span className="font-mono text-[10.5px] text-slate-400 mr-1">
                                    #{idx + 1}
                                  </span>
                                  {worker.title || worker.intent || worker.subAgentName || worker.role}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );

                return (
                  <div className="flex flex-col lg:flex-row h-full min-h-0 w-full overflow-hidden">
                    {/* Narrow Viewport (< lg): Compact stacked top bar (mirrors ARTEX responsive layout) */}
                    <div className="lg:hidden shrink-0 border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/70">
                      <div className="flex items-center justify-between gap-2 px-3 py-2">
                        <button
                          type="button"
                          onClick={() => setCompactSessionsOpen((v) => !v)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px] cursor-pointer"
                        >
                          <ChevronRight
                            className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform duration-200 ${
                              compactSessionsOpen ? 'rotate-90' : ''
                            }`}
                          />
                          <span className="text-slate-500 dark:text-slate-400 shrink-0">
                            会话列表
                          </span>
                          <span className="text-slate-300 dark:text-slate-600 shrink-0">·</span>
                          <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                            {activeEmbeddedSession?.title || '新建对话'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEmbeddedNewChatMode(true);
                            setEmbeddedSessionId(null);
                            setEmbeddedWorkers([]);
                            setCompactSessionsOpen(false);
                          }}
                          className="shrink-0 inline-flex items-center gap-0.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-brand-text dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/60 transition cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>新建</span>
                        </button>
                      </div>
                      <div
                        className={`overflow-hidden transition-[max-height,opacity] duration-200 ease-out ${
                          compactSessionsOpen
                            ? 'max-h-[300px] opacity-100 border-t border-slate-200/70 dark:border-slate-800/80'
                            : 'max-h-0 opacity-0'
                        }`}
                      >
                        <div className="max-h-[296px] overflow-y-auto p-2">
                          {renderSessionsAndWorkersList(true)}
                        </div>
                      </div>
                    </div>

                    {/* Wide Viewport (lg+): Permanent non-collapsible left column (no token strip) */}
                    <aside className="hidden lg:flex w-[216px] shrink-0 flex-col border-r border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 min-h-0">
                      <div className="px-3 py-2.5 border-b border-slate-200/70 dark:border-slate-800/80 shrink-0">
                        <span className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                          会话列表
                        </span>
                      </div>
                      <div className="flex-1 min-h-0 overflow-y-auto p-2">
                        {renderSessionsAndWorkersList(false)}
                      </div>
                    </aside>

                    {/* Main Embedded DialogueView (100% shared capabilities) */}
                    <div className="flex-1 min-w-0 min-h-0 h-full overflow-hidden">
                      <DialogueView
                        identity={identity}
                        projects={projects}
                        onUpdateProjects={onUpdateProjects}
                        sessions={sessions}
                        onUpdateSessions={onUpdateSessions ?? (() => {})}
                        onRefreshSessions={onRefreshSessions ?? onRefreshAll}
                        onRefreshKnowledge={onRefreshAll}
                        onLoadProjectKnowledge={onLoadProjectKnowledge}
                        approvals={approvals}
                        providers={providers}
                        agents={agents}
                        skills={skills}
                        facts={facts}
                        vulns={vulns}
                        onToast={onToast}
                        onNavigateToSettings={
                          onNavigateToSettings ?? (() => navigate('/settings/providers'))
                        }
                        onOpenProject={(pid) => navigate(projectPath(pid, 'vulns'))}
                        embeddedProjectId={selectedProject.id}
                        embeddedSessionId={resolvedEmbeddedSessionId}
                        onEmbeddedSessionChange={(sid) => {
                          setEmbeddedNewChatMode(sid === null);
                          setEmbeddedSessionId(sid);
                          if (sid === null) {
                            setEmbeddedWorkers([]);
                          }
                        }}
                        onEmbeddedWorkersChange={setEmbeddedWorkers}
                        embeddedOpenWorkerRequest={embeddedOpenWorkerReq}
                        onOpenSessionFull={(sid) =>
                          onStartDialogue(selectedProject.name, sid, selectedProject.id)
                        }
                      />
                    </div>
                  </div>
                );
              })()}

            </div>
          </>
        )}
      </main>

      {/* Vulnerability Detail Modal with Quick Status Switcher */}
      <Modal
        open={Boolean(activeVuln)}
        onClose={() => setActiveVuln(null)}
        title={activeVuln?.title || '漏洞详情'}
        size="xl"
        bodyClassName="p-5 space-y-4"
        footer={
          activeVuln ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const md = buildVulnerabilityMarkdown(activeVuln, selectedProject?.name);
                    void copyToClipboard(md).then((ok) => {
                      if (ok) {
                        onToast({
                          title: '已复制 Markdown',
                          message: `已复制「${activeVuln.title}」的完整漏洞报告。`,
                        });
                      } else {
                        onToast({
                          title: '复制失败',
                          message: '无法访问剪贴板，请使用导出文件。',
                          variant: 'error',
                        });
                      }
                    });
                  }}
                  className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-300 hover:text-brand-text text-[12.5px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制 Markdown</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    downloadVulnerabilityMarkdown(activeVuln, selectedProject?.name);
                    onToast({ title: '导出成功', message: '已导出单条漏洞 Markdown 报告。' });
                  }}
                  className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-300 hover:text-brand-text text-[12.5px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出 .md</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    downloadVulnerabilityJson(activeVuln, selectedProject?.name);
                    onToast({ title: '导出成功', message: '已导出单条漏洞 JSON 数据。' });
                  }}
                  className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-300 hover:text-brand-text text-[12.5px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出 .json</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setActiveVuln(null)}
                className="h-8 px-3.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                关闭
              </button>
            </div>
          ) : undefined
        }
      >
        {activeVuln && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span
                  className={`px-2 py-0.5 rounded-md font-semibold border ${
                    VULN_SEVERITY_META[activeVuln.severity].badgeClass
                  }`}
                >
                  {VULN_SEVERITY_META[activeVuln.severity].label}
                </span>
                {activeVuln.type && (
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-mono">
                    {activeVuln.type}
                  </span>
                )}
              </div>

              {canWriteFindings ? (
                <div className="inline-flex rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5">
                  {(['open', 'confirmed', 'fixed', 'ignored', 'false_positive'] as const).map(
                    (st) => (
                      <button
                        key={st}
                        type="button"
                        disabled={updatingVulnStatus}
                        onClick={() => void handleQuickVulnStatusChange(activeVuln, st)}
                        className={`px-2 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                          activeVuln.status === st
                            ? 'bg-white dark:bg-slate-900 text-brand-text dark:text-sky-300 shadow-2xs font-semibold'
                            : 'text-slate-500 hover:text-slate-800'
                        }`}
                      >
                        {VULN_STATUS_META[st].label}
                      </button>
                    )
                  )}
                </div>
              ) : (
                <span className="text-[12px] text-slate-500">
                  {VULN_STATUS_META[activeVuln.status].label}
                </span>
              )}
            </div>

            {activeVuln.target && (
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 px-3 py-2 text-[13px] font-mono text-brand-text dark:text-sky-400 break-all">
                {activeVuln.target}
              </div>
            )}

            {[
              { label: '漏洞描述', value: activeVuln.description },
              { label: '前置条件', value: activeVuln.preconditions },
              { label: '复现步骤', value: activeVuln.reproduction_steps },
              { label: '验证证据', value: activeVuln.evidence },
              { label: '危害影响', value: activeVuln.impact },
              { label: '修复建议', value: activeVuln.recommendation },
              { label: '复测记录', value: activeVuln.retest_notes },
            ]
              .filter((sec) => Boolean(sec.value && sec.value.trim()))
              .map((sec) => (
                <div key={sec.label} className="space-y-1.5">
                  <h4 className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100">
                    {sec.label}
                  </h4>
                  <div className="rounded-xl border border-slate-200/70 dark:border-slate-800 px-3.5 py-2.5">
                    <MarkdownRenderer content={sec.value} />
                  </div>
                </div>
              ))}
          </>
        )}
      </Modal>

      {/* Fact Detail Modal */}
      <Modal
        open={Boolean(activeFact)}
        onClose={() => setActiveFact(null)}
        title="评估事实详情"
        size="lg"
        bodyClassName="p-5 space-y-4"
      >
        {activeFact && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span
                className={`px-2 py-0.5 rounded-md font-medium border ${
                  FACT_CATEGORY_META[activeFact.category].badgeClass
                }`}
              >
                {FACT_CATEGORY_META[activeFact.category].label}
              </span>
              <span
                className={`px-2 py-0.5 rounded-md font-medium border ${
                  FACT_CONFIDENCE_META[activeFact.confidence].badgeClass
                }`}
              >
                {FACT_CONFIDENCE_META[activeFact.confidence].label}
              </span>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 px-3.5 py-3 text-[15px] font-medium text-slate-900 dark:text-white leading-relaxed">
              {activeFact.summary}
            </div>
            {activeFact.body?.trim() && (
              <div className="rounded-xl border border-slate-200/70 dark:border-slate-800 px-3.5 py-2.5">
                <MarkdownRenderer content={activeFact.body} />
              </div>
            )}
          </>
        )}
      </Modal>

      {/* Create Project Modal */}
      <ProjectFormModal
        open={createOpen}
        mode="create"
        identity={identity}
        onClose={() => setCreateOpen(false)}
        onSaved={handleProjectCreated}
        onToast={onToast}
      />

      {/* Edit Project Settings Modal (opened from merged Project Overview) */}
      <ProjectFormModal
        open={editProjectOpen}
        mode="edit"
        project={selectedProject}
        identity={identity}
        readOnly={!canWriteProject}
        onClose={() => setEditProjectOpen(false)}
        onSaved={(saved) => {
          onUpdateProjects((prev) =>
            prev.map((p) => (p.id === saved.id ? saved : p))
          );
          setOverviewRefreshKey((k) => k + 1);
          onToast({
            title: '项目配置已保存',
            message: '基础信息、可见范围、关联目标与评估说明已更新。',
            variant: 'success',
          });
        }}
        onToast={onToast}
      />

      {/* Bundle D/C/E Finding Detail Drawer (used from Graph Inspector) */}
      <FindingDetailDrawer
        open={Boolean(drawerFinding)}
        finding={drawerFinding}
        projectId={selectedProject?.id ?? ''}
        canWrite={canWriteFindings}
        onClose={() => setDrawerFinding(null)}
        onOpenFullPage={(pid, fid) => navigate(projectFindingPath(pid, fid))}
        onUpdated={(updated) => {
          setDrawerFinding(updated);
          onUpdateVulns((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        }}
        onToast={onToast}
      />

      {/* Archive / Restore Project Confirmation Modal */}
      <Modal
        open={archiveConfirmOpen && Boolean(selectedProject)}
        onClose={() => setArchiveConfirmOpen(false)}
        title={selectedProject?.archived ? '确认恢复项目' : '确认归档项目'}
        size="sm"
        bodyClassName="p-5 space-y-4"
      >
        <p className="text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
          确定{selectedProject?.archived ? '恢复为活跃项目' : '归档项目'}「
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {selectedProject?.name}
          </span>
          」吗？归档后项目数据会完整保留，可随时在「已归档」列表中恢复。
        </p>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setArchiveConfirmOpen(false)}
            className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => {
              setArchiveConfirmOpen(false);
              void handleToggleArchive();
            }}
            className="h-8.5 px-3.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold cursor-pointer"
          >
            {selectedProject?.archived ? '确认恢复' : '确认归档'}
          </button>
        </div>
      </Modal>

      <ConfirmModal
        open={deleteProjectConfirmOpen && Boolean(selectedProject?.archived)}
        onClose={() => setDeleteProjectConfirmOpen(false)}
        onConfirm={handleConfirmDeleteProject}
        busy={deletingProject}
        title="确认彻底删除项目"
        description={
          <>
            确定永久删除已归档项目「
            <strong className="text-slate-900 dark:text-white">{selectedProject?.name}</strong>
            」吗？项目下的漏洞、评估事实、目标约束、报告与资料库文件将被永久清除且不可恢复（原有对话将保留为独立会话）。
          </>
        }
      />

      {/* Delete Project File Confirmation Modal */}
      <Modal
        open={Boolean(pendingDeleteFile)}
        onClose={() => setPendingDeleteFile(null)}
        title="确认删除资料文件"
        size="sm"
        bodyClassName="p-5 space-y-4"
      >
        <p className="text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
          确定删除项目资料「
          <span className="font-semibold text-slate-900 dark:text-slate-100 break-all">
            {pendingDeleteFile?.filename}
          </span>
          」吗？此操作不可撤销。
        </p>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setPendingDeleteFile(null)}
            className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => {
              const target = pendingDeleteFile;
              setPendingDeleteFile(null);
              if (target) void handleDeleteFile(target);
            }}
            className="h-8.5 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[12.5px] font-semibold cursor-pointer"
          >
            确认删除
          </button>
        </div>
      </Modal>

      {/* Selective Export Modal */}
      <ProjectExportModal
        open={exportModalOpen}
        project={selectedProject}
        vulns={projectVulns}
        facts={projectFacts}
        onClose={() => setExportModalOpen(false)}
        onToast={onToast}
      />
    </div>
  );
};
