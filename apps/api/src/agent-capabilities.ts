import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Database } from '@sentinelforge/database';
import {
  agentCapabilityVisibility,
  capabilityUsageLogs,
  resources,
} from '@sentinelforge/database/schema';
import { toolConfigSchema, type AgentCapabilityVisibilityItem } from '@sentinelforge/contracts';

export interface CapabilityVisibilityRow {
  resourceKind: 'tool' | 'skill' | 'mcp';
  resourceId: string;
  subToolName: string;
  enabled: boolean;
  deferred: boolean;
  gateSkillId: string | null;
}

export async function loadAgentCapabilityVisibility(
  db: Database,
  agentId: string,
): Promise<CapabilityVisibilityRow[]> {
  const rows = await db
    .select()
    .from(agentCapabilityVisibility)
    .where(eq(agentCapabilityVisibility.agentId, agentId));
  return rows.map((row) => ({
    resourceKind: row.resourceKind,
    resourceId: row.resourceId,
    subToolName: row.subToolName,
    enabled: row.enabled,
    deferred: row.deferred,
    gateSkillId: row.gateSkillId ?? null,
  }));
}

export async function loadAllAgentsCapabilityVisibility(
  db: Database,
): Promise<Map<string, CapabilityVisibilityRow[]>> {
  const rows = await db.select().from(agentCapabilityVisibility);
  const byAgent = new Map<string, CapabilityVisibilityRow[]>();
  for (const row of rows) {
    const list = byAgent.get(row.agentId) ?? [];
    list.push({
      resourceKind: row.resourceKind,
      resourceId: row.resourceId,
      subToolName: row.subToolName,
      enabled: row.enabled,
      deferred: row.deferred,
      gateSkillId: row.gateSkillId ?? null,
    });
    byAgent.set(row.agentId, list);
  }
  return byAgent;
}

export async function replaceAgentCapabilityVisibility(
  db: Database,
  agentId: string,
  items: AgentCapabilityVisibilityItem[],
): Promise<CapabilityVisibilityRow[]> {
  await db.transaction(async (tx) => {
    await tx
      .delete(agentCapabilityVisibility)
      .where(eq(agentCapabilityVisibility.agentId, agentId));
    if (items.length === 0) return;
    const deduped = new Map<string, AgentCapabilityVisibilityItem>();
    for (const item of items) {
      const key = `${item.resourceKind}:${item.resourceId}:${item.subToolName ?? ''}`;
      deduped.set(key, item);
    }
    await tx.insert(agentCapabilityVisibility).values(
      [...deduped.values()].map((item) => ({
        id: randomUUID(),
        agentId,
        resourceKind: item.resourceKind,
        resourceId: item.resourceId,
        subToolName: item.subToolName ?? '',
        enabled: item.enabled,
        deferred: item.deferred,
        gateSkillId: item.gateSkillId ?? null,
      })),
    );
  });
  return loadAgentCapabilityVisibility(db, agentId);
}

export async function loadCapabilityUsageSummary(
  db: Database,
  agentId?: string,
): Promise<Array<{ kind: string; capabilityKey: string; count: number; lastUsedAt: string | null }>> {
  const whereClause = agentId ? eq(capabilityUsageLogs.agentId, agentId) : undefined;
  const rows = await db
    .select({
      kind: capabilityUsageLogs.kind,
      capabilityKey: capabilityUsageLogs.capabilityKey,
      count: sql<number>`count(*)::int`,
      lastUsedAt: sql<string | null>`max(${capabilityUsageLogs.createdAt})::text`,
    })
    .from(capabilityUsageLogs)
    .where(whereClause)
    .groupBy(capabilityUsageLogs.kind, capabilityUsageLogs.capabilityKey);
  return rows;
}

export function recordCapabilityUsage(
  db: Database,
  input: {
    kind: 'tool' | 'skill' | 'mcp';
    capabilityKey: string;
    agentId?: string | null;
    projectId?: string | null;
    conversationId?: string | null;
  },
) {
  void db
    .insert(capabilityUsageLogs)
    .values({
      id: randomUUID(),
      kind: input.kind,
      capabilityKey: input.capabilityKey,
      agentId: input.agentId ?? null,
      projectId: input.projectId ?? null,
      conversationId: input.conversationId ?? null,
    })
    .catch(() => {
      // Non-critical telemetry; never fail tool execution.
    });
}

const DEFAULT_DEFERRED_MCP_SERVERS = new Set<string>(['mcp-playwright-browser']);

const DEFAULT_DEFERRED_BUILTIN_TOOLS = new Set<string>([
  'get_project_report_context',
  'export_project_report',
  'create_project',
  'mount_project_files',
  'delete_project_fact',
  'delete_project_fact_edge',
  'delete_finding',
]);

export function filterCapabilitiesForAgent<
  TTool extends typeof resources.$inferSelect,
  TSkill extends { id: string; name: string },
>(input: {
  visibilityRows: CapabilityVisibilityRow[];
  tools: TTool[];
  skills: TSkill[];
  selectedSkillIds?: string[];
  webSearchEnabled: boolean;
  agentEnableWebSearch: boolean;
}) {
  const byKey = new Map<string, CapabilityVisibilityRow>();
  for (const row of input.visibilityRows) {
    byKey.set(`${row.resourceKind}:${row.resourceId}:${row.subToolName}`, row);
  }

  const visibleSkills = input.skills.filter((skill) => {
    const rule = byKey.get(`skill:${skill.id}:`);
    return rule ? rule.enabled : true;
  });

  const skillNameById = new Map(visibleSkills.map((s) => [s.id, s.name]));
  const preselectedSkillSet = new Set(input.selectedSkillIds ?? []);

  const activeTools: TTool[] = [];
  const deferredTools: Array<{
    resource: TTool;
    gateSkillId: string | null;
    gateSkillName: string | null;
  }> = [];

  for (const resource of input.tools) {
    if (
      (resource.name === 'web_search' || resource.name === 'web_fetch') &&
      !(input.webSearchEnabled && input.agentEnableWebSearch)
    ) {
      continue;
    }
    if (resource.name === 'unlock_deferred_tools') {
      continue; // Added conditionally below only if deferredTools.length > 0
    }

    const parsedTool = toolConfigSchema.parse(resource.config);
    if (parsedTool.adapter === 'mcp' && parsedTool.serverId) {
      const serverRule = byKey.get(`mcp:${parsedTool.serverId}:`);
      const toolRule = byKey.get(`mcp:${parsedTool.serverId}:${resource.name}`);
      const isEnabled = toolRule ? toolRule.enabled : serverRule ? serverRule.enabled : true;
      if (!isEnabled) continue;

      const isDeferred = toolRule
        ? toolRule.deferred
        : serverRule
          ? serverRule.deferred
          : DEFAULT_DEFERRED_MCP_SERVERS.has(parsedTool.serverId);
      const gateSkillId = toolRule?.gateSkillId ?? serverRule?.gateSkillId ?? null;
      const gateSatisfied = gateSkillId ? preselectedSkillSet.has(gateSkillId) : false;

      if ((isDeferred || gateSkillId) && !gateSatisfied) {
        deferredTools.push({
          resource,
          gateSkillId,
          gateSkillName: gateSkillId ? skillNameById.get(gateSkillId) ?? null : null,
        });
        continue;
      }
      activeTools.push(resource);
      continue;
    }

    const toolRule = byKey.get(`tool:${resource.id}:`) ?? byKey.get(`tool:${resource.name}:`);
    if (toolRule && !toolRule.enabled) continue;

    const isDeferred = toolRule
      ? toolRule.deferred
      : DEFAULT_DEFERRED_BUILTIN_TOOLS.has(resource.name);
    const gateSkillId = toolRule?.gateSkillId ?? null;
    const gateSatisfied = gateSkillId ? preselectedSkillSet.has(gateSkillId) : false;

    if ((isDeferred || gateSkillId) && !gateSatisfied) {
      deferredTools.push({
        resource,
        gateSkillId,
        gateSkillName: gateSkillId ? skillNameById.get(gateSkillId) ?? null : null,
      });
      continue;
    }

    activeTools.push(resource);
  }

  if (deferredTools.length > 0) {
    const unlockTool = input.tools.find((t) => t.name === 'unlock_deferred_tools');
    if (unlockTool) activeTools.push(unlockTool);
  }

  return { activeTools, deferredTools, visibleSkills };
}
