import {
  OPTIMISTIC_ID_PREFIX,
  applyWorkerEvent,
  applyRunStatus,
  isOptimisticId,
  isRunStatus,
  upsertCommittedMessage,
} from '../lib/dialogue-events';
import { BoundedSWRMap, runOptimistic } from '../lib/optimistic';
import {
  AUTO_ATTACH_PASTE_CHARS,
  MAIN_CHAT_MAX_CHARS,
  STEER_MAX_CHARS,
  createPastedTextFile,
} from '../lib/text-attachment';
import React, { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Bot,
  Brain,
  Bug,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderX,
  Gavel,
  Hourglass,
  KeyRound,
  Link2,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  MoreVertical,
  Network,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pause,
  PauseCircle,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  Terminal,
  Wrench,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { SessionTelemetryBar } from '../components/dialogue/ContextUsagePopover';
import { SideQuestionPanel } from '../components/dialogue/SideQuestionPanel';
import {
  WorkerConversationPanel,
  type WorkerBatchViewData,
  type WorkerConversationRecord,
  type WorkerTranscriptItem,
} from '../components/dialogue/WorkerConversationPanel';
import { FindingDetailDrawer } from '../components/projects/FindingDetailDrawer';
import {
  inferModelReasoningMode,
  type ModelReasoningMode,
  type ThinkingLevel,
} from '@sentinelforge/contracts/runtime-defaults';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { DraftAttachment } from '../components/DraftAttachment';
import { ProjectFormModal } from '../components/ProjectFormModal';
import {
  CollapsibleUserPromptText,
  type InspectableReferenceTarget,
} from '../components/CollapsibleUserPromptText';
import { MessageReferenceBadges } from '../components/dialogue/ContextReferenceTray';
import { SelectionQuoteToolbar } from '../components/dialogue/SelectionQuoteToolbar';
import {
  ProjectMentionPopover,
  type MentionCategoryFilter,
  type UnifiedMentionItem,
} from '../components/dialogue/ProjectMentionPopover';
import {
  RichMentionInput,
  type InlineMentionChip,
  type MentionTriggerState,
  type RichMentionInputHandle,
} from '../components/dialogue/RichMentionInput';
import { Modal } from '../components/ui/Modal';
import {
  buildVulnerabilityMarkdown,
  downloadVulnerabilityJson,
  downloadVulnerabilityMarkdown,
} from '../utils/exportFinding';
import { ApiError, apiClient, SessionEvent } from '../lib/api-client';
import { notifyUser } from '../lib/browserNotifications';
import {
  clearLastSession,
  projectFindingPath,
  projectPath,
  projectReportPath,
  sessionPath,
} from '../lib/navigation';
import { createUuid } from '../lib/uuid';
import {
  ApiApproval,
  ApiAttachment,
  ApiMessage,
  ApiProjectFile,
  ApiProjectIntelligenceItem,
  ApiProjectMentionItem,
  ApiProjectReport,
  ApiProjectReportDetail,
  ApiResource,
  ApiRun,
  ApiRunContextReference,
  ApiRunToolRecord,
  ApiSession,
  ApiSessionSnapshot,
  ApiTaskProgress,
  CurrentIdentity,
  formatLocalDateTime,
  formatRelativeTime,
  formatShortTime,
  hasPermission,
} from '../types/api';
import {
  ExecutionState,
  LlmProviderConfig,
  ProjectFactItem,
  ProjectRecord,
  ProjectVulnerabilityItem,
  SessionItem,
  ToastMessage,
} from '../types/sentinelforge';
import {
  FACT_CATEGORY_META,
  FACT_CONFIDENCE_META,
  VULN_SEVERITY_META,
  VULN_STATUS_META,
} from '../utils/projectMeta';
import { copyToClipboard } from '../lib/clipboard';

interface DialogueViewProps {
  identity: CurrentIdentity | null;
  projects: ProjectRecord[];
  onUpdateProjects: React.Dispatch<React.SetStateAction<ProjectRecord[]>>;
  sessions: SessionItem[];
  onUpdateSessions: React.Dispatch<React.SetStateAction<SessionItem[]>>;
  onRefreshSessions: () => Promise<void>;
  onRefreshKnowledge: () => Promise<void>;
  onLoadProjectKnowledge: (projectId: string) => Promise<void>;
  approvals: ApiApproval[];
  providers: LlmProviderConfig[];
  agents?: ApiResource[];
  skills: ApiResource[];
  facts: ProjectFactItem[];
  vulns: ProjectVulnerabilityItem[];
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
  onNavigateToSettings: () => void;
  onOpenProject: (projectId: string) => void;
  /** Embedded mode inside a project's 「对话」 tab: locks project & hides duplicate global chrome */
  embeddedProjectId?: string;
  embeddedSessionId?: string | null;
  onEmbeddedSessionChange?: (sessionId: string | null) => void;
  onEmbeddedWorkersChange?: (batches: WorkerBatchViewData[]) => void;
  onEmbeddedContextUsageChange?: (
    usage: import('../types/api').ApiSessionContextUsage | null,
  ) => void;
  embeddedOpenWorkerRequest?: { batchId: string; workerId?: string; nonce: number } | null;
  onOpenSessionFull?: (sessionId: string) => void;
}

const APPROVAL_POLICIES = [
  {
    id: 'confirm' as const,
    title: '请求批准',
    desc: '有副作用的操作执行前需要确认',
    tone: 'amber',
  },
  {
    id: 'smart' as const,
    title: '智能批准',
    desc: '低风险操作自动执行，高风险操作需要确认',
    tone: 'sky',
  },
  {
    id: 'full' as const,
    title: '完全访问',
    desc: '跳过逐次审批，保留权限、范围和参数校验',
    tone: 'rose',
  },
];
const DEFAULT_APPROVAL_POLICY = APPROVAL_POLICIES[2];

const MAX_ATTACHMENT_BYTES = 500 * 1024 * 1024;
const ACTIVE_RUN_PROCESS_STATUSES: ExecutionState[] = [
  'queued',
  'running',
  'awaiting_approval',
  'pausing',
  'cancelling',
];
const ACTIVE_RUN_PROCESS_STATUS_SET = new Set<ExecutionState>(ACTIVE_RUN_PROCESS_STATUSES);
const PINNED_PROJECTS_STORAGE_KEY = 'sentinel-forge:pinned-project-ids';
const DIALOGUE_UI_PREFS_STORAGE_KEY = 'sentinel-forge:dialogue-ui-prefs';
const PROMPT_INPUT_MAX_HEIGHT = 168;

interface DialogueUiPrefs {
  pinnedExpanded?: boolean;
  projectsExpanded?: boolean;
  recentExpanded?: boolean;
  expandedProjects?: Record<string, boolean>;
  projectDrawerOpen?: boolean;
  contextVulnsOpen?: boolean;
  contextFactsOpen?: boolean;
  contextReportsOpen?: boolean;
  contextFilesOpen?: boolean;
}

function loadDialogueUiPrefs(): DialogueUiPrefs {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DIALOGUE_UI_PREFS_STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as DialogueUiPrefs)
      : {};
  } catch {
    return {};
  }
}

function loadPinnedProjectIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const stored = JSON.parse(window.localStorage.getItem(PINNED_PROJECTS_STORAGE_KEY) || '[]');
    return Array.isArray(stored)
      ? stored.filter((value): value is string => typeof value === 'string')
      : [];
  } catch {
    return [];
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface DialogueRunGroup {
  run: ApiRun;
  prompts: ApiMessage[];
  processMessages: ApiMessage[];
  finalMessage: ApiMessage | null;
  tools: ApiRunToolRecord[];
  legacyToolMessages: ApiMessage[];
}

const LiveReasoningWindow: React.FC<{ text: string }> = ({ text }) => {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [text]);

  return (
    <div className="relative overflow-hidden rounded-lg border border-slate-200/70 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-900/60">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-5 bg-gradient-to-b from-slate-50/95 to-transparent dark:from-slate-900/95"
      />
      <div
        ref={scrollRef}
        className="max-h-32 overflow-y-auto no-scrollbar px-3 py-2 text-[13px] leading-relaxed text-slate-500 dark:text-slate-400 whitespace-pre-wrap break-words"
      >
        {text}
      </div>
    </div>
  );
};

const sessionSnapshotCache = new BoundedSWRMap<{
  messages: ApiMessage[];
  runs: ApiRun[];
  taskProgress: ApiTaskProgress | null;
  contextUsage: import('../types/api').ApiSessionContextUsage | null;
  hasMoreRuns: boolean;
  totalRunsCount: number;
  oldestRunId: string | null;
  attachments: ApiAttachment[];
}>(20);

export const DialogueView: React.FC<DialogueViewProps> = ({
  identity,
  projects,
  onUpdateProjects,
  sessions,
  onUpdateSessions,
  onRefreshSessions,
  onRefreshKnowledge,
  onLoadProjectKnowledge,
  approvals,
  providers,
  agents = [],
  skills,
  facts,
  vulns,
  onToast,
  onNavigateToSettings,
  onOpenProject,
  embeddedProjectId,
  embeddedSessionId,
  onEmbeddedSessionChange,
  onEmbeddedWorkersChange,
  onEmbeddedContextUsageChange,
  embeddedOpenWorkerRequest,
  onOpenSessionFull,
}) => {
  const navigate = useNavigate();
  const { sessionId: routeSessionId } = useParams<{ sessionId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const canExecuteRun = hasPermission(identity, 'runs:execute');
  const canDecideApproval = hasPermission(identity, 'approvals:decide');
  const canExportReport = hasPermission(identity, 'reports:export');
  const canWriteProject = hasPermission(identity, 'projects:write');

  const isEmbedded = Boolean(embeddedProjectId);
  const activeSessionId = isEmbedded ? (embeddedSessionId ?? null) : (routeSessionId ?? null);
  const searchQuery = isEmbedded ? '' : searchParams.get('q') || '';
  const projectScope = searchParams.get('project');
  const selectedProjectId = isEmbedded
    ? (embeddedProjectId ?? null)
    : projectScope && projectScope !== 'none'
      ? projectScope
      : null;
  const [promptInput, setPromptInput] = useState('');
  const [projectFormModal, setProjectFormModal] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    project?: ProjectRecord | null;
    source?: 'hero' | 'session' | 'peek';
  }>({ open: false, mode: 'create' });

  const updateDialogueSearch = useCallback(
    (updates: Record<string, string | null>) => {
      setSearchParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          Object.entries(updates).forEach(([key, value]) => {
            if (value === null || value === '') next.delete(key);
            else next.set(key, value);
          });
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const setSearchQuery = (value: string) => updateDialogueSearch({ q: value });
  const setSelectedProjectId = (projectId: string | null) => {
    if (isEmbedded) return;
    updateDialogueSearch({ project: projectId || 'none' });
  };

  // Queued local files for Hero (before session creation) & uploaded attachment IDs for active session
  const [heroPendingFiles, setHeroPendingFiles] = useState<File[]>([]);
  const [pendingAttachmentIds, setPendingAttachmentIds] = useState<string[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState<File[]>([]);
  const [pendingAttachmentFiles, setPendingAttachmentFiles] = useState<Record<string, File>>({});
  const uploadingFilesRef = useRef(new Set<File>());
  const uploadingFile = uploadingFiles.length > 0;

  const [selectedPolicy, setSelectedPolicy] =
    useState<(typeof APPROVAL_POLICIES)[number]>(DEFAULT_APPROVAL_POLICY);
  const [policySaving, setPolicySaving] = useState(false);
  const [policySaveMessage, setPolicySaveMessage] = useState('');
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [sideQuestionOpen, setSideQuestionOpen] = useState(false);
  const [liveWorkerBatches, setLiveWorkerBatches] = useState<Record<string, WorkerBatchViewData>>(
    {},
  );
  const [liveWorkerRunMap, setLiveWorkerRunMap] = useState<Record<string, string[]>>({});
  const [workerPanelState, setWorkerPanelState] = useState<{
    batchId: string;
    batch: WorkerBatchViewData;
    workerId: string;
  } | null>(null);
  const [loadingWorkerToolId, setLoadingWorkerToolId] = useState<string | null>(null);
  useEffect(() => {
    setWorkerPanelState(null);
  }, [activeSessionId]);
  const [sideQuestionInitial, setSideQuestionInitial] = useState<string | null>(null);

  // Available models from enabled providers
  const availableModels = useMemo(() => {
    const items: {
      providerId: string;
      protocol: 'openai' | 'anthropic' | 'azure';
      baseUrl: string;
      modelId: string;
      modelName: string;
      label: string;
      tokens: number;
      desc: string;
      rawDesc: string;
      reasoningMode: ModelReasoningMode;
      isDefault: boolean;
    }[] = [];
    providers
      .filter((p) => p.enabled)
      .forEach((p) => {
        p.models
          .filter((m) => m.enabled !== false)
          .forEach((m) => {
            const modelName = m.alias || m.id;
            items.push({
              providerId: p.id,
              protocol: p.protocol,
              baseUrl: p.baseUrl,
              modelId: m.id,
              modelName,
              label: `${p.name} / ${modelName}`,
              tokens: m.tokens || 128000,
              desc: `${m.desc || m.id} · ${Math.round((m.tokens || 128000) / 1000)}k`,
              rawDesc: m.desc || '',
              reasoningMode: m.reasoningMode || 'auto',
              isDefault: Boolean(p.isDefault && m.isDefault),
            });
          });
      });
    return items;
  }, [providers]);

  const [selectedModelKey, setSelectedModelKey] = useState<string>('');
  const [selectedThinkingLevel, setSelectedThinkingLevel] = useState<ThinkingLevel>(() => {
    try {
      const saved = localStorage.getItem('sd-thinking-level');
      if (saved === 'off' || saved === 'low' || saved === 'medium' || saved === 'high') {
        return saved;
      }
    } catch {
      // Ignore storage access failures.
    }
    return 'medium';
  });

  const handleSelectThinkingLevel = useCallback((next: ThinkingLevel) => {
    setSelectedThinkingLevel(next);
    try {
      localStorage.setItem('sd-thinking-level', next);
    } catch {
      // Ignore storage access failures.
    }
  }, []);

  useEffect(() => {
    if (availableModels.length === 0) {
      setSelectedModelKey('');
      return;
    }
    const exists = availableModels.some(
      (m) => `${m.providerId}::${m.modelId}` === selectedModelKey
    );
    if (!exists) {
      const def = availableModels.find((m) => m.isDefault) || availableModels[0];
      setSelectedModelKey(`${def.providerId}::${def.modelId}`);
    }
  }, [availableModels, selectedModelKey]);

  const selectedModelMeta = useMemo(() => {
    return (
      availableModels.find((m) => `${m.providerId}::${m.modelId}` === selectedModelKey) ||
      availableModels[0] ||
      null
    );
  }, [availableModels, selectedModelKey]);

  const selectedModelReasoningCapability = useMemo<'multi' | 'toggle' | 'none'>(() => {
    if (!selectedModelMeta) return 'none';
    return inferModelReasoningMode({
      protocol: selectedModelMeta.protocol,
      providerId: selectedModelMeta.providerId,
      baseUrl: selectedModelMeta.baseUrl,
      modelId: selectedModelMeta.modelId,
      alias: selectedModelMeta.modelName,
      desc: selectedModelMeta.rawDesc,
      reasoningMode: selectedModelMeta.reasoningMode,
    });
  }, [selectedModelMeta]);

  const enabledSkills = useMemo(() => skills.filter((s) => s.enabled), [skills]);
  const [skillMention, setSkillMention] = useState<MentionTriggerState | null>(null);
  const [skillMentionIndex, setSkillMentionIndex] = useState(0);
  const [mentionCategory, setMentionCategory] = useState<MentionCategoryFilter>('all');
  const [projectMentionItems, setProjectMentionItems] = useState<ApiProjectMentionItem[]>([]);
  const [loadingProjectMentions, setLoadingProjectMentions] = useState(false);
  const [selectedSkillPreview, setSelectedSkillPreview] = useState<ApiResource | null>(null);
  const [quoteModal, setQuoteModal] = useState<{
    id: string;
    text: string;
    note: string;
    editable: boolean;
  } | null>(null);

  const handleAddQuoteReference = useCallback(
    (payload: { text: string; messageId?: string; role?: 'user' | 'assistant'; note?: string }) => {
      const cleaned = payload.text.trim();
      if (!cleaned) return;
      promptInputRef.current?.insertMention(
        {
          kind: 'quote',
          id: `quote-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          label: 'Quote',
          text: cleaned.slice(0, 8000),
          ...(payload.note?.trim() ? { note: payload.note.trim().slice(0, 2000) } : {}),
          ...(payload.messageId ? { messageId: payload.messageId } : {}),
          ...(payload.role ? { role: payload.role } : {}),
        },
        0,
      );
    },
    [],
  );
  const getSkillDescription = (sk: ApiResource): string => {
    const cfg = (sk.config || {}) as Record<string, unknown>;
    return typeof cfg.description === 'string' ? cfg.description : '';
  };

  const extractMentionedSkillIds = useCallback(
    (text: string): string[] => {
      if (!text || enabledSkills.length === 0) return [];
      const found: string[] = [];
      for (const sk of enabledSkills) {
        const escaped = sk.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?:^|\\s)@(?:技能:)?${escaped}(?=$|\\s|[，。！？,.!?;；:：])`, 'i');
        if (re.test(text)) {
          found.push(sk.id);
        }
      }
      return found;
    },
    [enabledSkills]
  );

  const [defaultAgentId, setDefaultAgentId] = useState<string | null>(null);
  const readStoredSessionAgent = useCallback((sid: string | null): string | null => {
    try {
      return window.localStorage.getItem(`sf.dialogue.agent.${sid || '__new__'}`) || null;
    } catch {
      return null;
    }
  }, []);
  const writeStoredSessionAgent = useCallback((sid: string | null, agentId: string | null) => {
    try {
      const key = `sf.dialogue.agent.${sid || '__new__'}`;
      if (agentId) {
        window.localStorage.setItem(key, agentId);
      } else {
        window.localStorage.removeItem(key);
      }
    } catch {
      // ignore storage quota errors
    }
  }, []);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(() =>
    readStoredSessionAgent(routeSessionId ?? null),
  );
  const lastSyncedAgentSessionRef = useRef<string | null>(null);
  useEffect(() => {
    const stored = readStoredSessionAgent(activeSessionId);
    if (stored) {
      lastSyncedAgentSessionRef.current = activeSessionId;
      setSelectedAgentId(stored);
    } else if (!activeSessionId) {
      lastSyncedAgentSessionRef.current = null;
      setSelectedAgentId(null);
    } else {
      lastSyncedAgentSessionRef.current = null;
    }
  }, [activeSessionId, readStoredSessionAgent]);
  const enabledAgents = useMemo(() => {
    const list = agents.filter((a) => {
      const cfg = (a.config || {}) as Record<string, unknown>;
      return a.enabled && !cfg.archived && cfg.agentRole !== 'sub';
    });
    return [...list].sort((a, b) => {
      const aDef = a.id === defaultAgentId ? 1 : 0;
      const bDef = b.id === defaultAgentId ? 1 : 0;
      return bDef - aDef;
    });
  }, [agents, defaultAgentId]);

  useEffect(() => {
    let alive = true;
    void apiClient
      .get<{ agent?: { id: string } }>('/api/v1/agents/main')
      .then((res) => {
        if (alive && res?.agent?.id) setDefaultAgentId(res.agent.id);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [agents.length]);

  const selectedAgent = useMemo(() => {
    if (enabledAgents.length === 0) return null;
    if (selectedAgentId) {
      const explicit = enabledAgents.find((a) => a.id === selectedAgentId);
      if (explicit) return explicit;
    }
    if (defaultAgentId) {
      const def = enabledAgents.find((a) => a.id === defaultAgentId);
      if (def) return def;
    }
    return enabledAgents[0];
  }, [enabledAgents, selectedAgentId, defaultAgentId]);

  // Dropdown & Context menu states
  const [openDropdown, setOpenDropdown] = useState<
    | 'project'
    | 'session-project'
    | 'peek-project'
    | 'attach'
    | 'policy'
    | 'role'
    | 'model'
    | 'thinking'
    | null
  >(null);
  const [switchingSessionProject, setSwitchingSessionProject] = useState(false);
  const [pendingProjectSwitch, setPendingProjectSwitch] = useState<{
    projectId: string | null;
    projectName: string;
  } | null>(null);
  const [pendingRoleSwitch, setPendingRoleSwitch] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [peekProjectId, setPeekProjectId] = useState<string | null>(null);
  const [sessionContextMenu, setSessionContextMenu] = useState<{
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const [projectContextMenu, setProjectContextMenu] = useState<{
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [initialUiPrefs] = useState<DialogueUiPrefs>(loadDialogueUiPrefs);

  // Three-layer sidebar collapse states
  const [pinnedExpanded, setPinnedExpanded] = useState(
    () => initialUiPrefs.pinnedExpanded ?? true
  );
  const [projectsExpanded, setProjectsExpanded] = useState(
    () => initialUiPrefs.projectsExpanded ?? true
  );
  const [recentExpanded, setRecentExpanded] = useState(
    () => initialUiPrefs.recentExpanded ?? true
  );
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>(
    () => initialUiPrefs.expandedProjects ?? {}
  );
  const [pinnedProjectIds, setPinnedProjectIds] =
    useState<string[]>(loadPinnedProjectIds);
  const [sidebarViewMode, setSidebarViewMode] = useState<'time' | 'project'>(() => {
    try {
      const saved = window.localStorage.getItem('sentinelforge.dialogue.sidebarMode');
      return saved === 'time' ? 'time' : 'project';
    } catch {
      return 'project';
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem('sentinelforge.dialogue.sidebarMode', sidebarViewMode);
    } catch {
      // ignore storage errors
    }
  }, [sidebarViewMode]);

  // Live snapshot, tools, attachments & SSE state for active session
  const [snapshotMessages, setSnapshotMessages] = useState<ApiMessage[]>([]);
  const [snapshotRuns, setSnapshotRuns] = useState<ApiRun[]>([]);
  const [snapshotTaskProgress, setSnapshotTaskProgress] = useState<ApiTaskProgress | null>(null);
  const [snapshotContextUsage, setSnapshotContextUsage] = useState<
    import('../types/api').ApiSessionContextUsage | null
  >(null);
  const [taskProgressOpen, setTaskProgressOpen] = useState(true);
  const [hasMoreRuns, setHasMoreRuns] = useState(false);
  const [totalRunsCount, setTotalRunsCount] = useState(0);
  const [oldestRunId, setOldestRunId] = useState<string | null>(null);
  const [loadingOlderRuns, setLoadingOlderRuns] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [sessionAttachments, setSessionAttachments] = useState<ApiAttachment[]>([]);
  const [runToolsMap, setRunToolsMap] = useState<Record<string, ApiRunToolRecord[]>>({});
  const toolFetchInFlightRef = useRef<Set<string>>(new Set());
  const toolFetchLastAtRef = useRef<Map<string, number>>(new Map());
  const toolFetchTimerRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const olderSentinelRef = useRef<HTMLDivElement>(null);
  const loadingOlderRef = useRef(false);
  const [streamingContent, setStreamingContent] = useState<Record<string, string>>({});
  const [streamingReasoning, setStreamingReasoning] = useState<Record<string, string>>({});
  const [livePhaseNote, setLivePhaseNote] = useState<Record<string, string>>({});
  const [sseStatus, setSseStatus] = useState<'idle' | 'connected' | 'reconnecting' | 'error'>(
    'idle'
  );
  const [sseErrorText, setSseErrorText] = useState<string | null>(null);

  const [sendingRun, setSendingRun] = useState(false);
  const [controllingRunId, setControllingRunId] = useState<string | null>(null);
  const [pendingRetryRunId, setPendingRetryRunId] = useState<string | null>(null);
  const [approvalReasonMap, setApprovalReasonMap] = useState<Record<string, string>>({});
  const [decidingApprovalId, setDecidingApprovalId] = useState<string | null>(null);
  const [optimisticApprovalDecisions, setOptimisticApprovalDecisions] = useState<
    Record<string, 'approve' | 'reject'>
  >({});
  const [askUserDrafts, setAskUserDrafts] = useState<
    Record<string, Record<string, { selected: string[]; customText: string }>>
  >({});
  const [submittingAskCallId, setSubmittingAskCallId] = useState<string | null>(null);

  const [expandedRunProcess, setExpandedRunProcess] = useState<Record<string, boolean>>({});
  const [expandedRunKnowledge, setExpandedRunKnowledge] = useState<Record<string, boolean>>({});
  const [isDragging, setIsDragging] = useState(false);
  const [projectDrawerOpen, setProjectDrawerOpen] = useState<boolean>(() => {
    if (typeof initialUiPrefs.projectDrawerOpen === 'boolean') {
      return initialUiPrefs.projectDrawerOpen;
    }
    return typeof window !== 'undefined' ? window.innerWidth >= 1280 : true;
  });
  const [projectOverviewModalOpen, setProjectOverviewModalOpen] = useState(false);
  const [mobileSessionsOpen, setMobileSessionsOpen] = useState(false);

  useEffect(() => {
    setMobileSessionsOpen(false);
  }, [activeSessionId]);
  const [contextVulnsOpen, setContextVulnsOpen] = useState(
    () => initialUiPrefs.contextVulnsOpen ?? true
  );
  const [contextIntelOpen, setContextIntelOpen] = useState(false);
  const [contextFactsOpen, setContextFactsOpen] = useState(
    () => initialUiPrefs.contextFactsOpen ?? false
  );
  const [contextFilesOpen, setContextFilesOpen] = useState(
    () => initialUiPrefs.contextFilesOpen ?? false
  );
  const [contextReportsOpen, setContextReportsOpen] = useState(
    () => initialUiPrefs.contextReportsOpen ?? false
  );
  const [contextBriefExpanded, setContextBriefExpanded] = useState(false);
  const [activeProjectIntelligence, setActiveProjectIntelligence] = useState<
    ApiProjectIntelligenceItem[]
  >([]);
  const [expandAllContextVulns, setExpandAllContextVulns] = useState(false);
  const [expandAllContextFacts, setExpandAllContextFacts] = useState(false);
  const [expandAllContextReports, setExpandAllContextReports] = useState(false);
  const [expandAllContextFiles, setExpandAllContextFiles] = useState(false);
  const [activeProjectFiles, setActiveProjectFiles] = useState<ApiProjectFile[]>([]);
  const [activeProjectReports, setActiveProjectReports] = useState<ApiProjectReport[]>([]);
  const [selectedContextReport, setSelectedContextReport] = useState<ApiProjectReportDetail | null>(
    null
  );
  const [contextReportExporting, setContextReportExporting] = useState<'docx' | 'md' | 'pdf' | null>(
    null
  );
  const [contextVulnSort, setContextVulnSort] = useState<'severity' | 'recent'>('severity');
  const [contextVulnSeverityFilter, setContextVulnSeverityFilter] = useState<
    ProjectVulnerabilityItem['severity'] | null
  >(null);
  const [contextFactSort, setContextFactSort] = useState<'pinned' | 'recent'>('pinned');
  const [contextFactCategoryFilter, setContextFactCategoryFilter] = useState<
    ProjectFactItem['category'] | null
  >(null);
  const [selectedContextVuln, setSelectedContextVuln] =
    useState<ProjectVulnerabilityItem | null>(null);
  const [selectedContextFact, setSelectedContextFact] =
    useState<ProjectFactItem | null>(null);

  const handleInspectReference = useCallback(
    (target: InspectableReferenceTarget, editableQuote = false) => {
      if (target.kind === 'file') return;
      if (target.kind === 'quote') {
        setQuoteModal({
          id: target.id || `quote-view-${Date.now()}`,
          text: target.text || target.label,
          note: target.note || '',
          editable: editableQuote,
        });
        return;
      }
      if (target.kind === 'skill') {
        const matched =
          skills.find((s) => (target.id && s.id === target.id) || s.name === target.label) || null;
        if (matched) {
          setSelectedSkillPreview(matched);
        }
        return;
      }
      if (target.kind === 'finding') {
        const matched =
          vulns.find((v) => (target.id && v.id === target.id) || v.title === target.label) || null;
        if (matched) {
          setSelectedContextVuln(matched);
        } else {
          onToast({
            title: '未找到漏洞详情',
            message: '该漏洞可能已被删除或不在当前视图列表中。',
            variant: 'info',
          });
        }
        return;
      }
      if (target.kind === 'fact') {
        const matched =
          facts.find(
            (f) =>
              (target.id && (f.id === target.id || f.fact_key === target.id)) ||
              f.summary === target.label ||
              f.fact_key === target.label,
          ) || null;
        if (matched) {
          setSelectedContextFact(matched);
        } else {
          onToast({
            title: '未找到事实详情',
            message: '该评估事实可能已被删除或不在当前视图列表中。',
            variant: 'info',
          });
        }
        return;
      }
      if (target.kind === 'report') {
        const matchedReport =
          activeProjectReports.find((r) => r.id === target.id) ||
          activeProjectReports.find((r) => r.title === target.label);
        const reportId = target.id || matchedReport?.id;
        if (!reportId) {
          onToast({
            title: '未找到报告',
            message: '无法定位该报告记录。',
            variant: 'info',
          });
          return;
        }
        if (matchedReport && matchedReport.currentVersion === 0) {
          navigate(projectReportPath(matchedReport.projectId, matchedReport.id));
          return;
        }
        void apiClient
          .get<ApiProjectReportDetail>(`/api/v1/reports/${encodeURIComponent(reportId)}`)
          .then((detail) => {
            if (!detail.versions.length || !detail.versions[0]?.markdownContent?.trim()) {
              navigate(projectReportPath(detail.projectId, detail.id));
              return;
            }
            setSelectedContextReport(detail);
          })
          .catch((err) =>
            onToast({
              title: '读取报告失败',
              message: err instanceof ApiError ? err.message : '无法加载报告详情',
              variant: 'error',
            }),
          );
      }
    },
    [skills, vulns, facts, activeProjectReports, onToast],
  );

  const handleInspectInlineChip = useCallback(
    (chip: InlineMentionChip) => {
      handleInspectReference(
        {
          kind: chip.kind,
          id: chip.id,
          label: chip.label,
          text: chip.text,
          note: chip.note,
        },
        chip.kind === 'quote',
      );
    },
    [handleInspectReference],
  );
  const [exportTargetSessionId, setExportTargetSessionId] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'md' | 'json' | 'zip' | null>(null);
  const [canScrollDown, setCanScrollDown] = useState(false);
  const [isRenamingHeader, setIsRenamingHeader] = useState(false);
  const [headerRenameDraft, setHeaderRenameDraft] = useState('');
  const [previewImage, setPreviewImage] = useState<{ url: string; filename: string } | null>(null);

  useEffect(() => {
    if (!previewImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewImage(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewImage]);

  useEffect(() => {
    setIsRenamingHeader(false);
  }, [activeSessionId]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptInputRef = useRef<RichMentionInputHandle>(null);
  const threadContentRef = useRef<HTMLDivElement>(null);
  const threadScrollRef = useRef<HTMLDivElement>(null);
  const followThreadRef = useRef(true);
  const currentSessionRef = useRef(activeSessionId);
  const previousRunStatusesRef = useRef(new Map<string, ExecutionState>());
  const sendingRunRef = useRef(false);
  const pendingRequestRef = useRef<{ signature: string; requestId: string } | null>(null);

  useLayoutEffect(() => {
    currentSessionRef.current = activeSessionId;
    followThreadRef.current = true;
    setCanScrollDown(false);
    setPendingAttachmentIds([]);
    setPendingAttachmentFiles({});
  }, [activeSessionId]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId && !s.archived) || null,
    [sessions, activeSessionId]
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(
        PINNED_PROJECTS_STORAGE_KEY,
        JSON.stringify(pinnedProjectIds)
      );
    } catch {
      // Keep the in-memory preference when browser storage is unavailable.
    }
  }, [pinnedProjectIds]);

  useEffect(() => {
    try {
      const nextPrefs: DialogueUiPrefs = {
        pinnedExpanded,
        projectsExpanded,
        recentExpanded,
        expandedProjects,
        projectDrawerOpen,
        contextVulnsOpen,
        contextFactsOpen,
        contextReportsOpen,
        contextFilesOpen,
      };
      window.localStorage.setItem(
        DIALOGUE_UI_PREFS_STORAGE_KEY,
        JSON.stringify(nextPrefs)
      );
    } catch {
      // Keep in-memory preferences when browser storage is unavailable.
    }
  }, [
    pinnedExpanded,
    projectsExpanded,
    recentExpanded,
    expandedProjects,
    projectDrawerOpen,
    contextVulnsOpen,
    contextFactsOpen,
    contextReportsOpen,
    contextFilesOpen,
  ]);

  useEffect(() => {
    setPolicySaveMessage('');
  }, [activeSessionId]);

  useEffect(() => {
    if (!activeSession) return;
    const persisted =
      APPROVAL_POLICIES.find((policy) => policy.id === activeSession.approvalPolicy) ||
      DEFAULT_APPROVAL_POLICY;
    setSelectedPolicy((current) => (current.id === persisted.id ? current : persisted));
  }, [activeSession?.id, activeSession?.approvalPolicy]);

  const handleApprovalPolicyChange = async (
    policy: (typeof APPROVAL_POLICIES)[number],
  ) => {
    setOpenDropdown(null);
    if (policy.id === selectedPolicy.id || policySaving) return;

    const sessionId = activeSessionId;
    const previousPolicy = selectedPolicy;
    setSelectedPolicy(policy);
    setPolicySaveMessage(`正在保存${policy.title}审批策略`);
    setPolicySaving(true);

    if (!sessionId) {
      setPolicySaveMessage(`新对话将使用${policy.title}审批策略`);
      setPolicySaving(false);
      return;
    }

    onUpdateSessions((current) =>
      current.map((session) =>
        session.id === sessionId ? { ...session, approvalPolicy: policy.id } : session,
      ),
    );

    try {
      const updated = await apiClient.patch<ApiSession>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
        {
          approvalPolicy: policy.id,
        },
      );
      onUpdateSessions((current) =>
        current.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                approvalPolicy: updated.approvalPolicy || policy.id,
                updatedAt: updated.updatedAt,
              }
            : session,
        ),
      );
      if (currentSessionRef.current === sessionId) {
        setPolicySaveMessage(`已保存${policy.title}审批策略`);
      }
    } catch (err) {
      setSelectedPolicy(previousPolicy);
      onUpdateSessions((current) =>
        current.map((session) =>
          session.id === sessionId
            ? { ...session, approvalPolicy: previousPolicy.id }
            : session,
        ),
      );
      const message = err instanceof ApiError ? err.message : '审批策略保存失败';
      setPolicySaveMessage(message);
      onToast({
        title: '审批策略保存失败',
        message,
        variant: 'error',
      });
    } finally {
      setPolicySaving(false);
    }
  };

  const projectById = useMemo(() => {
    const map = new Map<string, ProjectRecord>();
    projects.forEach((p) => map.set(p.id, p));
    return map;
  }, [projects]);

  const selectedProjectObj = useMemo(() => {
    if (!selectedProjectId) return null;
    return projectById.get(selectedProjectId) || null;
  }, [selectedProjectId, projectById]);

  const activeSessionProject = useMemo(() => {
    if (!activeSession) return selectedProjectObj;
    if (activeSession.projectId) return projectById.get(activeSession.projectId) || null;
    return null;
  }, [activeSession, selectedProjectObj, projectById]);

  useEffect(() => {
    const targetProjectId = activeSessionProject?.id;
    // Clear project-scoped references when switching to another project or standalone session
    promptInputRef.current?.clearProjectMentions();
    if (!targetProjectId) {
      setProjectMentionItems([]);
      setLoadingProjectMentions(false);
      return;
    }
    let cancelled = false;
    setLoadingProjectMentions(true);
    apiClient
      .get<{ projectId: string; items: ApiProjectMentionItem[] }>(
        `/api/v1/projects/${encodeURIComponent(targetProjectId)}/mention-items`,
      )
      .then((res) => {
        if (!cancelled) {
          setProjectMentionItems(Array.isArray(res.items) ? res.items : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProjectMentionItems([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingProjectMentions(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionProject?.id]);

  const unifiedMentionItems = useMemo<UnifiedMentionItem[]>(() => {
    if (!skillMention) return [];
    const q = skillMention.query.trim().toLowerCase();
    const skillEntries: UnifiedMentionItem[] = enabledSkills.map((sk) => ({
      kind: 'skill',
      id: sk.id,
      title: sk.name,
      subtitle: getSkillDescription(sk),
      badge: '技能',
    }));
    const combined: UnifiedMentionItem[] = [
      ...(activeSessionProject ? projectMentionItems : []),
      ...skillEntries,
    ];
    return combined.filter((item) => {
      if (mentionCategory !== 'all' && item.kind !== mentionCategory) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.badge || '').toLowerCase().includes(q)
      );
    });
  }, [skillMention, enabledSkills, activeSessionProject, projectMentionItems, mentionCategory]);

  const applyUnifiedMention = (item: UnifiedMentionItem) => {
    const replaceLength = skillMention?.replaceLength ?? 0;
    const version =
      item.kind === 'report' && item.meta && typeof item.meta.currentVersion === 'number'
        ? item.meta.currentVersion
        : undefined;
    promptInputRef.current?.insertMention(
      {
        kind: item.kind,
        id: item.id,
        label: item.title,
        ...(version !== undefined ? { version } : {}),
      },
      replaceLength,
    );
    setSkillMention(null);
  };

  const effectiveOverviewProject = useMemo(() => {
    if (peekProjectId) {
      const peeked = projectById.get(peekProjectId);
      if (peeked) return peeked;
    }
    return activeSessionProject;
  }, [activeSessionProject, peekProjectId, projectById]);

  useEffect(() => {
    const ids = new Set([activeSessionProject?.id, effectiveOverviewProject?.id]);
    for (const id of ids) {
      if (id)
        void onLoadProjectKnowledge(id).catch((error) =>
          onToast({
            title: '项目知识加载失败',
            message: error instanceof Error ? error.message : '请重试',
            variant: 'error',
          }),
        );
    }
  }, [activeSessionProject?.id, effectiveOverviewProject?.id, onLoadProjectKnowledge, onToast]);

  const isPeekingOtherProject = Boolean(
    effectiveOverviewProject && effectiveOverviewProject.id !== activeSessionProject?.id
  );

  useEffect(() => {
    setPeekProjectId(null);
  }, [activeSessionId]);

  const activeSessionHasBusyRun = useMemo(() => {
    if (!activeSession) return false;
    if (
      snapshotRuns.some((r) =>
        ['queued', 'running', 'awaiting_approval', 'pausing', 'cancelling'].includes(r.status)
      )
    ) {
      return true;
    }
    return ['queued', 'running', 'awaiting_approval', 'pausing', 'cancelling'].includes(
      activeSession.status
    );
  }, [activeSession, snapshotRuns]);

  const handleChangeSessionProject = async (nextProjectId: string | null) => {
    if (!activeSession || switchingSessionProject) return;
    if (nextProjectId === (activeSession.projectId || null)) {
      setOpenDropdown(null);
      return;
    }
    if (activeSessionHasBusyRun) {
      onToast({
        title: '无法切换项目',
        message: '任务执行中暂不支持切换绑定项目，请等待本轮结束后再试。',
        variant: 'error',
      });
      setOpenDropdown(null);
      return;
    }
    const sessionId = activeSession.id;
    const prevProjectId = activeSession.projectId || null;
    const prevProjectName = activeSession.project;
    const nextProject = nextProjectId ? projectById.get(nextProjectId) || null : null;

    setSwitchingSessionProject(true);
    setPeekProjectId(null);
    setOpenDropdown(null);
    setPendingProjectSwitch(null);

    await runOptimistic({
      snapshot: () => ({ prevProjectId, prevProjectName }),
      apply: () => {
        onUpdateSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  projectId: nextProjectId,
                  project: nextProject ? nextProject.name : '独立安全对话',
                }
              : s
          )
        );
        navigate(sessionPath(sessionId, nextProjectId), { replace: true });
      },
      request: () =>
        apiClient.patch<ApiSession>(
          `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
          { projectId: nextProjectId }
        ),
      onSuccess: (updated) => {
        onUpdateSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  projectId: updated.projectId ?? nextProjectId,
                  project: nextProject ? nextProject.name : '独立安全对话',
                  updatedAt: updated.updatedAt || s.updatedAt,
                }
              : s
          )
        );
        onToast({
          title: '会话项目已更新',
          message: nextProject
            ? `当前对话已绑定到「${nextProject.name}」。`
            : '已切换为独立安全对话（无项目绑定）。',
        });
      },
      rollback: (prev) => {
        onUpdateSessions((list) =>
          list.map((s) =>
            s.id === sessionId
              ? { ...s, projectId: prev.prevProjectId, project: prev.prevProjectName }
              : s
          )
        );
        navigate(sessionPath(sessionId, prev.prevProjectId), { replace: true });
      },
      onError: (err) => {
        onToast({
          title: '切换项目失败',
          message: err instanceof ApiError ? err.message : '无法更新会话绑定项目',
          variant: 'error',
        });
      },
    });
    setSwitchingSessionProject(false);
  };

  const latestRun = useMemo(() => {
    if (snapshotRuns.length > 0) {
      return snapshotRuns[snapshotRuns.length - 1];
    }
    return activeSession?.latestRun || null;
  }, [snapshotRuns, activeSession]);

  const activePendingApprovals = useMemo(() => {
    if (!activeSessionId) return [];
    return approvals.filter(
      (a) => a.sessionId === activeSessionId && a.status === 'pending'
    );
  }, [approvals, activeSessionId]);

  const dialogueRunGroups = useMemo<DialogueRunGroup[]>(() => {
    const orderedRuns = [
      ...(snapshotRuns.length > 0 ? snapshotRuns : latestRun ? [latestRun] : []),
    ].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
        a.id.localeCompare(b.id)
    );
    if (orderedRuns.length === 0) return [];

    const groups = new Map<
      string,
      {
        run: ApiRun;
        messages: ApiMessage[];
      }
    >();
    orderedRuns.forEach((run) => groups.set(run.id, { run, messages: [] }));

    const orderedMessages = [...snapshotMessages].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
        a.id.localeCompare(b.id)
    );
    for (const message of orderedMessages) {
      const idRun = orderedRuns.find((run) => message.id.startsWith(`${run.id}:`));
      const directRun =
        (message.runId && groups.has(message.runId) ? message.runId : null) ||
        idRun?.id ||
        [...orderedRuns]
          .reverse()
          .find(
            (run) =>
              new Date(run.createdAt).getTime() <= new Date(message.createdAt).getTime()
          )?.id ||
        orderedRuns[0].id;
      groups.get(directRun)?.messages.push(message);
    }

    return orderedRuns.map((run) => {
      const messages = groups.get(run.id)?.messages || [];
      const allUserMessages = messages.filter((message) => message.role === 'user');
      const primaryPrompt =
        allUserMessages.find((message) => message.id === `${run.id}:user`) ||
        allUserMessages[0] ||
        null;
      const prompts = primaryPrompt ? [primaryPrompt] : [];
      const assistants = messages.filter(
        (message) => message.role === 'assistant' && message.content.trim()
      );
      const finalMessage = assistants.at(-1) || null;
      const completedAssistantIds = new Set(finalMessage ? [finalMessage.id] : []);
      const tools = runToolsMap[run.id] || [];
      const toolMessages = messages.filter(
        (message) => message.role === 'tool' && message.content.trim()
      );
      return {
        run,
        prompts,
        processMessages: messages.filter(
          (message) =>
            (message.role === 'user' && message.id !== primaryPrompt?.id) ||
            (message.role === 'system' && message.content.trim().length > 0) ||
            (message.role === 'assistant' &&
              !completedAssistantIds.has(message.id) &&
              Boolean(message.content.trim() || message.reasoning?.trim()))
        ),
        finalMessage,
        tools,
        legacyToolMessages: tools.length > 0 ? [] : toolMessages,
      };
    });
  }, [snapshotMessages, snapshotRuns, latestRun, runToolsMap]);

  const activePendingAskUser = useMemo(() => {
    for (let i = dialogueRunGroups.length - 1; i >= 0; i--) {
      const group = dialogueRunGroups[i];
      const tool = group.tools.find(
        (t) =>
          (t.toolName === 'ask_user' || t.name === 'ask_user') &&
          t.status === 'awaiting_approval'
      );
      if (tool) return { runId: group.run.id, tool };
    }
    return null;
  }, [dialogueRunGroups]);

  useEffect(() => {
    const nextStatuses = new Map<string, ExecutionState>();
    const expandRunIds: string[] = [];
    const collapseRunIds: string[] = [];

    for (const { run } of dialogueRunGroups) {
      const previousStatus = previousRunStatusesRef.current.get(run.id);
      const wasActive =
        previousStatus !== undefined && ACTIVE_RUN_PROCESS_STATUS_SET.has(previousStatus);
      const isActive = ACTIVE_RUN_PROCESS_STATUS_SET.has(run.status);
      if (!wasActive && isActive) expandRunIds.push(run.id);
      if (wasActive && !isActive) collapseRunIds.push(run.id);
      nextStatuses.set(run.id, run.status);
    }
    previousRunStatusesRef.current = nextStatuses;

    if (expandRunIds.length === 0 && collapseRunIds.length === 0) return;
    setExpandedRunProcess((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const runId of expandRunIds) {
        if (next[runId] === true) continue;
        next[runId] = true;
        changed = true;
      }
      for (const runId of collapseRunIds) {
        if (next[runId] === false) continue;
        next[runId] = false;
        changed = true;
      }
      return changed ? next : previous;
    });
  }, [dialogueRunGroups]);

  // Keep selectedProjectId valid when projects load (do not auto-bind a project when none is selected)
  useEffect(() => {
    if (isEmbedded || projects.length === 0) return;
    if (selectedProjectId && !projectById.has(selectedProjectId)) {
      updateDialogueSearch({ project: null });
    }
  }, [isEmbedded, projects, selectedProjectId, projectById, updateDialogueSearch]);

  useEffect(() => {
    if (!activeSessionId || sessions.length === 0) return;
    if (sessions.some((session) => session.id === activeSessionId && !session.archived)) return;
    if (isEmbedded) {
      onEmbeddedSessionChange?.(null);
      return;
    }
    navigate(sessionPath(null, null), { replace: true });
    onToast({
      title: '会话不存在或已归档',
      message: '已返回对话列表。',
      variant: 'error',
    });
  }, [isEmbedded, activeSessionId, sessions, navigate, onEmbeddedSessionChange, onToast]);

  // Close popovers & context menus outside click / Escape / blur
  useEffect(() => {
    const closeIfOutside = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (!target || !target.closest('[data-dialogue-popover="true"]')) {
        setOpenDropdown(null);
        setSessionContextMenu(null);
        setProjectContextMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenDropdown(null);
        setSessionContextMenu(null);
        setProjectContextMenu(null);
        setExportTargetSessionId(null);
      }
    };
    const handleBlur = () => {
      setOpenDropdown(null);
      setSessionContextMenu(null);
      setProjectContextMenu(null);
    };
    document.addEventListener('mousedown', closeIfOutside);
    document.addEventListener('focusin', closeIfOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleBlur);
    return () => {
      document.removeEventListener('mousedown', closeIfOutside);
      document.removeEventListener('focusin', closeIfOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  const loadRunTools = useCallback(
    async (runId: string, options?: { force?: boolean }) => {
      const force = Boolean(options?.force);
      const now = Date.now();
      const lastAt = toolFetchLastAtRef.current.get(runId) ?? 0;
      const throttleMs = 1500;

      if (!force) {
        const remaining = throttleMs - (now - lastAt);
        if (remaining > 0) {
          if (!toolFetchTimerRef.current.has(runId)) {
            const timer = setTimeout(() => {
              toolFetchTimerRef.current.delete(runId);
              void loadRunTools(runId, { force: true });
            }, remaining);
            toolFetchTimerRef.current.set(runId, timer);
          }
          return;
        }
      }

      if (toolFetchInFlightRef.current.has(runId)) return;
      const pendingTimer = toolFetchTimerRef.current.get(runId);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        toolFetchTimerRef.current.delete(runId);
      }

      toolFetchInFlightRef.current.add(runId);
      toolFetchLastAtRef.current.set(runId, Date.now());
      try {
        const res = await apiClient.get<{ data: ApiRunToolRecord[] } | ApiRunToolRecord[]>(
          `/api/v1/runs/${encodeURIComponent(runId)}/tools?view=summary`
        );
        const list = Array.isArray(res) ? res : res?.data || [];
        setRunToolsMap((prev) => {
          const existingList = prev[runId] || [];
          const existingById = new Map(existingList.map((item) => [item.id, item]));
          const merged = list.map((item) => {
            const existing = existingById.get(item.id);
            if (existing?.detailLoaded && existing.status === item.status) {
              return {
                ...item,
                arguments: existing.arguments,
                output: existing.output,
                result: existing.result,
                argumentsTruncated: false,
                detailLoaded: true,
              };
            }
            return item;
          });
          return { ...prev, [runId]: merged };
        });
      } catch {
        // ignore non-fatal tool fetch errors
      } finally {
        toolFetchInFlightRef.current.delete(runId);
      }
    },
    []
  );

  const handleCopyMessage = useCallback(
    (key: string, text: string, label: string) => {
      if (!text.trim()) return;
      void copyToClipboard(text).then((ok) => {
        if (ok) {
          setCopiedKey(key);
          setTimeout(() => {
            setCopiedKey((prev) => (prev === key ? null : prev));
          }, 1800);
          onToast({ title: '已复制到剪贴板', message: label });
        } else {
          onToast({
            title: '复制失败',
            message: '浏览器阻止了剪贴板访问，请手动选中复制。',
            variant: 'error',
          });
        }
      });
    },
    [onToast]
  );

  const refreshActiveSnapshot = useCallback(
    async (sessionId: string, signal?: AbortSignal): Promise<number> => {
      const [snap, attRes] = await Promise.all([
        apiClient.json<ApiSessionSnapshot>(
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/snapshot?runLimit=8&includeToolMessages=false&includeReasoning=false`,
          { signal }
        ),
        apiClient
          .json<{ data: ApiAttachment[] } | ApiAttachment[]>(
            `/api/v1/sessions/${encodeURIComponent(sessionId)}/attachments?limit=30`,
            { signal }
          )
          .catch(() => [] as ApiAttachment[]),
      ]);
      if (signal?.aborted || currentSessionRef.current !== sessionId) return 0;
      const incomingMessages = Array.isArray(snap.messages) ? snap.messages : [];
      const incomingRuns = Array.isArray(snap.runs) ? snap.runs : [];
      setSnapshotMessages((prev) => {
        const pendingOptimistic = prev.filter(
          (m) =>
            isOptimisticId(m.id) &&
            !incomingMessages.some(
              (inc) => inc.role === 'user' && inc.content.trim() === m.content.trim()
            )
        );
        return pendingOptimistic.length > 0
          ? [...incomingMessages, ...pendingOptimistic]
          : incomingMessages;
      });
      setSnapshotRuns((prev) => {
        const hasRealActive = incomingRuns.some((r) => ACTIVE_RUN_PROCESS_STATUS_SET.has(r.status));
        const pendingOptimistic = hasRealActive
          ? []
          : prev.filter((r) => isOptimisticId(r.id) && r.conversationId === sessionId);
        return pendingOptimistic.length > 0
          ? [...incomingRuns, ...pendingOptimistic]
          : incomingRuns;
      });
      const atts = Array.isArray(attRes) ? attRes : attRes?.data || [];
      sessionSnapshotCache.set(sessionId, {
        messages: incomingMessages,
        runs: incomingRuns,
        taskProgress: snap.taskProgress ?? null,
        contextUsage: snap.contextUsage ?? null,
        hasMoreRuns: Boolean(snap.hasMoreRuns),
        totalRunsCount: typeof snap.totalRuns === 'number' ? snap.totalRuns : incomingRuns.length,
        oldestRunId: snap.oldestRunId ?? incomingRuns[0]?.id ?? null,
        attachments: atts,
      });
      if (lastSyncedAgentSessionRef.current !== sessionId && incomingRuns.length > 0) {
        lastSyncedAgentSessionRef.current = sessionId;
        const storedAgent = readStoredSessionAgent(sessionId);
        if (storedAgent) {
          setSelectedAgentId(storedAgent);
        } else {
          const latestRunWithAgent = [...incomingRuns].reverse().find((r) => Boolean(r.agentId));
          if (latestRunWithAgent?.agentId) {
            setSelectedAgentId(latestRunWithAgent.agentId);
          }
        }
      }
      setSnapshotTaskProgress(snap.taskProgress ?? null);
      setSnapshotContextUsage(snap.contextUsage ?? null);
      setHasMoreRuns(Boolean(snap.hasMoreRuns));
      setTotalRunsCount(typeof snap.totalRuns === 'number' ? snap.totalRuns : incomingRuns.length);
      setOldestRunId(snap.oldestRunId ?? incomingRuns[0]?.id ?? null);
      setSessionAttachments(atts);
      const activeRunIds = new Set(
        incomingRuns
          .filter((r) => ACTIVE_RUN_PROCESS_STATUS_SET.has(r.status))
          .map((r) => r.id)
      );
      const pruneInactive = (prev: Record<string, string>) => {
        const keys = Object.keys(prev);
        if (keys.every((k) => activeRunIds.has(k))) return prev;
        const next: Record<string, string> = {};
        for (const k of keys) {
          if (activeRunIds.has(k)) next[k] = prev[k];
        }
        return next;
      };
      setStreamingContent(pruneInactive);
      setStreamingReasoning(pruneInactive);
      setLivePhaseNote(pruneInactive);
      const lastRun = incomingRuns[incomingRuns.length - 1];
      if (lastRun) {
        void loadRunTools(lastRun.id, { force: true });
      }
      return typeof snap.cursor === 'number' ? snap.cursor : 0;
    },
    [loadRunTools]
  );

  const loadOlderRuns = useCallback(async () => {
    if (!activeSessionId || !hasMoreRuns || !oldestRunId || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    setLoadingOlderRuns(true);
    const sessionId = activeSessionId;
    const container = threadScrollRef.current;
    const prevScrollHeight = container?.scrollHeight ?? 0;
    const prevScrollTop = container?.scrollTop ?? 0;
    try {
      const snap = await apiClient.json<ApiSessionSnapshot>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/snapshot?runLimit=8&beforeRunId=${encodeURIComponent(oldestRunId)}&includeToolMessages=false&includeReasoning=false`
      );
      if (currentSessionRef.current !== sessionId) return;
      const olderRuns = Array.isArray(snap.runs) ? snap.runs : [];
      const olderMessages = Array.isArray(snap.messages) ? snap.messages : [];
      followThreadRef.current = false;
      setSnapshotRuns((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        const uniqueOlder = olderRuns.filter((r) => !seen.has(r.id));
        return uniqueOlder.length > 0 ? [...uniqueOlder, ...prev] : prev;
      });
      setSnapshotMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const uniqueOlder = olderMessages.filter((m) => !seen.has(m.id));
        return uniqueOlder.length > 0 ? [...uniqueOlder, ...prev] : prev;
      });
      setHasMoreRuns(Boolean(snap.hasMoreRuns));
      setOldestRunId(snap.oldestRunId ?? olderRuns[0]?.id ?? oldestRunId);
      requestAnimationFrame(() => {
        if (container) {
          const delta = container.scrollHeight - prevScrollHeight;
          if (delta > 0) {
            container.scrollTop = prevScrollTop + delta;
          }
        }
      });
    } catch {
      // keep existing window intact on transient error
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlderRuns(false);
    }
  }, [activeSessionId, hasMoreRuns, oldestRunId]);

  useEffect(() => {
    const sentinel = olderSentinelRef.current;
    const root = threadScrollRef.current;
    if (!sentinel || !root || !hasMoreRuns || snapshotLoading) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadOlderRuns();
        }
      },
      { root, rootMargin: '260px 0px 0px 0px', threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreRuns, loadOlderRuns, snapshotLoading]);

  // Parent collection refreshes must not reconnect the active session stream.
  const refreshSessionList = useEffectEvent(onRefreshSessions);
  const refreshKnowledge = useEffectEvent(onRefreshKnowledge);
  const refreshActiveProjectFiles = useEffectEvent(async () => {
    const projectId = effectiveOverviewProject?.id;
    if (!projectId) {
      setActiveProjectFiles([]);
      setActiveProjectReports([]);
      setActiveProjectIntelligence([]);
      return;
    }
    try {
      const [fileRes, repRes, intelRes] = await Promise.all([
        apiClient.get<{ data: ApiProjectFile[] }>(
          `/api/v1/projects/${encodeURIComponent(projectId)}/files`
        ),
        apiClient.get<{ data: ApiProjectReport[] }>(
          `/api/v1/reports?projectId=${encodeURIComponent(projectId)}`
        ),
        apiClient
          .get<{ data: ApiProjectIntelligenceItem[] }>(
            `/api/v1/projects/${encodeURIComponent(projectId)}/intelligence`
          )
          .catch(() => ({ data: [] })),
      ]);
      setActiveProjectFiles(fileRes.data || []);
      setActiveProjectReports(repRes.data || []);
      setActiveProjectIntelligence(intelRes.data || []);
    } catch {
      // keep existing list on transient refresh failure
    }
  });
  const notifyStreamError = useEffectEvent(onToast);

  // Load snapshot + subscribe SSE stream whenever activeSessionId changes
  useEffect(() => {
    if (!activeSessionId) {
      setSnapshotMessages([]);
      setSnapshotRuns([]);
      setSnapshotTaskProgress(null);
      setSnapshotContextUsage(null);
      setSessionAttachments([]);
      setRunToolsMap({});
      setStreamingContent({});
      setStreamingReasoning({});
      setLivePhaseNote({});
      setExpandedRunProcess({});
      setSnapshotError(null);
      setSseStatus('idle');
      setSseErrorText(null);
      return;
    }

    const controller = new AbortController();
    let streamController: AbortController | null = null;
    let cursor = 0;
    let lastActivityAt = Date.now();
    let lastForegroundSyncAt = 0;
    let needsSnapshotBeforeReconnect = false;
    let reconnectWaitResolve: (() => void) | null = null;

    const wakeReconnect = () => {
      const resolve = reconnectWaitResolve;
      reconnectWaitResolve = null;
      resolve?.();
    };

    const syncOnResume = async (forceStreamRestart: boolean) => {
      if (controller.signal.aborted) return;
      const now = Date.now();
      if (!forceStreamRestart && now - lastForegroundSyncAt < 2000) return;
      lastForegroundSyncAt = now;

      const streamStale = forceStreamRestart || now - lastActivityAt > 20000;
      if (streamStale) {
        streamController?.abort();
        wakeReconnect();
      }

      try {
        const [latestCursor] = await Promise.all([
          refreshActiveSnapshot(activeSessionId, controller.signal),
          refreshSessionList().catch(() => {}),
          refreshKnowledge().catch(() => {}),
          refreshActiveProjectFiles().catch(() => {}),
        ]);
        if (controller.signal.aborted) return;
        if (typeof latestCursor === 'number' && latestCursor > cursor) {
          cursor = latestCursor;
        }
      } catch {
        // Ignore transient foreground sync errors; SSE reconnect loop will retry.
      }
    };

    const runSubscription = async () => {
      const cached = sessionSnapshotCache.get(activeSessionId);
      if (cached) {
        setSnapshotMessages(cached.messages);
        setSnapshotRuns(cached.runs);
        setSnapshotTaskProgress(cached.taskProgress);
        setSnapshotContextUsage(cached.contextUsage);
        setHasMoreRuns(cached.hasMoreRuns);
        setTotalRunsCount(cached.totalRunsCount);
        setOldestRunId(cached.oldestRunId);
        setSessionAttachments(cached.attachments);
        setSnapshotLoading(false);
      } else {
        setSnapshotLoading(true);
      }
      setSnapshotError(null);
      setStreamingContent({});
      setStreamingReasoning({});
      setLivePhaseNote({});

      try {
        cursor = await refreshActiveSnapshot(activeSessionId, controller.signal);
        if (controller.signal.aborted) return;
        lastActivityAt = Date.now();
        setSnapshotLoading(false);
      } catch (err) {
        if (controller.signal.aborted) return;
        setSnapshotLoading(false);
        if (!cached) {
          setSnapshotError(
            err instanceof ApiError ? err.message : '加载会话快照失败，请检查网络连接'
          );
          return;
        }
      }

      while (!controller.signal.aborted) {
        if (needsSnapshotBeforeReconnect) {
          needsSnapshotBeforeReconnect = false;
          try {
            const latestCursor = await refreshActiveSnapshot(activeSessionId, controller.signal);
            if (controller.signal.aborted) break;
            if (typeof latestCursor === 'number' && latestCursor > cursor) {
              cursor = latestCursor;
            }
          } catch {
            // Fall through and let SSE attempt to reconnect.
          }
        }

        const localStreamController = new AbortController();
        streamController = localStreamController;
        const onOuterAbort = () => localStreamController.abort();
        controller.signal.addEventListener('abort', onOuterAbort, { once: true });
        let intentionallyAborted = false;

        try {
          setSseStatus('connected');
          setSseErrorText(null);
          lastActivityAt = Date.now();
          for await (const event of apiClient.events(
            activeSessionId,
            cursor,
            localStreamController.signal
          )) {
            if (controller.signal.aborted || localStreamController.signal.aborted) break;
            lastActivityAt = Date.now();
            if (typeof event.id === 'number' && event.id <= cursor) continue;

            await handleSseEvent(event, activeSessionId);

            if (typeof event.id === 'number') {
              cursor = event.id;
            }
          }
          if (localStreamController.signal.aborted && !controller.signal.aborted) {
            intentionallyAborted = true;
          }
        } catch (err) {
          if (controller.signal.aborted) break;
          if (localStreamController.signal.aborted) {
            intentionallyAborted = true;
          } else {
            if (
              err instanceof ApiError &&
              [400, 401, 403, 404].includes(err.status)
            ) {
              setSseStatus('error');
              setSseErrorText(err.message);
              break;
            }
            needsSnapshotBeforeReconnect = true;
            setSseStatus('reconnecting');
          }
        } finally {
          controller.signal.removeEventListener('abort', onOuterAbort);
          if (streamController === localStreamController) {
            streamController = null;
          }
        }

        if (!controller.signal.aborted && !intentionallyAborted) {
          await new Promise<void>((resolve) => {
            reconnectWaitResolve = resolve;
            const timer = setTimeout(() => {
              if (reconnectWaitResolve === resolve) reconnectWaitResolve = null;
              resolve();
            }, 1500);
            controller.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                if (reconnectWaitResolve === resolve) reconnectWaitResolve = null;
                resolve();
              },
              { once: true }
            );
          });
        }
      }
    };

    const handleSseEvent = async (event: SessionEvent, sid: string) => {
      const data = event.data || {};
      switch (event.type) {
        case 'worker.batch.start':
        case 'worker.status':
        case 'worker.tool': {
          setLiveWorkerBatches((previous) => applyWorkerEvent(previous, event));
          if (event.type === 'worker.batch.start' && typeof data.batchId === 'string' && data.batchId) {
            const batchId = data.batchId;
            setLiveWorkerRunMap((previous) => {
              const current = previous[event.runId] ?? [];
              return current.includes(batchId) ? previous : { ...previous, [event.runId]: [...current, batchId] };
            });
          }
          break;
        }
        case 'assistant.snapshot': {
          const content = typeof data.content === 'string' ? data.content : '';
          setStreamingContent((prev) => ({ ...prev, [event.runId]: content }));
          const reasoning =
            typeof data.reasoning === 'string' ? data.reasoning : '';
          setStreamingReasoning((prev) => {
            if (!reasoning && !(event.runId in prev)) return prev;
            return { ...prev, [event.runId]: reasoning };
          });
          break;
        }
        case 'message.committed': {
          const msgId = String(data.entryId || data.id || `msg-${event.id}`);
          const role = (data.role as ApiMessage['role']) || 'assistant';
          const content = typeof data.content === 'string' ? data.content : '';
          const reasoning =
            typeof data.reasoning === 'string' ? data.reasoning : null;
          const committed: ApiMessage = {
            id: msgId,
            conversationId: sid,
            runId: event.runId,
            role,
            content,
            reasoning,
            toolName: typeof data.toolName === 'string' ? data.toolName : null,
            usage: (data.usage as Record<string, unknown>) || null,
            createdAt: event.createdAt,
          };
          setSnapshotMessages((previous) => upsertCommittedMessage(previous, committed));
          if (role === 'assistant') {
            setStreamingContent((prev) => {
              if (!(event.runId in prev)) return prev;
              const next = { ...prev };
              delete next[event.runId];
              return next;
            });
            setStreamingReasoning((prev) => {
              if (!(event.runId in prev)) return prev;
              const next = { ...prev };
              delete next[event.runId];
              return next;
            });
          }
          break;
        }
        case 'session.title_updated': {
          void onRefreshSessions();
          break;
        }
        case 'run.status': {
          const nextStatus = data.status as ExecutionState | undefined;
          if (isRunStatus(nextStatus)) {
            setSnapshotRuns((previous) => applyRunStatus(previous, event, sid));
            if (nextStatus === 'awaiting_approval') {
              setLivePhaseNote((prev) => ({
                ...prev,
                [event.runId]: '工具执行已暂停，等待审批确认',
              }));
              notifyUser({
                tag: `sf-run-approval-${event.runId}`,
                title: '需要人工审批授权',
                body: `「${activeSession?.title || '安全对话'}」中工具执行已暂停，等待您的确认`,
                titlePrefix: '【待审批】',
                sessionId: sid,
                isCurrentSessionVisible: sid === activeSessionId,
                onOpenSession: (id) => navigate(sessionPath(id, activeSession?.projectId ?? null)),
                onFallbackToast: notifyStreamError,
              });
              await Promise.allSettled([
                refreshSessionList(),
                loadRunTools(event.runId, { force: true }),
              ]);
            } else if (
              nextStatus === 'success' ||
              nextStatus === 'failed' ||
              nextStatus === 'cancelled'
            ) {
              if (nextStatus === 'success') {
                notifyUser({
                  tag: `sf-run-done-${event.runId}`,
                  title: '响应已完成',
                  body: `「${activeSession?.title || '安全对话'}」已完成本轮分析与响应`,
                  titlePrefix: '【已完成】',
                  sessionId: sid,
                  isCurrentSessionVisible: sid === activeSessionId,
                  onOpenSession: (id) => navigate(sessionPath(id, activeSession?.projectId ?? null)),
                  onFallbackToast: notifyStreamError,
                });
              } else if (nextStatus === 'failed') {
                notifyUser({
                  tag: `sf-run-failed-${event.runId}`,
                  title: '任务执行失败',
                  body:
                    typeof data.error === 'string' && data.error.trim()
                      ? `「${activeSession?.title || '安全对话'}」：${data.error}`
                      : `「${activeSession?.title || '安全对话'}」执行失败，请查看详情`,
                  titlePrefix: '【失败】',
                  sessionId: sid,
                  isCurrentSessionVisible: sid === activeSessionId,
                  onOpenSession: (id) => navigate(sessionPath(id, activeSession?.projectId ?? null)),
                  onFallbackToast: notifyStreamError,
                  variant: 'error',
                });
              }
              await Promise.allSettled([
                refreshActiveSnapshot(sid, controller.signal),
                refreshSessionList(),
                refreshKnowledge(),
                refreshActiveProjectFiles(),
              ]);
              if (controller.signal.aborted) return;
              setStreamingContent((prev) => {
                const next = { ...prev };
                delete next[event.runId];
                return next;
              });
              setStreamingReasoning((prev) => {
                const next = { ...prev };
                delete next[event.runId];
                return next;
              });
              setLivePhaseNote((prev) => {
                const next = { ...prev };
                delete next[event.runId];
                return next;
              });
            }
          }
          break;
        }
        case 'run.retry': {
          const active = data.active !== false;
          if (!active) {
            setLivePhaseNote((prev) => {
              const current = prev[event.runId];
              if (!current || !current.includes('自动重试')) return prev;
              const next = { ...prev };
              delete next[event.runId];
              return next;
            });
            break;
          }
          const attempt = typeof data.attempt === 'number' ? data.attempt : 1;
          const maxRetries = typeof data.maxRetries === 'number' ? data.maxRetries : 3;
          const reason =
            typeof data.reason === 'string' && data.reason.trim()
              ? data.reason.trim()
              : '上游服务临时异常';
          const retryAt = typeof data.retryAt === 'number' ? data.retryAt : null;
          const waitSec =
            retryAt !== null ? Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)) : null;
          const waitSuffix = waitSec !== null ? `，约 ${waitSec} 秒后继续` : '';
          setLivePhaseNote((prev) => ({
            ...prev,
            [event.runId]: `${reason}，正在自动重试（第 ${attempt}/${maxRetries} 次${waitSuffix}）…`,
          }));
          break;
        }
        case 'run.blocked':
        case 'run.interrupted':
        case 'runtime.extension_error':
        case 'runtime.storage_failed': {
          const message =
            typeof data.message === 'string'
              ? data.message
              : typeof data.reason === 'string'
                ? data.reason
                : '执行过程发生异常';
          const prefix =
            event.type === 'run.blocked'
              ? '任务无法恢复'
              : event.type === 'run.interrupted'
                ? '任务执行中断'
                : event.type === 'runtime.storage_failed'
                  ? 'Runtime 存储失败'
                  : 'Runtime 扩展异常';
          setSnapshotRuns((previous) => {
            const existing = previous.some((run) => run.id === event.runId);
            if (!existing) {
              return [
                ...previous,
                {
                  id: event.runId,
                  conversationId: sid,
                  status:
                    event.type === 'runtime.extension_error'
                      ? 'running'
                      : 'failed',
                  content: '',
                  error: `${prefix}：${message}`,
                  createdAt: event.createdAt,
                  updatedAt: event.createdAt,
                },
              ];
            }
            return previous.map((run) =>
              run.id === event.runId
                ? {
                    ...run,
                    status:
                      event.type === 'runtime.extension_error'
                        ? run.status
                        : 'failed',
                    error: `${prefix}：${message}`,
                    updatedAt: event.createdAt,
                  }
                : run,
            );
          });
          setLivePhaseNote((previous) => {
            const next = { ...previous };
            delete next[event.runId];
            return next;
          });
          if (event.type === 'run.blocked' || event.type === 'run.interrupted') {
            notifyUser({
              tag: `sf-run-interrupted-${event.runId}-${event.type}`,
              title: prefix,
              body: `「${activeSession?.title || '安全对话'}」：${message}`,
              titlePrefix: '【需处理】',
              sessionId: sid,
              isCurrentSessionVisible: sid === activeSessionId,
              onOpenSession: (id) => navigate(sessionPath(id, activeSession?.projectId ?? null)),
              onFallbackToast: notifyStreamError,
              variant: 'error',
            });
          }
          break;
        }
        case 'artifacts.updated': {
          await refreshActiveSnapshot(sid, controller.signal);
          break;
        }
        case 'artifacts.error': {
          notifyStreamError({ title: '产物归档失败', message: '请检查文件大小和存储状态，服务端会自动重试。', variant: 'error' });
          break;
        }
        case 'tool.output': {
          setLivePhaseNote((prev) => ({
            ...prev,
            [event.runId]:
              typeof data.output === 'string' ? data.output.slice(-200) : '命令正在执行',
          }));
          break;
        }
        case 'tools.progress': {
          const liveTools = Array.isArray(data.tools)
            ? (data.tools as Array<Record<string, unknown>>)
            : [];
          const activeTool =
            liveTools.find((t) =>
              ['running', 'pending', 'queued'].includes(String(t?.status || ''))
            ) || liveTools[liveTools.length - 1];
          const tName =
            typeof data.toolName === 'string'
              ? data.toolName
              : typeof activeTool?.toolName === 'string'
                ? activeTool.toolName
                : typeof activeTool?.name === 'string'
                  ? activeTool.name
                  : '工具调用';
          setLivePhaseNote((prev) => ({
            ...prev,
            [event.runId]: `正在执行工具: ${tName}`,
          }));
          if (event.runId) {
            void loadRunTools(event.runId);
          }
          if (tName.includes('save_project_file') || tName.includes('delete_project_file')) {
            void refreshActiveProjectFiles();
          }
          if (tName.includes('update_task_progress') && sid) {
            void apiClient
              .json<ApiSessionSnapshot>(
                `/api/v1/sessions/${encodeURIComponent(sid)}/snapshot?runLimit=1&includeToolMessages=false&includeReasoning=false`,
                { signal: controller.signal }
              )
              .then((snap) => {
                if (!controller.signal.aborted && currentSessionRef.current === sid) {
                  setSnapshotTaskProgress(snap.taskProgress ?? null);
      setSnapshotContextUsage(snap.contextUsage ?? null);
                }
              })
              .catch(() => {});
          }
          break;
        }
        case 'context.compacting': {
          setLivePhaseNote((prev) => ({
            ...prev,
            [event.runId]: '正在自动整理长上下文...',
          }));
          break;
        }
        case 'run.usage': {
          await refreshSessionList();
          break;
        }
        default:
          break;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void syncOnResume(false);
      }
    };
    const handleWindowFocus = () => {
      if (Date.now() - lastActivityAt > 20000) {
        void syncOnResume(false);
      }
    };
    const handleOnline = () => {
      void syncOnResume(true);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('online', handleOnline);

    void runSubscription();

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('online', handleOnline);
      streamController?.abort();
      controller.abort();
      wakeReconnect();
    };
  }, [activeSessionId, refreshActiveSnapshot, loadRunTools]);

  const updateThreadScroll = useCallback(() => {
    const container = threadScrollRef.current;
    if (!container) return;
    const distance = Math.max(0, container.scrollHeight - container.scrollTop - container.clientHeight);
    followThreadRef.current = distance <= 120;
    setCanScrollDown(distance > 120);
  }, []);

  const scrollToThreadBottom = () => {
    const container = threadScrollRef.current;
    if (!container) return;
    followThreadRef.current = true;
    container.scrollTo({
      top: container.scrollHeight,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  };

  useLayoutEffect(() => {
    if (!activeSessionId || snapshotLoading || snapshotError) return;
    const container = threadScrollRef.current;
    const content = threadContentRef.current;
    if (!container || !content) return;
    const syncScroll = () => {
      if (followThreadRef.current) container.scrollTop = container.scrollHeight;
      setCanScrollDown(container.scrollHeight - container.scrollTop - container.clientHeight > 120);
    };
    syncScroll();
    const observer = new ResizeObserver(syncScroll);
    observer.observe(container);
    observer.observe(content);
    return () => observer.disconnect();
  }, [activeSessionId, Boolean(activeSession), snapshotLoading, snapshotError]);

  // When switching between embedded sessions or leaving session, report contextUsage upstream
  useEffect(() => {
    if (!isEmbedded) return;
    onEmbeddedContextUsageChange?.(activeSession ? snapshotContextUsage : null);
  }, [isEmbedded, activeSession, snapshotContextUsage, onEmbeddedContextUsageChange]);

  const handleSelectSession = (session: SessionItem) => {
    if (isEmbedded) {
      onEmbeddedSessionChange?.(session.id);
    } else {
      const next = new URLSearchParams(searchParams);
      next.delete('project');
      navigate(sessionPath(session.id, session.projectId ?? null, next), { replace: false });
    }
    setPendingAttachmentIds([]);
    setOpenDropdown(null);
    setSessionContextMenu(null);
    setProjectContextMenu(null);
  };

  const handleNewChat = () => {
    if (isEmbedded) {
      onEmbeddedSessionChange?.(null);
    } else {
      clearLastSession();
      const next = new URLSearchParams(searchParams);
      next.delete('project');
      navigate(sessionPath(null, null, next));
    }
    setPromptInput('');
    promptInputRef.current?.clear();
    setHeroPendingFiles([]);
    setPendingAttachmentIds([]);
    setOpenDropdown(null);
    setSessionContextMenu(null);
    setProjectContextMenu(null);
  };

  const handleProjectModalSaved = async (saved: ProjectRecord, mode: 'create' | 'edit') => {
    onUpdateProjects((prev) => {
      const exists = prev.some((p) => p.id === saved.id);
      return exists ? prev.map((p) => (p.id === saved.id ? saved : p)) : [saved, ...prev];
    });
    if (mode === 'create') {
      if (projectFormModal.source === 'hero') {
        setSelectedProjectId(saved.id);
      } else if (projectFormModal.source === 'peek') {
        setPeekProjectId(saved.id);
        setProjectDrawerOpen(true);
      } else if (projectFormModal.source === 'session' && activeSession && !activeSessionHasBusyRun) {
        setPendingProjectSwitch({ projectId: saved.id, projectName: saved.name });
      }
      onToast({ title: '项目已创建', message: `已创建项目「${saved.name}」。` });
    } else {
      onToast({ title: '项目设置已更新', message: `已保存「${saved.name}」的配置。` });
    }
    await onRefreshKnowledge();
  };

  const validateAttachmentFile = (file: File): string | null => {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      return `文件 ${file.name} 超过 500 MiB 上限`;
    }
    return null;
  };


  const handleAttachFile = async (file: File) => {
    if (sendingRunRef.current) return;
    const errMsg = validateAttachmentFile(file);
    if (errMsg) {
      onToast({ title: '文件校验失败', message: errMsg, variant: 'error' });
      return;
    }
    if (!activeSessionId) {
      setHeroPendingFiles((prev) =>
        prev.some((f) => f.name === file.name && f.size === file.size) ? prev : [...prev, file]
      );
      return;
    }
    if (!canExecuteRun) {
      onToast({
        title: '权限不足',
        message: '当前角色缺少 runs:execute 权限，无法上传附件。',
        variant: 'error',
      });
      return;
    }
    const uploadSessionId = activeSessionId;
    uploadingFilesRef.current.add(file);
    setUploadingFiles((previous) => [...previous, file]);
    try {
      const uploaded = await apiClient.upload(uploadSessionId, file);
      if (currentSessionRef.current !== uploadSessionId) return;
      setSessionAttachments((prev) => [...prev, uploaded]);
      setPendingAttachmentFiles((previous) => ({ ...previous, [uploaded.id]: file }));
      setPendingAttachmentIds((prev) => [...prev, uploaded.id]);
      onToast({
        title: '附件已上传',
        message: `${uploaded.filename} (${formatBytes(uploaded.size)}) 将随下次指令提交给 Agent。`,
      });
    } catch (err) {
      onToast({
        title: '附件上传失败',
        message: err instanceof ApiError ? err.message : '上传请求失败',
        variant: 'error',
      });
    } finally {
      uploadingFilesRef.current.delete(file);
      setUploadingFiles((previous) => previous.filter((item) => item !== file));
    }
  };

  const handleSendPrompt = async (overrideContent?: string) => {
    if (sendingRunRef.current || uploadingFilesRef.current.size > 0) return;
    if (!canExecuteRun) {
      onToast({
        title: '权限不足',
        message: '当前角色缺少 runs:execute 权限，无法发起安全探测。',
        variant: 'error',
      });
      return;
    }
    const isOverride = overrideContent !== undefined;
    const trimmed = (isOverride ? overrideContent : promptInput).trim();
    if (!trimmed && (isOverride || (heroPendingFiles.length === 0 && pendingAttachmentIds.length === 0))) return;
    if (trimmed.length > MAIN_CHAT_MAX_CHARS) {
      onToast({
        title: '消息内容过长',
        message: `单条消息最多支持 ${MAIN_CHAT_MAX_CHARS.toLocaleString()} 字符，请将其保存或转为 .txt 附件上传。`,
        variant: 'error',
      });
      return;
    }

    // Intercept /btw side-question command without blocking or polluting main chat
    if (/^\/btw(?:\s|$)/i.test(trimmed)) {
      if (!activeSessionId) {
        onToast({
          title: '请先选择或创建会话',
          message: '旁路问答 (/btw) 需要基于已存在的会话上下文。',
          variant: 'info',
        });
        return;
      }
      const sideQ = trimmed.replace(/^\/btw\s*/i, '').trim();
      setProjectDrawerOpen(false);
      setSideQuestionOpen(true);
      if (sideQ) setSideQuestionInitial(sideQ);
      if (!isOverride) {
        setPromptInput('');
        promptInputRef.current?.clear();
      }
      return;
    }

    const effectiveContent =
      trimmed || '请基于已上传的接口文档或证据附件执行安全分析，记录可复核的事实和发现。';

    sendingRunRef.current = true;
    setSendingRun(true);
    let createdSessionId: string | null = null;
    const savedPromptText = isOverride ? '' : promptInput;
    const savedSelectedSkillIds = isOverride ? [] : [...selectedSkillIds];
    const savedPendingAttachmentIds = isOverride ? [] : [...pendingAttachmentIds];
    const savedPendingAttachmentFiles = isOverride ? {} : { ...pendingAttachmentFiles };
    const richPayload = !isOverride ? promptInputRef.current?.extractPayload() : undefined;
    let optimisticRunId: string | null = null;
    let optimisticSessionId: string | null = null;
    let previousSessionStatus: ExecutionState | null = null;
    try {
      let targetSessionId = activeSessionId;
      const attachmentIdsToSend = isOverride ? [] : [...pendingAttachmentIds];

      // If current session has a running/awaiting_approval run and this is a text-only follow-up, steer it directly
      if (
        targetSessionId &&
        trimmed &&
        (isOverride || (heroPendingFiles.length === 0 && attachmentIdsToSend.length === 0))
      ) {
        const steerableRun = [...snapshotRuns]
          .reverse()
          .find((r) => r.status === 'running' || r.status === 'awaiting_approval');
        if (steerableRun) {
          if (trimmed.length > STEER_MAX_CHARS) {
            onToast({
              title: '插话内容过长',
              message: `运行中插话最多支持 ${STEER_MAX_CHARS.toLocaleString()} 字符，请精简内容或等待本轮结束后转为 .txt 附件发送。`,
              variant: 'error',
            });
            return;
          }
          if (!isOverride) {
            setPromptInput('');
            promptInputRef.current?.clear();
          }
          followThreadRef.current = true;
          try {
            await apiClient.post(`/api/v1/runs/${encodeURIComponent(steerableRun.id)}/steer`, {
              content: trimmed,
            });
            onToast({
              title: '已插入补充指令',
              message: '将在当前工具轮结束后生效。',
            });
            return;
          } catch (steerErr) {
            if (!(steerErr instanceof ApiError && steerErr.status === 409)) {
              if (!isOverride) {
                setPromptInput(savedPromptText);
                promptInputRef.current?.setText(savedPromptText);
              }
              throw steerErr;
            }
            // Run finished right before steer arrived; fall through to start a new run.
          }
        }
      }

      // If starting from Hero, first create the session and upload any queued files
      if (!targetSessionId) {
        const created = await apiClient.post<{ id: string }>('/api/v1/sessions', {
          title: effectiveContent.slice(0, 32) || '新对话',
          projectId: selectedProjectId,
          approvalPolicy: selectedPolicy.id,
        });
        targetSessionId = created.id;
        createdSessionId = created.id;

        if (heroPendingFiles.length > 0) {
          for (const f of heroPendingFiles) {
            const uploaded = await apiClient.upload(targetSessionId, f);
            attachmentIdsToSend.push(uploaded.id);
          }
          setHeroPendingFiles([]);
        }

        if (selectedProjectObj) {
          setProjectsExpanded(true);
          setExpandedProjects((prev) => ({ ...prev, [selectedProjectObj.name]: true }));
        } else {
          setRecentExpanded(true);
        }
      }

      const effectiveSkillIds = Array.from(
        new Set([...selectedSkillIds, ...extractMentionedSkillIds(effectiveContent)])
      );

      // Idempotent requestId: reuse same UUID if exact same submission is retried after transient failure
      const signature = JSON.stringify({
        targetSessionId,
        effectiveContent,
        providerId: selectedModelMeta?.providerId || '',
        modelId: selectedModelMeta?.modelId || '',
        agentId: selectedAgent?.id || '',
        skillIds: effectiveSkillIds,
        attachmentIds: attachmentIdsToSend,
        approvalPolicy: selectedPolicy.id,
      });

      let requestId: string;
      if (pendingRequestRef.current?.signature === signature) {
        requestId = pendingRequestRef.current.requestId;
      } else {
        requestId = createUuid();
        pendingRequestRef.current = { signature, requestId };
      }

      const payload: Record<string, unknown> = {
        requestId,
        content: effectiveContent,
        approvalPolicy: selectedPolicy.id,
        attachmentIds: attachmentIdsToSend,
      };
      const mergedSkillIds = Array.from(
        new Set([...effectiveSkillIds, ...(richPayload?.skillIds ?? [])]),
      );
      if (mergedSkillIds.length > 0) {
        payload.skillIds = mergedSkillIds;
      }
      const inlineRefs = !isOverride ? (richPayload?.references ?? []).slice(0, 20) : [];
      if (inlineRefs.length > 0) {
        payload.references = inlineRefs;
      }
      if (selectedModelMeta) {
        payload.providerId = selectedModelMeta.providerId;
        payload.modelId = selectedModelMeta.modelId;
      }
      if (selectedModelReasoningCapability !== 'none') {
        payload.thinkingLevel = selectedThinkingLevel;
      }
      if (selectedAgent) {
        payload.agentId = selectedAgent.id;
      }

      // 0ms Optimistic UI: immediately clear composer & append optimistic user bubble + queued run
      const nowIso = new Date().toISOString();
      optimisticRunId = `${OPTIMISTIC_ID_PREFIX}${requestId}`;
      optimisticSessionId = targetSessionId;
      const optimisticRun: ApiRun = {
        id: optimisticRunId,
        conversationId: targetSessionId,
        status: 'queued',
        content: effectiveContent,
        references: inlineRefs.length > 0 ? inlineRefs : undefined,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const optimisticUserMsg: ApiMessage = {
        id: `${optimisticRunId}:user`,
        conversationId: targetSessionId,
        runId: optimisticRunId,
        role: 'user',
        content: effectiveContent,
        createdAt: nowIso,
      };

      if (!isOverride) {
        setPromptInput('');
        promptInputRef.current?.clear();
        setSelectedSkillIds([]);
        setSkillMention(null);
        setPendingAttachmentIds([]);
        setPendingAttachmentFiles({});
      }
      followThreadRef.current = true;
      setSnapshotTaskProgress(null);

      if (createdSessionId) {
        // Optimistically add session to sidebar & seed SWR cache before navigating
        const newSessionItem: SessionItem = {
          id: createdSessionId,
          title: effectiveContent.slice(0, 32) || '新对话',
          subtitle: effectiveContent.slice(0, 64),
          project: selectedProjectObj ? selectedProjectObj.name : '独立安全对话',
          projectId: selectedProjectId,
          group: selectedProjectId ? 'project' : 'standalone',
          status: 'running',
          statusLabel: '运行中',
          approvalPolicy: selectedPolicy.id,
          pinned: false,
          archived: false,
          timeLabel: '刚刚',
          updatedAt: nowIso,
          createdAt: nowIso,
          prompt: effectiveContent,
        };
        onUpdateSessions((prev) =>
          prev.some((s) => s.id === createdSessionId) ? prev : [newSessionItem, ...prev]
        );
        sessionSnapshotCache.set(createdSessionId, {
          messages: [optimisticUserMsg],
          runs: [optimisticRun],
          taskProgress: null,
          contextUsage: null,
          hasMoreRuns: false,
          totalRunsCount: 1,
          oldestRunId: optimisticRunId,
          attachments: [],
        });
        if (isEmbedded) {
          onEmbeddedSessionChange?.(createdSessionId);
        } else {
          navigate(sessionPath(createdSessionId, selectedProjectId, searchParams), {
            replace: true,
          });
        }
      } else {
        const currentSession = sessions.find((s) => s.id === targetSessionId);
        previousSessionStatus = currentSession?.status ?? null;
        setSnapshotRuns((prev) => [...prev, optimisticRun]);
        setSnapshotMessages((prev) => [...prev, optimisticUserMsg]);
        setLivePhaseNote((prev) => ({ ...prev, [optimisticRunId!]: '正在提交探测指令...' }));
        onUpdateSessions((prev) =>
          prev.map((s) =>
            s.id === targetSessionId
              ? { ...s, status: 'running', timeLabel: '刚刚', updatedAt: nowIso }
              : s
          )
        );
      }

      const createdRun = await apiClient.post<ApiRun>(
        `/api/v1/sessions/${encodeURIComponent(targetSessionId)}/runs`,
        payload
      );

      pendingRequestRef.current = null;
      const optId = optimisticRunId;
      setSnapshotRuns((prev) => {
        const withoutOpt = prev.filter((r) => r.id !== optId);
        return withoutOpt.some((r) => r.id === createdRun.id)
          ? withoutOpt.map((r) => (r.id === createdRun.id ? { ...r, ...createdRun } : r))
          : [...withoutOpt, createdRun];
      });
      setSnapshotMessages((prev) => {
        const realUserMsgId = `${createdRun.id}:user`;
        const alreadyHasReal = prev.some((m) => m.id === realUserMsgId);
        if (alreadyHasReal) {
          return prev.filter((m) => m.id !== `${optId}:user`);
        }
        return prev.map((m) =>
          m.id === `${optId}:user` ? { ...m, id: realUserMsgId, runId: createdRun.id } : m
        );
      });
      setLivePhaseNote((prev) => {
        if (!(optId in prev)) return prev;
        const next = { ...prev };
        delete next[optId];
        return next;
      });
      // Non-blocking background sync (SSE handles live updates immediately)
      void refreshActiveSnapshot(targetSessionId).catch(() => {});
      void onRefreshSessions().catch(() => {});
    } catch (err) {
      if (optimisticRunId) {
        const optId = optimisticRunId;
        setSnapshotRuns((prev) => prev.filter((r) => r.id !== optId));
        setSnapshotMessages((prev) => prev.filter((m) => m.id !== `${optId}:user`));
        setLivePhaseNote((prev) => {
          if (!(optId in prev)) return prev;
          const next = { ...prev };
          delete next[optId];
          return next;
        });
      }
      if (optimisticSessionId && previousSessionStatus) {
        const sid = optimisticSessionId;
        const prevStatus = previousSessionStatus;
        onUpdateSessions((prev) =>
          prev.map((s) => (s.id === sid ? { ...s, status: prevStatus } : s))
        );
      }
      if (!isOverride && savedPromptText) {
        setPromptInput(savedPromptText);
        promptInputRef.current?.setText(savedPromptText);
        setSelectedSkillIds(savedSelectedSkillIds);
        setPendingAttachmentIds(savedPendingAttachmentIds);
        setPendingAttachmentFiles(savedPendingAttachmentFiles);
      }
      if (createdSessionId) {
        void onRefreshSessions().catch(() => {});
        if (isEmbedded) {
          onEmbeddedSessionChange?.(createdSessionId);
        } else {
          navigate(sessionPath(createdSessionId, selectedProjectId, searchParams), {
            replace: true,
          });
        }
      }
      onToast({
        title: '发起探测任务失败',
        message:
          err instanceof ApiError
            ? err.message
            : '请求未完成，您的输入内容已保留，可直接重试。',
        variant: 'error',
      });
    } finally {
      sendingRunRef.current = false;
      setSendingRun(false);
    }
  };

  const handleRunControl = async (
    runId: string,
    action: 'pause' | 'resume'
  ) => {
    if (!canExecuteRun) {
      onToast({
        title: '权限不足',
        message: '当前角色缺少 runs:execute 权限。',
        variant: 'error',
      });
      return;
    }
    setControllingRunId(runId);
    const optimisticStatus: ExecutionState = action === 'pause' ? 'pausing' : 'running';
    const prevRunStatus = snapshotRuns.find((r) => r.id === runId)?.status;
    const prevSessionStatus = activeSessionId
      ? sessions.find((s) => s.id === activeSessionId)?.status
      : undefined;

    await runOptimistic({
      snapshot: () => ({ prevRunStatus, prevSessionStatus }),
      apply: () => {
        setSnapshotRuns((prev) =>
          prev.map((r) => (r.id === runId ? { ...r, status: optimisticStatus } : r))
        );
        if (activeSessionId) {
          onUpdateSessions((prev) =>
            prev.map((s) => (s.id === activeSessionId ? { ...s, status: optimisticStatus } : s))
          );
        }
      },
      request: () => apiClient.post(`/api/v1/runs/${encodeURIComponent(runId)}/control`, { action }),
      onSuccess: () => {
        const labelMap = {
          pause: '已发送暂停指令',
          resume: '已请求恢复执行',
        };
        onToast({ title: labelMap[action], message: '正在同步实时执行状态...' });
        if (activeSessionId) {
          void refreshActiveSnapshot(activeSessionId).catch(() => {});
          void onRefreshSessions().catch(() => {});
        }
      },
      rollback: (prev) => {
        if (prev.prevRunStatus) {
          setSnapshotRuns((list) =>
            list.map((r) => (r.id === runId ? { ...r, status: prev.prevRunStatus! } : r))
          );
        }
        if (activeSessionId && prev.prevSessionStatus) {
          onUpdateSessions((list) =>
            list.map((s) =>
              s.id === activeSessionId ? { ...s, status: prev.prevSessionStatus! } : s
            )
          );
        }
      },
      onError: (err) => {
        onToast({
          title: '执行控制失败',
          message: err instanceof ApiError ? err.message : '操作请求失败',
          variant: 'error',
        });
      },
    });
    setControllingRunId(null);
  };

  const handleRetryRun = async (runId: string) => {
    if (!canExecuteRun) {
      onToast({
        title: '权限不足',
        message: '当前角色缺少 runs:execute 权限。',
        variant: 'error',
      });
      return;
    }
    setControllingRunId(runId);
    try {
      await apiClient.post(`/api/v1/runs/${encodeURIComponent(runId)}/retry`, {});
      onToast({ title: '已发起重试', message: '已创建关联原执行的新运行任务。' });
      if (activeSessionId) {
        await Promise.allSettled([
          refreshActiveSnapshot(activeSessionId),
          onRefreshSessions(),
        ]);
      }
    } catch (err) {
      onToast({
        title: '重试失败',
        message: err instanceof ApiError ? err.message : '无法重试该任务',
        variant: 'error',
      });
    } finally {
      setControllingRunId(null);
    }
  };

  const handleApprovalDecision = async (
    approvalId: string,
    decision: 'approve' | 'reject'
  ) => {
    if (!canDecideApproval) {
      onToast({
        title: '权限不足',
        message: '当前角色缺少 approvals:decide 权限，请联系管理员审批。',
        variant: 'error',
      });
      return;
    }
    setDecidingApprovalId(approvalId);
    setOptimisticApprovalDecisions((prev) => ({ ...prev, [approvalId]: decision }));
    try {
      const reason =
        (approvalReasonMap[approvalId] || '').trim() ||
        (decision === 'approve' ? '控制台确认放行' : '控制台拒绝高危执行');
      await apiClient.post(`/api/v1/approvals/${encodeURIComponent(approvalId)}/decision`, {
        decision,
        reason,
      });
      onToast({
        title: decision === 'approve' ? '已批准操作' : '已拒绝操作',
        message: '审批决定已提交，正在更新执行流...',
      });
      void onRefreshSessions().catch(() => {});
      if (activeSessionId) {
        void refreshActiveSnapshot(activeSessionId).catch(() => {});
      }
    } catch (err) {
      setOptimisticApprovalDecisions((prev) => {
        const next = { ...prev };
        delete next[approvalId];
        return next;
      });
      onToast({
        title: '审批提交失败',
        message: err instanceof ApiError ? err.message : '无法提交审批决定',
        variant: 'error',
      });
    } finally {
      setDecidingApprovalId(null);
    }
  };

  // Sidebar grouping (Three-Layer: Pinned -> Projects -> Recent)
  const isSearching = searchQuery.trim().length > 0;

  const activeSessionsList = useMemo(
    () => sessions.filter((s) => !s.archived),
    [sessions]
  );

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeSessionsList;
    return activeSessionsList.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.subtitle.toLowerCase().includes(q) ||
        s.project.toLowerCase().includes(q) ||
        (s.prompt || '').toLowerCase().includes(q)
    );
  }, [activeSessionsList, searchQuery]);

  const getSessionRecencyMs = useCallback((s: SessionItem) => {
    const ts =
      s.latestRun?.completedAt ||
      s.latestRun?.updatedAt ||
      s.latestRun?.createdAt ||
      s.updatedAt ||
      s.createdAt;
    if (!ts) return 0;
    const ms = Date.parse(ts);
    return Number.isFinite(ms) ? ms : 0;
  }, []);

  const pinnedSessions = useMemo(
    () =>
      filteredSessions
        .filter((s) => Boolean(s.pinned))
        .sort((a, b) => getSessionRecencyMs(b) - getSessionRecencyMs(a)),
    [filteredSessions, getSessionRecencyMs]
  );

  const pinnedProjectIdSet = useMemo(
    () => new Set(pinnedProjectIds),
    [pinnedProjectIds]
  );

  const projectSessions = useMemo(
    () => filteredSessions.filter((s) => !s.pinned && Boolean(s.projectId)),
    [filteredSessions]
  );

  const projectGroups = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return projects
      .filter((project) => !project.archived)
      .map((project) => {
        const items = projectSessions
          .filter((session) => session.projectId === project.id)
          .sort((a, b) => getSessionRecencyMs(b) - getSessionRecencyMs(a));
        const latestSessionMs =
          items.length > 0 ? Math.max(...items.map(getSessionRecencyMs)) : 0;
        return {
          project,
          projectName: project.name,
          items,
          latestSessionMs,
        };
      })
      .filter(
        (group) =>
          !query ||
          group.project.name.toLowerCase().includes(query) ||
          group.items.length > 0
      )
      .sort((a, b) => {
        const pinnedDelta =
          Number(pinnedProjectIdSet.has(b.project.id)) -
          Number(pinnedProjectIdSet.has(a.project.id));
        if (pinnedDelta !== 0) return pinnedDelta;
        if (b.latestSessionMs !== a.latestSessionMs) {
          return b.latestSessionMs - a.latestSessionMs;
        }
        return a.project.name.localeCompare(b.project.name, 'zh-CN');
      });
  }, [pinnedProjectIdSet, projectSessions, projects, searchQuery, getSessionRecencyMs]);

  const recentSessions = useMemo(
    () =>
      filteredSessions
        .filter((s) => !s.pinned)
        .sort((a, b) => getSessionRecencyMs(b) - getSessionRecencyMs(a)),
    [filteredSessions, getSessionRecencyMs]
  );

  const standaloneSessions = useMemo(
    () =>
      filteredSessions
        .filter((s) => !s.pinned && !s.projectId)
        .sort((a, b) => getSessionRecencyMs(b) - getSessionRecencyMs(a)),
    [filteredSessions, getSessionRecencyMs]
  );

  const toggleProjectSubPanel = (projectId: string) => {
    setExpandedProjects((prev) => ({
      ...prev,
      [projectId]: !(prev[projectId] ?? true),
    }));
  };

  const handleToggleProjectPin = (projectId: string) => {
    const target = projects.find((project) => project.id === projectId);
    if (!target) return;
    const nextPinned = !pinnedProjectIdSet.has(projectId);
    setPinnedProjectIds((previous) =>
      nextPinned
        ? Array.from(new Set([...previous, projectId]))
        : previous.filter((id) => id !== projectId)
    );
    onToast({
      title: nextPinned ? '已置顶项目' : '已取消项目置顶',
      message: `「${target.name}」已${nextPinned ? '移到项目分组顶部' : '恢复普通排序'}。`,
    });
  };

  const handleStartProjectChat = (project: ProjectRecord) => {
    const next = new URLSearchParams(searchParams);
    next.set('project', project.id);
    navigate(sessionPath(null, project.id, next));
    setExpandedProjects((previous) => ({ ...previous, [project.id]: true }));
    setPromptInput('');
    promptInputRef.current?.clear();
    setHeroPendingFiles([]);
    setPendingAttachmentIds([]);
    setOpenDropdown(null);
    setProjectContextMenu(null);
  };

  const handleTogglePin = async (sessionId: string) => {
    const target = sessions.find((s) => s.id === sessionId);
    if (!target) return;
    const prevPinned = Boolean(target.pinned);
    const nextPinned = !prevPinned;
    await runOptimistic({
      snapshot: () => prevPinned,
      apply: () => {
        onUpdateSessions((prev) =>
          prev.map((s) => (s.id === sessionId ? { ...s, pinned: nextPinned } : s))
        );
        if (nextPinned) setPinnedExpanded(true);
      },
      request: () =>
        apiClient.patch(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, {
          pinned: nextPinned,
        }),
      onSuccess: () => {
        void onRefreshSessions().catch(() => {});
        onToast({
          title: nextPinned ? '已置顶会话' : '已取消置顶',
          message: `「${target.title}」已${nextPinned ? '固定至置顶分组' : '移出置顶分组'}。`,
          variant: 'info',
        });
      },
      rollback: (wasPinned) => {
        onUpdateSessions((prev) =>
          prev.map((s) => (s.id === sessionId ? { ...s, pinned: wasPinned } : s))
        );
      },
      onError: (err) => {
        onToast({
          title: '操作失败',
          message: err instanceof ApiError ? err.message : '更新置顶状态失败',
          variant: 'error',
        });
      },
    });
  };

  const handleCommitRename = async (sessionId: string, overrideTitle?: string) => {
    const trimmed = (overrideTitle ?? renameDraft).trim();
    const target = sessions.find((s) => s.id === sessionId);
    if (overrideTitle === undefined) {
      setRenamingSessionId(null);
    }
    if (!trimmed || (target && target.title === trimmed)) return;
    const prevTitle = target?.title ?? '';
    await runOptimistic({
      snapshot: () => prevTitle,
      apply: () => {
        onUpdateSessions((prev) =>
          prev.map((s) => (s.id === sessionId ? { ...s, title: trimmed } : s))
        );
      },
      request: () =>
        apiClient.patch(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, {
          title: trimmed,
        }),
      onSuccess: () => {
        void onRefreshSessions().catch(() => {});
        onToast({ title: '已重命名会话', message: `标题已更新为「${trimmed}」。` });
      },
      rollback: (oldTitle) => {
        onUpdateSessions((prev) =>
          prev.map((s) => (s.id === sessionId ? { ...s, title: oldTitle } : s))
        );
      },
      onError: (err) => {
        onToast({
          title: '重命名失败',
          message: err instanceof ApiError ? err.message : '更新标题失败',
          variant: 'error',
        });
      },
    });
  };

  const handleToggleArchiveSession = async (target: SessionItem) => {
    const prevArchived = Boolean(target.archived);
    const prevPinned = Boolean(target.pinned);
    const nextArchived = !prevArchived;
    const wasActive = activeSessionId === target.id;
    await runOptimistic({
      snapshot: () => ({ prevArchived, prevPinned }),
      apply: () => {
        onUpdateSessions((prev) =>
          prev.map((s) =>
            s.id === target.id
              ? {
                  ...s,
                  archived: nextArchived,
                  pinned: nextArchived ? false : s.pinned,
                }
              : s
          )
        );
        if (nextArchived && wasActive) {
          navigate(sessionPath(null, selectedProjectId, searchParams), { replace: true });
          setProjectDrawerOpen(false);
        }
      },
      request: () =>
        apiClient.patch(`/api/v1/sessions/${encodeURIComponent(target.id)}`, {
          archived: nextArchived,
          ...(nextArchived && target.pinned ? { pinned: false } : {}),
        }),
      onSuccess: () => {
        void onRefreshSessions().catch(() => {});
        onToast({
          title: nextArchived ? '会话已归档' : '会话已恢复',
          message: nextArchived
            ? `「${target.title}」已移入「系统管理 → 已归档对话」。`
            : `「${target.title}」已恢复至对话列表。`,
          variant: 'info',
        });
      },
      rollback: (prev) => {
        onUpdateSessions((list) =>
          list.map((s) =>
            s.id === target.id
              ? { ...s, archived: prev.prevArchived, pinned: prev.prevPinned }
              : s
          )
        );
        if (nextArchived && wasActive) {
          navigate(sessionPath(target.id, target.projectId ?? selectedProjectId, searchParams), {
            replace: true,
          });
        }
      },
      onError: (err) => {
        onToast({
          title: '操作失败',
          message: err instanceof ApiError ? err.message : '更新归档状态失败',
          variant: 'error',
        });
      },
    });
  };

  const renderRightSessionStatus = (s: SessionItem) => {
    if (s.archived) {
      return (
        <span title="已归档" className="inline-flex items-center">
          <Archive className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
        </span>
      );
    }
    if (s.status === 'running' || s.status === 'queued' || s.status === 'pausing' || s.status === 'cancelling') {
      return (
        <span title="运行中" className="inline-flex items-center">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400/85 dark:text-sky-400/80 shrink-0" />
        </span>
      );
    }
    if (s.status === 'awaiting_approval') {
      return (
        <span title="等待交互" className="inline-flex items-center">
          <Hourglass className="w-3.5 h-3.5 text-amber-400/90 dark:text-amber-300/80 shrink-0" />
        </span>
      );
    }
    if (s.status === 'failed') {
      return (
        <span title="执行失败" className="inline-flex items-center">
          <AlertCircle className="w-3.5 h-3.5 text-rose-400/90 dark:text-rose-400/80 shrink-0" />
        </span>
      );
    }
    if (s.status === 'paused') {
      return (
        <span title="已暂停" className="inline-flex items-center">
          <PauseCircle className="w-3.5 h-3.5 text-amber-400/80 dark:text-amber-300/80 shrink-0" />
        </span>
      );
    }
    return (
      <span className="text-[12px] font-mono tabular-nums text-slate-400/90 dark:text-slate-500">
        {s.timeLabel}
      </span>
    );
  };

  const renderProjectFolderIcon = (isExpanded: boolean) => {
    return isExpanded ? (
      <FolderOpen className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
    ) : (
      <Folder className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
    );
  };

  const renderSessionCard = (s: SessionItem, opts?: { isPinnedSection?: boolean }) => {
    const isActive = s.id === activeSessionId;
    const isMenuOpen = sessionContextMenu?.id === s.id;
    const isPinnedCard = Boolean(opts?.isPinnedSection);
    const hoverSolidBg = isActive
      ? 'bg-[#e5e8ed] dark:bg-slate-800'
      : 'bg-[#eceef2] dark:bg-slate-800';
    const hoverFadeFrom = isActive
      ? 'from-[#e5e8ed] dark:from-slate-800'
      : 'from-[#eceef2] dark:from-slate-800';

    return (
      <div
        key={s.id}
        onClick={() => handleSelectSession(s)}
        title={s.title}
        className={`group relative flex items-center px-2.5 py-2 rounded-lg transition-colors duration-150 cursor-pointer ${
          isActive
            ? 'bg-[#e5e8ed] dark:bg-slate-800 text-slate-900 dark:text-slate-100'
            : isPinnedCard
            ? 'bg-white/70 dark:bg-slate-900/70 hover:bg-[#eceef2] dark:hover:bg-slate-800'
            : 'hover:bg-[#eceef2] dark:hover:bg-slate-800'
        }`}
      >
        {/* Hover Action Overlay: left gradient fade + solid background behind icons so text never overlaps */}
        {renamingSessionId !== s.id && (
          <div
            data-dialogue-popover="true"
            onClick={(e) => e.stopPropagation()}
            className={`absolute inset-y-0 right-0 z-10 inline-flex items-center transition-opacity duration-150 ${
              isMenuOpen
                ? 'opacity-100 pointer-events-auto'
                : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto'
            }`}
          >
            <div className={`w-7 self-stretch bg-gradient-to-l ${hoverFadeFrom} to-transparent pointer-events-none`} />
            <div className={`inline-flex items-center gap-0.5 pr-1.5 h-full rounded-r-lg ${hoverSolidBg}`}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleTogglePin(s.id);
              }}
              title={s.pinned ? '取消置顶' : '置顶会话'}
              className={`p-1 rounded transition-colors cursor-pointer ${
                s.pinned
                  ? 'text-brand-text dark:text-sky-400 hover:bg-black/5 dark:hover:bg-white/10'
                  : 'text-slate-400 hover:text-brand-text dark:hover:text-sky-300 hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              {s.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setSessionContextMenu(null);
                setRenamingSessionId(s.id);
                setRenameDraft(s.title);
              }}
              title="重命名"
              className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                setSessionContextMenu((prev) =>
                  prev && prev.id === s.id
                    ? null
                    : { id: s.id, x: rect.left, y: rect.bottom + 4 }
                );
              }}
              title="更多"
              className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
            >
              <MoreVertical className="w-3.5 h-3.5" />
            </button>
            </div>
          </div>
        )}

        {/* Single-line Row: Title + Right Status/Time */}
        <div className="flex w-full items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {renamingSessionId === s.id ? (
              <input
                autoFocus
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void handleCommitRename(s.id);
                  } else if (e.key === 'Escape') {
                    setRenamingSessionId(null);
                  }
                }}
                onBlur={() => void handleCommitRename(s.id)}
                className="text-[14px] font-medium bg-white dark:bg-slate-800 border border-brand rounded px-1.5 py-0.5 w-full text-slate-900 dark:text-slate-100 focus:outline-none"
              />
            ) : (
              <span
                className={`text-[14px] truncate leading-snug ${
                  isActive
                    ? 'font-semibold text-slate-900 dark:text-slate-100'
                    : 'font-medium text-slate-800 dark:text-slate-100'
                }`}
              >
                {s.title}
              </span>
            )}
          </div>
          <div
            className={`shrink-0 flex items-center transition-opacity duration-150 ${
              isMenuOpen
                ? 'opacity-0'
                : 'group-hover:opacity-0 group-focus-within:opacity-0'
            }`}
          >
            {renderRightSessionStatus(s)}
          </div>
        </div>
      </div>
    );
  };

  const activeDrawerProjectVulns = effectiveOverviewProject
    ? vulns.filter((v) => v.project_id === effectiveOverviewProject.id)
    : [];
  const activeDrawerProjectFacts = effectiveOverviewProject
    ? facts.filter((f) => f.project_id === effectiveOverviewProject.id && f.status === 'active')
    : [];

  useEffect(() => {
    const projectId = effectiveOverviewProject?.id;
    if (!projectId) {
      setActiveProjectFiles([]);
      setActiveProjectReports([]);
      setActiveProjectIntelligence([]);
      return;
    }
    let alive = true;
    void Promise.all([
      apiClient.get<{ data: ApiProjectFile[] }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/files`
      ),
      apiClient.get<{ data: ApiProjectReport[] }>(
        `/api/v1/reports?projectId=${encodeURIComponent(projectId)}`
      ),
      apiClient
        .get<{ data: ApiProjectIntelligenceItem[] }>(
          `/api/v1/projects/${encodeURIComponent(projectId)}/intelligence`
        )
        .catch(() => ({ data: [] })),
    ])
      .then(([fileRes, repRes, intelRes]) => {
        if (!alive) return;
        setActiveProjectFiles(fileRes.data || []);
        setActiveProjectReports(repRes.data || []);
        setActiveProjectIntelligence(intelRes.data || []);
      })
      .catch(() => {
        if (!alive) return;
        setActiveProjectFiles([]);
        setActiveProjectReports([]);
        setActiveProjectIntelligence([]);
      });
    return () => {
      alive = false;
    };
  }, [effectiveOverviewProject?.id]);

  const handleSubmitAskUser = async (
    runId: string,
    callId: string,
    questions: Array<{ id: string }>,
    skipped: boolean
  ) => {
    if (!canExecuteRun || submittingAskCallId) return;
    const callDraft = askUserDrafts[callId] || {};
    const answers: Record<string, { selected: string[]; customText?: string }> = {};
    if (!skipped) {
      for (const q of questions) {
        const entry = callDraft[q.id];
        answers[q.id] = {
          selected: entry?.selected || [],
          ...(entry?.customText?.trim() ? { customText: entry.customText.trim() } : {}),
        };
      }
    }
    const prevRunTools = runToolsMap[runId];
    const prevRunStatus = snapshotRuns.find((r) => r.id === runId)?.status;

    setSubmittingAskCallId(callId);
    await runOptimistic({
      snapshot: () => ({ callDraft, prevRunTools, prevRunStatus }),
      apply: () => {
        // Immediately dismiss blocking dock and return to running composer state
        setRunToolsMap((prev) => ({
          ...prev,
          [runId]: (prev[runId] || []).map((t) =>
            t.id === callId ? { ...t, status: 'completed' } : t
          ),
        }));
        setSnapshotRuns((prev) =>
          prev.map((r) => (r.id === runId ? { ...r, status: 'running' } : r))
        );
        setAskUserDrafts((prev) => {
          const next = { ...prev };
          delete next[callId];
          return next;
        });
      },
      request: () =>
        apiClient.post(
          `/api/v1/runs/${encodeURIComponent(runId)}/tool-calls/${encodeURIComponent(callId)}/answer`,
          { answers, skipped }
        ),
      onSuccess: () => {
        if (activeSessionId) {
          void loadRunTools(runId, { force: true }).catch(() => {});
          void refreshActiveSnapshot(activeSessionId).catch(() => {});
        }
        onToast({
          title: skipped ? '已跳过提问' : '回答已提交',
          message: 'AI 已收到您的反馈并继续执行。',
        });
      },
      rollback: (prev) => {
        if (prev.prevRunTools) {
          setRunToolsMap((map) => ({ ...map, [runId]: prev.prevRunTools! }));
        }
        if (prev.prevRunStatus) {
          setSnapshotRuns((list) =>
            list.map((r) => (r.id === runId ? { ...r, status: prev.prevRunStatus! } : r))
          );
        }
        setAskUserDrafts((map) => ({ ...map, [callId]: prev.callDraft }));
      },
      onError: (err) => {
        onToast({
          title: '提交失败',
          message: err instanceof ApiError ? err.message : '无法提交回答',
          variant: 'error',
        });
      },
    });
    setSubmittingAskCallId(null);
  };

  const renderAskUserCard = (runId: string, tool: ApiRunToolRecord) => {
    const rawQuestions = Array.isArray(tool.arguments?.questions)
      ? (tool.arguments.questions as Array<{
          id?: string;
          question?: string;
          multiSelect?: boolean;
          allowCustom?: boolean;
          options?: Array<{ label?: string; description?: string }>;
        }>)
      : [];
    const questions = rawQuestions
      .filter((q) => typeof q?.question === 'string' && q.question.trim())
      .map((q, idx) => ({
        id: q.id?.trim() || `q${idx + 1}`,
        question: q.question!.trim(),
        multiSelect: Boolean(q.multiSelect),
        allowCustom: q.allowCustom !== false,
        options: Array.isArray(q.options)
          ? q.options.filter((opt) => typeof opt?.label === 'string' && opt.label.trim())
          : [],
      }));

    if (questions.length === 0) return null;
    const callDraft = askUserDrafts[tool.id] || {};
    const busy = submittingAskCallId === tool.id;
    const hasAnyAnswer = questions.some((q) => {
      const d = callDraft[q.id];
      return (d?.selected?.length ?? 0) > 0 || Boolean(d?.customText?.trim());
    });

    const toggleOption = (qId: string, label: string, multiSelect: boolean) => {
      setAskUserDrafts((prev) => {
        const curCall = prev[tool.id] || {};
        const curQ = curCall[qId] || { selected: [], customText: '' };
        const exists = curQ.selected.includes(label);
        const nextSelected = multiSelect
          ? exists
            ? curQ.selected.filter((item) => item !== label)
            : [...curQ.selected, label]
          : exists
            ? []
            : [label];
        return {
          ...prev,
          [tool.id]: {
            ...curCall,
            [qId]: { ...curQ, selected: nextSelected },
          },
        };
      });
    };

    const setCustomText = (qId: string, text: string) => {
      setAskUserDrafts((prev) => {
        const curCall = prev[tool.id] || {};
        const curQ = curCall[qId] || { selected: [], customText: '' };
        return {
          ...prev,
          [tool.id]: {
            ...curCall,
            [qId]: { ...curQ, customText: text },
          },
        };
      });
    };

    return (
      <div
        key={`ask-${tool.id}`}
        className="rounded-[20px] border-2 border-brand/50 dark:border-sky-500/50 bg-white dark:bg-slate-900 shadow-[0_8px_30px_-8px_rgba(3,105,161,0.18)] overflow-hidden"
      >
        {/* Blocking confirmation header */}
        <div className="px-4 py-2.5 bg-sky-50/85 dark:bg-sky-950/50 border-b border-sky-200/70 dark:border-sky-800/70 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-brand opacity-70" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-brand" />
            </span>
            <span className="text-[12.5px] font-semibold text-slate-900 dark:text-sky-100 truncate">
              需要你的确认才能继续执行
            </span>
            {questions.length > 1 && (
              <span className="px-1.5 py-0.5 rounded-full bg-white/90 dark:bg-slate-900/80 border border-sky-200/80 dark:border-sky-800 text-[10.5px] font-mono text-brand-text dark:text-sky-300 shrink-0">
                共 {questions.length} 题
              </span>
            )}
          </div>
          {canExecuteRun && (
            <button
              type="button"
              disabled={busy || controllingRunId === runId}
              onClick={() => void handleRunControl(runId, 'pause')}
              className="text-[11.5px] font-medium text-slate-500 hover:text-amber-600 dark:text-slate-400 dark:hover:text-amber-400 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              {controllingRunId === runId ? '暂停中...' : '暂停任务'}
            </button>
          )}
        </div>

        {/* Scrollable question & option body */}
        <div className="max-h-[42dvh] overflow-y-auto px-4 py-3 space-y-3">
          {questions.map((q, idx) => {
            const qDraft = callDraft[q.id] || { selected: [], customText: '' };
            return (
              <div
                key={q.id}
                className={
                  idx > 0
                    ? 'pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2'
                    : 'space-y-2'
                }
              >
                <div className="flex items-baseline justify-between gap-2">
                  <div className="text-[13.5px] font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                    {questions.length > 1 ? `${idx + 1}. ` : ''}
                    {q.question}
                  </div>
                  <span className="text-[11px] font-medium text-slate-400 shrink-0">
                    {q.multiSelect ? '多选' : '单选'}
                  </span>
                </div>

                {q.options.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {q.options.map((opt) => {
                      const label = opt.label!.trim();
                      const isSelected = qDraft.selected.includes(label);
                      return (
                        <button
                          key={label}
                          type="button"
                          disabled={!canExecuteRun || busy}
                          onClick={() => toggleOption(q.id, label, q.multiSelect)}
                          className={`w-full text-left rounded-xl border px-3 py-2 transition-colors cursor-pointer ${
                            isSelected
                              ? 'border-brand bg-sky-50/90 text-brand-text dark:border-sky-500 dark:bg-sky-950/60 dark:text-sky-200 ring-1 ring-brand/20'
                              : 'border-slate-200 bg-slate-50/50 hover:border-sky-300 hover:bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:bg-slate-900 dark:text-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="text-[13px] font-medium">{label}</span>
                              {opt.description && (
                                <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                                  {opt.description}
                                </span>
                              )}
                            </div>
                            {isSelected && <Check className="w-4 h-4 shrink-0" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {q.allowCustom && (
                  <input
                    type="text"
                    disabled={!canExecuteRun || busy}
                    value={qDraft.customText}
                    onChange={(e) => setCustomText(q.id, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter' && hasAnyAnswer && !busy && canExecuteRun) {
                        e.preventDefault();
                        void handleSubmitAskUser(runId, tool.id, questions, false);
                      }
                    }}
                    placeholder="或输入自定义回答（按 Enter 提交）..."
                    className="w-full h-9 px-3 rounded-xl bg-slate-50/70 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-brand"
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Docked footer actions */}
        <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] text-slate-400 dark:text-slate-500">
            完成回答或跳过后恢复正常对话输入
          </span>
          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              disabled={!canExecuteRun || busy}
              onClick={() => void handleSubmitAskUser(runId, tool.id, questions, true)}
              className="h-8 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              跳过
            </button>
            <button
              type="button"
              disabled={!canExecuteRun || busy || !hasAnyAnswer}
              onClick={() => void handleSubmitAskUser(runId, tool.id, questions, false)}
              className="h-8 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-2xs"
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{busy ? '提交中...' : '提交并继续'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderApprovalCard = (ap: ApiApproval) => (
    <div
      key={ap.id}
      data-approval-id={ap.id}
      className="rounded-xl border-2 border-rose-300/80 bg-white p-4 shadow-xs space-y-3 dark:border-rose-700/70 dark:bg-slate-900"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-[14px] font-bold text-slate-900 dark:text-white">
              工具调用审批 · {ap.toolName}
            </h3>
            <p className="mt-0.5 text-[12px] text-slate-500 dark:text-slate-400">
              需 {ap.requiredSignatures} 人签名放行（当前已签 {ap.decisions.length} 次）
              {ap.expiresAt ? ` · 过期时间 ${formatShortTime(ap.expiresAt)}` : ''}
            </p>
          </div>
        </div>
        <span className="shrink-0 rounded bg-rose-100 px-2 py-0.5 font-mono text-[11px] font-bold text-rose-700 dark:bg-rose-950 dark:text-rose-300">
          待审批
        </span>
      </div>

      {(ap.riskReasons?.length ?? 0) > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5 dark:border-amber-800/70 dark:bg-amber-950/30">
          <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-200">
            风险判定
          </div>
          <ul className="mt-1 space-y-0.5 text-[11.5px] leading-relaxed text-amber-700 dark:text-amber-300">
            {ap.riskReasons?.map((reason) => (
              <li key={reason} className="flex gap-1.5">
                <span aria-hidden="true">•</span>
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200">
        {JSON.stringify(ap.arguments || {}, null, 2)}
      </pre>

      {!canDecideApproval ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          当前账号角色缺少审批决策权限，请联系具备审批权限的安全负责人处理。
        </div>
      ) : optimisticApprovalDecisions[ap.id] ? (
        <div className="flex items-center gap-2 rounded-lg border border-sky-200/80 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/40 px-3 py-2 text-[12px] font-medium text-brand-text dark:text-sky-300">
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
          <span>
            {optimisticApprovalDecisions[ap.id] === 'approve'
              ? '已提交批准，正在同步执行流...'
              : '已提交拒绝，正在同步执行流...'}
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={approvalReasonMap[ap.id] || ''}
            onChange={(e) =>
              setApprovalReasonMap((prev) => ({
                ...prev,
                [ap.id]: e.target.value,
              }))
            }
            placeholder="审批意见或备注（可选）..."
            className="h-8 min-w-[200px] flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[12px] dark:border-slate-700 dark:bg-slate-800"
          />
          <button
            type="button"
            disabled={decidingApprovalId === ap.id}
            onClick={() => void handleApprovalDecision(ap.id, 'reject')}
            className="flex cursor-pointer items-center gap-1 rounded-lg bg-slate-100 px-3 py-1.5 text-[12px] font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-200"
          >
            <X className="h-3.5 w-3.5" />
            拒绝执行
          </button>
          <button
            type="button"
            disabled={decidingApprovalId === ap.id}
            onClick={() => void handleApprovalDecision(ap.id, 'approve')}
            className="flex cursor-pointer items-center gap-1 rounded-lg bg-brand px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-xs hover:bg-brand-hover disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            批准执行
          </button>
        </div>
      )}
    </div>
  );

  const toolDisplayName = (tool: ApiRunToolRecord) =>
    tool.toolName?.trim() || tool.name?.trim() || '未知工具';

  const toolActionLabel = (toolName: string) => {
    const name = toolName.toLowerCase();
    if (name.includes('python')) return '运行了 Python';
    if (name === 'bash' || name.includes('shell')) return '运行了命令';
    if (name.includes('nmap')) return '扫描了端口';
    if (name.includes('nuclei')) return '运行了漏洞模板';
    if (name.includes('http') || name.includes('request')) return '发起了网络请求';
    if (name === 'read' || name.includes('read_file')) return '读取了文件';
    if (name === 'write' || name.includes('write_file')) return '写入了文件';
    if (name === 'edit' || name.includes('edit_file')) return '编辑了文件';
    if (name.includes('load_skill')) return '加载了技能';
    if (name === 'ask_user') return '向用户发起了确认提问';
    if (name.includes('update_task_progress')) return '更新了任务进度与摘要';
    if (name.includes('list_project_files')) return '查看了项目资料库';
    if (name.includes('mount_project_files')) return '挂载了项目资料';
    if (name.includes('save_project_file')) return '保存了项目资料';
    if (name === 'dispatch_workers') return '派发了并行子 Agent 任务组';
    if (name === 'upsert_asset_node') return '沉淀了资产图谱节点';
    if (name === 'get_graph_frontier') return '查看了双图谱待探索前线';
    if (name === 'browser_navigate') return '用浏览器访问了页面';
    if (name === 'browser_interact') return '执行了浏览器页面交互';
    if (name === 'browser_network') return '抓取了浏览器网络请求';
    if (name === 'browser_auth_state') return '处理了浏览器认证态';
    if (name === 'browser_screenshot') return '截取了浏览器取证截图';
    if (name === 'browser_close') return '关闭了浏览器上下文';
    if (name.includes('save_project_fact')) return '更新了项目事实';
    if (name.includes('save_finding')) return '记录了漏洞发现';
    if (name.includes('jwt')) return '分析了 JWT';
    return `调用了 ${toolName}`;
  };

  const toolArgumentPreview = (tool: ApiRunToolRecord) => {
    const args = tool.arguments || {};
    const keys = [
      'command',
      'cmd',
      'script',
      'url',
      'target',
      'path',
      'file_path',
      'filename',
      'template',
      'skill',
      'query',
    ];
    for (const key of keys) {
      const value = args[key];
      if (typeof value !== 'string' && typeof value !== 'number') continue;
      const text = String(value).trim().replace(/\s+/g, ' ');
      if (text) return text.length > 180 ? `${text.slice(0, 177)}...` : text;
    }
    return '';
  };

  const renderToolKindIcon = (toolName: string) => {
    const name = toolName.toLowerCase();
    const className = 'h-3.5 w-3.5';
    if (name === 'bash' || name.includes('shell') || name.includes('python'))
      return <Terminal aria-hidden="true" className={className} />;
    if (name.includes('nmap')) return <Search aria-hidden="true" className={className} />;
    if (name.includes('nuclei'))
      return <ShieldAlert aria-hidden="true" className={className} />;
    if (name.includes('http') || name.includes('request'))
      return <ExternalLink aria-hidden="true" className={className} />;
    if (name === 'read' || name.includes('read_file'))
      return <FileText aria-hidden="true" className={className} />;
    if (name === 'edit' || name.includes('edit_file') || name.includes('write'))
      return <Edit3 aria-hidden="true" className={className} />;
    return <Wrench aria-hidden="true" className={className} />;
  };

  const toolStatusLabel = (status: string) =>
    status === 'failed'
      ? '失败'
      : ['pending', 'queued', 'running'].includes(status)
        ? '执行中'
        : ['cancelled', 'interrupted'].includes(status)
          ? '已中断'
          : null;

  const formatRunDuration = (startIso?: string, endIso?: string | null) => {
    if (!startIso) return '';
    const startMs = new Date(startIso).getTime();
    const endMs = endIso ? new Date(endIso).getTime() : Date.now();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return '';
    const sec = Math.max(1, Math.round((endMs - startMs) / 1000));
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    const rem = sec % 60;
    return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
  };

  const parseWorkerBatchFromTool = useCallback(
    (tool: ApiRunToolRecord): WorkerBatchViewData | null => {
      const runBatchIds = liveWorkerRunMap[tool.runId] ?? [];
      const latestLiveBatch =
        runBatchIds.length > 0 ? liveWorkerBatches[runBatchIds[runBatchIds.length - 1]] : null;

      let parsedResult: Record<string, unknown> | null = null;
      const tryParseJsonText = (text?: unknown): Record<string, unknown> | null => {
        if (typeof text !== 'string' || !text.trim()) return null;
        try {
          const parsed = JSON.parse(text);
          return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
        } catch {
          return null;
        }
      };
      const extractFromOutputBlocks = (blocks: unknown): Record<string, unknown> | null => {
        if (!Array.isArray(blocks)) return null;
        const textPart = (blocks as Array<{ type?: string; text?: string }>).find(
          (p) => typeof p?.text === 'string' && p.text.trim().length > 0,
        );
        return tryParseJsonText(textPart?.text);
      };
      const rawOut = tool.result ?? tool.output;
      if (rawOut && typeof rawOut === 'object') {
        const maybeObj = rawOut as Record<string, unknown>;
        if (Array.isArray(maybeObj.results)) {
          parsedResult = maybeObj;
        } else if (
          maybeObj.native &&
          typeof maybeObj.native === 'object' &&
          Array.isArray((maybeObj.native as { output?: unknown }).output)
        ) {
          parsedResult = extractFromOutputBlocks(
            (maybeObj.native as { output?: unknown }).output,
          );
        } else if (Array.isArray(maybeObj.output)) {
          parsedResult = extractFromOutputBlocks(maybeObj.output);
        }
      } else if (typeof rawOut === 'string') {
        parsedResult = tryParseJsonText(rawOut);
      }

      if (parsedResult && Array.isArray(parsedResult.results)) {
        const batchId =
          typeof parsedResult.batchId === 'string' ? parsedResult.batchId : `tool-${tool.id}`;
        const liveMatch = liveWorkerBatches[batchId] ?? latestLiveBatch;
        const workers: WorkerConversationRecord[] = (
          parsedResult.results as Array<Record<string, unknown>>
        ).map((r, idx) => {
          const workerId = String(r.workerId || `w${idx + 1}`);
          const liveW = liveMatch?.workers.find((w) => w.workerId === workerId);
          return {
            workerId,
            title: String(r.title || workerId),
            role: String(r.role || 'recon'),
            subAgentName: typeof r.subAgentName === 'string' ? r.subAgentName : null,
            intent: typeof r.intent === 'string' ? r.intent : liveW?.intent,
            status: (r.status as WorkerConversationRecord['status']) || 'success',
            durationMs: typeof r.durationMs === 'number' ? r.durationMs : undefined,
            toolCallCount: typeof r.toolCallCount === 'number' ? r.toolCallCount : 0,
            attempts: typeof r.attempts === 'number' ? r.attempts : undefined,
            conclusion: typeof r.conclusion === 'string' ? r.conclusion : undefined,
            discoveredAssetsCount: Array.isArray(r.discoveredAssets)
              ? r.discoveredAssets.length
              : undefined,
            findingsCount: Array.isArray(r.findings) ? r.findings.length : undefined,
            error: typeof r.error === 'string' ? r.error : undefined,
            transcript: Array.isArray(r.transcript)
              ? (r.transcript as WorkerTranscriptItem[])
              : undefined,
            liveTools: liveW?.liveTools,
          };
        });
        return { batchId, workers };
      }

      if (latestLiveBatch && ['pending', 'queued', 'running'].includes(tool.status)) {
        return latestLiveBatch;
      }

      const rawTasks = (tool.arguments as { tasks?: Array<Record<string, unknown>> } | undefined)
        ?.tasks;
      if (Array.isArray(rawTasks) && rawTasks.length > 0) {
        return {
          batchId: latestLiveBatch?.batchId || `tool-${tool.id}`,
          workers: rawTasks.map((t, idx) => ({
            workerId: String(t.id || `w${idx + 1}`),
            title: String(t.title || t.id || `子任务 ${idx + 1}`),
            role: String(t.role || 'recon'),
            intent: typeof t.intent === 'string' ? t.intent : undefined,
            status: ['pending', 'queued', 'running'].includes(tool.status)
              ? 'running'
              : tool.status === 'failed'
                ? 'failed'
                : 'success',
            toolCallCount: 0,
          })),
        };
      }

      return latestLiveBatch;
    },
    [liveWorkerBatches, liveWorkerRunMap],
  );

  const openWorkerConversation = useCallback(
    async (tool: ApiRunToolRecord, preferredWorkerId?: string) => {
      setSideQuestionOpen(false);
      let targetTool = tool;
      if (!tool.detailLoaded && !['pending', 'queued', 'running'].includes(tool.status)) {
        setLoadingWorkerToolId(tool.id);
        try {
          const detail = await apiClient.get<ApiRunToolRecord>(
            `/api/v1/runs/${encodeURIComponent(tool.runId)}/tools/${encodeURIComponent(tool.id)}`,
          );
          if (detail) {
            targetTool = { ...tool, ...detail, detailLoaded: true };
            setRunToolsMap((prev) => {
              const list = prev[tool.runId] || [];
              return {
                ...prev,
                [tool.runId]: list.map((item) => (item.id === tool.id ? targetTool : item)),
              };
            });
          }
        } catch {
          // fall back to summary/live data
        } finally {
          setLoadingWorkerToolId(null);
        }
      }
      const batch = parseWorkerBatchFromTool(targetTool);
      if (!batch || batch.workers.length === 0) {
        onToast({
          title: '暂无子对话详情',
          message: '子 Agent 任务组尚未产生可展示的对话记录。',
          variant: 'info',
        });
        return;
      }
      const workerId = preferredWorkerId || batch.workers[0].workerId;
      setSideQuestionOpen(false);
      setProjectDrawerOpen(false);
      setWorkerPanelState({ batchId: batch.batchId, batch, workerId });
    },
    [parseWorkerBatchFromTool, onToast],
  );

  // Compute aggregated worker batches for the active session so embedded project sidebar can list them
  const sessionWorkerBatches = useMemo<WorkerBatchViewData[]>(() => {
    if (!isEmbedded || !activeSessionId) return [];
    const byBatchId = new Map<string, WorkerBatchViewData>();
    for (const run of snapshotRuns) {
      const tools = runToolsMap[run.id] ?? [];
      for (const tool of tools) {
        if (tool.name !== 'dispatch_workers' && tool.toolName !== 'dispatch_workers') continue;
        const parsed = parseWorkerBatchFromTool(tool);
        if (parsed) byBatchId.set(parsed.batchId, parsed);
      }
      const liveIds = liveWorkerRunMap[run.id] ?? [];
      for (const bid of liveIds) {
        const b = liveWorkerBatches[bid];
        if (b) byBatchId.set(b.batchId, b);
      }
    }
    return Array.from(byBatchId.values());
  }, [
    isEmbedded,
    activeSessionId,
    snapshotRuns,
    runToolsMap,
    liveWorkerRunMap,
    liveWorkerBatches,
    parseWorkerBatchFromTool,
  ]);

  useEffect(() => {
    if (!isEmbedded) return;
    onEmbeddedWorkersChange?.(sessionWorkerBatches);
  }, [isEmbedded, sessionWorkerBatches, onEmbeddedWorkersChange]);

  const lastWorkerReqNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isEmbedded || !embeddedOpenWorkerRequest) return;
    if (lastWorkerReqNonceRef.current === embeddedOpenWorkerRequest.nonce) return;
    lastWorkerReqNonceRef.current = embeddedOpenWorkerRequest.nonce;
    const matched = sessionWorkerBatches.find(
      (b) => b.batchId === embeddedOpenWorkerRequest.batchId,
    );
    if (matched) {
      setSideQuestionOpen(false);
      setProjectDrawerOpen(false);
      setWorkerPanelState({
        batchId: matched.batchId,
        batch: matched,
        workerId: embeddedOpenWorkerRequest.workerId || matched.workers[0]?.workerId,
      });
    }
  }, [isEmbedded, embeddedOpenWorkerRequest, sessionWorkerBatches]);

  const renderToolRecord = (tool: ApiRunToolRecord, showIcon = true) => {
    const toolName = toolDisplayName(tool);
    const actionLabel = toolActionLabel(toolName);
    const statusLabel = toolStatusLabel(tool.status);
    if (toolName === 'dispatch_workers') {
      const batchPreview = parseWorkerBatchFromTool(tool);
      const isLoadingDetail = loadingWorkerToolId === tool.id;
      return (
        <div
          key={tool.id}
          className="my-1.5 rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 overflow-hidden"
        >
          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-200/70 dark:border-slate-800/80">
            <div className="flex items-center gap-2 min-w-0">
              <Bot className="h-3.5 w-3.5 text-brand shrink-0" />
              <span className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                并行子 Agent 任务组
              </span>
              {batchPreview && (
                <span className="rounded-full bg-slate-200/70 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500">
                  {batchPreview.workers.length} 个子对话
                </span>
              )}
              {statusLabel && (
                <span
                  className={`text-[11px] font-medium ${
                    statusLabel === '失败'
                      ? 'text-rose-600 dark:text-rose-400'
                      : statusLabel === '已中断'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-sky-600 dark:text-sky-400'
                  }`}
                >
                  {statusLabel}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void openWorkerConversation(tool)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-brand-text hover:bg-sky-50 dark:hover:bg-sky-950/50 transition cursor-pointer"
            >
              {isLoadingDetail ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <MessageSquare className="h-3 w-3" />
              )}
              <span>查看子对话</span>
            </button>
          </div>
          {batchPreview && batchPreview.workers.length > 0 && (
            <div className="divide-y divide-slate-200/60 dark:divide-slate-800/80">
              {batchPreview.workers.map((w) => {
                const dotCls =
                  w.status === 'running'
                    ? 'bg-sky-500 animate-pulse'
                    : w.status === 'success'
                      ? 'bg-emerald-500'
                      : w.status === 'timeout'
                        ? 'bg-amber-500'
                        : w.status === 'failed'
                          ? 'bg-rose-500'
                          : 'bg-slate-400';
                return (
                  <button
                    key={w.workerId}
                    type="button"
                    onClick={() => void openWorkerConversation(tool, w.workerId)}
                    className="w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-white dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${dotCls}`} />
                      <span className="truncate text-[12px] font-medium text-slate-700 dark:text-slate-200">
                        {w.title || w.workerId}
                      </span>
                      <span className="shrink-0 font-mono text-[10.5px] text-slate-400">
                        {w.workerId}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-[11px] text-slate-400">
                      {w.toolCallCount > 0 && (
                        <span className="font-mono">{w.toolCallCount} 步</span>
                      )}
                      <span className="text-brand-text/80">查看 →</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      );
    }
    return (
      <div
        key={tool.id}
        className="flex min-h-7 items-center gap-2 py-0.5 text-[13.5px] text-slate-500 dark:text-slate-400"
      >
        {showIcon && (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-slate-400 dark:text-slate-500">
            {renderToolKindIcon(toolName)}
          </span>
        )}
        <span className="min-w-0 truncate">
          <span>{actionLabel}</span>
          {toolName && toolName !== actionLabel && (
            <code className="ml-1.5 font-mono text-[12.5px] text-slate-500 dark:text-slate-400">
              {toolName}
            </code>
          )}
        </span>
        {statusLabel && (
          <span
            className={`shrink-0 text-[12px] font-medium ${
              statusLabel === '失败'
                ? 'text-rose-600 dark:text-rose-400'
                : statusLabel === '已中断'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-sky-600 dark:text-sky-400'
            }`}
          >
            {statusLabel}
          </span>
        )}
      </div>
    );
  };

  const renderToolGroup = (tools: ApiRunToolRecord[]) => {
    if (tools.length === 1) return renderToolRecord(tools[0]);
    const uniqueNames = [...new Set(tools.map((tool) => toolDisplayName(tool)))];
    const summaryNames =
      uniqueNames.length <= 3
        ? uniqueNames.join('、')
        : `${uniqueNames.slice(0, 3).join('、')} 等`;
    const problemCount = tools.filter((tool) =>
      ['failed', 'cancelled', 'interrupted'].includes(tool.status)
    ).length;
    const isRunning = tools.some((tool) =>
      ['pending', 'queued', 'running'].includes(tool.status)
    );
    return (
      <details key={`tool-group-${tools[0].id}`} className="group/tool-group">
        <summary className="inline-flex max-w-full cursor-pointer list-none items-center gap-1.5 py-1 text-[13.5px] text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 [&::-webkit-details-marker]:hidden">
          <Wrench className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="min-w-0 truncate">
            调用了 {tools.length} 次工具（{summaryNames}）
          </span>
          {problemCount > 0 ? (
            <span className="shrink-0 text-[12px] text-rose-600 dark:text-rose-400">
              {problemCount} 项异常
            </span>
          ) : isRunning ? (
            <span className="shrink-0 text-[12px] text-sky-600 dark:text-sky-400">执行中</span>
          ) : null}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform group-open/tool-group:rotate-180" />
        </summary>
        <div className="ml-2 mt-0.5 space-y-0.5 border-l border-slate-200/80 pl-3 dark:border-slate-700/80">
          {tools.map((tool) => renderToolRecord(tool, true))}
        </div>
      </details>
    );
  };

  const renderRunGroup = (group: DialogueRunGroup, groupIndex: number) => {
    const { run } = group;
    const isOlderHistoryTurn = dialogueRunGroups.length - 1 - groupIndex >= 3;
    const pendingApprovals = activePendingApprovals.filter(
      (approval) => approval.runId === run.id
    );
    const pendingAskUserTools = group.tools.filter(
      (tool) =>
        (tool.toolName === 'ask_user' || tool.name === 'ask_user') &&
        tool.status === 'awaiting_approval'
    );
    const streamedAnswer = streamingContent[run.id] || '';
    const finalContent = group.finalMessage?.content || streamedAnswer;
    const currentPhaseNote = livePhaseNote[run.id]?.trim() || '';
    const isActiveRun = [
      'queued',
      'running',
      'awaiting_approval',
      'pausing',
    ].includes(run.status);
    const isLatestRun = dialogueRunGroups[dialogueRunGroups.length - 1]?.run.id === run.id;
    const runProgress = run.taskProgress ?? (isLatestRun ? snapshotTaskProgress : null);
    const hasRunProgress = Boolean(runProgress && runProgress.steps.length > 0);
    const processOpen =
      expandedRunProcess[run.id] ??
      (pendingApprovals.length > 0 ||
        pendingAskUserTools.length > 0 ||
        (!hasRunProgress && ACTIVE_RUN_PROCESS_STATUS_SET.has(run.status)));
    const hasCompetingRun = dialogueRunGroups.some((candidate) => {
      if (candidate.run.id === run.id) return false;
      return [
        'queued',
        'running',
        'awaiting_approval',
        'pausing',
        'cancelling',
      ].includes(candidate.run.status);
    });
    const processItems = [
      ...group.processMessages.map((message) => ({
        kind: 'message' as const,
        id: message.id,
        createdAt: message.createdAt,
        message,
      })),
      ...group.tools.map((tool) => ({
        kind: 'tool' as const,
        id: tool.id,
        createdAt: tool.createdAt || run.createdAt,
        tool,
      })),
      ...group.legacyToolMessages.map((message) => ({
        kind: 'legacy-tool' as const,
        id: message.id,
        createdAt: message.createdAt,
        message,
      })),
    ].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
        a.id.localeCompare(b.id)
    );
    type ProcessItem = (typeof processItems)[number];
    type GroupedProcessEntry =
      | {
          kind: 'item';
          id: string;
          item: Exclude<ProcessItem, { kind: 'tool' }>;
        }
      | {
          kind: 'tool-group';
          id: string;
          tools: ApiRunToolRecord[];
        };

    const groupSegmentTools = (items: ProcessItem[]): GroupedProcessEntry[] => {
      const grouped: GroupedProcessEntry[] = [];
      for (const item of items) {
        const previous = grouped.at(-1);
        if (item.kind === 'tool') {
          if (previous?.kind === 'tool-group') {
            previous.tools.push(item.tool);
          } else {
            grouped.push({
              kind: 'tool-group',
              id: `tool-group-${item.id}`,
              tools: [item.tool],
            });
          }
        } else {
          grouped.push({
            kind: 'item',
            id: item.id,
            item,
          });
        }
      }
      return grouped;
    };

    const timelineSegments: Array<{
      id: string;
      steeredPrompt: ApiMessage | null;
      items: ProcessItem[];
    }> = [{ id: `seg-${run.id}-0`, steeredPrompt: null, items: [] }];

    for (const item of processItems) {
      if (item.kind === 'message' && item.message.role === 'user') {
        timelineSegments.push({
          id: `seg-${item.id}`,
          steeredPrompt: item.message,
          items: [],
        });
      } else {
        timelineSegments[timelineSegments.length - 1].items.push(item);
      }
    }

    const hasRunStatusDetail =
      Boolean(currentPhaseNote) ||
      ['queued', 'pausing', 'paused', 'cancelled'].includes(run.status);
    const hasProcessContent =
      processItems.length > 0 ||
      pendingApprovals.length > 0 ||
      pendingAskUserTools.length > 0 ||
      hasRunStatusDetail;
    const processRecordCount = processItems.filter(
      (item) => !(item.kind === 'message' && item.message.role === 'user')
    ).length;
    const cleanPromptContent = (content: string) =>
      content.replace(/\n\n\[附件：[^\]]*\]$/u, '').trim();
    const renderMessageAttachment = (attachment: ApiAttachment) => {
      const previewUrl = `/api/v1/artifacts/${encodeURIComponent(attachment.id)}/preview`;
      const isImage =
        attachment.contentType.startsWith('image/') ||
        /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(attachment.filename);
      if (isImage) {
        return (
          <button
            key={attachment.id}
            type="button"
            onClick={() => setPreviewImage({ url: previewUrl, filename: attachment.filename })}
            className="group/attachment relative h-20 w-20 sm:h-24 sm:w-24 shrink-0 overflow-hidden rounded-xl border border-white/25 bg-white/10 shadow-xs transition hover:ring-2 hover:ring-white/45 cursor-zoom-in"
            title="点击展开大图预览"
            aria-label={`预览图片 ${attachment.filename}`}
          >
            <img
              src={previewUrl}
              alt={attachment.filename}
              loading="lazy"
              className="h-full w-full object-cover transition-transform duration-200 group-hover/attachment:scale-[1.03]"
            />
          </button>
        );
      }
      return (
        <button
          key={attachment.id}
          type="button"
          onClick={() =>
            void apiClient
              .download(
                `/api/v1/artifacts/${encodeURIComponent(attachment.id)}/download`,
                attachment.filename,
              )
              .catch((error) =>
                onToast({
                  title: '下载附件失败',
                  message: error instanceof ApiError ? error.message : '无法读取附件',
                  variant: 'error',
                }),
              )
          }
          className="inline-flex max-w-full items-center gap-2 rounded-lg border border-white/25 bg-white/10 px-2.5 py-2 text-left transition-colors hover:bg-white/20"
          title={`下载 ${attachment.filename}`}
        >
          <FileText aria-hidden="true" className="h-5 w-5 shrink-0 text-white/85" />
          <span className="min-w-0">
            <span className="block max-w-52 truncate text-[11px] font-medium text-white">
              {attachment.filename}
            </span>
            <span className="mt-0.5 block text-[10px] text-white/70">
              {formatBytes(attachment.size)} · 文件
            </span>
          </span>
          <Download aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-white/70" />
        </button>
      );
    };
    const askUserWaitMs = group.tools.reduce((sum, tool) => {
      if (
        (tool.toolName === 'ask_user' || tool.name === 'ask_user') &&
        tool.status === 'success' &&
        tool.createdAt
      ) {
        const res = (tool.result ?? tool.output) as { answeredAt?: string } | null | undefined;
        const endIso =
          (typeof res?.answeredAt === 'string' && res.answeredAt) || tool.updatedAt;
        if (endIso) {
          const diff = new Date(endIso).getTime() - new Date(tool.createdAt).getTime();
          if (Number.isFinite(diff) && diff > 0) return sum + diff;
        }
      }
      return sum;
    }, 0);
    const runStartMs = new Date(run.createdAt).getTime();
    const rawEndIso = run.completedAt || run.updatedAt;
    const rawEndMs = rawEndIso ? new Date(rawEndIso).getTime() : NaN;
    const adjustedEndIso =
      Number.isFinite(runStartMs) && Number.isFinite(rawEndMs)
        ? new Date(Math.max(runStartMs, rawEndMs - askUserWaitMs)).toISOString()
        : rawEndIso;
    const runDurationLabel = formatRunDuration(run.createdAt, adjustedEndIso);
    const liveReasoningText = streamingReasoning[run.id]?.trim() || '';
    const errorMeta = (() => {
      const text = run.error?.trim() || (run.status === 'failed' ? '任务执行异常终止，请重试' : '');
      if (!text) return null;
      const isInterrupted = /中断|interrupted|重启|restart/i.test(text);
      const isProviderLimit = /429|rate|limit|quota|余额|timeout|超时|context|token/i.test(text);
      if (run.status === 'success' || isInterrupted) {
        return {
          tone: 'amber' as const,
          label: isInterrupted ? '执行已中断' : '提示',
          message: text,
          hint: isInterrupted ? '前序上下文已保留，可继续执行' : null,
          actionLabel: isInterrupted ? '继续执行' : '重试',
        };
      }
      return {
        tone: 'rose' as const,
        label: isProviderLimit ? '模型服务异常' : '执行失败',
        message: text,
        hint: isProviderLimit ? '可稍后重试或切换其他模型' : null,
        actionLabel: '重试',
      };
    })();
    const renderProcessSegmentBody = (
      segmentItems: ProcessItem[],
      includeTrailingStatus: boolean
    ) => {
      const grouped = groupSegmentTools(segmentItems);
      return (
        <div className="space-y-2.5">
          {includeTrailingStatus && run.status === 'queued' && (
            <div className="flex items-center gap-2 rounded-md bg-amber-50 px-2.5 py-1.5 text-[13px] text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
              <Hourglass className="h-3.5 w-3.5" />
              等待执行槽位
            </div>
          )}
          {includeTrailingStatus && run.status === 'pausing' && (
            <div className="flex items-center gap-2 rounded-md bg-orange-50 px-2.5 py-1.5 text-[13px] text-orange-700 dark:bg-orange-950/30 dark:text-orange-300">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              正在完成当前步骤并保存暂停断点
            </div>
          )}
          {includeTrailingStatus && run.status === 'paused' && (
            <div className="flex items-center gap-2 rounded-md bg-slate-100 px-2.5 py-1.5 text-[13px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <PauseCircle className="h-3.5 w-3.5" />
              已暂停。发送新消息会创建新的对话轮次，本轮可稍后继续
            </div>
          )}
          {includeTrailingStatus && run.status === 'cancelled' && (
            <div className="flex items-center gap-2 rounded-md bg-slate-100 px-2.5 py-1.5 text-[13px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <XCircle className="h-3.5 w-3.5" />
              该历史任务已结束
            </div>
          )}

          {grouped.map((entry) => {
            if (entry.kind === 'tool-group') return renderToolGroup(entry.tools);
            const item = entry.item;
            const message = item.message;
            if (item.kind === 'legacy-tool') {
              return (
                <div
                  key={item.id}
                  className="flex min-h-7 items-center gap-2 py-0.5 text-[13.5px] text-slate-500 dark:text-slate-400"
                >
                  <Terminal className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="truncate">
                    调用了{' '}
                    <code className="font-mono text-[12.5px]">{message.toolName || '工具'}</code>
                  </span>
                </div>
              );
            }
            if (!message.content.trim()) return null;
            return (
              <div
                key={item.id}
                data-quote-message-id={message.id}
                data-quote-role="assistant"
                className="text-[14px] leading-relaxed text-slate-700 dark:text-slate-200"
              >
                <MarkdownRenderer
                  content={message.content}
                  sessionId={run.conversationId || activeSessionId || undefined}
                  onPreviewImage={(url, filename) => setPreviewImage({ url, filename })}
                />
              </div>
            );
          })}

          {includeTrailingStatus && pendingApprovals.map(renderApprovalCard)}
        </div>
      );
    };

    const renderPromptBubble = (prompt: ApiMessage, isSteered = false) => {
      const promptTextClean = cleanPromptContent(prompt.content);
      const promptCopyId = `prompt-${prompt.id}`;
      return (
        <div key={prompt.id} className="group/prompt flex items-start justify-end gap-2.5">
          <div className="flex min-w-0 max-w-[86%] flex-col items-end">
            {isSteered && (
              <span className="mb-1 px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/60 border border-sky-200/80 dark:border-sky-800 text-[11px] font-medium text-brand-text dark:text-sky-300">
                中途补充指令
              </span>
            )}
            {!isSteered && run.references && run.references.length > 0 && (
              <MessageReferenceBadges
                references={run.references}
                onInspect={(ref) =>
                  handleInspectReference(
                    ref.kind === 'quote'
                      ? { kind: 'quote', id: ref.id, label: 'Quote', text: ref.text, note: ref.note }
                      : { kind: ref.kind, id: ref.id, label: ref.label },
                    false,
                  )
                }
              />
            )}
            <div
              data-quote-message-id={prompt.id}
              data-quote-role="user"
              className={`max-w-full rounded-2xl rounded-tr-md bg-brand px-4 py-3 text-left text-[15px] leading-relaxed text-white shadow-sm dark:bg-sky-800 transition-opacity ${
                isOptimisticId(prompt.id) ? 'opacity-90' : ''
              }`}
            >
              {prompt.attachments && prompt.attachments.length > 0 && (
                <div className="mb-2 flex flex-wrap justify-end gap-1.5">
                  {prompt.attachments.map(renderMessageAttachment)}
                </div>
              )}
              {promptTextClean && (
                <CollapsibleUserPromptText
                  text={promptTextClean}
                  defaultCollapsed={isOlderHistoryTurn}
                  references={!isSteered ? run.references : undefined}
                  onInspectReference={(target) => handleInspectReference(target, false)}
                />
              )}
            </div>
            {isOptimisticId(prompt.id) ? (
              <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-400">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>发送中...</span>
              </span>
            ) : (
              promptTextClean && (
                <button
                  type="button"
                  onClick={() => handleCopyMessage(promptCopyId, promptTextClean, '提问内容')}
                  title="复制提问内容"
                  aria-label="复制提问内容"
                  className="mt-1 h-6 w-6 shrink-0 rounded-md flex items-center justify-center text-slate-400 opacity-0 group-hover/prompt:opacity-100 focus:opacity-100 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-opacity cursor-pointer"
                >
                  {copiedKey === promptCopyId ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              )
            )}
          </div>
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-[12px] font-bold text-slate-700 dark:bg-slate-700 dark:text-slate-200">
            {identity?.user?.name?.slice(0, 2).toUpperCase() || 'OP'}
          </div>
        </div>
      );
    };

    return (
      <section key={run.id} data-run-id={run.id} className="space-y-4">
        {group.prompts.map((prompt) => renderPromptBubble(prompt, false))}

        <div className="flex items-start">
          <article className="min-w-0 flex-1">
            <div className="space-y-3 py-1">
              {(() => {
                const isPausedRun = run.status === 'paused';
                if ((!isActiveRun && !isPausedRun) || !runProgress || runProgress.steps.length === 0) {
                  return null;
                }
                const steps = runProgress.steps;
                const doneCount = steps.filter(
                  (s) => s.status === 'done' || s.status === 'skipped'
                ).length;
                const activeStep = steps.find((s) => s.status === 'in_progress');
                return (
                  <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 px-3.5 py-2.5">
                    <button
                      type="button"
                      onClick={() => setTaskProgressOpen((prev) => !prev)}
                      aria-expanded={taskProgressOpen}
                      className="w-full flex items-center justify-between gap-3 text-left cursor-pointer group"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[12.5px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                          {runProgress.title}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950/60 border border-sky-200/70 dark:border-sky-800/70 font-mono text-[11px] font-semibold text-brand-text dark:text-sky-300 shrink-0">
                          {doneCount}/{steps.length}
                        </span>
                        {isPausedRun && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/50 border border-amber-200/80 dark:border-amber-800/70 text-[11px] font-medium text-amber-700 dark:text-amber-300 shrink-0">
                            已暂停
                          </span>
                        )}
                        {!taskProgressOpen && activeStep && (
                          <span className="text-[12px] text-slate-500 dark:text-slate-400 truncate">
                            {isPausedRun ? '暂停于：' : '当前：'}
                            {activeStep.title}
                          </span>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 text-[11.5px] text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200 shrink-0">
                        <span>{taskProgressOpen ? '收起' : '展开'}</span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 transition-transform ${
                            taskProgressOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </span>
                    </button>

                    {taskProgressOpen && (
                      <div className="mt-2 pt-2 border-t border-slate-200/70 dark:border-slate-800/80 space-y-1.5">
                        {runProgress.goal && (
                          <p className="text-[12px] text-slate-500 dark:text-slate-400 leading-snug pb-1">
                            {runProgress.goal}
                          </p>
                        )}
                        {steps.map((step, idx) => (
                          <div
                            key={step.id || idx}
                            className="flex items-start gap-2 text-[12.5px] leading-snug"
                          >
                            <span className="mt-0.5 shrink-0">
                              {step.status === 'done' ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              ) : step.status === 'in_progress' ? (
                                isPausedRun ? (
                                  <PauseCircle className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
                                ) : (
                                  <Loader2 className="w-3.5 h-3.5 text-brand-text dark:text-sky-400 animate-spin" />
                                )
                              ) : step.status === 'failed' ? (
                                <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
                              ) : (
                                <span className="inline-block w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-slate-600" />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <span
                                className={
                                  step.status === 'in_progress'
                                    ? isPausedRun
                                      ? 'font-semibold text-amber-700 dark:text-amber-300'
                                      : 'font-semibold text-brand-text dark:text-sky-300'
                                    : step.status === 'done'
                                      ? 'font-medium text-slate-700 dark:text-slate-200'
                                      : step.status === 'skipped'
                                        ? 'text-slate-400 line-through'
                                        : step.status === 'failed'
                                          ? 'font-medium text-rose-600 dark:text-rose-400'
                                          : 'text-slate-500 dark:text-slate-400'
                                }
                              >
                                {step.title}
                              </span>
                              {step.summary && (
                                <span className="ml-2 text-[11.5px] text-slate-500 dark:text-slate-400">
                                  — {step.summary}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
              {hasProcessContent &&
                timelineSegments.map((segment, segIdx) => {
                  const isLastSegment = segIdx === timelineSegments.length - 1;
                  const segHasContent =
                    segment.items.length > 0 ||
                    (isLastSegment &&
                      (pendingApprovals.length > 0 ||
                        hasRunStatusDetail));
                  return (
                    <React.Fragment key={segment.id}>
                      {segment.steeredPrompt && (
                        <div className="py-1.5">{renderPromptBubble(segment.steeredPrompt, true)}</div>
                      )}
                      {segHasContent &&
                        (isActiveRun && !hasRunProgress ? (
                          renderProcessSegmentBody(segment.items, isLastSegment)
                        ) : (
                          <div>
                            <button
                              type="button"
                              aria-expanded={processOpen}
                              data-run-process-summary
                              onClick={() => {
                                const next = !processOpen;
                                setExpandedRunProcess((prev) => ({ ...prev, [run.id]: next }));
                                if (next) void loadRunTools(run.id);
                              }}
                              className="inline-flex cursor-pointer items-center gap-1.5 py-0.5 text-[14px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                            >
                              <span>
                                {segIdx === 0
                                  ? isActiveRun
                                    ? '执行过程'
                                    : runDurationLabel
                                      ? `已执行 ${runDurationLabel}`
                                      : '执行过程'
                                  : '补充后执行'}
                                {segment.items.length > 0
                                  ? ` · ${segment.items.length} 步`
                                  : segIdx === 0 && processRecordCount > 0
                                    ? ` · ${processRecordCount} 步`
                                    : ''}
                              </span>
                              <ChevronDown
                                className={`h-4 w-4 text-slate-400 transition-transform ${
                                  processOpen ? 'rotate-180' : ''
                                }`}
                              />
                            </button>
                            {processOpen && (
                              <div className="mt-2 border-l-2 border-slate-200/80 pl-3.5 dark:border-slate-800">
                                {renderProcessSegmentBody(segment.items, isLastSegment)}
                              </div>
                            )}
                          </div>
                        ))}
                    </React.Fragment>
                  );
                })}

              {errorMeta && (
                <div
                  role="alert"
                  className={`flex items-start gap-2 border-l-2 py-1 pl-3 text-[14px] ${
                    errorMeta.tone === 'amber'
                      ? 'border-amber-400 text-amber-800 dark:border-amber-500/80 dark:text-amber-300'
                      : 'border-rose-400 text-rose-700 dark:border-rose-500/80 dark:text-rose-300'
                  }`}
                >
                  <AlertTriangle
                    aria-hidden="true"
                    className={`mt-0.5 h-4 w-4 shrink-0 ${
                      errorMeta.tone === 'amber'
                        ? 'text-amber-500 dark:text-amber-400'
                        : 'text-rose-500 dark:text-rose-400'
                    }`}
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="leading-snug">
                      <span className="font-semibold">{errorMeta.label}：</span>
                      <span className="text-slate-600 dark:text-slate-300">{errorMeta.message}</span>
                    </div>
                    {errorMeta.hint && isLatestRun && (
                      <div className="text-[12.5px] text-slate-400 dark:text-slate-500">
                        {errorMeta.hint}
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="space-y-3">
                {finalContent ? (
                  <MarkdownRenderer
                    content={finalContent}
                    emptyText="（空响应）"
                    sessionId={run.conversationId || activeSessionId || undefined}
                    onPreviewImage={(url, filename) => setPreviewImage({ url, filename })}
                    onCopy={(text, label) => {
                      void copyToClipboard(text).then((ok) => {
                        if (ok) {
                          onToast({ title: '已复制到剪贴板', message: label });
                        } else {
                          onToast({
                            title: '复制失败',
                            message: '浏览器阻止了剪贴板访问，请手动选中复制。',
                            variant: 'error',
                          });
                        }
                      });
                    }}
                    formDisabled={!canExecuteRun || sendingRun}
                    onFormSubmit={(text) => handleSendPrompt(text)}
                  />
                ) : run.status === 'failed' ? null : !isActiveRun ? (
                  <div className="flex items-center gap-2 text-[13.5px] text-slate-400 dark:text-slate-500">
                    <MessageSquare className="h-4 w-4" />
                    本轮没有生成最终回答
                  </div>
                ) : null}

                {isActiveRun && liveReasoningText && (
                  <LiveReasoningWindow text={liveReasoningText} />
                )}

                {isActiveRun && run.status !== 'awaiting_approval' && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex items-center gap-2 rounded-lg border border-sky-200/70 bg-sky-50/60 px-3 py-2 text-[14px] text-brand-text dark:border-sky-900/60 dark:bg-sky-950/30 dark:text-sky-300"
                  >
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                    <span className="font-medium shrink-0">执行中</span>
                    <span className="min-w-0 truncate text-slate-500 dark:text-slate-400">
                      {run.status === 'pausing'
                        ? '正在完成当前步骤并保存暂停断点...'
                        : run.status === 'queued'
                          ? '等待执行槽位...'
                          : currentPhaseNote ||
                            (liveReasoningText ? '模型思考中...' : '正在等待大模型输出...')}
                    </span>
                  </div>
                )}

                {(() => {
                  const runOutputFiles = sessionAttachments.filter(
                    (artifact) => artifact.runId === run.id && !artifact.toolCallId
                  );

                  // Match vulnerabilities & facts created or updated during this run
                  const matchedVulnIds = new Set<string>();
                  const matchedFactIds = new Set<string>();
                  for (const tool of group.tools) {
                    const tName = (tool.toolName || tool.name || '').toLowerCase();
                    const resObj =
                      tool.result && typeof tool.result === 'object'
                        ? (tool.result as Record<string, unknown>)
                        : null;
                    if (tName.includes('save_finding') || tName.includes('update_finding')) {
                      const resId = typeof resObj?.id === 'string' ? resObj.id : null;
                      const argId =
                        typeof tool.arguments?.findingId === 'string'
                          ? tool.arguments.findingId
                          : null;
                      if (resId) matchedVulnIds.add(resId);
                      if (argId) matchedVulnIds.add(argId);
                    }
                    if (
                      tName.includes('save_project_fact') ||
                      tName.includes('save_fact') ||
                      tName.includes('update_project_fact')
                    ) {
                      const resId = typeof resObj?.id === 'string' ? resObj.id : null;
                      const argId =
                        typeof tool.arguments?.factId === 'string' ? tool.arguments.factId : null;
                      if (resId) matchedFactIds.add(resId);
                      if (argId) matchedFactIds.add(argId);
                    }
                  }

                  const runVulns = vulns.filter(
                    (v) => v.run_id === run.id || matchedVulnIds.has(v.id)
                  );

                  const runStartMs = new Date(run.createdAt).getTime();
                  const runEndMs = new Date(
                    run.completedAt || run.updatedAt || Date.now()
                  ).getTime();
                  const runFacts = facts.filter((f) => {
                    if (f.status !== 'active') return false;
                    if (matchedFactIds.has(f.id)) return true;
                    if (!activeSession || f.source_conversation_id !== activeSession.id) {
                      return false;
                    }
                    if (!Number.isFinite(runStartMs) || !Number.isFinite(runEndMs)) return false;
                    const createdMs = new Date(f.created_at).getTime();
                    const updatedMs = new Date(f.updated_at || f.created_at).getTime();
                    const inWindow = (ms: number) =>
                      Number.isFinite(ms) && ms >= runStartMs - 1500 && ms <= runEndMs + 2500;
                    return inWindow(createdMs) || inWindow(updatedMs);
                  });

                  const isProjectBoundRun = Boolean(activeSessionProject);
                  const runWorkerTools = group.tools.filter(
                    (t) => toolDisplayName(t) === 'dispatch_workers',
                  );
                  const runWorkerEntries: Array<{
                    tool: ApiRunToolRecord;
                    worker: WorkerConversationRecord;
                  }> = [];
                  for (const wt of runWorkerTools) {
                    const batch = parseWorkerBatchFromTool(wt);
                    if (batch && batch.workers.length > 0) {
                      for (const w of batch.workers) {
                        runWorkerEntries.push({ tool: wt, worker: w });
                      }
                    } else {
                      runWorkerEntries.push({
                        tool: wt,
                        worker: {
                          workerId: wt.id,
                          title: '并行子 Agent 任务组',
                          role: 'recon',
                          status: ['pending', 'queued', 'running'].includes(wt.status)
                            ? 'running'
                            : wt.status === 'failed'
                              ? 'failed'
                              : 'success',
                          toolCallCount: 0,
                        },
                      });
                    }
                  }
                  const totalKnowledge = runVulns.length + runWorkerEntries.length;
                  if ((!isProjectBoundRun && runOutputFiles.length === 0 && totalKnowledge === 0) || (isProjectBoundRun && totalKnowledge === 0)) {
                    return null;
                  }

                  const downloadOutputFile = (file: ApiAttachment) => {
                    const displayName = file.filename.replace(/^output\//, '');
                    void apiClient
                      .download(
                        `/api/v1/artifacts/${encodeURIComponent(file.id)}/download`,
                        displayName
                      )
                      .catch((err) =>
                        onToast({
                          title: '下载失败',
                          message:
                            err instanceof ApiError ? err.message : '无法下载产物文件',
                          variant: 'error',
                        })
                      );
                  };

                  const projectFileNamesInRun = new Set<string>();
                  for (const pf of activeProjectFiles) {
                    if (pf.filename) projectFileNamesInRun.add(pf.filename);
                  }
                  for (const tool of group.tools) {
                    const tName = (tool.toolName || tool.name || '').toLowerCase();
                    if (tName.includes('save_project_file')) {
                      const resObj =
                        tool.result && typeof tool.result === 'object'
                          ? (tool.result as Record<string, unknown>)
                          : null;
                      const argName =
                        typeof tool.arguments?.filename === 'string'
                          ? tool.arguments.filename
                          : typeof tool.arguments?.path === 'string'
                            ? tool.arguments.path
                            : null;
                      const resName = typeof resObj?.filename === 'string' ? resObj.filename : null;
                      if (argName) projectFileNamesInRun.add(argName.replace(/^output\//, ''));
                      if (resName) projectFileNamesInRun.add(resName.replace(/^output\//, ''));
                    }
                  }
                  const isProjectFileAttachment = (file: ApiAttachment) => {
                    if (!isProjectBoundRun) return false;
                    const displayName = file.filename.replace(/^output\//, '');
                    return (
                      projectFileNamesInRun.has(displayName) ||
                      projectFileNamesInRun.has(file.filename)
                    );
                  };
                  const sortedRunOutputFiles = [...runOutputFiles].sort((a, b) => {
                    const aProj = isProjectFileAttachment(a) ? 0 : 1;
                    const bProj = isProjectFileAttachment(b) ? 0 : 1;
                    return aProj - bProj;
                  });

                  const renderCompactFileRow = (file: ApiAttachment) => {
                    const displayName = file.filename.replace(/^output\//, '');
                    const isProjFile = isProjectFileAttachment(file);
                    const isImageFile =
                      file.contentType.startsWith('image/') ||
                      /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(displayName);
                    const previewUrl = `/api/v1/artifacts/${encodeURIComponent(file.id)}/preview`;
                    if (isImageFile) {
                      return (
                        <div
                          key={file.id}
                          className="group/row w-full px-3.5 py-2 flex items-center gap-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
                        >
                          <button
                            type="button"
                            onClick={() => setPreviewImage({ url: previewUrl, filename: displayName })}
                            title="点击展开大图预览"
                            className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 cursor-zoom-in"
                          >
                            <img
                              src={previewUrl}
                              alt={displayName}
                              loading="lazy"
                              className="h-full w-full object-cover transition-transform duration-200 hover:scale-105"
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => setPreviewImage({ url: previewUrl, filename: displayName })}
                            className="flex-1 min-w-0 text-left text-[12.5px] font-medium text-slate-700 dark:text-slate-200 hover:text-brand-text cursor-zoom-in"
                          >
                            点击预览图片
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadOutputFile(file)}
                            title={`下载 ${displayName}`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-brand-text hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    }
                    return (
                      <button
                        key={file.id}
                        type="button"
                        onClick={() => downloadOutputFile(file)}
                        title={`点击下载 ${displayName} (${formatBytes(file.size)})`}
                        className="group/row w-full px-3.5 py-2 flex items-center gap-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                      >
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[11.5px] font-semibold shrink-0 whitespace-nowrap ${
                            isProjFile
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300'
                              : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300'
                          }`}
                        >
                          <FileText className="w-3.5 h-3.5 shrink-0" />
                          <span>{isProjFile ? '项目资料' : '会话文件'}</span>
                        </span>
                        <span className="flex-1 min-w-0 truncate text-[13px] font-medium text-slate-800 dark:text-slate-200">
                          {displayName}
                        </span>
                        <span className="text-[11.5px] font-mono text-slate-400 shrink-0">
                          {formatBytes(file.size)}
                        </span>
                        <Download className="w-3.5 h-3.5 text-slate-400 group-hover/row:text-brand-text shrink-0 transition-colors" />
                      </button>
                    );
                  };

                  const vulnShortLabel: Record<ProjectVulnerabilityItem['severity'], string> = {
                    critical: '严重',
                    high: '高危',
                    medium: '中危',
                    low: '低危',
                    info: '信息',
                  };
                  const factShortLabel: Record<ProjectFactItem['category'], string> = {
                    target: '目标',
                    infra: '基础',
                    auth: '认证',
                    business: '业务',
                    finding: '发现',
                    chain: '链路',
                    exploit: '利用',
                    poc: '样本',
                    note: '备注',
                  };

                  const isKnowledgeExpanded = Boolean(expandedRunKnowledge[run.id]);

                  return (
                    <div className="space-y-2 pt-1">
                      {totalKnowledge > 0 && (
                        <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/70 overflow-hidden">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRunKnowledge((prev) => ({
                                ...prev,
                                [run.id]: !prev[run.id],
                              }))
                            }
                            aria-expanded={isKnowledgeExpanded}
                            className="w-full px-3.5 py-2 flex items-center justify-between gap-3 text-left hover:bg-slate-100/70 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                          >
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0 text-[13px]">
                              <span className="font-medium text-slate-700 dark:text-slate-200">
                                本轮记录
                              </span>
                              {runVulns.length > 0 && (
                                <span className="inline-flex items-center gap-1.5 font-medium text-rose-700 dark:text-rose-300">
                                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                  <span>{runVulns.length} 项漏洞</span>
                                </span>
                              )}
                              {runWorkerEntries.length > 0 && (
                                <span
                                  role="button"
                                  tabIndex={0}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const first = runWorkerEntries[0];
                                    void openWorkerConversation(first.tool, first.worker.workerId);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      const first = runWorkerEntries[0];
                                      void openWorkerConversation(first.tool, first.worker.workerId);
                                    }
                                  }}
                                  title="点击直接在右侧打开本轮子 Agent 对话"
                                  className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 -my-0.5 font-medium text-brand-text dark:text-sky-300 hover:bg-sky-100/80 dark:hover:bg-sky-950/60 transition-colors cursor-pointer"
                                >
                                  <Bot className="w-3.5 h-3.5 shrink-0" />
                                  <span>{runWorkerEntries.length} 个子对话</span>
                                </span>
                              )}
                            </div>
                            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-500 dark:text-slate-400 shrink-0">
                              <span>{isKnowledgeExpanded ? '收起' : '展开'}</span>
                              <ChevronDown
                                className={`w-3.5 h-3.5 transition-transform ${
                                  isKnowledgeExpanded ? 'rotate-180' : ''
                                }`}
                              />
                            </span>
                          </button>

                          {isKnowledgeExpanded && (
                            <div className="border-t border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950/60 divide-y divide-slate-100 dark:divide-slate-800/70">
                              {runVulns.map((v) => {
                                const vulnProj = projectById.get(v.project_id);
                                const isCrossProject = Boolean(
                                  vulnProj && vulnProj.id !== activeSessionProject?.id
                                );
                                return (
                                  <button
                                    key={`vuln-${v.id}`}
                                    type="button"
                                    onClick={() => setSelectedContextVuln(v)}
                                    title={`${VULN_SEVERITY_META[v.severity].label}${vulnProj ? ` · ${vulnProj.name}` : ''} · ${v.title}`}
                                    className="group/row w-full px-3.5 py-2 flex items-center gap-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                                  >
                                    <span
                                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[11.5px] font-semibold shrink-0 whitespace-nowrap ${VULN_SEVERITY_META[v.severity].badgeClass}`}
                                    >
                                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                                      <span>{vulnShortLabel[v.severity]}</span>
                                    </span>
                                    <span className="flex-1 min-w-0 truncate text-[13.5px] font-medium text-slate-900 dark:text-slate-100">
                                      {v.title}
                                    </span>
                                    {isCrossProject && vulnProj && (
                                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-medium text-slate-600 dark:text-slate-300 shrink-0 max-w-28 truncate">
                                        {vulnProj.name}
                                      </span>
                                    )}
                                    <Eye className="w-3.5 h-3.5 text-slate-400 group-hover/row:text-brand-text shrink-0 transition-colors" />
                                  </button>
                                );
                              })}
                              {runWorkerEntries.map(({ tool: wt, worker: w }) => {
                                const dotCls =
                                  w.status === 'running'
                                    ? 'bg-sky-500 animate-pulse'
                                    : w.status === 'success'
                                      ? 'bg-emerald-500'
                                      : w.status === 'timeout'
                                        ? 'bg-amber-500'
                                        : w.status === 'failed'
                                          ? 'bg-rose-500'
                                          : 'bg-slate-400';
                                return (
                                  <button
                                    key={`worker-${wt.id}-${w.workerId}`}
                                    type="button"
                                    onClick={() => void openWorkerConversation(wt, w.workerId)}
                                    className="group/row w-full px-3.5 py-2 flex items-center gap-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                                  >
                                    <span className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-md border border-sky-200 dark:border-sky-800/70 bg-sky-50 dark:bg-sky-950/50 text-[11.5px] font-semibold text-brand-text dark:text-sky-300 shrink-0 whitespace-nowrap">
                                      <span className={`h-1.5 w-1.5 rounded-full ${dotCls}`} />
                                      <span>子对话</span>
                                    </span>
                                    <span className="flex-1 min-w-0 truncate text-[13.5px] font-medium text-slate-800 dark:text-slate-100">
                                      {w.title || w.workerId}
                                    </span>
                                    <span className="font-mono text-[11px] text-slate-400 shrink-0">
                                      {w.workerId}
                                    </span>
                                    <span className="text-[11.5px] text-brand-text/80 shrink-0">
                                      查看 →
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {!isProjectBoundRun && runOutputFiles.length > 0 && (
                        runOutputFiles.length <= 2 ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {runOutputFiles.map((file) => {
                              const displayName = file.filename.replace(/^output\//, '');
                              return (
                                <button
                                  key={file.id}
                                  type="button"
                                  onClick={() => downloadOutputFile(file)}
                                  title={`点击下载 ${displayName} (${formatBytes(file.size)})`}
                                  className="group/out inline-flex max-w-full items-center gap-2 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900 px-3 py-1.5 text-[13px] text-slate-800 dark:text-slate-100 hover:border-sky-300 hover:bg-sky-50/50 dark:hover:border-sky-700 dark:hover:bg-sky-950/30 transition-colors cursor-pointer"
                                >
                                  <FileText className="w-3.5 h-3.5 text-brand-text dark:text-sky-400 shrink-0" />
                                  <span className="truncate max-w-60 font-medium">{displayName}</span>
                                  <span className="text-[11.5px] font-mono text-slate-500 shrink-0">
                                    {formatBytes(file.size)}
                                  </span>
                                  <Download className="w-3.5 h-3.5 text-slate-500 group-hover/out:text-brand-text shrink-0 transition-colors" />
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/70 overflow-hidden">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedRunKnowledge((prev) => ({
                                  ...prev,
                                  [run.id]: !prev[run.id],
                                }))
                              }
                              aria-expanded={isKnowledgeExpanded}
                              className="w-full px-3.5 py-2 flex items-center justify-between gap-3 text-left hover:bg-slate-100/70 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2 text-[13px] font-medium text-slate-700 dark:text-slate-200">
                                <FileText className="w-3.5 h-3.5 text-brand-text dark:text-sky-400 shrink-0" />
                                <span>生成文件 · {runOutputFiles.length} 份</span>
                              </span>
                              <span className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-500 dark:text-slate-400 shrink-0">
                                <span>{isKnowledgeExpanded ? '收起' : '展开'}</span>
                                <ChevronDown
                                  className={`w-3.5 h-3.5 transition-transform ${
                                    isKnowledgeExpanded ? 'rotate-180' : ''
                                  }`}
                                />
                              </span>
                            </button>
                            {isKnowledgeExpanded && (
                              <div className="border-t border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950/60 divide-y divide-slate-100 dark:divide-slate-800/70">
                                {runOutputFiles.map(renderCompactFileRow)}
                              </div>
                            )}
                          </div>
                        )
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2 text-[13px] text-slate-400">
                  {finalContent && !isActiveRun && (
                    <button
                      type="button"
                      onClick={() => handleCopyMessage(`answer-${run.id}`, finalContent, '完整回答')}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
                      title={copiedKey === `answer-${run.id}` ? '已复制' : '复制完整回答'}
                      aria-label={copiedKey === `answer-${run.id}` ? '已复制' : '复制完整回答'}
                    >
                      {copiedKey === `answer-${run.id}` ? (
                        <Check className="h-4 w-4 text-emerald-500" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  )}
                  {!isActiveRun && (() => {
                    const replyIso =
                      group.finalMessage?.createdAt ||
                      run.completedAt ||
                      run.updatedAt ||
                      run.createdAt;
                    if (!replyIso) return null;
                    return (
                      <time
                        dateTime={replyIso}
                        title={formatLocalDateTime(replyIso)}
                        className="text-[13px] text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300 transition-colors cursor-default"
                      >
                        {formatRelativeTime(replyIso)}
                      </time>
                    );
                  })()}
                  {run.status === 'paused'
                    ? hasCompetingRun
                      ? '当前会话有其他任务运行，完成后可继续本轮'
                      : '可继续本轮，也可直接发送新消息'
                    : null}
                </div>
                <div className="flex items-center gap-2">
                  {run.status === 'paused' && isLatestRun && (
                    <button
                      type="button"
                      disabled={
                        !canExecuteRun ||
                        controllingRunId === run.id ||
                        hasCompetingRun
                      }
                      onClick={() => void handleRunControl(run.id, 'resume')}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <Play className="h-3 w-3 text-brand-text" />
                      继续执行
                    </button>
                  )}
                  {run.status === 'failed' && isLatestRun && (
                    <button
                      type="button"
                      disabled={!canExecuteRun || controllingRunId === run.id}
                      onClick={() => setPendingRetryRunId(run.id)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <RefreshCw className="h-3 w-3 text-brand-text" />
                      {errorMeta?.actionLabel || '重试'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </article>
        </div>

        {pendingAskUserTools.length > 0 && (
          <div className="pt-1">
            <div className="inline-flex items-center gap-2 rounded-full border border-sky-200/90 dark:border-sky-800/80 bg-sky-50/80 dark:bg-sky-950/40 px-3 py-1 text-[12px] font-medium text-brand-text dark:text-sky-300">
              <span className="h-2 w-2 rounded-full bg-brand animate-pulse" />
              <span>已暂停等待你的确认 · 请在底部面板作答或跳过</span>
            </div>
          </div>
        )}
      </section>
    );
  };

  const projectOverviewTotalCount =
    activeDrawerProjectVulns.length +
    activeDrawerProjectFacts.length +
    activeProjectFiles.length;

  const renderProjectOverviewSections = () => {
    if (!effectiveOverviewProject) return null;

    const severityOrder: ProjectVulnerabilityItem['severity'][] = [
      'critical',
      'high',
      'medium',
      'low',
      'info',
    ];
    const severityRank: Record<ProjectVulnerabilityItem['severity'], number> = {
      critical: 0,
      high: 1,
      medium: 2,
      low: 3,
      info: 4,
    };
    const severityDotColor: Record<ProjectVulnerabilityItem['severity'], string> = {
      critical: 'bg-rose-600',
      high: 'bg-orange-500',
      medium: 'bg-amber-500',
      low: 'bg-sky-600',
      info: 'bg-slate-500',
    };
    const severityTextColor: Record<ProjectVulnerabilityItem['severity'], string> = {
      critical: 'text-rose-700 dark:text-rose-400',
      high: 'text-orange-700 dark:text-orange-400',
      medium: 'text-amber-700 dark:text-amber-400',
      low: 'text-sky-700 dark:text-sky-400',
      info: 'text-slate-600 dark:text-slate-400',
    };
    const severityChipClass: Record<ProjectVulnerabilityItem['severity'], string> = {
      critical:
        'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800',
      high: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/60 dark:text-orange-300 dark:border-orange-800',
      medium:
        'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
      low: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800',
      info: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    };
    const severityShortLabel: Record<ProjectVulnerabilityItem['severity'], string> = {
      critical: '严重',
      high: '高危',
      medium: '中危',
      low: '低危',
      info: '信息',
    };
    const severityTinyLabel: Record<ProjectVulnerabilityItem['severity'], string> = {
      critical: '危',
      high: '高',
      medium: '中',
      low: '低',
      info: '信',
    };

    const vulnCountsBySeverity = severityOrder
      .map((sev) => ({
        severity: sev,
        count: activeDrawerProjectVulns.filter((v) => v.severity === sev).length,
      }))
      .filter((item) => item.count > 0);

    const activeFilter =
      contextVulnSeverityFilter &&
      activeDrawerProjectVulns.some((v) => v.severity === contextVulnSeverityFilter)
        ? contextVulnSeverityFilter
        : null;

    const sortedVulns = [...activeDrawerProjectVulns]
      .filter((v) => (!activeFilter ? true : v.severity === activeFilter))
      .sort((a, b) => {
        if (contextVulnSort === 'severity') {
          const diff = severityRank[a.severity] - severityRank[b.severity];
          if (diff !== 0) return diff;
        }
        return (
          new Date(b.updated_at || b.created_at).getTime() -
          new Date(a.updated_at || a.created_at).getTime()
        );
      });

    const factCategoryOrder: ProjectFactItem['category'][] = [
      'target',
      'auth',
      'finding',
      'chain',
      'exploit',
      'poc',
      'infra',
      'business',
      'note',
    ];
    const factCategoryDotColor: Record<ProjectFactItem['category'], string> = {
      target: 'bg-sky-600',
      infra: 'bg-emerald-600',
      auth: 'bg-indigo-600',
      business: 'bg-cyan-600',
      finding: 'bg-amber-500',
      chain: 'bg-orange-500',
      exploit: 'bg-rose-600',
      poc: 'bg-violet-600',
      note: 'bg-slate-400',
    };
    const factCategoryTextColor: Record<ProjectFactItem['category'], string> = {
      target: 'text-brand-text dark:text-sky-400',
      infra: 'text-emerald-700 dark:text-emerald-400',
      auth: 'text-indigo-700 dark:text-indigo-400',
      business: 'text-cyan-700 dark:text-cyan-400',
      finding: 'text-amber-700 dark:text-amber-400',
      chain: 'text-orange-700 dark:text-orange-400',
      exploit: 'text-rose-700 dark:text-rose-400',
      poc: 'text-violet-700 dark:text-violet-400',
      note: 'text-slate-600 dark:text-slate-400',
    };
    const factCategoryShortLabel: Record<ProjectFactItem['category'], string> = {
      target: '目标',
      infra: '基础',
      auth: '认证',
      business: '业务',
      finding: '发现',
      chain: '链路',
      exploit: '利用',
      poc: '样本',
      note: '备注',
    };

    const factCountsByCategory = factCategoryOrder
      .map((cat) => ({
        category: cat,
        count: activeDrawerProjectFacts.filter((f) => f.category === cat).length,
      }))
      .filter((item) => item.count > 0);

    const activeFactFilter =
      contextFactCategoryFilter &&
      activeDrawerProjectFacts.some((f) => f.category === contextFactCategoryFilter)
        ? contextFactCategoryFilter
        : null;

    const sortedFacts = [...activeDrawerProjectFacts]
      .filter((f) => (!activeFactFilter ? true : f.category === activeFactFilter))
      .sort((a, b) => {
        if (contextFactSort === 'pinned' && Boolean(a.pinned) !== Boolean(b.pinned)) {
          return a.pinned ? -1 : 1;
        }
        return (
          new Date(b.updated_at || b.created_at).getTime() -
          new Date(a.updated_at || a.created_at).getTime()
        );
      });

    const visibleVulns = expandAllContextVulns ? sortedVulns : sortedVulns.slice(0, 5);
    const visibleFacts = expandAllContextFacts ? sortedFacts : sortedFacts.slice(0, 5);
    const visibleProjectReports = expandAllContextReports
      ? activeProjectReports
      : activeProjectReports.slice(0, 5);
    const visibleProjectFiles = expandAllContextFiles
      ? activeProjectFiles
      : activeProjectFiles.slice(0, 5);

    const hasBrief = Boolean(
      effectiveOverviewProject.goal?.trim() || effectiveOverviewProject.constraints?.trim()
    );
    const hasAnySection =
      hasBrief ||
      activeDrawerProjectVulns.length > 0 ||
      activeProjectIntelligence.length > 0 ||
      activeDrawerProjectFacts.length > 0 ||
      activeProjectReports.length > 0 ||
      activeProjectFiles.length > 0;

    const nodeKindMeta: Record<string, { label: string; dot: string; text: string }> = {
      goal: { label: '目标', dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' },
      intent: { label: '意图', dot: 'bg-blue-500', text: 'text-blue-700 dark:text-blue-400' },
      fact: { label: '事实', dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400' },
      finding: { label: '漏洞', dot: 'bg-rose-500', text: 'text-rose-700 dark:text-rose-400' },
      hint: { label: '提示', dot: 'bg-violet-500', text: 'text-violet-700 dark:text-violet-400' },
      digest: { label: '压缩', dot: 'bg-teal-500', text: 'text-teal-700 dark:text-teal-400' },
    };

    return (
      <div className="flex-1 overflow-y-auto rounded-b-2xl divide-y divide-slate-100 dark:divide-slate-800/80">
        {!hasAnySection && (
          <div className="px-3.5 py-5 text-[13px] text-slate-500">
            暂无目标约束、漏洞、情报、探索链路或资料
          </div>
        )}

        {/* Compact Goal & Constraints Brief */}
        {hasBrief && (
          <div className="px-3 py-2.5 bg-slate-50/60 dark:bg-slate-800/30">
            <button
              type="button"
              onClick={() => setContextBriefExpanded((prev) => !prev)}
              className="w-full text-left space-y-1.5 cursor-pointer group"
            >
              {effectiveOverviewProject.goal?.trim() && (
                <div className="flex items-start gap-1.5">
                  <Target className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                  <p
                    className={`text-[12px] leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words ${
                      contextBriefExpanded ? '' : 'line-clamp-2'
                    }`}
                  >
                    {effectiveOverviewProject.goal}
                  </p>
                </div>
              )}
              {effectiveOverviewProject.constraints?.trim() && (
                <div className="flex items-start gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                  <p
                    className={`text-[12px] leading-relaxed text-slate-600 dark:text-slate-400 whitespace-pre-wrap break-words ${
                      contextBriefExpanded ? '' : 'line-clamp-2'
                    }`}
                  >
                    {effectiveOverviewProject.constraints}
                  </p>
                </div>
              )}
            </button>
          </div>
        )}

        {/* Project Vulnerabilities */}
        {activeDrawerProjectVulns.length > 0 && (
          <div className="px-2 py-2">
            <div className="flex items-center justify-between gap-1 px-1.5 py-1">
              <button
                type="button"
                onClick={() => setContextVulnsOpen((prev) => !prev)}
                className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white cursor-pointer"
              >
                <Bug className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                <span>漏洞</span>
                <span className="text-[12px] font-mono font-medium tabular-nums">
                  {activeDrawerProjectVulns.length}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                    contextVulnsOpen ? 'rotate-0' : '-rotate-90'
                  }`}
                />
              </button>
              {contextVulnsOpen && (
                <div className="relative group/vuln-menu">
                  <button
                    type="button"
                    aria-label="排序与筛选漏洞"
                    title="排序与筛选"
                    className={`relative inline-flex items-center justify-center w-6 h-6 rounded-md transition-colors cursor-pointer ${
                      activeFilter
                        ? 'text-brand-text dark:text-sky-400 bg-sky-50 dark:bg-sky-950/60'
                        : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    {activeFilter && (
                      <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-brand dark:bg-sky-400" />
                    )}
                  </button>
                  <div className="absolute right-0 top-full pt-1 z-30 w-40 opacity-0 invisible pointer-events-none group-hover/vuln-menu:opacity-100 group-hover/vuln-menu:visible group-hover/vuln-menu:pointer-events-auto group-focus-within/vuln-menu:opacity-100 group-focus-within/vuln-menu:visible group-focus-within/vuln-menu:pointer-events-auto transition-all duration-150">
                    <div className="rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg p-1.5 text-[12px]">
                      <div className="px-2 py-0.5 text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
                        排序
                      </div>
                      <button
                        type="button"
                        onClick={() => setContextVulnSort('severity')}
                        className="w-full flex items-center justify-between px-2 py-1 rounded-lg text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <span>严重度优先</span>
                        {contextVulnSort === 'severity' && (
                          <Check className="w-3.5 h-3.5 text-brand-text dark:text-sky-400" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setContextVulnSort('recent')}
                        className="w-full flex items-center justify-between px-2 py-1 rounded-lg text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <span>最新创建</span>
                        {contextVulnSort === 'recent' && (
                          <Check className="w-3.5 h-3.5 text-brand-text dark:text-sky-400" />
                        )}
                      </button>

                      {vulnCountsBySeverity.length > 0 && (
                        <>
                          <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                          <div className="px-2 py-0.5 text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
                            筛选
                          </div>
                          <button
                            type="button"
                            onClick={() => setContextVulnSeverityFilter(null)}
                            className="w-full flex items-center justify-between px-2 py-1 rounded-lg text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <span>全部</span>
                            {!activeFilter && (
                              <Check className="w-3.5 h-3.5 text-brand-text dark:text-sky-400" />
                            )}
                          </button>
                          {vulnCountsBySeverity.map(({ severity, count }) => {
                            const isSelected = activeFilter === severity;
                            return (
                              <button
                                key={severity}
                                type="button"
                                onClick={() =>
                                  setContextVulnSeverityFilter((prev) =>
                                    prev === severity ? null : severity
                                  )
                                }
                                className="w-full flex items-center justify-between px-2 py-1 rounded-lg text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <span className="inline-flex items-center gap-1.5">
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full ${severityDotColor[severity]}`}
                                  />
                                  <span>{severityShortLabel[severity]}</span>
                                  <span className="text-[11px] font-mono text-slate-400">
                                    {count}
                                  </span>
                                </span>
                                {isSelected && (
                                  <Check className="w-3.5 h-3.5 text-brand-text dark:text-sky-400" />
                                )}
                              </button>
                            );
                          })}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {contextVulnsOpen && (
              <>
                <div className="space-y-0.5">
                  {visibleVulns.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setSelectedContextVuln(v)}
                      title={`${VULN_SEVERITY_META[v.severity].label} · ${v.title}`}
                      className="group/vuln-row w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                    >
                      <span className="text-[13px] text-slate-900 dark:text-slate-100 truncate min-w-0 flex-1">
                        {v.title}
                      </span>
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 opacity-60 group-hover/vuln-row:hidden ${severityDotColor[v.severity]}`}
                      />
                      <span
                        className={`hidden group-hover/vuln-row:inline-flex items-center gap-1 shrink-0 text-[11px] font-medium whitespace-nowrap opacity-75 ${severityTextColor[v.severity]}`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${severityDotColor[v.severity]}`}
                        />
                        <span>{severityShortLabel[v.severity]}</span>
                      </span>
                    </button>
                  ))}
                  {sortedVulns.length > 5 && (
                    <button
                      type="button"
                      onClick={() => setExpandAllContextVulns((prev) => !prev)}
                      className="w-full px-2 py-1 text-left text-[12px] font-medium text-slate-600 dark:text-slate-300 hover:text-brand-text dark:hover:text-sky-400 cursor-pointer"
                    >
                      {expandAllContextVulns ? '收起' : `展开全部 ${sortedVulns.length} 项`}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Project Intelligence Vault */}
        {activeProjectIntelligence.length > 0 && (
          <div className="px-2 py-2">
            <button
              type="button"
              onClick={() => setContextIntelOpen((prev) => !prev)}
              className="w-full flex items-center gap-1.5 px-1.5 py-1 text-[13px] font-semibold text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
              <span>情报库</span>
              <span className="text-[12px] font-mono font-medium tabular-nums">
                {activeProjectIntelligence.length}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                  contextIntelOpen ? 'rotate-0' : '-rotate-90'
                }`}
              />
            </button>
            {contextIntelOpen && (
              <div className="mt-1 space-y-1">
                {activeProjectIntelligence.slice(0, 8).map((intel) => {
                  const isCred = intel.kind === 'credential';
                  const previewVal = isCred
                    ? `${intel.content.slice(0, 4)}••••••`
                    : intel.content.slice(0, 40);
                  return (
                    <div
                      key={intel.id}
                      className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[12.5px] font-medium text-slate-800 dark:text-slate-100 truncate">
                          {intel.title}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 truncate">
                          {previewVal}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void copyToClipboard(intel.content).then((ok) => {
                            onToast({
                              title: ok ? '已复制情报内容' : '复制失败',
                              message: ok ? intel.title : '浏览器拒绝访问剪贴板',
                              variant: ok ? 'success' : 'error',
                            });
                          });
                        }}
                        title="一键复制"
                        className="p-1 rounded-md text-slate-400 hover:text-brand-text hover:bg-white dark:hover:bg-slate-900 shrink-0 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Exploration Chain (replaces legacy Assessment Facts) */}
        {activeDrawerProjectFacts.length > 0 && (
          <div className="px-2 py-2">
            <div className="flex items-center justify-between gap-1 px-1.5 py-1">
              <button
                type="button"
                onClick={() => setContextFactsOpen((prev) => !prev)}
                className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white cursor-pointer"
              >
                <Network className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                <span>探索链路</span>
                <span className="text-[12px] font-mono font-medium tabular-nums">
                  {activeDrawerProjectFacts.length}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                    contextFactsOpen ? 'rotate-0' : '-rotate-90'
                  }`}
                />
              </button>
              <div className="flex items-center gap-1">
              {contextFactsOpen && activeDrawerProjectFacts.length > 0 && (
                <div className="relative group/fact-menu">
                  <button
                    type="button"
                    aria-label="排序与筛选评估事实"
                    title="排序与筛选"
                    className={`relative inline-flex items-center justify-center w-6 h-6 rounded-md transition-colors cursor-pointer ${
                      activeFactFilter
                        ? 'text-brand-text dark:text-sky-400 bg-sky-50 dark:bg-sky-950/60'
                        : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    {activeFactFilter && (
                      <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-brand dark:bg-sky-400" />
                    )}
                  </button>
                  <div className="absolute right-0 top-full pt-1 z-30 w-40 opacity-0 invisible pointer-events-none group-hover/fact-menu:opacity-100 group-hover/fact-menu:visible group-hover/fact-menu:pointer-events-auto group-focus-within/fact-menu:opacity-100 group-focus-within/fact-menu:visible group-focus-within/fact-menu:pointer-events-auto transition-all duration-150">
                    <div className="rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg p-1.5 text-[12px]">
                      <div className="px-2 py-0.5 text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
                        排序
                      </div>
                      <button
                        type="button"
                        onClick={() => setContextFactSort('pinned')}
                        className="w-full flex items-center justify-between px-2 py-1 rounded-lg text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <span>置顶优先</span>
                        {contextFactSort === 'pinned' && (
                          <Check className="w-3.5 h-3.5 text-brand-text dark:text-sky-400" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setContextFactSort('recent')}
                        className="w-full flex items-center justify-between px-2 py-1 rounded-lg text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <span>最新创建</span>
                        {contextFactSort === 'recent' && (
                          <Check className="w-3.5 h-3.5 text-brand-text dark:text-sky-400" />
                        )}
                      </button>

                      {factCountsByCategory.length > 0 && (
                        <>
                          <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                          <div className="px-2 py-0.5 text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
                            筛选
                          </div>
                          <button
                            type="button"
                            onClick={() => setContextFactCategoryFilter(null)}
                            className="w-full flex items-center justify-between px-2 py-1 rounded-lg text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <span>全部</span>
                            {!activeFactFilter && (
                              <Check className="w-3.5 h-3.5 text-brand-text dark:text-sky-400" />
                            )}
                          </button>
                          {factCountsByCategory.map(({ category, count }) => {
                            const isSelected = activeFactFilter === category;
                            return (
                              <button
                                key={category}
                                type="button"
                                onClick={() =>
                                  setContextFactCategoryFilter((prev) =>
                                    prev === category ? null : category
                                  )
                                }
                                className="w-full flex items-center justify-between px-2 py-1 rounded-lg text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <span className="inline-flex items-center gap-1.5">
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full ${factCategoryDotColor[category]}`}
                                  />
                                  <span>{factCategoryShortLabel[category]}</span>
                                  <span className="text-[11px] font-mono text-slate-400">
                                    {count}
                                  </span>
                                </span>
                                {isSelected && (
                                  <Check className="w-3.5 h-3.5 text-brand-text dark:text-sky-400" />
                                )}
                              </button>
                            );
                          })}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
              </div>
            </div>

            {contextFactsOpen && (
              <>
                <div className="space-y-0.5">
                  {visibleFacts.map((f) => {
                    const nk = nodeKindMeta[f.node_kind || 'fact'] ?? nodeKindMeta.fact;
                    return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setSelectedContextFact(f)}
                      title={`${nk.label} · ${f.summary}`}
                      className="group/fact-row w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                    >
                      <span className="text-[13px] text-slate-900 dark:text-slate-100 truncate min-w-0 flex-1">
                        {f.summary}
                      </span>
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 opacity-75 group-hover/fact-row:hidden ${nk.dot}`}
                      />
                      <span
                        className={`hidden group-hover/fact-row:inline-flex items-center gap-1 shrink-0 text-[11px] font-medium whitespace-nowrap opacity-85 ${nk.text}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${nk.dot}`} />
                        <span>{nk.label}</span>
                      </span>
                    </button>
                    );
                  })}
                  {sortedFacts.length > 5 && (
                    <button
                      type="button"
                      onClick={() => setExpandAllContextFacts((prev) => !prev)}
                      className="w-full px-2 py-1 text-left text-[12px] font-medium text-slate-600 dark:text-slate-300 hover:text-brand-text dark:hover:text-sky-400 cursor-pointer"
                    >
                      {expandAllContextFacts ? '收起' : `展开全部 ${sortedFacts.length} 项`}
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Project Reports */}
        <div className="px-2 py-2">
          <div className="flex items-center justify-between gap-1 px-1.5 py-1">
            <button
              type="button"
              onClick={() => setContextReportsOpen((prev) => !prev)}
              className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-brand-text dark:text-sky-400 shrink-0" />
              <span>项目报告</span>
              {activeProjectReports.length > 0 && (
                <span className="text-[12px] font-mono font-medium tabular-nums">
                  {activeProjectReports.length}
                </span>
              )}
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                  contextReportsOpen ? 'rotate-0' : '-rotate-90'
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() => navigate(projectPath(effectiveOverviewProject.id, 'reports'))}
              title="前往项目报告工作台生成或管理报告"
              className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-brand-text dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/60 transition cursor-pointer shrink-0"
            >
              <Plus className="w-3 h-3" />
              <span>生成报告</span>
            </button>
          </div>
          {contextReportsOpen && (
            <div className="mt-0.5 space-y-0.5">
              {activeProjectReports.length === 0 ? (
                <button
                  type="button"
                  onClick={() => navigate(projectPath(effectiveOverviewProject.id, 'reports'))}
                  className="w-full px-2 py-1.5 rounded-lg text-left text-[12px] text-slate-400 hover:text-brand-text hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition cursor-pointer"
                >
                  暂无报告，点击前往报告工作台生成 →
                </button>
              ) : (
                <>
                  {visibleProjectReports.map((rep) => (
                    <button
                      key={rep.id}
                      type="button"
                      onClick={() => {
                        if (rep.currentVersion === 0) {
                          navigate(projectReportPath(rep.projectId, rep.id));
                          return;
                        }
                        void apiClient
                          .get<ApiProjectReportDetail>(`/api/v1/reports/${encodeURIComponent(rep.id)}`)
                          .then((detail) => {
                            if (!detail.versions.length || !detail.versions[0]?.markdownContent?.trim()) {
                              navigate(projectReportPath(detail.projectId, detail.id));
                              return;
                            }
                            setSelectedContextReport(detail);
                          })
                          .catch((err) =>
                            onToast({
                              title: '读取报告失败',
                              message: err instanceof ApiError ? err.message : '无法加载报告详情',
                              variant: 'error',
                            })
                          );
                      }}
                      title={
                        rep.currentVersion > 0
                          ? `点击速览或导出 ${rep.title}`
                          : `草稿尚未生成正文，点击进入报告工作台`
                      }
                      className="group/rep w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                    >
                      <span className="text-[13px] text-slate-900 dark:text-slate-100 truncate min-w-0 group-hover/rep:text-brand-text">
                        {rep.title}
                      </span>
                      <span className="px-1.5 py-0.2 rounded bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 text-[10.5px] font-medium shrink-0">
                        {rep.currentVersion > 0 ? '已生成' : '草稿'}
                      </span>
                    </button>
                  ))}
                  {activeProjectReports.length > 5 && (
                    <button
                      type="button"
                      onClick={() => setExpandAllContextReports((prev) => !prev)}
                      className="w-full px-2 py-1 text-left text-[12px] font-medium text-slate-600 dark:text-slate-300 hover:text-brand-text dark:hover:text-sky-400 cursor-pointer"
                    >
                      {expandAllContextReports
                        ? '收起'
                        : `展开全部 ${activeProjectReports.length} 项`}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Project File Library */}
        {activeProjectFiles.length > 0 && (
          <div className="px-2 py-2">
            <button
              type="button"
              onClick={() => setContextFilesOpen((prev) => !prev)}
              className="w-full flex items-center gap-1.5 px-1.5 py-1 text-[13px] font-semibold text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
              <span>项目资料</span>
              <span className="text-[12px] font-mono font-medium tabular-nums">
                {activeProjectFiles.length}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                  contextFilesOpen ? 'rotate-0' : '-rotate-90'
                }`}
              />
            </button>
            {contextFilesOpen && (
              <div className="mt-0.5 space-y-0.5">
                {visibleProjectFiles.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() =>
                      void apiClient
                        .download(
                          `/api/v1/projects/${encodeURIComponent(
                            effectiveOverviewProject.id
                          )}/files/${encodeURIComponent(doc.id)}/download`,
                          doc.filename
                        )
                        .catch((err) =>
                          onToast({
                            title: '下载失败',
                            message: err instanceof ApiError ? err.message : '无法下载文件',
                            variant: 'error',
                          })
                        )
                    }
                    title={`点击下载 ${doc.filename}`}
                    className="group/file w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-slate-100/80 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                  >
                    <span className="text-[13px] text-slate-900 dark:text-slate-100 truncate min-w-0">
                      {doc.filename}
                    </span>
                    <Download className="w-3.5 h-3.5 text-slate-400 group-hover/file:text-brand-text shrink-0 transition-colors" />
                  </button>
                ))}
                {activeProjectFiles.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setExpandAllContextFiles((prev) => !prev)}
                    className="w-full px-2 py-1 text-left text-[12px] font-medium text-slate-600 dark:text-slate-300 hover:text-brand-text dark:hover:text-sky-400 cursor-pointer"
                  >
                    {expandAllContextFiles
                      ? '收起'
                      : `展开全部 ${activeProjectFiles.length} 项`}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={
        isEmbedded
          ? 'flex h-full min-h-0 w-full overflow-hidden bg-white dark:bg-slate-900'
          : 'flex h-[calc(100dvh-4rem)] w-full overflow-hidden bg-[#f5f6f8] dark:bg-slate-950'
      }
    >
      {/* Mobile Session Drawer Backdrop */}
      {!isEmbedded && mobileSessionsOpen && (
        <div
          className="fixed inset-0 top-16 z-40 bg-slate-950/35 backdrop-blur-[1px] md:hidden"
          onClick={() => setMobileSessionsOpen(false)}
        />
      )}

      {/* LEFT PANEL: 300px Three-Layer Session Sidebar (hidden in embedded project tab mode) */}
      {!isEmbedded && (
      <aside
        className={`${
          mobileSessionsOpen
            ? 'fixed inset-y-0 left-0 top-16 z-50 flex w-[min(300px,85vw)] bg-[#f5f6f8] dark:bg-slate-950 border-r border-slate-200 dark:border-slate-800 shadow-2xl md:static md:inset-auto md:top-auto md:z-20 md:w-[300px] md:bg-transparent md:border-r-0 md:shadow-none'
            : 'hidden md:flex md:w-[300px] md:bg-transparent md:z-20'
        } shrink-0 flex-col justify-between transition-[width] duration-200 ease-out`}
      >
        <div className="p-2.5 space-y-2 border-b border-slate-200/60 dark:border-slate-800/80">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setMobileSessionsOpen(false);
                handleNewChat();
              }}
              className="flex-1 h-9 px-3 rounded-xl bg-brand hover:bg-brand-hover text-brand-fg text-[13.5px] font-semibold inline-flex items-center justify-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>新建对话</span>
            </button>
            {canWriteProject && (
              <button
                type="button"
                onClick={() => {
                  setMobileSessionsOpen(false);
                  setProjectFormModal({ open: true, mode: 'create', source: 'hero' });
                }}
                aria-label="新建项目"
                title="新建项目"
                className="w-9 h-9 shrink-0 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-brand/60 hover:text-brand-text dark:hover:text-sky-300 hover:bg-sky-50/60 dark:hover:bg-sky-950/40 flex items-center justify-center shadow-2xs transition-colors cursor-pointer"
              >
                <FolderPlus className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileSessionsOpen(false)}
              aria-label="关闭会话列表"
              className="md:hidden h-9 w-9 shrink-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 flex items-center min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  sidebarViewMode === 'project' ? '搜索对话或项目...' : '搜索对话标题或内容...'
                }
                className="w-full h-9 pl-9 pr-7 rounded-lg bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-700 text-[13px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-brand"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  title="清空搜索"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() =>
                setSidebarViewMode((prev) => (prev === 'time' ? 'project' : 'time'))
              }
              aria-pressed={sidebarViewMode === 'time'}
              aria-label={
                sidebarViewMode === 'time'
                  ? '当前按时间排序，点击切换为按项目分组'
                  : '按时间排序'
              }
              title={
                sidebarViewMode === 'time'
                  ? '当前：按时间排序（点击恢复按项目分组）'
                  : '按时间排序（当前：按项目分组）'
              }
              className={`w-9 h-9 shrink-0 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                sidebarViewMode === 'time'
                  ? 'bg-sky-100/90 dark:bg-sky-900/60 text-brand-text dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/80'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800'
              }`}
            >
              <Clock className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Session Hierarchy (Time Flat Mode vs Project Grouped Mode) */}
        <div className="flex-1 overflow-y-auto px-2 py-2 space-y-2.5">
          {/* LAYER 1: 置顶 */}
          {pinnedSessions.length > 0 && (
            <section className="rounded-xl bg-linear-to-b from-sky-50/75 via-sky-50/25 to-transparent dark:from-sky-950/30 dark:via-sky-950/10 border border-sky-100/90 dark:border-sky-900/50 p-1.5">
              <button
                type="button"
                onClick={() => setPinnedExpanded((prev) => !prev)}
                className="group flex w-full items-center gap-1 px-1.5 py-1 cursor-pointer"
                aria-expanded={pinnedExpanded || isSearching}
              >
                <span className="text-[14px] font-bold tracking-tight text-brand-text dark:text-sky-400">
                  置顶
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-brand-text/70 dark:text-sky-400 transition-[transform,opacity] duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 ${
                    pinnedExpanded || isSearching ? 'rotate-0 opacity-0' : '-rotate-90 opacity-100'
                  }`}
                />
              </button>

              <div
                className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                  pinnedExpanded || isSearching
                    ? 'grid-rows-[1fr] opacity-100'
                    : 'grid-rows-[0fr] opacity-0'
                }`}
              >
                <div className="overflow-hidden">
                  <div className="space-y-1 pt-1">
                    {pinnedSessions.map((s) =>
                      renderSessionCard(s, { isPinnedSection: true })
                    )}
                  </div>
                </div>
              </div>
            </section>
          )}

          {sidebarViewMode === 'time' ? (
            /* FLAT TIME MODE: 全部对话按最新回复倒序 */
            recentSessions.length > 0 && (
              <section
                className={
                  pinnedSessions.length > 0
                    ? 'pt-2 border-t border-slate-100 dark:border-slate-800/80'
                    : ''
                }
              >
                <button
                  type="button"
                  onClick={() => setRecentExpanded((prev) => !prev)}
                  className="group flex w-full items-center gap-1 px-2 py-1 cursor-pointer"
                  aria-expanded={recentExpanded || isSearching}
                >
                  <span className="text-[14px] font-bold tracking-tight text-brand-text dark:text-sky-400">
                    最近对话
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-brand-text/70 dark:text-sky-400 transition-[transform,opacity] duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 ${
                      recentExpanded || isSearching ? 'rotate-0 opacity-0' : '-rotate-90 opacity-100'
                    }`}
                  />
                </button>

                <div
                  className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                    recentExpanded || isSearching
                      ? 'grid-rows-[1fr] opacity-100'
                      : 'grid-rows-[0fr] opacity-0'
                  }`}
                >
                  <div className="overflow-hidden">
                    <div className="space-y-0.5 pt-1">
                      {recentSessions.map((s) => renderSessionCard(s))}
                    </div>
                  </div>
                </div>
              </section>
            )
          ) : (
            /* PROJECT GROUPED MODE: 项目文件夹 + 独立对话 */
            <>
              <section
                className={
                  pinnedSessions.length > 0
                    ? 'pt-2 border-t border-slate-100 dark:border-slate-800/80'
                    : ''
                }
              >
                <div className="group flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setProjectsExpanded((prev) => !prev)}
                    className="group flex min-w-0 flex-1 items-center gap-1 px-2 py-1 cursor-pointer"
                    aria-expanded={projectsExpanded || isSearching}
                  >
                    <span className="text-[14px] font-bold tracking-tight text-brand-text dark:text-sky-400">
                      项目
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-brand-text/70 dark:text-sky-400 transition-[transform,opacity] duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 ${
                        projectsExpanded || isSearching ? 'rotate-0 opacity-0' : '-rotate-90 opacity-100'
                      }`}
                    />
                  </button>
                </div>

                <div
                  className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                    projectsExpanded || isSearching
                      ? 'grid-rows-[1fr] opacity-100'
                      : 'grid-rows-[0fr] opacity-0'
                  }`}
                >
                  <div className="overflow-hidden">
                    <div className="space-y-1 pt-1">
                      {projectGroups.length === 0 && (
                        <div className="px-2 py-3 text-center text-[13px] text-slate-400">
                          {isSearching ? '没有匹配的项目' : '暂无项目，点击右上角 + 创建'}
                        </div>
                      )}
                      {projectGroups.map((group) => {
                        const isSubExpanded =
                          isSearching || (expandedProjects[group.project.id] ?? true);
                        const isProjectPinned = pinnedProjectIdSet.has(group.project.id);
                        return (
                          <div key={group.project.id} className="space-y-0.5">
                            <div className="group flex items-center rounded-lg hover:bg-slate-100/70 dark:hover:bg-slate-800/70 transition-colors">
                              <button
                                type="button"
                                onClick={() => toggleProjectSubPanel(group.project.id)}
                                className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 cursor-pointer"
                                aria-expanded={isSubExpanded}
                              >
                                {renderProjectFolderIcon(isSubExpanded)}
                                <span className="truncate text-[13.5px] font-medium text-slate-600 dark:text-slate-300">
                                  {group.projectName}
                                </span>
                                {isProjectPinned && (
                                  <Pin className="h-3 w-3 shrink-0 text-sky-400/80 dark:text-sky-400/70" />
                                )}
                              </button>

                              <div
                                data-dialogue-popover="true"
                                className={`mr-1 inline-flex items-center gap-0.5 transition-opacity ${
                                  projectContextMenu?.id === group.project.id
                                    ? 'opacity-100 pointer-events-auto'
                                    : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleStartProjectChat(group.project)}
                                  aria-label={`在项目 ${group.projectName} 中新建对话`}
                                  title="新建项目对话"
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-white hover:text-brand-text dark:hover:bg-slate-900 dark:hover:text-sky-300 cursor-pointer"
                                >
                                  <MessageSquarePlus className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    const rect = event.currentTarget.getBoundingClientRect();
                                    setProjectContextMenu((previous) =>
                                      previous?.id === group.project.id
                                        ? null
                                        : {
                                            id: group.project.id,
                                            x: rect.right - 176,
                                            y: rect.bottom + 4,
                                          }
                                    );
                                  }}
                                  aria-label={`打开项目 ${group.projectName} 操作菜单`}
                                  title="项目操作"
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-white hover:text-slate-700 dark:hover:bg-slate-900 dark:hover:text-slate-200 cursor-pointer"
                                >
                                  <MoreVertical className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>

                            <div
                              className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                                isSubExpanded
                                  ? 'grid-rows-[1fr] opacity-100'
                                  : 'grid-rows-[0fr] opacity-0'
                              }`}
                            >
                              <div className="overflow-hidden">
                                <div className="pl-2 ml-2 border-l border-slate-200/80 dark:border-slate-800 space-y-0.5 pb-0.5">
                                  {group.items.length === 0 ? (
                                    <button
                                      type="button"
                                      onClick={() => handleStartProjectChat(group.project)}
                                      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[13px] text-slate-400 hover:bg-white hover:text-brand-text dark:hover:bg-slate-900 dark:hover:text-sky-300 cursor-pointer"
                                    >
                                      <MessageSquarePlus className="h-3.5 w-3.5" />
                                      <span>新建此项目的第一个对话</span>
                                    </button>
                                  ) : (
                                    group.items.map((s) => renderSessionCard(s))
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </section>

              {standaloneSessions.length > 0 && (
                <section
                  className={
                    pinnedSessions.length > 0 || projectGroups.length > 0
                      ? 'pt-2 border-t border-slate-100 dark:border-slate-800/80'
                      : ''
                  }
                >
                  <button
                    type="button"
                    onClick={() => setRecentExpanded((prev) => !prev)}
                    className="group flex w-full items-center gap-1 px-2 py-1 cursor-pointer"
                    aria-expanded={recentExpanded || isSearching}
                  >
                    <span className="text-[14px] font-bold tracking-tight text-brand-text dark:text-sky-400">
                      独立对话
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-brand-text/70 dark:text-sky-400 transition-[transform,opacity] duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 ${
                        recentExpanded || isSearching ? 'rotate-0 opacity-0' : '-rotate-90 opacity-100'
                      }`}
                    />
                  </button>

                  <div
                    className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                      recentExpanded || isSearching
                        ? 'grid-rows-[1fr] opacity-100'
                        : 'grid-rows-[0fr] opacity-0'
                    }`}
                  >
                    <div className="overflow-hidden">
                      <div className="space-y-0.5 pt-1">
                        {standaloneSessions.map((s) => renderSessionCard(s))}
                      </div>
                    </div>
                  </div>
                </section>
              )}
            </>
          )}

          {filteredSessions.length === 0 && (
            <div className="py-10 text-center text-[13px] text-slate-400 px-3">
              {searchQuery
                ? `未匹配到包含 "${searchQuery}" 的安全会话`
                : '暂无会话记录，点击上方「新建对话」开始安全探测。'}
            </div>
          )}
        </div>

        {/* Left Footer Summary */}
        <div className="px-3.5 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/90 flex items-center justify-between text-[12.5px] text-slate-500">
          <span className="flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full ${
                sseStatus === 'reconnecting'
                  ? 'bg-amber-500 animate-pulse'
                  : sseStatus === 'error'
                  ? 'bg-rose-500'
                  : 'bg-emerald-500'
              }`}
            />
            <span>
              {sseStatus === 'reconnecting'
                ? '实时流重连中...'
                : sseStatus === 'error'
                ? '实时流已断开'
                : '实时引擎已连接'}
            </span>
          </span>
          <span className="font-mono">{activeSessionsList.length} 会话</span>
        </div>
      </aside>
      )}

      {/* Context Menu for Session Actions */}
      {sessionContextMenu &&
        (() => {
          const menuTarget = sessions.find((s) => s.id === sessionContextMenu.id);
          if (!menuTarget) return null;
          return (
            <div
              data-dialogue-popover="true"
              style={{ top: sessionContextMenu.y, left: Math.min(sessionContextMenu.x, 220) }}
              className="fixed z-50 w-44 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-1"
            >
              <button
                type="button"
                onClick={() => {
                  setRenamingSessionId(menuTarget.id);
                  setRenameDraft(menuTarget.title);
                  setSessionContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[13px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5 text-slate-400" />
                <span>重命名</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleTogglePin(menuTarget.id);
                  setSessionContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[13px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                {menuTarget.pinned ? (
                  <>
                    <PinOff className="w-3.5 h-3.5 text-brand-text" />
                    <span>取消置顶</span>
                  </>
                ) : (
                  <>
                    <Pin className="w-3.5 h-3.5 text-slate-400" />
                    <span>置顶会话</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setExportTargetSessionId(menuTarget.id);
                  setSessionContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[13px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-slate-400" />
                <span>导出纪要</span>
              </button>
              <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
              <button
                type="button"
                onClick={() => {
                  void handleToggleArchiveSession(menuTarget);
                  setSessionContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[13px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5 text-slate-400" />
                <span>归档会话</span>
              </button>
            </div>
          );
        })()}

      {/* Context Menu for Project Actions */}
      {projectContextMenu &&
        (() => {
          const menuTarget = projects.find(
            (project) => project.id === projectContextMenu.id
          );
          if (!menuTarget) return null;
          const isPinned = pinnedProjectIdSet.has(menuTarget.id);
          return (
            <div
              data-dialogue-popover="true"
              style={{
                top: projectContextMenu.y,
                left: Math.max(
                  8,
                  Math.min(projectContextMenu.x, window.innerWidth - 192)
                ),
              }}
              className="fixed z-50 w-44 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-1"
            >
              <button
                type="button"
                onClick={() => {
                  handleToggleProjectPin(menuTarget.id);
                  setProjectContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                {isPinned ? (
                  <PinOff className="w-3.5 h-3.5 text-brand-text" />
                ) : (
                  <Pin className="w-3.5 h-3.5 text-slate-400" />
                )}
                <span>{isPinned ? '取消项目置顶' : '置顶项目'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setProjectContextMenu(null);
                  setProjectFormModal({
                    open: true,
                    mode: 'edit',
                    project: menuTarget,
                  });
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5 text-slate-400" />
                <span>{canWriteProject ? '编辑项目设置' : '查看项目设置'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setProjectContextMenu(null);
                  navigate(projectPath(menuTarget.id, 'vulns'));
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
                <span>打开项目</span>
              </button>
              <button
                type="button"
                onClick={() => handleStartProjectChat(menuTarget)}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <MessageSquarePlus className="w-3.5 h-3.5 text-slate-400" />
                <span>新建项目对话</span>
              </button>
            </div>
          );
        })()}

      {/* RIGHT PANEL: Main Interactive Stage (pure white card framed by unified top+sidebar shell) */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative bg-white dark:bg-slate-900 md:rounded-tl-2xl md:border-t md:border-l border-slate-200/80 dark:border-slate-800">
        {/* Mobile-only top strip when on New Chat hero view */}
        {!activeSession && (
          <div className="md:hidden bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800/80 px-3 py-2 flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileSessionsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <PanelLeft className="w-4 h-4 text-slate-500" />
              <span>历史对话 ({activeSessionsList.length})</span>
            </button>
          </div>
        )}

        {/* Top Stage Header (Only when an active session is selected) */}
        {activeSession && (
          <div className="bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800/80 px-3 sm:px-5 py-2 flex items-center justify-between gap-2 sm:gap-4 shrink-0">
            <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setMobileSessionsOpen(true)}
                aria-label="打开会话列表"
                title="会话列表"
                className={`${isEmbedded ? 'hidden' : 'md:hidden'} h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer`}
              >
                <PanelLeft className="w-4 h-4" />
              </button>
              {!isEmbedded && (
              <>
              <div className="relative inline-flex items-center shrink-0" data-dialogue-popover="true">
                <button
                  type="button"
                  disabled={switchingSessionProject}
                  onClick={() => {
                    if (activeSessionHasBusyRun) {
                      onToast({
                        title: '任务执行中',
                        message: '请等待本轮任务完成后再切换会话绑定项目。',
                      });
                      return;
                    }
                    setOpenDropdown(openDropdown === 'session-project' ? null : 'session-project');
                  }}
                  title={
                    activeSessionHasBusyRun
                      ? '任务执行中暂不支持切换绑定项目'
                      : '点击切换当前对话绑定的项目'
                  }
                  className={`inline-flex shrink-0 items-center gap-1 sm:gap-1.5 rounded-lg px-1.5 sm:px-2 py-1 text-[13px] sm:text-[13.5px] font-medium transition-colors ${
                    activeSessionHasBusyRun
                      ? 'cursor-not-allowed opacity-70 text-slate-800 dark:text-slate-100'
                      : 'cursor-pointer text-slate-800 hover:bg-slate-100 dark:text-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {switchingSessionProject ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-text shrink-0" />
                  ) : activeSessionProject ? (
                    <Folder className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                  ) : (
                    <FolderX className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                  )}
                  <span className="max-w-24 sm:max-w-44 truncate">
                    {activeSessionProject ? activeSessionProject.name : '无项目'}
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                      openDropdown === 'session-project' ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {openDropdown === 'session-project' && (
                  <div className="absolute left-0 top-full mt-1.5 w-56 bg-white dark:bg-slate-900 rounded-xl border border-slate-200/90 dark:border-slate-700 shadow-xl text-left z-40 overflow-hidden">
                    <div className="max-h-48 overflow-y-auto p-1 space-y-0.5">
                      {projects.filter((p) => !p.archived).length === 0 ? (
                        <div className="px-2.5 py-1.5 text-[12px] text-slate-400">暂无项目</div>
                      ) : (
                        projects
                          .filter((p) => !p.archived)
                          .map((proj) => {
                            const isSelected = (activeSession.projectId || null) === proj.id;
                            return (
                              <button
                                key={proj.id}
                                type="button"
                                onClick={() => {
                                  setOpenDropdown(null);
                                  if ((activeSession.projectId || null) === proj.id) return;
                                  setPendingProjectSwitch({
                                    projectId: proj.id,
                                    projectName: proj.name,
                                  });
                                }}
                                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] transition-colors cursor-pointer ${
                                  isSelected
                                    ? 'bg-slate-100/90 dark:bg-slate-800 text-slate-900 dark:text-white font-medium'
                                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                                }`}
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <Folder className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                                  <span className="truncate">{proj.name}</span>
                                </span>
                                {isSelected && (
                                  <Check className="w-3.5 h-3.5 text-slate-700 dark:text-slate-200 shrink-0" />
                                )}
                              </button>
                            );
                          })
                      )}
                    </div>

                    {canWriteProject && (
                      <div className="border-t border-slate-100 dark:border-slate-800 p-1">
                        <button
                          type="button"
                          onClick={() => {
                            setOpenDropdown(null);
                            setProjectFormModal({ open: true, mode: 'create', source: 'session' });
                          }}
                          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                        >
                          <FolderPlus className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                          <span>新建项目</span>
                        </button>
                      </div>
                    )}

                    <div className="border-t border-slate-100 dark:border-slate-800 p-1">
                      <button
                        type="button"
                        onClick={() => {
                          setOpenDropdown(null);
                          if (!activeSession.projectId) return;
                          setPendingProjectSwitch({
                            projectId: null,
                            projectName: '无项目',
                          });
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] transition-colors cursor-pointer ${
                          !activeSession.projectId
                            ? 'bg-slate-100/90 dark:bg-slate-800 text-slate-900 dark:text-white font-medium'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <FolderX className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                          <span>无项目</span>
                        </span>
                        {!activeSession.projectId && (
                          <Check className="w-3.5 h-3.5 text-slate-700 dark:text-slate-200 shrink-0" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <span className="text-slate-300 dark:text-slate-600 text-[13px] select-none shrink-0">
                /
              </span>
              </>
              )}

              {isRenamingHeader ? (
                <input
                  autoFocus
                  value={headerRenameDraft}
                  onChange={(e) => setHeaderRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setIsRenamingHeader(false);
                      void handleCommitRename(activeSession.id, headerRenameDraft);
                    } else if (e.key === 'Escape') {
                      setIsRenamingHeader(false);
                    }
                  }}
                  onBlur={() => {
                    setIsRenamingHeader(false);
                    void handleCommitRename(activeSession.id, headerRenameDraft);
                  }}
                  className="text-[13.5px] font-medium bg-white dark:bg-slate-800 border border-brand/60 rounded-lg px-2 py-0.5 min-w-[160px] max-w-[420px] w-full text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setHeaderRenameDraft(activeSession.title);
                    setIsRenamingHeader(true);
                  }}
                  title="点击修改对话标题"
                  className="group/title inline-flex items-center gap-1.5 min-w-0 px-2 py-1 rounded-lg text-[13.5px] font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100/80 dark:hover:bg-slate-800/80 transition-colors cursor-text text-left"
                >
                  <span className="truncate">{activeSession.title}</span>
                  <Edit3 className="w-3 h-3 text-slate-400 opacity-0 group-hover/title:opacity-100 shrink-0 transition-opacity" />
                </button>
              )}
            </div>

            {(effectiveOverviewProject || projects.some((p) => !p.archived)) && (
              <div className="flex items-center gap-2 shrink-0">
                {/* Side-question (/btw) trigger button */}
                {activeSessionId && (
                  <button
                    type="button"
                    onClick={() => {
                      setSideQuestionOpen((prev) => {
                        const next = !prev;
                        if (next) setProjectDrawerOpen(false);
                        return next;
                      });
                    }}
                    title="旁路提问：不打断主对话随时追问"
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors cursor-pointer ${
                      sideQuestionOpen
                        ? 'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-700 dark:bg-sky-950/50 dark:text-sky-300'
                        : 'border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:text-white'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden sm:inline">旁路提问</span>
                    <span className="sm:hidden">旁路</span>
                  </button>
                )}

                {/* Desktop (lg+): toggle docked right-hand project overview panel (hidden in embedded mode) */}
                {!isEmbedded && (
                  <>
                <button
                  type="button"
                  onClick={() => {
                    if (!effectiveOverviewProject) {
                      const firstActive = projects.find((p) => !p.archived);
                      if (firstActive) setPeekProjectId(firstActive.id);
                    }
                    setProjectDrawerOpen((prev) => {
                      const next = !prev;
                      if (next) setSideQuestionOpen(false);
                      return next;
                    });
                  }}
                  title={projectDrawerOpen ? '收起项目概览面板' : '展开项目概览面板'}
                  className={`hidden lg:inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] font-medium transition-colors cursor-pointer ${
                    projectDrawerOpen
                      ? 'border-slate-300/80 bg-slate-100 text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'
                      : 'border-slate-200/90 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:text-white'
                  }`}
                >
                  <PanelRight className="w-3.5 h-3.5 shrink-0" />
                  <span>项目概览</span>
                </button>

                {/* Small screens (< lg): open project overview modal */}
                <button
                  type="button"
                  onClick={() => {
                    if (!effectiveOverviewProject) {
                      const firstActive = projects.find((p) => !p.archived);
                      if (firstActive) setPeekProjectId(firstActive.id);
                    }
                    setProjectOverviewModalOpen(true);
                  }}
                  title="查看项目概览"
                  className="inline-flex lg:hidden items-center gap-1.5 rounded-full border border-slate-200/90 bg-white px-3 py-1 text-[12.5px] font-medium text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 transition-colors cursor-pointer"
                >
                  <PanelRight className="w-3.5 h-3.5 shrink-0" />
                  <span>概览</span>
                </button>
                  </>
                )}

                {isEmbedded && activeSessionId && onOpenSessionFull && (
                  <button
                    type="button"
                    onClick={() => onOpenSessionFull(activeSessionId)}
                    title="在独立对话页打开"
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-white px-3 py-1 text-[12.5px] font-medium text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:text-white transition-colors cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden sm:inline">在对话页打开</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Adaptive Workspace Body: Chat Column + Optional Docked Right Project Panel */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Scrollable Workspace Content */}
        <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={threadScrollRef}
          onScroll={updateThreadScroll}
          aria-label="对话消息"
          tabIndex={0}
          className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-6"
        >
          <SelectionQuoteToolbar
            containerRef={threadScrollRef}
            onQuote={handleAddQuoteReference}
          />
          {!activeSession ? (
            /* STATE A: HERO INITIAL STATE */
            <div className="h-full flex flex-col items-center justify-center max-w-3xl mx-auto text-center py-6">
              <div className="w-16 h-16 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5 flex items-center justify-center mb-6 shadow-xs overflow-hidden">
                <img
                  src="/assets/secdeck/secdeck-shield-blue-fade.png?v=4"
                  alt="SecDeck Logo"
                  className="w-full h-full object-contain"
                />
              </div>

              <h1 className="font-display text-[26px] sm:text-[28px] font-bold text-slate-900 dark:text-white tracking-tight flex flex-wrap items-center justify-center gap-2 mb-2">
                <span>你想在</span>
                {isEmbedded ? (
                  <span className="inline-flex items-center px-3.5 py-1 rounded-xl bg-sky-100/80 dark:bg-sky-900/60 text-brand-text dark:text-sky-300 border border-sky-200 dark:border-sky-700 text-[22px] font-bold">
                    {selectedProjectObj ? selectedProjectObj.name : '当前项目'}
                  </span>
                ) : (
                <div className="relative inline-block" data-dialogue-popover="true">
                  <button
                    type="button"
                    onClick={() =>
                      setOpenDropdown(openDropdown === 'project' ? null : 'project')
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-xl bg-sky-100/80 dark:bg-sky-900/60 text-brand-text dark:text-sky-300 border border-sky-200 dark:border-sky-700 hover:bg-sky-100 transition-colors text-[22px] font-bold cursor-pointer"
                  >
                    <span>
                      {selectedProjectObj ? selectedProjectObj.name : '无项目'}
                    </span>
                    <ChevronDown
                      className={`w-5 h-5 transition-transform ${
                        openDropdown === 'project' ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {openDropdown === 'project' && (
                    <div className="absolute left-0 bottom-full mb-2 w-56 bg-white dark:bg-slate-900 rounded-xl border border-slate-200/90 dark:border-slate-700 shadow-xl text-left z-40 overflow-hidden">
                      <div className="max-h-48 overflow-y-auto p-1 space-y-0.5">
                        {projects.filter((p) => !p.archived).length === 0 ? (
                          <div className="px-2.5 py-1.5 text-[12px] text-slate-400">暂无项目</div>
                        ) : (
                          projects
                            .filter((p) => !p.archived)
                            .map((proj) => (
                              <button
                                key={proj.id}
                                type="button"
                                onClick={() => {
                                  setSelectedProjectId(proj.id);
                                  setOpenDropdown(null);
                                }}
                                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] font-normal transition-colors cursor-pointer ${
                                  selectedProjectId === proj.id
                                    ? 'bg-slate-100/90 dark:bg-slate-800 text-slate-900 dark:text-white font-medium'
                                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                                }`}
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <Folder className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                                  <span className="truncate">{proj.name}</span>
                                </span>
                                {selectedProjectId === proj.id && (
                                  <Check className="w-3.5 h-3.5 text-slate-700 dark:text-slate-200 shrink-0" />
                                )}
                              </button>
                            ))
                        )}
                      </div>

                      {canWriteProject && (
                        <div className="border-t border-slate-100 dark:border-slate-800 p-1">
                          <button
                            type="button"
                            onClick={() => {
                              setOpenDropdown(null);
                              setProjectFormModal({ open: true, mode: 'create', source: 'hero' });
                            }}
                            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] font-normal text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors cursor-pointer"
                          >
                            <FolderPlus className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                            <span>新建项目</span>
                          </button>
                        </div>
                      )}

                      <div className="border-t border-slate-100 dark:border-slate-800 p-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedProjectId(null);
                            setOpenDropdown(null);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] font-normal transition-colors cursor-pointer ${
                            selectedProjectId === null
                              ? 'bg-slate-100/90 dark:bg-slate-800 text-slate-900 dark:text-white font-medium'
                              : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                          }`}
                        >
                          <span className="flex items-center gap-2">
                            <FolderX className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                            <span>无项目</span>
                          </span>
                          {selectedProjectId === null && (
                            <Check className="w-3.5 h-3.5 text-slate-700 dark:text-slate-200 shrink-0" />
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                )}
                <span>探测什么？</span>
              </h1>
            </div>
          ) : (
            /* STATE B: LIVE SNAPSHOT + SSE EXECUTION THREAD */
            <div ref={threadContentRef} className="max-w-4xl mx-auto space-y-5 pb-14">
              {snapshotLoading ? (
                <div
                  role="status"
                  aria-live="polite"
                  aria-label="正在加载会话消息"
                  className="space-y-5 py-4"
                >
                  <div className="flex justify-end">
                    <div className="w-2/3 sm:w-1/2 rounded-2xl rounded-tr-md bg-slate-200/75 dark:bg-slate-800/80 h-14 animate-pulse" />
                  </div>
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
                    <div className="h-4 w-32 rounded bg-slate-200/75 dark:bg-slate-800/80 animate-pulse" />
                    <div className="h-3.5 w-full rounded bg-slate-200/75 dark:bg-slate-800/80 animate-pulse" />
                    <div className="h-3.5 w-5/6 rounded bg-slate-200/75 dark:bg-slate-800/80 animate-pulse" />
                    <div className="h-20 w-full rounded-xl bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                  </div>
                  <div className="flex justify-end">
                    <div className="w-1/2 sm:w-2/5 rounded-2xl rounded-tr-md bg-slate-200/75 dark:bg-slate-800/80 h-11 animate-pulse" />
                  </div>
                </div>
              ) : snapshotError ? (
                <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/60 dark:bg-rose-950/30 p-5 space-y-3">
                  <div className="flex items-center gap-2 text-rose-700 dark:text-rose-300 font-semibold text-[14px]">
                    <AlertTriangle className="w-4 h-4" />
                    <span>会话快照加载失败</span>
                  </div>
                  <p className="text-[12.5px] text-slate-600 dark:text-slate-300">
                    {snapshotError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void refreshActiveSnapshot(activeSession.id)}
                    className="px-3.5 py-1.5 rounded-lg bg-brand text-brand-fg text-[12px] font-semibold cursor-pointer"
                  >
                    重新加载快照
                  </button>
                </div>
              ) : (
                <>
                  {sseErrorText && (
                    <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-2.5 text-[12px] text-amber-800 dark:text-amber-300 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>实时事件流异常：{sseErrorText}</span>
                    </div>
                  )}

                  {/* Empty thread hint when session has no runs/messages yet */}
                  {snapshotMessages.length === 0 && snapshotRuns.length === 0 && (
                    <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
                      <Bot className="w-8 h-8 text-brand-text mx-auto" />
                      <div className="text-[14px] font-semibold text-slate-900 dark:text-white">
                        会话已就绪，等待下发安全探测指令
                      </div>
                      <p className="text-[12px] text-slate-500 dark:text-slate-400">
                        输入任务或上传文档开始分析。
                      </p>
                    </div>
                  )}

                  {/* Older history prefetch sentinel + manual fallback */}
                  {hasMoreRuns && (
                    <div ref={olderSentinelRef} className="flex items-center justify-center py-2">
                      <button
                        type="button"
                        disabled={loadingOlderRuns}
                        onClick={() => void loadOlderRuns()}
                        className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-[12px] font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-700 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {loadingOlderRuns ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-text" />
                            <span>正在加载更早的对话...</span>
                          </>
                        ) : (
                          <span>
                            向上滚动或点击加载更早对话（当前已显示 {snapshotRuns.length} / {totalRunsCount} 轮）
                          </span>
                        )}
                      </button>
                    </div>
                  )}

                  {/* One visual turn per persisted Run */}
                  {dialogueRunGroups.map(renderRunGroup)}
                </>
              )}
            </div>
          )}
        </div>
          {activeSession && canScrollDown && (
            <div className="absolute inset-x-0 bottom-4 z-30 flex justify-center pointer-events-none">
              <button
                type="button"
                onClick={scrollToThreadBottom}
                title="回到底部"
                aria-label="回到底部"
                className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 bg-white/95 text-slate-600 shadow-lg backdrop-blur transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white cursor-pointer"
              >
                <ArrowDown aria-hidden="true" className="h-5 w-5" />
              </button>
            </div>
          )}

        </div>

        {/* BOTTOM UNIFIED COMPOSER CARD (replaced by blocking AskUser dock when awaiting user confirmation) */}
        <div className="px-3 sm:px-6 pb-3 sm:pb-5 pt-1 shrink-0">
          <div className="max-w-4xl mx-auto">
            {activeSession && activePendingAskUser ? (
              renderAskUserCard(activePendingAskUser.runId, activePendingAskUser.tool)
            ) : (
            <div
              className={`rounded-[20px] border border-slate-200/70 dark:border-slate-800/90 bg-slate-50/60 dark:bg-slate-900/50 ${
                activeSession && snapshotContextUsage ? 'px-1.5 pb-1.5 pt-0.5' : 'p-1.5'
              }`}
            >
              {activeSession && snapshotContextUsage && (
                <SessionTelemetryBar
                  usage={snapshotContextUsage}
                  modelContextWindow={selectedModelMeta?.tokens ?? null}
                />
              )}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  for (const file of Array.from(e.dataTransfer.files)) void handleAttachFile(file);
                }}
                className={`relative rounded-2xl bg-white dark:bg-slate-900 border transition-all px-3.5 pt-3 pb-2 flex flex-col gap-2 shadow-xs ${
                  isDragging
                    ? 'border-brand ring-2 ring-sky-500/20'
                    : 'border-slate-200/80 dark:border-slate-700 focus-within:border-brand focus-within:ring-2 focus-within:ring-sky-500/15'
                }`}
              >
                {/* Unified @ Mention Autocomplete Popover */}
                {skillMention && (
                  <ProjectMentionPopover
                    hasProject={Boolean(activeSessionProject)}
                    projectName={activeSessionProject?.name}
                    loading={loadingProjectMentions}
                    items={unifiedMentionItems}
                    category={mentionCategory}
                    onCategoryChange={(cat) => {
                      setMentionCategory(cat);
                      setSkillMentionIndex(0);
                    }}
                    activeIndex={skillMentionIndex}
                    onHoverIndex={setSkillMentionIndex}
                    onSelect={applyUnifiedMention}
                  />
                )}

                {/* Attachments inside composer card */}
                {(heroPendingFiles.length > 0 ||
                  uploadingFiles.length > 0 ||
                  pendingAttachmentIds.length > 0) && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {heroPendingFiles.map((file, idx) => (
                      <DraftAttachment
                        key={`${file.name}-${idx}`}
                        file={file}
                        filename={file.name}
                        size={file.size}
                        pending
                        onPreview={(url, filename) => setPreviewImage({ url, filename })}
                        onRemove={
                          sendingRun
                            ? undefined
                            : () => setHeroPendingFiles((prev) => prev.filter((_, i) => i !== idx))
                        }
                      />
                    ))}

                    {uploadingFiles.map((file, index) => (
                      <DraftAttachment
                        key={`upload-${index}`}
                        file={file}
                        filename={file.name}
                        size={file.size}
                        uploading
                      />
                    ))}

                    {pendingAttachmentIds.map((attId) => {
                      const att = sessionAttachments.find((a) => a.id === attId);
                      return (
                        <DraftAttachment
                          key={attId}
                          file={pendingAttachmentFiles[attId]}
                          filename={att?.filename || pendingAttachmentFiles[attId]?.name || attId}
                          size={att?.size}
                          onPreview={(url, filename) => setPreviewImage({ url, filename })}
                          onRemove={
                            sendingRun
                              ? undefined
                              : () => {
                                  setPendingAttachmentIds((prev) =>
                                    prev.filter((id) => id !== attId)
                                  );
                                  setPendingAttachmentFiles((previous) => {
                                    const next = { ...previous };
                                    delete next[attId];
                                    return next;
                                  });
                                }
                          }
                        />
                      );
                    })}
                  </div>
                )}

                {/* Atomic Rich Mention Input (clean icon + muted text, zero colored boxes) */}
                <RichMentionInput
                  ref={promptInputRef}
                  disabled={!canExecuteRun || sendingRun}
                  placeholder={
                    !canExecuteRun
                      ? '当前账号缺少 runs:execute 权限，处于只读浏览模式'
                      : activeSession && activePendingApprovals.length > 0
                        ? '当前会话有待处理审批，也可以继续输入补充指令...'
                        : '输入安全测试指令，输入 @ 引用漏洞/事实/资料/报告或 Skill，或拖拽图片与文件...'
                  }
                  onActivity={() => {
                    // activity hook kept for future idle tracking
                  }}
                  onChangeText={(nextVal) => {
                    setPromptInput(nextVal);
                  }}
                  onMentionTrigger={(trigger) => {
                    setSkillMention(trigger);
                    if (trigger) setSkillMentionIndex(0);
                  }}
                  onInspectMention={handleInspectInlineChip}
                  onPasteFiles={(files) => {
                    for (const file of files) void handleAttachFile(file);
                  }}
                  onPasteLongText={(plain) => {
                    const hasSteerableRun = Boolean(
                      activeSessionId &&
                        snapshotRuns.some(
                          (r) => r.status === 'running' || r.status === 'awaiting_approval',
                        ),
                    );
                    if (hasSteerableRun) {
                      if (promptInput.length + plain.length > STEER_MAX_CHARS) {
                        onToast({
                          title: '插话内容过长',
                          message: `运行中插话最多支持 ${STEER_MAX_CHARS.toLocaleString()} 字符，请精简内容或等待本轮结束后转为 .txt 附件发送。`,
                          variant: 'error',
                        });
                        return true;
                      }
                      return false;
                    }
                    if (
                      plain.length <= AUTO_ATTACH_PASTE_CHARS &&
                      promptInput.length + plain.length <= MAIN_CHAT_MAX_CHARS
                    ) {
                      return false;
                    }
                    const txtFile = createPastedTextFile(plain);
                    void handleAttachFile(txtFile);
                    onToast({
                      title: '长文本已自动转为 .txt 附件',
                      message: `粘贴内容共 ${plain.length.toLocaleString()} 字符，已作为 ${txtFile.name} 挂载，可补充简短指令后发送。`,
                      variant: 'info',
                    });
                    return true;
                  }}
                  onBlur={() => {
                    setTimeout(() => setSkillMention(null), 120);
                  }}
                  onKeyDown={(e) => {
                    if (skillMention) {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setSkillMention(null);
                        return;
                      }
                      if (unifiedMentionItems.length > 0) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setSkillMentionIndex(
                            (prev) => (prev + 1) % unifiedMentionItems.length,
                          );
                          return;
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setSkillMentionIndex(
                            (prev) =>
                              (prev - 1 + unifiedMentionItems.length) %
                              unifiedMentionItems.length,
                          );
                          return;
                        }
                        if (e.key === 'Enter' || e.key === 'Tab') {
                          e.preventDefault();
                          const targetItem =
                            unifiedMentionItems[skillMentionIndex] || unifiedMentionItems[0];
                          if (targetItem) applyUnifiedMention(targetItem);
                          return;
                        }
                      }
                    }
                    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key === 'Process') {
                      return;
                    }
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                      e.preventDefault();
                      if (!promptInput.trim() && pendingAttachmentIds.length === 0) return;
                      void handleSendPrompt();
                      return;
                    }
                  }}
                />

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                {/* Left controls */}
                <div className="flex flex-wrap items-center gap-1">
                  {/* Attach / Skills + */}
                  <div className="relative" data-dialogue-popover="true">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenDropdown(openDropdown === 'attach' ? null : 'attach')
                      }
                      className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                        openDropdown === 'attach'
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                      title="上传附件或挂载能力包"
                    >
                      {uploadingFile ? (
                        <Loader2 className="w-4 h-4 animate-spin text-brand-text" />
                      ) : (
                        <Plus className="w-4 h-4" />
                      )}
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        for (const file of Array.from(e.target.files || [])) void handleAttachFile(file);
                        e.target.value = '';
                      }}
                    />
                    {openDropdown === 'attach' && (
                      <div className="absolute left-0 bottom-full mb-2 w-72 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-2 z-40 space-y-2 max-h-80 overflow-y-auto">
                        <button
                          type="button"
                          onClick={() => {
                            setOpenDropdown(null);
                            fileInputRef.current?.click();
                          }}
                          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 text-left cursor-pointer"
                        >
                          <Paperclip className="w-4 h-4 text-brand-text" />
                          <div>
                            <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                              上传文件或图片
                            </div>
                            <div className="text-[11px] text-slate-400">
                              支持常见文档、图片、数据和压缩文件 (≤10MiB)
                            </div>
                          </div>
                        </button>

                        {enabledSkills.length > 0 && (
                          <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
                            <div className="px-2 py-1 flex items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold text-slate-400">
                                限定任务 Skills（未选则全量可用）
                              </span>
                              {selectedSkillIds.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedSkillIds([])}
                                  className="text-[10.5px] font-medium text-brand-text dark:text-sky-400 hover:underline cursor-pointer shrink-0"
                                >
                                  恢复全量
                                </button>
                              )}
                            </div>
                            {enabledSkills.map((sk) => {
                              const mentioned = extractMentionedSkillIds(promptInput).includes(sk.id);
                              const checked = mentioned || selectedSkillIds.includes(sk.id);
                              return (
                                <button
                                  key={sk.id}
                                  type="button"
                                  onClick={() => {
                                    const escaped = sk.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                                    const tokenRe = new RegExp(
                                      `(^|\\s)@${escaped}(?=$|\\s|[，。！？,.!?;；:：])\\s?`,
                                      'g'
                                    );
                                    if (checked) {
                                      setSelectedSkillIds((prev) => prev.filter((id) => id !== sk.id));
                                    } else {
                                      promptInputRef.current?.insertMention(
                                        { kind: 'skill', id: sk.id, label: sk.name },
                                        0,
                                      );
                                    }
                                    setOpenDropdown(null);
                                    requestAnimationFrame(() => promptInputRef.current?.focus());
                                  }}
                                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 text-[12px] text-slate-700 dark:text-slate-200 cursor-pointer"
                                >
                                  <span className="truncate">@{sk.name}</span>
                                  {checked && <Check className="w-3.5 h-3.5 text-brand-text" />}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Policy Dropdown */}
                  <div className="relative" data-dialogue-popover="true">
                    <button
                      type="button"
                      aria-expanded={openDropdown === 'policy'}
                      aria-haspopup="true"
                      aria-busy={policySaving}
                      title={`工具审批策略：${selectedPolicy.title}`}
                      onClick={() =>
                        setOpenDropdown(openDropdown === 'policy' ? null : 'policy')
                      }
                      className={`flex items-center gap-1 sm:gap-1.5 px-1.5 sm:px-2 py-1 rounded-lg text-[12px] font-medium transition-colors cursor-pointer ${
                        openDropdown === 'policy'
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {policySaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : selectedPolicy.tone === 'amber' ? (
                        <Shield className="w-3.5 h-3.5" />
                      ) : selectedPolicy.tone === 'rose' ? (
                        <ShieldAlert className="w-3.5 h-3.5" />
                      ) : (
                        <ShieldCheck className="w-3.5 h-3.5" />
                      )}
                      <span className="hidden sm:inline">{selectedPolicy.title}</span>
                      <ChevronDown className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-slate-400" />
                    </button>
                    <span className="sr-only" role="status" aria-live="polite">
                      {policySaveMessage}
                    </span>
                    {openDropdown === 'policy' && (
                      <fieldset className="fixed sm:absolute left-3 sm:left-0 bottom-20 sm:bottom-full sm:mb-2 w-[min(20rem,calc(100vw-1.5rem))] bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-2 z-50 space-y-1">
                        <legend className="px-1.5 py-1 text-[11px] font-semibold text-slate-400">
                          工具审批策略
                        </legend>
                        {APPROVAL_POLICIES.map((pol) => (
                          <label
                            key={pol.id}
                            className={`flex w-full items-start gap-2.5 p-2.5 rounded-lg transition-colors cursor-pointer ${
                              selectedPolicy.id === pol.id
                                ? 'bg-sky-50 dark:bg-sky-950/60'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800'
                            }`}
                          >
                            <input
                              type="radio"
                              name="approval-policy"
                              value={pol.id}
                              checked={selectedPolicy.id === pol.id}
                              disabled={policySaving}
                              onChange={() => void handleApprovalPolicyChange(pol)}
                              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                            />
                            <div className="min-w-0">
                              <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                                {pol.title}
                              </div>
                              <div className="text-[11px] leading-relaxed text-slate-500 mt-0.5">
                                {pol.desc}
                              </div>
                            </div>
                          </label>
                        ))}
                      </fieldset>
                    )}
                  </div>

                  {/* Role / Agent Selector */}
                  {enabledAgents.length > 0 && (
                    <div className="relative" data-dialogue-popover="true">
                      <button
                        type="button"
                        onClick={() =>
                          setOpenDropdown(openDropdown === 'role' ? null : 'role')
                        }
                        title={
                          selectedAgent
                            ? `当前角色：${selectedAgent.name}`
                            : '选择对话角色'
                        }
                        className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-[12px] font-medium transition-colors cursor-pointer ${
                          openDropdown === 'role'
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Bot className="w-3.5 h-3.5 shrink-0" />
                        <span className="hidden sm:inline truncate max-w-32">
                          {selectedAgent ? selectedAgent.name : '选择角色'}
                        </span>
                        <ChevronDown className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-slate-400 shrink-0" />
                      </button>

                      {openDropdown === 'role' && (
                        <div className="fixed sm:absolute left-3 sm:left-0 bottom-20 sm:bottom-full sm:mb-2 w-[min(18rem,calc(100vw-1.5rem))] bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-1.5 z-50 max-h-72 overflow-y-auto space-y-0.5">
                          <div className="px-2 py-1 text-[11px] font-semibold text-slate-400">
                            选择执行角色
                          </div>
                          {enabledAgents.map((ag) => {
                            const cfg = (ag.config || {}) as Record<string, unknown>;
                            const desc = typeof cfg.description === 'string' ? cfg.description : '';
                            const isSelected = selectedAgent?.id === ag.id;
                            const isDefault = defaultAgentId === ag.id;
                            return (
                              <button
                                key={ag.id}
                                type="button"
                                onClick={() => {
                                  setOpenDropdown(null);
                                  if (selectedAgent?.id === ag.id) return;
                                  setPendingRoleSwitch({ id: ag.id, name: ag.name });
                                }}
                                className={`w-full text-left flex items-start justify-between gap-2 p-2 rounded-lg transition-colors cursor-pointer ${
                                  isSelected
                                    ? 'bg-sky-50 dark:bg-sky-950/60'
                                    : 'hover:bg-slate-50 dark:hover:bg-slate-800'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`text-[12.5px] font-semibold truncate ${
                                        isSelected
                                          ? 'text-brand-text dark:text-sky-300'
                                          : 'text-slate-800 dark:text-slate-100'
                                      }`}
                                    >
                                      {ag.name}
                                    </span>
                                    {isDefault && (
                                      <span className="px-1 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-[10px] text-slate-500 shrink-0">
                                        默认
                                      </span>
                                    )}
                                  </div>
                                  {desc && (
                                    <div className="text-[11px] text-slate-500 line-clamp-2 mt-0.5">
                                      {desc}
                                    </div>
                                  )}
                                </div>
                                {isSelected && (
                                  <Check className="w-4 h-4 text-brand-text shrink-0 mt-0.5" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Right controls: Thinking Level + Model Picker + Send */}
                <div className="flex flex-wrap items-center gap-1 sm:gap-1.5 ml-auto">
                  {selectedModelMeta && (
                    <div className="relative" data-dialogue-popover="true">
                      {(() => {
                        const isUnsupported = selectedModelReasoningCapability === 'none';
                        const currentLabel = isUnsupported
                          ? '无'
                          : selectedThinkingLevel === 'off'
                            ? '关'
                            : selectedThinkingLevel === 'low'
                              ? '轻量'
                              : selectedThinkingLevel === 'high'
                                ? '深度'
                                : '均衡';
                        return (
                          <>
                            <button
                              type="button"
                              disabled={isUnsupported}
                              onClick={() =>
                                setOpenDropdown(openDropdown === 'thinking' ? null : 'thinking')
                              }
                              title={
                                isUnsupported
                                  ? '当前模型未启用思考能力（可在「模型服务商」中手动声明思考模式）'
                                  : '切换当前对话的模型深度思考强度（默认均衡）'
                              }
                              className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] font-medium transition-colors ${
                                isUnsupported
                                  ? 'text-slate-400 dark:text-slate-600 cursor-not-allowed'
                                  : openDropdown === 'thinking'
                                    ? 'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 cursor-pointer'
                                    : selectedThinkingLevel === 'high'
                                      ? 'text-brand-text dark:text-sky-300 bg-sky-50/70 dark:bg-sky-950/40 hover:bg-sky-100/80 dark:hover:bg-sky-950/70 cursor-pointer'
                                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer'
                              }`}
                            >
                              <Brain className="w-3.5 h-3.5 shrink-0" />
                              <span className="whitespace-nowrap">{currentLabel}</span>
                              {!isUnsupported && (
                                <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
                              )}
                            </button>

                            {openDropdown === 'thinking' && !isUnsupported && (
                              <div className="absolute right-0 bottom-full mb-2 w-56 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-2 z-40 space-y-1">
                                <div className="px-2 py-1 text-[11px] font-semibold text-slate-400">
                                  深度思考强度
                                </div>
                                {(
                                  [
                                    {
                                      id: 'off',
                                      label: '关闭',
                                      desc: '最低延迟与最低 Token 消耗',
                                    },
                                    {
                                      id: 'low',
                                      label: '轻量',
                                      desc: '简短推理，适合常规排查',
                                    },
                                    {
                                      id: 'medium',
                                      label: '均衡（默认）',
                                      desc: '日常渗透测试推荐平衡点',
                                    },
                                    {
                                      id: 'high',
                                      label: '深度',
                                      desc: '复杂越权与代码审计最大化推理',
                                    },
                                  ] as const
                                ).map((opt) => {
                                  const active = selectedThinkingLevel === opt.id;
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => {
                                        handleSelectThinkingLevel(opt.id);
                                        setOpenDropdown(null);
                                      }}
                                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                                        active
                                          ? 'bg-sky-50 dark:bg-sky-950/60'
                                          : 'hover:bg-slate-50 dark:hover:bg-slate-800'
                                      }`}
                                    >
                                      <div className="min-w-0">
                                        <div className="text-[12px] font-semibold text-slate-900 dark:text-white">
                                          {opt.label}
                                        </div>
                                        <div className="text-[10.5px] text-slate-500 truncate">
                                          {opt.desc}
                                        </div>
                                      </div>
                                      {active && (
                                        <Check className="w-3.5 h-3.5 text-brand-text shrink-0" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  )}

                  <div className="relative" data-dialogue-popover="true">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenDropdown(openDropdown === 'model' ? null : 'model')
                      }
                      title={
                        selectedModelMeta
                          ? `${selectedModelMeta.label} (${Math.round(selectedModelMeta.tokens / 1000)}k)`
                          : '未配置启用模型'
                      }
                      className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[12px] font-medium transition-colors cursor-pointer ${
                        openDropdown === 'model'
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <span className="truncate max-w-[90px] sm:max-w-[160px]">
                        {selectedModelMeta ? selectedModelMeta.modelName : '未配置启用模型'}
                      </span>
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    </button>

                    {openDropdown === 'model' && (
                      <div className="fixed sm:absolute right-3 sm:right-0 bottom-20 sm:bottom-full sm:mb-2 w-[min(20rem,calc(100vw-1.5rem))] bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-2.5 z-50 space-y-2">
                        <div className="flex items-center justify-between px-1 text-[11px] font-semibold text-slate-400">
                          <span>可用模型</span>
                          <button
                            type="button"
                            onClick={onNavigateToSettings}
                            className="text-brand-text hover:underline cursor-pointer"
                          >
                            管理模型
                          </button>
                        </div>
                        {availableModels.length === 0 ? (
                          <div className="py-4 text-center text-[12px] text-slate-400">
                            暂无可用模型，请前往「模型服务商」配置或联系管理员。
                          </div>
                        ) : (
                          <div className="space-y-1 max-h-56 overflow-y-auto">
                            {availableModels.map((m) => {
                              const key = `${m.providerId}::${m.modelId}`;
                              return (
                                <button
                                  key={key}
                                  type="button"
                                  onClick={() => {
                                    setSelectedModelKey(key);
                                    setOpenDropdown(null);
                                  }}
                                  className={`w-full flex items-center justify-between p-2 rounded-lg text-left transition-colors cursor-pointer ${
                                    selectedModelKey === key
                                      ? 'bg-sky-50 dark:bg-sky-950/60'
                                      : 'hover:bg-slate-50 dark:hover:bg-slate-800'
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <div className="text-[12px] font-semibold font-mono text-slate-900 dark:text-white truncate">
                                      {m.label}
                                    </div>
                                    <div className="text-[11px] text-slate-500 truncate">
                                      {m.desc}
                                    </div>
                                  </div>
                                  {selectedModelKey === key && (
                                    <Check className="w-4 h-4 text-brand-text shrink-0" />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {(() => {
                    const pausableRun = [...snapshotRuns]
                      .reverse()
                      .find((r) => r.status === 'running' || r.status === 'queued');
                    const hasComposerInput =
                      Boolean(promptInput.trim()) ||
                      heroPendingFiles.length > 0 ||
                      pendingAttachmentIds.length > 0;
                    const showPauseAction = Boolean(pausableRun) && !hasComposerInput;
                    if (showPauseAction && pausableRun) {
                      const isPausing = controllingRunId === pausableRun.id;
                      return (
                        <button
                          type="button"
                          disabled={!canExecuteRun || isPausing}
                          onClick={() => void handleRunControl(pausableRun.id, 'pause')}
                          className="w-7 h-7 rounded-full bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white flex items-center justify-center shadow-xs transition-colors cursor-pointer"
                          title="暂停当前执行（输入内容即可改为直接插入对话）"
                          aria-label="暂停当前执行"
                        >
                          {isPausing ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Pause className="w-3 h-3 fill-current" />
                          )}
                        </button>
                      );
                    }
                    return (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!canExecuteRun || sendingRun || uploadingFile}
                          onClick={() => {
                            void handleSendPrompt();
                          }}
                          className="w-7 h-7 rounded-full bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg flex items-center justify-center shadow-xs transition-colors cursor-pointer"
                          title={
                            pausableRun
                              ? '插入新对话 (Enter 发送，Shift+Enter 换行)'
                              : '发送探测指令 (Enter 发送，Shift+Enter 换行)'
                          }
                          aria-label={pausableRun ? '插入新对话' : '发送探测指令'}
                        >
                          {sendingRun ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <ArrowUp className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>
            )}
          </div>
        </div>
          </div>

          {/* Desktop Docked Side-Question Panel (/btw): mutually exclusive with Worker & Project Overview */}
          {activeSession && sideQuestionOpen && (
            <SideQuestionPanel
              open={sideQuestionOpen}
              sessionKey={`conv:${activeSession.id}`}
              contextHint={{
                badge: '主对话',
                title: activeSession.title || '当前主对话',
              }}
              availableModels={availableModels.map((m) => ({
                providerId: m.providerId,
                providerName: providers.find((p) => p.id === m.providerId)?.name || m.providerId,
                modelId: m.modelId,
                modelName: m.modelName,
                isDefault: m.isDefault,
              }))}
              mainModelKey={selectedModelKey || null}
              initialQuestion={sideQuestionInitial}
              onInitialQuestionConsumed={() => setSideQuestionInitial(null)}
              onClose={() => setSideQuestionOpen(false)}
              onToast={onToast}
            />
          )}

          {/* Desktop Docked Sub-Agent Worker Conversation Panel */}
          {activeSession && workerPanelState && !sideQuestionOpen && (
            <WorkerConversationPanel
              open={Boolean(workerPanelState)}
              batch={
                workerPanelState.batch.workers.some((w) => w.transcript && w.transcript.length > 0)
                  ? workerPanelState.batch
                  : (liveWorkerBatches[workerPanelState.batchId] ?? workerPanelState.batch)
              }
              selectedWorkerId={workerPanelState.workerId}
              onSelectWorker={(wid) =>
                setWorkerPanelState((prev) => (prev ? { ...prev, workerId: wid } : null))
              }
              onClose={() => setWorkerPanelState(null)}
            />
          )}

          {/* Desktop Docked Project Overview Panel (hidden in embedded project tab mode) */}
          {!isEmbedded &&
            activeSession &&
            effectiveOverviewProject &&
            projectDrawerOpen &&
            !sideQuestionOpen &&
            !workerPanelState && (
            <aside className="hidden lg:flex w-[248px] xl:w-[280px] 2xl:w-[304px] shrink-0 py-3 pr-3 xl:pr-4 pl-1 flex-col overflow-visible z-20">
              <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_6px_24px_-6px_rgba(15,23,42,0.09),0_2px_8px_-2px_rgba(15,23,42,0.04)] dark:shadow-xl flex flex-col max-h-full overflow-visible">
                <div className="relative px-3.5 py-2.5 flex items-center justify-between gap-2 shrink-0 border-b border-slate-100 dark:border-slate-800/80">
                  <div className="min-w-0 flex-1" data-dialogue-popover="true">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenDropdown(openDropdown === 'peek-project' ? null : 'peek-project')
                      }
                      title="临时切换预览其他项目的漏洞、事实、报告与资料（不改变当前会话绑定）"
                      className="max-w-full inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 -ml-1.5 text-[15px] font-bold text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <span className="truncate">{effectiveOverviewProject.name}</span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${
                          openDropdown === 'peek-project' ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {openDropdown === 'peek-project' && (
                      <div className="absolute right-0 top-full mt-1.5 w-[290px] sm:w-[320px] bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-1.5 text-left z-50 max-h-72 overflow-y-auto">
                        <div className="px-2 py-1 text-[11px] font-semibold text-slate-400">
                          临时预览项目概览
                        </div>
                        {projects
                          .filter((p) => !p.archived)
                          .map((proj) => {
                            const isCurrent = proj.id === effectiveOverviewProject.id;
                            const isSessionBound = proj.id === activeSessionProject?.id;
                            return (
                              <button
                                key={proj.id}
                                type="button"
                                onClick={() => {
                                  setPeekProjectId(isSessionBound ? null : proj.id);
                                  setOpenDropdown(null);
                                }}
                                className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-[12.5px] transition-colors cursor-pointer ${
                                  isCurrent
                                    ? 'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 font-semibold'
                                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                                }`}
                              >
                                <span className="truncate">{proj.name}</span>
                                <span className="flex items-center gap-1 shrink-0">
                                  {isSessionBound && (
                                    <span className="text-[10px] px-1 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                                      当前
                                    </span>
                                  )}
                                  {isCurrent && <Check className="w-3.5 h-3.5 text-brand-text" />}
                                </span>
                              </button>
                            );
                          })}
                        {canWriteProject && (
                          <div className="mt-1 pt-1 border-t border-slate-100 dark:border-slate-800">
                            <button
                              type="button"
                              onClick={() => {
                                setOpenDropdown(null);
                                setProjectFormModal({ open: true, mode: 'create', source: 'peek' });
                              }}
                              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-[12.5px] font-medium text-brand-text dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/50 transition-colors cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5 shrink-0" />
                              <span>新建评估项目</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {isPeekingOtherProject && activeSessionProject && (
                      <button
                        type="button"
                        onClick={() => setPeekProjectId(null)}
                        title={`切回当前绑定项目「${activeSessionProject.name}」`}
                        className="px-1.5 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-200/80 dark:border-amber-800 text-[10.5px] font-medium text-amber-700 dark:text-amber-300 hover:brightness-95 cursor-pointer"
                      >
                        仅预览·切回
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setProjectFormModal({
                          open: true,
                          mode: 'edit',
                          project: effectiveOverviewProject,
                        })
                      }
                      title={canWriteProject ? '编辑项目设置' : '查看项目设置'}
                      className="p-1 rounded-lg text-slate-500 hover:text-brand-text hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenProject(effectiveOverviewProject.id)}
                      title="打开项目详情"
                      className="p-1 rounded-lg text-slate-500 hover:text-brand-text hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setProjectDrawerOpen(false)}
                      title="收起项目概览"
                      className="p-1 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {renderProjectOverviewSections()}
              </div>
            </aside>
          )}
        </div>
      </div>

      {/* Role / Agent Switch Confirmation Modal */}
      <Modal
        open={Boolean(pendingRoleSwitch)}
        onClose={() => setPendingRoleSwitch(null)}
        title="确认切换执行角色"
        size="sm"
        bodyClassName="p-5 space-y-4"
      >
        {pendingRoleSwitch && (
          <>
            <p className="text-[13.5px] text-slate-600 dark:text-slate-300 leading-relaxed">
              确定将当前对话的执行角色切换为「
              <strong className="text-slate-900 dark:text-white">
                {pendingRoleSwitch.name}
              </strong>
              」吗？后续发送的消息将使用该角色的提示词与配置执行。
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingRoleSwitch(null)}
                className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  if (activeSessionId) {
                    lastSyncedAgentSessionRef.current = activeSessionId;
                  }
                  writeStoredSessionAgent(activeSessionId, pendingRoleSwitch.id);
                  setSelectedAgentId(pendingRoleSwitch.id);
                  const chosenName = pendingRoleSwitch.name;
                  setPendingRoleSwitch(null);
                  onToast({
                    title: '执行角色已切换',
                    message: `后续消息将由「${chosenName}」执行。`,
                  });
                }}
                className="h-8.5 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold cursor-pointer"
              >
                确认切换
              </button>
            </div>
          </>
        )}
      </Modal>

      {/* Session Project Switch Confirmation Modal */}
      <Modal
        open={Boolean(pendingRetryRunId)}
        onClose={() => {
          if (!controllingRunId) setPendingRetryRunId(null);
        }}
        title="确认重试本轮任务"
        size="sm"
        bodyClassName="p-5 space-y-4"
      >
        {pendingRetryRunId && (
          <>
            <p className="text-[13.5px] text-slate-600 dark:text-slate-300 leading-relaxed">
              确定要重新执行本轮任务吗？系统将基于原始提问与原有权限策略发起一轮新的执行。
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                disabled={controllingRunId === pendingRetryRunId}
                onClick={() => setPendingRetryRunId(null)}
                className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={controllingRunId === pendingRetryRunId}
                onClick={() => {
                  const targetId = pendingRetryRunId;
                  setPendingRetryRunId(null);
                  void handleRetryRun(targetId);
                }}
                className="h-8.5 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[12.5px] font-semibold cursor-pointer"
              >
                确认重试
              </button>
            </div>
          </>
        )}
      </Modal>

      <Modal
        open={Boolean(pendingProjectSwitch)}
        onClose={() => {
          if (!switchingSessionProject) setPendingProjectSwitch(null);
        }}
        title="确认切换会话绑定项目"
        size="sm"
        bodyClassName="p-5 space-y-4"
      >
        {pendingProjectSwitch && (
          <>
            <p className="text-[13.5px] text-slate-600 dark:text-slate-300 leading-relaxed">
              {pendingProjectSwitch.projectId ? (
                <>
                  确定将当前对话绑定到项目「
                  <strong className="text-slate-900 dark:text-white">
                    {pendingProjectSwitch.projectName}
                  </strong>
                  」吗？后续轮次将加载该项目的资料与上下文，历史已写入的漏洞与事实归属不受影响。
                </>
              ) : (
                <>
                  确定解除当前对话的项目绑定，切换为
                  <strong className="text-slate-900 dark:text-white">独立安全对话</strong>
                  吗？
                </>
              )}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={switchingSessionProject}
                onClick={() => setPendingProjectSwitch(null)}
                className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={switchingSessionProject}
                onClick={() => void handleChangeSessionProject(pendingProjectSwitch.projectId)}
                className="h-8.5 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[12.5px] font-semibold cursor-pointer"
              >
                {switchingSessionProject ? '切换中...' : '确认切换'}
              </button>
            </div>
          </>
        )}
      </Modal>

      {/* In-place Create / Edit Project Modal */}
      <ProjectFormModal
        open={projectFormModal.open}
        mode={projectFormModal.mode}
        project={projectFormModal.project}
        identity={identity}
        readOnly={projectFormModal.mode === 'edit' && !canWriteProject}
        onClose={() => setProjectFormModal((prev) => ({ ...prev, open: false }))}
        onSaved={handleProjectModalSaved}
        onToast={onToast}
      />

      {/* Small-screen (< lg) Project Overview Modal */}
      <Modal
        open={projectOverviewModalOpen && Boolean(activeSession && effectiveOverviewProject)}
        onClose={() => setProjectOverviewModalOpen(false)}
        title={
          effectiveOverviewProject
            ? `${effectiveOverviewProject.name} · 项目概览`
            : '项目概览'
        }
        size="lg"
        bodyClassName="p-0 flex flex-col max-h-[75vh] overflow-hidden"
        footer={
          effectiveOverviewProject ? (
            <div className="flex items-center justify-end gap-2">
              {isPeekingOtherProject && activeSessionProject && (
                <button
                  type="button"
                  onClick={() => setPeekProjectId(null)}
                  className="px-3 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-[12.5px] font-medium text-amber-700 cursor-pointer"
                >
                  切回当前项目
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setProjectOverviewModalOpen(false);
                  setProjectFormModal({
                    open: true,
                    mode: 'edit',
                    project: effectiveOverviewProject,
                  });
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 hover:border-sky-300 hover:text-brand-text cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>{canWriteProject ? '项目设置' : '查看设置'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setProjectOverviewModalOpen(false);
                  onOpenProject(effectiveOverviewProject.id);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 hover:border-sky-300 hover:text-brand-text cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>打开项目详情</span>
              </button>
              <button
                type="button"
                onClick={() => setProjectOverviewModalOpen(false)}
                className="px-3.5 py-1.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold cursor-pointer"
              >
                关闭
              </button>
            </div>
          ) : undefined
        }
      >
        {renderProjectOverviewSections()}
      </Modal>

      {/* Vulnerability Detail Drawer */}
      <FindingDetailDrawer
        open={Boolean(selectedContextVuln)}
        finding={selectedContextVuln}
        projectId={selectedContextVuln?.project_id || effectiveOverviewProject?.id || ""}
        canWrite={hasPermission(identity, "findings:write")}
        onClose={() => setSelectedContextVuln(null)}
        onOpenFullPage={(pid, fid) => navigate(projectFindingPath(pid, fid))}
        onUpdated={(updated) => {
          setSelectedContextVuln(updated);
          void onRefreshKnowledge();
        }}
        onToast={onToast}
      />
      {/* Assessment Fact Detail Modal */}
      <Modal
        open={Boolean(selectedContextFact)}
        onClose={() => setSelectedContextFact(null)}
        title="评估事实详情"
        size="lg"
        bodyClassName="p-5 space-y-4"
      >
        {selectedContextFact && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span
                className={`px-2 py-0.5 rounded-md font-medium border whitespace-nowrap ${
                  FACT_CATEGORY_META[selectedContextFact.category].badgeClass
                }`}
              >
                {FACT_CATEGORY_META[selectedContextFact.category].label}
              </span>
              <span
                className={`px-2 py-0.5 rounded-md font-medium border whitespace-nowrap ${
                  FACT_CONFIDENCE_META[selectedContextFact.confidence].badgeClass
                }`}
              >
                {FACT_CONFIDENCE_META[selectedContextFact.confidence].label}
              </span>
              {selectedContextFact.updated_at && (
                <span className="ml-auto text-slate-400">
                  更新于 {formatLocalDateTime(selectedContextFact.updated_at)}
                </span>
              )}
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 px-3.5 py-3 text-[15px] font-medium text-slate-900 dark:text-white leading-relaxed">
              {selectedContextFact.summary}
            </div>

            {selectedContextFact.body?.trim() && (
              <div className="space-y-1.5">
                <h4 className="text-[13.5px] font-semibold text-slate-800 dark:text-slate-100">
                  详细记录
                </h4>
                <div className="rounded-xl border border-slate-200/70 dark:border-slate-800 bg-white dark:bg-slate-900/60 px-3.5 py-2.5">
                  <MarkdownRenderer content={selectedContextFact.body} />
                </div>
              </div>
            )}
          </>
        )}
      </Modal>

      {/* Export Summary Modal */}
      {(() => {
        const exportTargetSession = exportTargetSessionId
          ? sessions.find((s) => s.id === exportTargetSessionId) || null
          : null;
        const exportTargetProject = exportTargetSession?.projectId
          ? projects.find((p) => p.id === exportTargetSession.projectId) || null
          : null;

        const handleExportTarget = async (format: 'md' | 'json' | 'zip') => {
          if (!exportTargetSession || exportingFormat) return;
          setExportingFormat(format);
          try {
            if (format === 'zip') {
              if (!exportTargetProject) return;
              await apiClient.download(
                `/api/v1/projects/${encodeURIComponent(
                  exportTargetProject.id
                )}/report?format=archive`,
                `${exportTargetProject.id}-evidence.zip`
              );
              setExportTargetSessionId(null);
              return;
            }

            let messagesToExport = snapshotMessages;
            let runsToExport = snapshotRuns;
            let toolsToExport = runToolsMap;

            if (exportTargetSession.id !== activeSessionId) {
              const snap = await apiClient.get<ApiSessionSnapshot>(
                `/api/v1/sessions/${encodeURIComponent(
                  exportTargetSession.id
                )}/snapshot?includeToolMessages=false&includeReasoning=false`
              );
              messagesToExport = snap.messages;
              runsToExport = snap.runs;
              toolsToExport = {};
            }

            if (format === 'md') {
              const lines = [
                `# ${exportTargetSession.title}`,
                '',
                `- 项目: ${exportTargetSession.project}`,
                `- 状态: ${exportTargetSession.statusLabel}`,
                '',
                '## 对话消息记录',
                ...messagesToExport.map(
                  (m) => `### [${m.role}] ${m.createdAt}\n\n${m.content}\n`
                ),
              ];
              const blob = new Blob([lines.join('\n')], {
                type: 'text/markdown;charset=utf-8',
              });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `${exportTargetSession.id}-transcript.md`;
              a.click();
              URL.revokeObjectURL(url);
              setExportTargetSessionId(null);
              onToast({
                title: '已导出 Markdown 纪要',
                message: `${exportTargetSession.id}-transcript.md 已下载。`,
              });
            } else {
              const json = JSON.stringify(
                {
                  session: exportTargetSession,
                  messages: messagesToExport,
                  runs: runsToExport,
                  tools: toolsToExport,
                },
                null,
                2
              );
              const blob = new Blob([json], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `${exportTargetSession.id}-telemetry.json`;
              a.click();
              URL.revokeObjectURL(url);
              setExportTargetSessionId(null);
              onToast({
                title: '已导出 JSON 数据',
                message: `${exportTargetSession.id}-telemetry.json 已下载。`,
              });
            }
          } catch (err) {
            onToast({
              title: '导出失败',
              message: err instanceof ApiError ? err.message : '无法导出会话纪要',
              variant: 'error',
            });
          } finally {
            setExportingFormat(null);
          }
        };

        return (
          <Modal
            open={Boolean(exportTargetSession)}
            onClose={() => {
              if (!exportingFormat) setExportTargetSessionId(null);
            }}
            title="导出会话与项目评估纪要"
            size="md"
            bodyClassName="p-5 space-y-4"
          >
            {exportTargetSession && (
              <>
                <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 px-3 py-2 text-[13px] text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                    {exportTargetSession.title}
                  </span>
                  <span className="shrink-0 text-[12px] text-slate-400">
                    {exportTargetSession.project}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={Boolean(exportingFormat)}
                    onClick={() => void handleExportTarget('md')}
                    className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-sky-400 hover:bg-sky-50/40 dark:hover:bg-sky-950/20 text-left transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <div className="text-[14px] font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                      {exportingFormat === 'md' && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-text" />
                      )}
                      <span>会话记录 (.md)</span>
                    </div>
                    <div className="text-[12px] text-slate-500 mt-1">
                      当前对话消息与工具摘要
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(exportingFormat)}
                    onClick={() => void handleExportTarget('json')}
                    className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-sky-400 hover:bg-sky-50/40 dark:hover:bg-sky-950/20 text-left transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <div className="text-[14px] font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                      {exportingFormat === 'json' && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-text" />
                      )}
                      <span>JSON Telemetry (.json)</span>
                    </div>
                    <div className="text-[12px] text-slate-500 mt-1">
                      完整结构化 Run 与工具记录
                    </div>
                  </button>
                  {exportTargetProject && canExportReport && (
                    <button
                      type="button"
                      disabled={Boolean(exportingFormat)}
                      onClick={() => void handleExportTarget('zip')}
                      className="sm:col-span-2 p-3.5 rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50/60 dark:bg-sky-950/30 hover:border-sky-400 text-left transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <div className="text-[14px] font-semibold text-brand-text dark:text-sky-300 flex items-center gap-1.5">
                        {exportingFormat === 'zip' && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        )}
                        <span>导出项目证据与产物归档 (.zip)</span>
                      </div>
                      <div className="text-[12px] text-slate-500 mt-1">
                        导出「{exportTargetProject.name}」的漏洞清单、证据与产物压缩包
                      </div>
                    </button>
                  )}
                </div>
              </>
            )}
          </Modal>
        );
      })()}
      {/* Project Report Quick-View & Export Modal (streamlined, jumps straight to Report Workbench) */}
      <Modal
        open={Boolean(selectedContextReport)}
        onClose={() => {
          setSelectedContextReport(null);
        }}
        title={selectedContextReport?.title || '项目报告速览'}
        size="xl"
        bodyClassName="p-5 space-y-4 max-h-[82vh] flex flex-col overflow-hidden"
      >
        {selectedContextReport && (() => {
          const activeVer = selectedContextReport.versions[0] || null;
          const openInWorkbench = () => {
            const targetUrl = projectReportPath(
              selectedContextReport.projectId,
              selectedContextReport.id,
            );
            setSelectedContextReport(null);
            navigate(targetUrl);
          };
          const handleQuickDownload = async (type: 'docx' | 'md' | 'pdf') => {
            if (!activeVer || contextReportExporting) return;
            setContextReportExporting(type);
            const fallback = `${selectedContextReport.title}.${type}`;
            try {
              await apiClient.download(
                `/api/v1/reports/${encodeURIComponent(selectedContextReport.id)}/versions/${encodeURIComponent(activeVer.id)}/file?type=${type}`,
                fallback
              );
              onToast({ title: '导出成功', message: `已下载 ${fallback}` });
            } catch (err) {
              onToast({
                title: '导出失败',
                message: err instanceof ApiError ? err.message : `暂无法导出 ${type.toUpperCase()}`,
                variant: 'error',
              });
            } finally {
              setContextReportExporting(null);
            }
          };
          return (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {selectedContextReport.templateTitle && (
                    <span className="rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200/70 dark:border-sky-800/70 px-2 py-0.5 text-[11.5px] font-medium text-brand-text dark:text-sky-300 truncate max-w-[220px]">
                      模板：{selectedContextReport.templateTitle}
                    </span>
                  )}
                  {activeVer && (
                    <span className="text-[12px] text-slate-400">
                      更新于 {formatRelativeTime(activeVer.createdAt)}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={openInWorkbench}
                    className="h-8 px-2.5 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>在报告工作台打开</span>
                  </button>
                  {(['docx', 'pdf', 'md'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      disabled={!activeVer?.markdownContent || contextReportExporting !== null}
                      onClick={() => void handleQuickDownload(fmt)}
                      className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {contextReportExporting === fmt
                          ? '导出中...'
                          : fmt === 'docx'
                            ? 'Word'
                            : fmt.toUpperCase()}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto pr-1">
                {activeVer?.markdownContent?.trim() ? (
                  <MarkdownRenderer
                    content={activeVer.markdownContent}
                    imagePresentation="document"
                  />
                ) : (
                  <div className="py-12 text-center space-y-3">
                    <div className="text-[13px] text-slate-400">
                      该报告尚无正文内容，请前往报告工作台通过 AI 对话生成。
                    </div>
                    <button
                      type="button"
                      onClick={openInWorkbench}
                      className="h-8 px-3 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>前往报告工作台</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          );
        })()}
      </Modal>

      {/* Lightweight Skill Preview Modal */}
      <Modal
        open={Boolean(selectedSkillPreview)}
        onClose={() => setSelectedSkillPreview(null)}
        title={selectedSkillPreview ? `技能 · ${selectedSkillPreview.name}` : '技能详情'}
        size="xl"
        bodyClassName="p-5 sm:p-6 space-y-4"
        footer={
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setSelectedSkillPreview(null)}
              className="h-8 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              关闭
            </button>
          </div>
        }
      >
        {selectedSkillPreview && (() => {
          const cfg = (selectedSkillPreview.config || {}) as Record<string, unknown>;
          const desc = typeof cfg.description === 'string' ? cfg.description : '';
          const instructions = typeof cfg.instructions === 'string' ? cfg.instructions : '';
          return (
            <div className="space-y-4">
              {desc && (
                <div className="rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-800/60 px-4 py-3 text-[13px] leading-relaxed text-slate-700 dark:text-slate-200">
                  {desc}
                </div>
              )}
              {instructions ? (
                <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-4 sm:p-5 max-h-[58vh] overflow-y-auto text-[13.5px] leading-relaxed">
                  <MarkdownRenderer content={instructions} />
                </div>
              ) : (
                <div className="py-8 text-center text-[13px] text-slate-400">
                  该技能暂无详细说明。
                </div>
              )}
            </div>
          );
        })()}
      </Modal>

      {/* Quote View / Edit Note Modal */}
      <Modal
        open={Boolean(quoteModal)}
        onClose={() => setQuoteModal(null)}
        title={quoteModal?.editable ? '引用内容与备注' : '引用详情'}
        size="lg"
        bodyClassName="p-5 sm:p-6 space-y-5"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setQuoteModal(null)}
              className="h-8 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {quoteModal?.editable ? '取消' : '关闭'}
            </button>
            {quoteModal?.editable && (
              <button
                type="button"
                onClick={() => {
                  promptInputRef.current?.updateQuoteNote(quoteModal.id, quoteModal.note);
                  setQuoteModal(null);
                }}
                className="h-8 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold cursor-pointer"
              >
                保存
              </button>
            )}
          </div>
        }
      >
        {quoteModal && (
          <div className="space-y-5">
            <div className="space-y-2">
              <div className="text-[12px] font-semibold text-slate-500 dark:text-slate-400">
                引用原文
              </div>
              <div className="rounded-xl border border-slate-200/90 dark:border-slate-700/80 border-l-3 border-l-sky-500/80 bg-slate-50/80 dark:bg-slate-800/50 px-4 py-3.5 text-[13.5px] leading-relaxed text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words max-h-[48vh] overflow-y-auto">
                {quoteModal.text}
              </div>
            </div>
            {quoteModal.editable ? (
              <div className="space-y-2">
                <label
                  htmlFor="quote-note-editor"
                  className="block text-[12px] font-semibold text-slate-500 dark:text-slate-400"
                >
                  备注
                </label>
                <textarea
                  id="quote-note-editor"
                  rows={3}
                  value={quoteModal.note}
                  onChange={(e) =>
                    setQuoteModal((prev) => (prev ? { ...prev, note: e.target.value } : null))
                  }
                  placeholder="输入补充说明或纠偏意图..."
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-brand resize-none"
                />
              </div>
            ) : quoteModal.note ? (
              <div className="space-y-2">
                <div className="text-[12px] font-semibold text-slate-500 dark:text-slate-400">
                  备注
                </div>
                <div className="rounded-xl border border-sky-200/80 dark:border-sky-800/70 bg-sky-50/60 dark:bg-sky-950/40 px-4 py-3 text-[13.5px] leading-relaxed text-slate-800 dark:text-sky-100 whitespace-pre-wrap break-words">
                  {quoteModal.note}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </Modal>

      {/* Image Lightbox Preview Modal */}
      {previewImage && (
        <div
          onClick={() => setPreviewImage(null)}
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-[2px] flex items-center justify-center p-6"
        >
          <button
            type="button"
            onClick={() => setPreviewImage(null)}
            aria-label="关闭大图预览"
            className="absolute top-5 right-5 w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={previewImage.url}
            alt={previewImage.filename}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] max-w-[90vw] rounded-xl shadow-2xl object-contain"
          />
        </div>
      )}
    </div>
  );
};
