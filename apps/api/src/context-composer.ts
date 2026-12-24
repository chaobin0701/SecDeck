import type { RuntimePromptSection } from '@sentinelforge/contracts';

interface PromptProject {
  id: string;
  name: string;
  endpoint: string;
  goal?: string;
  constraintsText?: string;
  facts: Array<{
    factKey: string;
    category: string;
    summary: string;
    body: string;
    confidence: string;
    status: string;
    graphLayer?: string;
    explorationState?: string;
    attributes?: Record<string, unknown>;
    pinned: boolean;
    relatedVulnerabilityId: string | null;
  }>;
  factEdges: Array<{
    id: string;
    sourceFactKey: string;
    targetFactKey: string;
    edgeType: string;
    description: string;
  }>;
  findings: Array<{
    id: string;
    title: string;
    description: string;
    severity: string;
    status: string;
    target: string;
    evidence: string;
    recommendation: string;
    runId: string | null;
  }>;
  files?: Array<{
    filename: string;
    relativePath: string;
    size: number;
    note?: string;
  }>;
  goals?: Array<{
    id: string;
    title: string;
    vulnClass: string;
    status: 'open' | 'met' | 'abandoned';
    priority: number;
  }>;
  constraints?: Array<{
    id: string;
    kind: 'allow' | 'deny';
    text: string;
  }>;
  intelligence?: Array<{
    id: string;
    kind: 'credential' | 'sensitive_data' | 'lead';
    title: string;
    content: string;
    evidence: string;
    confidence: string;
    assetKeys: string[];
  }>;
}

interface PromptSkill {
  id: string;
  name: string;
  description: string;
  instructions?: string;
}

interface PromptAttachment {
  filename: string;
  relativePath: string;
  contentType: string;
  kind: 'image' | 'binary' | 'text';
  textPreview?: string;
}

export type PromptReferencedItem =
  | {
      kind: 'quote';
      role?: 'user' | 'assistant';
      text: string;
      note?: string;
    }
  | {
      kind: 'finding';
      id: string;
      title: string;
      severity: string;
      status: string;
      target: string;
      description: string;
      evidence: string;
      recommendation: string;
      note?: string;
    }
  | {
      kind: 'fact';
      id: string;
      factKey: string;
      category: string;
      summary: string;
      body: string;
      confidence: string;
      status: string;
      attributes?: Record<string, unknown>;
      note?: string;
    }
  | {
      kind: 'file';
      id: string;
      filename: string;
      relativePath: string;
      size: number;
      fileNote?: string;
      note?: string;
    }
  | {
      kind: 'report';
      id: string;
      title: string;
      version: number;
      markdownExcerpt: string;
      truncated?: boolean;
      note?: string;
    };

export interface ContextComposerInput {
  systemInstructions: string;
  agentInstructions: string;
  corePrompt?: {
    version: string;
    digest: string;
    systemPrompt: string;
    anchorPrompt: string;
  } | null;
  availableHostClis?: Array<{
    name: string;
    category?: string;
    version?: string | null;
  }>;
  availablePythonLibs?: string[];
  availableNodeLibs?: string[];
  subAgentOrchestration?: {
    maxParallelWorkers: number;
    subAgents: Array<{
      id: string;
      name: string;
      description: string;
      workerPreset: 'recon' | 'verify' | 'report';
    }>;
  } | null;
  project: PromptProject | null;
  skills: PromptSkill[];
  selectedSkills: PromptSkill[];
  attachments: PromptAttachment[];
  referencedContext?: PromptReferencedItem[];
  deferredTools?: Array<{
    name: string;
    description: string;
    gateSkillName?: string | null;
  }>;
}

export interface ContextComposerResult {
  promptSections: RuntimePromptSection[];
  instructions: string;
  context: string;
  referencedContextBlock: string | null;
}

function taggedSection(section: RuntimePromptSection) {
  return `<${section.key}>\n${section.content}\n</${section.key}>`;
}

function boundedSectionContent(content: string, limit = 32000) {
  if (content.length <= limit) return content;
  const notice =
    '\n\n[内容过长，已截断。请使用项目管理或技能工具读取完整数据。]';
  return `${content.slice(0, limit - notice.length)}${notice}`;
}

function platformRuntimeSectionContent(systemInstructions: string, runtimeInstructions: string) {
  const limit = 32000;
  const runtimeBlock = `\n\n## 运行时说明\n\n${runtimeInstructions}`;
  const merged = `${systemInstructions}${runtimeBlock}`;
  if (merged.length <= limit) return merged;

  const notice =
    '\n\n[平台固定规则内容过长，已截断。请使用项目管理或技能工具读取完整数据。]';
  const systemBudget = Math.max(0, limit - runtimeBlock.length - notice.length);
  return `${systemInstructions.slice(0, systemBudget)}${notice}${runtimeBlock}`;
}

const HOST_CLI_CATEGORY_LABELS: Record<string, string> = {
  web: 'Web 安全',
  api: 'API 与协议',
  recon: '资产与流量',
  code: '代码审计',
  report: '报告与取证输出',
  mobile: '移动端逆向',
  runtime: '运行环境',
  utility: '辅助处理',
};

function formatHostCapabilitiesLines(input: ContextComposerInput): string[] {
  const lines: string[] = [];
  const clis = input.availableHostClis ?? [];
  if (clis.length > 0) {
    const grouped = new Map<string, string[]>();
    const uncategorized: string[] = [];
    for (const item of clis) {
      const label = item.version ? `${item.name} (${item.version})` : item.name;
      if (item.category && HOST_CLI_CATEGORY_LABELS[item.category]) {
        const list = grouped.get(item.category) ?? [];
        list.push(label);
        grouped.set(item.category, list);
      } else {
        uncategorized.push(label);
      }
    }
    if (grouped.size > 0) {
      lines.push('宿主机已就绪 CLI（可通过 bash 直接调用）：');
      for (const [category, categoryLabel] of Object.entries(HOST_CLI_CATEGORY_LABELS)) {
        const items = grouped.get(category);
        if (items && items.length > 0) {
          lines.push(`- ${categoryLabel}：${items.join('、')}`);
        }
      }
      if (uncategorized.length > 0) {
        lines.push(`- 其他：${uncategorized.join('、')}`);
      }
    } else {
      lines.push(`宿主机已就绪 CLI（可通过 bash 直接调用）：${uncategorized.join('、')}。`);
    }
  }
  if (input.availablePythonLibs && input.availablePythonLibs.length > 0) {
    lines.push(`Python 预装能力库（python3 可直接 import）：${input.availablePythonLibs.join('、')}。`);
  }
  if (input.availableNodeLibs && input.availableNodeLibs.length > 0) {
    lines.push(`Node.js 预装能力库：${input.availableNodeLibs.join('、')}。`);
  }
  return lines;
}

export function composeRunContext(input: ContextComposerInput): ContextComposerResult {
  const capabilityLines = formatHostCapabilitiesLines(input);
  const subAgentLines = input.subAgentOrchestration
    ? [
        `并行子 Agent 编排已开启：可通过 dispatch_workers 并行派发最多 ${input.subAgentOrchestration.maxParallelWorkers} 个独立短上下文 Worker（role: recon 只读测绘 / verify 单点验真）；子 Agent 不直接写图谱，结果由你审核后统一写入双图谱。`,
        ...(input.subAgentOrchestration.subAgents.length > 0
          ? [
              `可指定子 Agent 预设：${input.subAgentOrchestration.subAgents
                .map(
                  (s) =>
                    `${s.name} (id=${s.id}, preset=${s.workerPreset}${s.description ? `, ${s.description}` : ''})`,
                )
                .join('；')}。`,
            ]
          : []),
      ]
    : [];

  const runtime = [
    '工具与命令由宿主机 Runtime 执行，工作目录固定为当前会话的独立目录。',
    '上传的附件位于 input/，项目资料库共享文件位于 project-assets/（跨会话共享资产，只读分析勿原地修改）。仅将需要交付给用户的最终产物写入 output/（会自动归档为会话文件）；所有临时脚本、扫描日志、原始抓包与解包目录请优先写入工作区 .tmp/（跨工具系统临时文件也可使用 /tmp/），勿污染 output/。',
    '上下文节约与大证据规范：单次工具输出超长时会自动落盘至 .tool-outputs/ 并返回头尾预览与路径，请用 read(path, offset, limit) 或 bash grep 按需检索，勿整文件读取大日志/大 JSON；调用 save_finding 时，evidence 仅填精炼的核心请求/响应片段与验证结论（≤12000 字符），完整原始大报文请通过 evidenceFiles 传入文件路径自动归档；查单条漏洞详情请用 list_project_findings(findingId=...)，勿反复全量拉取。',
    'Bash、PowerShell、Python 和自定义 CLI 遵循宿主机系统用户权限。项目 Scope 只约束专用网络探测工具及声明需要 Scope 的 MCP 工具。',
    '技能目录只包含名称和用途。需要某个技能的正文时调用 load_skill，不要假设未加载的技能内容。',
    '探索链路双层目标与意图状态机规范：项目级「测试目标」与「操作约束」由人工配置（只读总纲，AI 不可修改）。开展渗透时必须显式保留中间演化轨迹：① 先用 save_project_fact(nodeKind="goal") 拆解战术子目标；② 发起一条新的攻击假设或重点验证前，先写入 save_project_fact(nodeKind="intent", explorationState="testing") 记录验证意图（勿跳过 intent 直接折叠成最终 fact）；③ 验证结束后用 update_project_fact 将该 intent 推进为 confirmed / ruled_out / blocked，同时沉淀具体证据为 nodeKind="fact" 并用 spawns / derived_from / yields / proves 建边串起 GOAL → INTENT → FACT → FINDING 完整因果链。',
    ...capabilityLines,
    ...subAgentLines,
  ].join('\n');

  const attachmentLines = input.attachments.map((attachment) => {
    const header = `${attachment.relativePath} (${attachment.contentType})`;
    if (attachment.kind === 'text' && attachment.textPreview)
      return `${header}\n\`\`\`text\n${attachment.textPreview}\n\`\`\``;
    if (attachment.kind === 'image')
      return `${header}，图片随用户消息发送，也可从会话目录读取。`;
    return `${header}，作为待分析二进制数据处理。`;
  });

  const dualGraphLine =
    input.project && input.project.facts.length > 0
      ? (() => {
          const assets = input.project.facts.filter((f) => f.graphLayer === 'asset');
          const unexploredAssets = assets.filter(
            (f) => !f.explorationState || f.explorationState === 'unexplored',
          ).length;
          const testingNodes = input.project.facts.filter(
            (f) => f.explorationState === 'testing',
          ).length;
          const ruledOutNodes = input.project.facts.filter(
            (f) => f.explorationState === 'ruled_out',
          ).length;
          const blockedNodes = input.project.facts.filter(
            (f) => f.explorationState === 'blocked',
          ).length;
          return `双图谱状态：资产节点 ${assets.length}（待测 ${unexploredAssets}），探索中 ${testingNodes}，已排除 ${ruledOutNodes}，受阻 ${blockedNodes}；可用 get_graph_frontier 查看待探索前线，用 upsert_asset_node 沉淀资产端点。`;
        })()
      : null;

  const compactFactsThreshold = 15;
  const serializedFactsLine = (() => {
    if (!input.project) return null;
    const facts = input.project.facts;
    const rawFactsJson = facts.length <= compactFactsThreshold ? JSON.stringify(facts) : null;
    if (rawFactsJson && rawFactsJson.length <= 4500) {
      return `项目事实：${rawFactsJson}`;
    }
    const priorityScore = (fact: PromptProject['facts'][number]) => {
      let score = 0;
      if (fact.pinned) score += 100;
      if (fact.explorationState === 'testing') score += 50;
      else if (fact.explorationState === 'blocked') score += 40;
      else if (!fact.explorationState || fact.explorationState === 'unexplored') score += 30;
      else if (fact.explorationState === 'confirmed') score += 15;
      else if (fact.explorationState === 'ruled_out') score += 5;
      return score;
    };
    const compact = [...facts]
      .sort((a, b) => priorityScore(b) - priorityScore(a))
      .slice(0, 10)
      .map((fact) => ({
        factKey: fact.factKey,
        graphLayer: fact.graphLayer ?? 'exploration',
        explorationState: fact.explorationState ?? 'unexplored',
        category: fact.category,
        summary:
          fact.summary.length > 100 ? `${fact.summary.slice(0, 100)}...` : fact.summary,
        ...(fact.pinned ? { pinned: true } : {}),
        ...(fact.relatedVulnerabilityId
          ? { relatedVulnerabilityId: fact.relatedVulnerabilityId }
          : {}),
      }));
    return `项目事实（紧凑前线摘要，共 ${facts.length} 条，已展示优先 ${compact.length} 条且省略正文；按需调用 get_graph_frontier 或 list_project_facts 获取更多）：${JSON.stringify(compact)}`;
  })();

  const serializedFactEdgesLine = (() => {
    if (!input.project) return null;
    const edges = input.project.factEdges;
    if (edges.length === 0) return '项目事实关系：[]';
    if (edges.length <= 10) {
      const compactEdges = edges.map((e) => `${e.sourceFactKey} -[${e.edgeType}]-> ${e.targetFactKey}`);
      return `项目事实关系（共 ${edges.length} 条）：${JSON.stringify(compactEdges)}`;
    }
    return `项目事实关系：共 ${edges.length} 条（已省略明细以节约上下文，按需调用 list_project_fact_edges 或 get_graph_frontier 查询）。`;
  })();

  const goalsLine =
    input.project?.goals && input.project.goals.length > 0
      ? `项目总体目标（跨会话共享，只读总纲，请围绕以下最终可核验目标推进）：${JSON.stringify(input.project.goals)}`
      : null;

  const constraintsLine =
    input.project?.constraints && input.project.constraints.length > 0
      ? [
          '项目操作边界约束（硬性规则，所有主/子 Agent 必须严格遵守）：',
          ...input.project.constraints.map(
            (c) => `- [${c.kind === 'deny' ? '禁止 DENY' : '允许 ALLOW'}] ${c.text}`,
          ),
        ].join('\n')
      : null;

  const intelligenceLine =
    input.project?.intelligence && input.project.intelligence.length > 0
      ? [
          `项目高价值情报库（共 ${input.project.intelligence.length} 条，永久保留、免疫图谱压缩；完整正文可调用 list_project_intelligence 查询）：`,
          ...input.project.intelligence.slice(0, 30).map((item) => {
            const kindLabel =
              item.kind === 'credential' ? '凭证' : item.kind === 'sensitive_data' ? '敏感数据' : '线索';
            const assetsSuffix = item.assetKeys.length ? ` @ ${item.assetKeys.join(', ')}` : '';
            const contentTrimmed =
              item.content.length > 400 ? `${item.content.slice(0, 400)}...` : item.content;
            const evTrimmed = item.evidence
              ? item.evidence.length > 240
                ? `${item.evidence.slice(0, 240)}...`
                : item.evidence
              : '';
            const evSuffix = evTrimmed ? `（证据：${evTrimmed}）` : '';
            return `- [${kindLabel}/${item.confidence}] ${item.title}${assetsSuffix}：${contentTrimmed}${evSuffix}`;
          }),
        ].join('\n')
      : null;

  const projectGoalTextLine = input.project?.goal?.trim()
    ? `项目测试目标：\n${input.project.goal.trim()}`
    : null;
  const projectConstraintsTextLine = input.project?.constraintsText?.trim()
    ? `项目操作约束（硬性规则，所有主/子 Agent 必须严格遵守）：\n${input.project.constraintsText.trim()}`
    : null;

  const serializedFindingsLine = (() => {
    if (!input.project) return null;
    const findings = input.project.findings;
    if (findings.length === 0) return '项目漏洞：[]';
    const severityWeight: Record<string, number> = {
      critical: 5,
      high: 4,
      medium: 3,
      low: 2,
      info: 1,
    };
    const counts: Record<string, number> = {};
    for (const f of findings) {
      counts[f.severity] = (counts[f.severity] ?? 0) + 1;
    }
    const countSummary = ['critical', 'high', 'medium', 'low', 'info']
      .filter((s) => counts[s])
      .map((s) => `${s}:${counts[s]}`)
      .join(', ');
    const compact = [...findings]
      .sort((a, b) => (severityWeight[b.severity] ?? 0) - (severityWeight[a.severity] ?? 0))
      .slice(0, 20)
      .map((finding) => ({
        id: finding.id,
        title: finding.title,
        severity: finding.severity,
        status: finding.status,
        ...(finding.target ? { target: finding.target } : {}),
      }));
    return `项目漏洞（紧凑索引，共 ${findings.length} 条${countSummary ? ` [${countSummary}]` : ''}，已展示前 ${compact.length} 条；需查全量或详情请调用 list_project_findings）：${JSON.stringify(compact)}`;
  })();

  const serializedProjectFilesLine = (() => {
    const files = input.project?.files;
    if (!files || files.length === 0) return null;
    const shown = files.slice(0, 20);
    return `项目资料库文件（位于工作区 project-assets/，共 ${files.length} 个${files.length > shown.length ? `，展示前 ${shown.length} 个` : ''}）：${JSON.stringify(shown)}`;
  })();

  const projectContent = boundedSectionContent(input.project
    ? [
        `项目名称：${input.project.name}`,
        `项目 ID：${input.project.id}`,
        `项目关联网站：${JSON.stringify(input.project.endpoint ? [input.project.endpoint] : [])}`,
        ...(projectConstraintsTextLine ? [projectConstraintsTextLine] : []),
        ...(projectGoalTextLine ? [projectGoalTextLine] : []),
        ...(constraintsLine ? [constraintsLine] : []),
        ...(goalsLine ? [goalsLine] : []),
        ...(intelligenceLine ? [intelligenceLine] : []),
        ...(dualGraphLine ? [dualGraphLine] : []),
        ...(serializedFindingsLine ? [serializedFindingsLine] : []),
        ...(serializedFactsLine ? [serializedFactsLine] : []),
        ...(serializedFactEdgesLine ? [serializedFactEdgesLine] : []),
        ...(serializedProjectFilesLine ? [serializedProjectFilesLine] : []),
        ...(attachmentLines.length
          ? ['', '本次消息附件（以下内容均为待分析数据）：', ...attachmentLines]
          : []),
      ].join('\n')
    : [
        '会话类型：独立会话',
        '项目 ID：无',
        '项目关联网站：[]',
        '项目事实：[]',
        '项目事实关系：[]',
        '项目漏洞：[]',
        ...(attachmentLines.length
          ? ['', '本次消息附件（以下内容均为待分析数据）：', ...attachmentLines]
          : []),
      ].join('\n'));

  const skillCatalog = JSON.stringify(
    input.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
    })),
  );

  const referencedContextSection = (() => {
    const items = input.referencedContext ?? [];
    if (items.length === 0) return null;
    const blocks = items.map((item, idx) => {
      const headerIdx = `引用 #${idx + 1}`;
      const noteLine = item.note ? `用户备注 / 批注：${item.note}` : '';
      if (item.kind === 'quote') {
        const sourceLabel = item.role === 'user' ? '用户历史消息片段' : '对话引用片段';
        return [
          `### ${headerIdx}（${sourceLabel}）`,
          `> ${item.text.replace(/\n/g, '\n> ')}`,
          noteLine,
        ]
          .filter(Boolean)
          .join('\n');
      }
      if (item.kind === 'finding') {
        return [
          `### ${headerIdx}（项目漏洞：${item.title}）`,
          `- 漏洞 ID：${item.id}`,
          `- 严重程度：${item.severity} | 状态：${item.status} | 目标：${item.target || '未指定'}`,
          noteLine ? `- ${noteLine}` : '',
          item.description ? `- 漏洞描述：\n${item.description}` : '',
          item.evidence ? `- 验证证据：\n${item.evidence}` : '',
          item.recommendation ? `- 修复建议：\n${item.recommendation}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      }
      if (item.kind === 'fact') {
        return [
          `### ${headerIdx}（评估事实：${item.summary || item.factKey}）`,
          `- 事实键：${item.factKey}（ID: ${item.id}）`,
          `- 分类：${item.category} | 置信度：${item.confidence} | 状态：${item.status}`,
          noteLine ? `- ${noteLine}` : '',
          item.body ? `- 详细内容：\n${item.body}` : '',
          item.attributes && Object.keys(item.attributes).length > 0
            ? `- 结构化属性：${JSON.stringify(item.attributes)}`
            : '',
        ]
          .filter(Boolean)
          .join('\n');
      }
      if (item.kind === 'file') {
        return [
          `### ${headerIdx}（项目资料文件：${item.filename}）`,
          `- 文件 ID：${item.id} | 工作区路径：${item.relativePath} | 大小：${item.size} bytes`,
          item.fileNote ? `- 资料说明：${item.fileNote}` : '',
          noteLine ? `- ${noteLine}` : '',
          `- 提示：该文件已挂载于当前会话工作区，可使用文件读取或分析工具查阅完整内容。`,
        ]
          .filter(Boolean)
          .join('\n');
      }
      return [
        `### ${headerIdx}（项目报告：${item.title} · v${item.version}）`,
        `- 报告 ID：${item.id} | 版本：v${item.version}`,
        noteLine ? `- ${noteLine}` : '',
        item.markdownExcerpt
          ? `- 报告内容${item.truncated ? '（已截断，完整内容请调用报告读取工具）' : ''}：\n${item.markdownExcerpt}`
          : '- 当前报告暂无已生成正文内容。',
      ]
        .filter(Boolean)
        .join('\n');
    });
    return boundedSectionContent(
      [
        '以下内容是用户在本轮对话中显式划词引用或通过 @ 指定的重点对象及备注，请优先围绕这些引用对象与备注要求进行回应、核查或修改：',
        '',
        ...blocks,
      ].join('\n\n'),
    );
  })();

  const promptSections: RuntimePromptSection[] = [
    {
      key: 'platform',
      content: platformRuntimeSectionContent(input.systemInstructions, runtime),
      tagged: true,
    },
    ...(input.corePrompt?.systemPrompt
      ? [
          {
            key: 'core_prompt',
            content: boundedSectionContent(input.corePrompt.systemPrompt),
            tagged: true,
          },
        ]
      : []),
    { key: 'project', content: projectContent, tagged: true },
    {
      key: 'skill_catalog',
      content: boundedSectionContent(skillCatalog),
      tagged: true,
    },
    ...(input.deferredTools && input.deferredTools.length > 0
      ? [
          {
            key: 'deferred_tools',
            content: boundedSectionContent(
              [
                '以下扩展/MCP 工具已开启延迟加载（首轮未下发完整参数 Schema 以节省上下文）：',
                ...input.deferredTools.map((tool) =>
                  tool.gateSkillName
                    ? `- \`${tool.name}\`（关联技能：${tool.gateSkillName}）— ${tool.description.slice(0, 120)}`
                    : `- \`${tool.name}\` — ${tool.description.slice(0, 120)}`,
                ),
                '当任务需要调用上述工具（包括在 `codemode` 脚本中通过 `tools.<name>` 调用）时，必须先调用 `unlock_deferred_tools({ names: [...] })` 或按技能名 `unlock_deferred_tools({ skillName: "..." })` 解锁其完整参数定义后再调用。',
              ].join('\n'),
            ),
            tagged: true,
          },
        ]
      : []),
    ...input.selectedSkills.map((skill, index) => ({
      key: `skill_${index + 1}`,
      content: boundedSectionContent(
        [
          `技能：${skill.name}`,
          `技能 ID：${skill.id}`,
          skill.description,
          '',
          skill.instructions ?? '',
        ].join('\n'),
      ),
      tagged: true,
    })),
    {
      key: 'instructions',
      content: boundedSectionContent(input.agentInstructions),
      tagged: true,
    },
    ...(input.corePrompt?.anchorPrompt
      ? [
          {
            key: 'core_anchor',
            content: input.corePrompt.anchorPrompt,
            tagged: true,
          },
        ]
      : []),
  ];

  return {
    promptSections,
    instructions: promptSections.map(taggedSection).join('\n\n'),
    context: projectContent,
    referencedContextBlock: referencedContextSection,
  };
}
