import {
  boolean,
  check,
  index,
  integer,
  doublePrecision,
  bigserial,
  uniqueIndex,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const user = pgTable(
  'user',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    emailVerified: boolean('email_verified').notNull().default(false),
    image: text('image'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    role: text('role').default('user'),
    banned: boolean('banned').default(false),
    banReason: text('ban_reason'),
    banExpires: timestamp('ban_expires', { withTimezone: true }),
    twoFactorEnabled: boolean('two_factor_enabled').default(false),
  },
  (table) => [uniqueIndex('user_name_ci_unique').on(sql`lower(${table.name})`)],
);
export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    impersonatedBy: text('impersonated_by'),
  },
  (table) => [index('session_user_idx').on(table.userId)],
);
export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('account_user_idx').on(table.userId)],
);
export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
);
export const twoFactor = pgTable(
  'two_factor',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    verified: boolean('verified').default(false),
    failedVerificationCount: integer('failed_verification_count').default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (table) => [index('two_factor_user_idx').on(table.userId)],
);

export const apikey = pgTable(
  'apikey',
  {
    id: text('id').primaryKey(),
    configId: text('config_id').notNull().default('default'),
    name: text('name'),
    start: text('start'),
    prefix: text('prefix'),
    key: text('key').notNull().unique(),
    referenceId: text('reference_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    refillInterval: integer('refill_interval'),
    refillAmount: integer('refill_amount'),
    lastRefillAt: timestamp('last_refill_at', { withTimezone: true }),
    enabled: boolean('enabled').default(true),
    rateLimitEnabled: boolean('rate_limit_enabled').default(true),
    rateLimitTimeWindow: integer('rate_limit_time_window').default(60000),
    rateLimitMax: integer('rate_limit_max').default(120),
    requestCount: integer('request_count').default(0),
    remaining: integer('remaining'),
    lastRequest: timestamp('last_request', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    permissions: text('permissions'),
    metadata: text('metadata'),
  },
  (table) => [index('apikey_reference_idx').on(table.referenceId)],
);

export const roles = pgTable('roles', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  permissions: jsonb('permissions').$type<string[]>().notNull().default([]),
  requiresDualSign: boolean('requires_dual_sign').notNull().default(false),
  system: boolean('system').notNull().default(false),
});
export const members = pgTable('members', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  roleId: text('role_id')
    .notNull()
    .references(() => roles.id),
});
export const workspace = pgTable('workspace', {
  id: text('id').primaryKey().default('default'),
  name: text('name').notNull(),
  createdAt: createdAt(),
});
export const projects = pgTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  endpoint: text('endpoint').notNull().default(''),
  goal: text('goal').notNull().default(''),
  constraints: text('constraints').notNull().default(''),
  remark: text('remark').notNull().default(''),
  allowedTargets: jsonb('allowed_targets').$type<string[]>().notNull().default([]),
  visibility: text('visibility').$type<'workspace' | 'shared' | 'private'>().notNull().default('workspace'),
  archived: boolean('archived').notNull().default(false),
  explorationRound: integer('exploration_round').notNull().default(0),
  createdBy: text('created_by')
    .notNull()
    .references(() => user.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const projectTemplates = pgTable('project_templates', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  defaultProjectName: text('default_project_name').notNull().default(''),
  goal: text('goal').notNull().default(''),
  constraints: text('constraints').notNull().default(''),
  remark: text('remark').notNull().default(''),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
export const projectMembers = pgTable(
  'project_members',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.userId] })],
);
export const conversations = pgTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    projectId: text('project_id').references(() => projects.id),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    pinned: boolean('pinned').notNull().default(false),
    archived: boolean('archived').notNull().default(false),
    approvalPolicy: text('approval_policy').notNull().default('full'),
    segmentIndex: integer('segment_index').notNull().default(0),
    contextEntityType: text('context_entity_type').$type<'finding' | 'fact' | 'report' | null>(),
    contextEntityId: text('context_entity_id'),
    taskProgress: jsonb('task_progress').$type<{
      title: string;
      goal: string;
      updatedAt: string;
      steps: Array<{
        id: string;
        title: string;
        status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';
        summary?: string;
      }>;
    } | null>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check(
      'conversations_approval_policy_check',
      sql`${table.approvalPolicy} in ('confirm', 'smart', 'full')`,
    ),
  ],
);
export const messages = pgTable(
  'messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    runId: text('run_id'),
    role: text('role').notNull(),
    content: text('content').notNull(),
    reasoning: text('reasoning'),
    createdAt: createdAt(),
  },
  (table) => [
    index('message_conversation_idx').on(table.conversationId, table.createdAt),
    index('message_run_idx').on(table.runId),
  ],
);
export const providers = pgTable('providers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  protocol: text('protocol').notNull(),
  baseUrl: text('base_url').notNull(),
  apiVersion: text('api_version').notNull().default('2024-10-21'),
  encryptedKey: text('encrypted_key'),
  isDefault: boolean('is_default').notNull().default(false),
  enabled: boolean('enabled').notNull().default(true),
  models: jsonb('models')
    .$type<
      Array<{
        id: string;
        alias: string;
        tokens: number;
        isDefault: boolean;
        enabled?: boolean;
        desc: string;
        reasoningMode?: 'auto' | 'multi' | 'toggle' | 'none';
        thinkingFormat?: 'auto' | 'openai' | 'deepseek' | 'qwen' | 'zai' | 'openrouter' | 'chat-template';
      }>
    >()
    .notNull()
    .default([]),
  customHeaders: jsonb('custom_headers')
    .$type<Array<{ name: string; value: string }>>()
    .notNull()
    .default([]),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  lastCheckOk: boolean('last_check_ok'),
  lastCheckMessage: text('last_check_message'),
  latencyMs: integer('latency_ms'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
export const auditLogs = pgTable('audit_logs', {
  id: text('id').primaryKey(),
  actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  resourceId: text('resource_id'),
  sourceIp: text('source_ip').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
});

export const artifacts = pgTable(
  'artifacts',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    runId: text('run_id').references(() => runs.id),
    toolCallId: text('tool_call_id').references(() => toolCalls.id),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (table) => [index('artifact_conversation_idx').on(table.conversationId)],
);

export const projectFiles = pgTable(
  'project_files',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    note: text('note').notNull().default(''),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (table) => [index('project_file_project_idx').on(table.projectId)],
);

export const resources = pgTable(
  'resources',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    config: jsonb('config').$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('resource_kind_idx').on(table.kind),
    uniqueIndex('resource_kind_name_idx').on(table.kind, table.name),
  ],
);

export const settings = pgTable('settings', {
  id: text('id').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  updatedAt: updatedAt(),
});

export const runs = pgTable(
  'runs',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    requestId: text('request_id').notNull(),
    inputDigest: text('input_digest').notNull(),
    status: text('status').notNull().default('queued'),
    content: text('content').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    providerId: text('provider_id').notNull(),
    modelId: text('model_id').notNull(),
    agentId: text('agent_id'),
    retryOf: text('retry_of'),
    output: text('output').notNull().default(''),
    error: text('error'),
    taskProgress: jsonb('task_progress').$type<{
      title: string;
      goal: string;
      updatedAt: string;
      steps: Array<{
        id: string;
        title: string;
        status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';
        summary?: string;
      }>;
    } | null>(),
    usage: jsonb('usage').$type<Record<string, unknown>>().notNull().default({}),
    costUsd: doublePrecision('cost_usd'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('run_request_idx').on(table.createdBy, table.requestId),
    index('run_conversation_idx').on(table.conversationId, table.createdAt),
  ],
);

export const commands = pgTable('commands', {
  id: text('id').primaryKey(),
  runId: text('run_id')
    .notNull()
    .references(() => runs.id),
  action: text('action').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
});

export const runEvents = pgTable(
  'run_events',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    eventId: text('event_id').notNull().unique(),
    runId: text('run_id')
      .notNull()
      .references(() => runs.id),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id),
    type: text('type').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('events_conversation_seq_idx').on(table.conversationId, table.seq)],
);

export const toolCalls = pgTable(
  'tool_calls',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => runs.id),
    name: text('name').notNull(),
    arguments: jsonb('arguments').$type<Record<string, unknown>>().notNull(),
    digest: text('digest').notNull(),
    status: text('status').notNull().default('pending'),
    riskAssessment: jsonb('risk_assessment').$type<{
      level: 'low' | 'high';
      reasons: string[];
      policy: string;
      requiresApproval: boolean;
      classifiedAt: string;
    }>(),
    result: jsonb('result').$type<Record<string, unknown>>(),
    error: text('error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('tool_call_run_idx').on(table.runId, table.createdAt)],
);
export const approvals = pgTable('approvals', {
  id: text('id').primaryKey(),
  runId: text('run_id')
    .notNull()
    .references(() => runs.id),
  toolCallId: text('tool_call_id')
    .notNull()
    .unique()
    .references(() => toolCalls.id),
  requestedBy: text('requested_by')
    .notNull()
    .references(() => user.id),
  digest: text('digest').notNull(),
  requiredSignatures: integer('required_signatures').notNull().default(1),
  status: text('status').notNull().default('pending'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});
export const approvalDecisions = pgTable(
  'approval_decisions',
  {
    approvalId: text('approval_id')
      .notNull()
      .references(() => approvals.id),
    userId: text('user_id')
      .notNull()
      .references(() => user.id),
    decision: text('decision').notNull(),
    reason: text('reason').notNull().default(''),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.approvalId, table.userId] })],
);

export const projectFacts = pgTable(
  'project_facts',
  {
    id: text('id').primaryKey(),
    project_id: text('project_id')
      .notNull()
      .references(() => projects.id),
    fact_key: text('fact_key').notNull(),
    category: text('category').notNull(),
    summary: text('summary').notNull(),
    body: text('body').notNull().default(''),
    confidence: text('confidence').notNull().default('tentative'),
    status: text('status').notNull().default('active'),
    graph_layer: text('graph_layer')
      .$type<'asset' | 'exploration'>()
      .notNull()
      .default('exploration'),
    node_kind: text('node_kind')
      .$type<'begin' | 'goal' | 'intent' | 'fact' | 'finding' | 'hint' | 'digest'>()
      .notNull()
      .default('fact'),
    exploration_state: text('exploration_state')
      .$type<'unexplored' | 'testing' | 'confirmed' | 'ruled_out' | 'blocked'>()
      .notNull()
      .default('unexplored'),
    content_version: integer('content_version').notNull().default(0),
    cold_since_round: integer('cold_since_round'),
    attributes: jsonb('attributes').$type<Record<string, unknown>>().notNull().default({}),
    pinned: boolean('pinned').notNull().default(false),
    related_vulnerability_id: text('related_vulnerability_id'),
    source_conversation_id: text('source_conversation_id').references(() => conversations.id),
    created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('fact_project_key_idx').on(table.project_id, table.fact_key)],
);

export const factEdges = pgTable('fact_edges', {
  id: text('id').primaryKey(),
  project_id: text('project_id')
    .notNull()
    .references(() => projects.id),
  source_fact_key: text('source_fact_key').notNull(),
  target_fact_key: text('target_fact_key').notNull(),
  edge_type: text('edge_type').notNull(),
  description: text('description'),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const findings = pgTable('findings', {
  id: text('id').primaryKey(),
  project_id: text('project_id')
    .notNull()
    .references(() => projects.id),
  conversation_id: text('conversation_id').references(() => conversations.id),
  run_id: text('run_id').references(() => runs.id),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  severity: text('severity').notNull().default('info'),
  status: text('status').notNull().default('open'),
  type: text('type').notNull().default(''),
  target: text('target').notNull().default(''),
  preconditions: text('preconditions'),
  reproduction_steps: text('reproduction_steps'),
  evidence: text('evidence'),
  impact: text('impact'),
  recommendation: text('recommendation'),
  retest_notes: text('retest_notes'),
  remark: text('remark').notNull().default(''),
  report_markdown: text('report_markdown').notNull().default(''),
  report_conversation_id: text('report_conversation_id').references(() => conversations.id, {
    onDelete: 'set null',
  }),
  evidence_version: integer('evidence_version').notNull().default(0),
  report_evidence_version: integer('report_evidence_version').notNull().default(0),
  node_id: text('node_id'),
  conversation_tag: text('conversation_tag'),
  task_tag: text('task_tag'),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export interface ReportTemplateStructureSummary {
  headings?: Array<{ level: number; text: string; style: string }>;
  tables?: Array<{ index: number; rows: number; cols: number; headers: string[] }>;
  paragraphCount?: number;
  placeholders?: string[];
  styles?: string[];
  word?: {
    boundaries: Array<{ index: number; label: string; kind: 'heading' | 'marker' }>;
    fields: Array<{ name: string; part: 'body' | 'header' | 'footer'; block?: number }>;
    blockCount: number;
  };
  error?: string;
}

export interface ReportExportRules {
  fontFamily?: string;
  headingColor?: string;
  tableHeaderBg?: string;
  pageHeader?: string;
  pageFooter?: string;
}

export interface ReportWordLayout {
  start: number;
  end: number | null;
  fields: Record<string, 'projectName' | 'reportTitle' | 'reportDate' | 'reportVersion' | 'custom'>;
}

export interface ReportSourceBaseline {
  capturedAt: string;
  findings: Record<
    string,
    { title: string; severity: string; status: string; updatedAt: string }
  >;
  facts: Record<
    string,
    { nodeKind: string; state: string; summary: string; updatedAt: string }
  >;
  edgesCount: number;
  imageIds: string[];
}

export interface ReportWordSnapshot {
  storageKey: string | null;
  layout: ReportWordLayout | null;
  exportRules: ReportExportRules | null;
  values: Record<string, string>;
  fieldValues?: Record<string, string>;
  sourceBaseline?: ReportSourceBaseline;
  revision: string | null;
}

export const reportTemplates = pgTable('report_templates', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  filename: text('filename').notNull(),
  contentType: text('content_type')
    .notNull()
    .default('application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
  size: integer('size').notNull().default(0),
  sha256: text('sha256').notNull().default(''),
  storageKey: text('storage_key').notNull(),
  structureSummary: jsonb('structure_summary')
    .$type<ReportTemplateStructureSummary>()
    .notNull()
    .default({}),
  markdownSpec: text('markdown_spec').notNull().default(''),
  exportRules: jsonb('export_rules')
    .$type<ReportExportRules>()
    .notNull()
    .default({}),
  aiOptimized: boolean('ai_optimized').notNull().default(false),
  wordLayout: jsonb('word_layout').$type<ReportWordLayout>(),
  optimizationRunId: text('optimization_run_id').references(() => runs.id, { onDelete: 'set null' }),
  createdBy: text('created_by')
    .notNull()
    .references(() => user.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const reportTemplateReviews = pgTable(
  'report_template_reviews',
  {
    id: text('id').primaryKey(),
    templateId: text('template_id')
      .notNull()
      .references(() => reportTemplates.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'comment' | 'revision'>().notNull().default('comment'),
    status: text('status').$type<'open' | 'resolved' | 'dismissed'>().notNull().default('open'),
    authorType: text('author_type').$type<'ai' | 'user'>().notNull().default('ai'),
    conversationId: text('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    summary: text('summary').notNull().default(''),
    content: text('content').notNull().default(''),
    previousSpec: text('previous_spec'),
    nextSpec: text('next_spec'),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('report_template_reviews_tpl_idx').on(table.templateId, table.createdAt)],
);

export const projectReports = pgTable(
  'project_reports',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    templateId: text('template_id').references(() => reportTemplates.id, {
      onDelete: 'set null',
    }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    currentVersion: integer('current_version').notNull().default(0),
    archived: boolean('archived').notNull().default(false),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('project_reports_project_idx').on(table.projectId),
    index('project_reports_conversation_idx').on(table.conversationId),
  ],
);

export const reportVersions = pgTable(
  'report_versions',
  {
    id: text('id').primaryKey(),
    reportId: text('report_id')
      .notNull()
      .references(() => projectReports.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull(),
    source: text('source').$type<'ai' | 'manual'>().notNull().default('ai'),
    changeSummary: text('change_summary').notNull().default(''),
    docxStorageKey: text('docx_storage_key'),
    pdfStorageKey: text('pdf_storage_key'),
    markdownContent: text('markdown_content').notNull().default(''),
    wordSnapshot: jsonb('word_snapshot').$type<ReportWordSnapshot>(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (table) => [index('report_versions_report_idx').on(table.reportId, table.versionNumber)],
);

export const agentCapabilityVisibility = pgTable(
  'agent_capability_visibility',
  {
    id: text('id').primaryKey(),
    agentId: text('agent_id')
      .notNull()
      .references(() => resources.id, { onDelete: 'cascade' }),
    resourceKind: text('resource_kind').$type<'tool' | 'skill' | 'mcp'>().notNull(),
    resourceId: text('resource_id').notNull(),
    subToolName: text('sub_tool_name').notNull().default(''),
    enabled: boolean('enabled').notNull().default(true),
    deferred: boolean('deferred').notNull().default(false),
    gateSkillId: text('gate_skill_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('agent_cap_vis_unique_idx').on(
      table.agentId,
      table.resourceKind,
      table.resourceId,
      table.subToolName,
    ),
    index('agent_cap_vis_agent_idx').on(table.agentId, table.resourceKind),
  ],
);

export const capabilityUsageLogs = pgTable(
  'capability_usage_logs',
  {
    id: text('id').primaryKey(),
    kind: text('kind').$type<'tool' | 'skill' | 'mcp'>().notNull(),
    capabilityKey: text('capability_key').notNull(),
    agentId: text('agent_id'),
    projectId: text('project_id'),
    conversationId: text('conversation_id'),
    createdAt: createdAt(),
  },
  (table) => [
    index('cap_usage_kind_key_idx').on(table.kind, table.capabilityKey, table.createdAt),
    index('cap_usage_agent_idx').on(table.agentId, table.createdAt),
  ],
);

export const projectGoals = pgTable(
  'project_goals',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    vulnClass: text('vuln_class').notNull().default(''),
    status: text('status').$type<'open' | 'met' | 'abandoned'>().notNull().default('open'),
    priority: integer('priority').notNull().default(5),
    linkedFindingIds: jsonb('linked_finding_ids').$type<string[]>().notNull().default([]),
    sourceConversationId: text('source_conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('project_goals_project_idx').on(table.projectId, table.status, table.priority)],
);

export const projectConstraints = pgTable(
  'project_constraints',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'allow' | 'deny'>().notNull(),
    text: text('text').notNull(),
    origin: text('origin').$type<'manual' | 'agent'>().notNull().default('manual'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('project_constraints_project_idx').on(table.projectId, table.kind)],
);

export const sideQuestionSessions = pgTable('side_question_sessions', {
  sessionKey: text('session_key').primaryKey(),
  conversationId: text('conversation_id').references(() => conversations.id, {
    onDelete: 'cascade',
  }),
  runId: text('run_id'),
  version: integer('version').notNull().default(0),
  generation: integer('generation').notNull().default(0),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sideQuestionRequests = pgTable(
  'side_question_requests',
  {
    id: text('id').primaryKey(),
    ordinal: integer('ordinal').notNull().default(0),
    sessionKey: text('session_key')
      .notNull()
      .references(() => sideQuestionSessions.sessionKey, { onDelete: 'cascade' }),
    generation: integer('generation').notNull().default(0),
    clientRequestId: text('client_request_id'),
    question: text('question').notNull(),
    answer: text('answer').notNull().default(''),
    status: text('status')
      .$type<'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted'>()
      .notNull()
      .default('running'),
    error: text('error').notNull().default(''),
    modelMeta: jsonb('model_meta').$type<Record<string, unknown>>().notNull().default({}),
    usage: jsonb('usage').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('side_q_req_session_idx').on(table.sessionKey, table.generation, table.ordinal),
  ],
);

export const findingRetests = pgTable(
  'finding_retests',
  {
    id: text('id').primaryKey(),
    findingId: text('finding_id')
      .notNull()
      .references(() => findings.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    status: text('status')
      .$type<'pending' | 'running' | 'completed' | 'failed' | 'stopped'>()
      .notNull()
      .default('pending'),
    verdict: text('verdict')
      .$type<'' | 'reproduced' | 'fixed' | 'inconclusive'>()
      .notNull()
      .default(''),
    notes: text('notes').notNull().default(''),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull().default({}),
    summary: text('summary').notNull().default(''),
    evidence: text('evidence').notNull().default(''),
    error: text('error').notNull().default(''),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [index('finding_retests_finding_idx').on(table.findingId, table.createdAt)],
);

export const findingCases = pgTable(
  'finding_cases',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    reason: text('reason').notNull().default(''),
    severity: text('severity').notNull().default('medium'),
    reportMarkdown: text('report_markdown').notNull().default(''),
    version: integer('version').notNull().default(1),
    active: boolean('active').notNull().default(true),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('finding_cases_project_idx').on(table.projectId, table.active)],
);

export const findingCaseMembers = pgTable(
  'finding_case_members',
  {
    findingId: text('finding_id')
      .primaryKey()
      .references(() => findings.id, { onDelete: 'cascade' }),
    caseId: text('case_id')
      .notNull()
      .references(() => findingCases.id, { onDelete: 'cascade' }),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('finding_case_members_case_idx').on(table.caseId)],
);

export const findingCaseBlocks = pgTable(
  'finding_case_blocks',
  {
    leftId: text('left_id')
      .notNull()
      .references(() => findings.id, { onDelete: 'cascade' }),
    rightId: text('right_id')
      .notNull()
      .references(() => findings.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull().default(''),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.leftId, table.rightId] })],
);

export const projectIntelligence = pgTable(
  'project_intelligence',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    nodeId: text('node_id'),
    kind: text('kind').$type<'credential' | 'lead' | 'sensitive_data'>().notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    evidence: text('evidence').notNull().default(''),
    confidence: text('confidence').$type<'observed' | 'inferred'>().notNull().default('observed'),
    status: text('status').notNull().default('active'),
    assetKeys: jsonb('asset_keys').$type<string[]>().notNull().default([]),
    fingerprint: text('fingerprint').notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('project_intel_unique_fp_idx').on(table.projectId, table.kind, table.fingerprint),
    index('project_intel_project_idx').on(table.projectId, table.kind, table.createdAt),
  ],
);
