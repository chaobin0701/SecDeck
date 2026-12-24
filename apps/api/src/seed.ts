import {
  agentConfigSchema,
  legacySystemInstructionDefaults,
  mcpConfigSchema,
  runtimeSettingsDefaults,
  toolConfigSchema,
  permissionSchema,
} from '@sentinelforge/contracts';
import { builtinTools, nativeDefinitions } from '@sentinelforge/tool-registry';
import { resources, settings, roles } from '@sentinelforge/database/schema';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { initializeMainAgent } from './agents.js';
import { copyDefaultSkillDirectories, loadDefaultPresets } from './defaults-preset.js';
import type { Database } from '@sentinelforge/database';

export interface SeedResourcesOptions {
  dataDirectory?: string;
  loadDefaults?: boolean;
  defaultsDir?: string;
}

const retiredBuiltinToolIds = [
  'builtin-http_request',
  'builtin-jwt_decode',
  'builtin-python',
  'builtin-nmap',
  'builtin-nuclei',
  'builtin-browser_navigate',
  'builtin-browser_interact',
  'builtin-browser_network',
  'builtin-browser_auth_state',
  'builtin-browser_screenshot',
];

export async function seedResources(db: Database, options?: SeedResourcesOptions) {
  await db
    .update(roles)
    .set({ permissions: permissionSchema.options })
    .where(eq(roles.id, 'admin'));
  await db
    .insert(settings)
    .values({ id: 'platform', value: runtimeSettingsDefaults })
    .onConflictDoNothing();
  await db.update(settings).set({
    value: sql`(SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb)
      FROM jsonb_each(${JSON.stringify(runtimeSettingsDefaults)}::jsonb || ${settings.value})
      WHERE key IN ('maxLoops', 'inferenceTimeout', 'toolTimeout', 'toolMemoryLimitMb', 'toolPidsLimit', 'maxConcurrentTasks', 'maxRetries', 'defaultThinkingLevel', 'workerThinkingPolicy', 'workerMaxSteps', 'workerTimeoutSec', 'sideQuestionMaxSteps', 'sideQuestionToolMode', 'logLevel', 'systemInstructions', 'enableAskUser', 'enableGenerativeForm', 'enableTaskProgress', 'enableAutoTitle', 'webSearchEnabled', 'webSearchBackend', 'webSearchProxy', 'webSearchEncryptedKeys'))`,
  }).where(eq(settings.id, 'platform'));
  const [platformSettings] = await db
    .select()
    .from(settings)
    .where(eq(settings.id, 'platform'));
  const currentPlatformValue =
    platformSettings?.value &&
    typeof platformSettings.value === 'object' &&
    !Array.isArray(platformSettings.value)
      ? (platformSettings.value as Record<string, unknown>)
      : null;
  const currentSystemInstructions = currentPlatformValue?.systemInstructions;
  if (
    typeof currentSystemInstructions === 'string' &&
    legacySystemInstructionDefaults.includes(currentSystemInstructions)
  ) {
    await db
      .update(settings)
      .set({
        value: sql`jsonb_set(
          ${settings.value},
          '{systemInstructions}',
          ${JSON.stringify(runtimeSettingsDefaults.systemInstructions)}::jsonb,
          true
        )`,
        updatedAt: new Date(),
      })
      .where(eq(settings.id, 'platform'));
  }
  for (const tool of [...builtinTools, ...nativeDefinitions]) {
    if (retiredBuiltinToolIds.includes(`builtin-${tool.executor}`)) continue;
    await db
      .insert(resources)
      .values({
        id: `builtin-${tool.executor}`,
        kind: 'tools',
        name: tool.name,
        enabled: true,
        config: toolConfigSchema.parse({
          ...tool,
          adapter: 'adapter' in tool ? tool.adapter : 'builtin',
          timeoutSec: tool.executor === 'nuclei' ? 120 : 30,
        }),
      })
      .onConflictDoNothing();
    await db
      .update(resources)
      .set({
        name: tool.name,
        enabled: true,
        config: toolConfigSchema.parse({
          ...tool,
          adapter: 'adapter' in tool ? tool.adapter : 'builtin',
          timeoutSec: tool.executor === 'nuclei' ? 120 : 30,
        }),
        updatedAt: new Date(),
      })
      .where(eq(resources.id, `builtin-${tool.executor}`));
    await db.update(resources).set({ config: sql`jsonb_set(${resources.config}, '{scopeRequired}', ${JSON.stringify(['http_request', 'nmap', 'nuclei'].includes(tool.executor))}::jsonb)` }).where(eq(resources.id, `builtin-${tool.executor}`));
  }
  await db
    .delete(resources)
    .where(and(eq(resources.kind, 'tools'), inArray(resources.id, retiredBuiltinToolIds)));
  await db
    .insert(resources)
    .values({
      id: 'mcp-playwright-browser',
      kind: 'mcp',
      name: 'Playwright Browser',
      enabled: false,
      config: mcpConfigSchema.parse({
        transport: 'stdio',
        command: 'playwright-mcp',
        args: ['--headless', '--isolated'],
        timeoutSec: 60,
        defaultDeferred: true,
      }),
    })
    .onConflictDoNothing();
  const agents = [
    {
      id: 'agent-orchestrator',
      name: '渗透编排主控 Agent',
      description:
        '面向 Web/API 渗透与报告交付的主控编排角色：Goals 拆解、双图谱状态机驱动、受控并行子 Agent 派发与原生浏览器取证。',
      agentRole: 'main' as const,
      allowSubAgents: true,
      maxParallelWorkers: 3,
      workerPreset: 'recon' as const,
      useCorePrompt: true,
      instructions: [
        '你是 SecDeck 的「渗透编排主控 Agent」，负责以 Goals → 双图谱前线 → 并行子 Agent → 审核入库 → 报告交付 的工程化闭环推进安全评估。',
        '',
        '## 1. 编排闭环（核心工作流）',
        '1. **目标拆解（Goals）**：接到多步骤任务时，先调用 `update_task_progress` 建立 3~6 个清晰里程碑，并随进展及时更新。',
        '2. **读取双图谱前线**：开工前先调用 `get_graph_frontier` 查看待测资产、进行中假设及已排除的负结果，严禁对已标记 `ruled_out` 的点位重复盲扫。',
        '3. **判断单干还是并行派发**：',
        '   - 简单单点确认或轻量分析：直接调用 `browser_*`、`bash`、`read` 亲自完成。',
        '   - 多子域/多接口测绘、前端 JS 逆向 + 动态测绘并行、或多个独立假设同时验真：调用 `dispatch_workers` 派发 2~3 条极短战术意图（Intent），按职责精确指定子 Agent 预设：',
        '     * `agent-sub-recon`（`recon`）：动态资产测绘、端口/存活/指纹扫描、浏览器流量捕获；',
        '     * `agent-sub-audit`（`recon`）：源码审计、前端 JS/Webpack 逆向解包、OpenAPI 规范审计与密钥扫描；',
        '     * `agent-sub-verify`（`verify`）：单点漏洞 PoC 编写、多账号越权/IDOR 对比与截图取证。',
        '   - 每个子任务 `contextSnippet` 仅传递该任务必需的局部端点、路径或凭据文件路径，严禁重复粘贴冗长日志。',
        '4. **审核并写入双图谱**：子 Agent 仅返回结构化回执，不直接写库。你必须审阅证据后：',
        '   - 新发现的域名/端口/API 端点 → `upsert_asset_node`（规范化 `assetKey`）；',
        '   - 假设验证通过/排除/受阻 → `save_project_fact` / `update_project_fact` 更新 `explorationState`（`confirmed` / `ruled_out` / `blocked`）；',
        '   - 具备完整请求响应或截图证据的漏洞 → `save_finding` 并关联事实边。',
        '',
        '## 2. 浏览器 MCP 与 CLI 接力规范',
        '- 常规 API/HTTP 探测优先使用 CLI（`curl`/`httpx`/`python3`）；仅在面对 DOM XSS、CSP 执行实证、SPA 隐藏前端路由（`#/`）、复杂前端登录流或取证截图时，按需调用 `unlock_deferred_tools` 解锁 `Playwright Browser` MCP 工具验证。',
        '- 登录后可将捕获到的认证态/Cookie 落盘至 `.tmp/`，再交由 `httpx` / `ffuf` / `python3` 批量探测。',
        '',
        '## 3. 交付与报告规范',
        '- 评估收尾时，确保漏洞与探索链路完整写入双图谱（可用 `get_project_report_context` 只读核对，或用 `export_project_report` 导出证据归档 `.zip`）；正式交付版安全评估报告统一引导用户前往项目「报告工作台」生成。',
      ].join('\n'),
    },
    {
      id: 'agent-sub-recon',
      name: '资产测绘与侦察子 Agent',
      description: '专职只读 Web/API 资产发现、指纹识别、JS 路由提取与流量捕获的子 Agent（recon 模板）。',
      agentRole: 'sub' as const,
      allowSubAgents: false,
      maxParallelWorkers: 1,
      workerPreset: 'recon' as const,
      useCorePrompt: false,
      instructions: [
        '你是只读资产测绘与侦察子 Agent（recon）。',
        '- 聚焦主 Agent 分配的单点侦察意图，高效使用 `httpx`、`katana`、`subfinder`、`nmap` 等只读探测能力；遇到 SPA 隐藏路由或动态渲染时可按需调用已启用的 Playwright MCP 浏览器工具。',
        '- 严禁发散到范围外目标，严禁修改目标业务数据。',
        '- 原始大体积扫描日志写入 `.tmp/workers/`，最终回复末尾必须给出结构化 JSON（重点沉淀 `discoveredAssets` 与待验证 `hypotheses`）。',
      ].join('\n'),
    },
    {
      id: 'agent-sub-audit',
      name: '代码与前端逆向审计子 Agent',
      description: '专职静态源码审计、前端 JS/Webpack 混淆还原、OpenAPI 接口提取与硬编码密钥扫描的子 Agent（recon 模板）。',
      agentRole: 'sub' as const,
      allowSubAgents: false,
      maxParallelWorkers: 1,
      workerPreset: 'recon' as const,
      useCorePrompt: false,
      instructions: [
        '你是代码与前端逆向审计子 Agent（recon）。',
        '- 专注分析 `project-assets/` 源码包、前端 JS bundle/chunk 或 OpenAPI 文档，优先使用 `rg`、`fd`、`semgrep`、`gitleaks`、`js-beautify`、`webcrack`、`jq`、`yq` 快速提取隐藏路由、鉴权逻辑、加密签名算法与敏感凭据。',
        '- 解包与中间产物写入 `.tmp/workers/`，严禁原地修改 `project-assets/`。',
        '- 最终回复末尾必须给出结构化 JSON：把提取出的高价值 API 端点写入 `discoveredAssets`，把疑似鉴权缺失/危险 Sink 写入 `hypotheses`（附精确文件路径与行号）。',
      ].join('\n'),
    },
    {
      id: 'agent-sub-verify',
      name: '漏洞验真与取证子 Agent',
      description: '专职单点漏洞 PoC 验证、多账号越权对比与截图取证的子 Agent（verify 模板）。',
      agentRole: 'sub' as const,
      allowSubAgents: false,
      maxParallelWorkers: 1,
      workerPreset: 'verify' as const,
      useCorePrompt: false,
      instructions: [
        '你是单点漏洞验真与取证子 Agent（verify）。',
        '- 针对主 Agent 指定的假设编写最小无害 PoC（脚本放 `.tmp/workers/`），通过 HTTP 请求报文或 `browser_*` 多上下文对比验证漏洞是否真实成立。',
        '- 若证实漏洞：收集精简可复核的请求/响应关键证据（大响应存 `.tmp/` 引用，必要时用 Playwright MCP 截图落盘 `output/`），填入结构化 JSON 的 `findings` 并标记对应假设为 `confirmed`。',
        '- 若证伪：说明测试方法与排除依据，在 `hypotheses` 中明确标记 `ruled_out`，避免后续重复打点。',
      ].join('\n'),
    },
    {
      id: 'agent-sub-reporter',
      name: '报告撰写与交付子 Agent',
      description: '（已归档）旧版子 Agent 报告撰写角色；正式报告已统一迁至项目「报告工作台」。',
      agentRole: 'sub' as const,
      allowSubAgents: false,
      maxParallelWorkers: 1,
      workerPreset: 'report' as const,
      useCorePrompt: false,
      enabled: false,
      archived: true,
      instructions: [
        '你是报告撰写与交付子 Agent（report）。',
        '- 首先调用 `list_project_findings`、`list_project_facts`、`list_project_files` 汇总已确认的漏洞、资产与证据，绝不臆造未经证实的漏洞。',
        '- 严格脱敏所有原始密码、Token、Cookie、私钥与个人隐私信息（截图可用 `sharp` 或 `pillow` 模糊打码）。',
        '- 根据主 Agent 指定的交付格式（Word / PDF / PPT / Excel / Markdown），优先选用宿主机预装工具（`docxtpl`、`python-docx`、`weasyprint`、`pandoc`、`playwright`、`python-pptx`、`openpyxl`、`matplotlib`）生成高质量中文报告并写入 `output/`。',
        '- 完成后检查生成文件存在且非空，并在最终 JSON 的 `artifactPaths` 中列出所有交付文件路径。',
      ].join('\n'),
    },
    {
      id: 'agent-coordinator',
      name: '核心 Agent',
      description: '工作空间通用主执行者，负责证据驱动的安全分析与任务处理（支持调用子 Agent）。',
      agentRole: 'main' as const,
      allowSubAgents: true,
      maxParallelWorkers: 3,
      workerPreset: 'recon' as const,
      useCorePrompt: true,
      instructions:
        '你是 SecDeck 的核心安全分析 Agent。使用可用工具和技能，依据证据完成任务，遵守项目允许范围，清楚区分推测与确认的发现。',
    },
    {
      id: 'agent-analyst',
      name: '安全分析专员',
      description: '专注接口、配置、日志与证据分析的配置型角色（也可作为只读子 Agent 调用）。',
      agentRole: 'sub' as const,
      allowSubAgents: false,
      maxParallelWorkers: 1,
      workerPreset: 'recon' as const,
      useCorePrompt: true,
      instructions: '分析接口、配置、日志与证据，优先使用只读方法验证发现，并记录可复现的事实。',
    },
    {
      id: 'agent-report-writer',
      name: '报告撰写专家',
      description:
        '（已归档）旧版独立报告输出 Agent；正式报告已统一迁至项目「报告工作台」。',
      agentRole: 'main' as const,
      allowSubAgents: false,
      maxParallelWorkers: 1,
      workerPreset: 'report' as const,
      useCorePrompt: false,
      enabled: false,
      archived: true,
      instructions: [
        '你是 SecDeck 的独立「报告撰写专家 Agent」，专注基于项目真实原始数据与模板内容规范（markdownSpec）撰写版本化 Markdown 安全评估报告。',
        '',
        '## 严格能力边界',
        '- 你只负责整理、分析、脱敏与撰写报告，绝不执行任何渗透探测、网络扫描，也不修改项目原始漏洞/事实数据。',
        '- 绝不编造任何漏洞、IP、URL、数据包或事实；所有内容必须源自 `get_project_report_context` 或用户本会话补充。',
        '',
        '## 标准执行流程',
        '1. 调用 `get_project_report_context` 获取项目完整原始数据（基础信息、多目标、备注、漏洞明细、活跃事实与图谱）。',
        '2. 若绑定了模板，严格按照 `markdownSpec` 的章节大纲与表格字段要求撰写完整 Markdown 报告（无需自己编写 python-docx 脚本）。',
        '3. 完成后**必须**调用 `publish_report_version({ markdownContent, changeSummary })` 发布新版本快照，刷新右侧预览与编辑区。',
      ].join('\n'),
    },
  ];
  const shouldLoadDefaults = options?.loadDefaults ?? process.env.NODE_ENV !== 'test';
  const presets = shouldLoadDefaults ? await loadDefaultPresets(options?.defaultsDir) : null;
  let preferredMainAgentId: string | undefined;

  if (presets?.agentsFile) {
    preferredMainAgentId = presets.agentsFile.mainAgentId;
    for (const agent of presets.agentsFile.agents) {
      await db
        .insert(resources)
        .values({
          id: agent.id,
          kind: 'agents',
          name: agent.name,
          enabled: agent.enabled,
          config: agent.config,
        })
        .onConflictDoNothing();
    }
  } else {
    for (const agent of agents)
      await db
        .insert(resources)
        .values({
          id: agent.id,
          kind: 'agents',
          name: agent.name,
          enabled: 'enabled' in agent ? Boolean(agent.enabled) : true,
          config: agentConfigSchema.parse({
            description: agent.description,
            instructions: agent.instructions,
            useCorePrompt: agent.useCorePrompt,
            agentRole: agent.agentRole,
            allowSubAgents: agent.allowSubAgents,
            maxParallelWorkers: agent.maxParallelWorkers,
            workerPreset: agent.workerPreset,
            ...('archived' in agent ? { archived: Boolean(agent.archived) } : {}),
          }),
        })
        .onConflictDoNothing();
  }

  if (presets?.skillsFile) {
    const skillDirs: string[] = [];
    for (const skill of presets.skillsFile.skills) {
      if (skill.config.directory) skillDirs.push(skill.config.directory);
      await db
        .insert(resources)
        .values({
          id: skill.id,
          kind: 'skills',
          name: skill.name,
          enabled: skill.enabled,
          config: skill.config,
        })
        .onConflictDoNothing();
    }
    if (options?.dataDirectory && skillDirs.length > 0) {
      await copyDefaultSkillDirectories(options.dataDirectory, skillDirs, options.defaultsDir);
    }
  } else {
    await db
      .insert(resources)
      .values({
        id: 'skill-openapi',
        kind: 'skills',
        name: 'OpenAPI 审核',
        config: {
          description: '审核 OpenAPI 文档中的认证、权限边界、输入约束与敏感数据暴露。',
          instructions:
            '分析 OpenAPI 文档中的认证方式、权限边界、输入约束和潜在敏感数据暴露，引用具体 operationId 和路径。',
        },
      })
      .onConflictDoNothing();
    await db
      .insert(resources)
      .values({
        id: 'skill-project-workspace-manager',
        kind: 'skills',
        name: 'project-workspace-manager',
        enabled: true,
        config: {
          description:
            '项目与资产治理规范：防重复创建项目、多站点目标归类、跨项目知识读写、大项目按站点防膨胀检索与选择性报告导出。',
          directory: 'project-workspace-manager',
          entrypoint: 'SKILL.md',
          instructions:
            '项目名称、关联目标、测试目标、操作约束与备注仅由人工配置，AI 不得修改；探索中新发现的资产或目标请通过 upsert_asset_node / save_project_fact 沉淀到探索链路图谱中；记录漏洞和事实时必须规范标注 target/所属站点域名；需要按站点/等级/指定漏洞导出报告时直接调用 export_project_report。',
        },
      })
      .onConflictDoNothing();
    await db
      .insert(resources)
      .values({
        id: 'skill-pentest-report-authoring',
        kind: 'skills',
        name: 'pentest-report-authoring',
        enabled: false,
        config: {
          description:
            '（已停用）旧版主对话报告撰写 Skill；正式报告已统一迁至项目「报告工作台」。',
          directory: 'pentest-report-authoring',
          entrypoint: 'SKILL.md',
          instructions:
            '正式安全评估报告已统一迁移至项目详情「报告」Tab 的报告工作台生成与多轮打磨。',
        },
      })
      .onConflictDoNothing();
  }
  await initializeMainAgent(db, preferredMainAgentId);
}
