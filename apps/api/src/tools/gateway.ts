import { assertToolOutput } from './output-contract.js';
import { isWorkerToolAllowed } from '@sentinelforge/tool-registry';
import { getProjectScope } from '@sentinelforge/core';
import { compileJsonSchema } from './json-schema.js';
import { and, desc, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import { zipSync, strToU8 } from 'fflate';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, writeFile, rename, unlink, link, copyFile, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  runs,
  resources,
  toolCalls,
  approvals,
  approvalDecisions,
  members,
  roles,
  user,
  projects,
  projectGoals,
  projectConstraints,
  projectIntelligence,
  conversations,
  findings,
  projectFacts,
  factEdges,
  settings,
  auditLogs,
  artifacts,
  projectFiles,
  reportTemplateReviews,
  reportTemplates,
  projectReports,
  reportVersions,
  runEvents,
} from '@sentinelforge/database/schema';
import {
  runtimeSettingsDefaults,
  runtimeSettingsSchema,
  taskProgressSchema,
  toolConfigSchema,
  type RuntimeEvent,
} from '@sentinelforge/contracts';
import { executeWebFetch, executeWebSearch, resolveWebSearchApiKey } from '../web-search.js';
import { recordCapabilityUsage } from '../agent-capabilities.js';
import { intelligenceFingerprint } from '../modules/intelligence-and-graph.js';
import { resolveTarget, redact } from '@sentinelforge/core';
import { internalFetch } from '@sentinelforge/shared/internal';
import {
  MAX_ARTIFACT_BYTES,
  projectFilesDirectory,
  sanitizeUploadFilename,
  sessionWorkspace,
} from '@sentinelforge/shared/workspaces';
import {
  limitMcpContent,
  toLlmContent,
} from '@earendil-works/pi-mcp';
import type { Services } from '../context.js';
import { assertProjectAccess, isWorkspaceAdmin, projectAccess } from '../access.js';
import { captureWordSnapshot } from '../report-word-snapshot.js';
import { resolveWordFieldsLenient } from '../report-word-layout.js';
import {
  convertDocxToPdf,
  inspectDocxStructure,
  renderMarkdownToDocxDeterministic,
  reportStorageDir,
} from '../report-docx.js';
import { scopedHttp } from './http.js';
import { mcpConnectionManager } from './mcp.js';
import { ArtifactStorage } from '../storage.js';
import { approvalPolicyFromSnapshot, assessToolRisk } from './risk.js';
import { SkillDirectoryStore } from '../skill-files.js';

const IDEMPOTENT_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const TRANSIENT_TOOL_ERROR_PATTERN =
  /(HTTP 请求超时|timed? out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|socket hang up|fetch failed|other side closed|(?<![a-z0-9])(?:408|429|502|503|504|520|524)(?![a-z0-9])|service.?unavailable|temporarily unavailable)/i;

function tokenizeForSimilarity(text: string): Set<string> {
  const normalized = text
    .toLowerCase()
    .replace(/https?:\/\//g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  const tokens = new Set<string>();
  if (!normalized) return tokens;
  for (const part of normalized.split(/\s+/)) {
    if (!part) continue;
    if (/^[\u4e00-\u9fff]+$/.test(part)) {
      if (part.length === 1) {
        tokens.add(part);
      } else {
        for (let i = 0; i < part.length - 1; i += 1) {
          tokens.add(part.slice(i, i + 2));
        }
      }
    } else {
      // Split mixed CJK/ASCII segments cleanly
      const subParts = part.match(/[\u4e00-\u9fff]+|[a-z0-9]+/g) ?? [part];
      for (const sub of subParts) {
        if (/^[\u4e00-\u9fff]+$/.test(sub)) {
          if (sub.length === 1) tokens.add(sub);
          else {
            for (let i = 0; i < sub.length - 1; i += 1) tokens.add(sub.slice(i, i + 2));
          }
        } else if (sub.length >= 2) {
          tokens.add(sub);
        }
      }
    }
  }
  return tokens;
}

export function computeTextSimilarity(left: string, right: string): number {
  const a = tokenizeForSimilarity(left);
  const b = tokenizeForSimilarity(right);
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : Number((intersection / union).toFixed(3));
}

function normalizeTargetForSimilarity(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    return `${parsed.hostname}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

function sanitizeOutputSubpath(raw: string, fallbackExt = ''): string {
  const cleaned = raw
    .replace(/\\/g, '/')
    .replace(/^\/?(?:private\/)?tmp\/\.playwright-mcp\//i, '')
    .replace(/^\/+/, '')
    .replace(/^output\//, '')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .map((seg) => seg.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_'))
    .join('/');
  if (!cleaned) return '';
  if (fallbackExt && !/\.[a-z0-9]{2,5}$/i.test(cleaned)) {
    return `${cleaned}${fallbackExt}`;
  }
  return cleaned;
}

function resolveRunRetryLimit(run: typeof runs.$inferSelect, platformValue?: Record<string, unknown>): number {
  const runtimeSnapshot = run.snapshot.runtime as { maxRetries?: unknown } | undefined;
  const raw = Number(runtimeSnapshot?.maxRetries ?? platformValue?.maxRetries ?? 3);
  if (!Number.isFinite(raw)) return 3;
  return Math.min(5, Math.max(1, Math.round(raw)));
}

async function runWithTransientToolRetry<T>(
  enabled: boolean,
  maxRetries: number,
  signal: AbortSignal,
  fn: () => Promise<T>,
): Promise<T> {
  const limit = enabled ? Math.min(5, Math.max(0, Math.round(maxRetries))) : 0;
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error ?? '');
      if (signal.aborted || attempt >= limit || !TRANSIENT_TOOL_ERROR_PATTERN.test(text)) {
        throw error;
      }
      attempt += 1;
      const waitMs = Math.min(1000 * 2 ** (attempt - 1), 8000);
      await delay(waitMs, undefined, { signal });
    }
  }
}

export interface ToolInvocation {
  runId: string;
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
  worker?: { batchId: string; workerId: string; attempt: number };
}

export interface NativeToolCompletion {
  status?: 'success' | 'failed' | 'interrupted' | 'cancelled';
  output?: unknown;
  structuredOutput?: unknown;
  details?: unknown;
  diagnostics?: unknown[];
  isError?: boolean;
  error?: string;
}

function normalizeFactText(value: unknown) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim();
}

interface PreparedTool {
  status: 'ready' | 'awaiting_approval' | 'success' | 'failed' | 'cancelled' | 'interrupted';
  error?: string;
  result?: unknown;
  run: typeof runs.$inferSelect;
  owner: {
    id: string;
    name: string;
    email: string;
    roleId: string;
    banned: boolean | null;
    permissions: string[];
    requiresDualSign: boolean;
  };
  conversation: typeof conversations.$inferSelect;
  project: typeof projects.$inferSelect | undefined;
  resource: typeof resources.$inferSelect;
  tool: ReturnType<typeof toolConfigSchema.parse>;
  digest: string;
  riskAssessment: ReturnType<typeof assessToolRisk>;
  call: typeof toolCalls.$inferSelect;
  created: boolean;
  platform: typeof settings.$inferSelect | undefined;
  scope: string[];
  resolved: Awaited<ReturnType<typeof resolveTarget>> | undefined;
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stable(item)]),
    );
  return value;
}
export function argumentDigest(value: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(stable(value)))
    .digest('hex');
}

export class ToolGateway {
  private executions = new Map<string, Promise<unknown>>();
  constructor(readonly services: Services) {}

  private async prepare(
    invocation: ToolInvocation,
  ): Promise<PreparedTool> {
    const { db, config } = this.services;
    const [run] = await db.select().from(runs).where(eq(runs.id, invocation.runId));
    if (!run) throw new Error('任务不存在');
    if (['cancelled', 'cancelling', 'failed'].includes(run.status))
      throw new Error(run.status === 'failed' ? '任务已停止' : '任务已取消');
    const [owner] = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        roleId: members.roleId,
        banned: user.banned,
        permissions: roles.permissions,
        requiresDualSign: roles.requiresDualSign,
      })
      .from(user)
      .innerJoin(members, eq(members.userId, user.id))
      .innerJoin(roles, eq(roles.id, members.roleId))
      .where(eq(user.id, run.createdBy));
    if (!owner || owner.banned || !owner.permissions.includes('runs:execute'))
      throw new Error('执行权限已撤销');
    const registered = run.snapshot.tools as Array<typeof resources.$inferSelect>;
    const resource = registered.find((tool) => tool.name === invocation.name);
    if (!resource) throw new Error('当前任务未获得该工具的使用权限');
    const [current] = await db
      .select()
      .from(resources)
      .where(and(eq(resources.id, resource.id), eq(resources.enabled, true)));
    if (!current) throw new Error('工具已停用或删除');
    const tool = toolConfigSchema.parse(resource.config);
    if (invocation.worker && !isWorkerToolAllowed(invocation.name, tool))
      throw new Error('子 Agent 无权调用此工具，请将结果交由主 Agent 审核入库');
    const validator = compileJsonSchema(tool.parameters as Record<string, unknown>);
    if (!validator(invocation.arguments)) throw new Error('工具参数不符合 JSON Schema');
    const digest = argumentDigest({ name: invocation.name, arguments: invocation.arguments });
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, run.conversationId));
    if (!conversation) throw new Error('会话不存在');
    if (conversation.projectId) await assertProjectAccess(db, owner, conversation.projectId);
    const [project] = conversation.projectId
      ? await db.select().from(projects).where(eq(projects.id, conversation.projectId))
      : [];
    const scope = getProjectScope(project);
    const [platform] = await db.select().from(settings).where(eq(settings.id, 'platform'));
    tool.timeoutSec = Math.min(tool.timeoutSec, Number(platform?.value.toolTimeout ?? 45));
    let resolved: Awaited<ReturnType<typeof resolveTarget>> | undefined;
    if (['http_request', 'nmap', 'nuclei'].includes(tool.executor)) {
      const target = String(invocation.arguments.url ?? invocation.arguments.target ?? '');
      resolved = await resolveTarget(target, scope, undefined, false);
    }
    const mutatingActions = new Set([
      'create_project',
      'update_project',
      'bind_conversation_project',
      'update_project_fact',
      'delete_project_fact',
      'update_project_fact_edge',
      'delete_project_fact_edge',
      'update_finding',
      'delete_finding',
    ]);
    if (tool.executor === 'nmap' && resolved) {
      const ports = String(invocation.arguments.ports ?? '80,443');
      if (!/^[0-9,-]+$/.test(ports)) throw new Error('端口参数无效');
      for (const part of ports.split(',')) {
        if (!/^\d+(?:-\d+)?$/.test(part)) throw new Error('端口参数无效');
        const [from, end] = part.split('-').map(Number);
        const to = end ?? from;
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > 65535 || from > to)
          throw new Error('端口参数无效');
      }
    }
    const approvalPolicy = approvalPolicyFromSnapshot(
      (run.snapshot.input as { approvalPolicy?: unknown }).approvalPolicy,
    );
    if (approvalPolicy === 'readonly' && !tool.readOnly) throw new Error('只读执行策略禁止此工具');
    let riskAssessment = assessToolRisk(
      tool,
      invocation.arguments,
      approvalPolicy,
      mutatingActions.has(tool.executor),
    );
    if (tool.executor === 'update_report_template') {
      riskAssessment = {
        ...riskAssessment,
        requiresApproval: true,
        reasons: [...riskAssessment.reasons, 'AI 修改报告模板需用户批准'],
      };
    }
    let created = false;
    const call = await db.transaction(async (transaction) => {
      await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${invocation.callId}))`);
      const [existing] = await transaction
        .select()
        .from(toolCalls)
        .where(eq(toolCalls.id, invocation.callId));
      if (existing) return existing;
      const [recent] = await transaction
        .select({ count: sql<number>`count(*)::int` })
        .from(toolCalls)
        .where(
          and(
            eq(toolCalls.name, invocation.name),
            gt(toolCalls.createdAt, new Date(Date.now() - 60000)),
          ),
        );
      if (recent.count >= tool.rateLimit) throw new Error('工具调用过于频繁');
      const [createdCall] = await transaction
        .insert(toolCalls)
        .values({
          id: invocation.callId,
          runId: run.id,
          name: invocation.name,
          arguments: invocation.arguments,
          digest,
          riskAssessment,
          status: riskAssessment.requiresApproval ? 'awaiting_approval' : 'pending',
        })
        .returning();
      if (riskAssessment.requiresApproval)
        await transaction.insert(approvals).values({
          id: crypto.randomUUID(),
          runId: run.id,
          toolCallId: invocation.callId,
          requestedBy: run.createdBy,
          digest,
          requiredSignatures: owner.requiresDualSign ? 2 : 1,
          expiresAt: new Date(Date.now() + 30 * 60000),
        });
      if (invocation.worker) {
        await transaction.insert(auditLogs).values({
          id: crypto.randomUUID(),
          actorId: owner.id,
          action: `agent.tool.${invocation.name}.requested`,
          resourceId: invocation.callId,
          sourceIp: 'runtime',
          metadata: {
            runId: run.id,
            toolCallId: invocation.callId,
            worker: invocation.worker,
            status: createdCall.status,
            arguments: redact(invocation.arguments),
          },
        });
      }
      created = true;
      return createdCall;
    });
    if (call.digest !== digest || call.runId !== invocation.runId)
      throw new Error('工具调用 ID 与原始参数不一致');
    const base = {
      run,
      owner,
      conversation,
      project,
      resource,
      tool,
      digest,
      riskAssessment,
      call,
      created,
      scope,
      resolved,
      platform,
    };
    if (['success', 'failed', 'cancelled', 'interrupted'].includes(call.status))
      return {
        ...base,
        status: call.status as 'success' | 'failed' | 'cancelled' | 'interrupted',
        result: call.result ?? undefined,
        error: call.error ?? undefined,
      };
    if (call.status === 'awaiting_approval') {
      if (tool.executor === 'ask_user') {
        return { ...base, status: 'awaiting_approval' };
      }
      const [approval] = await db.select().from(approvals).where(eq(approvals.toolCallId, call.id));
      if (approval.expiresAt.getTime() < Date.now() && approval.status === 'pending')
        await db.update(approvals).set({ status: 'expired' }).where(eq(approvals.id, approval.id));
      if (approval.status === 'pending' && approval.expiresAt.getTime() >= Date.now())
        return { ...base, status: 'awaiting_approval' };
      if (
        approval.status !== 'approved' ||
        approval.expiresAt.getTime() < Date.now() ||
        approval.digest !== digest
      ) {
        await db
          .update(toolCalls)
          .set({
            status: 'failed',
            error: '审批被拒绝、已过期或参数已变化',
            updatedAt: new Date(),
          })
          .where(eq(toolCalls.id, call.id));
        return { ...base, status: 'failed', error: '审批未通过' };
      }
    }
    return { ...base, status: 'ready' };
  }

  async authorize(invocation: ToolInvocation) {
    try {
      const prepared = await this.prepare(invocation);
      return {
        status: prepared.status,
        result: prepared.result,
        error: prepared.error,
        digest: prepared.digest,
        executor: prepared.tool.executor,
        adapter: prepared.tool.adapter,
        replaySafe: prepared.tool.replaySafe,
        timeoutSec: prepared.tool.timeoutSec,
        callStatus: prepared.call.status,
        created: prepared.created,
      };
    } catch (error) {
      return {
        status: 'failed',
        error: error instanceof Error ? error.message : '工具授权检查失败',
      };
    }
  }

  async startNative(invocation: ToolInvocation) {
    const prepared = await this.prepare(invocation);
    if (prepared.status !== 'ready')
      return {
        status: prepared.status,
        result: prepared.result,
        error: prepared.error,
        digest: prepared.digest,
      };
    if (prepared.tool.adapter !== 'native')
      return { status: 'failed', error: '该工具不是 Runtime 原生工具', digest: prepared.digest };
    if (prepared.call.status === 'running')
      return {
        status: 'running',
        alreadyStarted: true,
        digest: prepared.digest,
        replaySafe: prepared.tool.replaySafe,
        timeoutSec: prepared.tool.timeoutSec,
      };
    const claimed = await this.services.db
      .update(toolCalls)
      .set({ status: 'running', updatedAt: new Date() })
      .where(
        and(
          eq(toolCalls.id, prepared.call.id),
          eq(toolCalls.digest, prepared.digest),
          inArray(toolCalls.status, ['pending', 'awaiting_approval']),
        ),
      )
      .returning({ id: toolCalls.id });
    if (!claimed.length) {
      const [current] = await this.services.db
        .select()
        .from(toolCalls)
        .where(eq(toolCalls.id, prepared.call.id));
      return {
        status: current.status,
        result: current.result,
        error: current.error ?? undefined,
        digest: current.digest,
      };
    }
    return {
      status: 'running',
      alreadyStarted: false,
      digest: prepared.digest,
      replaySafe: prepared.tool.replaySafe,
      timeoutSec: prepared.tool.timeoutSec,
    };
  }

  async completeNative(invocation: ToolInvocation, completion: NativeToolCompletion) {
    const { db } = this.services;
    const [call] = await db.select().from(toolCalls).where(eq(toolCalls.id, invocation.callId));
    if (!call || call.runId !== invocation.runId) throw new Error('工具调用不存在');
    const digest = argumentDigest({ name: invocation.name, arguments: invocation.arguments });
    if (call.name !== invocation.name || call.digest !== digest)
      throw new Error('工具调用 ID 与原始参数不一致');
    if (['success', 'failed', 'cancelled', 'interrupted'].includes(call.status))
      return {
        status: call.status,
        result: call.result,
        error: call.error ?? undefined,
        digest: call.digest,
      };
    if (call.status !== 'running') throw new Error('工具调用尚未开始或已失效');
    const [run] = await db.select().from(runs).where(eq(runs.id, invocation.runId));
    if (!run) throw new Error('任务不存在');
    const [owner] = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
      })
      .from(user)
      .where(eq(user.id, run.createdBy));
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, run.conversationId));
    if (!owner || !conversation) throw new Error('任务所有者或会话不存在');
    const stored = {
      native: {
        ...(completion.output !== undefined ? { output: completion.output } : {}),
        ...(completion.structuredOutput !== undefined
          ? { structuredOutput: completion.structuredOutput }
          : {}),
        ...(completion.details !== undefined ? { details: completion.details } : {}),
        ...(completion.diagnostics !== undefined ? { diagnostics: completion.diagnostics } : {}),
        ...(completion.isError !== undefined ? { isError: completion.isError } : {}),
      },
    };
    const status =
      completion.status ??
      (completion.isError ? 'failed' : 'success');
    const error =
      completion.error ??
      (completion.isError ? '工具执行失败，查看输出与诊断' : null);
    const finalised = await db.transaction(async (transaction) => {
      const [updated] = await transaction
        .update(toolCalls)
        .set({
          status,
          result: stored,
          error,
          updatedAt: new Date(),
        })
        .where(and(eq(toolCalls.id, call.id), eq(toolCalls.status, 'running')))
        .returning();
      if (!updated) {
        const [current] = await transaction
          .select()
          .from(toolCalls)
          .where(eq(toolCalls.id, call.id));
        return current;
      }
      const artifactId = createHash('sha256').update(`tool-evidence:${call.id}`).digest('hex');
      const [existingArtifact] = await transaction
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(eq(artifacts.id, artifactId));
      if (!existingArtifact) {
        const content = Buffer.from(
          JSON.stringify(
            {
              runId: run.id,
              toolCallId: call.id,
              tool: invocation.name,
              arguments: redact(invocation.arguments),
              ...(invocation.worker ? { worker: invocation.worker } : {}),
              result: stored,
              invokedAt: call.createdAt.toISOString(),
            },
            null,
            2,
          ),
        );
        const storage = new ArtifactStorage(this.services);
        const temporary = path.join(
          this.services.config.dataDirectory,
          'artifacts',
          `${artifactId}.${crypto.randomUUID()}.tmp`,
        );
        await mkdir(path.dirname(temporary), { recursive: true });
        await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
        await rename(temporary, storage.localPath(artifactId));
        await unlink(temporary).catch(() => undefined);
        await transaction
          .insert(artifacts)
          .values({
            id: artifactId,
            conversationId: conversation.id,
            filename: `${invocation.name}-${call.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)}.json`,
            contentType: 'application/json',
            size: content.length,
            sha256: createHash('sha256').update(content).digest('hex'),
            storageKey: artifactId,
            runId: run.id,
            toolCallId: call.id,
            createdBy: run.createdBy,
          })
          .onConflictDoNothing();
      }
      await transaction.insert(auditLogs).values({
        id: crypto.randomUUID(),
        actorId: owner.id,
        action: `agent.tool.${invocation.name}`,
        resourceId: call.id,
        sourceIp: 'runtime',
        metadata: {
          actorName: owner.name,
          actorEmail: owner.email,
          runId: run.id,
          toolCallId: call.id,
          ...(invocation.worker ? { worker: invocation.worker } : {}),
          status,
          arguments: redact(invocation.arguments),
        },
      });
      return updated;
    });
    return {
      status: finalised.status,
      result: finalised.result,
      error: finalised.error ?? undefined,
      digest: finalised.digest,
    };
  }

  async execute(
    invocation: ToolInvocation,
    signal: AbortSignal = AbortSignal.timeout(600000),
  ): Promise<{ status: string; result?: unknown; error?: string }> {
    const { db, config } = this.services;
    let prepared: PreparedTool;
    try {
      prepared = await this.prepare(invocation);
    } catch (error) {
      return {
        status: error instanceof Error && error.message === '任务已取消' ? 'cancelled' : 'failed',
        error: error instanceof Error ? error.message : '工具授权检查失败',
      };
    }
    if (prepared.status !== 'ready')
      return { status: prepared.status, result: prepared.result, error: prepared.error };
    const { run, owner, conversation, project, resource, tool, call, scope, resolved, platform } =
      prepared;
    if (tool.executor === 'ask_user') {
      await db.transaction(async (transaction) => {
        await transaction
          .update(toolCalls)
          .set({ status: 'awaiting_approval', updatedAt: new Date() })
          .where(and(eq(toolCalls.id, call.id), eq(toolCalls.status, 'pending')));
        await transaction
          .update(runs)
          .set({ status: 'awaiting_approval', updatedAt: new Date() })
          .where(and(eq(runs.id, run.id), eq(runs.status, 'running')));
      });
      return { status: 'awaiting_approval' };
    }
    if (tool.adapter === 'native')
      return {
        status: 'failed',
        error: '原生工具必须由 Runtime 主 Harness 执行',
      };
    if (this.executions.has(call.id)) {
      await this.executions.get(call.id);
      return this.execute(invocation, signal);
    }
    if (
      call.status === 'running' &&
      !['python', 'nmap', 'nuclei'].includes(tool.executor) &&
      tool.adapter !== 'cli'
    ) {
      if (Date.now() - call.updatedAt.getTime() < (tool.timeoutSec + 30) * 1000)
        return { status: 'running' };
      await db
        .update(toolCalls)
        .set({ status: 'interrupted', error: '上次调用中断，执行结果需要人工核对' })
        .where(eq(toolCalls.id, call.id));
      return { status: 'interrupted', error: '上次调用结果不确定，请核对后重新发起任务' };
    }
    const promise = (async () => {
      const claimed = await db
        .update(toolCalls)
        .set({ status: 'running', updatedAt: new Date() })
        .where(
          and(
            eq(toolCalls.id, call.id),
            inArray(toolCalls.status, [
              'pending',
              'awaiting_approval',
              ...(['python', 'nmap', 'nuclei'].includes(tool.executor) || tool.adapter === 'cli'
                ? ['running']
                : []),
            ]),
          ),
        )
        .returning({ id: toolCalls.id });
      if (!claimed.length) return;
      try {
        let result: unknown;
        const recordToolAudit = async (action: string, resourceId?: string) => {
          await db.insert(auditLogs).values({
            id: crypto.randomUUID(),
            actorId: owner.id,
            action,
            resourceId,
            sourceIp: 'runtime',
            metadata: {
              actorName: owner.name,
              actorEmail: owner.email,
              runId: run.id,
              toolCallId: call.id,
              arguments: redact(invocation.arguments),
              ...(invocation.worker ? { worker: invocation.worker } : {}),
            },
          });
        };
        if (tool.adapter === 'mcp') {
          const [server] = await db
            .select()
            .from(resources)
            .where(and(eq(resources.id, tool.serverId!), eq(resources.enabled, true)));
          if (!server) throw new Error('MCP 服务不可用');
          const toolMaxRetries = resolveRunRetryLimit(run, platform?.value);
          const raw = await runWithTransientToolRetry(
            tool.replaySafe === true,
            toolMaxRetries,
            signal,
            () =>
              (this.services.mcp ?? mcpConnectionManager()).callTool(
                server.id,
                server.config,
                config.ENCRYPTION_KEY,
                tool.executor,
                invocation.arguments,
                signal,
                { replaySafe: tool.replaySafe === true },
              ),
          );
          const workspace = await sessionWorkspace(
            config.dataDirectory,
            run.conversationId,
          );
          const limited = await limitMcpContent(toLlmContent(raw), async (data, extension) => {
            const filename = `mcp-output-${createHash('sha256')
              .update(call.id)
              .digest('hex')
              .slice(0, 24)}${extension}`;
            await writeFile(path.join(workspace, 'output', filename), data, {
              mode: 0o600,
            });
            return path.join('output', filename);
          });
          // Automatically persist any MCP image outputs or /tmp/.playwright-mcp files
          // (e.g. Playwright browser_take_screenshot / browser_pdf_save) into the current
          // session's output/ directory so the Agent can reference output/<filename> directly
          // without manual cp from /tmp/.playwright-mcp.
          const savedMcpFiles: string[] = [];
          const requestedRaw =
            typeof invocation.arguments.filename === 'string'
              ? invocation.arguments.filename.trim()
              : typeof invocation.arguments.path === 'string'
                ? invocation.arguments.path.trim()
                : '';
          const imageParts = limited.content.filter(
            (part): part is { type: 'image'; data: string; mimeType: string } =>
              part.type === 'image' && typeof part.data === 'string' && part.data.length > 0,
          );
          const outputRoot = path.join(workspace, 'output');
          if (imageParts.length > 0 && raw.isError !== true) {
            await mkdir(outputRoot, { recursive: true });
            for (let idx = 0; idx < imageParts.length; idx += 1) {
              const img = imageParts[idx];
              const ext =
                img.mimeType === 'image/jpeg'
                  ? '.jpg'
                  : img.mimeType === 'image/webp'
                    ? '.webp'
                    : img.mimeType === 'image/gif'
                      ? '.gif'
                      : '.png';
              let relSubpath = '';
              if (requestedRaw) {
                const cleaned = sanitizeOutputSubpath(requestedRaw, ext);
                if (cleaned) {
                  relSubpath =
                    idx === 0
                      ? cleaned
                      : cleaned.replace(/(\.[a-z0-9]{2,5})?$/i, `-${idx + 1}${ext}`);
                }
              }
              if (!relSubpath) {
                const hash = createHash('sha256')
                  .update(`${call.id}:${idx}`)
                  .digest('hex')
                  .slice(0, 12);
                relSubpath = `mcp-image-${hash}${ext}`;
              }
              const destPath = path.resolve(outputRoot, relSubpath);
              if (destPath.startsWith(outputRoot + path.sep)) {
                await mkdir(path.dirname(destPath), { recursive: true });
                await writeFile(destPath, Buffer.from(img.data, 'base64'), { mode: 0o600 });
                savedMcpFiles.push(`output/${path.relative(outputRoot, destPath).replace(/\\/g, '/')}`);
              }
            }
          }
          // Fallback: when @playwright/mcp writes to /tmp/.playwright-mcp/... and returns
          // only a text confirmation (no inline base64 image), copy the file into output/.
          if (savedMcpFiles.length === 0 && raw.isError !== true) {
            const playwrightTmpRoots = ['/tmp/.playwright-mcp', '/private/tmp/.playwright-mcp'];
            const candidateDiskPaths = new Set<string>();
            for (const part of limited.content) {
              if (part.type !== 'text' || typeof part.text !== 'string') continue;
              const matches = part.text.match(/\/(?:private\/)?tmp\/\.playwright-mcp\/[^\s'"`)\]>]+/g) ?? [];
              for (const m of matches) {
                candidateDiskPaths.add(m.replace(/[.,;:!?]+$/, ''));
              }
            }
            if (requestedRaw) {
              const cleanedRel = requestedRaw.replace(/\\/g, '/').replace(/^\/+/, '');
              for (const root of playwrightTmpRoots) {
                candidateDiskPaths.add(path.resolve(root, cleanedRel));
                candidateDiskPaths.add(path.resolve(root, path.basename(cleanedRel)));
              }
            }
            if (candidateDiskPaths.size > 0) {
              const resolvedRoots: string[] = [];
              for (const root of playwrightTmpRoots) {
                const real = await realpath(root).catch(() => null);
                if (real) resolvedRoots.push(real);
              }
              for (const candidate of candidateDiskPaths) {
                if (resolvedRoots.length === 0) break;
                const realSrc = await realpath(candidate).catch(() => null);
                if (!realSrc) continue;
                const insidePlaywrightTmp = resolvedRoots.some(
                  (root) => realSrc.startsWith(root + path.sep),
                );
                if (!insidePlaywrightTmp) continue;
                const info = await lstat(realSrc).catch(() => null);
                if (!info || !info.isFile() || info.size === 0 || info.size > MAX_ARTIFACT_BYTES) continue;
                const srcExt = path.extname(realSrc) || '';
                const preferredRel =
                  sanitizeOutputSubpath(requestedRaw || path.basename(realSrc), srcExt) ||
                  sanitizeOutputSubpath(path.basename(realSrc));
                if (!preferredRel) continue;
                await mkdir(outputRoot, { recursive: true });
                const destPath = path.resolve(outputRoot, preferredRel);
                if (!destPath.startsWith(outputRoot + path.sep)) continue;
                await mkdir(path.dirname(destPath), { recursive: true });
                await copyFile(realSrc, destPath);
                const workspaceRel = `output/${path.relative(outputRoot, destPath).replace(/\\/g, '/')}`;
                if (!savedMcpFiles.includes(workspaceRel)) {
                  savedMcpFiles.push(workspaceRel);
                }
              }
            }
          }
          const savedImageMarkdown = savedMcpFiles
            .filter((p) => /\.(png|jpe?g|webp|gif)$/i.test(p))
            .map((p) => `![截图说明](${p})`)
            .join(' ');
          const finalOutput =
            savedMcpFiles.length > 0
              ? [
                  ...limited.content,
                  {
                    type: 'text' as const,
                    text: savedImageMarkdown
                      ? `已自动将 MCP 产出文件保存至当前会话工作区：${savedMcpFiles.join(', ')}（无需手动从 /tmp/.playwright-mcp 复制）。如需在回复中直接展示，请使用 Markdown 语法：${savedImageMarkdown}`
                      : `已自动将 MCP 产出文件保存至当前会话工作区：${savedMcpFiles.join(', ')}（无需手动从 /tmp/.playwright-mcp 复制）。`,
                  },
                ]
              : limited.content;
          result = {
            native: {
              output: finalOutput,
              ...(raw.structuredContent !== undefined
                ? { structuredOutput: raw.structuredContent }
                : {}),
              details: {
                mcp: {
                  serverId: server.id,
                  content: raw.content,
                  ...(raw.structuredContent !== undefined
                    ? { structuredContent: raw.structuredContent }
                    : {}),
                  ...(raw._meta !== undefined ? { meta: raw._meta } : {}),
                  ...(limited.fullOutputPath
                    ? { fullOutputPath: limited.fullOutputPath }
                    : {}),
                },
              },
              isError: raw.isError === true,
            },
          };
        } else if (tool.executor === 'load_skill') {
          const available = (run.snapshot.skills ?? []) as Array<typeof resources.$inferSelect>;
          const skill = available.find((record) => record.id === invocation.arguments.skillId);
          const [currentSkill] = skill ? await db.select().from(resources).where(
            and(eq(resources.id, skill.id), eq(resources.kind, 'skills'), eq(resources.enabled, true)),
          ) : [];
          if (!skill || !currentSkill) throw new Error('技能不存在或已停用');
          const loadedSkill = await new SkillDirectoryStore(
            this.services.config.dataDirectory,
          ).snapshotForRun(run.id, currentSkill);
          result = {
            id: skill.id,
            name: skill.name,
            updatedAt: currentSkill.updatedAt.toISOString(),
            directory: loadedSkill.directory,
            entrypoint: loadedSkill.entrypoint,
            digest: loadedSkill.digest,
            description: loadedSkill.description,
            instructions: loadedSkill.instructions,
            rootPath: loadedSkill.rootPath,
            files: loadedSkill.files,
          };
        } else if (tool.executor === 'jwt_decode') {
          const parts = String(invocation.arguments.token).split('.');
          if (parts.length !== 3) throw new Error('JWT 格式无效');
          result = {
            header: JSON.parse(Buffer.from(parts[0], 'base64url').toString()),
            claims: JSON.parse(Buffer.from(parts[1], 'base64url').toString()),
            signatureVerified: false,
          };
        } else if (tool.executor === 'task_progress') {
          const args = invocation.arguments;
          if (args.clear === true) {
            await db
              .update(runs)
              .set({ taskProgress: null, updatedAt: new Date() })
              .where(eq(runs.id, run.id));
            result = { ok: true, cleared: true, taskProgress: null };
          } else {
            let existing = run.taskProgress;
            const hasPatchSteps = Array.isArray(args.patchSteps) && args.patchSteps.length > 0;
            if (!existing && (!Array.isArray(args.steps) || hasPatchSteps)) {
              const [prevRun] = await db
                .select({ taskProgress: runs.taskProgress })
                .from(runs)
                .where(
                  and(
                    eq(runs.conversationId, run.conversationId),
                    isNotNull(runs.taskProgress),
                  ),
                )
                .orderBy(desc(runs.updatedAt))
                .limit(1);
              if (prevRun?.taskProgress) existing = prevRun.taskProgress;
            }
            let nextSteps = Array.isArray(args.steps)
              ? (args.steps as Array<{
                  id: string;
                  title: string;
                  status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';
                  summary?: string;
                }>)
              : [...(existing?.steps ?? [])];
            if (hasPatchSteps) {
              const patches = args.patchSteps as Array<{
                id?: unknown;
                title?: unknown;
                status?: unknown;
                summary?: unknown;
              }>;
              for (const patch of patches) {
                const stepId = typeof patch?.id === 'string' ? patch.id.trim() : '';
                if (!stepId) continue;
                const idx = nextSteps.findIndex((s) => s.id === stepId);
                if (idx >= 0) {
                  const current = nextSteps[idx];
                  nextSteps[idx] = {
                    ...current,
                    ...(typeof patch.title === 'string' && patch.title.trim()
                      ? { title: patch.title.trim() }
                      : {}),
                    ...(typeof patch.status === 'string'
                      ? {
                          status: patch.status as
                            | 'pending'
                            | 'in_progress'
                            | 'done'
                            | 'skipped'
                            | 'failed',
                        }
                      : {}),
                    ...(typeof patch.summary === 'string' ? { summary: patch.summary } : {}),
                  };
                } else {
                  nextSteps.push({
                    id: stepId,
                    title:
                      typeof patch.title === 'string' && patch.title.trim()
                        ? patch.title.trim()
                        : stepId,
                    status: (typeof patch.status === 'string'
                      ? patch.status
                      : 'pending') as 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed',
                    ...(typeof patch.summary === 'string' ? { summary: patch.summary } : {}),
                  });
                }
              }
            }
            const parsed = taskProgressSchema.parse({
              title:
                typeof args.title === 'string' && args.title.trim()
                  ? args.title.trim()
                  : existing?.title || '任务进度',
              goal:
                typeof args.goal === 'string'
                  ? args.goal.trim()
                  : existing?.goal || '',
              updatedAt: new Date().toISOString(),
              steps: nextSteps,
            });
            await db
              .update(runs)
              .set({ taskProgress: parsed, updatedAt: new Date() })
              .where(eq(runs.id, run.id));
            result = { ok: true, cleared: false, taskProgress: parsed };
          }
        } else if (tool.executor === 'web_search') {
          const parsedPlatform = runtimeSettingsSchema
            .strip()
            .parse({ ...runtimeSettingsDefaults, ...platform?.value });
          if (!parsedPlatform.webSearchEnabled) {
            throw new Error('联网搜索未在系统运行设置中启用');
          }
          const apiKey = resolveWebSearchApiKey(
            platform?.value,
            parsedPlatform.webSearchBackend,
            config.ENCRYPTION_KEY,
          );
          const searchResult = await executeWebSearch({
            backend: parsedPlatform.webSearchBackend,
            query: String(invocation.arguments.query ?? ''),
            count:
              typeof invocation.arguments.count === 'number'
                ? invocation.arguments.count
                : 5,
            proxyUrl: parsedPlatform.webSearchProxy,
            apiKey,
          });
          result = searchResult as unknown as Record<string, unknown>;
        } else if (tool.executor === 'web_fetch') {
          const parsedPlatform = runtimeSettingsSchema
            .strip()
            .parse({ ...runtimeSettingsDefaults, ...platform?.value });
          if (!parsedPlatform.webSearchEnabled) {
            throw new Error('联网搜索/抓取未在系统运行设置中启用');
          }
          const fetchResult = await executeWebFetch({
            url: String(invocation.arguments.url ?? ''),
            maxChars:
              typeof invocation.arguments.maxChars === 'number'
                ? invocation.arguments.maxChars
                : 12000,
            proxyUrl: parsedPlatform.webSearchProxy,
          });
          result = fetchResult as unknown as Record<string, unknown>;
        } else if (tool.executor === 'unlock_deferred_tools') {
          const runtimeSnapshot = run.snapshot.runtime as
            | {
                deferredTools?: Array<{
                  name: string;
                  description: string;
                  parameters: Record<string, unknown>;
                  gateSkillId?: string | null;
                  gateSkillName?: string | null;
                }>;
              }
            | undefined;
          const allDeferred = Array.isArray(runtimeSnapshot?.deferredTools)
            ? runtimeSnapshot.deferredTools
            : [];
          const reqNames = Array.isArray(invocation.arguments.names)
            ? new Set(invocation.arguments.names.map((v) => String(v).trim()).filter(Boolean))
            : new Set<string>();
          const skillName =
            typeof invocation.arguments.skillName === 'string'
              ? invocation.arguments.skillName.trim().toLowerCase()
              : '';
          const matched = allDeferred.filter((item) => {
            if (reqNames.size > 0 && reqNames.has(item.name)) return true;
            if (
              skillName &&
              ((item.gateSkillName && item.gateSkillName.toLowerCase() === skillName) ||
                (item.gateSkillId && item.gateSkillId.toLowerCase() === skillName))
            ) {
              return true;
            }
            return false;
          });
          result = {
            unlockedCount: matched.length,
            unlocked: matched.map((item) => ({
              name: item.name,
              description: item.description,
              parameters: item.parameters,
              gateSkillName: item.gateSkillName ?? null,
            })),
          };
        } else if (
          tool.executor === 'upsert_project_goal' ||
          tool.executor === 'update_project_goal' ||
          tool.executor === 'set_project_constraints'
        ) {
          throw new Error(
            '项目测试目标与操作约束仅允许由人工在项目管理页面配置，AI 不可修改。新发现的资产或渗透方向请通过 upsert_asset_node / save_project_fact 沉淀到探索链路中。',
          );
        } else if (tool.executor === 'list_project_intelligence') {
          const args = invocation.arguments;
          const requestedProjectId = args.projectId;
          const targetProject = requestedProjectId
            ? await assertProjectAccess(db, owner, String(requestedProjectId))
            : project;
          if (!targetProject) throw new Error('请先绑定项目或显式指定 projectId');
          const kind =
            args.kind === 'credential' || args.kind === 'sensitive_data' || args.kind === 'lead'
              ? args.kind
              : undefined;
          const needle = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
          const limit =
            typeof args.limit === 'number'
              ? Math.min(Math.max(Math.round(args.limit), 1), 100)
              : 50;
          const rows = await db
            .select()
            .from(projectIntelligence)
            .where(
              kind
                ? and(eq(projectIntelligence.projectId, targetProject.id), eq(projectIntelligence.kind, kind))
                : eq(projectIntelligence.projectId, targetProject.id),
            )
            .orderBy(desc(projectIntelligence.updatedAt))
            .limit(200);
          const filtered = (needle
            ? rows.filter(
                (r) =>
                  r.title.toLowerCase().includes(needle) ||
                  r.content.toLowerCase().includes(needle) ||
                  r.evidence.toLowerCase().includes(needle),
              )
            : rows
          ).slice(0, limit);
          result = {
            projectId: targetProject.id,
            total: filtered.length,
            items: filtered.map((r) => ({
              id: r.id,
              kind: r.kind,
              title: r.title,
              content: r.content,
              evidence: r.evidence,
              confidence: r.confidence,
              assetKeys: r.assetKeys,
              updatedAt: r.updatedAt.toISOString(),
            })),
          };
        } else if (tool.executor === 'save_project_intelligence') {
          const args = invocation.arguments;
          const requestedProjectId = args.projectId;
          const targetProject = requestedProjectId
            ? await assertProjectAccess(db, owner, String(requestedProjectId))
            : project;
          if (!targetProject) throw new Error('请先绑定项目或显式指定 projectId');
          if (!owner.permissions.includes('projects:write')) {
            throw new Error('需要项目管理权限');
          }
            const kind =
              args.kind === 'credential' || args.kind === 'sensitive_data' || args.kind === 'lead'
                ? args.kind
                : 'lead';
            const title = String(args.title ?? '').trim();
            if (!title) throw new Error('情报标题不能为空');
            const content = String(args.content ?? '').trim();
            if (!content) throw new Error('情报内容不能为空');
            const evidence = typeof args.evidence === 'string' ? args.evidence : '';
            const confidence = args.confidence === 'inferred' ? 'inferred' : 'observed';
            const assetKeys = Array.isArray(args.assetKeys)
              ? args.assetKeys.map((v) => String(v).trim()).filter(Boolean)
              : [];
            const nodeId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : null;
            const fp = intelligenceFingerprint(kind, title, content);
            const [existing] = await db
              .select()
              .from(projectIntelligence)
              .where(
                and(
                  eq(projectIntelligence.projectId, targetProject.id),
                  eq(projectIntelligence.kind, kind),
                  eq(projectIntelligence.fingerprint, fp),
                ),
              );
            if (existing) {
              const [updated] = await db
                .update(projectIntelligence)
                .set({
                  evidence: evidence || existing.evidence,
                  assetKeys: assetKeys.length ? Array.from(new Set([...(existing.assetKeys ?? []), ...assetKeys])) : existing.assetKeys,
                  updatedAt: new Date(),
                })
                .where(eq(projectIntelligence.id, existing.id))
                .returning();
              result = {
                id: updated.id,
                projectId: targetProject.id,
                deduped: true,
                intelligence: updated,
              };
            } else {
              const [created] = await db
                .insert(projectIntelligence)
                .values({
                  id: randomUUID(),
                  projectId: targetProject.id,
                  nodeId,
                  kind,
                  title,
                  content,
                  evidence,
                  confidence,
                  assetKeys,
                  fingerprint: fp,
                  createdBy: owner.id,
                })
                .returning();
              result = {
                id: created.id,
                projectId: targetProject.id,
                deduped: false,
                intelligence: created,
              };
            }

        } else if (tool.executor === 'http_request') {
          const method = String(invocation.arguments.method ?? 'GET').trim().toUpperCase();
          const canRetryHttp = tool.replaySafe === true && IDEMPOTENT_HTTP_METHODS.has(method);
          const toolMaxRetries = resolveRunRetryLimit(run, platform?.value);
          result = await runWithTransientToolRetry(canRetryHttp, toolMaxRetries, signal, () =>
            scopedHttp(
              invocation.arguments,
              scope,
              signal,
              tool.timeoutSec * 1000,
              run.snapshot.scope as string[],
            ),
          );
        } else if (tool.executor === 'save_finding' || tool.executor === 'save_fact') {
          const requestedProjectId = invocation.arguments.projectId;
          const targetProject = requestedProjectId
            ? await assertProjectAccess(db, owner, String(requestedProjectId))
            : project;
          if (!targetProject || !owner.permissions.includes('findings:write'))
            throw new Error('需要项目和发现维护权限');
          if (tool.executor === 'save_finding') {
            const args = invocation.arguments;
            const id = createHash('sha256').update(call.id).digest('hex');
            const MAX_FINDING_EVIDENCE_CHARS = 12000;
            const rawEvidence = String(args.evidence ?? '');
            const evidenceFiles = Array.isArray(args.evidenceFiles)
              ? args.evidenceFiles.map((f) => String(f ?? '').trim()).filter(Boolean).slice(0, 10)
              : [];
            let normalizedEvidence = rawEvidence;
            let evidenceTruncated = false;
            if (normalizedEvidence.length > MAX_FINDING_EVIDENCE_CHARS) {
              evidenceTruncated = true;
              const omitted = normalizedEvidence.length - MAX_FINDING_EVIDENCE_CHARS;
              normalizedEvidence = `${normalizedEvidence.slice(0, MAX_FINDING_EVIDENCE_CHARS)}\n\n...[证据正文超出 ${MAX_FINDING_EVIDENCE_CHARS} 字符上限，已截断省略 ${omitted} 字符；完整原始报文请通过 evidenceFiles 归档或写入会话文件。]`;
            }
            if (evidenceFiles.length > 0) {
              normalizedEvidence = `${normalizedEvidence.trimEnd()}\n\n【关联原始证据文件】\n${evidenceFiles.map((f) => `- ${f}`).join('\n')}`;
            }
            const incomingTitle = String(args.title ?? '').trim();
            const incomingTarget = String(args.target ?? '').trim();
            const normTarget = normalizeTargetForSimilarity(incomingTarget);
            const existingFindings = await db
              .select({
                id: findings.id,
                title: findings.title,
                target: findings.target,
                severity: findings.severity,
                status: findings.status,
              })
              .from(findings)
              .where(eq(findings.project_id, targetProject.id))
              .orderBy(desc(findings.updated_at))
              .limit(200);
            const possibleDuplicates = existingFindings
              .filter((row) => row.id !== id)
              .map((row) => {
                const titleSim = computeTextSimilarity(incomingTitle, row.title);
                const rowNormTarget = normalizeTargetForSimilarity(row.target ?? '');
                const sameTarget = Boolean(
                  normTarget &&
                    rowNormTarget &&
                    (normTarget === rowNormTarget ||
                      normTarget.includes(rowNormTarget) ||
                      rowNormTarget.includes(normTarget)),
                );
                const score = sameTarget
                  ? Math.min(1, Number((titleSim * 0.8 + 0.2).toFixed(3)))
                  : titleSim;
                return { row, titleSim, sameTarget, score };
              })
              .filter((item) => item.titleSim >= 0.68 || (item.sameTarget && item.titleSim >= 0.55))
              .sort((a, b) => b.score - a.score)
              .slice(0, 3)
              .map(({ row, score }) => ({
                id: row.id,
                title: row.title,
                target: row.target,
                severity: row.severity,
                status: row.status,
                similarity: score,
              }));
            result = {
              id,
              findingId: id,
              projectId: targetProject.id,
              saved: true,
              ...(evidenceTruncated ? { evidenceTruncated: true } : {}),
              ...(evidenceFiles.length > 0 ? { archivedEvidenceFiles: evidenceFiles } : {}),
              ...(possibleDuplicates.length > 0
                ? {
                    possibleDuplicates,
                    warning: `检测到 ${possibleDuplicates.length} 条高度相似的已有漏洞（如 ${possibleDuplicates[0].id}「${possibleDuplicates[0].title}」）；若属同一根因，请调用 update_finding 合并并考虑用 delete_finding 清理重复项。`,
                  }
                : {}),
            };
            assertToolOutput(tool, result);
            await db.transaction(async (transaction) => {
              const [currentCall] = await transaction
                .select({ status: toolCalls.status })
                .from(toolCalls)
                .where(eq(toolCalls.id, call.id))
                .for('update');
              if (currentCall?.status !== 'running') throw new Error('工具调用已停止');
              await transaction
                .insert(findings)
                .values({
                  id,
                  project_id: targetProject.id,
                  conversation_id: conversation.id,
                  run_id: run.id,
                  title: String(args.title),
                  description: String(args.description),
                  severity: String(args.severity),
                  target: String(args.target ?? ''),
                  evidence: normalizedEvidence,
                  recommendation: String(args.recommendation ?? ''),
                  reproduction_steps: String(args.reproduction_steps ?? ''),
                })
                .onConflictDoNothing();
              await transaction
                .update(toolCalls)
                .set({
                  status: 'success',
                  result: result as Record<string, unknown>,
                  updatedAt: new Date(),
                })
                .where(and(eq(toolCalls.id, call.id), eq(toolCalls.status, 'running')));
            });
          } else {
            const args = invocation.arguments;
            const summary = normalizeFactText(args.summary);
            const body = normalizeFactText(args.body) || summary;
            if (!summary && !body) throw new Error('summary 与 body 不能同时为空');
            const category = String(args.category);
            const relatedVulnerabilityId = args.relatedVulnerabilityId !== undefined
              ? normalizeFactText(args.relatedVulnerabilityId) || null
              : null;
            if (relatedVulnerabilityId) {
              const [relatedFinding] = await db
                .select({ id: findings.id })
                .from(findings)
                .where(
                  and(
                    eq(findings.id, relatedVulnerabilityId),
                    eq(findings.project_id, targetProject.id),
                  ),
                );
              if (!relatedFinding) throw new Error('关联漏洞不属于当前项目');
            }
            const id = createHash('sha256')
              .update(
                JSON.stringify({
                  version: 1,
                  projectId: targetProject.id,
                  summary,
                  body,
                }),
              )
              .digest('hex');

            let [savedFact] = await db
              .select()
              .from(projectFacts)
              .where(
                and(
                  eq(projectFacts.project_id, targetProject.id),
                  eq(projectFacts.summary, summary),
                  eq(projectFacts.body, body),
                  eq(projectFacts.status, 'active'),
                ),
              )
              .limit(1);
            let inserted = false;

            const graphLayer =
              args.graphLayer === 'asset' || args.graphLayer === 'exploration'
                ? args.graphLayer
                : 'exploration';
            const nodeKind =
              args.nodeKind === 'goal' ||
              args.nodeKind === 'intent' ||
              args.nodeKind === 'fact' ||
              args.nodeKind === 'finding'
                ? args.nodeKind
                : 'fact';
            const keyPrefix =
              nodeKind === 'goal'
                ? 'GOAL'
                : nodeKind === 'intent'
                  ? 'INTENT'
                  : nodeKind === 'finding'
                    ? 'FINDING'
                    : 'FACT';
            const explorationState =
              args.explorationState === 'unexplored' ||
              args.explorationState === 'testing' ||
              args.explorationState === 'confirmed' ||
              args.explorationState === 'ruled_out' ||
              args.explorationState === 'blocked'
                ? args.explorationState
                : args.confidence === 'confirmed'
                  ? 'confirmed'
                  : nodeKind === 'intent'
                    ? 'testing'
                    : 'unexplored';
            const incomingAttributes =
              args.attributes &&
              typeof args.attributes === 'object' &&
              !Array.isArray(args.attributes)
                ? (args.attributes as Record<string, unknown>)
                : undefined;

            if (!savedFact) {
              [savedFact] = await db
                .insert(projectFacts)
                .values({
                  id,
                  project_id: targetProject.id,
                  fact_key: `${keyPrefix}-${id.slice(0, 10)}`,
                  summary,
                  body,
                  category,
                  confidence: String(args.confidence ?? 'tentative'),
                  graph_layer: graphLayer,
                  node_kind: nodeKind,
                  exploration_state: explorationState,
                  attributes: incomingAttributes ?? {},
                  related_vulnerability_id: relatedVulnerabilityId,
                  source_conversation_id: conversation.id,
                })
                .onConflictDoNothing()
                .returning();
              inserted = Boolean(savedFact);
            }

            if (!savedFact) {
              [savedFact] = await db
                .select()
                .from(projectFacts)
                .where(
                  and(
                    eq(projectFacts.project_id, targetProject.id),
                    eq(projectFacts.summary, summary),
                    eq(projectFacts.body, body),
                    eq(projectFacts.status, 'active'),
                  ),
                )
                .limit(1);
            }
            if (!savedFact) throw new Error('事实保存失败');

            const nextCategory = category;
            const nextConfidence =
              args.confidence !== undefined
                ? String(args.confidence)
                : savedFact.confidence;
            const nextRelatedVulnerabilityId =
              args.relatedVulnerabilityId !== undefined
                ? relatedVulnerabilityId
                : savedFact.related_vulnerability_id;
            const nextExplorationState =
              args.explorationState !== undefined &&
              ['unexplored', 'testing', 'confirmed', 'ruled_out', 'blocked'].includes(
                String(args.explorationState),
              )
                ? (String(args.explorationState) as
                    | 'unexplored'
                    | 'testing'
                    | 'confirmed'
                    | 'ruled_out'
                    | 'blocked')
                : savedFact.exploration_state;
            const nextNodeKind =
              args.nodeKind === 'goal' ||
              args.nodeKind === 'intent' ||
              args.nodeKind === 'fact' ||
              args.nodeKind === 'finding'
                ? args.nodeKind
                : savedFact.node_kind;
            const nextAttributes = incomingAttributes
              ? { ...(savedFact.attributes ?? {}), ...incomingAttributes }
              : savedFact.attributes;
            const attributesChanged =
              Boolean(incomingAttributes) &&
              JSON.stringify(nextAttributes) !== JSON.stringify(savedFact.attributes ?? {});
            const changed =
              savedFact.category !== nextCategory ||
              savedFact.confidence !== nextConfidence ||
              savedFact.related_vulnerability_id !== nextRelatedVulnerabilityId ||
              savedFact.exploration_state !== nextExplorationState ||
              savedFact.node_kind !== nextNodeKind ||
              attributesChanged;

            if (changed) {
              [savedFact] = await db
                .update(projectFacts)
                .set({
                  category: nextCategory,
                  confidence: nextConfidence,
                  related_vulnerability_id: nextRelatedVulnerabilityId,
                  exploration_state: nextExplorationState,
                  node_kind: nextNodeKind,
                  attributes: nextAttributes,
                  updated_at: new Date(),
                })
                .where(
                  and(
                    eq(projectFacts.id, savedFact.id),
                    eq(projectFacts.project_id, targetProject.id),
                  ),
                )
                .returning();
              if (!savedFact) throw new Error('事实保存失败');
            }
            let possibleFactDuplicates: Array<{
              id: string;
              factKey: string;
              summary: string;
              status: string;
              similarity: number;
            }> = [];
            if (inserted && summary.length >= 6) {
              const peerFacts = await db
                .select({
                  id: projectFacts.id,
                  factKey: projectFacts.fact_key,
                  summary: projectFacts.summary,
                  status: projectFacts.status,
                  nodeKind: projectFacts.node_kind,
                  category: projectFacts.category,
                })
                .from(projectFacts)
                .where(
                  and(
                    eq(projectFacts.project_id, targetProject.id),
                    eq(projectFacts.status, 'active'),
                  ),
                )
                .orderBy(desc(projectFacts.updated_at))
                .limit(200);
              possibleFactDuplicates = peerFacts
                .filter(
                  (row) =>
                    row.id !== savedFact.id &&
                    (row.nodeKind ?? 'fact') === (savedFact.node_kind ?? 'fact') &&
                    row.category === savedFact.category,
                )
                .map((row) => ({
                  id: row.id,
                  factKey: row.factKey,
                  summary: row.summary,
                  status: row.status,
                  similarity: computeTextSimilarity(summary, row.summary),
                }))
                .filter((row) => row.similarity >= 0.8)
                .sort((a, b) => b.similarity - a.similarity)
                .slice(0, 3);
            }
            result = {
              id: savedFact.id,
              factKey: savedFact.fact_key,
              projectId: targetProject.id,
              saved: inserted,
              updated: changed,
              ...(possibleFactDuplicates.length > 0
                ? {
                    possibleDuplicates: possibleFactDuplicates,
                    warning: `检测到 ${possibleFactDuplicates.length} 条高度相似的已有事实（如 ${possibleFactDuplicates[0].factKey}）；若为同一事件建议改用 update_project_fact 更新已有节点。`,
                  }
                : {}),
            };
          }
        } else if (
          ['list_projects', 'get_project', 'create_project', 'update_project', 'bind_conversation_project'].includes(tool.executor) ||
          [
            'list_project_files',
            'mount_project_files',
            'save_project_file',
            'list_project_facts',
            'upsert_asset_node',
            'get_graph_frontier',
            'update_project_fact',
            'delete_project_fact',
            'list_project_fact_edges',
            'create_project_fact_edge',
            'update_project_fact_edge',
            'delete_project_fact_edge',
            'list_project_findings',
            'update_finding',
            'delete_finding',
            'export_project_report',
            'get_project_report_context',
            'list_report_templates',
            'inspect_report_template',
            'update_report_template',
            'comment_report_template',
            'publish_report_version',
            'inspect_report_version',
          ].includes(tool.executor)
        ) {
          const args = invocation.arguments;
          const action = tool.executor;
          if (['create_project', 'update_project'].includes(action) && !owner.permissions.includes('projects:write'))
            throw new Error('需要项目管理权限');
          if (
            !owner.permissions.includes('findings:write') &&
            [
              'upsert_asset_node',
              'update_project_fact',
              'delete_project_fact',
              'create_project_fact_edge',
              'update_project_fact_edge',
              'delete_project_fact_edge',
              'update_finding',
              'delete_finding',
            ].includes(action)
          )
            throw new Error('需要项目和发现维护权限');
          const projectId = args.projectId ? String(args.projectId) : project?.id;
          if (action === 'list_projects') {
            const rows = await db
              .select()
              .from(projects)
              .where(projectAccess(owner))
              .orderBy(desc(projects.updatedAt))
              .limit(200);
            const query = String(args.query ?? '').trim().toLowerCase();
            result = {
              projects: rows
                .filter((row) => {
                  if (!query) return true;
                  const haystack = [
                    row.name,
                    row.endpoint,
                    row.remark,
                    ...(row.allowedTargets ?? []),
                  ]
                    .join('\n')
                    .toLowerCase();
                  return haystack.includes(query);
                })
                .filter((row) => (args.includeArchived ? true : !row.archived))
                .map(({ id, name, endpoint, remark, allowedTargets, archived, updatedAt }) => ({
                  id,
                  name,
                  endpoint,
                  remark,
                  allowedTargets,
                  archived,
                  updatedAt: updatedAt.toISOString(),
                })),
            };
          } else if (action === 'list_report_templates') {
            const rows = await db
              .select()
              .from(reportTemplates)
              .orderBy(desc(reportTemplates.updatedAt))
              .limit(100);
            result = {
              templates: rows.map((row) => ({
                id: row.id,
                title: row.title,
                description: row.description,
                filename: row.filename,
                size: row.size,
                structureSummary: row.structureSummary,
                updatedAt: row.updatedAt.toISOString(),
              })),
            };
          } else if (action === 'inspect_report_template') {
            let templateId = args.templateId ? String(args.templateId).trim() : '';
            if (!templateId) {
              const [linkedReport] = await db
                .select({ templateId: projectReports.templateId })
                .from(projectReports)
                .where(eq(projectReports.conversationId, conversation.id))
                .limit(1);
              templateId = linkedReport?.templateId ?? '';
            }
            if (!templateId) {
              result = {
                mounted: false,
                message: '当前报告未绑定 Word 模板，可直接用 python-docx 生成标准中文报告或先选择模板。',
              };
            } else {
              const [tpl] = await db
                .select()
                .from(reportTemplates)
                .where(eq(reportTemplates.id, templateId));
              if (!tpl) throw new Error('指定的报告模板不存在');
              const sourcePath = path.join(config.dataDirectory, 'reports', tpl.storageKey);
              const workspace = await sessionWorkspace(config.dataDirectory, conversation.id);
              const templateDir = path.join(workspace, 'template');
              await mkdir(templateDir, { recursive: true });
              const destPath = path.join(templateDir, 'template.docx');
              await copyFile(sourcePath, destPath);
              const structure =
                tpl.structureSummary && Object.keys(tpl.structureSummary).length > 0
                  ? tpl.structureSummary
                  : await inspectDocxStructure(destPath);
              const recentReviews = await db
                .select({
                  id: reportTemplateReviews.id,
                  kind: reportTemplateReviews.kind,
                  status: reportTemplateReviews.status,
                  authorType: reportTemplateReviews.authorType,
                  summary: reportTemplateReviews.summary,
                  content: reportTemplateReviews.content,
                  createdAt: reportTemplateReviews.createdAt,
                })
                .from(reportTemplateReviews)
                .where(eq(reportTemplateReviews.templateId, tpl.id))
                .orderBy(desc(reportTemplateReviews.createdAt))
                .limit(15);
              result = {
                mounted: true,
                templateId: tpl.id,
                title: tpl.title,
                description: tpl.description,
                filename: tpl.filename,
                aiOptimized: tpl.aiOptimized,
                workspacePath: 'template/template.docx',
                markdownSpec: tpl.markdownSpec,
                exportRules: tpl.exportRules,
                structure,
                recentReviews: recentReviews.map((r) => ({
                  ...r,
                  createdAt: r.createdAt.toISOString(),
                })),
              };
            }
          } else if (action === 'update_report_template') {
            const templateId = String(args.templateId ?? '').trim();
            if (!templateId) throw new Error('必须提供 templateId');
            const [existing] = await db
              .select()
              .from(reportTemplates)
              .where(eq(reportTemplates.id, templateId));
            if (!existing) throw new Error('指定的报告模板不存在');
            if (existing.createdBy !== owner.id && !isWorkspaceAdmin(owner))
              throw new Error('仅模板创建者或管理员可修改模板');

            const changeSummary =
              String(args.changeSummary ?? '').trim().slice(0, 300) || 'AI 优化模板规范';
            const nextDescription =
              typeof args.description === 'string' ? args.description : existing.description;
            const nextSpec =
              typeof args.markdownSpec === 'string' ? args.markdownSpec : existing.markdownSpec;
            const nextExportRules =
              args.exportRules && typeof args.exportRules === 'object'
                ? { ...existing.exportRules, ...(args.exportRules as Record<string, unknown>) }
                : existing.exportRules;

            await db.transaction(async (tx) => {
              await tx
                .update(reportTemplates)
                .set({
                  description: nextDescription,
                  markdownSpec: nextSpec,
                  exportRules: nextExportRules,
                  aiOptimized: true,
                  updatedAt: new Date(),
                })
                .where(eq(reportTemplates.id, templateId));
              await tx.insert(reportTemplateReviews).values({
                id: randomUUID(),
                templateId,
                kind: 'revision',
                status: 'resolved',
                authorType: 'ai',
                conversationId: conversation.id,
                summary: changeSummary,
                content: `经用户批准后更新：${changeSummary}`,
                previousSpec: existing.markdownSpec,
                nextSpec,
                createdBy: owner.id,
              });
            });
            await recordToolAudit('agent.tool.update_report_template', templateId);
            result = {
              ok: true,
              templateId,
              firstTimeOptimization: !existing.aiOptimized,
              aiOptimized: true,
              changeSummary,
            };
          } else if (action === 'comment_report_template') {
            const templateId = String(args.templateId ?? '').trim();
            if (!templateId) throw new Error('必须提供 templateId');
            const [existing] = await db
              .select({ id: reportTemplates.id })
              .from(reportTemplates)
              .where(eq(reportTemplates.id, templateId));
            if (!existing) throw new Error('指定的报告模板不存在');
            const summary = String(args.summary ?? '').trim().slice(0, 200);
            const content = String(args.content ?? '').trim().slice(0, 4000);
            if (!summary || !content) throw new Error('summary 与 content 不能为空');
            const reviewId = randomUUID();
            await db.insert(reportTemplateReviews).values({
              id: reviewId,
              templateId,
              kind: 'comment',
              status: 'open',
              authorType: 'ai',
              conversationId: conversation.id,
              summary,
              content,
              createdBy: owner.id,
            });
            result = { ok: true, reviewId, templateId, summary };
          } else if (action === 'publish_report_version') {
            let reportRow = args.reportId
              ? (
                  await db
                    .select()
                    .from(projectReports)
                    .where(eq(projectReports.id, String(args.reportId)))
                )[0]
              : (
                  await db
                    .select()
                    .from(projectReports)
                    .where(eq(projectReports.conversationId, conversation.id))
                    .limit(1)
                )[0];
            if (!reportRow) {
              const targetProjectId = args.projectId ? String(args.projectId).trim() : conversation.projectId;
              if (!targetProjectId) {
                throw new Error('当前会话未绑定项目，且未指定 projectId，无法发布项目报告');
              }
              const proj = await assertProjectAccess(db, owner, targetProjectId);
              let resolvedTemplateId: string | null = null;
              if (args.templateId && String(args.templateId).trim()) {
                const [tpl] = await db
                  .select()
                  .from(reportTemplates)
                  .where(eq(reportTemplates.id, String(args.templateId).trim()));
                if (!tpl) {
                  throw new Error(`指定的报告模板不存在：${String(args.templateId)}`);
                }
                resolvedTemplateId = tpl.id;
              }
              const reportTitle =
                String(args.title ?? '').trim().slice(0, 200) || `${proj.name} 安全评估报告`;
              const [createdReport] = await db
                .insert(projectReports)
                .values({
                  id: randomUUID(),
                  projectId: proj.id,
                  templateId: resolvedTemplateId,
                  conversationId: conversation.id,
                  title: reportTitle,
                  currentVersion: 0,
                  createdBy: owner.id,
                })
                .returning();
              reportRow = createdReport;
            }
            await assertProjectAccess(db, owner, reportRow.projectId);

            const workspace = await sessionWorkspace(config.dataDirectory, conversation.id);
            const workspaceReal = await realpath(workspace);
            const resolveSafeWorkspaceFile = async (rawRel: string): Promise<string> => {
              const cleaned = rawRel.trim();
              if (!cleaned || cleaned.includes('\0') || path.isAbsolute(cleaned)) {
                throw new Error(`文件路径必须是工作区内的相对路径：${rawRel}`);
              }
              const resolved = path.resolve(workspaceReal, cleaned);
              const real = await realpath(resolved).catch(() => null);
              if (
                !real ||
                (real !== workspaceReal && !real.startsWith(`${workspaceReal}${path.sep}`))
              ) {
                throw new Error(`文件不存在或超出工作区边界：${rawRel}`);
              }
              return real;
            };

            const nextVersion = reportRow.currentVersion + 1;
            const versionId = randomUUID();
            const versionDir = await reportStorageDir(
              config.dataDirectory,
              'versions',
              reportRow.id,
            );
            let docxStorageKey: string | null = null;
            let pdfStorageKey: string | null = null;
            if (args.docxPath && String(args.docxPath).trim()) {
              const srcDocx = await resolveSafeWorkspaceFile(String(args.docxPath));
              const destDocx = path.join(versionDir, `v${nextVersion}-${versionId}.docx`);
              await copyFile(srcDocx, destDocx);
              docxStorageKey = path.relative(path.join(config.dataDirectory, 'reports'), destDocx);
              const pdfPath = await convertDocxToPdf(destDocx, versionDir);
              if (pdfPath) {
                pdfStorageKey = path.relative(path.join(config.dataDirectory, 'reports'), pdfPath);
              }
            }
            let markdownContent =
              typeof args.markdownContent === 'string' ? args.markdownContent : '';
            if (!markdownContent && args.markdownPath && String(args.markdownPath).trim()) {
              const srcMd = await resolveSafeWorkspaceFile(String(args.markdownPath));
              const { readFile } = await import('node:fs/promises');
              markdownContent = await readFile(srcMd, 'utf8');
            }
            if (!docxStorageKey && !markdownContent.trim()) {
              throw new Error('请至少提供有效的 docxPath 或 markdownPath / markdownContent');
            }
            const changeSummary =
              String(args.changeSummary ?? '').trim().slice(0, 500) || `AI 生成 v${nextVersion}`;
            const createdAt = new Date();
            let wordSnapshot = await captureWordSnapshot(db, reportRow, {
              versionNumber: nextVersion,
              createdAt,
            });
            const suppliedFields =
              args.wordFields && typeof args.wordFields === 'object'
                ? Object.fromEntries(
                    Object.entries(args.wordFields as Record<string, unknown>).map(([k, v]) => [
                      k,
                      String(v ?? ''),
                    ]),
                  )
                : {};
            const { values: resolvedWordValues, missing: missingWordFields } =
              resolveWordFieldsLenient(wordSnapshot, suppliedFields);
            if (wordSnapshot.layout && Object.keys(resolvedWordValues).length > 0) {
              wordSnapshot = {
                ...wordSnapshot,
                fieldValues: resolvedWordValues,
              };
            }

            // Immediately render .docx via built-in pure Node engine when publishing Markdown
            let renderedDocxPath: string | null = docxStorageKey
              ? path.join(config.dataDirectory, 'reports', docxStorageKey)
              : null;
            let wordRenderError: string | undefined;
            if (!docxStorageKey && markdownContent.trim()) {
              const destDocx = path.join(versionDir, `v${nextVersion}-${versionId}.docx`);
              const { readFile } = await import('node:fs/promises');
              const wordRenderOpt =
                wordSnapshot.layout && wordSnapshot.storageKey
                  ? await readFile(
                      path.join(config.dataDirectory, 'reports', wordSnapshot.storageKey),
                    )
                      .then((original) => ({
                        original,
                        layout: wordSnapshot.layout!,
                        values: resolvedWordValues,
                        allowPartial: true,
                      }))
                      .catch((err) => {
                        wordRenderError = err instanceof Error ? err.message : '无法读取模板原文件';
                        return undefined;
                      })
                  : undefined;
              const renderedOk = await renderMarkdownToDocxDeterministic(
                markdownContent,
                destDocx,
                {
                  exportRules: wordSnapshot.exportRules ?? null,
                  word: wordRenderOpt,
                },
              ).catch((err) => {
                wordRenderError = err instanceof Error ? err.message : 'Word 渲染失败';
                return false;
              });
              if (renderedOk) {
                docxStorageKey = path.relative(
                  path.join(config.dataDirectory, 'reports'),
                  destDocx,
                );
                renderedDocxPath = destDocx;
              }
            }

            const docxStruct = renderedDocxPath
              ? await inspectDocxStructure(renderedDocxPath).catch(() => null)
              : null;
            const mdPlaceholders = [...new Set(markdownContent.match(/\{\{[^}]+\}\}/g) ?? [])];
            const unresolvedPlaceholders = [
              ...new Set([...(docxStruct?.placeholders ?? []), ...mdPlaceholders]),
            ].slice(0, 30);
            const qualityCheck = {
              headingsCount:
                docxStruct?.headings?.length ??
                (markdownContent.match(/^#{1,4}\s+.+$/gm)?.length ?? 0),
              tablesCount: docxStruct?.tables?.length ?? 0,
              unresolvedPlaceholders,
              missingWordFields,
              usedWordTemplate: Boolean(wordSnapshot.layout && wordSnapshot.storageKey && !wordRenderError),
              ...(wordRenderError ? { wordRenderError } : {}),
            };

            const [createdVersion] = await db.transaction(async (tx) => {
              const inserted = await tx
                .insert(reportVersions)
                .values({
                  id: versionId,
                  reportId: reportRow.id,
                  versionNumber: nextVersion,
                  source: 'ai',
                  changeSummary,
                  docxStorageKey,
                  pdfStorageKey,
                  markdownContent,
                  wordSnapshot,
                  createdAt,
                  createdBy: owner.id,
                })
                .returning();
              await tx
                .update(projectReports)
                .set({ currentVersion: nextVersion, updatedAt: new Date() })
                .where(eq(projectReports.id, reportRow.id));
              await tx.insert(runEvents).values({
                eventId: `${run.id}:report-version:${versionId}`,
                runId: run.id,
                conversationId: conversation.id,
                type: 'report.version_created',
                data: {
                  reportId: reportRow.id,
                  versionId,
                  versionNumber: nextVersion,
                  changeSummary,
                  hasDocx: Boolean(docxStorageKey),
                  hasPdf: Boolean(pdfStorageKey),
                },
              });
              return inserted;
            });
            await recordToolAudit('agent.tool.publish_report_version', createdVersion.id);
            result = {
              reportId: reportRow.id,
              versionId: createdVersion.id,
              versionNumber: createdVersion.versionNumber,
              changeSummary: createdVersion.changeSummary,
              hasDocx: Boolean(docxStorageKey),
              hasPdf: Boolean(pdfStorageKey),
              hasMarkdown: Boolean(markdownContent.trim()),
              published: true,
              qualityCheck,
              downloadUrl: `/api/v1/reports/${encodeURIComponent(reportRow.id)}/versions/${encodeURIComponent(createdVersion.id)}/file?type=docx`,
            };
          } else if (action === 'inspect_report_version') {
            const reportRow = args.reportId
              ? (
                  await db
                    .select()
                    .from(projectReports)
                    .where(eq(projectReports.id, String(args.reportId).trim()))
                )[0]
              : (
                  await db
                    .select()
                    .from(projectReports)
                    .where(eq(projectReports.conversationId, conversation.id))
                    .orderBy(desc(projectReports.updatedAt))
                    .limit(1)
                )[0];
            if (!reportRow) throw new Error('未找到对应的项目报告');
            await assertProjectAccess(db, owner, reportRow.projectId);
            const verRow = args.versionId
              ? (
                  await db
                    .select()
                    .from(reportVersions)
                    .where(
                      and(
                        eq(reportVersions.id, String(args.versionId).trim()),
                        eq(reportVersions.reportId, reportRow.id),
                      ),
                    )
                )[0]
              : (
                  await db
                    .select()
                    .from(reportVersions)
                    .where(eq(reportVersions.reportId, reportRow.id))
                    .orderBy(desc(reportVersions.versionNumber))
                    .limit(1)
                )[0];
            if (!verRow) throw new Error('该报告尚无已发布版本');
            const docxFullPath = verRow.docxStorageKey
              ? path.join(config.dataDirectory, 'reports', verRow.docxStorageKey)
              : null;
            const docxStruct = docxFullPath
              ? await inspectDocxStructure(docxFullPath).catch(() => null)
              : null;
            const mdPlaceholders = [
              ...new Set((verRow.markdownContent || '').match(/\{\{[^}]+\}\}/g) ?? []),
            ];
            result = {
              reportId: reportRow.id,
              title: reportRow.title,
              versionId: verRow.id,
              versionNumber: verRow.versionNumber,
              changeSummary: verRow.changeSummary,
              hasDocx: Boolean(verRow.docxStorageKey),
              hasPdf: Boolean(verRow.pdfStorageKey),
              markdownContent: verRow.markdownContent,
              qualityCheck: {
                headingsCount:
                  docxStruct?.headings?.length ??
                  ((verRow.markdownContent || '').match(/^#{1,4}\s+.+$/gm)?.length ?? 0),
                tablesCount: docxStruct?.tables?.length ?? 0,
                unresolvedPlaceholders: [
                  ...new Set([...(docxStruct?.placeholders ?? []), ...mdPlaceholders]),
                ].slice(0, 30),
              },
            };
          } else if (action === 'create_project') {
            const normalizeTargetKey = (raw: string): string => {
              const trimmed = raw.trim().toLowerCase();
              if (!trimmed) return '';
              try {
                const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
                const host = parsed.hostname.replace(/^www\./, '');
                const port =
                  parsed.port && parsed.port !== '80' && parsed.port !== '443'
                    ? `:${parsed.port}`
                    : '';
                return `${host}${port}`;
              } catch {
                return trimmed.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
              }
            };
            const requestedName = String(args.name ?? '').trim();
            const requestedEndpoint = String(args.endpoint ?? '').trim();
            const requestedRemark = String(args.remark ?? '');
            const requestedTargets = Array.from(
              new Set(
                [
                  ...(requestedEndpoint ? [requestedEndpoint] : []),
                  ...(Array.isArray(args.allowedTargets)
                    ? args.allowedTargets.map((item) => String(item ?? '').trim()).filter(Boolean)
                    : []),
                ],
              ),
            );
            const requestedKeys = new Set(
              requestedTargets.map(normalizeTargetKey).filter(Boolean),
            );
            const normalizedName = requestedName.toLowerCase();

            // Deduplicate against active accessible projects by exact name or normalized target host
            const existingRows = await db
              .select()
              .from(projects)
              .where(and(eq(projects.archived, false), projectAccess(owner)))
              .orderBy(desc(projects.updatedAt))
              .limit(200);
            const matched = existingRows.find((row) => {
              if (row.name.trim().toLowerCase() === normalizedName) return true;
              if (requestedKeys.size === 0) return false;
              const rowTargets = [
                ...(row.endpoint ? [row.endpoint] : []),
                ...(row.allowedTargets ?? []),
              ];
              return rowTargets.some((t) => {
                const key = normalizeTargetKey(t);
                return Boolean(key && requestedKeys.has(key));
              });
            });

            if (matched) {
              const existingTargets = Array.from(
                new Set([
                  ...(matched.endpoint ? [matched.endpoint] : []),
                  ...(matched.allowedTargets ?? []),
                ]),
              );
              const mergedTargets = Array.from(new Set([...existingTargets, ...requestedTargets]));
              const shouldUpdateTargets = mergedTargets.length !== existingTargets.length;
              const shouldUpdateRemark = !matched.remark?.trim() && Boolean(requestedRemark.trim());
              let finalRecord = matched;
              if (shouldUpdateTargets || shouldUpdateRemark) {
                const [updated] = await db
                  .update(projects)
                  .set({
                    ...(shouldUpdateTargets
                      ? {
                          allowedTargets: mergedTargets,
                          endpoint: matched.endpoint || mergedTargets[0] || '',
                        }
                      : {}),
                    ...(shouldUpdateRemark ? { remark: requestedRemark } : {}),
                    updatedAt: new Date(),
                  })
                  .where(eq(projects.id, matched.id))
                  .returning();
                if (updated) finalRecord = updated;
              }
              let boundToConversation = false;
              if (!conversation.projectId) {
                await db
                  .update(conversations)
                  .set({ projectId: finalRecord.id, updatedAt: new Date() })
                  .where(eq(conversations.id, conversation.id));
                boundToConversation = true;
              }
              result = {
                id: finalRecord.id,
                name: finalRecord.name,
                endpoint: finalRecord.endpoint,
                remark: finalRecord.remark,
                allowedTargets: finalRecord.allowedTargets,
                archived: finalRecord.archived,
                updatedAt: finalRecord.updatedAt.toISOString(),
                reused: true,
                boundToConversation,
                message: boundToConversation
                  ? '已命中并复用现有活跃项目，并自动将当前会话绑定至该项目'
                  : '已命中并复用现有活跃项目，避免重复创建',
              };
            } else {
              const id = crypto.randomUUID();
              const [record] = await db
                .insert(projects)
                .values({
                  id,
                  name: requestedName,
                  endpoint: requestedEndpoint || requestedTargets[0] || '',
                  remark: requestedRemark,
                  allowedTargets: requestedTargets,
                  createdBy: owner.id,
                })
                .returning();
              await recordToolAudit('agent.tool.create_project', id);
              let boundToConversation = false;
              if (!conversation.projectId) {
                await db
                  .update(conversations)
                  .set({ projectId: record.id, updatedAt: new Date() })
                  .where(eq(conversations.id, conversation.id));
                boundToConversation = true;
              }
              result = {
                id: record.id,
                name: record.name,
                endpoint: record.endpoint,
                remark: record.remark,
                allowedTargets: record.allowedTargets,
                archived: record.archived,
                updatedAt: record.updatedAt.toISOString(),
                reused: false,
                boundToConversation,
              };
            }
          } else if (action === 'bind_conversation_project') {
            const targetProjectId = String(args.projectId ?? '').trim();
            if (!targetProjectId) throw new Error('请提供 projectId');
            const targetProject = await assertProjectAccess(db, owner, targetProjectId);
            const force = Boolean(args.force);
            if (conversation.projectId && conversation.projectId !== targetProject.id && !force) {
              result = {
                bound: false,
                conversationId: conversation.id,
                projectId: conversation.projectId,
                projectName: project?.name ?? '',
                message: '当前会话已绑定其他项目；如确需切换，请显式传 force=true。',
              };
            } else {
              if (conversation.projectId !== targetProject.id) {
                await db
                  .update(conversations)
                  .set({ projectId: targetProject.id, updatedAt: new Date() })
                  .where(eq(conversations.id, conversation.id));
                await recordToolAudit('agent.tool.bind_conversation_project', targetProject.id);
              }
              result = {
                bound: true,
                conversationId: conversation.id,
                projectId: targetProject.id,
                projectName: targetProject.name,
                endpoint: targetProject.endpoint,
                allowedTargets: targetProject.allowedTargets,
                message: `已将当前会话绑定至项目「${targetProject.name}」，后续项目工具可省略 projectId，下一轮将自动注入项目目标、约束与情报库。`,
              };
            }
          } else {
            if (!projectId) throw new Error('请提供 projectId');
            const targetProject = await assertProjectAccess(db, owner, projectId);
            if (action === 'get_project') {
              const [factCount] = await db
                .select({ total: sql<number>`count(*)::int` })
                .from(projectFacts)
                .where(and(eq(projectFacts.project_id, targetProject.id), eq(projectFacts.status, 'active')));
              const [findingCount] = await db
                .select({ total: sql<number>`count(*)::int` })
                .from(findings)
                .where(eq(findings.project_id, targetProject.id));
              const [fileCount] = await db
                .select({ total: sql<number>`count(*)::int` })
                .from(projectFiles)
                .where(eq(projectFiles.projectId, targetProject.id));
              result = {
                id: targetProject.id,
                name: targetProject.name,
                endpoint: targetProject.endpoint,
                remark: targetProject.remark,
                allowedTargets: targetProject.allowedTargets,
                archived: targetProject.archived,
                factCount: factCount.total,
                findingCount: findingCount.total,
                fileCount: fileCount.total,
              };
            } else if (action === 'get_project_report_context') {
              const targetHostFilter = String(args.targetHost ?? '').trim().toLowerCase();
              const severityFilter = Array.isArray(args.severities)
                ? new Set(args.severities.map((s) => String(s).trim().toLowerCase()).filter(Boolean))
                : null;
              const explicitFindingIds = Array.isArray(args.findingIds)
                ? new Set(args.findingIds.map((v) => String(v).trim()).filter(Boolean))
                : null;
              const includeFacts = args.includeFacts !== false;

              const [allFindings, allFacts, allEdges, fileRows] = await Promise.all([
                db
                  .select()
                  .from(findings)
                  .where(eq(findings.project_id, targetProject.id))
                  .orderBy(desc(findings.updated_at))
                  .limit(500),
                includeFacts
                  ? db
                      .select()
                      .from(projectFacts)
                      .where(
                        and(
                          eq(projectFacts.project_id, targetProject.id),
                          eq(projectFacts.status, 'active'),
                        ),
                      )
                      .orderBy(desc(projectFacts.updated_at))
                      .limit(300)
                  : Promise.resolve([]),
                includeFacts
                  ? db
                      .select()
                      .from(factEdges)
                      .where(eq(factEdges.project_id, targetProject.id))
                      .limit(500)
                  : Promise.resolve([]),
                db
                  .select()
                  .from(projectFiles)
                  .where(eq(projectFiles.projectId, targetProject.id))
                  .orderBy(desc(projectFiles.createdAt))
                  .limit(200),
              ]);

              const matchesHost = (text: string) =>
                !targetHostFilter || text.toLowerCase().includes(targetHostFilter);

              const filteredFindings = allFindings.filter((f) => {
                if (explicitFindingIds && !explicitFindingIds.has(f.id)) return false;
                if (severityFilter && !severityFilter.has(String(f.severity).toLowerCase())) {
                  return false;
                }
                if (targetHostFilter && !matchesHost(`${f.target}\n${f.title}\n${f.description}`)) {
                  return false;
                }
                return true;
              });

              const filteredFacts = allFacts.filter((fact) =>
                !targetHostFilter ? true : matchesHost(`${fact.summary}\n${fact.body}`),
              );
              const factKeys = new Set(filteredFacts.map((f) => f.fact_key));
              const filteredEdges = allEdges.filter(
                (edge) => factKeys.has(edge.source_fact_key) && factKeys.has(edge.target_fact_key),
              );

              const severitySummary: Record<string, number> = {
                critical: 0,
                high: 0,
                medium: 0,
                low: 0,
                info: 0,
              };
              for (const f of filteredFindings) {
                const key = String(f.severity).toLowerCase();
                severitySummary[key] = (severitySummary[key] ?? 0) + 1;
              }

              const fullPayload = {
                project: {
                  id: targetProject.id,
                  name: targetProject.name,
                  endpoint: targetProject.endpoint,
                  allowedTargets: targetProject.allowedTargets,
                  remark: targetProject.remark,
                  updatedAt: targetProject.updatedAt.toISOString(),
                },
                severitySummary,
                findingCount: filteredFindings.length,
                factCount: filteredFacts.length,
                findings: filteredFindings.map((f) => ({
                  id: f.id,
                  title: f.title,
                  severity: f.severity,
                  status: f.status,
                  type: f.type,
                  target: f.target,
                  description: f.description,
                  preconditions: f.preconditions ?? '',
                  reproductionSteps: f.reproduction_steps ?? '',
                  evidence: f.evidence ?? '',
                  impact: f.impact ?? '',
                  recommendation: f.recommendation ?? '',
                  retestNotes: f.retest_notes ?? '',
                  updatedAt: f.updated_at.toISOString(),
                })),
                facts: filteredFacts.map((f) => ({
                  id: f.id,
                  factKey: f.fact_key,
                  category: f.category,
                  summary: f.summary,
                  body: f.body,
                  confidence: f.confidence,
                  relatedVulnerabilityId: f.related_vulnerability_id,
                })),
                edges: filteredEdges.map((e) => ({
                  sourceFactKey: e.source_fact_key,
                  targetFactKey: e.target_fact_key,
                  edgeType: e.edge_type,
                  description: e.description ?? '',
                })),
                files: fileRows.map((file) => ({
                  id: file.id,
                  filename: file.filename,
                  contentType: file.contentType,
                  size: file.size,
                  note: file.note,
                  workspacePath: path.posix.join('project-assets', file.filename),
                })),
              };

              const serializedContext = JSON.stringify(fullPayload, null, 2);
              const contextBytes = Buffer.byteLength(serializedContext, 'utf8');
              const contextFilePath = '.tmp/report-context.json';
              const workspace = await sessionWorkspace(config.dataDirectory, conversation.id);
              const contextAbsPath = path.join(workspace, '.tmp', 'report-context.json');
              await mkdir(path.dirname(contextAbsPath), { recursive: true });
              await writeFile(contextAbsPath, serializedContext, { mode: 0o600 });

              const REPORT_CONTEXT_INLINE_LIMIT_BYTES = 24_000;
              const inlineRequested = args.inline === true;
              if (inlineRequested || contextBytes <= REPORT_CONTEXT_INLINE_LIMIT_BYTES) {
                result = {
                  ...fullPayload,
                  contextFilePath,
                  contextBytes,
                  inline: true,
                };
              } else {
                result = {
                  project: fullPayload.project,
                  severitySummary: fullPayload.severitySummary,
                  findingCount: fullPayload.findingCount,
                  factCount: fullPayload.factCount,
                  edgeCount: fullPayload.edges.length,
                  fileCount: fullPayload.files.length,
                  contextFilePath,
                  contextBytes,
                  inline: false,
                  hint: `完整报告原始数据（${contextBytes.toLocaleString()} bytes，含全部漏洞证据、复现步骤与事实正文）已自动落盘至工作区 ${contextFilePath}；请直接使用 read 或 bash/python3 读取该本地 JSON 文件进行去重、统计与报告渲染，切勿反复调用 list_project_findings。`,
                  findings: filteredFindings.map((f) => ({
                    id: f.id,
                    title: f.title,
                    severity: f.severity,
                    status: f.status,
                    type: f.type,
                    target: f.target,
                    evidenceBytes: Buffer.byteLength(f.evidence ?? '', 'utf8'),
                    updatedAt: f.updated_at.toISOString(),
                  })),
                  facts: filteredFacts.map((f) => ({
                    id: f.id,
                    factKey: f.fact_key,
                    category: f.category,
                    summary: f.summary,
                    confidence: f.confidence,
                    relatedVulnerabilityId: f.related_vulnerability_id,
                  })),
                  edges: fullPayload.edges,
                  files: fullPayload.files,
                };
              }
            } else if (action === 'list_project_files') {
              const rows = await db
                .select()
                .from(projectFiles)
                .where(eq(projectFiles.projectId, targetProject.id))
                .orderBy(desc(projectFiles.createdAt))
                .limit(200);
              const isCurrentProject = targetProject.id === project?.id;
              result = {
                projectId: targetProject.id,
                projectName: targetProject.name,
                files: rows.map((row) => ({
                  id: row.id,
                  filename: row.filename,
                  contentType: row.contentType,
                  size: row.size,
                  sha256: row.sha256,
                  createdAt: row.createdAt.toISOString(),
                  ...(isCurrentProject
                    ? { workspacePath: `project-assets/${sanitizeUploadFilename(row.filename)}` }
                    : {}),
                })),
              };
            } else if (action === 'mount_project_files') {
              const requestedIds = Array.isArray(args.fileIds)
                ? args.fileIds.map((v) => String(v).trim()).filter(Boolean)
                : [];
              const rows = await db
                .select()
                .from(projectFiles)
                .where(
                  requestedIds.length > 0
                    ? and(
                        eq(projectFiles.projectId, targetProject.id),
                        inArray(projectFiles.id, requestedIds),
                      )
                    : eq(projectFiles.projectId, targetProject.id),
                )
                .orderBy(desc(projectFiles.createdAt))
                .limit(100);
              const projectDir = await projectFilesDirectory(config.dataDirectory, targetProject.id);
              const workspace = await sessionWorkspace(config.dataDirectory, conversation.id);
              const isCurrentProject = targetProject.id === project?.id;
              const targetSubdir = isCurrentProject
                ? 'project-assets'
                : path.join('project-assets', 'external', targetProject.id);
              const destDir = path.join(workspace, targetSubdir);
              await mkdir(destDir, { recursive: true });
              const usedCounts = new Map<string, number>();
              const mounted: Array<{
                id: string;
                filename: string;
                size: number;
                workspacePath: string;
              }> = [];
              for (const row of rows) {
                const sourcePath = path.join(projectDir, row.id);
                const srcStat = await lstat(sourcePath).catch(() => null);
                if (!srcStat || !srcStat.isFile()) continue;
                const clean = sanitizeUploadFilename(row.filename);
                const seen = usedCounts.get(clean) ?? 0;
                usedCounts.set(clean, seen + 1);
                const parsed = path.parse(clean);
                const targetName = seen === 0 ? clean : `${parsed.name}-${seen + 1}${parsed.ext}`;
                const destination = path.join(destDir, targetName);
                const temporary = path.join(destDir, `.${randomUUID()}.tmp`);
                try {
                  try {
                    await link(sourcePath, temporary);
                  } catch {
                    await copyFile(sourcePath, temporary);
                  }
                  await rename(temporary, destination);
                  mounted.push({
                    id: row.id,
                    filename: row.filename,
                    size: row.size,
                    workspacePath: path.posix.join(
                      targetSubdir.replaceAll('\\', '/'),
                      targetName,
                    ),
                  });
                } finally {
                  await unlink(temporary).catch(() => undefined);
                }
              }
              result = {
                projectId: targetProject.id,
                projectName: targetProject.name,
                mountedCount: mounted.length,
                mounted,
              };
            } else if (action === 'save_project_file') {
              if (!owner.permissions.includes('projects:write')) {
                throw new Error('需要项目写入权限才能保存项目资料');
              }
              const rawSource = String(args.sourcePath ?? '').trim();
              if (!rawSource || rawSource.includes('\0') || path.isAbsolute(rawSource)) {
                throw new Error('sourcePath 必须是当前会话工作区内的相对路径');
              }
              const workspace = await sessionWorkspace(config.dataDirectory, conversation.id);
              const workspaceReal = await realpath(workspace);
              const resolvedSource = path.resolve(workspaceReal, rawSource);
              const sourceReal = await realpath(resolvedSource).catch(() => null);
              if (
                !sourceReal ||
                (sourceReal !== workspaceReal &&
                  !sourceReal.startsWith(`${workspaceReal}${path.sep}`))
              ) {
                throw new Error('只能保存当前会话工作区内的文件到项目资料库');
              }
              const srcStat = await lstat(sourceReal).catch(() => null);
              if (!srcStat || !srcStat.isFile()) {
                throw new Error('目标文件不存在或不是普通文件');
              }
              if (srcStat.size > MAX_ARTIFACT_BYTES) {
                throw new Error(`文件大小超出限制（最大 ${Math.round(MAX_ARTIFACT_BYTES / 1024 / 1024)} MB）`);
              }

              const filename = sanitizeUploadFilename(
                args.filename ? String(args.filename) : path.basename(sourceReal),
              );
              const note = args.note ? String(args.note).trim().slice(0, 500) : '';
              const ext = path.extname(filename).toLowerCase();
              const contentType =
                ext === '.md'
                  ? 'text/markdown'
                  : ext === '.json'
                    ? 'application/json'
                    : ext === '.txt' || ext === '.log'
                      ? 'text/plain'
                      : ext === '.csv'
                        ? 'text/csv'
                        : ext === '.py' || ext === '.js' || ext === '.ts' || ext === '.sh'
                          ? 'text/plain'
                          : 'application/octet-stream';

              const fileId = randomUUID();
              const projectDir = await projectFilesDirectory(config.dataDirectory, targetProject.id);
              const destination = path.join(projectDir, fileId);
              const hash = createHash('sha256');
              let size = 0;
              try {
                await pipeline(
                  createReadStream(sourceReal),
                  new Transform({
                    transform(chunk: Buffer, _encoding, callback) {
                      size += chunk.length;
                      hash.update(chunk);
                      callback(null, chunk);
                    },
                  }),
                  createWriteStream(destination, { flags: 'wx', mode: 0o600 }),
                );
              } catch (err) {
                await unlink(destination).catch(() => undefined);
                throw err;
              }
              const sha256 = hash.digest('hex');
              const [created] = await db
                .insert(projectFiles)
                .values({
                  id: fileId,
                  projectId: targetProject.id,
                  filename,
                  contentType,
                  size,
                  sha256,
                  storageKey: `${targetProject.id}/${fileId}`,
                  note,
                  createdBy: owner.id,
                })
                .returning();
              await recordToolAudit('agent.tool.save_project_file', created.id);
              result = {
                id: created.id,
                projectId: targetProject.id,
                projectName: targetProject.name,
                filename: created.filename,
                contentType: created.contentType,
                size: created.size,
                sha256: created.sha256,
                saved: true,
              };
            } else if (action === 'export_project_report') {
              if (!owner.permissions.includes('reports:export')) {
                throw new Error('需要报告导出权限（reports:export）');
              }
              const format =
                args.format === 'json' || args.format === 'archive' ? args.format : 'markdown';
              const targetHostFilter = String(args.targetHost ?? '').trim().toLowerCase();
              const severityFilter = Array.isArray(args.severities)
                ? new Set(args.severities.map((s) => String(s).trim().toLowerCase()).filter(Boolean))
                : null;
              const explicitFindingIds = Array.isArray(args.findingIds)
                ? new Set(args.findingIds.map((id) => String(id).trim()).filter(Boolean))
                : null;
              const explicitFactIds = Array.isArray(args.factIds)
                ? new Set(args.factIds.map((id) => String(id).trim()).filter(Boolean))
                : null;
              const includeFacts = Boolean(args.includeFacts) || Boolean(explicitFactIds?.size);
              const saveToProjectFiles = Boolean(args.saveToProjectFiles);
              const reportTitle =
                String(args.title ?? '').trim() ||
                (targetHostFilter ? `${targetProject.name} - ${targetHostFilter}` : targetProject.name);

              const [allFacts, allEdges, allRecords] = await Promise.all([
                db.select().from(projectFacts).where(eq(projectFacts.project_id, targetProject.id)),
                db.select().from(factEdges).where(eq(factEdges.project_id, targetProject.id)),
                db.select().from(findings).where(eq(findings.project_id, targetProject.id)),
              ]);

              const matchesHost = (text: string) =>
                !targetHostFilter || text.toLowerCase().includes(targetHostFilter);

              const selectedFindings = allRecords.filter((rec) => {
                if (explicitFindingIds && !explicitFindingIds.has(rec.id)) return false;
                if (severityFilter && !severityFilter.has(String(rec.severity).toLowerCase())) {
                  return false;
                }
                if (targetHostFilter && !matchesHost(`${rec.target ?? ''}\n${rec.title}\n${rec.description}`)) {
                  return false;
                }
                return true;
              });

              const selectedFacts = !includeFacts
                ? []
                : allFacts.filter((fact) => {
                    if (fact.status === 'deprecated') return false;
                    if (explicitFactIds && !explicitFactIds.has(fact.id)) return false;
                    if (targetHostFilter && !matchesHost(`${fact.summary}\n${fact.body}`)) {
                      return false;
                    }
                    return true;
                  });

              const includedFactKeys = new Set(selectedFacts.map((f) => f.fact_key));
              const selectedEdges = allEdges.filter(
                (edge) =>
                  includedFactKeys.has(edge.source_fact_key) &&
                  includedFactKeys.has(edge.target_fact_key),
              );

              const exportedAt = new Date().toISOString();
              const projectTargets = Array.from(
                new Set([
                  ...(targetProject.endpoint ? [targetProject.endpoint] : []),
                  ...(targetProject.allowedTargets ?? []),
                ]),
              );
              const mdSections: string[] = [
                `# ${reportTitle}`,
                `生成时间：${exportedAt}`,
                ...(projectTargets.length ? [`关联目标：${projectTargets.join('、')}`] : []),
                ...(targetHostFilter ? [`筛选站点：${targetHostFilter}`] : []),
                ...(targetProject.remark?.trim()
                  ? [`## 项目说明\n\n${targetProject.remark.trim()}`]
                  : []),
                '## 漏洞发现',
                ...(selectedFindings.length
                  ? selectedFindings.map((rec) =>
                      [
                        `### ${rec.title}`,
                        `- 严重程度：${rec.severity}`,
                        `- 当前状态：${rec.status}`,
                        ...(rec.target ? [`- 影响目标：${rec.target}`] : []),
                        rec.description,
                        ...(rec.reproduction_steps
                          ? [`#### 复现步骤\n\n${rec.reproduction_steps}`]
                          : []),
                        ...(rec.evidence ? [`#### 证据\n\n${rec.evidence}`] : []),
                        ...(rec.recommendation
                          ? [`#### 修复建议\n\n${rec.recommendation}`]
                          : []),
                      ]
                        .filter(Boolean)
                        .join('\n\n'),
                    )
                  : ['_本次导出未包含漏洞记录。_']),
              ];
              if (includeFacts && selectedFacts.length > 0) {
                mdSections.push(
                  '## 项目事实',
                  ...selectedFacts.map(
                    (fact) =>
                      `### ${fact.fact_key} · ${fact.summary}\n\n${fact.body}\n\n可信度：${fact.confidence}`,
                  ),
                );
              }
              const markdown = mdSections.join('\n\n');
              const reportPayload = {
                title: reportTitle,
                exportedAt,
                project: targetProject,
                findings: selectedFindings,
                facts: selectedFacts,
                edges: selectedEdges,
              };

              const ext = format === 'markdown' ? 'md' : format === 'archive' ? 'zip' : 'json';
              const contentType =
                format === 'markdown'
                  ? 'text/markdown; charset=utf-8'
                  : format === 'archive'
                    ? 'application/zip'
                    : 'application/json';
              const safeStem =
                reportTitle.replace(/[\\/:*?"<>|\r\n]+/g, '-').slice(0, 80) || targetProject.id;
              const filename = sanitizeUploadFilename(`${safeStem}.${ext}`);
              const buffer: Buffer =
                format === 'markdown'
                  ? Buffer.from(markdown, 'utf8')
                  : format === 'json'
                    ? Buffer.from(JSON.stringify(reportPayload, null, 2), 'utf8')
                    : Buffer.from(
                        zipSync(
                          {
                            'manifest.json': strToU8(JSON.stringify(reportPayload, null, 2)),
                            'report.md': strToU8(markdown),
                          },
                          { level: 1 },
                        ),
                      );

              // 1. Write to session workspace output/
              const workspace = await sessionWorkspace(config.dataDirectory, conversation.id);
              const outputDir = path.join(workspace, 'output');
              await mkdir(outputDir, { recursive: true });
              const workspaceFile = path.join(outputDir, filename);
              await writeFile(workspaceFile, buffer, { mode: 0o600 });

              // 2. Save as downloadable session artifact
              const artifactStorage = new ArtifactStorage(this.services);
              const artifactId = randomUUID();
              const sha256 = createHash('sha256').update(buffer).digest('hex');
              const tempArtifact = path.join(
                config.dataDirectory,
                'artifacts',
                `${artifactId}.${randomUUID()}.tmp`,
              );
              await mkdir(path.dirname(tempArtifact), { recursive: true });
              await writeFile(tempArtifact, buffer, { mode: 0o600, flag: 'wx' });
              await rename(tempArtifact, artifactStorage.localPath(artifactId));
              await db.insert(artifacts).values({
                id: artifactId,
                conversationId: conversation.id,
                runId: run.id,
                toolCallId: call.id,
                filename,
                contentType,
                size: buffer.length,
                sha256,
                storageKey: artifactId,
                createdBy: owner.id,
              });

              // 3. Optionally also store in project file library
              let projectFileId: string | undefined;
              if (saveToProjectFiles && owner.permissions.includes('projects:write')) {
                const fileId = randomUUID();
                const projectDir = await projectFilesDirectory(
                  config.dataDirectory,
                  targetProject.id,
                );
                await writeFile(path.join(projectDir, fileId), buffer, { mode: 0o600 });
                await db.insert(projectFiles).values({
                  id: fileId,
                  projectId: targetProject.id,
                  filename,
                  contentType,
                  size: buffer.length,
                  sha256,
                  storageKey: `${targetProject.id}/${fileId}`,
                  note: `导出报告：${reportTitle}`,
                  createdBy: owner.id,
                });
                projectFileId = fileId;
              }

              await recordToolAudit('agent.tool.export_project_report', targetProject.id);
              result = {
                projectId: targetProject.id,
                projectName: targetProject.name,
                title: reportTitle,
                format,
                filename,
                workspacePath: path.posix.join('output', filename),
                artifactId,
                downloadUrl: `/api/v1/artifacts/${artifactId}`,
                ...(projectFileId ? { projectFileId } : {}),
                findingCount: selectedFindings.length,
                factCount: selectedFacts.length,
                size: buffer.length,
              };
            } else if (action === 'update_project') {
              throw new Error(
                '项目名称、关联目标/站点地址与备注仅允许由人工在项目管理页面配置，AI 不可修改。新发现的资产或目标请通过 upsert_asset_node / save_project_fact 沉淀到探索链路图谱中。',
              );
            } else if (action === 'list_project_facts') {
              const factId = typeof args.factId === 'string' ? args.factId.trim() : '';
              const factKey = typeof args.factKey === 'string' ? args.factKey.trim() : '';
              const query = String(args.query ?? '').toLowerCase();
              const nodeKindFilter =
                typeof args.nodeKind === 'string' ? args.nodeKind.trim().toLowerCase() : '';
              const limit = Math.min(Math.max(Number(args.limit ?? 50), 1), 200);
              const includeBody = Boolean(factId || factKey) ? true : args.includeBody === true;
              const [rows, edgeRows] = await Promise.all([
                db
                  .select()
                  .from(projectFacts)
                  .where(
                    factId
                      ? and(eq(projectFacts.project_id, targetProject.id), eq(projectFacts.id, factId))
                      : factKey
                        ? and(eq(projectFacts.project_id, targetProject.id), eq(projectFacts.fact_key, factKey))
                        : eq(projectFacts.project_id, targetProject.id),
                  )
                  .orderBy(desc(projectFacts.updated_at))
                  .limit(200),
                db
                  .select()
                  .from(factEdges)
                  .where(eq(factEdges.project_id, targetProject.id))
                  .orderBy(desc(factEdges.created_at))
                  .limit(500),
              ]);
              const facts = rows
                .filter((row) => (args.includeDeprecated || factId || factKey ? true : row.status === 'active'))
                .filter((row) => (!args.graphLayer ? true : row.graph_layer === args.graphLayer))
                .filter((row) =>
                  !nodeKindFilter
                    ? true
                    : String(row.node_kind ?? 'fact').toLowerCase() === nodeKindFilter,
                )
                .filter((row) =>
                  !args.explorationState ? true : row.exploration_state === args.explorationState,
                )
                .filter(
                  (row) =>
                    !query || `${row.summary}\n${row.body}`.toLowerCase().includes(query),
                )
                .slice(0, limit);
              result = {
                facts: facts.map(
                  ({
                    id,
                    fact_key,
                    category,
                    summary,
                    body,
                    confidence,
                    status,
                    graph_layer,
                    node_kind,
                    exploration_state,
                    attributes,
                    pinned,
                    related_vulnerability_id,
                    updated_at,
                  }) => ({
                    id,
                    factKey: fact_key,
                    category,
                    summary,
                    body: includeBody ? body : '',
                    bodyBytes: Buffer.byteLength(body ?? '', 'utf8'),
                    bodyIncluded: includeBody,
                    confidence,
                    status,
                    graphLayer: graph_layer,
                    nodeKind: node_kind ?? 'fact',
                    explorationState: exploration_state,
                    attributes: includeBody
                      ? (attributes ?? {})
                      : Object.fromEntries(
                          Object.entries(attributes ?? {}).map(([k, v]) => {
                            const serialized = typeof v === 'string' ? v : JSON.stringify(v);
                            if (serialized && serialized.length > 400) {
                              return [k, `${serialized.slice(0, 380)}...[已省略 ${serialized.length - 380} 字符]`];
                            }
                            return [k, v];
                          }),
                        ),
                    pinned,
                    relatedVulnerabilityId: related_vulnerability_id,
                    edges: edgeRows
                      .filter(
                        (edge) =>
                          edge.source_fact_key === fact_key ||
                          edge.target_fact_key === fact_key,
                      )
                      .map((edge) => ({
                        id: edge.id,
                        sourceFactKey: edge.source_fact_key,
                        targetFactKey: edge.target_fact_key,
                        edgeType: edge.edge_type,
                        description: edge.description ?? '',
                        direction:
                          edge.source_fact_key === fact_key ? 'outbound' : 'inbound',
                      })),
                    updatedAt: updated_at.toISOString(),
                  }),
                ),
              };
            } else if (action === 'upsert_asset_node') {
              const kind = String(args.kind ?? 'endpoint').trim().toLowerCase();
              const identifier = String(args.identifier ?? '').trim();
              if (!identifier) throw new Error('资产 identifier 不能为空');
              const normalizedKey = String(
                args.assetKey ??
                  `asset:${kind}:${identifier.toLowerCase().replace(/\s+/g, '_')}`,
              )
                .trim()
                .slice(0, 200);
              const summary =
                normalizeFactText(args.summary) || `[${kind.toUpperCase()}] ${identifier}`;
              const body = normalizeFactText(args.body);
              const explorationState = (
                ['unexplored', 'testing', 'confirmed', 'ruled_out', 'blocked'].includes(
                  String(args.explorationState ?? ''),
                )
                  ? String(args.explorationState)
                  : 'unexplored'
              ) as 'unexplored' | 'testing' | 'confirmed' | 'ruled_out' | 'blocked';
              const confidence = args.confidence === 'tentative' ? 'tentative' : 'confirmed';
              const incomingAttrs =
                args.attributes &&
                typeof args.attributes === 'object' &&
                !Array.isArray(args.attributes)
                  ? (args.attributes as Record<string, unknown>)
                  : {};
              const mergedBaseAttrs = { kind, identifier, ...incomingAttrs };

              const [existing] = await db
                .select()
                .from(projectFacts)
                .where(
                  and(
                    eq(projectFacts.project_id, targetProject.id),
                    eq(projectFacts.fact_key, normalizedKey),
                  ),
                )
                .limit(1);

              if (existing) {
                const nextAttrs = {
                  ...(existing.attributes ?? {}),
                  ...mergedBaseAttrs,
                };
                const [updated] = await db
                  .update(projectFacts)
                  .set({
                    summary: args.summary ? summary : existing.summary,
                    body: body
                      ? existing.body && !existing.body.includes(body)
                        ? `${existing.body}\n\n${body}`
                        : body
                      : existing.body,
                    graph_layer: 'asset',
                    exploration_state:
                      args.explorationState !== undefined
                        ? explorationState
                        : existing.exploration_state,
                    confidence:
                      args.confidence !== undefined ? confidence : existing.confidence,
                    attributes: nextAttrs,
                    status: 'active',
                    updated_at: new Date(),
                  })
                  .where(eq(projectFacts.id, existing.id))
                  .returning();
                await recordToolAudit('agent.tool.upsert_asset_node', updated.id);
                result = {
                  id: updated.id,
                  factKey: updated.fact_key,
                  projectId: targetProject.id,
                  saved: false,
                  updated: true,
                };
              } else {
                const id = createHash('sha256')
                  .update(`asset:${targetProject.id}:${normalizedKey}`)
                  .digest('hex');
                const [created] = await db
                  .insert(projectFacts)
                  .values({
                    id,
                    project_id: targetProject.id,
                    fact_key: normalizedKey,
                    category: kind === 'api' || kind === 'endpoint' ? 'target' : 'infra',
                    summary,
                    body,
                    confidence,
                    status: 'active',
                    graph_layer: 'asset',
                    exploration_state: explorationState,
                    attributes: mergedBaseAttrs,
                    source_conversation_id: conversation.id,
                  })
                  .onConflictDoNothing()
                  .returning();
                if (!created) throw new Error('资产节点写入冲突，请重试');
                await recordToolAudit('agent.tool.upsert_asset_node', created.id);
                result = {
                  id: created.id,
                  factKey: created.fact_key,
                  projectId: targetProject.id,
                  saved: true,
                  updated: false,
                };
              }
            } else if (action === 'get_graph_frontier') {
              const limit = Math.min(Math.max(Number(args.limit ?? 25), 1), 100);
              const rows = await db
                .select()
                .from(projectFacts)
                .where(
                  and(
                    eq(projectFacts.project_id, targetProject.id),
                    eq(projectFacts.status, 'active'),
                  ),
                )
                .orderBy(desc(projectFacts.pinned), desc(projectFacts.updated_at))
                .limit(300);

              const assets = rows.filter((r) => r.graph_layer === 'asset');
              const explorations = rows.filter((r) => r.graph_layer !== 'asset');
              const toBrief = (r: (typeof rows)[number]) => ({
                id: r.id,
                factKey: r.fact_key,
                category: r.category,
                nodeKind: r.node_kind ?? 'fact',
                summary: r.summary,
                explorationState: r.exploration_state,
                confidence: r.confidence,
                attributes: r.attributes ?? {},
                updatedAt: r.updated_at.toISOString(),
              });

              const unexploredAssets = assets
                .filter((r) => r.exploration_state === 'unexplored' || r.exploration_state === 'testing')
                .slice(0, limit)
                .map(toBrief);
              const activeHypotheses = explorations
                .filter((r) => ['unexplored', 'testing', 'blocked'].includes(r.exploration_state))
                .slice(0, limit)
                .map(toBrief);
              const ruledOutSummary = rows
                .filter((r) => r.exploration_state === 'ruled_out')
                .slice(0, Math.min(limit, 20))
                .map(toBrief);

              result = {
                projectId: targetProject.id,
                stats: {
                  totalAssets: assets.length,
                  unexploredAssets: assets.filter((r) => r.exploration_state === 'unexplored').length,
                  testingAssets: assets.filter((r) => r.exploration_state === 'testing').length,
                  activeHypotheses: explorations.filter((r) =>
                    ['unexplored', 'testing', 'blocked'].includes(r.exploration_state),
                  ).length,
                  confirmedNodes: rows.filter((r) => r.exploration_state === 'confirmed').length,
                  ruledOutNodes: rows.filter((r) => r.exploration_state === 'ruled_out').length,
                  blockedNodes: rows.filter((r) => r.exploration_state === 'blocked').length,
                  intentCount: explorations.filter((r) => r.node_kind === 'intent').length,
                  activeIntents: explorations.filter(
                    (r) =>
                      r.node_kind === 'intent' &&
                      ['unexplored', 'testing', 'blocked'].includes(r.exploration_state),
                  ).length,
                },
                unexploredAssets,
                activeHypotheses,
                ruledOutSummary,
              };
            } else if (action === 'update_project_fact') {
              const rawFactId = typeof args.factId === 'string' ? args.factId.trim() : '';
              const rawFactKey = typeof args.factKey === 'string' ? args.factKey.trim() : '';
              if (!rawFactId && !rawFactKey) {
                throw new Error('请提供 factId 或 factKey 以定位要更新的事实');
              }
              const [existingFact] = rawFactKey
                ? await db
                    .select()
                    .from(projectFacts)
                    .where(
                      and(
                        eq(projectFacts.project_id, targetProject.id),
                        eq(projectFacts.fact_key, rawFactKey),
                      ),
                    )
                    .limit(1)
                : await db
                    .select()
                    .from(projectFacts)
                    .where(
                      and(
                        eq(projectFacts.project_id, targetProject.id),
                        sql`(${projectFacts.id} = ${rawFactId} OR ${projectFacts.fact_key} = ${rawFactId})`,
                      ),
                    )
                    .limit(1);
              if (!existingFact) throw new Error('事实不存在或已删除');

              const updates: Partial<typeof projectFacts.$inferInsert> = {};
              if (args.summary !== undefined) updates.summary = String(args.summary);
              if (args.body !== undefined) updates.body = String(args.body);
              if (args.category !== undefined) updates.category = String(args.category);
              if (args.confidence !== undefined) updates.confidence = String(args.confidence);
              if (args.status !== undefined) updates.status = String(args.status);
              if (args.graphLayer === 'asset' || args.graphLayer === 'exploration')
                updates.graph_layer = args.graphLayer;
              if (
                args.nodeKind === 'goal' ||
                args.nodeKind === 'intent' ||
                args.nodeKind === 'fact' ||
                args.nodeKind === 'finding'
              ) {
                updates.node_kind = args.nodeKind;
              }
              if (
                ['unexplored', 'testing', 'confirmed', 'ruled_out', 'blocked'].includes(
                  String(args.explorationState ?? ''),
                )
              ) {
                updates.exploration_state = String(args.explorationState) as
                  | 'unexplored'
                  | 'testing'
                  | 'confirmed'
                  | 'ruled_out'
                  | 'blocked';
              }
              if (
                args.attributes &&
                typeof args.attributes === 'object' &&
                !Array.isArray(args.attributes)
              ) {
                updates.attributes = {
                  ...(existingFact.attributes ?? {}),
                  ...(args.attributes as Record<string, unknown>),
                };
              }
              if (args.pinned !== undefined) updates.pinned = Boolean(args.pinned);
              if (args.relatedVulnerabilityId !== undefined) {
                const relatedVulnerabilityId =
                  args.relatedVulnerabilityId === null
                    ? null
                    : String(args.relatedVulnerabilityId).trim() || null;
                if (relatedVulnerabilityId) {
                  const [relatedFinding] = await db
                    .select({ id: findings.id })
                    .from(findings)
                    .where(
                      and(
                        eq(findings.id, relatedVulnerabilityId),
                        eq(findings.project_id, targetProject.id),
                      ),
                    );
                  if (!relatedFinding) throw new Error('关联漏洞不属于当前项目');
                }
                updates.related_vulnerability_id = relatedVulnerabilityId;
              }
              if (Object.keys(updates).length === 0)
                throw new Error('至少提供一个需要更新的事实字段');
              updates.updated_at = new Date();
              const [record] = await db
                .update(projectFacts)
                .set(updates)
                .where(
                  and(
                    eq(projectFacts.id, existingFact.id),
                    eq(projectFacts.project_id, targetProject.id),
                  ),
                )
                .returning();
              if (!record) throw new Error('事实不存在或已删除');
              await recordToolAudit('agent.tool.update_project_fact', record.id);
              result = {
                id: record.id,
                factKey: record.fact_key,
                projectId: targetProject.id,
                updated: true,
              };
            } else if (action === 'delete_project_fact') {
              const rawFactId = typeof args.factId === 'string' ? args.factId.trim() : '';
              const rawFactKey = typeof args.factKey === 'string' ? args.factKey.trim() : '';
              if (!rawFactId && !rawFactKey) {
                throw new Error('请提供 factId 或 factKey 以定位要删除的事实');
              }
              const removed = await db.transaction(async (transaction) => {
                const [record] = await transaction
                  .delete(projectFacts)
                  .where(
                    rawFactKey
                      ? and(
                          eq(projectFacts.fact_key, rawFactKey),
                          eq(projectFacts.project_id, targetProject.id),
                        )
                      : and(
                          eq(projectFacts.project_id, targetProject.id),
                          sql`(${projectFacts.id} = ${rawFactId} OR ${projectFacts.fact_key} = ${rawFactId})`,
                        ),
                  )
                  .returning({ id: projectFacts.id, factKey: projectFacts.fact_key });
                if (!record) throw new Error('事实不存在或已删除');
                await transaction
                  .delete(factEdges)
                  .where(
                    and(
                      eq(factEdges.project_id, targetProject.id),
                      sql`(${factEdges.source_fact_key} = ${record.factKey} OR ${factEdges.target_fact_key} = ${record.factKey})`,
                    ),
                  );
                return record;
              });
              await recordToolAudit('agent.tool.delete_project_fact', removed.id);
              result = {
                id: removed.id,
                factKey: removed.factKey,
                projectId: targetProject.id,
                deleted: true,
              };
            } else if (
              [
                'list_project_fact_edges',
                'create_project_fact_edge',
                'update_project_fact_edge',
                'delete_project_fact_edge',
              ].includes(action)
            ) {
              const [factRows, edgeRows] = await Promise.all([
                db
                  .select()
                  .from(projectFacts)
                  .where(eq(projectFacts.project_id, targetProject.id))
                  .limit(500),
                db
                  .select()
                  .from(factEdges)
                  .where(eq(factEdges.project_id, targetProject.id))
                  .orderBy(desc(factEdges.created_at))
                  .limit(500),
              ]);
              const factByKey = new Map(factRows.map((fact) => [fact.fact_key, fact]));
              const factById = new Map(factRows.map((fact) => [fact.id, fact]));
              const publicEdge = (edge: typeof factEdges.$inferSelect) => ({
                id: edge.id,
                projectId: edge.project_id,
                sourceFactKey: edge.source_fact_key,
                sourceFactSummary: factByKey.get(edge.source_fact_key)?.summary ?? '',
                targetFactKey: edge.target_fact_key,
                targetFactSummary: factByKey.get(edge.target_fact_key)?.summary ?? '',
                edgeType: edge.edge_type,
                description: edge.description ?? '',
                createdAt: edge.created_at.toISOString(),
              });

              if (action === 'list_project_fact_edges') {
                const factId = args.factId ? String(args.factId) : undefined;
                const factKey = args.factKey
                  ? String(args.factKey)
                  : factId
                    ? factById.get(factId)?.fact_key
                    : undefined;
                if (factId && !factById.has(factId)) throw new Error('事实不存在或已删除');
                if (args.factKey && !factByKey.has(String(args.factKey)))
                  throw new Error('事实不存在或已删除');
                const query = String(args.query ?? '').toLowerCase();
                const limit = Math.min(Math.max(Number(args.limit ?? 100), 1), 200);
                result = {
                  edges: edgeRows
                    .filter(
                      (edge) =>
                        !factKey ||
                        edge.source_fact_key === factKey ||
                        edge.target_fact_key === factKey,
                    )
                    .filter((edge) => {
                      if (!query) return true;
                      const source = factByKey.get(edge.source_fact_key);
                      const target = factByKey.get(edge.target_fact_key);
                      return [
                        edge.source_fact_key,
                        edge.target_fact_key,
                        edge.edge_type,
                        edge.description ?? '',
                        source?.summary ?? '',
                        target?.summary ?? '',
                      ]
                        .join('\n')
                        .toLowerCase()
                        .includes(query);
                    })
                    .slice(0, limit)
                    .map(publicEdge),
                };
              } else if (action === 'create_project_fact_edge') {
                const resolveEndpointFact = (rawKey: unknown, rawId: unknown) => {
                  const keyCandidate = typeof rawKey === 'string' ? rawKey.trim() : '';
                  const idCandidate = typeof rawId === 'string' ? rawId.trim() : '';
                  if (keyCandidate) {
                    const hit = factByKey.get(keyCandidate) ?? factById.get(keyCandidate);
                    return { fact: hit, raw: keyCandidate };
                  }
                  if (idCandidate) {
                    const hit = factById.get(idCandidate) ?? factByKey.get(idCandidate);
                    return { fact: hit, raw: idCandidate };
                  }
                  return { fact: undefined, raw: '' };
                };
                const sourceResolved = resolveEndpointFact(args.sourceFactKey, args.sourceFactId);
                const targetResolved = resolveEndpointFact(args.targetFactKey, args.targetFactId);
                if (!sourceResolved.raw || !targetResolved.raw) {
                  throw new Error(
                    '请提供起点（sourceFactKey 或 sourceFactId）与终点（targetFactKey 或 targetFactId）',
                  );
                }
                const missingKeys: string[] = [];
                if (!sourceResolved.fact) missingKeys.push(`source="${sourceResolved.raw}"`);
                if (!targetResolved.fact) missingKeys.push(`target="${targetResolved.raw}"`);
                if (missingKeys.length > 0) {
                  const recentKeys = factRows
                    .slice(0, 5)
                    .map((f) => `${f.fact_key}(${f.node_kind || 'fact'})`)
                    .join(', ');
                  throw new Error(
                    `关系两端的事实必须属于当前项目，缺失节点：${missingKeys.join('、')}${recentKeys ? `。当前项目可用节点示例：${recentKeys}` : ''}`,
                  );
                }
                const sourceFactKey = sourceResolved.fact!.fact_key;
                const targetFactKey = targetResolved.fact!.fact_key;
                if (sourceFactKey === targetFactKey) throw new Error('事实不能与自身建立关系');
                const existing = edgeRows.find(
                  (edge) =>
                    edge.source_fact_key === sourceFactKey &&
                    edge.target_fact_key === targetFactKey &&
                    edge.edge_type === String(args.edgeType),
                );
                if (existing) {
                  result = { ...publicEdge(existing), saved: false };
                } else {
                  const id = createHash('sha256')
                    .update(
                      `fact-edge:${targetProject.id}:${sourceFactKey}:${targetFactKey}:${String(args.edgeType)}`,
                    )
                    .digest('hex');
                  const [record] = await db
                    .insert(factEdges)
                    .values({
                      id,
                      project_id: targetProject.id,
                      source_fact_key: sourceFactKey,
                      target_fact_key: targetFactKey,
                      edge_type: String(args.edgeType),
                      description: String(args.description ?? ''),
                    })
                    .onConflictDoNothing()
                    .returning();
                  const savedEdge =
                    record ??
                    (
                      await db
                        .select()
                        .from(factEdges)
                        .where(and(eq(factEdges.id, id), eq(factEdges.project_id, targetProject.id)))
                    )[0];
                  if (!savedEdge) throw new Error('事实关系保存失败');
                  if (record) await recordToolAudit('agent.tool.create_project_fact_edge', record.id);
                  result = { ...publicEdge(savedEdge), saved: Boolean(record) };
                }
              } else if (action === 'update_project_fact_edge') {
                if (args.edgeType === undefined && args.description === undefined)
                  throw new Error('至少提供一个需要更新的事实关系字段');
                const [record] = await db
                  .update(factEdges)
                  .set({
                    ...(args.edgeType !== undefined
                      ? { edge_type: String(args.edgeType) }
                      : {}),
                    ...(args.description !== undefined
                      ? { description: String(args.description) }
                      : {}),
                  })
                  .where(
                    and(
                      eq(factEdges.id, String(args.edgeId)),
                      eq(factEdges.project_id, targetProject.id),
                    ),
                  )
                  .returning();
                if (!record) throw new Error('事实关系不存在或已删除');
                await recordToolAudit('agent.tool.update_project_fact_edge', record.id);
                result = { ...publicEdge(record), updated: true };
              } else {
                const [removed] = await db
                  .delete(factEdges)
                  .where(
                    and(
                      eq(factEdges.id, String(args.edgeId)),
                      eq(factEdges.project_id, targetProject.id),
                    ),
                  )
                  .returning();
                if (!removed) throw new Error('事实关系不存在或已删除');
                await recordToolAudit('agent.tool.delete_project_fact_edge', removed.id);
                result = { ...publicEdge(removed), deleted: true };
              }
            } else if (action === 'list_project_findings') {
              const findingId = typeof args.findingId === 'string' ? args.findingId.trim() : '';
              const requestedFields = Array.isArray(args.fields)
                ? Array.from(
                    new Set(
                      args.fields.map((f) => String(f ?? '').trim()).filter(Boolean),
                    ),
                  )
                : null;
              const detailFieldRequested = Boolean(
                requestedFields?.some((f) =>
                  ['evidence', 'recommendation', 'reproductionSteps'].includes(f),
                ),
              );
              const includeDetails = findingId
                ? true
                : args.includeDetails === true || detailFieldRequested;
              const query = String(args.query ?? '').toLowerCase();
              const limit = Math.min(Math.max(Number(args.limit ?? 50), 1), 200);
              const rows = await db
                .select()
                .from(findings)
                .where(
                  findingId
                    ? and(eq(findings.project_id, targetProject.id), eq(findings.id, findingId))
                    : eq(findings.project_id, targetProject.id),
                )
                .orderBy(desc(findings.updated_at))
                .limit(200);
              result = {
                findings: rows
                  .filter((row) => !args.status || row.status === String(args.status))
                  .filter(
                    (row) =>
                      !query ||
                      `${row.title}\n${row.description}\n${row.evidence ?? ''}`
                        .toLowerCase()
                        .includes(query),
                  )
                  .slice(0, limit)
                  .map((row) => {
                    const evidenceBytes = Buffer.byteLength(row.evidence ?? '', 'utf8');
                    const fullItem: Record<string, unknown> = !includeDetails
                      ? {
                          id: row.id,
                          projectId: row.project_id,
                          title: row.title,
                          description:
                            String(row.description ?? '').length > 240
                              ? `${String(row.description ?? '').slice(0, 240)}...`
                              : String(row.description ?? ''),
                          severity: row.severity,
                          status: row.status,
                          target: row.target,
                          evidenceBytes,
                          detailsIncluded: false,
                          updatedAt: row.updated_at.toISOString(),
                        }
                      : {
                          id: row.id,
                          projectId: row.project_id,
                          title: row.title,
                          description: row.description,
                          severity: row.severity,
                          status: row.status,
                          target: row.target,
                          evidence: row.evidence,
                          recommendation: row.recommendation,
                          reproductionSteps: row.reproduction_steps,
                          evidenceBytes,
                          detailsIncluded: true,
                          updatedAt: row.updated_at.toISOString(),
                        };
                    if (!requestedFields || requestedFields.length === 0) {
                      return fullItem;
                    }
                    const projected: Record<string, unknown> = { id: row.id };
                    for (const field of requestedFields) {
                      if (field in fullItem) projected[field] = fullItem[field];
                    }
                    return projected;
                  }),
              };
            } else if (action === 'update_finding') {
              const MAX_FINDING_EVIDENCE_CHARS = 12000;
              const evidenceFiles = Array.isArray(args.evidenceFiles)
                ? args.evidenceFiles.map((f) => String(f ?? '').trim()).filter(Boolean).slice(0, 10)
                : [];
              let nextEvidence: string | undefined;
              let evidenceTruncated = false;
              if (args.evidence !== undefined) {
                nextEvidence = String(args.evidence);
                if (nextEvidence.length > MAX_FINDING_EVIDENCE_CHARS) {
                  evidenceTruncated = true;
                  const omitted = nextEvidence.length - MAX_FINDING_EVIDENCE_CHARS;
                  nextEvidence = `${nextEvidence.slice(0, MAX_FINDING_EVIDENCE_CHARS)}\n\n...[证据正文超出 ${MAX_FINDING_EVIDENCE_CHARS} 字符上限，已截断省略 ${omitted} 字符；完整原始报文请通过 evidenceFiles 归档。]`;
                }
                if (evidenceFiles.length > 0) {
                  nextEvidence = `${nextEvidence.trimEnd()}\n\n【关联原始证据文件】\n${evidenceFiles.map((f) => `- ${f}`).join('\n')}`;
                }
              } else if (evidenceFiles.length > 0) {
                const [existingFinding] = await db
                  .select({ evidence: findings.evidence })
                  .from(findings)
                  .where(
                    and(
                      eq(findings.id, String(args.findingId)),
                      eq(findings.project_id, targetProject.id),
                    ),
                  )
                  .limit(1);
                if (!existingFinding) throw new Error('漏洞不存在或已删除');
                const baseEvidence = String(existingFinding.evidence ?? '').trimEnd();
                const filesBlock = evidenceFiles.map((f) => `- ${f}`).join('\n');
                nextEvidence = baseEvidence
                  ? `${baseEvidence}\n\n【关联原始证据文件】\n${filesBlock}`
                  : `【关联原始证据文件】\n${filesBlock}`;
              }
              const [record] = await db
                .update(findings)
                .set({
                  ...(args.title !== undefined ? { title: String(args.title) } : {}),
                  ...(args.description !== undefined ? { description: String(args.description) } : {}),
                  ...(args.severity !== undefined ? { severity: String(args.severity) } : {}),
                  ...(args.status !== undefined ? { status: String(args.status) } : {}),
                  ...(args.target !== undefined ? { target: String(args.target) } : {}),
                  ...(nextEvidence !== undefined ? { evidence: nextEvidence } : {}),
                  ...(args.recommendation !== undefined ? { recommendation: String(args.recommendation) } : {}),
                  ...(args.reproduction_steps !== undefined ? { reproduction_steps: String(args.reproduction_steps) } : {}),
                  updated_at: new Date(),
                })
                .where(and(eq(findings.id, String(args.findingId)), eq(findings.project_id, targetProject.id)))
                .returning();
              if (!record) throw new Error('漏洞不存在或已删除');
              await recordToolAudit('agent.tool.update_finding', record.id);
              result = {
                id: record.id,
                findingId: record.id,
                projectId: targetProject.id,
                updated: true,
                ...(evidenceTruncated ? { evidenceTruncated: true } : {}),
                ...(evidenceFiles.length > 0 ? { archivedEvidenceFiles: evidenceFiles } : {}),
              };
            } else {
              const removed = await db.transaction(async (transaction) => {
                const [record] = await transaction
                  .delete(findings)
                  .where(
                    and(
                      eq(findings.id, String(args.findingId)),
                      eq(findings.project_id, targetProject.id),
                    ),
                  )
                  .returning({ id: findings.id });
                if (!record) throw new Error('漏洞不存在或已删除');
                await transaction
                  .update(projectFacts)
                  .set({ related_vulnerability_id: null })
                  .where(
                    and(
                      eq(projectFacts.project_id, targetProject.id),
                      eq(projectFacts.related_vulnerability_id, record.id),
                    ),
                  );
                return record;
              });
              await recordToolAudit('agent.tool.delete_finding', removed.id);
              result = { id: removed.id, projectId: targetProject.id, deleted: true };
            }
          }
        } else {
          let command: string[] | undefined;
          if (tool.executor === 'python')
            command = ['python3', '-c', String(invocation.arguments.code)];
          else if (tool.executor === 'nmap')
            command = [
              'nmap',
              '-sT',
              '-Pn',
              '-n',
              '-p',
              String(invocation.arguments.ports ?? '80,443'),
              resolved!.addresses[0].address,
            ];
          else if (tool.executor === 'nuclei')
            command = [
              'nuclei',
              '-u',
              resolved!.url.href,
              '-t',
              process.env.NUCLEI_TEMPLATES_DIR?.trim() ||
                path.join(config.dataDirectory, '..', 'infra', 'nuclei', 'templates'),
              '-jsonl',
              '-silent',
              '-disable-update-check',
              '-no-interactsh',
              '-rl',
              '5',
              ...(Array.isArray(invocation.arguments.tags) && invocation.arguments.tags.length
                ? ['-tags', (invocation.arguments.tags as string[]).join(',')]
                : []),
            ];
          else if (tool.adapter === 'cli' && tool.command.length)
            command = tool.command.map((value) =>
              value.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key) =>
                String(invocation.arguments[key] ?? ''),
              ),
            );
          else throw new Error('工具执行器尚未配置');
          const jobInput = {
            id: call.id,
            runId: run.id,
            sessionId: run.conversationId,
            command,
            timeoutSec: tool.timeoutSec,

            ...(resolved
              ? { targetIp: resolved.addresses[0].address, targetHostname: resolved.hostname }
              : {}),
          };
          let job = await internalFetch<{
            status: string;
            result?: { native?: unknown; output?: string; exitCode?: number };
            error: string | null;
          }>(config.RUNTIME_URL, '/internal/jobs', config.INTERNAL_SERVICE_TOKEN, jobInput, signal);
          while (job.status === 'running') {
            const [currentRun] = await db
              .select({ status: runs.status })
              .from(runs)
              .where(eq(runs.id, run.id));
            if (
              signal.aborted ||
              currentRun.status === 'cancelling' ||
              currentRun.status === 'cancelled'
            ) {
              await internalFetch(
                config.RUNTIME_URL,
                `/internal/jobs/${encodeURIComponent(call.id)}/cancel`,
                config.INTERNAL_SERVICE_TOKEN,
                {},
              );
              throw new Error('工具执行已取消');
            }
            await delay(500, undefined, { signal });
            job = await internalFetch(
              config.RUNTIME_URL,
              `/internal/jobs/${encodeURIComponent(call.id)}`,
              config.INTERNAL_SERVICE_TOKEN,
              undefined,
              signal,
            );
          }
          if (job.status === 'interrupted') throw new Error('宿主机调用中断，结果需要人工核对');
          if (job.status !== 'success' && !job.result?.native) throw new Error(job.error ?? '宿主机执行失败');
          result = job.result ?? {};
        }
        const artifactId = createHash('sha256').update(`tool-evidence:${call.id}`).digest('hex');
        const [existingArtifact] = await db
          .select({ id: artifacts.id })
          .from(artifacts)
          .where(eq(artifacts.id, artifactId));
        if (!existingArtifact) {
          const content = Buffer.from(
            JSON.stringify(
              {
                runId: run.id,
                toolCallId: call.id,
                tool: invocation.name,
                arguments: redact(invocation.arguments),
              ...(invocation.worker ? { worker: invocation.worker } : {}),
                result,
                invokedAt: call.createdAt.toISOString(),
              },
              null,
              2,
            ),
          );
          const storage = new ArtifactStorage(this.services);
          const temporary = path.join(
            config.dataDirectory,
            'artifacts',
            `${artifactId}.${crypto.randomUUID()}.tmp`,
          );
          await mkdir(path.dirname(temporary), { recursive: true });
          try {
            await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
            await rename(temporary, storage.localPath(artifactId));
            await db
              .insert(artifacts)
              .values({
                id: artifactId,
                conversationId: conversation.id,
                filename: `${invocation.name}-${call.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80)}.json`,
                contentType: 'application/json',
                size: content.length,
                sha256: createHash('sha256').update(content).digest('hex'),
                storageKey: artifactId,
                runId: run.id,
                toolCallId: call.id,
                createdBy: run.createdBy,
              })
              .onConflictDoNothing();
          } finally {
            await unlink(temporary).catch(() => undefined);
          }
        }
        const native = (result as { native?: { structuredOutput?: unknown; isError?: boolean } }).native;
        if (!native?.isError) assertToolOutput(tool, native ? native.structuredOutput : result);
        await db
          .update(toolCalls)
          .set({
            status: (result as { native?: { isError?: boolean } }).native?.isError ? 'failed' : 'success',
            result: JSON.parse(JSON.stringify(result)),
            updatedAt: new Date(),
          })
          .where(and(eq(toolCalls.id, call.id), eq(toolCalls.status, 'running')));
        const agentSnapshot = run.snapshot.agent as { id?: string } | undefined;
        recordCapabilityUsage(db, {
          kind: tool.adapter === 'mcp' ? 'mcp' : 'tool',
          capabilityKey:
            tool.adapter === 'mcp' && tool.serverId
              ? `${tool.serverId}:${invocation.name}`
              : invocation.name,
          agentId: agentSnapshot?.id ?? null,
          projectId: project?.id ?? null,
          conversationId: conversation.id,
        });
      } catch (error) {
        const [latestRun] = await db
          .select({ status: runs.status })
          .from(runs)
          .where(eq(runs.id, run.id));
        if (latestRun && ['cancelling', 'cancelled'].includes(latestRun.status)) {
          if (['python', 'nmap', 'nuclei'].includes(tool.executor) || tool.adapter === 'cli')
            await internalFetch(
              config.RUNTIME_URL,
              `/internal/jobs/${encodeURIComponent(call.id)}/cancel`,
              config.INTERNAL_SERVICE_TOKEN,
              {},
            );
          await db
            .update(toolCalls)
            .set({ status: 'cancelled', error: '工具执行已取消', updatedAt: new Date() })
            .where(and(eq(toolCalls.id, call.id), eq(toolCalls.status, 'running')));
          return;
        }
        if (signal.aborted) return;
        // Runtime retains the host job result when an API request disconnects.
        const safeMessages = [
          '技能不存在或已停用',
          '目标超出项目允许的测试范围',
          'HTTP 请求超时',
          '工具执行已取消',
          'JWT 格式无效',
          '需要项目和发现维护权限',
          '工具执行超时',
          '宿主机调用中断，结果需要人工核对',
        ];
        const rawErrMsg = error instanceof Error ? error.message.trim() : '';
        const hasSystemCode =
          Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code);
        const looksInternal =
          /\b(SELECT|INSERT|UPDATE|DELETE|FROM|WHERE|CREATE TABLE|ALTER TABLE)\b|postgres:\/\/|postgresql:\/\/|password=|secret|node_modules|\bat\s+\S+:\d+/i.test(
            rawErrMsg,
          );
        const isSafeBusinessError =
          Boolean(rawErrMsg) &&
          rawErrMsg.length <= 400 &&
          !hasSystemCode &&
          !looksInternal &&
          (safeMessages.includes(rawErrMsg) ||
            rawErrMsg.startsWith('未安装依赖程序：') ||
            /[\u4e00-\u9fff]/.test(rawErrMsg));
        const message = isSafeBusinessError
          ? rawErrMsg
          : '工具执行失败，请检查服务、参数或沙箱状态';
        await db
          .update(toolCalls)
          .set({ status: message.includes('结果需要人工核对') ? 'interrupted' : 'failed', error: message, updatedAt: new Date() })
          .where(and(eq(toolCalls.id, call.id), eq(toolCalls.status, 'running')));
      }
    })().finally(() => this.executions.delete(call.id));
    this.executions.set(call.id, promise);
    await promise;
    const [completed] = await db.select().from(toolCalls).where(eq(toolCalls.id, call.id));
    return {
      status: completed.status,
      result: completed.result,
      error: completed.error ?? undefined,
    };
  }

}
