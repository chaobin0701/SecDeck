import { CodingTools, createPowerShellTool } from '@earendil-works/pi-durable/tools';

export const nativeTools = [...(CodingTools.tools ?? []), createPowerShellTool({ programs: ['pwsh'] })];
export function nativeToolReplaySafe(name: string) {
  return name === 'read' || name === 'codemode';
}
export const codemodeDefinition = {
  name: 'codemode',
  executor: 'codemode',
  adapter: 'native' as const,
  description:
    '在受限 QuickJS 中运行模型编写的 JavaScript，通过 tools.<name>() 组合调用当前会话可用的工具。',
  parameters: {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        description: '作为异步函数体执行的 JavaScript 源码。',
      },
    },
    required: ['code'],
    additionalProperties: false,
  },
  // Code Mode only orchestrates tools that still pass through the Gateway's
  // per-call authorization, Scope, approval and audit checks.
  readOnly: true,
  replaySafe: true,
  requiresApproval: false,
  scopeRequired: false,
};
export const browserNativeDefinitions = [
  {
    name: 'browser_navigate',
    executor: 'browser_navigate',
    adapter: 'native' as const,
    description:
      '在长驻无头浏览器中打开目标 URL（保持 Cookie/登录态），返回页面标题、最终地址、带 [ref=eN] 编号的交互元素快照与控制台错误。支持通过 context 切换多账号隔离上下文。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要访问的完整 http(s) URL。' },
        context: {
          type: 'string',
          description: '可选上下文名称（如 default、admin、userA），用于多账号越权测试隔离。',
        },
        waitUntil: {
          type: 'string',
          enum: ['load', 'domcontentloaded', 'networkidle'],
          description: '页面等待策略，默认 domcontentloaded。',
        },
        timeoutMs: { type: 'number', description: '导航超时毫秒数（1000-60000）。' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'browser_interact',
    executor: 'browser_interact',
    adapter: 'native' as const,
    description:
      '在浏览器页面中执行交互（click/fill/select/press/scroll/hover/wait/eval），优先使用快照返回的 ref（如 e1），返回操作后的最新页面快照。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['click', 'fill', 'select', 'press', 'scroll', 'hover', 'wait', 'eval'],
        },
        context: { type: 'string', description: '可选上下文名称，默认 default。' },
        ref: { type: 'string', description: '来自快照的元素编号（如 e3）。' },
        selector: { type: 'string', description: '备用 CSS 选择器。' },
        value: { type: 'string', description: 'fill/select/press 的值，或 scroll 像素/wait 毫秒数。' },
        script: { type: 'string', description: 'action=eval 时在页面上下文执行的 JS 表达式。' },
        timeoutMs: { type: 'number', description: '操作超时毫秒数（1000-45000）。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'browser_network',
    executor: 'browser_network',
    adapter: 'native' as const,
    description:
      '查询当前浏览器上下文捕获的 XHR/Fetch/Document 网络请求与响应，支持按 URL、Method、资源类型过滤，并可导出到 output/ 或 .tmp/ 文件供后续分析。',
    parameters: {
      type: 'object',
      properties: {
        context: { type: 'string', description: '可选上下文名称，默认 default。' },
        urlContains: { type: 'string', description: '按 URL 子串过滤。' },
        method: { type: 'string', description: '按 HTTP 方法过滤（GET/POST 等）。' },
        resourceType: { type: 'string', description: '按资源类型过滤（xhr/fetch/document 等）。' },
        includeBody: { type: 'boolean', description: '是否包含请求体与响应预览，默认 false。' },
        limit: { type: 'number', description: '最多返回条数（1-200），默认 40。' },
        clear: { type: 'boolean', description: '查询后是否清空当前捕获缓冲区。' },
        exportPath: {
          type: 'string',
          description: '可选，将匹配请求保存为 JSON 文件（需位于 output/ 或 .tmp/ 下）。',
        },
      },
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'browser_auth_state',
    executor: 'browser_auth_state',
    adapter: 'native' as const,
    description:
      '导出或注入浏览器认证态（Cookie / localStorage / 捕获的 Authorization Header）。导出时完整凭据写入工作区 .tmp/ 文件供 curl/httpx/python3 复用，对话回执自动脱敏。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['export', 'inject'] },
        context: { type: 'string', description: '可选上下文名称，默认 default。' },
        savePath: {
          type: 'string',
          description: 'export 时的保存路径（默认 .tmp/browser-auth-<context>.json）。',
        },
        cookies: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              value: { type: 'string' },
              domain: { type: 'string' },
              path: { type: 'string' },
              url: { type: 'string' },
              httpOnly: { type: 'boolean' },
              secure: { type: 'boolean' },
            },
            required: ['name', 'value'],
            additionalProperties: false,
          },
        },
        localStorage: {
          type: 'object',
          additionalProperties: { type: 'string' },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'browser_screenshot',
    executor: 'browser_screenshot',
    adapter: 'native' as const,
    description:
      '对当前浏览器页面或指定元素截图，自动保存到 output/（进入产物归档）并返回图像供视觉检查。',
    parameters: {
      type: 'object',
      properties: {
        context: { type: 'string', description: '可选上下文名称，默认 default。' },
        fullPage: { type: 'boolean', description: '是否截取完整长页，默认 false。' },
        ref: { type: 'string', description: '可选，截取指定 ref 元素。' },
        selector: { type: 'string', description: '可选，截取指定 CSS 选择器元素。' },
        filename: { type: 'string', description: '可选，输出文件名（自动写入 output/）。' },
      },
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'browser_close',
    executor: 'browser_close',
    adapter: 'native' as const,
    description: '关闭当前会话指定的浏览器上下文（或全部上下文）以释放内存或重置登录状态。',
    parameters: {
      type: 'object',
      properties: {
        context: { type: 'string', description: '可选上下文名称；不传则关闭当前会话全部上下文。' },
      },
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
];

export const dispatchWorkersDefinition = {
  name: 'dispatch_workers',
  executor: 'dispatch_workers',
  adapter: 'native' as const,
  description:
    '向受控并行子 Agent（Worker）池派发 1~5 个互不依赖的短意图任务（如并行侦察不同子域/模块或单点验真）。每个 Worker 拥有独立短上下文与隔离浏览器会话，完成后返回结构化资产、假设与发现摘要，由主 Agent 审核后写入双图谱。',
  parameters: {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        minItems: 1,
        maxItems: 5,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', maxLength: 64, description: '可选短标识（如 recon-api）。' },
            title: { type: 'string', minLength: 1, maxLength: 80, description: '前端展示的任务短标题。' },
            role: {
              type: 'string',
              enum: ['recon', 'verify', 'report'],
              description:
                '角色模板：recon（只读测绘/代码审计）、verify（单点验真/PoC）或 report（报告撰写与取证整理）。',
            },
            subAgentId: {
              type: 'string',
              maxLength: 200,
              description: '可选，指定已配置的子 Agent ID（自动继承其提示词与模板）。',
            },
            intent: {
              type: 'string',
              minLength: 1,
              maxLength: 4000,
              description: '极短战术意图：明确目标、范围与完成标准。',
            },
            contextSnippet: {
              type: 'string',
              maxLength: 8000,
              description: '可选局部上下文（相关端点、凭据文件路径、前线节点摘要）。',
            },
            maxSteps: {
              type: 'number',
              minimum: 1,
              maximum: 50,
              description: '单 Worker 最大推理轮次，省略时沿用系统运行设置（默认 20，最大 50）；到达上限后会自动进入软收尾输出结论。',
            },
            timeoutSec: {
              type: 'number',
              minimum: 15,
              maximum: 900,
              description: '单 Worker 超时秒数，省略时沿用系统运行设置（默认 300，最大 900）。',
            },
          },
          required: ['title', 'intent'],
          additionalProperties: false,
        },
      },
      maxConcurrency: {
        type: 'number',
        minimum: 1,
        maximum: 5,
        description: '本批最大并发 Worker 数，默认受角色配置上限约束。',
      },
    },
    required: ['tasks'],
    additionalProperties: false,
  },
  readOnly: false,
  replaySafe: false,
  requiresApproval: false,
  scopeRequired: false,
};

export const nativeDefinitions = [
  ...nativeTools.map((tool) => ({
    name: tool.name,
    executor: tool.name,
    adapter: 'native' as const,
    description: tool.description,
    parameters: tool.parameters,
    readOnly: tool.name === 'read',
    replaySafe: nativeToolReplaySafe(tool.name) && tool.replay !== 'unsafe',
    requiresApproval: ['bash', 'powershell'].includes(tool.name),
    scopeRequired: false,
  })),
  codemodeDefinition,
  ...browserNativeDefinitions,
  dispatchWorkersDefinition,
];
export const nativeToolNames = nativeDefinitions.map((tool) => tool.name);

const projectSummarySchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    endpoint: { type: 'string' },
    remark: { type: 'string' },
    allowedTargets: { type: 'array', items: { type: 'string' } },
    archived: { type: 'boolean' },
    updatedAt: { type: 'string' },
    factCount: { type: 'number' },
    findingCount: { type: 'number' },
    fileCount: { type: 'number' },
    reused: { type: 'boolean' },
    boundToConversation: { type: 'boolean' },
    message: { type: 'string' },
  },
  required: ['id', 'name', 'endpoint', 'remark', 'allowedTargets', 'archived'],
  additionalProperties: false,
};
const factSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    factKey: { type: 'string' },
    category: { type: 'string' },
    summary: { type: 'string' },
    body: { type: 'string' },
    bodyBytes: { type: 'number' },
    bodyIncluded: { type: 'boolean' },
    confidence: { type: 'string' },
    status: { type: 'string' },
    graphLayer: { type: 'string', enum: ['asset', 'exploration'] },
    nodeKind: { type: 'string' },
    explorationState: {
      type: 'string',
      enum: ['unexplored', 'testing', 'confirmed', 'ruled_out', 'blocked'],
    },
    attributes: { type: 'object' },
    pinned: { type: 'boolean' },
    relatedVulnerabilityId: { type: ['string', 'null'] },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          sourceFactKey: { type: 'string' },
          targetFactKey: { type: 'string' },
          edgeType: { type: 'string' },
          description: { type: 'string' },
          direction: { type: 'string', enum: ['inbound', 'outbound'] },
        },
        required: [
          'id',
          'sourceFactKey',
          'targetFactKey',
          'edgeType',
          'description',
          'direction',
        ],
        additionalProperties: false,
      },
    },
    updatedAt: { type: 'string' },
  },
  required: [
    'id',
    'factKey',
    'category',
    'summary',
    'body',
    'confidence',
    'status',
    'pinned',
    'edges',
  ],
  additionalProperties: false,
};
const factEdgeType = {
  type: 'string',
  enum: [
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
  ],
};
const factEdgeSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    projectId: { type: 'string' },
    sourceFactKey: { type: 'string' },
    sourceFactSummary: { type: 'string' },
    targetFactKey: { type: 'string' },
    targetFactSummary: { type: 'string' },
    edgeType: factEdgeType,
    description: { type: 'string' },
    createdAt: { type: 'string' },
  },
  required: [
    'id',
    'projectId',
    'sourceFactKey',
    'sourceFactSummary',
    'targetFactKey',
    'targetFactSummary',
    'edgeType',
    'description',
    'createdAt',
  ],
  additionalProperties: false,
};
const factEdgeMutationSchema = {
  ...factEdgeSchema,
  properties: {
    ...factEdgeSchema.properties,
    saved: { type: 'boolean' },
    updated: { type: 'boolean' },
    deleted: { type: 'boolean' },
  },
};
const findingSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    projectId: { type: 'string' },
    title: { type: 'string' },
    description: { type: 'string' },
    severity: { type: 'string' },
    status: { type: 'string' },
    target: { type: 'string' },
    evidence: { type: 'string' },
    recommendation: { type: 'string' },
    reproductionSteps: { type: 'string' },
    evidenceBytes: { type: 'integer' },
    detailsIncluded: { type: 'boolean' },
    updatedAt: { type: 'string' },
  },
  required: ['id'],
  additionalProperties: false,
};
const possibleDuplicateSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    factKey: { type: 'string' },
    title: { type: 'string' },
    summary: { type: 'string' },
    target: { type: 'string' },
    severity: { type: 'string' },
    status: { type: 'string' },
    similarity: { type: 'number' },
  },
  required: ['id', 'similarity'],
  additionalProperties: false,
};
const mutationResultSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    projectId: { type: 'string' },
    saved: { type: 'boolean' },
    updated: { type: 'boolean' },
    deleted: { type: 'boolean' },
  },
  required: ['id', 'projectId'],
  additionalProperties: false,
};
const factMutationResultSchema = {
  ...mutationResultSchema,
  properties: {
    ...mutationResultSchema.properties,
    factKey: { type: 'string' },
    possibleDuplicates: { type: 'array', items: possibleDuplicateSchema },
    warning: { type: 'string' },
  },
};
const findingMutationResultSchema = {
  ...mutationResultSchema,
  properties: {
    ...mutationResultSchema.properties,
    findingId: { type: 'string' },
    evidenceTruncated: { type: 'boolean' },
    archivedEvidenceFiles: { type: 'array', items: { type: 'string' } },
    possibleDuplicates: { type: 'array', items: possibleDuplicateSchema },
    warning: { type: 'string' },
  },
};
export const builtinTools = [
  {
    name: 'list_projects',
    executor: 'list_projects',
    description: '列出当前用户可访问的安全测试项目，支持按名称搜索和归档状态过滤。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 200 },
        includeArchived: { type: 'boolean', default: false },
      },
      additionalProperties: false,
    },
    structuredOutputSchema: {
      type: 'object',
      properties: { projects: { type: 'array', items: projectSummarySchema } },
      required: ['projects'],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'get_project',
    executor: 'get_project',
    description: '读取指定项目的基础信息、关联网站、事实数量和漏洞数量。',
    parameters: {
      type: 'object',
      properties: { projectId: { type: 'string', minLength: 1 } },
      required: ['projectId'],
      additionalProperties: false,
    },
    structuredOutputSchema: projectSummarySchema,
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'create_project',
    executor: 'create_project',
    description:
      '创建安全测试项目，支持名称、单个或多个可选关联目标（allowedTargets）与备注说明。创建前应先用 list_projects 检查是否已存在同名或同目标域名的项目；若已存在同类活跃项目将自动复用并合并目标。若当前会话尚未绑定项目，创建或复用后会自动将当前会话绑定到该项目。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 200 },
        endpoint: { type: 'string', maxLength: 2048, default: '' },
        allowedTargets: {
          type: 'array',
          items: { type: 'string', maxLength: 2048 },
          maxItems: 200,
        },
        remark: { type: 'string', maxLength: 10000, default: '' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    structuredOutputSchema: projectSummarySchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'bind_conversation_project',
    executor: 'bind_conversation_project',
    description:
      '将当前会话绑定到指定项目。当用户在独立对话（未绑定项目）中明确提到要测试或操作某个已有项目时，先用 list_projects 找到 projectId，再调用本工具绑定；绑定后后续保存漏洞、事实、情报与资料均自动归属该项目，且下一轮会自动注入项目目标、约束与情报库。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, description: '要绑定的目标项目 ID' },
        force: {
          type: 'boolean',
          default: false,
          description: '若当前会话已绑定其他项目，仅在用户明确要求切换时传 true',
        },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'update_project',
    executor: 'update_project',
    description:
      '更新指定项目的名称、关联目标列表（allowedTargets 全量覆盖或 addTargets 追加新站点）、备注说明或归档状态。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1, maxLength: 200 },
        endpoint: { type: 'string', maxLength: 2048 },
        allowedTargets: {
          type: 'array',
          items: { type: 'string', maxLength: 2048 },
          maxItems: 200,
        },
        addTargets: {
          type: 'array',
          items: { type: 'string', maxLength: 2048 },
          maxItems: 200,
        },
        remark: { type: 'string', maxLength: 10000 },
        archived: { type: 'boolean' },
      },
      required: ['projectId'],
      additionalProperties: false,
      minProperties: 2,
    },
    structuredOutputSchema: projectSummarySchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'get_project_report_context',
    executor: 'get_project_report_context',
    description:
      '获取指定项目的报告原始数据（项目信息、漏洞明细、活跃事实、关系图谱及项目资料清单），并自动将完整 JSON 落盘至工作区 .tmp/report-context.json；数据较大时默认返回紧凑摘要与文件路径，供报告撰写 Agent 或脚本直接读取磁盘 JSON 处理，避免撑爆上下文。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        targetHost: { type: 'string', maxLength: 255 },
        severities: {
          type: 'array',
          items: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
          maxItems: 5,
        },
        findingIds: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          maxItems: 2000,
        },
        includeFacts: { type: 'boolean', default: true },
        inline: {
          type: 'boolean',
          default: false,
          description:
            '是否强制在返回值中内联全部完整证据与事实正文；默认 false（超出 24 KB 时自动返回摘要与 .tmp/report-context.json 路径）。',
        },
      },
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'list_report_templates',
    executor: 'list_report_templates',
    description: '列出所有已上传的 Word 报告模板（标题、描述、文件名与结构摘要）。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'inspect_report_template',
    executor: 'inspect_report_template',
    description:
      '读取指定 Word 报告模板的量化内容规范（markdownSpec）、排版规则（exportRules）、首次优化状态（aiOptimized）、章节/表格结构摘要以及最近的评审与修订记录（recentReviews）。',
    parameters: {
      type: 'object',
      properties: {
        templateId: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'update_report_template',
    executor: 'update_report_template',
    description:
      '经用户批准后修改已有报告模板的内容规范（markdownSpec）、说明或排版规则，并记录修订快照。',
    parameters: {
      type: 'object',
      properties: {
        templateId: { type: 'string', minLength: 1 },
        description: { type: 'string', maxLength: 4000 },
        markdownSpec: { type: 'string', maxLength: 200000 },
        exportRules: {
          type: 'object',
          properties: {
            fontFamily: { type: 'string', maxLength: 120 },
            headingColor: { type: 'string', maxLength: 40 },
            tableHeaderBg: { type: 'string', maxLength: 40 },
            pageHeader: { type: 'string', maxLength: 240 },
            pageFooter: { type: 'string', maxLength: 240 },
          },
          additionalProperties: false,
        },
        changeSummary: { type: 'string', minLength: 1, maxLength: 300 },
      },
      required: ['templateId', 'changeSummary'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: false,
    requiresApproval: true,
    scopeRequired: false,
  },
  {
    name: 'comment_report_template',
    executor: 'comment_report_template',
    description:
      '在指定报告模板的评审面板中留下一条 Review 评论或改进建议（不直接修改模板内容），供人工审阅或后续优化参考。',
    parameters: {
      type: 'object',
      properties: {
        templateId: { type: 'string', minLength: 1 },
        summary: { type: 'string', minLength: 1, maxLength: 200 },
        content: { type: 'string', minLength: 1, maxLength: 4000 },
      },
      required: ['templateId', 'summary', 'content'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'publish_report_version',
    executor: 'publish_report_version',
    description:
      '将撰写的 Markdown 报告内容发布到当前项目的「报告」Tab 下，并立即使用内置纯 Node 引擎渲染生成 Word (.docx) 产物，返回 hasDocx、版本号与自动质检摘要（章节数、表格数、未替换占位符）。若当前会话尚未关联报告记录，将自动新建并发布 v1；支持通过 wordFields 填充模板封面/保留页字段。',
    parameters: {
      type: 'object',
      properties: {
        reportId: { type: 'string', minLength: 1 },
        title: { type: 'string', minLength: 1, maxLength: 200 },
        templateId: { type: 'string', minLength: 1 },
        markdownContent: { type: 'string', maxLength: 2000000 },
        markdownPath: { type: 'string', maxLength: 500 },
        docxPath: { type: 'string', maxLength: 500 },
        wordFields: {
          type: 'object',
          additionalProperties: { type: 'string', maxLength: 500 },
        },
        changeSummary: { type: 'string', maxLength: 500, default: 'AI 生成新版本' },
      },
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'inspect_report_version',
    executor: 'inspect_report_version',
    description:
      '读取指定报告版本的 Markdown 正文、Word (.docx) 生成状态及结构质检结果（章节数、表格数、未替换占位符），便于 AI 自检或针对已有版本做局部修订。不传 reportId/versionId 时默认读取当前会话关联报告的最新版本。',
    parameters: {
      type: 'object',
      properties: {
        reportId: { type: 'string', minLength: 1 },
        versionId: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'export_project_report',
    executor: 'export_project_report',
    description:
      '按自定义标题、目标站点（targetHost）、严重程度或指定漏洞/事实 ID 选择性导出项目安全评估报告（Markdown / JSON / 证据归档 ZIP），生成可下载附件并同时写入工作区 output/ 目录，可选同步归档到项目资料库。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        title: { type: 'string', maxLength: 200 },
        format: {
          type: 'string',
          enum: ['markdown', 'json', 'archive'],
          default: 'markdown',
        },
        targetHost: { type: 'string', maxLength: 255 },
        severities: {
          type: 'array',
          items: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
          maxItems: 5,
        },
        findingIds: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          maxItems: 2000,
        },
        factIds: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          maxItems: 5000,
        },
        includeFacts: { type: 'boolean', default: false },
        saveToProjectFiles: { type: 'boolean', default: false },
      },
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'list_project_files',
    executor: 'list_project_files',
    description:
      '查看指定项目资料库中的所有共享文件（如 APK、源码包、接口文档、流量包等）；不传 projectId 时默认查看当前会话绑定的项目。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
      },
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'mount_project_files',
    executor: 'mount_project_files',
    description:
      '将指定项目资料库的文件挂载到当前会话工作区的 project-assets/ 目录（若为其他项目则挂载至 project-assets/external/<projectId>/），便于跨项目或独立会话直接读取和分析。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        fileIds: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          maxItems: 50,
        },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'save_project_file',
    executor: 'save_project_file',
    description:
      '将当前会话工作区中生成或分析得到的文件（如 output/ 下的报告、脚本、清单等）保存到指定项目的资料库（project_files），使其跨会话持久化并在项目资料库中可见可下载；不传 projectId 时默认保存到当前会话绑定的项目。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        sourcePath: { type: 'string', minLength: 1, maxLength: 500 },
        filename: { type: 'string', minLength: 1, maxLength: 255 },
        note: { type: 'string', maxLength: 500 },
      },
      required: ['sourcePath'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'ask_user',
    executor: 'ask_user',
    description:
      '当执行遇到关键决策分叉、多目标优先级选择、或缺失必要用户输入（如测试账号、验证码、授权范围确认）时，向用户发起结构化选择题或自定义输入提问并暂停等待回答；用户提交后结果会原样返回。',
    parameters: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 1, maxLength: 64 },
              question: { type: 'string', minLength: 1, maxLength: 1000 },
              multiSelect: { type: 'boolean', default: false },
              allowCustom: { type: 'boolean', default: true },
              options: {
                type: 'array',
                minItems: 0,
                maxItems: 8,
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', minLength: 1, maxLength: 200 },
                    description: { type: 'string', maxLength: 400 },
                  },
                  required: ['label'],
                  additionalProperties: false,
                },
              },
            },
            required: ['question'],
            additionalProperties: false,
          },
        },
      },
      required: ['questions'],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'update_task_progress',
    executor: 'task_progress',
    description:
      '仅用于明确的多阶段长任务（3 个及以上阶段）：创建或更新结构化任务进度与各阶段关键结论摘要。首次建表传完整 steps；后续只需更新个别阶段状态或摘要时，优先传 patchSteps 按 id 增量合并，无需重传全量 steps。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '任务总标题（简短明确）' },
        goal: { type: 'string', description: '核心目标与边界约束摘要（1-2句话）' },
        clear: { type: 'boolean', description: '设为 true 时清空当前会话的任务进度' },
        steps: {
          type: 'array',
          description: '完整阶段列表（首次建立或整体重排时使用，3-8 步为宜）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '阶段唯一标识（如 step-1）' },
              title: { type: 'string', description: '阶段名称（2-12字）' },
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'done', 'skipped', 'failed'],
              },
              summary: {
                type: 'string',
                description: '阶段完成或中断后的关键结论、产物路径或遗留问题摘要（1-2句）',
              },
            },
            required: ['id', 'title', 'status'],
            additionalProperties: false,
          },
        },
        patchSteps: {
          type: 'array',
          description: '增量更新单步或多步进度（按 id 原地合并已有步骤，不存在时追加，无需重传全量 steps）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '要更新的阶段唯一标识（如 step-2）' },
              title: { type: 'string', description: '可选：更新阶段名称' },
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'done', 'skipped', 'failed'],
              },
              summary: {
                type: 'string',
                description: '可选：更新阶段结论摘要',
              },
            },
            required: ['id'],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'list_project_facts',
    executor: 'list_project_facts',
    description:
      '读取指定项目的可用事实及其入边、出边关系；默认仅返回紧凑摘要（不含完整 body）以节省上下文；如需单条完整正文，请传 factId 或 factKey，或显式传 includeBody=true。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        factId: { type: 'string', minLength: 1, description: '指定单条事实 ID（自动返回完整 body）。' },
        factKey: { type: 'string', minLength: 1, description: '指定单条事实键 factKey（自动返回完整 body）。' },
        query: { type: 'string', maxLength: 200 },
        includeDeprecated: { type: 'boolean', default: false },
        graphLayer: { type: 'string', enum: ['asset', 'exploration'] },
        nodeKind: {
          type: 'string',
          enum: ['goal', 'intent', 'fact', 'finding'],
        },
        explorationState: {
          type: 'string',
          enum: ['unexplored', 'testing', 'confirmed', 'ruled_out', 'blocked'],
        },
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 200,
          default: 50,
          description: '最多返回的条数（默认 50，最大 200）。',
        },
        includeBody: {
          type: 'boolean',
          default: false,
          description: '是否返回完整正文 body；默认 false 仅返回摘要与元数据，传 factId/factKey 时自动为 true。',
        },
      },
      additionalProperties: false,
    },
    structuredOutputSchema: {
      type: 'object',
      properties: { facts: { type: 'array', items: factSchema } },
      required: ['facts'],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'load_skill',
    executor: 'load_skill',
    description: '读取可用技能目录中指定 skillId 的完整指令，供当前主 Agent 使用。',
    parameters: {
      type: 'object', properties: { skillId: { type: 'string' } },
      required: ['skillId'], additionalProperties: false,
    },
    structuredOutputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        instructions: { type: 'string' },
        directory: { type: 'string' },
        entrypoint: { type: 'string' },
        digest: { type: 'string' },
        rootPath: { type: 'string' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              type: { type: 'string' },
              size: { type: 'number' },
              contentType: { type: 'string' },
              updatedAt: { type: 'string' },
            },
            required: ['path', 'type', 'size', 'contentType', 'updatedAt'],
            additionalProperties: false,
          },
        },
        updatedAt: { type: 'string' },
      },
      required: [
        'id',
        'name',
        'description',
        'instructions',
        'directory',
        'entrypoint',
        'digest',
        'rootPath',
        'files',
      ],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'save_finding',
    executor: 'save_finding',
    description:
      '将有证据支持的漏洞发现保存到指定项目（不传 projectId 时使用当前会话项目）。规范：evidence 仅填精炼的核心请求/响应片段与验证结论（≤12000 字符），完整原始大报文请先写入工作区 .tmp/（或 /tmp/）再通过 evidenceFiles 传入，系统将自动归档至 output/evidence/。返回的 id / findingId 用于 update_finding 或 save_project_fact(relatedVulnerabilityId)；图谱建边请使用 save_project_fact 返回的 factKey。若同项目存在高度相似漏洞，将在 possibleDuplicates 中提示。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        title: { type: 'string' },
        description: { type: 'string' },
        severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
        target: { type: 'string' },
        evidence: {
          type: 'string',
          description:
            '精炼的核心证据摘要（≤12000 字符，超长完整报文请走 evidenceFiles）。请使用标准 Markdown 分节编写：每个验证步骤/对照实验用 `### 1. ...` 小标题区分并保留空行；HTTP 报文、JSON 或命令输出放进 ```http / ```json / ```text 代码块；关键结论用简洁要点列出。',
        },
        evidenceFiles: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          maxItems: 10,
          description: '可选：关联的原始大报文/截图路径（如 .tmp/...、.tool-outputs/...、output/... 或 /tmp/...），将自动归档并挂载。',
        },
        recommendation: { type: 'string' },
        reproduction_steps: { type: 'string' },
      },
      required: ['title', 'description', 'severity', 'evidence'],
      additionalProperties: false,
    },
    structuredOutputSchema: findingMutationResultSchema,
    readOnly: false,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'save_project_fact',
    executor: 'save_fact',
    description: '幂等保存指定项目的可复用事实；项目、摘要和正文相同的记录会复用已有事实。不传 projectId 时保存到当前会话绑定的项目。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        summary: { type: 'string', description: '简明摘要（必填）。' },
        body: { type: 'string', description: '详细正文与证据（可选，省略或留空时自动回退为 summary）。' },
        category: {
          type: 'string',
          enum: [
            'target',
            'auth',
            'infra',
            'business',
            'finding',
            'chain',
            'exploit',
            'poc',
            'note',
          ],
        },
        confidence: { type: 'string', enum: ['tentative', 'confirmed'] },
        graphLayer: {
          type: 'string',
          enum: ['asset', 'exploration'],
          description: '图谱层级：asset（资产节点）或 exploration（探索假设/证据节点），默认 exploration。',
        },
        nodeKind: {
          type: 'string',
          enum: ['goal', 'intent', 'fact', 'finding'],
          description:
            '探索链路节点语义类型：goal（AI 拆解的战术子目标）、intent（当前验证意图/假设）、fact（已观测事实，默认）、finding（漏洞发现节点）。',
        },
        explorationState: {
          type: 'string',
          enum: ['unexplored', 'testing', 'confirmed', 'ruled_out', 'blocked'],
          description: '探索状态机：unexplored / testing / confirmed / ruled_out / blocked。',
        },
        attributes: {
          type: 'object',
          description: '可选结构化属性（如 host/port/url/method/priority/nextHint/blocker 等）。',
        },
        relatedVulnerabilityId: {
          type: 'string',
          minLength: 1,
          description: '可选，将事实直接关联到同项目中的漏洞记录。',
        },
      },
      required: ['summary', 'category'],
      additionalProperties: false,
    },
    structuredOutputSchema: factMutationResultSchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'update_project_fact',
    executor: 'update_project_fact',
    description: '更新指定事实的摘要、正文、类别、置信度、探索状态、置顶标记或关联漏洞；支持通过 factId 或 factKey 定位目标事实。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        factId: { type: 'string', minLength: 1, description: '事实 ID（与 factKey 二选一）' },
        factKey: { type: 'string', minLength: 1, description: '事实键（如 FACT-xxxx / INTENT-xxxx / asset:...，与 factId 二选一）' },
        summary: { type: 'string', minLength: 1, maxLength: 1000 },
        body: { type: 'string', maxLength: 200000 },
        category: {
          type: 'string',
          enum: ['target', 'auth', 'infra', 'business', 'finding', 'chain', 'exploit', 'poc', 'note'],
        },
        confidence: { type: 'string', enum: ['tentative', 'confirmed'] },
        status: { type: 'string', enum: ['active', 'deprecated'] },
        graphLayer: { type: 'string', enum: ['asset', 'exploration'] },
        nodeKind: {
          type: 'string',
          enum: ['goal', 'intent', 'fact', 'finding'],
        },
        explorationState: {
          type: 'string',
          enum: ['unexplored', 'testing', 'confirmed', 'ruled_out', 'blocked'],
        },
        attributes: { type: 'object' },
        pinned: { type: 'boolean' },
        relatedVulnerabilityId: {
          type: ['string', 'null'],
          description: '关联到同项目中的漏洞记录（填 save_finding 返回的 id）；传 null 可解除关联。',
        },
      },
      additionalProperties: false,
      minProperties: 2,
    },
    structuredOutputSchema: factMutationResultSchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'delete_project_fact',
    executor: 'delete_project_fact',
    description: '永久删除指定项目中的单条事实（支持通过 factId 或 factKey 定位），仅在用户明确要求或记录无效时使用。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        factId: { type: 'string', minLength: 1, description: '事实 ID（与 factKey 二选一）' },
        factKey: { type: 'string', minLength: 1, description: '事实键（与 factId 二选一）' },
      },
      additionalProperties: false,
      minProperties: 1,
    },
    structuredOutputSchema: factMutationResultSchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'upsert_asset_node',
    executor: 'upsert_asset_node',
    description:
      '幂等写入或合并项目「资产图谱」节点（域名、IP、端口、服务、Web/API 端点等）。按规范化 assetKey 自动去重，支持记录结构化 attributes 与探索状态（unexplored/testing/confirmed/ruled_out/blocked）。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        assetKey: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: '可选规范键（如 asset:api:POST:/v1/orders）；不传时由 kind + identifier 自动生成。',
        },
        kind: {
          type: 'string',
          enum: ['domain', 'ip', 'port', 'service', 'endpoint', 'api', 'param', 'repo', 'app'],
          description: '资产类型。',
        },
        identifier: {
          type: 'string',
          minLength: 1,
          maxLength: 500,
          description: '资产唯一标识（如 https://api.example.com/v1/users 或 10.0.0.1:443）。',
        },
        summary: { type: 'string', maxLength: 1000, description: '简短摘要；不传时自动生成。' },
        body: { type: 'string', maxLength: 200000, description: '补充说明或扫描证据。' },
        explorationState: {
          type: 'string',
          enum: ['unexplored', 'testing', 'confirmed', 'ruled_out', 'blocked'],
          default: 'unexplored',
        },
        confidence: { type: 'string', enum: ['tentative', 'confirmed'], default: 'confirmed' },
        attributes: {
          type: 'object',
          description: '结构化资产属性（host/port/method/url/statusCode/tech/authRequired 等），会与已有属性合并。',
        },
      },
      required: ['kind', 'identifier'],
      additionalProperties: false,
    },
    structuredOutputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        factKey: { type: 'string' },
        projectId: { type: 'string' },
        saved: { type: 'boolean' },
        updated: { type: 'boolean' },
      },
      required: ['id', 'factKey', 'projectId'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'get_graph_frontier',
    executor: 'get_graph_frontier',
    description:
      '获取当前项目双图谱（资产图谱 + 探索图谱）的紧凑前线态势：待探索资产、进行中/受阻假设以及近期已排除的负结果摘要，便于高效规划下一步动作并避免重复探测。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        limit: { type: 'number', minimum: 1, maximum: 100, default: 25 },
      },
      additionalProperties: false,
    },
    structuredOutputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        stats: {
          type: 'object',
          properties: {
            totalAssets: { type: 'number' },
            unexploredAssets: { type: 'number' },
            testingAssets: { type: 'number' },
            activeHypotheses: { type: 'number' },
            confirmedNodes: { type: 'number' },
            ruledOutNodes: { type: 'number' },
            blockedNodes: { type: 'number' },
            intentCount: { type: 'number' },
            activeIntents: { type: 'number' },
          },
          required: [
            'totalAssets',
            'unexploredAssets',
            'testingAssets',
            'activeHypotheses',
            'confirmedNodes',
            'ruledOutNodes',
            'blockedNodes',
            'intentCount',
            'activeIntents',
          ],
          additionalProperties: false,
        },
        unexploredAssets: { type: 'array', items: { type: 'object' } },
        activeHypotheses: { type: 'array', items: { type: 'object' } },
        ruledOutSummary: { type: 'array', items: { type: 'object' } },
      },
      required: ['projectId', 'stats', 'unexploredAssets', 'activeHypotheses', 'ruledOutSummary'],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'list_project_fact_edges',
    executor: 'list_project_fact_edges',
    description:
      '读取项目事实之间的有向关系，可按事实 ID、事实键或文本筛选；不传 projectId 时使用当前会话绑定的项目。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        factId: { type: 'string', minLength: 1 },
        factKey: { type: 'string', minLength: 1 },
        query: { type: 'string', maxLength: 200 },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 },
      },
      additionalProperties: false,
    },
    structuredOutputSchema: {
      type: 'object',
      properties: { edges: { type: 'array', items: factEdgeSchema } },
      required: ['edges'],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'create_project_fact_edge',
    executor: 'create_project_fact_edge',
    description:
      '在两个同项目事实之间建立有证据支持的有向关系（两端分别支持传 factKey 或 factId）；相同关系重复创建时返回已有记录。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        sourceFactKey: { type: 'string', minLength: 1, description: '起点事实键（与 sourceFactId 二选一）' },
        sourceFactId: { type: 'string', minLength: 1, description: '起点事实 ID（与 sourceFactKey 二选一）' },
        targetFactKey: { type: 'string', minLength: 1, description: '终点事实键（与 targetFactId 二选一）' },
        targetFactId: { type: 'string', minLength: 1, description: '终点事实 ID（与 targetFactKey 二选一）' },
        edgeType: factEdgeType,
        description: { type: 'string', maxLength: 10000 },
      },
      required: ['edgeType'],
      additionalProperties: false,
    },
    structuredOutputSchema: factEdgeMutationSchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'update_project_fact_edge',
    executor: 'update_project_fact_edge',
    description: '更新项目事实关系的类型或说明，至少提供一个可更新字段。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        edgeId: { type: 'string', minLength: 1 },
        edgeType: factEdgeType,
        description: { type: 'string', maxLength: 10000 },
      },
      required: ['edgeId'],
      additionalProperties: false,
      minProperties: 2,
    },
    structuredOutputSchema: factEdgeMutationSchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'delete_project_fact_edge',
    executor: 'delete_project_fact_edge',
    description: '永久删除项目事实之间不再成立的指定关系。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        edgeId: { type: 'string', minLength: 1 },
      },
      required: ['edgeId'],
      additionalProperties: false,
    },
    structuredOutputSchema: factEdgeMutationSchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'list_project_findings',
    executor: 'list_project_findings',
    description:
      '读取指定项目的漏洞记录；不传 projectId 时使用当前会话绑定的项目。默认仅返回紧凑摘要（省略完整 evidence/修复建议/复现步骤）以节省上下文，也支持通过 fields 指定只返回所需字段（如 ["id","title","severity","status"]）；需查看单条完整详情时请传 findingId，或显式传 includeDetails: true。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        findingId: { type: 'string', minLength: 1, description: '指定单条漏洞 ID，传入后自动返回完整详情。' },
        includeDetails: {
          type: 'boolean',
          description: '是否返回完整 description/evidence/recommendation/reproductionSteps（默认 false）。',
        },
        fields: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'id',
              'projectId',
              'title',
              'description',
              'severity',
              'status',
              'target',
              'evidence',
              'recommendation',
              'reproductionSteps',
              'evidenceBytes',
              'detailsIncluded',
              'updatedAt',
            ],
          },
          maxItems: 13,
          description: '可选：按需裁剪返回字段（id 始终保留），大幅压缩列表体积。',
        },
        query: { type: 'string', maxLength: 200 },
        status: {
          type: 'string',
          enum: ['open', 'confirmed', 'fixed', 'ignored', 'false_positive'],
        },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    structuredOutputSchema: {
      type: 'object',
      properties: { findings: { type: 'array', items: findingSchema } },
      required: ['findings'],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'update_finding',
    executor: 'update_finding',
    description: '更新指定漏洞的状态、标题、描述、证据、复现步骤或修复建议；支持单独传 evidenceFiles 追加原始证据文件而不覆盖原有 evidence。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        findingId: { type: 'string', minLength: 1 },
        title: { type: 'string', minLength: 1, maxLength: 1000 },
        description: { type: 'string', maxLength: 200000 },
        severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
        status: { type: 'string', enum: ['open', 'confirmed', 'fixed', 'ignored', 'false_positive'] },
        target: { type: 'string', maxLength: 2048 },
        evidence: {
          type: 'string',
          maxLength: 200000,
          description:
            '使用标准 Markdown 分节编写的核心验证证据（`### 1. ...` 小标题 + 空行分隔 + 代码块包裹报文/命令输出）；完整大报文请走 evidenceFiles。',
        },
        evidenceFiles: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          maxItems: 10,
          description: '可选：补充关联的原始证据文件路径（可单独传入，自动归档并追加在 evidence 末尾）。',
        },
        recommendation: { type: 'string', maxLength: 200000 },
        reproduction_steps: { type: 'string', maxLength: 200000 },
      },
      required: ['findingId'],
      additionalProperties: false,
      minProperties: 2,
    },
    structuredOutputSchema: findingMutationResultSchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'delete_finding',
    executor: 'delete_finding',
    description: '永久删除指定项目中的单条漏洞记录，仅在用户明确要求或记录无效时使用。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        findingId: { type: 'string', minLength: 1 },
      },
      required: ['findingId'],
      additionalProperties: false,
    },
    structuredOutputSchema: mutationResultSchema,
    readOnly: false,
    replaySafe: false,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'web_search',
    executor: 'web_search',
    description:
      '通过平台配置的联网搜索引擎（DuckDuckGo / Tavily / Brave / DeepSeek）检索公网安全情报、CVE 详情、PoC 线索或技术文档，返回标题、链接与摘要列表。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 300, description: '搜索关键词或 CVE 编号' },
        count: { type: 'number', minimum: 1, maximum: 10, default: 5, description: '返回结果数量（1-10）' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'web_fetch',
    executor: 'web_fetch',
    description:
      '抓取指定公网 HTTP/HTTPS 页面正文（自动去除脚本/样式标签并提取可读文本），用于阅读搜索到的 CVE 公告、漏洞分析文章或官方文档；禁止访问内网或回环地址。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', minLength: 8, maxLength: 2048, description: '公网 HTTP/HTTPS 页面地址' },
        maxChars: { type: 'number', minimum: 500, maximum: 30000, default: 12000, description: '最大返回字符数' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'unlock_deferred_tools',
    executor: 'unlock_deferred_tools',
    description:
      '按名称或关联技能动态解锁当前会话中的延迟加载工具（Deferred Tools），返回其完整参数 Schema 并在后续轮次直接开放调用。',
    parameters: {
      type: 'object',
      properties: {
        names: {
          type: 'array',
          items: { type: 'string', minLength: 1, maxLength: 200 },
          maxItems: 30,
          description: '要解锁的延迟工具名称列表',
        },
        skillName: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: '可选：按技能名称批量解锁绑定到该技能的延迟工具',
        },
      },
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'upsert_project_goal',
    executor: 'upsert_project_goal',
    description:
      '为当前项目创建或幂等更新一条「最终可交付/可核验的评估目标」（禁止把信息收集或扫描步骤当作目标）。项目下所有对话与子 Agent 共享读写该目标。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        goalId: { type: 'string', minLength: 1, description: '可选：更新已有目标时传入目标 ID' },
        title: { type: 'string', minLength: 1, maxLength: 300, description: '目标描述' },
        vulnClass: { type: 'string', maxLength: 120, description: '可选：对应漏洞分类' },
        status: { type: 'string', enum: ['open', 'met', 'abandoned'], default: 'open' },
        priority: { type: 'number', minimum: 1, maximum: 10, default: 5 },
        linkedFindingIds: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      },
      required: ['title'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'update_project_goal',
    executor: 'update_project_goal',
    description: '更新项目中已有评估目标的状态（open / met / abandoned）、优先级或关联漏洞 ID。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        goalId: { type: 'string', minLength: 1 },
        status: { type: 'string', enum: ['open', 'met', 'abandoned'] },
        priority: { type: 'number', minimum: 1, maximum: 10 },
        linkedFindingIds: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      },
      required: ['goalId'],
      additionalProperties: false,
      minProperties: 2,
    },
    readOnly: false,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'set_project_constraints',
    executor: 'set_project_constraints',
    description:
      '登记当前项目的操作边界约束（allow 允许 / deny 禁止，如“禁止对生产库执行写操作”“仅允许测试 api.example.com”）。约束必须自包含具体域名或 IP，严禁使用“当前目标”等指代词。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        constraints: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['allow', 'deny'] },
              text: { type: 'string', minLength: 1, maxLength: 600 },
            },
            required: ['kind', 'text'],
            additionalProperties: false,
          },
        },
      },
      required: ['constraints'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'save_project_intelligence',
    executor: 'save_project_intelligence',
    description:
      '将渗透中发现的高价值凭据（credential，如账号密码/JWT/AKSK/Cookie）、敏感数据（sensitive_data）或关键线索（lead）写入独立的项目情报库；按内容指纹自动去重，且免疫图谱冷压缩永不丢失。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        kind: { type: 'string', enum: ['credential', 'lead', 'sensitive_data'] },
        title: { type: 'string', minLength: 1, maxLength: 300 },
        content: { type: 'string', minLength: 1, maxLength: 20000 },
        evidence: { type: 'string', maxLength: 50000 },
        confidence: { type: 'string', enum: ['observed', 'inferred'], default: 'observed' },
        assetKeys: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      },
      required: ['kind', 'title', 'content'],
      additionalProperties: false,
    },
    readOnly: false,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
  {
    name: 'list_project_intelligence',
    executor: 'list_project_intelligence',
    description:
      '只读查询项目情报库中已沉淀的凭据（credential）、敏感数据（sensitive_data）或关键线索（lead），支持按 kind 或关键词过滤；不传 projectId 时查询当前会话绑定的项目。',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1 },
        kind: { type: 'string', enum: ['credential', 'lead', 'sensitive_data'] },
        query: { type: 'string', maxLength: 200 },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
      },
      additionalProperties: false,
    },
    readOnly: true,
    replaySafe: true,
    requiresApproval: false,
    scopeRequired: false,
  },
];

/** Workers can produce local evidence, while project mutations belong to the coordinator. */
export function isWorkerToolAllowed(
  name: string,
  configuration?: { readOnly?: boolean; adapter?: string },
): boolean {
  if (['dispatch_workers', 'ask_user', 'update_task_progress', 'unlock_deferred_tools'].includes(name))
    return false;
  if (nativeTools.some((tool) => tool.name === name) || browserNativeDefinitions.some((tool) => tool.name === name))
    return true;
  const builtin = builtinTools.find((tool) => tool.name === name);
  if (builtin && builtin.readOnly !== true) return false;
  return configuration ? configuration.readOnly === true : builtin?.readOnly === true;
}
