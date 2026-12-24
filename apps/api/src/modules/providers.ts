import type { FastifyInstance } from 'fastify';
import { eq, sql } from 'drizzle-orm';
import {
  customHeaderSchema,
  idParamsSchema,
  modelSchema,
  providerInputSchema,
  type ProviderRecord,
} from '@sentinelforge/contracts';
import { auditLogs, providers } from '@sentinelforge/database/schema';
import { decryptSecret, encryptSecret } from '@sentinelforge/shared/crypto';
import { z } from 'zod';
import { requirePermission, HttpError, type Services } from '../context.js';
import { audit } from '../access.js';

type Provider = typeof providers.$inferSelect;
export function publicProvider(record: Provider): ProviderRecord {
  const {
    encryptedKey,
    createdAt: _created,
    updatedAt: _updated,
    models,
    ...data
  } = record;
  return {
    ...data,
    protocol: record.protocol as ProviderRecord['protocol'],
    models: models.map((model) => ({
      id: model.id,
      alias: model.alias,
      tokens: model.tokens,
      isDefault: model.isDefault,
      enabled: model.enabled !== false,
      desc: model.desc,
      reasoningMode: model.reasoningMode ?? 'auto',
      thinkingFormat: model.thinkingFormat ?? 'auto',
    })),
    customHeaders: record.customHeaders ?? [],
    hasKey: Boolean(encryptedKey),
    keyMasked: encryptedKey ? '••••••••' : '',
    lastCheckedAt: record.lastCheckedAt?.toISOString() ?? null,
  };
}

const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
]);

function isOpenCodeHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'opencode.ai' || host.endsWith('.opencode.ai');
  } catch {
    return false;
  }
}

export function applyProviderRequestHeaders(
  headers: Record<string, string>,
  baseUrl: string,
  customHeaders: Array<{ name: string; value: string }> | undefined,
  sessionId: string,
) {
  if (
    isOpenCodeHost(baseUrl) &&
    !Object.keys(headers).some((k) => k.toLowerCase() === 'x-opencode-session')
  ) {
    headers['x-opencode-session'] = sessionId;
  }
  for (const item of customHeaders ?? []) {
    const name = item.name.trim();
    if (!name || FORBIDDEN_CUSTOM_HEADERS.has(name.toLowerCase())) continue;
    headers[name] = item.value.replace(/\{\{\s*sessionId\s*\}\}/g, sessionId);
  }
}

function endpoint(record: Provider, resource: string): URL {
  const base = new URL(record.baseUrl);
  if (base.username || base.password || base.search || base.hash) {
    throw new HttpError(400, 'INVALID_URL', 'API 地址不能包含账号、查询参数或片段');
  }
  base.pathname = `${base.pathname.replace(/\/$/, '')}/${resource}`;
  return base;
}

export async function providerRequest(
  record: Provider,
  key: string,
  operation: 'models' | 'test',
  timeoutMs = 20000,
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let url: URL;
  let body: Record<string, unknown> | undefined;
  const model =
    record.models.find((item) => item.isDefault && item.enabled !== false) ??
    record.models.find((item) => item.enabled !== false) ??
    record.models.find((item) => item.isDefault) ??
    record.models[0];
  if (record.protocol === 'anthropic') {
    headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
    url = endpoint(record, operation === 'models' ? 'models' : 'messages');
    if (operation === 'test')
      body = {
        model: model?.id,
        max_tokens: 8,
        messages: [{ role: 'user', content: 'Reply OK.' }],
      };
  } else if (record.protocol === 'azure') {
    headers['api-key'] = key;
    if (operation === 'models')
      throw new HttpError(422, 'MANUAL_MODELS_REQUIRED', 'Azure 请手动填写部署名称作为模型 ID');
    url = endpoint(
      record,
      `openai/deployments/${encodeURIComponent(model?.id ?? '')}/chat/completions`,
    );
    url.searchParams.set('api-version', record.apiVersion);
    body = { max_tokens: 8, messages: [{ role: 'user', content: 'Reply OK.' }] };
  } else {
    headers.Authorization = `Bearer ${key}`;
    url = endpoint(record, operation === 'models' ? 'models' : 'chat/completions');
    if (operation === 'test')
      body = {
        model: model?.id,
        max_tokens: 8,
        messages: [{ role: 'user', content: 'Reply OK.' }],
      };
  }
  if (operation === 'test' && !model)
    throw new HttpError(422, 'MODEL_REQUIRED', '请先添加模型并保存配置');
  applyProviderRequestHeaders(
    headers,
    record.baseUrl,
    record.customHeaders,
    `sentinelforge-probe-${record.id}`,
  );
  let response: Response;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
  } catch {
    throw new HttpError(
      502,
      'PROVIDER_UNREACHABLE',
      '服务商连接失败或请求超时，请检查 API 地址和网络',
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(
      502,
      'PROVIDER_REJECTED',
      `服务商返回 HTTP ${response.status}，请检查地址、密钥和模型权限`,
    );
  }
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    throw new HttpError(502, 'PROVIDER_INVALID_RESPONSE', '服务商返回了无法解析的 JSON');
  }
}

export function sanitizeGeneratedTitle(raw: string): string | null {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, ' ').trim();
  const firstLine = withoutThink
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;
  const cleaned = firstLine
    .replace(/^(?:标题|会话标题|Title)\s*[:：]\s*/i, '')
    .replace(/^[#*`"'「」『』《》【】\s]+/, '')
    .replace(/[*`"'「」『』《》【】。！？.!?,，；;:\s]+$/, '')
    .trim();
  if (cleaned.length < 2) return null;
  return cleaned.slice(0, 28);
}

export async function generateConversationTitle(
  record: Provider,
  key: string,
  modelId: string,
  input: {
    userMessage: string;
    assistantReply?: string;
    projectName?: string | null;
    sessionId?: string;
  },
  timeoutMs = 15000,
): Promise<string | null> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let url: URL;
  const userSnippet = input.userMessage.trim().slice(0, 500);
  const replySnippet = (input.assistantReply || '').trim().slice(0, 300);
  const systemPrompt =
    '你是会话标题提炼助手。请根据用户的首轮提问意图，生成一个简洁、准确的中文对话标题（6到18个字）。直接输出标题本身，不要包含引号、书名号、标点结尾、Markdown 符号或“标题：”等任何前缀。';
  const userPrompt = [
    input.projectName ? `所属项目：${input.projectName}` : '',
    `用户首轮提问：\n${userSnippet}`,
    replySnippet ? `助手回复摘要：\n${replySnippet}` : '',
    '请直接输出精炼的会话标题：',
  ]
    .filter(Boolean)
    .join('\n\n');

  let body: Record<string, unknown>;
  if (record.protocol === 'anthropic') {
    headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
    url = endpoint(record, 'messages');
    body = {
      model: modelId,
      max_tokens: 512,
      temperature: 0.2,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    };
  } else if (record.protocol === 'azure') {
    headers['api-key'] = key;
    url = endpoint(
      record,
      `openai/deployments/${encodeURIComponent(modelId)}/chat/completions`,
    );
    url.searchParams.set('api-version', record.apiVersion);
    body = {
      max_tokens: 512,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
  } else {
    headers.Authorization = `Bearer ${key}`;
    url = endpoint(record, 'chat/completions');
    body = {
      model: modelId,
      max_tokens: 512,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
  }

  applyProviderRequestHeaders(
    headers,
    record.baseUrl,
    record.customHeaders,
    input.sessionId || `sentinelforge-title-${record.id}`,
  );

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const payload = (await response.json()) as Record<string, unknown>;
    let text = '';
    if (record.protocol === 'anthropic') {
      const blocks = Array.isArray(payload.content) ? payload.content : [];
      const firstText = blocks.find(
        (b): b is { type?: string; text?: string } =>
          Boolean(b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string'),
      );
      text = firstText?.text || '';
    } else {
      const choices = Array.isArray(payload.choices) ? payload.choices : [];
      const first = choices[0] as { message?: { content?: unknown } } | undefined;
      if (typeof first?.message?.content === 'string') {
        text = first.message.content;
      }
    }
    return sanitizeGeneratedTitle(text);
  } catch {
    return null;
  }
}

export async function providerRoutes(app: FastifyInstance, { db, config }: Services) {
  async function getProvider(id: string) {
    const [record] = await db.select().from(providers).where(eq(providers.id, id));
    if (!record) throw new HttpError(404, 'NOT_FOUND', '服务商不存在');
    return record;
  }
  app.get('/api/v1/providers', { schema: { tags: ['Providers'] } }, async (request) => {
    requirePermission(request, 'projects:read');
    return {
      data: (await db.select().from(providers).orderBy(providers.createdAt)).map(publicProvider),
    };
  });
  const clientInput = providerInputSchema;
  async function saveProvider(request: import('fastify').FastifyRequest, id?: string) {
    requirePermission(request, 'providers:manage');
    const input = clientInput.parse(request.body);
    const { apiKey, clearKey, ...values } = input;
    const url = new URL(values.baseUrl);
    if (url.username || url.password || url.search || url.hash)
      throw new HttpError(400, 'INVALID_URL', 'API 地址不能包含账号、查询参数或片段');
    return db.transaction(async (transaction) => {
      await transaction.execute(sql`select pg_advisory_xact_lock(73319002)`);
      let previous: Provider | undefined;
      if (id) {
        [previous] = await transaction.select().from(providers).where(eq(providers.id, id));
        if (!previous) throw new HttpError(404, 'NOT_FOUND', '服务商不存在');
      }
      if (input.isDefault) await transaction.update(providers).set({ isDefault: false });
      const key = apiKey
        ? encryptSecret(apiKey, config.ENCRYPTION_KEY)
        : clearKey
          ? null
          : (previous?.encryptedKey ?? null);
      const recordId = id ?? crypto.randomUUID();
      const write = {
        ...values,
        encryptedKey: key,
        updatedAt: new Date(),
        lastCheckedAt: null,
        lastCheckOk: null,
        lastCheckMessage: null,
        latencyMs: null,
      };
      const [record] = id
        ? await transaction.update(providers).set(write).where(eq(providers.id, id)).returning()
        : await transaction
            .insert(providers)
            .values({ ...write, id: recordId })
            .returning();
      await transaction
        .insert(auditLogs)
        .values(audit(request, id ? 'provider.update' : 'provider.create', recordId));
      return publicProvider(record);
    });
  }
  app.post(
    '/api/v1/providers',
    { schema: { tags: ['Providers'], body: clientInput } },
    async (request, reply) => reply.code(201).send(await saveProvider(request)),
  );
  app.put(
    '/api/v1/providers/:id',
    { schema: { tags: ['Providers'], params: idParamsSchema, body: clientInput } },
    async (request) => saveProvider(request, idParamsSchema.parse(request.params).id),
  );
  app.delete(
    '/api/v1/providers/:id',
    { schema: { tags: ['Providers'], params: idParamsSchema } },
    async (request, reply) => {
      requirePermission(request, 'providers:manage');
      const { id } = idParamsSchema.parse(request.params);
      await db.transaction(async (transaction) => {
        const records = await transaction
          .delete(providers)
          .where(eq(providers.id, id))
          .returning({ id: providers.id });
        if (!records.length) throw new HttpError(404, 'NOT_FOUND', '服务商不存在');
        await transaction.insert(auditLogs).values(audit(request, 'provider.delete', id));
      });
      return reply.code(204).send();
    },
  );
  app.post(
    '/api/v1/providers/:id/test',
    {
      config: { rateLimit: { max: 10, timeWindow: 60000 } },
      schema: { tags: ['Providers'], params: idParamsSchema },
    },
    async (request) => {
      requirePermission(request, 'providers:manage');
      const record = await getProvider(idParamsSchema.parse(request.params).id);
      if (!record.encryptedKey)
        throw new HttpError(422, 'API_KEY_REQUIRED', '请先配置 API Key 并保存');
      const started = performance.now();
      let ok = true;
      let message = '模型调用成功';
      try {
        const response = await providerRequest(
          record,
          decryptSecret(record.encryptedKey, config.ENCRYPTION_KEY),
          'test',
        );
        const valid =
          record.protocol === 'anthropic'
            ? Array.isArray(response.content)
            : Array.isArray(response.choices);
        if (!valid)
          throw new HttpError(
            502,
            'PROVIDER_INVALID_RESPONSE',
            '响应缺少模型回答，请检查 API 协议和地址',
          );
      } catch (error) {
        ok = false;
        message = error instanceof HttpError ? error.message : '连接测试失败';
      }
      const latencyMs = Math.round(performance.now() - started);
      await db
        .insert(auditLogs)
        .values(audit(request, ok ? 'provider.test.success' : 'provider.test.failure', record.id));
      return { ok, message, latencyMs, provider: publicProvider(record) };
    },
  );
  app.post(
    '/api/v1/providers/:id/discover-models',
    {
      config: { rateLimit: { max: 10, timeWindow: 60000 } },
      schema: { tags: ['Providers'], params: idParamsSchema },
    },
    async (request) => {
      requirePermission(request, 'providers:manage');
      const record = await getProvider(idParamsSchema.parse(request.params).id);
      if (!record.encryptedKey)
        throw new HttpError(422, 'API_KEY_REQUIRED', '请先配置 API Key 并保存');
      const result = await providerRequest(
        record,
        decryptSecret(record.encryptedKey, config.ENCRYPTION_KEY),
        'models',
      );
      const parsed = z
        .object({ data: z.array(z.object({ id: z.string().min(1) })).max(10000) })
        .safeParse(result);
      if (!parsed.success)
        throw new HttpError(
          502,
          'PROVIDER_INVALID_RESPONSE',
          '服务商未返回有效的模型列表，请手动添加',
        );
      return { data: [...new Set(parsed.data.data.map((model) => model.id))].sort() };
    },
  );

  const previewProbeSchema = z.object({
    providerId: z.string().min(1).optional(),
    protocol: z.enum(['openai', 'anthropic', 'azure']),
    baseUrl: z
      .string()
      .url()
      .max(2048)
      .refine(
        (value) => ['http:', 'https:'].includes(new URL(value).protocol),
        '需要 HTTP 或 HTTPS 地址',
      ),
    apiVersion: z.string().max(100).default('2024-10-21'),
    apiKey: z.string().trim().min(1).max(8192).optional(),
    models: z.array(modelSchema).max(1000).optional(),
    customHeaders: z.array(customHeaderSchema).max(30).optional(),
  });

  async function resolvePreviewContext(body: unknown) {
    const input = previewProbeSchema.parse(body);
    const saved = input.providerId ? await getProvider(input.providerId) : null;
    const key =
      input.apiKey ||
      (saved?.encryptedKey ? decryptSecret(saved.encryptedKey, config.ENCRYPTION_KEY) : '');
    if (!key) throw new HttpError(422, 'API_KEY_REQUIRED', '请先输入 API Key');
    const virtualRecord: Provider = {
      id: saved?.id ?? 'preview',
      name: saved?.name ?? 'preview',
      protocol: input.protocol,
      baseUrl: input.baseUrl,
      apiVersion: input.apiVersion,
      encryptedKey: saved?.encryptedKey ?? null,
      isDefault: saved?.isDefault ?? false,
      enabled: saved?.enabled ?? true,
      models: input.models ?? saved?.models ?? [],
      customHeaders: input.customHeaders ?? saved?.customHeaders ?? [],
      lastCheckedAt: saved?.lastCheckedAt ?? null,
      lastCheckOk: saved?.lastCheckOk ?? null,
      lastCheckMessage: saved?.lastCheckMessage ?? null,
      latencyMs: saved?.latencyMs ?? null,
      createdAt: saved?.createdAt ?? new Date(),
      updatedAt: saved?.updatedAt ?? new Date(),
    };
    return { virtualRecord, key, saved };
  }

  app.post(
    '/api/v1/providers/discover-models',
    {
      config: { rateLimit: { max: 15, timeWindow: 60000 } },
      schema: { tags: ['Providers'], body: previewProbeSchema },
    },
    async (request) => {
      requirePermission(request, 'providers:manage');
      const { virtualRecord, key } = await resolvePreviewContext(request.body);
      const result = await providerRequest(virtualRecord, key, 'models');
      const parsed = z
        .object({ data: z.array(z.object({ id: z.string().min(1) })).max(10000) })
        .safeParse(result);
      if (!parsed.success)
        throw new HttpError(
          502,
          'PROVIDER_INVALID_RESPONSE',
          '服务商未返回有效的模型列表，请手动添加',
        );
      return { data: [...new Set(parsed.data.data.map((model) => model.id))].sort() };
    },
  );

  app.post(
    '/api/v1/providers/test',
    {
      config: { rateLimit: { max: 15, timeWindow: 60000 } },
      schema: { tags: ['Providers'], body: previewProbeSchema },
    },
    async (request) => {
      requirePermission(request, 'providers:manage');
      const { virtualRecord, key, saved } = await resolvePreviewContext(request.body);
      const started = performance.now();
      let ok = true;
      let message = '模型调用成功';
      try {
        const response = await providerRequest(virtualRecord, key, 'test');
        const valid =
          virtualRecord.protocol === 'anthropic'
            ? Array.isArray(response.content)
            : Array.isArray(response.choices);
        if (!valid)
          throw new HttpError(
            502,
            'PROVIDER_INVALID_RESPONSE',
            '响应缺少模型回答，请检查 API 协议和地址',
          );
      } catch (error) {
        ok = false;
        message = error instanceof HttpError ? error.message : '连接测试失败';
      }
      const latencyMs = Math.round(performance.now() - started);
      if (saved) {
        await db
          .insert(auditLogs)
          .values(audit(request, ok ? 'provider.test.success' : 'provider.test.failure', saved.id));
      }
      return { ok, message, latencyMs };
    },
  );
}
