import {
  ExecutionState,
  VulnerabilitySeverity,
  VulnerabilityStatus,
  ProjectFactEdgeItem,
  ProjectFactItem,
  ProjectVulnerabilityItem,
} from './sentinelforge.js';

export type BackendPermission =
  | 'projects:read'
  | 'projects:write'
  | 'runs:execute'
  | 'findings:write'
  | 'reports:export'
  | 'approvals:decide'
  | 'members:manage'
  | 'providers:manage'
  | 'platform:manage'
  | 'audit:read';

export const ALL_BACKEND_PERMISSIONS: BackendPermission[] = [
  'projects:read',
  'projects:write',
  'runs:execute',
  'findings:write',
  'reports:export',
  'approvals:decide',
  'members:manage',
  'providers:manage',
  'platform:manage',
  'audit:read',
];

export const PERMISSION_LABELS: Record<
  BackendPermission,
  { title: string; description: string }
> = {
  'projects:read': {
    title: '项目与知识查看',
    description: '读取已授权项目列表、对话记录、事实图谱与漏洞列表',
  },
  'projects:write': {
    title: '项目与成员维护',
    description: '创建或修改项目配置、靶标范围、归档状态及项目成员授权',
  },
  'runs:execute': {
    title: '会话与任务执行',
    description: '创建会话、上传附件、发起并控制 Agent 安全探测任务',
  },
  'findings:write': {
    title: '事实与漏洞编辑',
    description: '创建、更新或删除项目事实节点、关系连边及漏洞发现',
  },
  'reports:export': {
    title: '报告与证据导出',
    description: '导出 Markdown / JSON 安全报告与 ZIP 完整证据归档包',
  },
  'approvals:decide': {
    title: '高危工具调用审批',
    description: '审批或拒绝绑定具体参数和项目范围的敏感工具调用',
  },
  'members:manage': {
    title: '成员与角色治理',
    description: '创建成员、分配角色、停用账号、重置密码及吊销会话',
  },
  'providers:manage': {
    title: '模型服务商配置',
    description: '维护 LLM 渠道密钥、测试连通性及配置模型定价',
  },
  'platform:manage': {
    title: '能力与运行参数管理',
    description: '配置运行参数、MCP、Skills、Agent、工具及触发存储清理',
  },
  'audit:read': {
    title: '审计日志查阅与导出',
    description: '查阅安全操作审计记录与导出审计日志报表',
  },
};

export interface CurrentIdentity {
  user: {
    id: string;
    name: string;
    email: string;
    banned: boolean;
    roleId: string;
    permissions: BackendPermission[];
  };
  workspace: {
    id: string;
    name: string;
    createdAt?: string;
  };
  impersonation?: {
    active: boolean;
    actorId: string;
    actorName: string;
    actorEmail?: string;
  } | null;
}

export function hasPermission(
  identity: CurrentIdentity | null | undefined,
  permission: BackendPermission
): boolean {
  if (!identity?.user?.permissions) return false;
  return identity.user.permissions.includes(permission);
}

export interface ApiSetupStatus {
  initialized: boolean;
}

export interface ApiPlatformHealth {
  api: { status: string };
  database: { status: string };
  runtime: {
    status: string;
    service?: string;
    bootId?: string;
    instanceId?: string;
    active?: boolean;
    storageBytes?: number;
  };
  executionMode: 'host';
}

export interface ApiStats {
  canViewAllUsers?: boolean;
  scope?: 'workspace' | 'me';
  projects: number;
  findings: number;
  facts: number;
  sessions: number;
  activeRuns: number;
  recentRuns: Array<
    ApiRun & {
      title?: string;
      userId?: string | null;
      userName?: string | null;
    }
  >;
  providers: {
    id: string;
    name: string;
    enabled: boolean;
    lastCheckOk: boolean | null;
    latencyMs: number | null;
  }[];
  severity: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
  };
}

export type ProjectVisibility = 'workspace' | 'shared' | 'private';

export interface ApiMemberDirectoryItem {
  id: string;
  name: string;
  email: string;
  roleId: string;
}

export interface ApiProject {
  id: string;
  name: string;
  endpoint: string;
  allowedTargets?: string[];
  visibility?: ProjectVisibility;
  memberIds?: string[];
  goal?: string;
  constraints?: string;
  remark: string;
  createdBy: string;
  archived: boolean;
  findingsCount?: number;
  highCritFindingsCount?: number;
  factsCount?: number;
  sessionsCount?: number;
  createdAt: string;
  updatedAt: string;
}

export type ApiRunContextReference = import('@sentinelforge/contracts').RunContextReference;
export type ApiProjectMentionItem = import('@sentinelforge/contracts').ProjectMentionItem;

export interface ApiRun {
  id: string;
  conversationId?: string;
  status: ExecutionState;
  content: string;
  output?: string | null;
  error?: string | null;
  taskProgress?: ApiTaskProgress | null;
  modelId?: string | null;
  providerId?: string | null;
  agentId?: string | null;
  skillIds?: string[];
  attachmentIds?: string[];
  references?: ApiRunContextReference[];
  approvalPolicy?: 'confirm' | 'smart' | 'full' | 'auto' | 'readonly';
  thinkingLevel?: import('@sentinelforge/contracts').ThinkingLevel;
  workerThinkingLevel?: import('@sentinelforge/contracts').ThinkingLevel;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    input?: number;
    output?: number;
    cacheRead?: number;
  } | null;
  retryOf?: string | null;
  createdAt: string;
  completedAt?: string | null;
  updatedAt: string;
}

export interface ApiSession {
  id: string;
  title: string;
  projectId: string | null;
  contextEntityType?: 'finding' | 'fact' | 'report' | null;
  contextEntityId?: string | null;
  createdBy: string;
  pinned: boolean;
  archived: boolean;
  approvalPolicy?: 'confirm' | 'smart' | 'full';
  createdAt: string;
  updatedAt: string;
  latestRun?: ApiRun | null;
}

export interface ApiMessage {
  id: string;
  conversationId?: string;
  runId?: string | null;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  reasoning?: string | null;
  toolName?: string | null;
  toolCallId?: string | null;
  usage?: Record<string, unknown> | null;
  attachments?: ApiAttachment[];
  createdAt: string;
}

export type ApiTaskProgress = import('@sentinelforge/contracts').TaskProgress;
export type ApiTaskProgressStep = import('@sentinelforge/contracts').TaskProgressStep;

export interface ApiSessionContextUsage {
  contextWindow: number;
  totalTokens: number;
  systemTokens: number;
  toolsTokens: number;
  messagesTokens: number;
  chatTokens?: number;
  toolOutputTokens?: number;
  cacheReadTokens?: number;
  cacheHitRate?: number | null;
  prunedCount?: number;
  compactedCount?: number;
  turnsCount?: number;
  stepsCount?: number;
  toolCallsCount?: number;
  totalDurationMs?: number;
  cumulativeInputTokens?: number;
  cumulativeCacheReadTokens?: number;
  cumulativeOutputTokens?: number;
  cumulativeReasoningTokens?: number;
  percent: number;
  exact: boolean;
}

export interface ApiSessionSnapshot {
  messages: ApiMessage[];
  runs: ApiRun[];
  taskProgress?: ApiTaskProgress | null;
  contextUsage?: ApiSessionContextUsage | null;
  cursor: number;
  hasMoreRuns?: boolean;
  totalRuns?: number;
  oldestRunId?: string | null;
}

export interface ApiAttachment {
  id: string;
  conversationId: string;
  filename: string;
  contentType: string;
  size: number;
  sha256?: string;
  createdBy: string;
  createdAt: string;
  runId: string | null;
  toolCallId: string | null;
}

export interface ApiProjectFile {
  id: string;
  projectId: string;
  filename: string;
  contentType: string;
  size: number;
  sha256?: string;
  note?: string;
  createdBy: string;
  createdAt: string;
}

export interface ApiReportTemplateStructure {
  headings?: Array<{ level: number; text: string; style: string }>;
  tables?: Array<{ index: number; rows: number; cols: number; headers: string[] }>;
  paragraphCount?: number;
  placeholders?: string[];
  styles?: string[];
  error?: string;
  word?: ApiReportWordStructure;
}

export interface ApiReportWordStructure {
  boundaries: Array<{ index: number; label: string; kind: 'heading' | 'marker' }>;
  fields: Array<{ name: string; part: 'body' | 'header' | 'footer'; block?: number }>;
  blockCount: number;
}

export type ApiWordFieldSource = 'projectName' | 'reportTitle' | 'reportDate' | 'reportVersion' | 'custom';
export interface ApiWordLayout {
  start: number;
  end: number | null;
  fields: Record<string, ApiWordFieldSource>;
}

export type ApiTemplateOptimization =
  | { status: 'idle' | 'running' | 'stale' }
  | { status: 'failed'; error: string }
  | { status: 'ready'; runId: string; revision: string; suggestion: { layout: ApiWordLayout | null; markdownSpec: string; summary: string } };

export interface ApiReportExportRules {
  fontFamily?: string;
  headingColor?: string;
  tableHeaderBg?: string;
  pageHeader?: string;
  pageFooter?: string;
}

export interface ApiReportTemplate {
  id: string;
  title: string;
  description: string;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  storageKey: string;
  structureSummary: ApiReportTemplateStructure;
  markdownSpec: string;
  exportRules: ApiReportExportRules;
  aiOptimized?: boolean;
  wordLayout: ApiWordLayout | null;
  optimizationRunId?: string | null;
  optimizationError?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApiReportTemplateReview {
  id: string;
  templateId: string;
  kind: 'comment' | 'revision';
  status: 'open' | 'resolved' | 'dismissed';
  authorType: 'ai' | 'user';
  conversationId: string | null;
  summary: string;
  content: string;
  previousSpec: string | null;
  nextSpec: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApiReportVersion {
  id: string;
  reportId: string;
  versionNumber: number;
  source: 'ai' | 'manual';
  changeSummary: string;
  docxStorageKey: string | null;
  pdfStorageKey: string | null;
  markdownContent: string;
  wordSnapshot?: { layout: ApiWordLayout | null; values: Record<string, string>; fieldValues?: Record<string, string> } | null;
  createdBy: string;
  createdAt: string;
}

export interface ApiProjectReport {
  id: string;
  projectId: string;
  templateId: string | null;
  conversationId: string;
  title: string;
  currentVersion: number;
  archived?: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  projectName?: string;
  templateTitle?: string | null;
}

export interface ApiReportSyncDiff {
  hasUpdates: boolean;
  totalChanges: number;
  baselineCapturedAt: string | null;
  addedFindings: Array<{ id: string; title: string; severity: string; status: string }>;
  updatedFindings: Array<{
    id: string;
    title: string;
    severity: string;
    status: string;
    prevStatus?: string;
    prevSeverity?: string;
  }>;
  removedFindingsCount: number;
  addedFacts: Array<{ factKey: string; nodeKind: string; state: string; summary: string }>;
  updatedFacts: Array<{
    factKey: string;
    nodeKind: string;
    state: string;
    prevState?: string;
    summary: string;
  }>;
  edgesDelta: number;
  addedImages: Array<{ id: string; filename: string; note: string; previewUrl: string }>;
}

export interface ApiProjectReportDetail extends ApiProjectReport {
  template: ApiReportTemplate | null;
  versions: ApiReportVersion[];
  syncDiff?: ApiReportSyncDiff;
}

export interface ApiCorePromptBaseline {
  id: string;
  version: string;
  digest: string;
  systemPrompt: string;
  anchorPrompt: string;
}

export interface ApiHostCliItem {
  name: string;
  label: string;
  category: 'runtime' | 'recon' | 'web' | 'api' | 'code' | 'report' | 'mobile' | 'utility';
  description: string;
  usageHint: string;
  installed: boolean;
  path: string | null;
  version: string | null;
}

export interface ApiHostCliResponse {
  runtimeReachable: boolean;
  installedCount: number;
  totalCount: number;
  data: ApiHostCliItem[];
}

export interface ApiApprovalDecision {
  userId: string;
  userName?: string;
  decision: 'approve' | 'reject';
  reason?: string;
  createdAt: string;
}

export interface ApiApproval {
  id: string;
  runId: string;
  toolCallId?: string | null;
  digest?: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  expiresAt?: string | null;
  requiredSignatures: number;
  toolName: string;
  arguments: Record<string, unknown>;
  sessionId: string;
  sessionTitle?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  requesterId?: string | null;
  requesterName?: string | null;
  approvalPolicy?: 'confirm' | 'smart' | 'full' | 'auto' | 'readonly';
  riskLevel?: 'low' | 'high' | null;
  riskReasons?: string[];
  decisions: ApiApprovalDecision[];
}

export interface ApiRunToolRecord {
  id: string;
  runId: string;
  name?: string;
  toolName?: string;
  callId?: string;
  status: string;
  arguments?: Record<string, unknown>;
  riskAssessment?: {
    level: 'low' | 'high';
    reasons: string[];
    policy: string;
    requiresApproval: boolean;
    classifiedAt: string;
  } | null;
  output?: unknown;
  result?: unknown;
  hasOutput?: boolean;
  argumentsTruncated?: boolean;
  detailLoaded?: boolean;
  error?: string | null;
  durationMs?: number | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ApiProviderModel {
  id: string;
  alias: string;
  tokens: number;
  isDefault: boolean;
  enabled?: boolean;
  desc: string;
  reasoningMode?: import('@sentinelforge/contracts').ModelReasoningMode;
  thinkingFormat?: import('@sentinelforge/contracts').ModelThinkingFormat;
}

export interface ApiProvider {
  id: string;
  name: string;
  protocol: 'openai' | 'anthropic' | 'azure';
  baseUrl: string;
  apiVersion?: string;
  isDefault: boolean;
  enabled: boolean;
  models: ApiProviderModel[];
  customHeaders?: Array<{ name: string; value: string }>;
  lastCheckedAt?: string | null;
  lastCheckOk?: boolean | null;
  lastCheckMessage?: string | null;
  latencyMs?: number | null;
  hasKey: boolean;
  keyMasked: string;
}

export type ApiResourceKind = 'tools' | 'mcp' | 'skills' | 'agents';

export interface ApiToolManagement {
  source: 'system' | 'mcp' | 'custom';
  definitionEditable: boolean;
  enabledEditable: boolean;
  deletable: boolean;
}

export interface ApiMcpRuntimeStatus {
  state: 'connected' | 'connecting' | 'idle';
  transport?: 'stdio' | 'http' | 'sse';
  connectedAt?: string;
  lastUsedAt?: string;
  lastPingAt?: string;
}

export interface ApiResource {
  id: string;
  kind: ApiResourceKind;
  name: string;
  enabled: boolean;
  config: Record<string, unknown>;
  availability?: { available: boolean; dependency?: string | null; path?: string | null; status: string };
  management?: ApiToolManagement;
  runtime?: ApiMcpRuntimeStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ApiRuntimeCapability {
  id: string;
  name: string;
  title: string;
  category: 'filesystem' | 'shell' | 'runtime';
  description: string;
  source: 'pi-durable';
  status: 'available' | 'not_installed' | 'unavailable';
  executionMode?: 'host';
  dependency?: string | null;
  version?: string | null;
  path?: string | null;
  installed: boolean;
  enabled: boolean;
  editable: boolean;
  executable: boolean;
}

export interface ApiMainAgentCapabilities {
  toolAccess?: 'all_enabled' | string;
  skillAccess?: 'all_enabled' | string;
  subAgentInvocationEnabled?: boolean;
}

export interface ApiMainAgentResponse {
  agent?: ApiResource | null;
  capabilities?: ApiMainAgentCapabilities;
  id?: string;
  agentId?: string;
  data?: {
    agent?: ApiResource | null;
    capabilities?: ApiMainAgentCapabilities;
    id?: string;
    agentId?: string;
  };
}

export interface ApiUsage {
  canViewAllUsers?: boolean;
  granularity?: 'hour' | 'day';
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  daily: {
    date: string;
    input: number;
    output: number;
    cacheRead: number;
  }[];
  models: {
    providerId: string;
    providerName?: string | null;
    modelId: string;
    input: number;
    output: number;
    cacheRead: number;
    runs: number;
    latencyMs?: number | null;
  }[];
  filters?: {
    users: {
      id: string;
      name: string;
      email: string;
    }[];
    projects: {
      id: string;
      name: string;
    }[];
  };
  details: {
    id?: string;
    runId?: string;
    sessionId?: string;
    sessionTitle?: string | null;
    projectId?: string | null;
    projectName?: string | null;
    userId?: string | null;
    userName?: string | null;
    userEmail?: string | null;
    agentId?: string | null;
    agentName?: string | null;
    modelId: string;
    providerId: string;
    providerName?: string | null;
    input: number;
    output: number;
    cacheRead: number;
    status?: string;
    createdAt?: string;
  }[];
}

export type ApiRuntimeSettings = import('@sentinelforge/contracts').RuntimeSettings & {
  webSearchKeyStatus?: {
    tavily: boolean;
    brave: boolean;
    deepseek: boolean;
  };
};

export interface ApiAgentCapabilityItem {
  resourceKind: 'tool' | 'skill' | 'mcp';
  resourceId: string;
  subToolName: string;
  enabled: boolean;
  deferred: boolean;
  gateSkillId: string | null;
}

export interface ApiCapabilityUsageItem {
  kind: string;
  capabilityKey: string;
  count: number;
  lastUsedAt: string | null;
}

export interface ApiAgentCapabilitiesResponse {
  agentId: string;
  items: ApiAgentCapabilityItem[];
  usage: ApiCapabilityUsageItem[];
}

export interface ApiProjectGoal {
  id: string;
  projectId: string;
  title: string;
  vulnClass: string;
  status: 'open' | 'met' | 'abandoned';
  priority: number;
  linkedFindingIds: string[];
  sourceConversationId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiProjectConstraint {
  id: string;
  projectId: string;
  kind: 'allow' | 'deny';
  text: string;
  origin: 'manual' | 'agent';
  createdAt: string;
  updatedAt: string;
}

export interface ApiProjectTemplate {
  id: string;
  name: string;
  description: string;
  defaultProjectName: string;
  goal: string;
  constraints: string;
  remark: string;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiProjectOverview {
  projectId: string;
  goal?: string;
  constraintsText?: string;
  remark?: string;
  scopeTargets: string[];
  goals: {
    total: number;
    open: number;
    met: number;
    abandoned: number;
    items: ApiProjectGoal[];
  };
  constraints: ApiProjectConstraint[];
  coverage: {
    totalAssets: number;
    testedAssets: number;
    pct: number | null;
    explorationFacts: number;
    ruledOut: number;
  };
  findings: {
    total: number;
    unresolvedHighCritical?: number;
    fixedCount?: number;
    confirmedCount?: number;
    bySeverity: {
      critical: number;
      high: number;
      medium: number;
      low: number;
      info: number;
    };
  };
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheHitRate: number | null;
    totalRuns: number;
    activeRuns: number;
    conversationsCount: number;
  };
}

export interface ApiProjectBroadcastItem {
  id: string;
  kind: 'goal' | 'intent' | 'fact' | 'finding' | 'hint' | 'digest' | 'constraint' | 'asset';
  nodeKey?: string;
  state: string;
  title: string;
  summary: string;
  detail?: string;
  badge: string;
  timestamp: string;
}

export interface ApiStorageConversationSummary {
  id: string;
  title: string;
  artifactCount: number;
  bytes: number;
  updatedAt?: string;
}

export interface ApiStorageProject {
  id: string;
  name: string;
  createdAt?: string;
  conversationCount?: number;
  conversations?: ApiStorageConversationSummary[];
  endpoint?: string;
  bytes: number;
  artifactBytes?: number;
  artifactCount?: number;
  count?: number;
  runtimeBytes?: number;
  workspaceBytes?: number;
}

export interface ApiStorage {
  scope?: 'workspace' | 'me';
  capacityBytes: number;
  availableBytes: number;
  runtimeBytes: number;
  artifactBytes: number;
  workspaceBytes: number;
  standalone?: {
    conversationCount: number;
    userCount?: number;
    artifactCount: number;
    bytes: number;
  };
  projects: ApiStorageProject[];
}

export interface ApiAuditLog {
  id: string;
  timestamp?: string;
  createdAt?: string;
  actor?: string;
  actorId?: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
  userId?: string;
  action: string;
  resource?: string;
  resourceId?: string | null;
  target?: string;
  sourceIp?: string;
  ip?: string;
  status?: string;
  outcome?: string;
  details?: unknown;
}

export interface ApiMember {
  id: string;
  name: string;
  email: string;
  roleId: string;
  banned: boolean;
  createdAt?: string;
  updatedAt?: string;
  lastActiveAt?: string | null;
  twoFactorEnabled?: boolean;
}

export interface ApiRole {
  id: string;
  name: string;
  description: string;
  permissions: BackendPermission[];
  requiresDualSign: boolean;
  system?: boolean;
}

export interface ApiKnowledgeSummary {
  factCount: number;
  findingCounts: Array<{ severity: VulnerabilitySeverity; status: VulnerabilityStatus; count: number }>;
  projectCounts: Array<{ projectId: string; factCount: number; findingCount: number; unresolvedHigh: number }>;
}

export interface ApiKnowledgeResponse {
  summary?: ApiKnowledgeSummary;
  facts: ProjectFactItem[];
  edges: ProjectFactEdgeItem[];
  findings: ProjectVulnerabilityItem[];
}

export interface ApiSideQuestionAttachment {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  kind: 'image' | 'text' | 'binary';
}

export interface ApiSideQuestionContextMeta {
  scopeKey: string;
  scopeType: 'conv' | 'finding' | 'fact' | 'template' | 'report' | 'approval' | 'other';
  entityId: string;
  badge: string;
  title: string;
  subtitle?: string;
  severity?: string;
  status?: string;
  factKey?: string;
  projectName?: string;
  totalMessages?: number;
  windowMessages?: number;
  recentToolCalls?: number;
  includedSections: string[];
  toolMode: 'none' | 'readonly_db' | 'readonly_files';
  maxSteps: number;
  availableTools: string[];
}

export interface ApiSideTemplateDraft {
  templateId: string;
  summary: string;
  markdownSpec?: string;
  layout?: ApiWordLayout | null;
  hasLayoutChange?: boolean;
  fieldCount?: number;
  appliedAt?: string;
}

export interface ApiSideReportDraft {
  reportId: string;
  summary: string;
  markdownContent: string;
  mode: 'full' | 'patch';
  changedHeading?: string;
  autoApplied?: boolean;
  appliedAt?: string;
}

export interface ApiSideQuestionThread {
  sessionKey: string;
  scopeKey: string;
  threadId: string | null;
  title: string;
  messageCount: number;
  lastPreview: string;
  createdAt: string;
  updatedAt: string;
}

export type ApiSideTimelineEntry =
  | { kind: 'thought'; id: string; text: string; durationMs?: number }
  | { kind: 'narration'; id: string; text: string }
  | {
      kind: 'tool';
      id: string;
      name: string;
      status: 'running' | 'success' | 'failed';
      durationMs?: number;
    };

export interface ApiSideQuestionItem {
  id: string;
  sessionKey: string;
  question: string;
  answer: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  error?: string | null;
  attachments?: ApiSideQuestionAttachment[];
  modelMeta?: Record<string, unknown> & {
    attachments?: ApiSideQuestionAttachment[];
    templateDraft?: ApiSideTemplateDraft;
    reportDraft?: ApiSideReportDraft;
    reportFieldsUpdated?: boolean;
    reasoning?: string;
    reasoningDurationMs?: number;
    durationMs?: number;
    timeline?: ApiSideTimelineEntry[];
    aborted?: boolean;
  };
  usage?: Record<string, unknown> & {
    steps?: number;
    toolsUsed?: Array<{ name: string; ok: boolean }>;
  };
  createdAt: string;
  updatedAt: string;
}

export interface ApiFindingRetest {
  id: string;
  findingId: string;
  conversationId?: string | null;
  verdict: 'pending' | 'reproduced' | 'fixed' | 'inconclusive';
  notes: string;
  evidence: string;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiFindingCaseMember {
  caseId: string;
  findingId: string;
  title?: string;
  severity?: string;
  status?: string;
  target?: string;
  addedAt: string;
}

export interface ApiFindingCase {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  rootCause: string;
  status: 'open' | 'resolved' | 'ignored';
  members: ApiFindingCaseMember[];
  createdAt: string;
  updatedAt: string;
}

export interface ApiFindingCaseSuggestion {
  title: string;
  reason: string;
  findingIds: string[];
}

export interface ApiFindingLineage {
  findingId: string;
  rootNodeId: string | null;
  nodes: ProjectFactItem[];
  edges: ProjectFactEdgeItem[];
}

export interface ApiProjectIntelligenceItem {
  id: string;
  projectId: string;
  nodeId?: string | null;
  kind: 'credential' | 'sensitive_data' | 'lead';
  title: string;
  content: string;
  evidence: string;
  confidence: 'observed' | 'inferred';
  assetKeys: string[];
  fingerprint: string;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiOrchestrationValidationIssue {
  level: 'error' | 'warning';
  code: string;
  path: string;
  message: string;
}

export interface ApiOrchestrationValidationResult {
  valid: boolean;
  errors: ApiOrchestrationValidationIssue[];
  warnings: ApiOrchestrationValidationIssue[];
  issues: ApiOrchestrationValidationIssue[];
  summary: {
    orchestratorId: string;
    subAgentCount: number;
    edgeCount: number;
    stageCount: number;
  };
}

export interface ApiOrchestrationSubAgentSpec {
  agentId: string;
  name: string;
  description: string;
  workerPreset: 'recon' | 'verify' | 'report';
  instructions: string;
  useCorePrompt: boolean;
  enableWebSearch: boolean;
  thinkingLevel?: 'off' | 'low' | 'medium' | 'high' | null;
  maxSteps?: number | null;
  timeoutSec?: number | null;
  enabled: boolean;
  allowedSkillIds?: string[];
  allowedToolNames?: string[];
  deniedToolNames?: string[];
  allowedMcpServerIds?: string[];
  deferredMcpServerIds?: string[];
}

export interface ApiOrchestrationBlueprint {
  schemaVersion: 1;
  id: string;
  name: string;
  description: string;
  scenario: 'web-pentest' | 'code-audit' | 'vuln-retest' | 'custom';
  orchestrator: {
    agentId: string;
    name: string;
    description: string;
    instructions: string;
    useCorePrompt: boolean;
    maxParallelWorkers: number;
    enableWebSearch: boolean;
    subAgentAccessMode: 'all' | 'selected';
    allowedSubAgentIds: string[];
    allowedSkillIds?: string[];
    allowedToolNames?: string[];
    deniedToolNames?: string[];
    allowedMcpServerIds?: string[];
  };
  subAgents: ApiOrchestrationSubAgentSpec[];
  delegationEdges: Array<{
    fromAgentId: string;
    toAgentId: string;
    mode: 'delegate' | 'handoff';
    maxSteps?: number | null;
    timeoutSec?: number | null;
    note: string;
  }>;
  stages: Array<{
    id: string;
    name: string;
    description: string;
    allowedSubAgentIds: string[];
    exitCriteria: string;
    requireApproval: boolean;
  }>;
}

export interface ApiOrchestrationListItem {
  source: 'builtin' | 'saved';
  blueprint: ApiOrchestrationBlueprint;
  validation: ApiOrchestrationValidationResult;
}

export const EXECUTION_STATE_LABELS: Record<ExecutionState, string> = {
  queued: '排队中',
  running: '运行中',
  awaiting_approval: '待人工审批',
  pausing: '暂停处理中',
  paused: '已暂停',
  cancelling: '取消中',
  cancelled: '已取消',
  failed: '已失败',
  success: '已完成',
};

export function formatLocalDateTime(iso?: string | null): string {
  if (!iso) return '未知时间';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '未知时间';
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}`;
}

export function auditActorLabel(log: ApiAuditLog): string {
  return log.actorName || log.actorEmail || log.actor || log.actorId || log.userId || '系统 / 未记录主体';
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return '未知时间';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  if (diffSec < 86400 * 7) return `${mm}-${dd} ${hh}:${min}`;
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function formatShortTime(iso?: string | null): string {
  if (!iso) return '--:--';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
