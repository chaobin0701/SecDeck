import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  agentCapabilitiesUpdateSchema,
  agentConfigSchema,
  idParamsSchema,
  mainAgentInputSchema,
  orchestrationApplyInputSchema,
  orchestrationBlueprintSchema,
} from '@sentinelforge/contracts';
import { auditLogs, resources, settings } from '@sentinelforge/database/schema';
import { agentRoutingId, mainAgentLock, readMainAgent } from '../agents.js';
import {
  loadAgentCapabilityVisibility,
  loadAllAgentsCapabilityVisibility,
  loadCapabilityUsageSummary,
  replaceAgentCapabilityVisibility,
} from '../agent-capabilities.js';
import {
  applyOrchestrationBlueprint,
  getCapabilitiesCatalog,
  listAllOrchestrations,
  validateOrchestrationBlueprint,
} from '../orchestrations.js';
import { audit } from '../access.js';
import { HttpError, requirePermission, type Services } from '../context.js';
import { HOST_CLI_CATALOG, loadCorePromptBaseline } from '../core-prompt.js';
import { internalFetch } from '@sentinelforge/shared/internal';

const responseSchema = z.object({
  agent: z.object({
    id: z.string(), kind: z.literal('agents'), name: z.string(), enabled: z.boolean(),
    config: agentConfigSchema, createdAt: z.date(), updatedAt: z.date(),
  }),
  capabilities: z.object({
    toolAccess: z.literal('all_enabled'), skillAccess: z.literal('all_enabled'),
    subAgentInvocationEnabled: z.literal(false),
  }),
});
function mainAgentResponse(agent: typeof resources.$inferSelect) {
  return { agent, capabilities: {
    toolAccess: 'all_enabled' as const, skillAccess: 'all_enabled' as const,
    subAgentInvocationEnabled: false as const,
  } };
}

export async function agentRoutes(app: FastifyInstance, { db, config }: Services) {
  app.get('/api/v1/agents/core-prompt', {
    schema: { tags: ['Agents'], summary: '读取随代码库版本化的内置核心 Prompt 与尾部执行锚点' },
  }, async (request) => {
    requirePermission(request, 'projects:read');
    return loadCorePromptBaseline();
  });

  app.get('/api/v1/tools/host-cli', {
    schema: { tags: ['Tools'], summary: '探测宿主机可用安全 CLI 工具箱状态' },
  }, async (request) => {
    requirePermission(request, 'projects:read');
    const names = HOST_CLI_CATALOG.map((item) => item.name);
    const capabilities = await internalFetch<{
      programs: Record<string, string | null>;
      versions?: Record<string, string | null>;
    }>(
      config.RUNTIME_URL,
      `/internal/capabilities?programs=${encodeURIComponent(JSON.stringify(names))}`,
      config.INTERNAL_SERVICE_TOKEN,
    ).catch(() => null);
    const items = HOST_CLI_CATALOG.map((item) => {
      const resolvedPath = capabilities?.programs?.[item.name] ?? null;
      return {
        ...item,
        installed: Boolean(resolvedPath),
        path: resolvedPath,
        version: capabilities?.versions?.[item.name] ?? null,
      };
    });
    return {
      runtimeReachable: Boolean(capabilities),
      installedCount: items.filter((item) => item.installed).length,
      totalCount: items.length,
      data: items,
    };
  });

  app.get('/api/v1/agents/main', {
    schema: { tags: ['Agents'], summary: '读取工作空间唯一主 Agent', response: { 200: responseSchema } },
  }, async (request) => {
    requirePermission(request, 'projects:read');
    return mainAgentResponse(await readMainAgent(db));
  });
  app.put('/api/v1/agents/main', {
    schema: { tags: ['Agents'], summary: '指定工作空间唯一主 Agent', body: mainAgentInputSchema, response: { 200: responseSchema } },
  }, async (request) => {
    requirePermission(request, 'platform:manage');
    const { agentId } = mainAgentInputSchema.parse(request.body);
    return db.transaction(async (transaction) => {
      await transaction.execute(mainAgentLock);
      const [agent] = await transaction.select().from(resources)
        .where(and(eq(resources.id, agentId), eq(resources.kind, 'agents')));
      if (!agent) throw new HttpError(404, 'AGENT_NOT_FOUND', 'Agent 配置不存在');
      if (!agent.enabled) throw new HttpError(409, 'AGENT_DISABLED', '请先启用该 Agent');
      const parsedAgentConfig = agentConfigSchema.safeParse(agent.config);
      if (!parsedAgentConfig.success) {
        throw new HttpError(422, 'INVALID_AGENT_CONFIG', 'Agent 配置无效，请先修正配置');
      }
      if (parsedAgentConfig.data.agentRole === 'sub') {
        throw new HttpError(400, 'SUB_AGENT_NOT_MAIN', '子 Agent 不能设为工作空间默认主 Agent');
      }
      await transaction.insert(settings).values({ id: agentRoutingId, value: { mainAgentId: agent.id } })
        .onConflictDoUpdate({ target: settings.id, set: { value: { mainAgentId: agent.id }, updatedAt: new Date() } });
      await transaction.insert(auditLogs).values(audit(request, 'agent.main.set', agent.id));
      return mainAgentResponse(agent);
    });
  });

  app.get('/api/v1/agents/:id/capabilities', {
    schema: { tags: ['Agents'], summary: '读取指定 Agent 的 Tool/Skill/MCP 可见性矩阵与调用频次', params: idParamsSchema },
  }, async (request) => {
    requirePermission(request, 'platform:manage');
    const { id } = idParamsSchema.parse(request.params);
    const [agent] = await db
      .select()
      .from(resources)
      .where(and(eq(resources.id, id), eq(resources.kind, 'agents')));
    if (!agent) throw new HttpError(404, 'AGENT_NOT_FOUND', 'Agent 配置不存在');
    const [items, usage] = await Promise.all([
      loadAgentCapabilityVisibility(db, id),
      loadCapabilityUsageSummary(db, id),
    ]);
    return { agentId: id, items, usage };
  });

  app.put('/api/v1/agents/:id/capabilities', {
    schema: {
      tags: ['Agents'],
      summary: '更新指定 Agent 的 Tool/Skill/MCP 可见性矩阵与延迟加载配置',
      params: idParamsSchema,
      body: agentCapabilitiesUpdateSchema,
    },
  }, async (request) => {
    requirePermission(request, 'platform:manage');
    const { id } = idParamsSchema.parse(request.params);
    const [agent] = await db
      .select()
      .from(resources)
      .where(and(eq(resources.id, id), eq(resources.kind, 'agents')));
    if (!agent) throw new HttpError(404, 'AGENT_NOT_FOUND', 'Agent 配置不存在');
    const { items } = agentCapabilitiesUpdateSchema.parse(request.body);
    const saved = await replaceAgentCapabilityVisibility(db, id, items);
    await db.insert(auditLogs).values(audit(request, 'agent.capabilities.update', id, { count: saved.length }));
    return { agentId: id, items: saved };
  });

  app.get('/api/v1/capabilities/usage', {
    schema: { tags: ['Agents'], summary: '读取工作空间 Tool/Skill/MCP 能力调用频次统计' },
  }, async (request) => {
    requirePermission(request, 'projects:read');
    const usage = await loadCapabilityUsageSummary(db);
    return { data: usage };
  });

  app.get('/api/v1/orchestrations', {
    schema: { tags: ['Agents'], summary: '列出内置与已保存的多 Agent 编排蓝图及静态校验结果' },
  }, async (request) => {
    requirePermission(request, 'projects:read');
    const items = await listAllOrchestrations(db);
    return { data: items };
  });

  app.get('/api/v1/orchestrations/catalog', {
    schema: {
      tags: ['Agents'],
      summary: '导出当前平台可用的 Tool/Skill/MCP/Agent 目录，供外部或内建 AI 设计编排使用',
    },
  }, async (request) => {
    requirePermission(request, 'platform:manage');
    return getCapabilitiesCatalog(db);
  });

  app.get('/api/v1/orchestrations/topology', {
    schema: {
      tags: ['Agents'],
      summary: '读取当前在线多 Agent 实时编排拓扑与各节点独立能力摘要',
    },
  }, async (request) => {
    requirePermission(request, 'projects:read');
    const [catalog, allVis, routingRows] = await Promise.all([
      getCapabilitiesCatalog(db),
      loadAllAgentsCapabilityVisibility(db),
      db.select().from(settings).where(eq(settings.id, agentRoutingId)),
    ]);
    const mainAgentId =
      routingRows[0]?.value &&
      typeof routingRows[0].value === 'object' &&
      typeof (routingRows[0].value as Record<string, unknown>).mainAgentId === 'string'
        ? String((routingRows[0].value as Record<string, unknown>).mainAgentId)
        : null;

    const enabledSkills = catalog.skills.filter((s) => s.enabled);
    const enabledMcps = catalog.mcpServers.filter((m) => m.enabled);
    const nonMcpTools = catalog.tools.filter((t) => t.adapter !== 'mcp' && t.enabled);

    const summaries: Record<
      string,
      {
        enabledSkillCount: number;
        totalSkillCount: number;
        sampleSkillNames: string[];
        enabledMcpNames: string[];
        disabledToolCount: number;
        totalToolCount: number;
        hasCustomRules: boolean;
      }
    > = {};

    for (const ag of catalog.agents) {
      const rules = allVis.get(ag.id) ?? [];
      const byKey = new Map(
        rules.map((r) => [`${r.resourceKind}:${r.resourceId}:${r.subToolName}`, r]),
      );
      const visibleSkills = enabledSkills.filter((sk) => {
        const rule = byKey.get(`skill:${sk.id}:`);
        return rule ? rule.enabled : true;
      });
      const visibleMcps = enabledMcps.filter((mcp) => {
        const rule = byKey.get(`mcp:${mcp.id}:`);
        return rule ? rule.enabled : true;
      });
      const disabledTools = nonMcpTools.filter((t) => {
        const rule = byKey.get(`tool:${t.id}:`) ?? byKey.get(`tool:${t.name}:`);
        return rule ? !rule.enabled : false;
      });
      summaries[ag.id] = {
        enabledSkillCount: visibleSkills.length,
        totalSkillCount: enabledSkills.length,
        sampleSkillNames: visibleSkills.slice(0, 6).map((s) => s.name),
        enabledMcpNames: visibleMcps.map((m) => m.name),
        disabledToolCount: disabledTools.length,
        totalToolCount: nonMcpTools.length,
        hasCustomRules: rules.length > 0,
      };
    }

    return {
      mainAgentId,
      summaries,
      totals: {
        skills: enabledSkills.length,
        tools: nonMcpTools.length,
        mcpServers: enabledMcps.length,
      },
    };
  });

  app.post('/api/v1/orchestrations/validate', {
    schema: {
      tags: ['Agents'],
      summary: '对多 Agent 编排蓝图 JSON 执行静态安全与拓扑校验（Dry-Run）',
      body: z.object({ blueprint: orchestrationBlueprintSchema }),
    },
  }, async (request) => {
    requirePermission(request, 'platform:manage');
    const { blueprint } = z.object({ blueprint: orchestrationBlueprintSchema }).parse(request.body);
    return validateOrchestrationBlueprint(db, blueprint);
  });

  app.post('/api/v1/orchestrations/apply', {
    schema: {
      tags: ['Agents'],
      summary: '校验并一键应用多 Agent 编排蓝图（更新主控白名单、子 Agent 与各自能力权限矩阵）',
      body: orchestrationApplyInputSchema,
    },
  }, async (request) => {
    requirePermission(request, 'platform:manage');
    const parsed = orchestrationApplyInputSchema.parse(request.body);
    const applied = await applyOrchestrationBlueprint(db, parsed.blueprint, {
      setAsMainAgent: parsed.setAsMainAgent,
      saveBlueprint: parsed.saveBlueprint,
    });
    await db.insert(auditLogs).values(
      audit(request, 'agent.orchestration.apply', parsed.blueprint.id, {
        orchestratorId: applied.orchestratorId,
        subAgentIds: applied.subAgentIds,
        setAsMainAgent: applied.setAsMainAgent,
      }),
    );
    return applied;
  });
}
