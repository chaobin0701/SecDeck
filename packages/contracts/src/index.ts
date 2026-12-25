import { z } from 'zod';

export * from './orchestration.js';

export {
  defaultWrapupPrompt,
  generativeFormPromptSection,
  inferModelReasoningMode,
  legacySystemInstructionDefaults,
  resolveWorkerThinkingLevel,
  runtimeSettingsDefaults,
  taskProgressPromptSection,
  type ModelReasoningMode,
  type ModelThinkingFormat,
  type RuntimeLogLevel,
  type RuntimeSettings,
  type ThinkingLevel,
  type WebSearchBackend,
  type WorkerThinkingPolicy,
  type SideQuestionToolMode,
} from './runtime-defaults.js';

export const AUDIT_RETENTION_DAYS = 90;

export const thinkingLevelSchema = z.enum(['off', 'low', 'medium', 'high']);
export const workerThinkingPolicySchema = z.enum(['inherit', 'downgrade', 'low', 'off']);
export const sideQuestionToolModeSchema = z.enum(['none', 'readonly', 'readonly_files']);
export const webSearchBackendSchema = z.enum(['ddgs', 'tavily', 'brave', 'deepseek']);
export const modelReasoningModeSchema = z.enum(['auto', 'multi', 'toggle', 'none']);
export const modelThinkingFormatSchema = z.enum([
  'auto',
  'openai',
  'deepseek',
  'qwen',
  'zai',
  'openrouter',
  'chat-template',
]);

export const webSearchApiKeysPatchSchema = z.object({
  tavily: z.string().max(4096).optional(),
  brave: z.string().max(4096).optional(),
  deepseek: z.string().max(4096).optional(),
});

export const webSearchKeyStatusSchema = z.object({
  tavily: z.boolean().default(false),
  brave: z.boolean().default(false),
  deepseek: z.boolean().default(false),
});

export const runtimeSettingsSchema = z.strictObject({
  maxLoops: z.number().int().min(1).max(999),
  inferenceTimeout: z.number().int().min(5).max(1800),
  toolTimeout: z.number().int().min(1).max(600),
  toolMemoryLimitMb: z.number().int().min(0).max(16384).default(2048),
  toolPidsLimit: z.number().int().min(0).max(4096).default(256),
  maxConcurrentTasks: z.number().int().min(1).max(10),
  maxRetries: z.number().int().min(1).max(5).default(3),
  defaultThinkingLevel: thinkingLevelSchema.default('medium'),
  workerThinkingPolicy: workerThinkingPolicySchema.default('inherit'),
  workerMaxSteps: z.number().int().min(1).max(500).default(80),
  workerTimeoutSec: z.number().int().min(0).max(7200).default(1800),
  sideQuestionToolMode: sideQuestionToolModeSchema.default('readonly'),
  sideQuestionMaxSteps: z.number().int().min(1).max(200).default(30),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']),
  enableAskUser: z.boolean().default(true),
  enableGenerativeForm: z.boolean().default(true),
  enableTaskProgress: z.boolean().default(true),
  enableAutoTitle: z.boolean().default(true),
  webSearchEnabled: z.boolean().default(false),
  webSearchBackend: webSearchBackendSchema.default('ddgs'),
  webSearchProxy: z.string().trim().max(512).default(''),
  systemInstructions: z.string().max(50000),
});
// Omitted update fields must stay absent through repeated request validation.
export const runtimeSettingsPatchSchema = runtimeSettingsSchema.partial().extend({
  toolMemoryLimitMb: runtimeSettingsSchema.shape.toolMemoryLimitMb.removeDefault().optional(),
  toolPidsLimit: runtimeSettingsSchema.shape.toolPidsLimit.removeDefault().optional(),
  maxRetries: runtimeSettingsSchema.shape.maxRetries.removeDefault().optional(),
  defaultThinkingLevel: runtimeSettingsSchema.shape.defaultThinkingLevel.removeDefault().optional(),
  workerThinkingPolicy: runtimeSettingsSchema.shape.workerThinkingPolicy.removeDefault().optional(),
  workerMaxSteps: runtimeSettingsSchema.shape.workerMaxSteps.removeDefault().optional(),
  workerTimeoutSec: runtimeSettingsSchema.shape.workerTimeoutSec.removeDefault().optional(),
  sideQuestionToolMode: runtimeSettingsSchema.shape.sideQuestionToolMode.removeDefault().optional(),
  sideQuestionMaxSteps: runtimeSettingsSchema.shape.sideQuestionMaxSteps.removeDefault().optional(),
  enableAskUser: runtimeSettingsSchema.shape.enableAskUser.removeDefault().optional(),
  enableGenerativeForm: runtimeSettingsSchema.shape.enableGenerativeForm.removeDefault().optional(),
  enableTaskProgress: runtimeSettingsSchema.shape.enableTaskProgress.removeDefault().optional(),
  enableAutoTitle: runtimeSettingsSchema.shape.enableAutoTitle.removeDefault().optional(),
  webSearchEnabled: runtimeSettingsSchema.shape.webSearchEnabled.removeDefault().optional(),
  webSearchBackend: runtimeSettingsSchema.shape.webSearchBackend.removeDefault().optional(),
  webSearchProxy: runtimeSettingsSchema.shape.webSearchProxy.removeDefault().optional(),
  webSearchApiKeys: webSearchApiKeysPatchSchema.optional(),
});
export const webSearchTestInputSchema = z.object({
  backend: webSearchBackendSchema.optional(),
  query: z.string().trim().min(1).max(200).default('OWASP Top 10'),
  proxy: z.string().trim().max(512).optional(),
  apiKey: z.string().trim().max(4096).optional(),
});

export const askUserAnswerInputSchema = z.object({
  answers: z
    .record(
      z.string().min(1),
      z.object({
        selected: z.array(z.string()).max(20).default([]),
        customText: z.string().max(4000).optional(),
      }),
    )
    .default({}),
  skipped: z.boolean().default(false),
});

export const permissionSchema = z.enum([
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
]);
export type Permission = z.infer<typeof permissionSchema>;

export const executionStateSchema = z.enum([
  'queued',
  'running',
  'awaiting_approval',
  'pausing',
  'paused',
  'cancelling',
  'cancelled',
  'failed',
  'success',
]);

export const approvalPolicySchema = z.enum(['confirm', 'smart', 'full']);
export type ApprovalPolicy = z.infer<typeof approvalPolicySchema>;

export const initializeSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z
    .email()
    .max(254)
    .transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
  workspaceName: z.string().trim().min(1).max(100).default('SecDeck'),
});

export const projectVisibilitySchema = z.enum(['workspace', 'shared', 'private']);
export type ProjectVisibility = z.infer<typeof projectVisibilitySchema>;

export const projectInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  endpoint: z.string().trim().max(2048).default(''),
  allowedTargets: z.array(z.string().trim().min(1).max(2048)).max(200).optional(),
  visibility: projectVisibilitySchema.default('workspace'),
  memberIds: z.array(z.string().min(1)).max(500).optional(),
  goal: z.string().max(10000).default(''),
  constraints: z.string().max(10000).default(''),
  remark: z.string().max(10000).default(''),
  archived: z.boolean().default(false),
});
export const projectPatchSchema = projectInputSchema.partial();
export const projectTemplateInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(''),
  defaultProjectName: z.string().trim().max(200).default(''),
  goal: z.string().max(10000).default(''),
  constraints: z.string().max(10000).default(''),
  remark: z.string().max(10000).default(''),
});
export const projectTemplatePatchSchema = projectTemplateInputSchema.partial();
export const projectGoalStatusSchema = z.enum(['open', 'met', 'abandoned']);
export const projectGoalInputSchema = z.object({
  title: z.string().trim().min(1).max(300),
  vulnClass: z.string().trim().max(120).default(''),
  status: projectGoalStatusSchema.default('open'),
  priority: z.number().int().min(1).max(10).default(5),
  linkedFindingIds: z.array(z.string().min(1)).max(50).default([]),
});
export const projectGoalPatchSchema = projectGoalInputSchema.partial();
export const projectConstraintInputSchema = z.object({
  kind: z.enum(['allow', 'deny']),
  text: z.string().trim().min(1).max(600),
  origin: z.enum(['manual', 'agent']).default('manual'),
});
export const projectReportRequestSchema = z.object({
  format: z.enum(['markdown', 'json', 'archive']).default('markdown'),
  title: z.string().trim().max(200).optional(),
  findingIds: z.array(z.string().min(1)).max(2000).optional(),
  factIds: z.array(z.string().min(1)).max(5000).optional(),
  includeFacts: z.boolean().default(true),
});

export const reportExportRulesSchema = z
  .object({
    fontFamily: z.string().max(100).optional(),
    headingColor: z.string().max(20).optional(),
    tableHeaderBg: z.string().max(20).optional(),
    pageHeader: z.string().max(200).optional(),
    pageFooter: z.string().max(200).optional(),
  })
  .partial();

export const reportTemplatePatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  markdownSpec: z.string().max(200_000).optional(),
  exportRules: reportExportRulesSchema.optional(),
});

export const reportWordFieldSourceSchema = z.enum([
  'projectName', 'reportTitle', 'reportDate', 'reportVersion', 'custom',
]);
export const reportWordLayoutSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative().nullable().default(null),
  fields: z.record(z.string().min(1).max(120), reportWordFieldSourceSchema).default({}),
}).strict();
export type ReportWordLayout = z.infer<typeof reportWordLayoutSchema>;

export const reportWordLayoutEditSchema = z.object({
  revision: z.iso.datetime(),
  runId: z.uuid().optional(),
  layout: reportWordLayoutSchema.nullable(),
  markdownSpec: z.string().max(200_000).optional(),
});
export const reportTemplateSuggestionSchema = z.object({
  summary: z.string().trim().min(1).max(1200),
  layout: reportWordLayoutSchema.nullable(),
  markdownSpec: z.string().min(1).max(35_000),
});
export const reportExportRequestSchema = z.object({
  mode: z.enum(['snapshot', 'template', 'standard']),
  values: z.record(z.string().min(1).max(120), z.string().trim().max(1000)).default({}),
});

export const reportTemplateReviewCreateSchema = z.object({
  summary: z.string().trim().max(300).optional(),
  content: z.string().trim().min(1).max(8000),
});

export const reportTemplateReviewPatchSchema = z.object({
  status: z.enum(['open', 'resolved', 'dismissed']),
});

export const projectReportCreateSchema = z.object({
  projectId: z.string().min(1),
  templateId: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(1).max(200),
});

export const projectReportPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  archived: z.boolean().optional(),
});

export const reportManualVersionSchema = z.object({
  markdownContent: z.string().max(2_000_000),
  changeSummary: z.string().trim().max(500).default('在线编辑更新'),
});
export const sessionInputSchema = z.object({
  title: z.string().trim().min(1).max(200).default('新对话'),
  projectId: z.string().min(1).nullable().default(null),
  approvalPolicy: approvalPolicySchema.default('full'),
  contextEntityType: z.enum(['finding', 'fact', 'report']).nullable().optional(),
  contextEntityId: z.string().trim().min(1).max(200).nullable().optional(),
});
export const sessionPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  projectId: z.string().min(1).nullable().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  approvalPolicy: approvalPolicySchema.optional(),
});

export const customHeaderSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine(
      (value) => /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value),
      '请求头名称仅支持合法 HTTP Header 字符',
    ),
  value: z.string().max(4000),
});

export const modelSchema = z.object({
  id: z.string().trim().min(1).max(200),
  alias: z.string().trim().max(200).default(''),
  tokens: z.number().int().positive().max(10000000).default(128000),
  isDefault: z.boolean().default(false),
  enabled: z.boolean().default(true),
  desc: z.string().max(2000).default(''),
  reasoningMode: modelReasoningModeSchema.default('auto'),
  thinkingFormat: modelThinkingFormatSchema.default('auto'),
});
export const providerInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    protocol: z.enum(['openai', 'anthropic', 'azure']),
    baseUrl: z
      .url()
      .max(2048)
      .refine(
        (value) => ['http:', 'https:'].includes(new URL(value).protocol),
        '需要 HTTP 或 HTTPS 地址',
      ),
    apiVersion: z.string().max(100).default('2024-10-21'),
    apiKey: z.string().trim().min(1).max(8192).optional(),
    clearKey: z.boolean().default(false),
    isDefault: z.boolean().default(false),
    enabled: z.boolean().default(true),
    models: z.array(modelSchema).max(1000).default([]),
    customHeaders: z.array(customHeaderSchema).max(30).default([]),
  })
  .superRefine((value, context) => {
    if (new Set(value.models.map((model) => model.id)).size !== value.models.length) {
      context.addIssue({ code: 'custom', message: '模型 ID 不能重复', path: ['models'] });
    }
    if (value.models.filter((model) => model.isDefault).length > 1) {
      context.addIssue({ code: 'custom', message: '只能指定一个默认模型', path: ['models'] });
    }
    if (value.apiKey && value.clearKey) {
      context.addIssue({
        code: 'custom',
        message: '请分别执行替换密钥和清除密钥操作',
        path: ['apiKey'],
      });
    }
  });
export type ProviderInput = z.infer<typeof providerInputSchema>;
export type ModelConfig = z.infer<typeof modelSchema>;
export interface ProviderRecord extends Omit<ProviderInput, 'apiKey' | 'clearKey'> {
  id: string;
  hasKey: boolean;
  keyMasked: string;
  lastCheckedAt: string | null;
  lastCheckOk: boolean | null;
  lastCheckMessage: string | null;
  latencyMs: number | null;
}

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  q: z.string().max(200).default(''),
  archived: z.enum(['true', 'false']).optional(),
});
export const idParamsSchema = z.object({ id: z.string().min(1).max(200) });
export const errorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), requestId: z.string() }),
});
export const memberInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email().transform((value) => value.toLowerCase()),
  password: z.string().min(12).max(128),
  roleId: z.string().min(1),
});
export const roleInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(2000).default(''),
  permissions: z.array(permissionSchema).max(30),
  requiresDualSign: z.boolean().default(false),
});

export const resourceKindSchema = z.enum(['tools', 'mcp', 'skills', 'agents']);
export const toolConfigSchema = z.object({
  adapter: z.enum(['builtin', 'native', 'cli', 'mcp']).default('builtin'),
  executor: z.string().min(1),
  description: z.string().max(10000).default(''),
  parameters: z.record(z.string(), z.unknown()).default({ type: 'object', properties: {} }),
  structuredOutputSchema: z.record(z.string(), z.unknown()).optional(),
  requiresApproval: z.boolean().default(false),
  replaySafe: z.boolean().default(false),
  readOnly: z.boolean().default(true),
  timeoutSec: z.number().int().min(1).max(600).default(30),
  rateLimit: z.number().int().min(1).max(10000).default(60),
  command: z.array(z.string().min(1)).max(50).default([]),
  serverId: z.string().optional(),
  scopeRequired: z.boolean().default(true),
  targetPaths: z.array(z.string()).default([]),
});
export const mcpConfigSchema = z.object({
  transport: z.enum(['stdio', 'http', 'sse']).default('http'),
  url: z.string().default(''),
  command: z.string().default(''),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
  timeoutSec: z.number().int().min(1).max(300).default(30),
  defaultDeferred: z.boolean().default(false),
  remark: z.string().max(500).optional(),
  tools: z.array(z.record(z.string(), z.unknown())).default([]),
  health: z
    .object({
      ok: z.boolean(),
      message: z.string(),
      checkedAt: z.string(),
      latencyMs: z.number().int().min(0).optional(),
      code: z.string().max(64).optional(),
    })
    .optional(),
});
export const skillConfigSchema = z.object({
  description: z.string().max(1024).default(''),
  instructions: z.string().max(50000).default(''),
  schemaVersion: z.number().int().min(1).max(2).optional(),
  directory: z.string().trim().min(1).max(100).optional(),
  entrypoint: z.string().trim().min(1).max(500).optional(),
  digest: z.string().regex(/^[a-f\d]{64}$/i).optional(),
  source: z.object({
    kind: z.enum(['manual', 'folder', 'zip', 'git', 'legacy', 'config']),
    url: z.string().max(2048).optional(),
    commit: z.string().max(200).optional(),
    path: z.string().max(1000).optional(),
  }).optional(),
});
export const agentConfigSchema = z.object({
  description: z.string().trim().max(500).default(''),
  instructions: z.string().max(50000).default(''),
  useCorePrompt: z.boolean().default(true),
  agentRole: z.enum(['main', 'sub']).default('main'),
  allowSubAgents: z.boolean().default(false),
  subAgentAccessMode: z.enum(['all', 'selected']).default('all'),
  allowedSubAgentIds: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  maxParallelWorkers: z.number().int().min(1).max(5).default(3),
  workerPreset: z.enum(['recon', 'verify', 'report']).default('recon'),
  archived: z.boolean().default(false),
  enableWebSearch: z.boolean().default(false),
  thinkingLevel: thinkingLevelSchema.nullable().optional(),
  workerMaxSteps: z.number().int().min(1).max(500).nullable().optional(),
  workerTimeoutSec: z.number().int().min(0).max(7200).nullable().optional(),
  wrapupPrompt: z.string().max(4000).default(''),
  wrapupMaxTurns: z.number().int().min(0).max(10).default(2),
  timeoutWrapupPrompt: z.string().max(4000).default(''),
  maxLoops: z.number().int().min(1).max(999).nullable().optional(),
  inferenceTimeout: z.number().int().min(5).max(1800).nullable().optional(),
});
export const agentCapabilityVisibilityItemSchema = z.object({
  resourceKind: z.enum(['tool', 'skill', 'mcp']),
  resourceId: z.string().trim().min(1).max(200),
  subToolName: z.string().trim().max(200).default(''),
  enabled: z.boolean().default(true),
  deferred: z.boolean().default(false),
  gateSkillId: z.string().trim().max(200).nullable().optional(),
});
export const agentCapabilitiesUpdateSchema = z.object({
  items: z.array(agentCapabilityVisibilityItemSchema).max(2000),
});
export type AgentCapabilityVisibilityItem = z.infer<typeof agentCapabilityVisibilityItemSchema>;
export const mainAgentInputSchema = z.object({ agentId: z.string().trim().min(1).max(200) }).strict();
export const resourceInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean().default(true),
  config: z.record(z.string(), z.unknown()),
});
export const runContextReferenceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('quote'),
    id: z.string().trim().min(1).max(120),
    messageId: z.string().trim().min(1).max(120).optional(),
    role: z.enum(['user', 'assistant']).optional(),
    text: z.string().trim().min(1).max(8000),
    note: z.string().trim().max(2000).optional(),
  }),
  z.object({
    kind: z.literal('finding'),
    id: z.string().trim().min(1).max(200),
    label: z.string().trim().min(1).max(300),
    note: z.string().trim().max(1000).optional(),
  }),
  z.object({
    kind: z.literal('fact'),
    id: z.string().trim().min(1).max(200),
    label: z.string().trim().min(1).max(300),
    note: z.string().trim().max(1000).optional(),
  }),
  z.object({
    kind: z.literal('file'),
    id: z.string().trim().min(1).max(200),
    label: z.string().trim().min(1).max(300),
    note: z.string().trim().max(1000).optional(),
  }),
  z.object({
    kind: z.literal('report'),
    id: z.string().trim().min(1).max(200),
    label: z.string().trim().min(1).max(300),
    version: z.number().int().nonnegative().optional(),
    note: z.string().trim().max(1000).optional(),
  }),
]);
export type RunContextReference = z.infer<typeof runContextReferenceSchema>;

export const projectMentionItemSchema = z.object({
  kind: z.enum(['finding', 'fact', 'file', 'report']),
  id: z.string(),
  title: z.string(),
  subtitle: z.string().default(''),
  badge: z.string().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type ProjectMentionItem = z.infer<typeof projectMentionItemSchema>;

export const runInputSchema = z.object({
  requestId: z.uuid(),
  content: z.string().trim().min(1).max(100000),
  providerId: z.string().optional(),
  modelId: z.string().optional(),
  agentId: z.string().optional(), // Legacy callers may specify the current main Agent.
  skillIds: z.array(z.string()).max(20).default([]),
  attachmentIds: z.array(z.string()).max(20).default([]),
  references: z.array(runContextReferenceSchema).max(20).default([]),
  handoff: z.string().trim().min(1).max(12000).optional(),
  approvalPolicy: approvalPolicySchema.default('full'),
  thinkingLevel: thinkingLevelSchema.optional(),
}).strict();
export const runtimeProviderSchema = z.object({
  id: z.string(),
  protocol: z.enum(['openai', 'anthropic', 'azure']),
  baseUrl: z.url(),
  apiKey: z.string(),
  apiVersion: z.string(),
  models: z.array(modelSchema),
  customHeaders: z.array(customHeaderSchema).default([]),
});
export const runtimePromptSectionSchema = z.object({
  key: z.string().trim().min(1).max(100),
  content: z.string().max(200000),
  tagged: z.boolean().default(true),
});
export type RuntimePromptSection = z.infer<typeof runtimePromptSectionSchema>;
export const taskProgressStepSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(120),
  status: z.enum(['pending', 'in_progress', 'done', 'skipped', 'failed']),
  summary: z.string().max(1000).optional(),
});

export const taskProgressSchema = z.object({
  title: z.string().min(1).max(160),
  goal: z.string().max(600).default(''),
  updatedAt: z.string().min(1),
  steps: z.array(taskProgressStepSchema).min(1).max(12),
});

export type TaskProgressStep = z.infer<typeof taskProgressStepSchema>;
export type TaskProgress = z.infer<typeof taskProgressSchema>;

export const runtimeRunSchema = z.object({
  desired: z.enum(['running', 'paused', 'cancelled']).default('running'),
  runId: z.uuid(),
  sessionId: z.uuid(),
  content: z.string(),
  context: z.string().default(''),
  model: z.object({ provider: z.string(), modelId: z.string() }),
  providers: z.array(runtimeProviderSchema),
  maxConcurrentTasks: z.number().int().min(1).max(10).default(3),
  allowSubAgents: z.boolean().default(false),
  maxParallelWorkers: z.number().int().min(1).max(5).default(3),
  workerMaxSteps: z.number().int().min(1).max(500).default(80),
  workerTimeoutSec: z.number().int().min(0).max(7200).default(1800),
  subAgents: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().default(''),
        instructions: z.string().default(''),
        workerPreset: z.enum(['recon', 'verify', 'report']).default('recon'),
        allowedToolNames: z.array(z.string()).optional(),
        skills: z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              description: z.string().default(''),
            }),
          )
          .optional(),
        thinkingLevel: thinkingLevelSchema.nullable().optional(),
        maxSteps: z.number().int().min(5).max(50).nullable().optional(),
        timeoutSec: z.number().int().min(30).max(900).nullable().optional(),
      }),
    )
    .default([]),
  subAgentTools: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
        parameters: z.record(z.string(), z.unknown()),
        replaySafe: z.boolean(),
        readOnly: z.boolean().optional(),
        source: z.enum(['builtin', 'native', 'cli', 'mcp']).default('builtin'),
        structuredOutputSchema: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .default([]),
  maxSteps: z.number().int().positive(),
  timeoutSec: z.number().positive().default(120),
  toolMemoryLimitMb: z.number().int().min(0).max(16384).default(2048),
  toolPidsLimit: z.number().int().min(0).max(4096).default(256),
  wrapupPrompt: z.string().max(4000).default(''),
  wrapupMaxTurns: z.number().int().min(0).max(10).default(2),
  maxRetries: z.number().int().min(1).max(5).default(3),
  thinkingLevel: thinkingLevelSchema.default('medium'),
  workerThinkingLevel: thinkingLevelSchema.default('low'),
  instructions: z.string().optional(),
  agentInstructions: z.string().default(''),
  promptSections: z.array(runtimePromptSectionSchema).default([]),
  taskProgress: taskProgressSchema.nullable().optional(),
  handoff: z.string().optional(),
  images: z.array(z.object({
    filename: z.string().max(200),
    contentType: z.enum(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp']),
    data: z.string().max(24 * 1024 * 1024),
  })).max(20).default([]),
  tools: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      parameters: z.record(z.string(), z.unknown()),
      replaySafe: z.boolean(),
      readOnly: z.boolean().optional(),
      source: z.enum(['builtin', 'native', 'cli', 'mcp']).default('builtin'),
      structuredOutputSchema: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
  deferredTools: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
        parameters: z.record(z.string(), z.unknown()),
        replaySafe: z.boolean(),
        readOnly: z.boolean().optional(),
        source: z.enum(['builtin', 'native', 'cli', 'mcp']).default('mcp'),
        gateSkillId: z.string().nullable().optional(),
        gateSkillName: z.string().nullable().optional(),
        structuredOutputSchema: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .default([]),
});
export type RuntimeRunInput = z.infer<typeof runtimeRunSchema>;
export const runPreviewSchema = z.object({
  agent: z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().default(''),
  }),
  project: z.object({
    id: z.string().nullable(),
    name: z.string(),
    endpoint: z.string().default(''),
    scope: z.array(z.string()).default([]),
  }),
  model: z.object({
    providerId: z.string(),
    providerName: z.string(),
    modelId: z.string(),
    modelName: z.string(),
  }),
  runtime: z.object({
    instructions: z.string(),
    context: z.string(),
    systemInstructions: z.string(),
    agentInstructions: z.string(),
    promptSections: z.array(runtimePromptSectionSchema),
    maxSteps: z.number(),
    timeoutSec: z.number(),
    maxConcurrentTasks: z.number(),
    maxRetries: z.number().default(3),
    thinkingLevel: thinkingLevelSchema.default('medium'),
    workerThinkingLevel: thinkingLevelSchema.default('low'),
  }),
  tools: z.array(z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    executor: z.string(),
    requiresApproval: z.boolean(),
    scopeRequired: z.boolean(),
  })),
  skills: z.array(z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().default(''),
  })),
});
export type RunPreview = z.infer<typeof runPreviewSchema>;
export interface RuntimeEvent {
  seq: number;
  id: string;
  runId: string;
  sessionId: string;
  type: string;
  data: Record<string, unknown>;
  createdAt: string;
}
export interface RunRecord {
  id: string;
  conversationId: string;
  status: z.infer<typeof executionStateSchema>;
  content: string;
  output: string;
  error: string | null;
  modelId: string;
  createdAt: string;
  updatedAt: string;
  usage: Record<string, unknown>;
}

export const factInputSchema = z.object({
  id: z.string().min(1).max(200),
  project_id: z.string().optional(),
  fact_key: z.string().trim().min(1).max(200),
  category: z.enum([
    'target',
    'auth',
    'infra',
    'business',
    'finding',
    'chain',
    'exploit',
    'poc',
    'note',
  ]),
  summary: z.string().trim().min(1).max(1000),
  body: z.string().max(200000).default(''),
  confidence: z.enum(['tentative', 'confirmed']).default('tentative'),
  status: z.enum(['active', 'deprecated']).default('active'),
  graph_layer: z.enum(['asset', 'exploration']).default('exploration'),
  node_kind: z
    .enum(['begin', 'goal', 'intent', 'fact', 'finding', 'hint', 'digest'])
    .default('fact'),
  exploration_state: z
    .enum(['unexplored', 'testing', 'confirmed', 'ruled_out', 'blocked'])
    .default('unexplored'),
  attributes: z.record(z.string(), z.unknown()).default({}),
  pinned: z.boolean().default(false),
  related_vulnerability_id: z.string().nullable().optional(),
  source_conversation_id: z.string().nullable().optional(),
});
export const edgeInputSchema = z.object({
  id: z.string().min(1).max(200),
  project_id: z.string().optional(),
  source_fact_key: z.string().min(1),
  target_fact_key: z.string().min(1),
  edge_type: z.enum([
    'discovered_on',
    'depends_on',
    'supports',
    'leads_to',
    'verifies',
    'contradicts',
    'spawns',
    'derived_from',
    'yields',
    'proves',
    'covers',
  ]),
  description: z.string().max(10000).optional(),
});
export const findingStatusSchema = z.enum([
  'open',
  'pending',
  'in_progress',
  'confirmed',
  'resolved',
  'fixed',
  'false_positive',
  'ignored',
  'duplicate',
  'risk_accepted',
]);
export const findingInputSchema = z.object({
  id: z.string().min(1).max(200),
  project_id: z.string().optional(),
  conversation_id: z.string().nullable().optional(),
  run_id: z.string().nullable().optional(),
  title: z.string().trim().min(1).max(1000),
  description: z.string().max(200000).default(''),
  severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).default('info'),
  status: findingStatusSchema.default('open'),
  type: z.string().max(200).default(''),
  target: z.string().max(2048).default(''),
  preconditions: z.string().max(100000).nullable().optional(),
  reproduction_steps: z.string().max(200000).nullable().optional(),
  evidence: z.string().max(500000).nullable().optional(),
  impact: z.string().max(100000).nullable().optional(),
  recommendation: z.string().max(100000).nullable().optional(),
  retest_notes: z.string().max(100000).nullable().optional(),
  remark: z.string().max(2000).optional(),
  report_markdown: z.string().max(500000).optional(),
  node_id: z.string().max(200).nullable().optional(),
  conversation_tag: z.string().max(200).nullable().optional(),
  task_tag: z.string().max(200).nullable().optional(),
});

export const sideQuestionSubmitSchema = z
  .object({
    question: z
      .string()
      .trim()
      .max(50000, '问题内容最多支持 50,000 字符，超长内容请转为 .txt 附件上传')
      .default(''),
    clientRequestId: z.string().trim().max(120).optional(),
    approvalContext: z.string().max(8000).optional(),
    attachmentIds: z.array(z.string().trim().min(1).max(120)).max(5).optional(),
    providerId: z.string().trim().min(1).max(120).optional(),
    modelId: z.string().trim().min(1).max(200).optional(),
  })
  .refine((data) => data.question.length > 0 || (data.attachmentIds?.length ?? 0) > 0, {
    message: '请输入问题或上传至少一个附件',
    path: ['question'],
  });

export const findingDetailPatchSchema = z.object({
  title: z.string().trim().min(1).max(1000).optional(),
  severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).optional(),
  status: findingStatusSchema.optional(),
  remark: z.string().max(2000).optional(),
  evidence: z.string().max(500000).optional(),
  reproduction_steps: z.string().max(200000).optional(),
  recommendation: z.string().max(100000).optional(),
  report_markdown: z.string().max(500000).optional(),
  report_conversation_id: z.string().nullable().optional(),
  node_id: z.string().nullable().optional(),
  syncReportEvidenceVersion: z.boolean().optional(),
});

export const findingRetestCreateSchema = z.object({
  notes: z.string().max(2000).default(''),
  launchAgent: z.boolean().default(true),
});

export const findingRetestPatchSchema = z.object({
  status: z.enum(['pending', 'running', 'completed', 'failed', 'stopped']).optional(),
  verdict: z.enum(['', 'reproduced', 'fixed', 'inconclusive']).optional(),
  summary: z.string().max(50000).optional(),
  evidence: z.string().max(200000).optional(),
});

export const findingCaseCreateSchema = z.object({
  title: z.string().trim().min(1).max(300),
  reason: z.string().max(2000).default(''),
  severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).default('medium'),
  findingIds: z.array(z.string().min(1)).min(2).max(100),
});

export const projectIntelligenceInputSchema = z.object({
  kind: z.enum(['credential', 'lead', 'sensitive_data']),
  title: z.string().trim().min(1).max(300),
  content: z.string().trim().min(1).max(20000),
  evidence: z.string().max(50000).default(''),
  confidence: z.enum(['observed', 'inferred']).default('observed'),
  assetKeys: z.array(z.string().min(1).max(200)).max(50).default([]),
  nodeId: z.string().max(200).nullable().optional(),
});
export const knowledgeInputSchema = z.object({
  facts: z.array(factInputSchema).max(200).default([]),
  deletedFacts: z.array(z.string()).max(200).default([]),
  edges: z.array(edgeInputSchema).max(500).default([]),
  deletedEdges: z.array(z.string()).max(500).default([]),
  findings: z.array(findingInputSchema).max(200).default([]),
  deletedFindings: z.array(z.string()).max(200).default([]),
});
