import type { ApiRun } from './api.js';

export type PrimaryNavRoute =
  | 'dashboard'
  | 'dialogue'
  | 'projects'
  | 'tools'
  | 'mcp'
  | 'skills'
  | 'agents'
  | 'report-templates'
  | 'settings-providers'
  | 'settings-permissions'
  | 'settings-storage'
  | 'settings-usage'
  | 'settings-runtime'
  | 'settings-project-templates'
  | 'settings-audit'
  | 'settings-debug'
  | 'settings-archived-sessions';

export type ExecutionState =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'pausing'
  | 'paused'
  | 'cancelling'
  | 'cancelled'
  | 'failed'
  | 'success';

export interface SessionItem {
  id: string;
  title: string;
  subtitle: string;
  project: string;
  projectId?: string | null;
  group: 'pinned' | 'project' | 'standalone';
  status: ExecutionState;
  statusLabel: string;
  timeLabel: string;
  unread?: boolean;
  pinned?: boolean;
  prompt?: string;
  attachment?: string;
  model?: string;
  agent?: string;
  vulnCount?: number;
  archived?: boolean;
  approvalPolicy?: 'confirm' | 'smart' | 'full';
  createdAt?: string;
  updatedAt?: string;
  latestRun?: ApiRun | null;
}

export type ProjectVisibility = 'workspace' | 'shared' | 'private';

export interface ProjectRecord {
  id: string;
  name: string;
  endpoint: string;
  allowedTargets?: string[];
  visibility?: ProjectVisibility;
  memberIds?: string[];
  goal?: string;
  constraints?: string;
  remark?: string;
  updatedText: string;
  archived: boolean;
  findingsCount?: number;
  highCritFindingsCount?: number;
  factsCount?: number;
  sessionsCount?: number;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type FactCategory =
  | 'target'
  | 'auth'
  | 'infra'
  | 'business'
  | 'finding'
  | 'chain'
  | 'exploit'
  | 'poc'
  | 'note';

export type FactConfidence = 'tentative' | 'confirmed';
export type FactStatus = 'active' | 'deprecated';

export type FactEdgeType =
  | 'discovered_on'
  | 'depends_on'
  | 'supports'
  | 'leads_to'
  | 'verifies'
  | 'contradicts'
  | 'spawns'
  | 'derived_from'
  | 'yields'
  | 'proves'
  | 'covers';

export type FactNodeKind =
  | 'begin'
  | 'goal'
  | 'intent'
  | 'fact'
  | 'finding'
  | 'hint'
  | 'digest';

export type FactGraphLayer = 'asset' | 'exploration';
export type FactExplorationState =
  | 'unexplored'
  | 'testing'
  | 'confirmed'
  | 'ruled_out'
  | 'blocked';

export interface ProjectFactItem {
  id: string;
  project_id: string;
  fact_key: string;
  category: FactCategory;
  summary: string;
  body: string;
  confidence: FactConfidence;
  status: FactStatus;
  graph_layer?: FactGraphLayer;
  exploration_state?: FactExplorationState;
  node_kind?: FactNodeKind;
  content_version?: number;
  cold_since_round?: number | null;
  attributes?: Record<string, unknown>;
  pinned: boolean;
  related_vulnerability_id?: string | null;
  source_conversation_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectFactEdgeItem {
  id: string;
  project_id: string;
  source_fact_key: string;
  target_fact_key: string;
  edge_type: FactEdgeType;
  description?: string;
  created_at: string;
}

export type VulnerabilitySeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type VulnerabilityStatus =
  | 'open'
  | 'pending'
  | 'in_progress'
  | 'confirmed'
  | 'resolved'
  | 'fixed'
  | 'false_positive'
  | 'ignored'
  | 'duplicate'
  | 'risk_accepted';

export interface ProjectVulnerabilityItem {
  id: string;
  project_id: string;
  conversation_id?: string | null;
  run_id?: string | null;
  title: string;
  description: string;
  severity: VulnerabilitySeverity;
  status: VulnerabilityStatus;
  type: string;
  target: string;
  preconditions?: string | null;
  reproduction_steps?: string | null;
  evidence?: string | null;
  impact?: string | null;
  recommendation?: string | null;
  retest_notes?: string | null;
  remark?: string | null;
  report_markdown?: string | null;
  report_conversation_id?: string | null;
  evidence_version?: number;
  report_evidence_version?: number;
  node_id?: string | null;
  conversation_tag?: string | null;
  task_tag?: string | null;
  created_at: string;
  updated_at: string;
}

export interface LlmModelConfig {
  id: string;
  alias: string;
  tokens: number;
  isDefault: boolean;
  enabled?: boolean;
  desc: string;
  reasoningMode?: 'auto' | 'multi' | 'toggle' | 'none';
  thinkingFormat?: 'auto' | 'openai' | 'deepseek' | 'qwen' | 'zai' | 'openrouter' | 'chat-template';
}

export interface LlmProviderConfig {
  id: string;
  name: string;
  protocol: 'openai' | 'anthropic' | 'azure';
  baseUrl: string;
  apiVersion?: string;
  key: string;
  keyMasked: string;
  hasKey?: boolean;
  isDefault: boolean;
  enabled: boolean;
  avatarText: string;
  avatarBg: string;
  rtt: string;
  lastCheckedAt?: string | null;
  lastCheckOk?: boolean | null;
  lastCheckMessage?: string | null;
  latencyMs?: number | null;
  models: LlmModelConfig[];
  customHeaders?: Array<{ name: string; value: string }>;
}

export interface RuntimeEngineConfig {
  maxLoops: number;
  inferenceTimeout: number;
  toolTimeout: number;
  maxConcurrentTasks: number;
  logLevel: 'DEBUG' | 'INFO' | 'WARN';
}

export interface GuardrailRule {
  id: string;
  title: string;
  tag: string;
  tagTone: 'critical' | 'interactive' | 'dlp';
  description: string;
  enabled: boolean;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  highlight?: string;
  sourceIp: string;
  status: '成功' | '已阻断' | '警告';
}

export interface MemberRecord {
  id: string;
  account: string;
  name: string;
  englishName: string;
  email: string;
  password: string;
  memberCode: string;
  avatarText: string;
  avatarBg: string;
  statusDot: 'online' | 'idle' | 'warning' | 'locked';
  roleId: string;
  roleLabel: string;
  roleColor: 'sky' | 'indigo' | 'rose' | 'slate';
  projectScope: string;
  projectTags: string;
  mfaLabel: string;
  mfaStatus: 'verified' | 'warning' | 'none' | 'revoked';
  lastActive: string;
  lastIp: string;
  suspended?: boolean;
  badgeTag?: string;
}

export interface RoleCapability {
  title: string;
  description: string;
  allowed: boolean;
}

export interface RoleDefinition {
  id: string;
  code: string;
  label: string;
  summary: string;
  requiresDualSign: boolean;
  capabilities: RoleCapability[];
}

export interface ToastMessage {
  id: string;
  title: string;
  message: string;
  variant?: 'success' | 'error' | 'info';
}
