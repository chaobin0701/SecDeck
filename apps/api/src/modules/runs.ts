import { getProjectScope } from '@sentinelforge/core';
import {
  importAttachmentFromPath,
  projectFilesDirectory,
  sessionWorkspace,
  syncProjectFilesToWorkspace,
} from '@sentinelforge/shared/workspaces';
import { internalFetch, validServiceToken } from '@sentinelforge/shared/internal';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  runs,
  commands,
  resources,
  providers,
  conversations,
  messages,
  runEvents,
  auditLogs,
  projects,
  projectGoals,
  projectConstraints,
  projectIntelligence,
  projectFacts,
  projectFiles,
  projectReports,
  reportVersions,
  factEdges,
  artifacts,
  settings,
  findings,
  toolCalls,
} from '@sentinelforge/database/schema';
import {
  runPreviewSchema,
  runContextReferenceSchema,
  runInputSchema,
  idParamsSchema,
  runtimeRunSchema,
  agentConfigSchema,
  defaultWrapupPrompt,
  generativeFormPromptSection,
  resolveWorkerThinkingLevel,
  runtimeSettingsDefaults,
  runtimeSettingsSchema,
  skillConfigSchema,
  taskProgressPromptSection,
  thinkingLevelSchema,
  toolConfigSchema,
  workerThinkingPolicySchema,
} from '@sentinelforge/contracts';
import type { Database } from '@sentinelforge/database';
import { decryptSecret } from '@sentinelforge/shared/crypto';
import type { Services } from '../context.js';
import { requirePermission, HttpError } from '../context.js';
import { assertConversationAccess } from './conversations.js';
import { authenticateRequest } from '../identity.js';
import { audit } from '../access.js';
import { ArtifactStorage } from '../storage.js';
import type { Dispatcher } from '../dispatcher.js';
import { mainAgentLock, readMainAgent } from '../agents.js';
import { retryApprovalPolicy } from '../tools/risk.js';
import { publicArtifact } from './artifacts.js';
import {
  HOST_CLI_CATALOG,
  HOST_NODE_LIBS,
  HOST_PYTHON_LIBS,
  loadCorePromptBaseline,
} from '../core-prompt.js';
import { verifyRunOutputs } from '../workspace-artifacts.js';
import { composeRunContext, type PromptReferencedItem } from '../context-composer.js';
import {
  filterCapabilitiesForAgent,
  loadAgentCapabilityVisibility,
  recordCapabilityUsage,
} from '../agent-capabilities.js';
import { SkillDirectoryStore } from '../skill-files.js';

export function publicRun(record: typeof runs.$inferSelect) {
  const {
    snapshot,
    inputDigest: _digest,
    costUsd: _legacyCost,
    ...data
  } = record;
  const runtimeSnapshot =
    snapshot && typeof snapshot === 'object' && 'runtime' in snapshot
      ? (snapshot.runtime as { thinkingLevel?: unknown; workerThinkingLevel?: unknown } | undefined)
      : undefined;
  const inputSnapshot =
    snapshot && typeof snapshot === 'object' && 'input' in snapshot
      ? (snapshot.input as { references?: unknown } | undefined)
      : undefined;
  const parsedThinking = thinkingLevelSchema.safeParse(runtimeSnapshot?.thinkingLevel);
  const parsedWorkerThinking = thinkingLevelSchema.safeParse(runtimeSnapshot?.workerThinkingLevel);
  const parsedReferences = z.array(runContextReferenceSchema).safeParse(inputSnapshot?.references);
  return {
    ...data,
    ...(parsedThinking.success ? { thinkingLevel: parsedThinking.data } : {}),
    ...(parsedWorkerThinking.success ? { workerThinkingLevel: parsedWorkerThinking.data } : {}),
    ...(parsedReferences.success && parsedReferences.data.length > 0
      ? { references: parsedReferences.data }
      : {}),
  };
}
const RUNTIME_IMAGE_DATA_LIMIT = 24 * 1024 * 1024;

export async function runtimeInput(record: typeof runs.$inferSelect, services: Services) {
  const runtime = record.snapshot.runtime as Record<string, unknown>;
  const credentials = record.snapshot.providers as Array<typeof providers.$inferSelect>;
  const snapshotInput = record.snapshot.input as { attachmentIds?: unknown } | undefined;
  const attachmentIds = Array.isArray(snapshotInput?.attachmentIds)
    ? snapshotInput.attachmentIds.filter((value): value is string => typeof value === 'string')
    : [];
  const attachments = attachmentIds.length
    ? await services.db
        .select()
        .from(artifacts)
        .where(and(eq(artifacts.conversationId, record.conversationId), inArray(artifacts.id, attachmentIds)))
    : [];
  const attachmentsById = new Map(attachments.map((attachment) => [attachment.id, attachment]));
  const images: Array<{ filename: string; contentType: 'image/png' | 'image/jpeg' | 'image/jpg' | 'image/gif' | 'image/webp'; data: string }> = [];
  let imageDataLength = 0;
  for (const attachmentId of attachmentIds) {
    const attachment = attachmentsById.get(attachmentId);
    if (!attachment) throw new Error(`运行附件不存在: ${attachmentId}`);
    if (!/^image\/(png|jpeg|jpg|gif|webp)$/i.test(attachment.contentType)) continue;
    const content = await new ArtifactStorage(services).bytes(attachment.storageKey);
    const data = content.toString('base64');
    imageDataLength += data.length;
    if (imageDataLength > RUNTIME_IMAGE_DATA_LIMIT)
      throw new Error('本次运行的图片总大小过大，请减少图片数量或压缩图片后重试');
    images.push({
      filename: attachment.filename,
      contentType: attachment.contentType.toLowerCase() as (typeof images)[number]['contentType'],
      data,
    });
  }
  return runtimeRunSchema.parse({
    ...runtime,
    runId: record.id,
    sessionId: record.conversationId,
    taskProgress: record.taskProgress ?? null,
    desired:
      record.status === 'pausing' || record.status === 'paused'
        ? 'paused'
        : record.status === 'cancelling'
          ? 'cancelled'
          : 'running',
    providers: credentials.map((provider) => ({
      ...provider,
      apiKey: decryptSecret(provider.encryptedKey!, services.config.ENCRYPTION_KEY),
    })),
    images,
  });
}

async function loadRunPromptEnvironment(config: Services['config']) {
  const hostCliNames = HOST_CLI_CATALOG.map((item) => item.name);
  const pythonModules = HOST_PYTHON_LIBS.map((item) => item.module);
  const nodeModules = HOST_NODE_LIBS.map((item) => item.module);
  const capabilities = await internalFetch<{
    programs: Record<string, string | null>;
    versions?: Record<string, string | null>;
    pythonModules?: Record<string, boolean>;
    nodeModules?: Record<string, boolean>;
  }>(
    config.RUNTIME_URL,
    `/internal/capabilities?programs=${encodeURIComponent(JSON.stringify(hostCliNames))}&pythonModules=${encodeURIComponent(JSON.stringify(pythonModules))}&nodeModules=${encodeURIComponent(JSON.stringify(nodeModules))}`,
    config.INTERNAL_SERVICE_TOKEN,
  ).catch(() => null);
  return {
    capabilities,
    corePrompt: loadCorePromptBaseline(),
    availableHostClis: HOST_CLI_CATALOG
      .filter((item) => Boolean(capabilities?.programs[item.name]))
      .map((item) => ({
        name: item.name,
        category: item.category,
        version: capabilities?.versions?.[item.name] ?? null,
      })),
    availablePythonLibs: HOST_PYTHON_LIBS
      .filter((item) => Boolean(capabilities?.pythonModules?.[item.module]))
      .map((item) => item.label),
    availableNodeLibs: HOST_NODE_LIBS
      .filter((item) => Boolean(capabilities?.nodeModules?.[item.module]))
      .map((item) => item.label),
  };
}

export async function buildRunPreview(db: Database, services: Services, projectId: string | null) {
  const agent = await readMainAgent(db);
  const agentConfig = agentConfigSchema.parse(agent.config);
  const [project] = projectId
    ? await db.select().from(projects).where(eq(projects.id, projectId))
    : [];
  const facts = project
    ? await db
        .select()
        .from(projectFacts)
        .where(and(eq(projectFacts.project_id, project.id), eq(projectFacts.status, 'active')))
        .limit(100)
    : [];
  const projectFactEdges = project
    ? await db
        .select()
        .from(factEdges)
        .where(eq(factEdges.project_id, project.id))
        .orderBy(desc(factEdges.created_at))
        .limit(500)
    : [];
  const scope = getProjectScope(project);
  const projectFindings = project
    ? await db
        .select()
        .from(findings)
        .where(eq(findings.project_id, project.id))
        .limit(100)
    : [];
  const [previewGoals, previewConstraints, previewIntelligence] = project
    ? await Promise.all([
        db
          .select()
          .from(projectGoals)
          .where(eq(projectGoals.projectId, project.id))
          .orderBy(desc(projectGoals.priority))
          .limit(50),
        db
          .select()
          .from(projectConstraints)
          .where(eq(projectConstraints.projectId, project.id))
          .orderBy(desc(projectConstraints.createdAt))
          .limit(50),
        db
          .select()
          .from(projectIntelligence)
          .where(eq(projectIntelligence.projectId, project.id))
          .orderBy(desc(projectIntelligence.updatedAt))
          .limit(60),
      ])
    : [[], [], []];
  const definitions = await db.select().from(resources).where(eq(resources.enabled, true));
  const skillStore = new SkillDirectoryStore(services.config.dataDirectory);
  const availableSkills = await Promise.all(
    definitions
      .filter((resource) => resource.kind === 'skills')
      .map((resource) => skillStore.hydrateRecord(resource, { scan: false })),
  );
  const {
    capabilities,
    corePrompt,
    availableHostClis,
    availablePythonLibs,
    availableNodeLibs,
  } = await loadRunPromptEnvironment(services.config);
  const [platform] = await db.select().from(settings).where(eq(settings.id, 'platform'));
  const parsedRuntimeSettings = runtimeSettingsSchema
    .strip()
    .parse({ ...runtimeSettingsDefaults, ...platform?.value });
  const rawTools = definitions
    .filter((resource) => resource.kind === 'tools')
    .filter((resource) => {
      if (resource.name === 'ask_user' && !parsedRuntimeSettings.enableAskUser) return false;
      if (resource.name === 'update_task_progress' && !parsedRuntimeSettings.enableTaskProgress) return false;
      if (resource.name === 'dispatch_workers' && !agentConfig.allowSubAgents) return false;
      if (
        ['update_project', 'upsert_project_goal', 'update_project_goal', 'set_project_constraints'].includes(
          resource.name,
        )
      ) {
        return false;
      }
      const tool = toolConfigSchema.parse(resource.config);
      const program = tool.executor === 'python' ? 'python3'
        : ['nmap', 'nuclei', 'bash'].includes(tool.executor) ? tool.executor
        : tool.executor === 'powershell' ? 'pwsh'
        : null;
      if (program && capabilities && !capabilities.programs[program]) return false;
      return tool.adapter !== 'mcp' || definitions.some(
        (server) => server.kind === 'mcp' && server.id === tool.serverId,
      );
    });
  const visibilityRows = await loadAgentCapabilityVisibility(db, agent.id);
  const {
    activeTools: tools,
    deferredTools,
    visibleSkills,
  } = filterCapabilitiesForAgent({
    visibilityRows,
    tools: rawTools,
    skills: availableSkills,
    webSearchEnabled: parsedRuntimeSettings.webSearchEnabled,
    agentEnableWebSearch: agentConfig.enableWebSearch,
  });
  const configuredProviders = await db.select().from(providers).where(eq(providers.enabled, true));
  const provider = configuredProviders.find((item) => item.isDefault) ?? configuredProviders[0];
  const model = provider?.models.find((item) => item.isDefault) ?? provider?.models[0];
  const systemInstructions = [
    parsedRuntimeSettings.systemInstructions,
    parsedRuntimeSettings.enableGenerativeForm ? generativeFormPromptSection : '',
    parsedRuntimeSettings.enableTaskProgress ? taskProgressPromptSection : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const composed = composeRunContext({
    systemInstructions,
    agentInstructions: agentConfig.instructions,
    corePrompt: agentConfig.useCorePrompt !== false ? corePrompt : null,
    availableHostClis,
    availablePythonLibs,
    availableNodeLibs,
    subAgentOrchestration: agentConfig.allowSubAgents
      ? {
          maxParallelWorkers: agentConfig.maxParallelWorkers,
          subAgents: (
            await db
              .select()
              .from(resources)
              .where(and(eq(resources.kind, 'agents'), eq(resources.enabled, true)))
          ).flatMap((resource) => {
            const parsed = agentConfigSchema.safeParse(resource.config);
            if (!parsed.success || parsed.data.archived || parsed.data.agentRole !== 'sub') {
              return [];
            }
            if (
              agentConfig.subAgentAccessMode === 'selected' &&
              !agentConfig.allowedSubAgentIds.includes(resource.id)
            ) {
              return [];
            }
            return [
              {
                id: resource.id,
                name: resource.name,
                description: parsed.data.description,
                workerPreset: parsed.data.workerPreset,
              },
            ];
          }),
        }
      : null,
    project: project
      ? {
          id: project.id,
          name: project.name,
          endpoint: project.endpoint,
          goal: project.goal ?? '',
          constraintsText: project.constraints ?? '',
          facts: facts.map((fact) => ({
            factKey: fact.fact_key,
            category: fact.category,
            summary: fact.summary,
            body: fact.body,
            confidence: fact.confidence,
            status: fact.status,
            graphLayer: fact.graph_layer,
            explorationState: fact.exploration_state,
            attributes: fact.attributes ?? {},
            pinned: fact.pinned,
            relatedVulnerabilityId: fact.related_vulnerability_id,
          })),
          factEdges: projectFactEdges.map((edge) => ({
            id: edge.id,
            sourceFactKey: edge.source_fact_key,
            targetFactKey: edge.target_fact_key,
            edgeType: edge.edge_type,
            description: edge.description ?? '',
          })),
          findings: projectFindings.map((finding) => ({
            id: finding.id,
            title: finding.title,
            description: finding.description,
            severity: finding.severity,
            status: finding.status,
            target: finding.target,
            evidence: finding.evidence ?? '',
            recommendation: finding.recommendation ?? '',
            runId: finding.run_id,
          })),
          goals: previewGoals.map((g) => ({
            id: g.id,
            title: g.title,
            vulnClass: g.vulnClass,
            status: g.status,
            priority: g.priority,
          })),
          constraints: previewConstraints.map((c) => ({
            id: c.id,
            kind: c.kind,
            text: c.text,
          })),
          intelligence: previewIntelligence.map((intel) => ({
            id: intel.id,
            kind: intel.kind,
            title: intel.title,
            content: intel.content,
            evidence: intel.evidence,
            confidence: intel.confidence,
            assetKeys: intel.assetKeys ?? [],
          })),
        }
      : null,
    skills: visibleSkills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.config.description,
    })),
    deferredTools: deferredTools.map((item) => ({
      name: item.resource.name,
      description: toolConfigSchema.parse(item.resource.config).description,
      gateSkillName: item.gateSkillName,
    })),
    selectedSkills: [],
    attachments: [],
  });
  return runPreviewSchema.parse({
    agent: { id: agent.id, name: agent.name, description: agentConfig.description },
    project: {
      id: project?.id ?? null,
      name: project?.name ?? '独立会话',
      endpoint: project?.endpoint ?? '',
      scope,
    },
    model: {
      providerId: provider?.id ?? '',
      providerName: provider?.name ?? '',
      modelId: model?.id ?? '',
      modelName: model?.alias || model?.id || '',
    },
    runtime: {
      instructions: composed.instructions,
      context: composed.context,
      systemInstructions,
      agentInstructions: agentConfig.instructions,
      promptSections: composed.promptSections,
      maxSteps:
        agentConfig.maxLoops ??
        Number(platform?.value.maxLoops ?? runtimeSettingsDefaults.maxLoops),
      timeoutSec:
        agentConfig.inferenceTimeout ??
        Number(platform?.value.inferenceTimeout ?? 120),
      maxConcurrentTasks: Number(platform?.value.maxConcurrentTasks ?? 3),
      maxRetries: parsedRuntimeSettings.maxRetries,
      thinkingLevel: parsedRuntimeSettings.defaultThinkingLevel,
      workerThinkingLevel: resolveWorkerThinkingLevel(
        parsedRuntimeSettings.defaultThinkingLevel,
        parsedRuntimeSettings.workerThinkingPolicy,
      ),
    },
    tools: tools.map((resource) => {
      const parsed = toolConfigSchema.parse(resource.config);
      return {
        id: resource.id,
        name: resource.name,
        description: parsed.description,
        executor: parsed.executor,
        requiresApproval: parsed.requiresApproval,
        scopeRequired: parsed.scopeRequired,
      };
    }),
    skills: availableSkills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.config.description,
    })),
  });
}

async function loadConversationUnlockedToolNames(
  db: Services['db'],
  conversationId: string,
): Promise<Set<string>> {
  const rows = await db
    .select({ result: toolCalls.result })
    .from(toolCalls)
    .innerJoin(runs, eq(toolCalls.runId, runs.id))
    .where(
      and(
        eq(runs.conversationId, conversationId),
        eq(toolCalls.name, 'unlock_deferred_tools'),
        eq(toolCalls.status, 'success'),
      ),
    )
    .limit(100);
  const unlocked = new Set<string>();
  for (const row of rows) {
    const items = (row.result as { unlocked?: Array<{ name?: unknown }> } | null)?.unlocked;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (typeof item?.name === 'string' && item.name.trim()) {
        unlocked.add(item.name.trim());
      }
    }
  }
  return unlocked;
}

function promoteUnlockedDeferredTools<
  TResource extends { name: string },
  TDeferred extends { resource: TResource },
>(
  activeTools: TResource[],
  deferredTools: TDeferred[],
  unlockedNames: ReadonlySet<string>,
): { activeTools: TResource[]; deferredTools: TDeferred[] } {
  if (unlockedNames.size === 0 || deferredTools.length === 0) {
    return { activeTools, deferredTools };
  }
  const existingNames = new Set(activeTools.map((t) => t.name));
  const promoted: TResource[] = [...activeTools];
  const remaining: TDeferred[] = [];
  for (const item of deferredTools) {
    if (unlockedNames.has(item.resource.name)) {
      if (!existingNames.has(item.resource.name)) {
        promoted.push(item.resource);
        existingNames.add(item.resource.name);
      }
    } else {
      remaining.push(item);
    }
  }
  const finalActive =
    remaining.length === 0
      ? promoted.filter((t) => t.name !== 'unlock_deferred_tools')
      : promoted;
  return { activeTools: finalActive, deferredTools: remaining };
}

export async function runRoutes(app: FastifyInstance, services: Services, dispatcher: Dispatcher) {
  const { db, config } = services;
  app.post('/internal/runs/:id/verify', { schema: { hide: true } }, async (request) => {
    if (!validServiceToken(request.headers.authorization, config.INTERNAL_SERVICE_TOKEN))
      throw new HttpError(401, 'UNAUTHORIZED', '内部服务认证失败');
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const [record] = await db.select().from(runs).where(eq(runs.id, id));
    if (!record || record.snapshot.manual)
      throw new HttpError(404, 'NOT_FOUND', '任务不存在');
    return verifyRunOutputs(services, record);
  });
  async function getRun(request: FastifyRequest, permission: 'projects:read' | 'runs:execute') {
    const actor = requirePermission(request, permission);
    const { id } = idParamsSchema.parse(request.params);
    const [record] = await db.select().from(runs).where(eq(runs.id, id));
    if (!record) throw new HttpError(404, 'NOT_FOUND', '任务不存在');
    await assertConversationAccess(db, actor, record.conversationId);
    return record;
  }

  app.get(
    '/api/v1/agent-run-preview',
    { schema: { tags: ['Agents'], querystring: z.object({ projectId: z.string().optional() }) } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const query = z.object({ projectId: z.string().optional() }).parse(request.query);
      const preview = await buildRunPreview(db, services, query.projectId ?? null);
      await audit(request, 'agent.run.preview', query.projectId ?? undefined);
      return preview;
    },
  );
  app.get(
    '/api/v1/sessions/:id/runs',
    { schema: { tags: ['Runs'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertConversationAccess(db, actor, id);
      return {
        data: (
          await db
            .select()
            .from(runs)
            .where(eq(runs.conversationId, id))
            .orderBy(desc(runs.createdAt))
        ).map(publicRun),
      };
    },
  );
  app.get(
    '/api/v1/runs/:id',
    { schema: { tags: ['Runs'], params: idParamsSchema } },
    async (request) => publicRun(await getRun(request, 'projects:read')),
  );
  app.post(
    '/api/v1/sessions/:id/runs',
    { schema: { tags: ['Runs'], params: idParamsSchema, body: runInputSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'runs:execute');
      const { id } = idParamsSchema.parse(request.params);
      const conversation = await assertConversationAccess(db, actor, id);
      if (conversation.archived)
        throw new HttpError(409, 'SESSION_ARCHIVED', '请先恢复已归档的会话');
      const input = runInputSchema.parse(request.body);
      const digest = createHash('sha256')
        .update(JSON.stringify({ sessionId: id, ...input }))
        .digest('hex');
      const [previous] = await db
        .select()
        .from(runs)
        .where(and(eq(runs.createdBy, actor.id), eq(runs.requestId, input.requestId)));
      if (previous) {
        if (previous.inputDigest !== digest)
          throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', '相同请求 ID 已用于其他输入');
        return reply.code(200).send(publicRun(previous));
      }
      const definitions = await db.select().from(resources).where(eq(resources.enabled, true));
      let agent: typeof definitions[number];
      if (input.agentId) {
        const selected = definitions.find(
          (resource) => resource.kind === 'agents' && resource.id === input.agentId,
        );
        if (!selected) {
          throw new HttpError(404, 'AGENT_NOT_FOUND', '所选角色不存在或已停用');
        }
        agent = selected;
      } else {
        agent = await readMainAgent(db);
      }
      const agentConfig = agentConfigSchema.parse(agent.config);
      if (input.agentId && agentConfig.agentRole === 'sub') {
        throw new HttpError(400, 'SUB_AGENT_NOT_SELECTABLE', '子 Agent 仅支持由主 Agent 编排调用，不能直接用于对话');
      }
      const configured = await db.select().from(providers).where(eq(providers.enabled, true));
      const provider =
        configured.find((item) => item.id === input.providerId) ??
        (!input.providerId ? (configured.find((item) => item.isDefault) ?? configured[0]) : undefined);
      if (!provider?.encryptedKey)
        throw new HttpError(422, 'PROVIDER_REQUIRED', '请配置可用的模型服务商和 API Key');
      const model =
        provider.models.find((item) => item.id === input.modelId) ??
        (!input.modelId ? (provider.models.find((item) => item.isDefault) ?? provider.models[0]) : undefined);
      if (!model) throw new HttpError(422, 'MODEL_REQUIRED', '模型不存在，请检查模型配置');
      const [project] = conversation.projectId
        ? await db.select().from(projects).where(eq(projects.id, conversation.projectId))
        : [];
      if (project?.archived) throw new HttpError(409, 'PROJECT_ARCHIVED', '请先恢复已归档的项目');
      const facts = project
        ? await db
            .select()
            .from(projectFacts)
            .where(and(eq(projectFacts.project_id, project.id), eq(projectFacts.status, 'active')))
            .limit(100)
        : [];
      const projectFactEdges = project
        ? await db
            .select()
            .from(factEdges)
            .where(eq(factEdges.project_id, project.id))
            .orderBy(desc(factEdges.created_at))
            .limit(500)
        : [];
      const scope = getProjectScope(project);
      const projectFindings = project
        ? await db
            .select()
            .from(findings)
            .where(eq(findings.project_id, project.id))
            .limit(100)
        : [];
      const promptAttachments: Array<{
        filename: string;
        relativePath: string;
        contentType: string;
        kind: 'image' | 'binary' | 'text';
        textPreview?: string;
      }> = [];
      const artifactStorage = new ArtifactStorage(services);
      const binaryExtPattern = /\.(apk|ipa|jar|war|ear|so|dex|bin|exe|dll|dylib|pdf|zip|tar|gz|tgz|7z|rar|pcap|pcapng|docx|xlsx|pptx|png|jpg|jpeg|gif|webp|bmp|ico|mp4|mp3|wav)$/i;
      for (const attachmentId of input.attachmentIds) {
        const [attachment] = await db
          .select()
          .from(artifacts)
          .where(and(eq(artifacts.id, attachmentId), eq(artifacts.conversationId, id)));
        if (!attachment)
          throw new HttpError(404, 'ATTACHMENT_NOT_FOUND', '附件不存在或不属于当前会话');
        const sourcePath = artifactStorage.localPath(attachment.storageKey);
        const relative = await importAttachmentFromPath(
          config.dataDirectory,
          id,
          attachment.id,
          attachment.filename,
          sourcePath,
        );
        const imageMime = /^(image\/(png|jpeg|jpg|gif|webp))$/i.test(attachment.contentType);
        const binaryMime =
          imageMime ||
          binaryExtPattern.test(attachment.filename) ||
          /^(application\/(pdf|zip|x-7z-compressed|octet-stream|vnd\.android\.package-archive|java-archive))$/i.test(
            attachment.contentType,
          );
        let textPreview: string | undefined;
        if (!imageMime && !binaryMime && attachment.size > 0 && attachment.size <= 5 * 1024 * 1024) {
          const fh = await open(sourcePath, 'r');
          try {
            const buf = Buffer.alloc(Math.min(65536, attachment.size));
            const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
            textPreview = buf.subarray(0, bytesRead).toString('utf8').slice(0, 30000);
          } finally {
            await fh.close();
          }
        }
        promptAttachments.push({
          filename: attachment.filename,
          relativePath: relative,
          contentType: attachment.contentType,
          kind: imageMime ? 'image' : binaryMime ? 'binary' : 'text',
          ...(textPreview ? { textPreview } : {}),
        });
      }
      let syncedProjectFiles: Array<{
        id: string;
        filename: string;
        relativePath: string;
        size: number;
        note?: string;
      }> = [];
      if (project) {
        const projectFileRows = await db
          .select()
          .from(projectFiles)
          .where(eq(projectFiles.projectId, project.id))
          .orderBy(desc(projectFiles.createdAt));
        if (projectFileRows.length > 0) {
          const projectDir = await projectFilesDirectory(config.dataDirectory, project.id);
          const syncedPaths = await syncProjectFilesToWorkspace(
            config.dataDirectory,
            id,
            projectFileRows.map((row) => ({
              id: row.id,
              filename: row.filename,
              sourcePath: path.join(projectDir, row.id),
            })),
          );
          syncedProjectFiles = projectFileRows
            .map((row, idx) => ({
              id: row.id,
              filename: row.filename,
              relativePath: syncedPaths[idx] || path.join('project-assets', row.filename),
              size: row.size,
              ...(row.note ? { note: row.note } : {}),
            }))
            .filter((_, idx) => Boolean(syncedPaths[idx]));
        } else {
          await syncProjectFilesToWorkspace(config.dataDirectory, id, []);
        }
      }
      const skillStore = new SkillDirectoryStore(config.dataDirectory);
      let availableSkills = await Promise.all(
        definitions
          .filter((resource) => resource.kind === 'skills')
          .map((resource) => skillStore.hydrateRecord(resource, { scan: false })),
      );
      const effectiveSkillIds = [...input.skillIds];
      const chosenSkills = availableSkills.filter((skill) => effectiveSkillIds.includes(skill.id));
      if (input.skillIds.some((skillId) => !chosenSkills.some((skill) => skill.id === skillId)))
        throw new HttpError(400, 'INVALID_SKILL', '技能不存在或未启用');
      const {
        capabilities,
        corePrompt,
        availableHostClis,
        availablePythonLibs,
        availableNodeLibs,
      } = await loadRunPromptEnvironment(config);
      const [platform] = await db.select().from(settings).where(eq(settings.id, 'platform'));
      const runId = crypto.randomUUID();
      const parsedRuntimeSettings = runtimeSettingsSchema
        .strip()
        .parse({ ...runtimeSettingsDefaults, ...platform?.value });
      const rawTools = definitions
        .filter((resource) => resource.kind === 'tools')
        .filter((resource) => {
          if (resource.name === 'ask_user' && !parsedRuntimeSettings.enableAskUser) return false;
          if (resource.name === 'update_task_progress' && !parsedRuntimeSettings.enableTaskProgress) return false;
          if (resource.name === 'dispatch_workers' && !agentConfig.allowSubAgents) return false;
          if (
            ['update_project', 'upsert_project_goal', 'update_project_goal', 'set_project_constraints'].includes(
              resource.name,
            )
          ) {
            return false;
          }
          const tool = toolConfigSchema.parse(resource.config);
          const program = tool.executor === 'python' ? 'python3' : ['nmap', 'nuclei', 'bash'].includes(tool.executor) ? tool.executor : tool.executor === 'powershell' ? 'pwsh' : null;
          if (program && capabilities && !capabilities.programs[program]) return false;
          const serverEnabled = tool.adapter !== 'mcp' || definitions.some(
            (server) => server.kind === 'mcp' && server.id === tool.serverId,
          );
          return serverEnabled;
        });
      const allPlatformSkills = availableSkills;
      const visibilityRows = await loadAgentCapabilityVisibility(db, agent.id);
      const filteredCaps = filterCapabilitiesForAgent({
        visibilityRows,
        tools: rawTools,
        skills: allPlatformSkills,
        selectedSkillIds: effectiveSkillIds,
        webSearchEnabled: parsedRuntimeSettings.webSearchEnabled,
        agentEnableWebSearch: agentConfig.enableWebSearch,
      });
      const previouslyUnlocked = await loadConversationUnlockedToolNames(db, id);
      const { activeTools: tools, deferredTools } = promoteUnlockedDeferredTools(
        filteredCaps.activeTools,
        filteredCaps.deferredTools,
        previouslyUnlocked,
      );
      const visibleSkills = filteredCaps.visibleSkills;
      availableSkills = visibleSkills;
      for (const skill of chosenSkills) {
        recordCapabilityUsage(db, {
          kind: 'skill',
          capabilityKey: skill.name,
          agentId: agent.id,
          projectId: project?.id ?? null,
          conversationId: id,
        });
      }

      const systemInstructions = [
        parsedRuntimeSettings.systemInstructions,
        parsedRuntimeSettings.enableGenerativeForm ? generativeFormPromptSection : '',
        parsedRuntimeSettings.enableTaskProgress ? taskProgressPromptSection : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      const allowedSubAgentSet =
        agentConfig.subAgentAccessMode === 'selected'
          ? new Set(agentConfig.allowedSubAgentIds)
          : null;
      const subAgentExtraToolsMap = new Map<string, (typeof rawTools)[number]>();
      const mainToolNames = new Set([
        ...tools.map((t) => t.name),
        ...deferredTools.map((d) => d.resource.name),
      ]);
      const candidateSubAgents = agentConfig.allowSubAgents
        ? definitions
            .filter((resource) => resource.kind === 'agents' && resource.id !== agent.id)
            .filter((resource) => !allowedSubAgentSet || allowedSubAgentSet.has(resource.id))
            .map((resource) => {
              const parsed = agentConfigSchema.safeParse(resource.config);
              if (!parsed.success || parsed.data.archived || parsed.data.agentRole !== 'sub') {
                return null;
              }
              return { resource, config: parsed.data };
            })
            .filter((item): item is NonNullable<typeof item> => Boolean(item))
        : [];
      const availableSubAgents = await Promise.all(
        candidateSubAgents.map(async ({ resource, config: subConfig }) => {
          const subVisibility = await loadAgentCapabilityVisibility(db, resource.id);
          const {
            activeTools: subActiveTools,
            deferredTools: subDeferredTools,
            visibleSkills: subVisibleSkills,
          } = filterCapabilitiesForAgent({
            visibilityRows: subVisibility,
            tools: rawTools,
            skills: allPlatformSkills,
            webSearchEnabled: parsedRuntimeSettings.webSearchEnabled,
            agentEnableWebSearch: subConfig.enableWebSearch,
          });
          // Workers don't call unlock_deferred_tools; include explicitly enabled MCP tools on the sub-agent
          const explicitEnabledMcpServers = new Set(
            subVisibility
              .filter((r) => r.resourceKind === 'mcp' && r.enabled)
              .map((r) => r.resourceId),
          );
          const resolvedSubTools = [
            ...subActiveTools,
            ...subDeferredTools
              .map((d) => d.resource)
              .filter((res) => {
                const tc = toolConfigSchema.safeParse(res.config);
                return tc.success && tc.data.adapter === 'mcp' && Boolean(tc.data.serverId && explicitEnabledMcpServers.has(tc.data.serverId));
              }),
          ];
          const dedupSubToolNames = Array.from(new Set(resolvedSubTools.map((t) => t.name)));
          for (const subTool of resolvedSubTools) {
            if (!mainToolNames.has(subTool.name) && !subAgentExtraToolsMap.has(subTool.name)) {
              subAgentExtraToolsMap.set(subTool.name, subTool);
            }
          }
          return {
            id: resource.id,
            name: resource.name,
            description: subConfig.description,
            instructions: subConfig.instructions,
            workerPreset: subConfig.workerPreset,
            allowedToolNames: dedupSubToolNames,
            skills: subVisibleSkills.map((sk) => ({
              id: sk.id,
              name: sk.name,
              description: skillConfigSchema.safeParse(sk.config).data?.description ?? '',
            })),
            thinkingLevel: subConfig.thinkingLevel ?? null,
            maxSteps: subConfig.workerMaxSteps ?? null,
            timeoutSec: subConfig.workerTimeoutSec ?? null,
          };
        }),
      );
      const subAgentExtraTools = [...subAgentExtraToolsMap.values()];
      const referencedContext: PromptReferencedItem[] = [];
      if (input.references.length > 0) {
        const hasProjectRef = input.references.some((ref) => ref.kind !== 'quote');
        if (hasProjectRef && !project) {
          throw new HttpError(
            400,
            'PROJECT_REQUIRED_FOR_REFERENCE',
            '独立会话未绑定项目，无法引用项目漏洞、事实、资料或报告',
          );
        }
        const reportRefIds = Array.from(
          new Set(
            input.references
              .filter((ref): ref is Extract<(typeof input.references)[number], { kind: 'report' }> => ref.kind === 'report')
              .map((ref) => ref.id),
          ),
        );
        const projectReportMap = new Map<
          string,
          { id: string; title: string; currentVersion: number; markdownContent: string }
        >();
        if (project && reportRefIds.length > 0) {
          const matchedReports = await db
            .select()
            .from(projectReports)
            .where(and(eq(projectReports.projectId, project.id), inArray(projectReports.id, reportRefIds)));
          const versionRows = matchedReports.length
            ? await db
                .select()
                .from(reportVersions)
                .where(inArray(reportVersions.reportId, matchedReports.map((r) => r.id)))
                .orderBy(desc(reportVersions.versionNumber))
            : [];
          const latestVersionByReport = new Map<string, typeof reportVersions.$inferSelect>();
          for (const ver of versionRows) {
            if (!latestVersionByReport.has(ver.reportId)) {
              latestVersionByReport.set(ver.reportId, ver);
            }
          }
          for (const rep of matchedReports) {
            const latestVer = latestVersionByReport.get(rep.id);
            projectReportMap.set(rep.id, {
              id: rep.id,
              title: rep.title,
              currentVersion: latestVer?.versionNumber ?? rep.currentVersion,
              markdownContent: latestVer?.markdownContent ?? '',
            });
          }
        }
        for (const ref of input.references) {
          if (ref.kind === 'quote') {
            referencedContext.push({
              kind: 'quote',
              role: ref.role,
              text: ref.text,
              note: ref.note,
            });
            continue;
          }
          if (ref.kind === 'finding') {
            const matched = projectFindings.find((item) => item.id === ref.id);
            if (!matched) {
              throw new HttpError(
                400,
                'INVALID_REFERENCE',
                `引用的漏洞不存在或不属于当前会话绑定的项目: ${ref.label}`,
              );
            }
            referencedContext.push({
              kind: 'finding',
              id: matched.id,
              title: matched.title,
              severity: matched.severity,
              status: matched.status,
              target: matched.target,
              description: matched.description,
              evidence: matched.evidence ?? '',
              recommendation: matched.recommendation ?? '',
              note: ref.note,
            });
            continue;
          }
          if (ref.kind === 'fact') {
            const matched = facts.find((item) => item.id === ref.id || item.fact_key === ref.id);
            if (!matched) {
              throw new HttpError(
                400,
                'INVALID_REFERENCE',
                `引用的评估事实不存在或不属于当前会话绑定的项目: ${ref.label}`,
              );
            }
            referencedContext.push({
              kind: 'fact',
              id: matched.id,
              factKey: matched.fact_key,
              category: matched.category,
              summary: matched.summary,
              body: matched.body,
              confidence: matched.confidence,
              status: matched.status,
              attributes: matched.attributes ?? {},
              note: ref.note,
            });
            continue;
          }
          if (ref.kind === 'file') {
            const matched = syncedProjectFiles.find((item) => item.id === ref.id);
            if (!matched) {
              throw new HttpError(
                400,
                'INVALID_REFERENCE',
                `引用的资料文件不存在或不属于当前会话绑定的项目: ${ref.label}`,
              );
            }
            referencedContext.push({
              kind: 'file',
              id: matched.id,
              filename: matched.filename,
              relativePath: matched.relativePath,
              size: matched.size,
              fileNote: matched.note,
              note: ref.note,
            });
            continue;
          }
          if (ref.kind === 'report') {
            const matched = projectReportMap.get(ref.id);
            if (!matched) {
              throw new HttpError(
                400,
                'INVALID_REFERENCE',
                `引用的报告不存在或不属于当前会话绑定的项目: ${ref.label}`,
              );
            }
            const maxExcerpt = 12000;
            const truncated = matched.markdownContent.length > maxExcerpt;
            referencedContext.push({
              kind: 'report',
              id: matched.id,
              title: matched.title,
              version: matched.currentVersion,
              markdownExcerpt: truncated
                ? matched.markdownContent.slice(0, maxExcerpt)
                : matched.markdownContent,
              truncated,
              note: ref.note,
            });
          }
        }
      }

      const composed = composeRunContext({
        systemInstructions,
        agentInstructions: agentConfig.instructions,
        corePrompt: agentConfig.useCorePrompt !== false ? corePrompt : null,
        availableHostClis,
        availablePythonLibs,
        availableNodeLibs,
        subAgentOrchestration: agentConfig.allowSubAgents
          ? {
              maxParallelWorkers: agentConfig.maxParallelWorkers,
              subAgents: availableSubAgents.map((item) => ({
                id: item.id,
                name: item.name,
                description: item.description,
                workerPreset: item.workerPreset,
              })),
            }
          : null,
        project: project
          ? {
              id: project.id,
              name: project.name,
              endpoint: project.endpoint,
              goal: project.goal ?? '',
              constraintsText: project.constraints ?? '',
              facts: facts.map((fact) => ({
                factKey: fact.fact_key,
                category: fact.category,
                summary: fact.summary,
                body: fact.body,
                confidence: fact.confidence,
                status: fact.status,
                graphLayer: fact.graph_layer,
                explorationState: fact.exploration_state,
                attributes: fact.attributes ?? {},
                pinned: fact.pinned,
                relatedVulnerabilityId: fact.related_vulnerability_id,
              })),
              factEdges: projectFactEdges.map((edge) => ({
                id: edge.id,
                sourceFactKey: edge.source_fact_key,
                targetFactKey: edge.target_fact_key,
                edgeType: edge.edge_type,
                description: edge.description ?? '',
              })),
              findings: projectFindings.map((finding) => ({
                id: finding.id,
                title: finding.title,
                description: finding.description,
                severity: finding.severity,
                status: finding.status,
                target: finding.target,
                evidence: finding.evidence ?? '',
                recommendation: finding.recommendation ?? '',
                runId: finding.run_id,
              })),
              files: syncedProjectFiles,
              goals: (
                await db
                  .select()
                  .from(projectGoals)
                  .where(eq(projectGoals.projectId, project.id))
                  .orderBy(desc(projectGoals.priority))
                  .limit(50)
              ).map((g) => ({
                id: g.id,
                title: g.title,
                vulnClass: g.vulnClass,
                status: g.status,
                priority: g.priority,
              })),
              constraints: (
                await db
                  .select()
                  .from(projectConstraints)
                  .where(eq(projectConstraints.projectId, project.id))
                  .orderBy(desc(projectConstraints.createdAt))
                  .limit(50)
              ).map((c) => ({
                id: c.id,
                kind: c.kind,
                text: c.text,
              })),
              intelligence: (
                await db
                  .select()
                  .from(projectIntelligence)
                  .where(eq(projectIntelligence.projectId, project.id))
                  .orderBy(desc(projectIntelligence.updatedAt))
                  .limit(60)
              ).map((intel) => ({
                id: intel.id,
                kind: intel.kind,
                title: intel.title,
                content: intel.content,
                evidence: intel.evidence,
                confidence: intel.confidence,
                assetKeys: intel.assetKeys ?? [],
              })),
            }
          : null,
        skills: availableSkills.map((skill) => ({
          id: skill.id,
          name: skill.name,
          description: skill.config.description,
        })),
        selectedSkills: chosenSkills.map((skill) => ({
          id: skill.id,
          name: skill.name,
          description: skill.config.description,
          instructions: skill.config.instructions,
        })),
        attachments: promptAttachments,
        referencedContext,
        deferredTools: deferredTools.map((item) => ({
          name: item.resource.name,
          description: toolConfigSchema.parse(item.resource.config).description,
          gateSkillName: item.gateSkillName,
        })),
      });
      const snapshot = {
        input,
        executionMode: 'host',
        outputBaseline: null,
        scope,
        tools: [...tools, ...deferredTools.map((item) => item.resource), ...subAgentExtraTools],
        agent,
        skills: allPlatformSkills,
        permissions: actor.permissions,
        providers: configured.filter((item) => item.encryptedKey),
        runtime: {
          content: composed.referencedContextBlock
            ? `${input.content}\n\n<user_referenced_context>\n${composed.referencedContextBlock}\n</user_referenced_context>`
            : input.content,
          handoff: input.handoff,
          context: composed.context,
          promptSections: composed.promptSections,
          taskProgress: null,
          agentInstructions: agentConfig.instructions,
          allowSubAgents: agentConfig.allowSubAgents,
          maxParallelWorkers: agentConfig.maxParallelWorkers,
          workerMaxSteps: parsedRuntimeSettings.workerMaxSteps,
          workerTimeoutSec: parsedRuntimeSettings.workerTimeoutSec,
          subAgents: availableSubAgents,
          subAgentTools: subAgentExtraTools.map((resource) => {
            const parsed = toolConfigSchema.parse(resource.config);
            return {
              name: resource.name,
              description: parsed.description,
              parameters: parsed.parameters,
              replaySafe: parsed.replaySafe,
              readOnly: parsed.readOnly,
              source: parsed.adapter,
              structuredOutputSchema: parsed.structuredOutputSchema,
            };
          }),
          model: { provider: provider.id, modelId: model.id },
          maxConcurrentTasks: Number(platform?.value.maxConcurrentTasks ?? 3),
          maxSteps:
            agentConfig.maxLoops ??
            Number(platform?.value.maxLoops ?? runtimeSettingsDefaults.maxLoops),
          timeoutSec:
            agentConfig.inferenceTimeout ??
            Number(platform?.value.inferenceTimeout ?? 120),
          toolMemoryLimitMb: parsedRuntimeSettings.toolMemoryLimitMb,
          toolPidsLimit: parsedRuntimeSettings.toolPidsLimit,
          wrapupPrompt: agentConfig.wrapupPrompt.trim() || defaultWrapupPrompt,
          wrapupMaxTurns: agentConfig.wrapupMaxTurns,
          maxRetries: Math.min(
            5,
            Math.max(
              1,
              Math.round(
                Number(platform?.value.maxRetries ?? runtimeSettingsDefaults.maxRetries) ||
                  runtimeSettingsDefaults.maxRetries,
              ),
            ),
          ),
          ...(() => {
            const defaultLevel = thinkingLevelSchema
              .catch(runtimeSettingsDefaults.defaultThinkingLevel)
              .parse(platform?.value.defaultThinkingLevel);
            const workerPolicy = workerThinkingPolicySchema
              .catch(runtimeSettingsDefaults.workerThinkingPolicy)
              .parse(platform?.value.workerThinkingPolicy);
            const resolvedMain = input.thinkingLevel ?? defaultLevel;
            return {
              thinkingLevel: resolvedMain,
              workerThinkingLevel: resolveWorkerThinkingLevel(resolvedMain, workerPolicy),
            };
          })(),
          instructions: composed.instructions,
          tools: tools.map((resource) => {
            const parsed = toolConfigSchema.parse(resource.config);
            return {
              name: resource.name,
              description: parsed.description,
              parameters: parsed.parameters,
              replaySafe: parsed.replaySafe,
              readOnly: parsed.readOnly,
              source: parsed.adapter,
              structuredOutputSchema: parsed.structuredOutputSchema,
            };
          }),
          deferredTools: deferredTools.map((item) => {
            const parsed = toolConfigSchema.parse(item.resource.config);
            return {
              name: item.resource.name,
              description: parsed.description,
              parameters: parsed.parameters,
              replaySafe: parsed.replaySafe,
              readOnly: parsed.readOnly,
              source: parsed.adapter,
              gateSkillId: item.gateSkillId,
              gateSkillName: item.gateSkillName,
              structuredOutputSchema: parsed.structuredOutputSchema,
            };
          }),
        },
      };
      const record = await db.transaction(async (transaction) => {
        if (input.agentId) {
          const [currentAgent] = await transaction
            .select()
            .from(resources)
            .where(
              and(
                eq(resources.id, agent.id),
                eq(resources.kind, 'agents'),
                eq(resources.enabled, true),
              ),
            );
          if (!currentAgent || currentAgent.updatedAt.getTime() !== agent.updatedAt.getTime())
            throw new HttpError(409, 'AGENT_CHANGED', '所选角色已变更，请重新提交任务');
        } else {
          await transaction.execute(mainAgentLock);
          const currentAgent = await readMainAgent(transaction);
          if (currentAgent.id !== agent.id || currentAgent.updatedAt.getTime() !== agent.updatedAt.getTime())
            throw new HttpError(409, 'MAIN_AGENT_CHANGED', '主 Agent 已变化，请重新提交任务');
        }
        await transaction.execute(
          sql`select pg_advisory_xact_lock(hashtext(${actor.id + input.requestId}))`,
        );
        const [duplicate] = await transaction
          .select()
          .from(runs)
          .where(and(eq(runs.createdBy, actor.id), eq(runs.requestId, input.requestId)));
        if (duplicate) {
          if (duplicate.inputDigest !== digest)
            throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', '相同请求 ID 已用于其他输入');
          return duplicate;
        }
        const [created] = await transaction
          .insert(runs)
          .values({
            id: runId,
            conversationId: id,
            createdBy: actor.id,
            requestId: input.requestId,
            inputDigest: digest,
            status: 'queued',
            content: input.content,
            providerId: provider.id,
            modelId: model.id,
            agentId: agent.id,
            snapshot,
          })
          .returning();
        const attachmentNames = input.attachmentIds.length
          ? await transaction
              .select({ filename: artifacts.filename })
              .from(artifacts)
              .where(and(
                eq(artifacts.conversationId, id),
                inArray(artifacts.id, input.attachmentIds),
              ))
          : [];
        const userMessageContent = attachmentNames.length
          ? `${input.content}\n\n[附件：${attachmentNames.map((item) => item.filename).join('、')}]`
          : input.content;
        await transaction.insert(messages).values({
          id: `${runId}:user`,
          conversationId: id,
          runId,
          role: 'user',
          content: userMessageContent,
        });
        await transaction
          .insert(commands)
          .values([{ id: crypto.randomUUID(), runId, action: 'start' }, { id: `${runId}:archive`, runId, action: 'archive_outputs' }]);
        await transaction.insert(runEvents).values([
          {
            eventId: `${runId}:user:committed`,
            runId,
            conversationId: id,
            type: 'message.committed',
            data: {
              id: `${runId}:user`,
              entryId: `${runId}:user`,
              role: 'user',
              content: userMessageContent,
            },
          },
          {
            eventId: `${runId}:queued`,
            runId,
            conversationId: id,
            type: 'run.status',
            data: { status: 'queued' },
          },
        ]);
        await transaction
          .update(conversations)
          .set({ updatedAt: new Date() })
          .where(eq(conversations.id, id));
        await transaction.insert(auditLogs).values(audit(request, 'run.create', runId));
        return created;
      });
      return reply.code(202).send(publicRun(record));
    },
  );
  const controlInput = z.object({ action: z.enum(['pause', 'resume', 'cancel', 'compact']) });
  app.post(
    '/api/v1/runs/:id/control',
    { schema: { tags: ['Runs'], params: idParamsSchema, body: controlInput } },
    async (request) => {
      const record = await getRun(request, 'runs:execute');
      const { action } = controlInput.parse(request.body);
      const allowed: Record<string, string[]> = {
        pause: ['queued', 'running', 'awaiting_approval'],
        resume: ['paused', 'pausing'],
        cancel: ['queued', 'running', 'paused', 'pausing', 'awaiting_approval', 'cancelling'],
        compact: ['running', 'paused'],
      };
      if (!allowed[action].includes(record.status))
        throw new HttpError(409, 'INVALID_RUN_STATE', '当前任务状态不支持此操作');
      await db.transaction(async (transaction) => {
        await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${record.id}))`);
        const [current] = await transaction.select().from(runs).where(eq(runs.id, record.id));
        if (!allowed[action].includes(current.status))
          throw new HttpError(409, 'INVALID_RUN_STATE', '任务状态已变化，请刷新');
        const status =
          action === 'pause'
            ? 'pausing'
            : action === 'cancel'
              ? 'cancelling'
              : action === 'resume'
                ? 'queued'
                : current.status;
        await transaction
          .update(runs)
          .set({ status, updatedAt: new Date() })
          .where(eq(runs.id, record.id));
        await transaction
          .insert(commands)
          .values({ id: crypto.randomUUID(), runId: record.id, action });
        await transaction.insert(auditLogs).values(audit(request, `run.${action}`, record.id));
      });
      if (record.snapshot.manual && action === 'cancel') await dispatcher.cancelManual(record.id);
      return { accepted: true };
    },
  );
  app.post(
    '/api/v1/runs/:id/retry',
    { schema: { tags: ['Runs'], params: idParamsSchema } },
    async (request, reply) => {
      const record = await getRun(request, 'runs:execute');
      if (!['failed', 'cancelled'].includes(record.status))
        throw new HttpError(409, 'INVALID_RUN_STATE', '仅已失败或已取消的任务可以重试');
      const previous = (record.snapshot?.input ?? {}) as Partial<z.infer<typeof runInputSchema>>;
      const forwardHeaders: Record<string, string> = {};
      for (const headerName of [
        'cookie',
        'authorization',
        'x-api-key',
        'origin',
        'host',
        'x-forwarded-host',
        'x-forwarded-proto',
      ] as const) {
        const val = request.headers[headerName];
        if (typeof val === 'string' && val.length > 0) {
          forwardHeaders[headerName] = val;
        }
      }
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/sessions/${record.conversationId}/runs`,
        headers: forwardHeaders,
        payload: {
          requestId: crypto.randomUUID(),
          content: previous.content || record.content,
          ...(previous.providerId ? { providerId: previous.providerId } : {}),
          ...(previous.modelId ? { modelId: previous.modelId } : {}),
          ...(previous.agentId ? { agentId: previous.agentId } : {}),
          skillIds: Array.isArray(previous.skillIds) ? previous.skillIds : [],
          attachmentIds: Array.isArray(previous.attachmentIds) ? previous.attachmentIds : [],
          ...(previous.approvalPolicy ? { approvalPolicy: previous.approvalPolicy } : {}),
        },
      });
      let body: unknown;
      try {
        body = response.json();
      } catch {
        body = response.body;
      }
      if (response.statusCode < 300 && body && typeof body === 'object' && 'id' in body) {
        const created = body as { id: string };
        await db.update(runs).set({ retryOf: record.id }).where(eq(runs.id, created.id));
      }
      return reply.code(response.statusCode).send(body);
    },
  );
  app.post(
    '/api/v1/runs/:id/steer',
    {
      schema: {
        tags: ['Runs'],
        params: idParamsSchema,
        body: z.object({ content: z.string().trim().min(1).max(50000) }),
      },
    },
    async (request) => {
      const record = await getRun(request, 'runs:execute');
      if (!['running', 'awaiting_approval'].includes(record.status)) {
        throw new HttpError(409, 'INVALID_RUN_STATE', '当前任务未处于运行中，无法中途插入对话');
      }
      const { content } = z
        .object({ content: z.string().trim().min(1).max(50000) })
        .parse(request.body);
      try {
        await internalFetch(
          config.RUNTIME_URL,
          `/internal/runs/${encodeURIComponent(record.id)}/steer`,
          config.INTERNAL_SERVICE_TOKEN,
          { content },
          AbortSignal.timeout(10000),
        );
      } catch {
        throw new HttpError(409, 'RUN_NOT_BUSY', '任务状态已变更，请直接发送新消息');
      }
      const messageId = crypto.randomUUID();
      const createdAt = new Date();
      await db.transaction(async (transaction) => {
        await transaction.insert(messages).values({
          id: messageId,
          conversationId: record.conversationId,
          runId: record.id,
          role: 'user',
          content,
          createdAt,
        });
        await transaction.insert(runEvents).values({
          eventId: crypto.randomUUID(),
          runId: record.id,
          conversationId: record.conversationId,
          type: 'message.committed',
          data: {
            id: messageId,
            entryId: messageId,
            role: 'user',
            content,
            steered: true,
          },
          createdAt,
        });
        await transaction.insert(auditLogs).values(audit(request, 'run.steer', record.id));
      });
      return { steered: true, messageId };
    },
  );
  app.get(
    '/api/v1/sessions/:id/snapshot',
    { schema: { tags: ['Sessions'], params: idParamsSchema } },
    async (request) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      const query = z
        .object({
          runLimit: z.coerce.number().int().min(1).max(100).optional(),
          beforeRunId: z.string().min(1).optional(),
          includeToolMessages: z.enum(['true', 'false']).default('true'),
          includeReasoning: z.enum(['true', 'false']).default('true'),
        })
        .parse(request.query);
      await assertConversationAccess(db, actor, id);
      return db.transaction(
        async (transaction) => {
          const allExecutions = await transaction
            .select({
              id: runs.id,
              conversationId: runs.conversationId,
              createdBy: runs.createdBy,
              requestId: runs.requestId,
              status: runs.status,
              content: runs.content,
              providerId: runs.providerId,
              modelId: runs.modelId,
              agentId: runs.agentId,
              retryOf: runs.retryOf,
              output: runs.output,
              error: runs.error,
              taskProgress: runs.taskProgress,
              usage: runs.usage,
              createdAt: runs.createdAt,
              updatedAt: runs.updatedAt,
              completedAt: runs.completedAt,
              attachmentIds: sql<unknown>`${runs.snapshot}->'input'->'attachmentIds'`,
              references: sql<unknown>`${runs.snapshot}->'input'->'references'`,
              thinkingLevel: sql<unknown>`${runs.snapshot}->'runtime'->'thinkingLevel'`,
            })
            .from(runs)
            .where(eq(runs.conversationId, id))
            .orderBy(runs.createdAt);

          const totalRuns = allExecutions.length;
          let candidateExecutions = allExecutions;
          if (query.beforeRunId) {
            const pivotIdx = allExecutions.findIndex((r) => r.id === query.beforeRunId);
            candidateExecutions = pivotIdx > 0 ? allExecutions.slice(0, pivotIdx) : [];
          }
          const hasMoreRuns =
            query.runLimit !== undefined && candidateExecutions.length > query.runLimit;
          const executions =
            query.runLimit !== undefined
              ? candidateExecutions.slice(-query.runLimit)
              : candidateExecutions;
          const oldestRunId = executions[0]?.id ?? null;

          const windowRunIds = executions.map((execution) => execution.id);
          const messageConditions = [eq(messages.conversationId, id)];
          if (query.includeToolMessages === 'false') {
            messageConditions.push(ne(messages.role, 'tool'));
          }
          if (query.runLimit !== undefined || query.beforeRunId) {
            if (windowRunIds.length === 0) {
              if (!query.beforeRunId) {
                messageConditions.push(isNull(messages.runId));
              }
            } else if (!query.beforeRunId) {
              messageConditions.push(
                or(inArray(messages.runId, windowRunIds), isNull(messages.runId))!,
              );
            } else {
              messageConditions.push(inArray(messages.runId, windowRunIds));
            }
          }

          const items =
            (query.runLimit !== undefined || query.beforeRunId) &&
            query.beforeRunId &&
            windowRunIds.length === 0
              ? []
              : await transaction
                  .select({
                    id: messages.id,
                    conversationId: messages.conversationId,
                    runId: messages.runId,
                    role: messages.role,
                    content: messages.content,
                    reasoning:
                      query.includeReasoning === 'false'
                        ? sql<string | null>`null`
                        : messages.reasoning,
                    createdAt: messages.createdAt,
                  })
                  .from(messages)
                  .where(and(...messageConditions))
                  .orderBy(messages.createdAt, messages.id);

          const neededAttachmentIds = new Set<string>();
          for (const execution of executions) {
            if (Array.isArray(execution.attachmentIds)) {
              for (const value of execution.attachmentIds) {
                if (typeof value === 'string') neededAttachmentIds.add(value);
              }
            }
          }
          const attachmentRecords =
            neededAttachmentIds.size > 0
              ? await transaction
                  .select()
                  .from(artifacts)
                  .where(
                    and(
                      eq(artifacts.conversationId, id),
                      inArray(artifacts.id, [...neededAttachmentIds]),
                    ),
                  )
              : [];
          const attachmentById = new Map(attachmentRecords.map((record) => [record.id, record]));
          const attachmentsByRun = new Map<string, ReturnType<typeof publicArtifact>[]>();
          const publicRuns = executions.map(({ attachmentIds, references, thinkingLevel, ...runData }) => {
            const ids = Array.isArray(attachmentIds)
              ? attachmentIds.filter((value): value is string => typeof value === 'string')
              : [];
            attachmentsByRun.set(
              runData.id,
              ids
                .map((attachmentId) => attachmentById.get(attachmentId))
                .filter((record): record is (typeof attachmentRecords)[number] => Boolean(record))
                .map(publicArtifact),
            );
            const parsedReferences = z.array(runContextReferenceSchema).safeParse(references);
            const parsedThinking = thinkingLevelSchema.safeParse(thinkingLevel);
            return {
              ...runData,
              ...(parsedThinking.success ? { thinkingLevel: parsedThinking.data } : {}),
              ...(parsedReferences.success && parsedReferences.data.length > 0
                ? { references: parsedReferences.data }
                : {}),
            };
          });
          const publicMessages = items.map((message) => ({
            ...message,
            attachments:
              message.role === 'user' && message.runId
                ? attachmentsByRun.get(message.runId) ?? []
                : [],
          }));
          const [cursor] = await transaction
            .select({ seq: sql<number>`coalesce(max(${runEvents.seq}), 0)::bigint` })
            .from(runEvents)
            .where(eq(runEvents.conversationId, id));
          const latestRun = publicRuns[publicRuns.length - 1];

          // Compute lightweight session context usage breakdown from latest run snapshot + latest assistant turn usage
          const estimateTokens = (text: string): number => {
            if (!text) return 0;
            let cjk = 0;
            for (let i = 0; i < text.length; i += 1) {
              const code = text.charCodeAt(i);
              if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
            }
            const other = text.length - cjk;
            return Math.ceil(cjk / 1.5 + other / 4);
          };

          let contextUsage: {
            contextWindow: number;
            totalTokens: number;
            systemTokens: number;
            toolsTokens: number;
            messagesTokens: number;
            chatTokens?: number;
            toolOutputTokens?: number;
            cacheReadTokens?: number;
            cacheHitRate?: number | null;
            prunedCount?: number;
            compactedCount?: number;
            turnsCount?: number;
            stepsCount?: number;
            toolCallsCount?: number;
            totalDurationMs?: number;
            cumulativeInputTokens?: number;
            cumulativeCacheReadTokens?: number;
            cumulativeOutputTokens?: number;
            cumulativeReasoningTokens?: number;
            percent: number;
            exact: boolean;
          } | null = null;

          if (latestRun) {
            const [latestSnapshotRow] = await transaction
              .select({
                runtime: sql<Record<string, unknown> | null>`${runs.snapshot}->'runtime'`,
                providers: sql<unknown>`${runs.snapshot}->'providers'`,
              })
              .from(runs)
              .where(eq(runs.id, latestRun.id))
              .limit(1);

            const runtimeSnap = latestSnapshotRow?.runtime ?? null;
            const instructionsStr =
              typeof runtimeSnap?.instructions === 'string' ? runtimeSnap.instructions : '';
            const toolsArr = Array.isArray(runtimeSnap?.tools) ? runtimeSnap.tools : [];
            const systemTokens = estimateTokens(instructionsStr);
            const toolsTokens = estimateTokens(
              toolsArr.length > 0 ? JSON.stringify(toolsArr) : '',
            );

            // Resolve model contextWindow from snapshot providers (default 128000)
            let contextWindow = 128000;
            const snapProviders = Array.isArray(latestSnapshotRow?.providers)
              ? (latestSnapshotRow.providers as Array<{
                  id?: string;
                  models?: Array<{ id?: string; tokens?: number }>;
                }>)
              : [];
            const matchedProvider = snapProviders.find((p) => p?.id === latestRun.providerId);
            const matchedModel = matchedProvider?.models?.find((m) => m?.id === latestRun.modelId);
            if (typeof matchedModel?.tokens === 'number' && matchedModel.tokens > 0) {
              contextWindow = matchedModel.tokens;
            }

            // Look up the most recent assistant message.committed event with real single-turn token usage
            const [latestAssistantUsageRow] = await transaction
              .select({
                usage: sql<Record<string, unknown> | null>`${runEvents.data}->'usage'`,
              })
              .from(runEvents)
              .where(
                and(
                  eq(runEvents.conversationId, id),
                  eq(runEvents.type, 'message.committed'),
                  sql`${runEvents.data}->>'role' = 'assistant'`,
                  sql`${runEvents.data}->'usage' IS NOT NULL`,
                ),
              )
              .orderBy(desc(runEvents.seq))
              .limit(1);

            const u = (latestAssistantUsageRow?.usage ?? null) as Record<string, unknown> | null;
            const cacheReadTokens = u
              ? Number(u.cacheRead ?? u.cache_read_input_tokens ?? 0)
              : 0;
            const realPromptTokens = u
              ? Number(u.input ?? u.inputTokens ?? u.prompt_tokens ?? 0) +
                cacheReadTokens +
                Number(u.cacheWrite ?? u.cache_creation_input_tokens ?? 0)
              : 0;
            const cacheHitRate =
              realPromptTokens > 0 && cacheReadTokens >= 0
                ? Math.min(100, Math.round((cacheReadTokens / realPromptTokens) * 1000) / 10)
                : null;

            const estimatedMsgTokens = publicMessages.reduce(
              (acc, m) => acc + estimateTokens(m.content || '') + estimateTokens(m.reasoning || ''),
              0,
            );
            const rawChatTokens = publicMessages.reduce(
              (acc, m) =>
                m.role === 'user' || m.role === 'assistant'
                  ? acc + estimateTokens(m.content || '')
                  : acc,
              0,
            );

            let totalTokens: number;
            let messagesTokens: number;
            let exact = false;
            if (realPromptTokens > 0) {
              exact = true;
              totalTokens = realPromptTokens;
              messagesTokens = Math.max(0, realPromptTokens - systemTokens - toolsTokens);
            } else {
              messagesTokens = estimatedMsgTokens;
              totalTokens = systemTokens + toolsTokens + messagesTokens;
            }
            const chatTokens = Math.min(messagesTokens, rawChatTokens);
            const toolOutputTokens = Math.max(0, messagesTokens - chatTokens);

            const [ctxEventCounts] = await transaction
              .select({
                prunedCount: sql<number>`count(*) filter (where ${runEvents.type} = 'context.pruned')::int`,
                compactedCount: sql<number>`count(*) filter (where ${runEvents.type} = 'context.compacted')::int`,
                stepsCount: sql<number>`count(*) filter (where ${runEvents.type} = 'message.committed' and ${runEvents.data}->>'role' = 'assistant')::int`,
                cumInput: sql<number>`coalesce(sum(coalesce((${runEvents.data}->'usage'->>'input')::bigint, (${runEvents.data}->'usage'->>'inputTokens')::bigint, (${runEvents.data}->'usage'->>'prompt_tokens')::bigint, 0)) filter (where ${runEvents.type} = 'message.committed' and ${runEvents.data}->>'role' = 'assistant'), 0)::bigint`,
                cumCacheRead: sql<number>`coalesce(sum(coalesce((${runEvents.data}->'usage'->>'cacheRead')::bigint, (${runEvents.data}->'usage'->>'cache_read_input_tokens')::bigint, 0)) filter (where ${runEvents.type} = 'message.committed' and ${runEvents.data}->>'role' = 'assistant'), 0)::bigint`,
                cumOutput: sql<number>`coalesce(sum(coalesce((${runEvents.data}->'usage'->>'output')::bigint, (${runEvents.data}->'usage'->>'outputTokens')::bigint, (${runEvents.data}->'usage'->>'completion_tokens')::bigint, 0)) filter (where ${runEvents.type} = 'message.committed' and ${runEvents.data}->>'role' = 'assistant'), 0)::bigint`,
                cumReasoning: sql<number>`coalesce(sum(coalesce((${runEvents.data}->'usage'->>'reasoning')::bigint, 0)) filter (where ${runEvents.type} = 'message.committed' and ${runEvents.data}->>'role' = 'assistant'), 0)::bigint`,
              })
              .from(runEvents)
              .where(
                and(
                  eq(runEvents.conversationId, id),
                  sql`${runEvents.type} in ('context.pruned', 'context.compacted', 'message.committed')`,
                ),
              );

            const [runAgg] = await transaction
              .select({
                totalDurationMs: sql<number>`coalesce(sum(greatest(0, extract(epoch from (coalesce(${runs.completedAt}, ${runs.updatedAt}) - ${runs.createdAt})) * 1000)), 0)::bigint`,
                toolCallsCount: sql<number>`coalesce((select count(*) from tool_calls tc join runs r2 on r2.id = tc.run_id where r2.conversation_id = ${id}), 0)::int`,
              })
              .from(runs)
              .where(eq(runs.conversationId, id));

            const percent =
              contextWindow > 0
                ? Math.min(100, Math.round((totalTokens / contextWindow) * 100))
                : 0;

            contextUsage = {
              contextWindow,
              totalTokens,
              systemTokens,
              toolsTokens,
              messagesTokens,
              chatTokens,
              toolOutputTokens,
              cacheReadTokens,
              cacheHitRate,
              prunedCount: Number(ctxEventCounts?.prunedCount ?? 0),
              compactedCount: Number(ctxEventCounts?.compactedCount ?? 0),
              turnsCount: Number(totalRuns ?? publicRuns.length),
              stepsCount: Number(ctxEventCounts?.stepsCount ?? 0),
              toolCallsCount: Number(runAgg?.toolCallsCount ?? 0),
              totalDurationMs: Number(runAgg?.totalDurationMs ?? 0),
              cumulativeInputTokens: Number(ctxEventCounts?.cumInput ?? 0),
              cumulativeCacheReadTokens: Number(ctxEventCounts?.cumCacheRead ?? 0),
              cumulativeOutputTokens: Number(ctxEventCounts?.cumOutput ?? 0),
              cumulativeReasoningTokens: Number(ctxEventCounts?.cumReasoning ?? 0),
              percent,
              exact,
            };
          }

          return {
            messages: publicMessages,
            runs: publicRuns,
            taskProgress: latestRun?.taskProgress ?? null,
            contextUsage,
            cursor: Number(cursor.seq),
            hasMoreRuns,
            totalRuns,
            oldestRunId,
          };
        },
        { isolationLevel: 'repeatable read' },
      );
    },
  );
  const streams = new Set<() => void>();
  app.addHook('preClose', async () => {
    for (const close of streams) close();
  });
  app.get(
    '/api/v1/sessions/:id/events',
    { schema: { tags: ['Events'], params: idParamsSchema } },
    async (request, reply) => {
      const actor = requirePermission(request, 'projects:read');
      const { id } = idParamsSchema.parse(request.params);
      await assertConversationAccess(db, actor, id);
      const query = z
        .object({ after: z.coerce.number().int().nonnegative().default(0) })
        .parse(request.query);
      let cursor = Number(request.headers['last-event-id'] ?? query.after);
      if (!Number.isSafeInteger(cursor) || cursor < 0)
        throw new HttpError(400, 'INVALID_CURSOR', '事件游标无效');
      reply.hijack();
      for (const [name, value] of Object.entries(reply.getHeaders()))
        if (value !== undefined) reply.raw.setHeader(name, value);
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      reply.raw.write(': connected\n\n');
      let reading = false;
      let closed = false;
      let checks = 0;
      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        streams.delete(close);
        reply.raw.end();
      };
      const poll = async () => {
        if (closed || reading) return;
        reading = true;
        try {
          if (++checks % 10 === 0) {
            request.actor = await authenticateRequest(request, services);
            await assertConversationAccess(db, requirePermission(request, 'projects:read'), id);
          }
          const events = await db
            .select()
            .from(runEvents)
            .where(and(eq(runEvents.conversationId, id), gt(runEvents.seq, cursor)))
            .orderBy(runEvents.seq)
            .limit(200);
          for (const event of events) {
            if (
              !reply.raw.write(
                `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify({ id: event.seq, runId: event.runId, sessionId: id, type: event.type, data: event.data, createdAt: event.createdAt })}\n\n`,
              )
            ) {
              close();
              return;
            }
            cursor = event.seq;
          }
          if (!events.length && checks % 20 === 0) reply.raw.write(': heartbeat\n\n');
        } catch {
          close();
        } finally {
          reading = false;
        }
      };
      const timer = setInterval(() => void poll(), 500);
      streams.add(close);
      reply.raw.on('close', close);
      void poll();
    },
  );
}
