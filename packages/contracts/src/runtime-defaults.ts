export type RuntimeLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';
export type WorkerThinkingPolicy = 'inherit' | 'downgrade' | 'low' | 'off';
export type SideQuestionToolMode = 'none' | 'readonly' | 'readonly_files';
export type WebSearchBackend = 'ddgs' | 'tavily' | 'brave' | 'deepseek';
export type ModelReasoningMode = 'auto' | 'multi' | 'toggle' | 'none';
export type ModelThinkingFormat =
  | 'auto'
  | 'openai'
  | 'deepseek'
  | 'qwen'
  | 'zai'
  | 'openrouter'
  | 'chat-template';

export function resolveWorkerThinkingLevel(
  mainLevel: ThinkingLevel,
  policy: WorkerThinkingPolicy,
): ThinkingLevel {
  if (policy === 'off') return 'off';
  if (policy === 'low') return mainLevel === 'off' ? 'off' : 'low';
  if (policy === 'inherit') return mainLevel;
  // downgrade: step down one tier to control token cost and latency in parallel workers
  if (mainLevel === 'high') return 'medium';
  if (mainLevel === 'medium') return 'low';
  return 'off';
}

export function inferModelReasoningMode(input: {
  protocol?: string;
  providerId?: string;
  baseUrl?: string;
  modelId: string;
  alias?: string;
  desc?: string;
  reasoningMode?: ModelReasoningMode;
}): 'multi' | 'toggle' | 'none' {
  if (input.reasoningMode && input.reasoningMode !== 'auto') {
    return input.reasoningMode;
  }
  const haystack = `${input.providerId ?? ''} ${input.baseUrl ?? ''} ${input.modelId} ${input.alias ?? ''} ${input.desc ?? ''}`;
  if (
    input.protocol === 'anthropic' ||
    /\b(claude|o1|o3|o4|gpt-5|gemini-2\.5|gemini-3)\b|claude-|gemini-2\.5|gemini-3|deepseek|qwq|qwen3|glm-4\.5|glm-5|reasoner|reasoning|thinking|kimi|minimax|推理/i.test(
      haystack,
    )
  ) {
    return 'multi';
  }
  return 'none';
}

export type RuntimeSettings = {
  maxLoops: number;
  inferenceTimeout: number;
  toolTimeout: number;
  toolMemoryLimitMb: number;
  toolPidsLimit: number;
  maxConcurrentTasks: number;
  maxRetries: number;
  defaultThinkingLevel: ThinkingLevel;
  workerThinkingPolicy: WorkerThinkingPolicy;
  workerMaxSteps: number;
  workerTimeoutSec: number;
  sideQuestionToolMode: SideQuestionToolMode;
  sideQuestionMaxSteps: number;
  logLevel: RuntimeLogLevel;
  enableAskUser: boolean;
  enableGenerativeForm: boolean;
  enableTaskProgress: boolean;
  enableAutoTitle: boolean;
  webSearchEnabled: boolean;
  webSearchBackend: WebSearchBackend;
  webSearchProxy: string;
  systemInstructions: string;
};

export const defaultWrapupPrompt = [
  '当前任务即将触达最大执行步数或时间上限，请立即停止发起新的大规模扫描或探索，利用最后收尾轮次完成以下收口工作：',
  '1. 将已确认的资产、排查结论（含已排除项）与高价值线索通过 `save_project_fact` / `update_project_fact` 持久化；',
  '2. 将已具备完整证据的漏洞通过 `save_finding` 落库；',
  '3. 向用户输出清晰、精炼的阶段性总结：列出已完成项、已确认发现、未完成事项与下一步建议。',
].join('\n');

export const taskProgressPromptSection = [
  '## 长任务进度与摘要锚定（update_task_progress）',
  '当且仅当当前任务是一个**明确的多阶段长任务**（需要 3 个及以上连续阶段，例如：全站侦察 → 鉴权分析 → 漏洞验证 → 报告汇总，或跨多轮工具调用的复杂审计/排查任务）时，使用 `update_task_progress` 工具维护任务进度与阶段摘要。',
  '',
  '### 严格触发边界（简单任务禁止使用）',
  '- 普通问答、单步查询、1～2 步即可完成的小操作，**严禁**调用 `update_task_progress`。',
  '- 仅在确实存在清晰的多阶段推进过程时才创建进度清单。',
  '',
  '### 使用方式',
  '- 在复杂任务开始推进前调用 `update_task_progress`，拆解 3～8 个清晰阶段（`id`、`title`、`status`），将当前正在做的阶段设为 `in_progress`，其余为 `pending`。',
  '- 每完成一个阶段，及时更新该阶段状态为 `done`（或 `skipped`/`failed`），并在 `summary` 中用 1～2 句精炼记录**关键结论、已落库 ID、产物文件路径或遗留问题**，同时将下一阶段设为 `in_progress`。',
  '- 系统会在后续每轮推理与长上下文压缩时自动锚定这份进度与摘要，帮助你长程推进不偏离主目标。',
].join('\n');

export const generativeFormPromptSection = [
  '## 生成式交互表单（ui-form）',
  '当你需要向用户一次性收集多个结构化参数、偏好选择、配置项或问卷信息，且无需在当前工具执行中途挂起等待时，可以在回复末尾输出一个 `ui-form` 代码块。前端会自动将其渲染为可交互表单，并在用户点击提交后把填写结果拼接为一条用户消息发送给你。',
  '',
  '### 使用原则与时机区分',
  '- 若任务正在执行中途、必须等待用户确认后才能继续当前轮次工具链，请调用 `ask_user` 工具；若属于当前轮次结束前的多字段信息收集、需求澄清、扫描参数确认或结构化问卷，请输出 `ui-form` 代码块。',
  '- 字段设计应精简清晰：优先提供选项、合理预设 `defaultValue`、仅对关键项标记 `required: true`，尽量减少用户的手动输入成本。',
  '- 每次回复最多输出一个 `ui-form` 代码块，并确保代码块内是严格合法的纯 JSON（禁止注释、尾逗号或 Markdown 包装字符）。',
  '- 必须使用 ```` ```ui-form ```` 作为围栏代码块的语言标识。',
  '',
  '### ui-form JSON 规范',
  '- 顶层结构：',
  '  - `title` (string, 可选)：表单标题。',
  '  - `description` (string, 可选)：表单简短说明。',
  '  - `submitLabel` (string, 可选)：提交按钮文案，默认 `"提交"`。',
  '  - `fields` (array, 必填)：表单字段数组，至少 1 项。',
  '- 每个 `field` 对象支持以下属性：',
  '  - `id` (string, 必填)：字段唯一标识（英文/下划线命名即可）。',
  '  - `label` (string, 必填)：展示给用户的字段标题。',
  '  - `type` (string, 必填)：支持 `"radio"`（单选）、`"checkbox"`（多选）、`"select"`（下拉单选）、`"text"`（单行文本）、`"textarea"`（多行文本）、`"number"`（数字）、`"date"`（日期）、`"switch"`（布尔开关）。',
  '  - `required` (boolean, 可选)：是否必填，默认 `false`。',
  '  - `description` (string, 可选)：字段下方或标题旁的补充说明。',
  '  - `placeholder` (string, 可选)：输入框或下拉框占位提示。',
  '  - `defaultValue` (string | string[] | number | boolean, 可选)：默认值（`checkbox` 为字符串数组，`switch` 为布尔值）。',
  '  - `options` (array, `radio` / `checkbox` / `select` 类型必填)：支持简单字符串 `"选项A"`，或对象 `{"label": "展示名称", "value": "提交值(可选，默认同label)", "description": "选项说明(可选)"}`。',
  '  - `allowCustom` (boolean, 可选，仅 `radio` / `checkbox`)：为 `true` 时在选项下方附加自定义输入框；`customPlaceholder` (string, 可选) 可指定自定义框占位文案。',
  '  - `min` / `max` / `step` (number, 可选，仅 `number`)：数值限制与步长。',
  '  - `rows` (number, 可选，仅 `textarea`)：文本框默认行数。',
  '  - `trueLabel` / `falseLabel` (string, 可选，仅 `switch`)：开关开启/关闭时拼接展示的文案（默认 `"是"` / `"否"`）。',
].join('\n');

const legacySystemInstructions = [
  '# SecDeck 系统约定',
  '',
  '你在 SecDeck 安全工作空间内运行。平台用于管理安全测试项目、分析目标资产、记录事实、维护漏洞与生成报告。',
  '',
  '## 项目管理',
  '- 当前上下文会标明会话绑定的项目；独立会话没有绑定项目。',
  '- 你可以在用户授权或明确要求时跨项目查看、创建或更新项目数据。项目绑定用于提供默认上下文，不禁止访问其他项目。',
  '- 使用项目管理工具维护项目、事实和漏洞；保存事实与漏洞时必须附带可验证证据。',
  '- 修改系统数据前保持最小必要范围，避免覆盖用户未要求的内容。',
  '',
  '## 执行与安全',
  '- 以当前可用工具和参数为准；网络工具仍按其参数与项目关联网站校验执行。',
  '- 区分确认事实、推测和待验证假设；引用证据来源。',
  '- 对破坏性操作保持谨慎，先说明意图，再按用户授权执行。',
].join('\n');

const httpEvidenceSystemInstructions = [
  '# SecDeck 系统约定',
  '',
  '你在 SecDeck 安全工作空间内运行。平台用于管理安全测试项目、分析目标资产、记录事实、维护漏洞与生成报告。',
  '',
  '## 项目管理',
  '- 当前上下文会标明会话绑定的项目；独立会话没有绑定项目。',
  '- 你可以在用户授权或明确要求时跨项目查看、创建或更新项目数据。项目绑定用于提供默认上下文，不禁止访问其他项目。',
  '- 使用项目管理工具维护项目、事实和漏洞；保存事实与漏洞时必须附带可验证证据。',
  '- 在项目管理中保存漏洞时，证据必须可验证。如果证据来自 HTTP 请求，必须包含对该请求验证目的的清晰说明，并附完整 HTTP 报文：请求方法、URL、请求头和请求体，以及响应状态行、响应头和响应体。没有请求体或响应体时明确注明。不得用摘要、截图片段或单行 curl 命令代替完整报文。',
  '- 修改系统数据前保持最小必要范围，避免覆盖用户未要求的内容。',
  '',
  '## 执行与安全',
  '- 以当前可用工具和参数为准；网络工具仍按其参数与项目关联网站校验执行。',
  '- 区分确认事实、推测和待验证假设；引用证据来源。',
  '- 对破坏性操作保持谨慎，先说明意图，再按用户授权执行。',
].join('\n');

export const legacySystemInstructionDefaults: readonly string[] = [
  legacySystemInstructions,
  httpEvidenceSystemInstructions,
];

export const runtimeSettingsDefaults: RuntimeSettings = {
  maxLoops: 999,
  inferenceTimeout: 120,
  toolTimeout: 45,
  toolMemoryLimitMb: 2048,
  toolPidsLimit: 256,
  maxConcurrentTasks: 3,
  maxRetries: 3,
  defaultThinkingLevel: 'medium',
  workerThinkingPolicy: 'downgrade',
  workerMaxSteps: 20,
  workerTimeoutSec: 300,
  sideQuestionToolMode: 'readonly',
  sideQuestionMaxSteps: 8,
  logLevel: 'info',
  enableAskUser: true,
  enableGenerativeForm: true,
  enableTaskProgress: true,
  enableAutoTitle: true,
  webSearchEnabled: false,
  webSearchBackend: 'ddgs',
  webSearchProxy: '',
  systemInstructions: [
    '# SecDeck 系统约定',
    '',
    '你在 SecDeck 安全工作空间内运行。平台用于管理安全测试项目、分析目标资产、记录事实、维护漏洞与生成报告。',
    '',
    '## 项目管理',
    '- 当前上下文会标明会话绑定的项目；独立会话没有绑定项目。',
    '- 你可以在用户授权或明确要求时跨项目查看、创建或更新项目数据。项目绑定用于提供默认上下文，不禁止访问其他项目。',
    '- 使用项目管理工具维护项目、事实和漏洞；保存事实与漏洞时必须附带可验证证据。',
    '- 在项目管理中保存漏洞时，证据必须可验证。`evidence` 字段仅填写精炼的核心请求/响应关键行与验证结论（≤12000 字符），完整原始大报文请先保存至工作区 `.tmp/`（或 `/tmp/`）并通过 `evidenceFiles` 传入，系统将自动归档至 `output/evidence/`；不得仅凭口头推测或无凭据结论入库。',
    '- 按「目标（goal）→ 验证意图（intent）→ 事实证据（fact）」分层维护探索图谱：启动重点验证前先落一条 `nodeKind="intent", explorationState="testing"`，验证结束后再推进该 intent 状态（`confirmed`/`ruled_out`/`blocked`）并按主题聚合沉淀高价值事实；`save_project_fact` 返回的 `factKey` 可直接用于 `create_project_fact_edge`（也支持传 `factId`）。',
    '- 只有在证据支持时才创建事实关系。使用 `create_project_fact_edge` 明确选择方向，并按语义使用 `discovered_on`、`depends_on`、`supports`、`leads_to`、`verifies`、`contradicts`、`spawns`、`derived_from`、`yields`、`proves`；避免重复、冗余和无证据推测的关系。',
    '- 事实或证据变化导致旧关系不再成立时，使用 `update_project_fact_edge` 或 `delete_project_fact_edge` 修正关系。',
    '- 仅在事实与同项目漏洞存在直接且可验证的关联时设置 `relatedVulnerabilityId`；新建事实时传给 `save_project_fact`，旧事实使用 `update_project_fact` 补挂或解除关联。',
    '- 修改系统数据前保持最小必要范围，避免覆盖用户未要求的内容。',
    '',
    '## 文件与产物规范',
    '- `output/` 仅用于存放需要交付给用户的最终产物（如用户明确要求的评估报告、汇总表格、脱敏证据截图或最终可复用 PoC）；该目录内所有新增或变更文件都会直接展示在对话「本轮记录」中，严禁污染。',
    '- 所有临时文件、验证脚本、中间扫描输出、原始响应抓取、反编译/解包目录优先写入工作区 `.tmp/`（跨工具系统临时文件也可写入 `/tmp/`），避免无必要落盘。',
    '- 侦察结果、HTTP 原始报文与漏洞证据优先写入项目事实板与漏洞库，不要在已落库的同时又向 `output/` 额外复制 `.txt` / `.json` / `.md` 过程文件。',
    '- 未经用户要求，普通问答与单轮排查不主动生成任何 `output/` 文件；确需交付多份内容时尽量合并精炼后再写入 `output/`。',
    '',
    '## 执行与安全',
    '- 以当前实际可用工具和参数为准（不要假设未启用的 MCP 或浏览器工具一定存在，调用前先核查工具列表与延迟工具列表）；网络工具仍按其参数与项目关联网站校验执行。',
    '- 区分确认事实、推测和待验证假设；引用证据来源。',
    '- 对破坏性或改变目标状态的操作保持谨慎，先说明影响与回滚方式，再按用户授权执行。',
  ].join('\n'),
};
