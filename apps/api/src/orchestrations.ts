import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { and, asc, eq } from 'drizzle-orm';
import {
  agentConfigSchema,
  mcpConfigSchema,
  orchestrationBlueprintSchema,
  skillConfigSchema,
  toolConfigSchema,
  type AgentCapabilityVisibilityItem,
  type OrchestrationBlueprint,
  type OrchestrationValidationIssue,
} from '@sentinelforge/contracts';
import type { Database } from '@sentinelforge/database';
import { resources, settings } from '@sentinelforge/database/schema';
import { rootDirectory } from '@sentinelforge/shared/config';
import { agentRoutingId, mainAgentLock } from './agents.js';
import { replaceAgentCapabilityVisibility } from './agent-capabilities.js';
import { HttpError } from './context.js';

export const ORCHESTRATION_SETTINGS_ID = 'orchestration-blueprints';

export interface CapabilityCatalogSnapshot {
  tools: Array<{ id: string; name: string; adapter: string; readOnly: boolean; enabled: boolean; serverId?: string }>;
  skills: Array<{ id: string; name: string; description: string; enabled: boolean }>;
  mcpServers: Array<{ id: string; name: string; transport: string; enabled: boolean; toolCount: number }>;
  agents: Array<{
    id: string;
    name: string;
    enabled: boolean;
    agentRole: 'main' | 'sub';
    workerPreset: 'recon' | 'verify' | 'report';
    allowSubAgents: boolean;
    subAgentAccessMode: 'all' | 'selected';
    allowedSubAgentIds: string[];
  }>;
}

export interface OrchestrationValidationResult {
  valid: boolean;
  errors: OrchestrationValidationIssue[];
  warnings: OrchestrationValidationIssue[];
  issues: OrchestrationValidationIssue[];
  summary: {
    orchestratorId: string;
    subAgentCount: number;
    edgeCount: number;
    stageCount: number;
  };
}

const REPORT_RESTRICTED_TOOLS = new Set(['web_search', 'web_fetch', 'dispatch_workers']);

async function pathExists(target: string) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export async function getCapabilitiesCatalog(db: Database): Promise<CapabilityCatalogSnapshot> {
  const rows = await db.select().from(resources).orderBy(asc(resources.id));
  const tools: CapabilityCatalogSnapshot['tools'] = [];
  const skills: CapabilityCatalogSnapshot['skills'] = [];
  const mcpServers: CapabilityCatalogSnapshot['mcpServers'] = [];
  const agents: CapabilityCatalogSnapshot['agents'] = [];

  for (const row of rows) {
    if (row.kind === 'tools') {
      const parsed = toolConfigSchema.safeParse(row.config);
      if (!parsed.success) continue;
      tools.push({
        id: row.id,
        name: row.name,
        adapter: parsed.data.adapter,
        readOnly: Boolean(parsed.data.readOnly),
        enabled: row.enabled,
        ...(parsed.data.serverId ? { serverId: parsed.data.serverId } : {}),
      });
    } else if (row.kind === 'skills') {
      const parsed = skillConfigSchema.safeParse(row.config);
      skills.push({
        id: row.id,
        name: row.name,
        description: parsed.success ? parsed.data.description : '',
        enabled: row.enabled,
      });
    } else if (row.kind === 'mcp') {
      const parsed = mcpConfigSchema.safeParse(row.config);
      mcpServers.push({
        id: row.id,
        name: row.name,
        transport: parsed.success ? parsed.data.transport : 'http',
        enabled: row.enabled,
        toolCount: parsed.success ? parsed.data.tools.length : 0,
      });
    } else if (row.kind === 'agents') {
      const parsed = agentConfigSchema.safeParse(row.config);
      if (!parsed.success || parsed.data.archived) continue;
      agents.push({
        id: row.id,
        name: row.name,
        enabled: row.enabled,
        agentRole: parsed.data.agentRole,
        workerPreset: parsed.data.workerPreset,
        allowSubAgents: parsed.data.allowSubAgents,
        subAgentAccessMode: parsed.data.subAgentAccessMode,
        allowedSubAgentIds: parsed.data.allowedSubAgentIds,
      });
    }
  }

  return { tools, skills, mcpServers, agents };
}

export function validateOrchestrationBlueprintAgainstCatalog(
  blueprint: OrchestrationBlueprint,
  catalog: CapabilityCatalogSnapshot,
): OrchestrationValidationResult {
  const issues: OrchestrationValidationIssue[] = [];
  const pushError = (code: string, pathStr: string, message: string) =>
    issues.push({ level: 'error', code, path: pathStr, message });
  const pushWarning = (code: string, pathStr: string, message: string) =>
    issues.push({ level: 'warning', code, path: pathStr, message });

  const skillIdSet = new Set(catalog.skills.map((s) => s.id));
  const skillNameToId = new Map(catalog.skills.map((s) => [s.name, s.id]));
  const toolNameSet = new Set(catalog.tools.map((t) => t.name));
  const mcpIdSet = new Set(catalog.mcpServers.map((m) => m.id));
  const mcpEnabledSet = new Set(catalog.mcpServers.filter((m) => m.enabled).map((m) => m.id));

  const agentIds = new Set<string>([blueprint.orchestrator.agentId]);
  const subAgentIds = new Set<string>();

  for (let i = 0; i < blueprint.subAgents.length; i += 1) {
    const sub = blueprint.subAgents[i];
    if (sub.agentId === blueprint.orchestrator.agentId) {
      pushError('DUPLICATE_AGENT_ID', `subAgents[${i}].agentId`, `子 Agent ID "${sub.agentId}" 不能与主控 Agent 相同`);
    } else if (subAgentIds.has(sub.agentId)) {
      pushError('DUPLICATE_AGENT_ID', `subAgents[${i}].agentId`, `子 Agent ID "${sub.agentId}" 重复`);
    }
    subAgentIds.add(sub.agentId);
    agentIds.add(sub.agentId);
  }

  // Validate orchestrator allowedSubAgentIds
  const knownDbSubAgentIds = new Set(
    catalog.agents.filter((a) => a.agentRole === 'sub').map((a) => a.id),
  );
  if (
    blueprint.orchestrator.subAgentAccessMode === 'selected' &&
    blueprint.orchestrator.allowedSubAgentIds.length === 0 &&
    blueprint.subAgents.length > 0
  ) {
    pushWarning(
      'EMPTY_SUBAGENT_ALLOWLIST',
      'orchestrator.allowedSubAgentIds',
      '主控为指定白名单模式，但 allowedSubAgentIds 为空，将自动采用蓝图中定义的全部子 Agent',
    );
  }
  for (const targetId of blueprint.orchestrator.allowedSubAgentIds) {
    if (targetId === blueprint.orchestrator.agentId) {
      pushError('SELF_DELEGATION', 'orchestrator.allowedSubAgentIds', '主控 Agent 不能调用自身');
    } else if (!subAgentIds.has(targetId) && !knownDbSubAgentIds.has(targetId)) {
      pushError(
        'UNKNOWN_SUBAGENT',
        'orchestrator.allowedSubAgentIds',
        `白名单引用的子 Agent "${targetId}" 未在蓝图或系统中定义`,
      );
    }
  }

  // Validate delegation edges and check DAG acyclicity
  const adjacency = new Map<string, string[]>();
  for (let i = 0; i < blueprint.delegationEdges.length; i += 1) {
    const edge = blueprint.delegationEdges[i];
    if (edge.fromAgentId === edge.toAgentId) {
      pushError('SELF_DELEGATION', `delegationEdges[${i}]`, `Agent "${edge.fromAgentId}" 不能委托给自身`);
      continue;
    }
    if (!agentIds.has(edge.fromAgentId) && !knownDbSubAgentIds.has(edge.fromAgentId)) {
      pushError('UNKNOWN_EDGE_SOURCE', `delegationEdges[${i}].fromAgentId`, `未找到委托发起方 "${edge.fromAgentId}"`);
    }
    if (!agentIds.has(edge.toAgentId) && !knownDbSubAgentIds.has(edge.toAgentId)) {
      pushError('UNKNOWN_EDGE_TARGET', `delegationEdges[${i}].toAgentId`, `未找到委托目标方 "${edge.toAgentId}"`);
    }
    const list = adjacency.get(edge.fromAgentId) ?? [];
    list.push(edge.toAgentId);
    adjacency.set(edge.fromAgentId, list);
  }

  // Cycle detection via 3-color DFS
  const color = new Map<string, 0 | 1 | 2>();
  const hasCycle = (node: string): boolean => {
    color.set(node, 1);
    for (const next of adjacency.get(node) ?? []) {
      const c = color.get(next) ?? 0;
      if (c === 1) return true;
      if (c === 0 && hasCycle(next)) return true;
    }
    color.set(node, 2);
    return false;
  };
  for (const node of adjacency.keys()) {
    if ((color.get(node) ?? 0) === 0 && hasCycle(node)) {
      pushError('DELEGATION_CYCLE', 'delegationEdges', '编排委托关系存在循环引用（必须为有向无环图 DAG）');
      break;
    }
  }

  // Validate stages
  for (let i = 0; i < blueprint.stages.length; i += 1) {
    const stage = blueprint.stages[i];
    for (const subId of stage.allowedSubAgentIds) {
      if (!subAgentIds.has(subId) && !knownDbSubAgentIds.has(subId)) {
        pushError(
          'UNKNOWN_STAGE_SUBAGENT',
          `stages[${i}].allowedSubAgentIds`,
          `阶段 "${stage.name}" 引用了未知子 Agent "${subId}"`,
        );
      }
    }
  }

  // Validate capability references & least-privilege checks
  const checkCapabilities = (
    pathPrefix: string,
    spec: {
      workerPreset?: 'recon' | 'verify' | 'report';
      enableWebSearch?: boolean;
      allowedSkillIds?: string[];
      allowedToolNames?: string[];
      allowedMcpServerIds?: string[];
      deferredMcpServerIds?: string[];
    },
  ) => {
    for (const sk of spec.allowedSkillIds ?? []) {
      if (!skillIdSet.has(sk) && !skillNameToId.has(sk)) {
        pushWarning('UNKNOWN_SKILL', `${pathPrefix}.allowedSkillIds`, `技能 "${sk}" 当前未在平台技能库中找到`);
      }
    }
    for (const toolName of spec.allowedToolNames ?? []) {
      if (!toolNameSet.has(toolName)) {
        pushWarning('UNKNOWN_TOOL', `${pathPrefix}.allowedToolNames`, `工具 "${toolName}" 当前未在平台工具目录中启用`);
      }
      if (spec.workerPreset === 'report' && REPORT_RESTRICTED_TOOLS.has(toolName)) {
        pushWarning(
          'LEAST_PRIVILEGE_REPORT_TOOL',
          `${pathPrefix}.allowedToolNames`,
          `报告角色建议遵循最小权限原则，不建议授予 "${toolName}"`,
        );
      }
    }
    const allMcpIds = [...(spec.allowedMcpServerIds ?? []), ...(spec.deferredMcpServerIds ?? [])];
    for (const mcpId of allMcpIds) {
      if (!mcpIdSet.has(mcpId)) {
        pushWarning('UNKNOWN_MCP', `${pathPrefix}.allowedMcpServerIds`, `MCP 服务 "${mcpId}" 未在平台中配置`);
      } else if (!mcpEnabledSet.has(mcpId)) {
        pushWarning(
          'MCP_NOT_ENABLED',
          `${pathPrefix}.allowedMcpServerIds`,
          `MCP 服务 "${mcpId}" 已预置但尚未启用，请在「系统管理 → MCP 管理」开启并同步工具`,
        );
      }
    }
    if (spec.workerPreset === 'report' && spec.enableWebSearch) {
      pushWarning('LEAST_PRIVILEGE_REPORT_SEARCH', `${pathPrefix}.enableWebSearch`, '报告角色通常无需联网搜索，建议关闭 enableWebSearch');
    }
  };

  checkCapabilities('orchestrator', blueprint.orchestrator);
  blueprint.subAgents.forEach((sub, idx) => checkCapabilities(`subAgents[${idx}]`, sub));

  const errors = issues.filter((i) => i.level === 'error');
  const warnings = issues.filter((i) => i.level === 'warning');
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    issues,
    summary: {
      orchestratorId: blueprint.orchestrator.agentId,
      subAgentCount: blueprint.subAgents.length,
      edgeCount: blueprint.delegationEdges.length,
      stageCount: blueprint.stages.length,
    },
  };
}

export async function validateOrchestrationBlueprint(
  db: Database,
  blueprint: OrchestrationBlueprint,
): Promise<OrchestrationValidationResult> {
  const catalog = await getCapabilitiesCatalog(db);
  return validateOrchestrationBlueprintAgainstCatalog(blueprint, catalog);
}

export function compileAgentCapabilityRules(
  spec: {
    allowedSkillIds?: string[];
    allowedToolNames?: string[];
    deniedToolNames?: string[];
    allowedMcpServerIds?: string[];
    deferredMcpServerIds?: string[];
    capabilityRules?: AgentCapabilityVisibilityItem[];
  },
  catalog: CapabilityCatalogSnapshot,
): AgentCapabilityVisibilityItem[] | null {
  const hasHighLevel =
    spec.allowedSkillIds !== undefined ||
    spec.allowedToolNames !== undefined ||
    spec.deniedToolNames !== undefined ||
    spec.allowedMcpServerIds !== undefined ||
    spec.deferredMcpServerIds !== undefined;
  const hasRaw = Array.isArray(spec.capabilityRules) && spec.capabilityRules.length > 0;
  if (!hasHighLevel && !hasRaw) return null;

  const map = new Map<string, AgentCapabilityVisibilityItem>();
  const setRule = (item: AgentCapabilityVisibilityItem) => {
    map.set(`${item.resourceKind}:${item.resourceId}:${item.subToolName ?? ''}`, {
      ...item,
      subToolName: item.subToolName ?? '',
      gateSkillId: item.gateSkillId ?? null,
    });
  };

  // Skills allowlist: enable selected, disable all others
  if (spec.allowedSkillIds !== undefined) {
    const skillNameToId = new Map(catalog.skills.map((s) => [s.name, s.id]));
    const allowedSet = new Set(spec.allowedSkillIds.map((id) => skillNameToId.get(id) ?? id));
    for (const sk of catalog.skills) {
      setRule({
        resourceKind: 'skill',
        resourceId: sk.id,
        subToolName: '',
        enabled: allowedSet.has(sk.id),
        deferred: false,
        gateSkillId: null,
      });
    }
  }

  // Tools allowlist / denylist (non-MCP tools)
  const nonMcpTools = catalog.tools.filter((t) => t.adapter !== 'mcp');
  if (spec.allowedToolNames !== undefined) {
    const allowedSet = new Set(spec.allowedToolNames);
    for (const t of nonMcpTools) {
      setRule({
        resourceKind: 'tool',
        resourceId: t.id,
        subToolName: '',
        enabled: allowedSet.has(t.name) || allowedSet.has(t.id),
        deferred: false,
        gateSkillId: null,
      });
    }
  }
  if (spec.deniedToolNames !== undefined && spec.deniedToolNames.length > 0) {
    const deniedSet = new Set(spec.deniedToolNames);
    for (const t of nonMcpTools) {
      if (deniedSet.has(t.name) || deniedSet.has(t.id)) {
        setRule({
          resourceKind: 'tool',
          resourceId: t.id,
          subToolName: '',
          enabled: false,
          deferred: false,
          gateSkillId: null,
        });
      }
    }
  }

  // MCP allowlist / deferred list
  if (spec.allowedMcpServerIds !== undefined || spec.deferredMcpServerIds !== undefined) {
    const allowedSet = new Set(spec.allowedMcpServerIds ?? []);
    const deferredSet = new Set(spec.deferredMcpServerIds ?? []);
    for (const mcp of catalog.mcpServers) {
      const enabled = allowedSet.has(mcp.id) || deferredSet.has(mcp.id);
      const deferred = deferredSet.has(mcp.id) && !allowedSet.has(mcp.id);
      setRule({
        resourceKind: 'mcp',
        resourceId: mcp.id,
        subToolName: '',
        enabled,
        deferred,
        gateSkillId: null,
      });
    }
  }

  // Raw rules override high-level rules
  for (const raw of spec.capabilityRules ?? []) {
    setRule(raw);
  }

  return [...map.values()];
}

export async function loadBuiltinOrchestrations(): Promise<OrchestrationBlueprint[]> {
  const dir = path.join(rootDirectory, 'defaults', 'orchestrations');
  if (!(await pathExists(dir))) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const results: OrchestrationBlueprint[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const raw = JSON.parse(await readFile(path.join(dir, entry.name), 'utf8'));
      results.push(orchestrationBlueprintSchema.parse(raw));
    } catch {
      // Skip malformed files safely
    }
  }
  return results;
}

export async function loadSavedOrchestrations(db: Database): Promise<OrchestrationBlueprint[]> {
  const [row] = await db.select().from(settings).where(eq(settings.id, ORCHESTRATION_SETTINGS_ID));
  const rawList =
    row?.value && typeof row.value === 'object' && Array.isArray((row.value as { blueprints?: unknown }).blueprints)
      ? ((row.value as { blueprints: unknown[] }).blueprints)
      : [];
  const parsed: OrchestrationBlueprint[] = [];
  for (const item of rawList) {
    const res = orchestrationBlueprintSchema.safeParse(item);
    if (res.success) parsed.push(res.data);
  }
  return parsed;
}

export async function listAllOrchestrations(db: Database) {
  const [builtin, saved, catalog] = await Promise.all([
    loadBuiltinOrchestrations(),
    loadSavedOrchestrations(db),
    getCapabilitiesCatalog(db),
  ]);
  const byId = new Map<string, { blueprint: OrchestrationBlueprint; source: 'builtin' | 'saved' }>();
  for (const bp of builtin) byId.set(bp.id, { blueprint: bp, source: 'builtin' });
  for (const bp of saved) byId.set(bp.id, { blueprint: bp, source: 'saved' });

  return [...byId.values()].map(({ blueprint, source }) => ({
    source,
    blueprint,
    validation: validateOrchestrationBlueprintAgainstCatalog(blueprint, catalog),
  }));
}

export async function applyOrchestrationBlueprint(
  db: Database,
  blueprint: OrchestrationBlueprint,
  options: { setAsMainAgent?: boolean; saveBlueprint?: boolean } = {},
) {
  const catalog = await getCapabilitiesCatalog(db);
  const validation = validateOrchestrationBlueprintAgainstCatalog(blueprint, catalog);
  if (!validation.valid) {
    throw new HttpError(
      422,
      'INVALID_ORCHESTRATION_BLUEPRINT',
      `编排蓝图校验未通过：${validation.errors.map((e) => e.message).join('；')}`,
    );
  }

  const effectiveAllowedSubIds =
    blueprint.orchestrator.subAgentAccessMode === 'selected' &&
    blueprint.orchestrator.allowedSubAgentIds.length === 0
      ? blueprint.subAgents.map((s) => s.agentId)
      : blueprint.orchestrator.allowedSubAgentIds;

  // Build stage guidance appendix if stages are specified
  const stageSection =
    blueprint.stages.length > 0
      ? `\n\n## 编排阶段规范（${blueprint.name}）\n${blueprint.stages
          .map(
            (st, idx) =>
              `${idx + 1}. **${st.name}**：${st.description || '按阶段推进'}${
                st.allowedSubAgentIds.length > 0
                  ? `（本阶段建议调用：${st.allowedSubAgentIds.join('、')}）`
                  : ''
              }${st.exitCriteria ? `；退出条件：${st.exitCriteria}` : ''}`,
          )
          .join('\n')}`
      : '';

  const orchestratorInstructions = blueprint.orchestrator.instructions.includes(
    `## 编排阶段规范（${blueprint.name}）`,
  )
    ? blueprint.orchestrator.instructions
    : `${blueprint.orchestrator.instructions}${stageSection}`.trim();

  // Upsert sub-agents first
  for (const sub of blueprint.subAgents) {
    const config = agentConfigSchema.parse({
      description: sub.description,
      instructions: sub.instructions,
      useCorePrompt: sub.useCorePrompt,
      agentRole: 'sub',
      allowSubAgents: false,
      subAgentAccessMode: 'selected',
      allowedSubAgentIds: [],
      maxParallelWorkers: 1,
      workerPreset: sub.workerPreset,
      archived: false,
      enableWebSearch: sub.enableWebSearch,
      thinkingLevel: sub.thinkingLevel ?? null,
      workerMaxSteps: sub.maxSteps ?? null,
      workerTimeoutSec: sub.timeoutSec ?? null,
    });
    await db
      .insert(resources)
      .values({
        id: sub.agentId,
        kind: 'agents',
        name: sub.name,
        enabled: sub.enabled,
        config,
      })
      .onConflictDoUpdate({
        target: resources.id,
        set: {
          name: sub.name,
          enabled: sub.enabled,
          config,
          updatedAt: new Date(),
        },
      });
    const compiled = compileAgentCapabilityRules(sub, catalog);
    if (compiled) {
      await replaceAgentCapabilityVisibility(db, sub.agentId, compiled);
    }
  }

  // Upsert orchestrator agent
  const orchestratorConfig = agentConfigSchema.parse({
    description: blueprint.orchestrator.description,
    instructions: orchestratorInstructions,
    useCorePrompt: blueprint.orchestrator.useCorePrompt,
    agentRole: 'main',
    allowSubAgents: true,
    subAgentAccessMode: blueprint.orchestrator.subAgentAccessMode,
    allowedSubAgentIds: effectiveAllowedSubIds,
    maxParallelWorkers: blueprint.orchestrator.maxParallelWorkers,
    workerPreset: 'recon',
    archived: false,
    enableWebSearch: blueprint.orchestrator.enableWebSearch,
  });

  await db
    .insert(resources)
    .values({
      id: blueprint.orchestrator.agentId,
      kind: 'agents',
      name: blueprint.orchestrator.name,
      enabled: true,
      config: orchestratorConfig,
    })
    .onConflictDoUpdate({
      target: resources.id,
      set: {
        name: blueprint.orchestrator.name,
        enabled: true,
        config: orchestratorConfig,
        updatedAt: new Date(),
      },
    });

  const compiledOrch = compileAgentCapabilityRules(blueprint.orchestrator, catalog);
  if (compiledOrch) {
    await replaceAgentCapabilityVisibility(db, blueprint.orchestrator.agentId, compiledOrch);
  }

  if (options.setAsMainAgent) {
    await db.transaction(async (tx) => {
      await tx.execute(mainAgentLock);
      await tx
        .insert(settings)
        .values({ id: agentRoutingId, value: { mainAgentId: blueprint.orchestrator.agentId } })
        .onConflictDoUpdate({
          target: settings.id,
          set: { value: { mainAgentId: blueprint.orchestrator.agentId }, updatedAt: new Date() },
        });
    });
  }

  if (options.saveBlueprint !== false) {
    const existingSaved = await loadSavedOrchestrations(db);
    const nextBlueprints = [
      ...existingSaved.filter((item) => item.id !== blueprint.id),
      blueprint,
    ];
    await db
      .insert(settings)
      .values({
        id: ORCHESTRATION_SETTINGS_ID,
        value: { blueprints: nextBlueprints },
      })
      .onConflictDoUpdate({
        target: settings.id,
        set: {
          value: { blueprints: nextBlueprints },
          updatedAt: new Date(),
        },
      });
  }

  return {
    applied: true,
    blueprintId: blueprint.id,
    orchestratorId: blueprint.orchestrator.agentId,
    subAgentIds: blueprint.subAgents.map((s) => s.agentId),
    setAsMainAgent: Boolean(options.setAsMainAgent),
    validation,
  };
}
