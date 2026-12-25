import { nativeDefinitions } from '@sentinelforge/tool-registry';
import { internalFetch } from '@sentinelforge/shared/internal';
import type { FastifyInstance } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { compileJsonSchema } from '../tools/json-schema.js';
import { resources, auditLogs } from '@sentinelforge/database/schema';
import {
  resourceInputSchema,
  resourceKindSchema,
  toolConfigSchema,
  mcpConfigSchema,
  skillConfigSchema,
  agentConfigSchema,
} from '@sentinelforge/contracts';
import { encryptSecret, decryptSecret } from '@sentinelforge/shared/crypto';
import { requirePermission, HttpError, type Services } from '../context.js';
import { audit } from '../access.js';
import {
  formatMcpError,
  mcpConnectionDigest,
  mcpConnectionManager,
  mcpToolResource,
  type McpConnectionManager,
  type McpRuntimeStatus,
} from '../tools/mcp.js';
import { assertAgentRemovable, mainAgentLock } from '../agents.js';
import { SkillDirectoryStore } from '../skill-files.js';

const resourceParams = z.object({ kind: resourceKindSchema, id: z.string().optional() });
const schemas = {
  tools: toolConfigSchema,
  mcp: mcpConfigSchema,
  skills: skillConfigSchema,
  agents: agentConfigSchema,
};
type ToolConfig = z.infer<typeof toolConfigSchema>;
type ToolManagement = {
  source: 'system' | 'mcp' | 'custom';
  definitionEditable: boolean;
  enabledEditable: boolean;
  deletable: boolean;
};

function toolManagement(record: typeof resources.$inferSelect): ToolManagement {
  const adapter =
    record.kind === 'tools' ? toolConfigSchema.parse(record.config).adapter : 'builtin';
  if (record.id.startsWith('builtin-') || adapter === 'builtin' || adapter === 'native')
    return {
      source: 'system',
      definitionEditable: false,
      enabledEditable: false,
      deletable: false,
    };
  if (record.id.startsWith('mcp-tool-') || adapter === 'mcp')
    return {
      source: 'mcp',
      definitionEditable: false,
      enabledEditable: true,
      deletable: false,
    };
  return {
    source: 'custom',
    definitionEditable: true,
    enabledEditable: true,
    deletable: true,
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'undefined';
}

export async function publicResource(
  record: typeof resources.$inferSelect,
  skillStore?: SkillDirectoryStore,
  runtime?: McpRuntimeStatus,
) {
  if (record.kind === 'skills')
    return {
      ...record,
      config: await (skillStore
        ? skillStore.hydrate(record, { scan: false })
        : Promise.resolve(skillConfigSchema.parse(record.config))),
    };
  const { encryptedEnv, ...config } = record.config;
  return {
    ...record,
    config: { ...config, ...(encryptedEnv ? { hasCredentials: true } : {}) },
    ...(record.kind === 'tools' ? { management: toolManagement(record) } : {}),
    ...(record.kind === 'mcp' && runtime ? { runtime } : {}),
  };
}

function decryptMcpSecrets(configuration: Record<string, unknown>, encryptionKey: string): string[] {
  if (typeof configuration.encryptedEnv !== 'string') return [];
  try {
    const parsed = JSON.parse(decryptSecret(configuration.encryptedEnv, encryptionKey)) as Record<
      string,
      unknown
    >;
    return Object.values(parsed).filter((v): v is string => typeof v === 'string' && v.length > 0);
  } catch {
    return [];
  }
}

export async function syncMcpServerTools(
  services: Pick<Services, 'db' | 'config'>,
  mcpManager: McpConnectionManager,
  serverId: string,
  options?: { auditRequest?: import('fastify').FastifyRequest },
) {
  const { db, config } = services;
  const [record] = await db
    .select()
    .from(resources)
    .where(and(eq(resources.id, serverId), eq(resources.kind, 'mcp')));
  if (!record) return null;

  const startedAt = Date.now();
  const existingTools = Array.isArray(record.config.tools) ? record.config.tools : [];
  let tools: Awaited<ReturnType<McpConnectionManager['listTools']>> = [];
  let health: {
    ok: boolean;
    message: string;
    checkedAt: string;
    latencyMs?: number;
    code?: string;
  } = {
    ok: false,
    message: '连接失败，请检查地址、命令和凭证',
    checkedAt: new Date().toISOString(),
  };

  try {
    tools = await mcpManager.listTools(serverId, record.config, config.ENCRYPTION_KEY);
    const latencyMs = Math.max(0, Date.now() - startedAt);
    health = {
      ok: true,
      message: `已发现 ${tools.length} 个工具（${latencyMs}ms）`,
      checkedAt: new Date().toISOString(),
      latencyMs,
    };
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const secrets = decryptMcpSecrets(record.config, config.ENCRYPTION_KEY);
    const formatted = formatMcpError(error, { secrets });
    health = {
      ok: false,
      message: formatted.message,
      code: formatted.code,
      checkedAt: new Date().toISOString(),
      latencyMs,
    };
  }

  const nextTools = health.ok ? tools : existingTools;
  await db.transaction(async (transaction) => {
    await transaction
      .update(resources)
      .set({ config: { ...record.config, tools: nextTools, health }, updatedAt: new Date() })
      .where(eq(resources.id, serverId));
    if (health.ok) {
      for (const tool of tools) {
        const managed = mcpToolResource(serverId, tool, record.enabled);
        const { id: toolId, ...values } = managed;
        await transaction
          .insert(resources)
          .values({ id: toolId, ...values })
          .onConflictDoUpdate({ target: resources.id, set: values });
      }
      const discovered = new Set(tools.map((tool) => `mcp-tool-${serverId}-${String(tool.name)}`));
      const managed = await transaction
        .select({ id: resources.id, config: resources.config })
        .from(resources)
        .where(eq(resources.kind, 'tools'));
      for (const toolRecord of managed) {
        if (
          toolRecord.config.adapter === 'mcp' &&
          toolRecord.config.serverId === serverId &&
          !discovered.has(toolRecord.id)
        ) {
          await transaction.delete(resources).where(eq(resources.id, toolRecord.id));
        }
      }
    }
    if (options?.auditRequest) {
      await transaction.insert(auditLogs).values(audit(options.auditRequest, 'mcp.connect', serverId));
    }
  });

  return {
    health,
    tools: health.ok ? tools : [],
    runtime: mcpManager.getRuntimeStatus(serverId),
  };
}

export async function bootstrapUndiscoveredMcpServers(
  services: Pick<Services, 'db' | 'config'>,
  mcpManager: McpConnectionManager,
  log?: { info: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void },
) {
  try {
    const records = await services.db
      .select()
      .from(resources)
      .where(and(eq(resources.kind, 'mcp'), eq(resources.enabled, true)));
    const targets = records.filter((record) => {
      const tools = Array.isArray(record.config.tools) ? record.config.tools : [];
      return tools.length === 0;
    });
    if (targets.length === 0) return;

    const concurrency = 2;
    let index = 0;
    const worker = async () => {
      while (index < targets.length) {
        const current = targets[index++];
        if (!current) break;
        const result = await syncMcpServerTools(services, mcpManager, current.id).catch(() => null);
        if (result?.health.ok) {
          log?.info(
            { serverId: current.id, name: current.name, toolCount: result.tools.length },
            'MCP startup auto-discovery succeeded',
          );
        } else if (result) {
          log?.warn(
            { serverId: current.id, name: current.name, message: result.health.message },
            'MCP startup auto-discovery failed',
          );
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  } catch (error) {
    log?.warn({ err: error }, 'MCP startup auto-discovery error');
  }
}
export async function resourceRoutes(app: FastifyInstance, services: Services) {
  const { db, config } = services;
  const mcp = () => services.mcp ?? mcpConnectionManager();
  const skillStore = new SkillDirectoryStore(config.dataDirectory);
  const syncingListChanged = new Set<string>();
  const lastHealthCheckAt = new Map<string, number>();

  mcp().setToolsChangedHandler(async (serverId) => {
    if (syncingListChanged.has(serverId)) return;
    syncingListChanged.add(serverId);
    try {
      await syncMcpServerTools({ db, config }, mcp(), serverId);
    } catch {
      /* background sync failure is captured in health status */
    } finally {
      syncingListChanged.delete(serverId);
    }
  });

  const resourceListQuery = z.object({
    view: z.enum(['full', 'summary']).default('full'),
  });

  app.get(
    '/api/v1/resources/:kind',
    { schema: { tags: ['Resources'], params: resourceParams, querystring: resourceListQuery } },
    async (request) => {
      requirePermission(request, 'projects:read');
      const { kind } = resourceParams.parse(request.params);
      const { view } = resourceListQuery.parse(request.query);
      const records = await db.select().from(resources).where(eq(resources.kind, kind)).orderBy(resources.createdAt);
      if (kind === 'skills' && view === 'summary') {
        return {
          data: records.map((record) => {
            const parsed = skillConfigSchema.parse(record.config);
            return {
              ...record,
              config: {
                ...parsed,
                instructions: '',
              },
            };
          }),
        };
      }
      if (kind === 'mcp')
        return {
          data: await Promise.all(
            records.map((record) =>
              publicResource(record, skillStore, mcp().getRuntimeStatus(record.id)),
            ),
          ),
        };
      if (kind !== 'tools')
        return { data: await Promise.all(records.map((record) => publicResource(record, skillStore))) };
      const required = records.filter((record) => record.config.adapter === 'cli').map((record) => (record.config.command as string[] | undefined)?.[0]).filter((program): program is string => Boolean(program));
      const capabilities = await internalFetch<{ programs: Record<string, string | null> }>(config.RUNTIME_URL, `/internal/capabilities?programs=${encodeURIComponent(JSON.stringify(required.slice(0, 100)))}`, config.INTERNAL_SERVICE_TOKEN).catch(() => null);
      return { data: await Promise.all(records.map(async (record) => {
        const tool = toolConfigSchema.parse(record.config);
        const dependency = tool.executor === 'python' ? 'python3' : tool.executor === 'powershell' ? 'pwsh' : ['bash', 'nmap', 'nuclei'].includes(tool.executor) ? tool.executor : tool.adapter === 'cli' ? tool.command[0] : null;
        const available = !dependency || Boolean(capabilities?.programs[dependency]);
        return { ...(await publicResource(record, skillStore)), availability: { available, dependency, path: dependency ? capabilities?.programs[dependency] ?? null : null, status: available ? 'available' : capabilities ? 'not_installed' : 'unavailable' } };
      })) };

    },
  );
  app.get(
    '/api/v1/resources/:kind/:id',
    { schema: { tags: ['Resources'], params: resourceParams.required() } },
    async (request) => {
      requirePermission(request, 'projects:read');
      const { kind, id } = resourceParams.required().parse(request.params);
      const [record] = await db
        .select()
        .from(resources)
        .where(and(eq(resources.kind, kind), eq(resources.id, id)));
      if (!record) throw new HttpError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      const runtime = kind === 'mcp' ? mcp().getRuntimeStatus(record.id) : undefined;
      return publicResource(record, skillStore, runtime);
    },
  );
  app.get(
    '/api/v1/runtime/capabilities',
    { schema: { tags: ['Runtime'] } },
    async (request) => {
      requirePermission(request, 'projects:read');
      const enabled = await db.select().from(resources).where(eq(resources.kind, 'tools'));
      try {
        const capabilities = await internalFetch<{ executionMode: string; data: Array<Record<string, unknown>>; programs: Record<string, string | null> }>(config.RUNTIME_URL, '/internal/capabilities', config.INTERNAL_SERVICE_TOKEN);
        return { ...capabilities, data: capabilities.data.map((item) => {
          const resource = enabled.find((record) => record.config.adapter === 'native' && record.name === item.name);
          return { ...item, resourceId: resource?.id, enabled: resource?.enabled ?? false, editable: false, executable: Boolean(item.installed && resource?.enabled) };
        }) };
      } catch {
        return { executionMode: 'host', programs: {}, data: nativeDefinitions.map((tool) => ({ id: `pi-${tool.name}`, name: tool.name, title: tool.name, description: tool.description, category: tool.name === 'read' || tool.name === 'write' || tool.name === 'edit' ? 'filesystem' : tool.name === 'codemode' ? 'runtime' : 'shell', source: 'pi-durable', status: 'unavailable', installed: false, enabled: true, editable: false, executable: false })) };
      }
    },
  );
  async function save(request: import('fastify').FastifyRequest) {
    requirePermission(request, 'platform:manage');
    const { kind, id } = resourceParams.parse(request.params);
    const input = resourceInputSchema.parse(request.body);
    const parsed = schemas[kind].parse(input.config) as Record<string, unknown>;
    if (kind === 'mcp') {
      delete parsed.health;
      delete parsed.tools;
    }
    if (kind === 'tools') {
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(input.name))
        throw new HttpError(400, 'INVALID_TOOL_NAME', '工具名称需为英文字母、数字及下划线');
      if (!id && ['builtin', 'native'].includes(String(parsed.adapter)))
        throw new HttpError(
          400,
          'SYSTEM_TOOL_MANAGED',
          '内置工具由系统维护，自定义工具请使用 CLI 或 MCP 适配器',
        );
      if (parsed.adapter === 'cli' && !(parsed as ToolConfig).command.length)
        throw new HttpError(400, 'CLI_COMMAND_REQUIRED', 'CLI 工具至少需要一条命令');
      if (parsed.adapter === 'mcp' && !parsed.serverId)
        throw new HttpError(400, 'MCP_SERVER_REQUIRED', 'MCP 工具必须关联一个 MCP 服务');
      try {
        compileJsonSchema(parsed.parameters as Record<string, unknown>);
      } catch {
        throw new HttpError(400, 'INVALID_SCHEMA', '工具参数 JSON Schema 无效');
      }
    }
    let previousRecord: typeof resources.$inferSelect | undefined;
    let mcpConnectionChanged = false;
    const saved = await db.transaction(async (transaction) => {
      if (kind === 'agents') {
        await transaction.execute(mainAgentLock);
        if (id && !input.enabled) await assertAgentRemovable(transaction, id);
      }
      const [previous] = id
        ? await transaction
            .select()
            .from(resources)
            .where(and(eq(resources.id, id), eq(resources.kind, kind)))
        : [];
      if (id && !previous) throw new HttpError(404, 'NOT_FOUND', '配置不存在');
      previousRecord = previous;
      if (kind === 'tools' && previous) {
        const currentConfig = toolConfigSchema.parse(previous.config);
        if (parsed.adapter !== currentConfig.adapter)
          throw new HttpError(409, 'TOOL_ADAPTER_LOCKED', '工具适配器类型不可修改');
        if (toolManagement(previous).source === 'system') {
          const unchanged =
            input.enabled === true &&
            input.name === previous.name &&
            canonicalJson(parsed) === canonicalJson(currentConfig);
          if (!unchanged)
            throw new HttpError(
              409,
              'SYSTEM_TOOL_IMMUTABLE',
              '内置工具和 Pi 工具始终启用，不能关闭或修改',
            );
        }
        if (
          toolManagement(previous).source !== 'custom' &&
          (input.name !== previous.name ||
            canonicalJson({ ...parsed, requiresApproval: undefined }) !== canonicalJson({ ...currentConfig, requiresApproval: undefined }))
        )
          throw new HttpError(
            409,
            'TOOL_DEFINITION_LOCKED',
            '系统或 MCP 管理工具仅允许调整启用状态和审批设置',
          );
      }
      if (kind === 'mcp') {
        if (parsed.env)
          parsed.encryptedEnv = encryptSecret(JSON.stringify(parsed.env), config.ENCRYPTION_KEY);
        else if (previous?.config.encryptedEnv) parsed.encryptedEnv = previous.config.encryptedEnv;
        delete parsed.env;
        if (previous) {
          mcpConnectionChanged =
            mcpConnectionDigest(previous.config) !== mcpConnectionDigest(parsed);
          if (!mcpConnectionChanged) {
            if (Array.isArray(previous.config.tools)) parsed.tools = previous.config.tools;
            if (previous.config.health) parsed.health = previous.config.health;
          }
        } else {
          mcpConnectionChanged = true;
        }
      }
      const recordId = id ?? crypto.randomUUID();
      if (kind === 'skills') {
        const currentSkills = skillConfigSchema.parse(parsed);
        currentSkills.schemaVersion = 2;
        currentSkills.entrypoint = currentSkills.entrypoint || 'SKILL.md';
        currentSkills.directory = previousRecord
          ? skillConfigSchema.parse(previousRecord.config).directory ||
            (await skillStore.allocateDirectory(input.name, recordId))
          : await skillStore.allocateDirectory(input.name, recordId);
        parsed.description = currentSkills.description;
        parsed.instructions = currentSkills.instructions;
        parsed.schemaVersion = currentSkills.schemaVersion;
        parsed.entrypoint = currentSkills.entrypoint;
        parsed.directory = currentSkills.directory;
        if (currentSkills.source) parsed.source = currentSkills.source;
      }
      const values = {
        name: input.name,
        enabled: input.enabled,
        config: parsed,
        updatedAt: new Date(),
      };
      const [record] = id
        ? await transaction.update(resources).set(values).where(eq(resources.id, id)).returning()
        : await transaction
            .insert(resources)
            .values({ id: recordId, kind, ...values })
            .returning();
      if (kind === 'mcp' && previous && previous.enabled !== input.enabled) {
        const managedTools = await transaction
          .select({ id: resources.id, config: resources.config })
          .from(resources)
          .where(eq(resources.kind, 'tools'));
        for (const toolRecord of managedTools) {
          if (toolRecord.config.adapter === 'mcp' && toolRecord.config.serverId === recordId) {
            await transaction
              .update(resources)
              .set({ enabled: input.enabled, updatedAt: new Date() })
              .where(eq(resources.id, toolRecord.id));
          }
        }
      }
      await transaction.insert(auditLogs).values(audit(request, 'resource.save', recordId));
      return record;
    });
    if (kind === 'mcp' && (!saved.enabled || mcpConnectionChanged)) {
      await mcp().closeServer(saved.id);
    }
    if (kind === 'skills') {
      try {
        const parsed = skillConfigSchema.parse(saved.config);
        const hydrated = await skillStore.writeEntry(saved, parsed);
        const [updated] = await db
          .update(resources)
          .set({ config: hydrated, updatedAt: new Date() })
          .where(eq(resources.id, saved.id))
          .returning();
        return publicResource(updated, skillStore);
      } catch (error) {
        if (previousRecord) {
          await db
            .update(resources)
            .set({
              name: previousRecord.name,
              enabled: previousRecord.enabled,
              config: previousRecord.config,
              updatedAt: previousRecord.updatedAt,
            })
            .where(eq(resources.id, previousRecord.id));
        } else {
          await db.delete(resources).where(eq(resources.id, saved.id));
          await skillStore.removeSkill(saved);
        }
        throw error;
      }
    }
    return publicResource(
      saved,
      skillStore,
      kind === 'mcp' ? mcp().getRuntimeStatus(saved.id) : undefined,
    );
  }
  app.post(
    '/api/v1/resources/:kind',
    { schema: { tags: ['Resources'], params: resourceParams, body: resourceInputSchema } },
    async (request, reply) => reply.code(201).send(await save(request)),
  );
  app.put(
    '/api/v1/resources/:kind/:id',
    { schema: { tags: ['Resources'], params: resourceParams, body: resourceInputSchema } },
    save,
  );
  app.delete(
    '/api/v1/resources/:kind/:id',
    { schema: { tags: ['Resources'], params: resourceParams } },
    async (request, reply) => {
      requirePermission(request, 'platform:manage');
      const { kind, id } = resourceParams.parse(request.params);
      let removedSkill: typeof resources.$inferSelect | undefined;
      await db.transaction(async (transaction) => {
        if (kind === 'tools') {
          const [record] = await transaction
            .select()
            .from(resources)
            .where(and(eq(resources.id, id!), eq(resources.kind, kind)));
          if (!record) throw new HttpError(404, 'NOT_FOUND', '配置不存在');
          if (toolManagement(record).source !== 'custom')
            throw new HttpError(409, 'TOOL_DEFINITION_LOCKED', '系统或 MCP 管理工具不可删除');
        }
        if (kind === 'agents') {
          await transaction.execute(mainAgentLock);
          await assertAgentRemovable(transaction, id!);
          const [agentRecord] = await transaction
            .select()
            .from(resources)
            .where(and(eq(resources.id, id!), eq(resources.kind, 'agents')));
          if (!agentRecord) throw new HttpError(404, 'NOT_FOUND', '配置不存在');
          const cfg =
            agentRecord.config && typeof agentRecord.config === 'object'
              ? (agentRecord.config as Record<string, unknown>)
              : {};
          if (!cfg.archived) {
            throw new HttpError(
              409,
              'AGENT_ARCHIVE_REQUIRED',
              '请先归档该 Agent 角色，再执行彻底删除',
            );
          }
        }
        const removed = await transaction
          .delete(resources)
          .where(and(eq(resources.id, id!), eq(resources.kind, kind)))
          .returning();
        if (!removed.length) throw new HttpError(404, 'NOT_FOUND', '配置不存在');
        if (kind === 'mcp') {
          const managedTools = await transaction
            .select({ id: resources.id, config: resources.config })
            .from(resources)
            .where(eq(resources.kind, 'tools'));
          for (const toolRecord of managedTools) {
            if (toolRecord.config.adapter === 'mcp' && toolRecord.config.serverId === id) {
              await transaction.delete(resources).where(eq(resources.id, toolRecord.id));
            }
          }
        }
        if (kind === 'skills') removedSkill = removed[0];
        await transaction.insert(auditLogs).values(audit(request, 'resource.delete', id));
      });
      if (kind === 'mcp') await mcp().closeServer(id!);
      if (removedSkill) await skillStore.removeSkill(removedSkill);
      return reply.code(204).send();
    },
  );
  app.post(
    '/api/v1/mcp/:id/connect',
    { schema: { tags: ['MCP'], params: z.object({ id: z.string() }) } },
    async (request) => {
      requirePermission(request, 'platform:manage');
      const { id } = z.object({ id: z.string() }).parse(request.params);
      const result = await syncMcpServerTools({ db, config }, mcp(), id, {
        auditRequest: request,
      });
      if (!result) throw new HttpError(404, 'NOT_FOUND', 'MCP 服务不存在');
      return result;
    },
  );
  app.post(
    '/api/v1/mcp/:id/ping',
    {
      schema: {
        tags: ['MCP'],
        params: z.object({ id: z.string() }),
        body: z.object({ wakeIfIdle: z.boolean().optional() }).optional(),
      },
    },
    async (request) => {
      requirePermission(request, 'projects:read');
      const { id } = z.object({ id: z.string() }).parse(request.params);
      const body = z
        .object({ wakeIfIdle: z.boolean().optional() })
        .optional()
        .parse(request.body ?? undefined);
      const [record] = await db
        .select()
        .from(resources)
        .where(and(eq(resources.id, id), eq(resources.kind, 'mcp')));
      if (!record) throw new HttpError(404, 'NOT_FOUND', 'MCP 服务不存在');
      const transport = String(record.config.transport ?? 'http');
      const onlyIfConnected = transport === 'stdio' && body?.wakeIfIdle !== true;
      const pingResult = await mcp().ping(id, record.config, config.ENCRYPTION_KEY, {
        onlyIfConnected,
      });
      if (!pingResult.skipped) {
        const existingTools = Array.isArray(record.config.tools) ? record.config.tools : [];
        const health = {
          ok: pingResult.ok,
          message: pingResult.ok
            ? `连接正常 · 已缓存 ${existingTools.length} 个工具（${pingResult.latencyMs}ms）`
            : pingResult.message,
          ...(pingResult.code ? { code: pingResult.code } : {}),
          checkedAt: pingResult.checkedAt,
          latencyMs: pingResult.latencyMs,
        };
        await db
          .update(resources)
          .set({ config: { ...record.config, health }, updatedAt: new Date() })
          .where(eq(resources.id, id));
        return { health, runtime: pingResult.runtime, skipped: false };
      }
      return {
        health: (record.config.health as Record<string, unknown> | undefined) ?? null,
        runtime: pingResult.runtime,
        skipped: true,
      };
    },
  );
  app.post(
    '/api/v1/mcp/health-check',
    {
      schema: {
        tags: ['MCP'],
        body: z.object({ force: z.boolean().optional() }).optional(),
      },
    },
    async (request) => {
      requirePermission(request, 'projects:read');
      const body = z
        .object({ force: z.boolean().optional() })
        .optional()
        .parse(request.body ?? undefined);
      const force = body?.force === true;
      const cooldownMs = 15_000;
      const records = await db
        .select()
        .from(resources)
        .where(and(eq(resources.kind, 'mcp'), eq(resources.enabled, true)));

      const results = await Promise.all(
        records.map(async (record) => {
          const transport = String(record.config.transport ?? 'http');
          const now = Date.now();
          const lastChecked = lastHealthCheckAt.get(record.id) ?? 0;
          const withinCooldown = !force && now - lastChecked < cooldownMs;
          // Stdio servers are checked only when already running (never spawned just for page-view probes).
          const onlyIfConnected = transport === 'stdio' || withinCooldown;
          if (!onlyIfConnected) lastHealthCheckAt.set(record.id, now);
          const pingResult = await mcp().ping(record.id, record.config, config.ENCRYPTION_KEY, {
            onlyIfConnected,
          });
          if (!pingResult.skipped) {
            const existingTools = Array.isArray(record.config.tools) ? record.config.tools : [];
            const health = {
              ok: pingResult.ok,
              message: pingResult.ok
                ? `连接正常 · 已缓存 ${existingTools.length} 个工具（${pingResult.latencyMs}ms）`
                : pingResult.message,
              ...(pingResult.code ? { code: pingResult.code } : {}),
              checkedAt: pingResult.checkedAt,
              latencyMs: pingResult.latencyMs,
            };
            await db
              .update(resources)
              .set({ config: { ...record.config, health }, updatedAt: new Date() })
              .where(eq(resources.id, record.id));
            return { id: record.id, health, runtime: pingResult.runtime, skipped: false };
          }
          return {
            id: record.id,
            health: (record.config.health as Record<string, unknown> | undefined) ?? null,
            runtime: pingResult.runtime,
            skipped: true,
          };
        }),
      );
      return { data: results };
    },
  );
}
