import { createModels, createProvider } from '@earendil-works/pi-ai/models';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { OPENCODE_GO_MODELS } from '@earendil-works/pi-ai/providers/opencode-go.models';
import { OPENCODE_MODELS } from '@earendil-works/pi-ai/providers/opencode.models';
import { DEEPSEEK_MODELS } from '@earendil-works/pi-ai/providers/deepseek.models';
import { MINIMAX_MODELS } from '@earendil-works/pi-ai/providers/minimax.models';
import { KIMI_CODING_MODELS } from '@earendil-works/pi-ai/providers/kimi-coding.models';
import { OPENROUTER_MODELS } from '@earendil-works/pi-ai/providers/openrouter.models';
import type { Api, Model, ProviderStreams } from '@earendil-works/pi-ai';
import {
  inferModelReasoningMode,
  type RuntimeRunInput,
  type ThinkingLevel,
} from '@sentinelforge/contracts';

const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
]);

type BuiltinModelEntry = Model<Api>;

const OPENCODE_BUILTIN_MODELS: BuiltinModelEntry[] = [
  ...(Object.values(OPENCODE_GO_MODELS) as BuiltinModelEntry[]),
  ...(Object.values(OPENCODE_MODELS) as BuiltinModelEntry[]),
];

const ALL_BUILTIN_MODELS: BuiltinModelEntry[] = [
  ...OPENCODE_BUILTIN_MODELS,
  ...(Object.values(DEEPSEEK_MODELS) as BuiltinModelEntry[]),
  ...(Object.values(MINIMAX_MODELS) as BuiltinModelEntry[]),
  ...(Object.values(KIMI_CODING_MODELS) as BuiltinModelEntry[]),
  ...(Object.values(OPENROUTER_MODELS) as BuiltinModelEntry[]),
];

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '').toLowerCase();
}

function isOpenCodeHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === 'opencode.ai' || host.endsWith('.opencode.ai');
  } catch {
    return false;
  }
}

function lookupBuiltinModel(baseUrl: string, modelId: string, api: Api): BuiltinModelEntry | undefined {
  const normalizedBase = normalizeBaseUrl(baseUrl);
  const exactBaseMatch = ALL_BUILTIN_MODELS.find(
    (item) =>
      item.api === api &&
      item.id === modelId &&
      normalizeBaseUrl(item.baseUrl) === normalizedBase,
  );
  if (exactBaseMatch) return exactBaseMatch;
  if (isOpenCodeHost(baseUrl)) {
    const openCodeMatch = OPENCODE_BUILTIN_MODELS.find(
      (item) => item.api === api && item.id === modelId,
    );
    if (openCodeMatch) return openCodeMatch;
  }
  return ALL_BUILTIN_MODELS.find((item) => item.api === api && item.id === modelId);
}

function applyProviderHeaders(
  headers: Headers,
  baseUrl: string,
  customHeaders: Array<{ name: string; value: string }> | undefined,
  sessionId: string,
) {
  if (isOpenCodeHost(baseUrl) && !headers.has('x-opencode-session')) {
    headers.set('x-opencode-session', sessionId);
  }
  for (const item of customHeaders ?? []) {
    const name = item.name.trim();
    if (!name || FORBIDDEN_CUSTOM_HEADERS.has(name.toLowerCase())) continue;
    const value = item.value.replace(/\{\{\s*sessionId\s*\}\}/g, sessionId);
    headers.set(name, value);
  }
}

export function runtimeModels(input: RuntimeRunInput) {
  const models = createModels({
    identity: {
      attribution: {
        name: 'SecDeck',
        url: 'https://github.com/chaobin0701/SecDeck',
      },
    },
  });
  for (const provider of input.providers) {
    const api: Api =
      provider.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions';
    const implementation =
      provider.protocol === 'anthropic' ? anthropicMessagesApi() : openAICompletionsApi();
    const requestFetch: typeof fetch = async (resource, options) => {
      const url = new URL(
        typeof resource === 'string'
          ? resource
          : resource instanceof URL
            ? resource.href
            : resource.url,
      );
      const headers = new Headers(options?.headers);
      if (provider.protocol === 'azure') {
        url.searchParams.set('api-version', provider.apiVersion);
        headers.delete('authorization');
        headers.set('api-key', provider.apiKey);
      }
      applyProviderHeaders(headers, provider.baseUrl, provider.customHeaders, input.sessionId);
      const timeout = AbortSignal.timeout(input.timeoutSec * 1000);
      try {
        return await fetch(url, {
          ...options,
          headers,
          redirect: 'error',
          signal: options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
        });
      } catch (error) {
        // Distinguish per-request timeout from user pause/cancel so durable retry classifies it reliably.
        if (timeout.aborted && !options?.signal?.aborted) {
          throw new Error(`LLM request timed out after ${input.timeoutSec}s`);
        }
        throw error;
      }
    };
    const streams: ProviderStreams = {
      stream: (model, context, options) =>
        implementation.stream(model, context, {
          ...options,
          fetch: requestFetch,
          timeoutMs: input.timeoutSec * 1000,
          maxRetries: 0,
        }),
      streamSimple: (model, context, options) =>
        implementation.streamSimple(model, context, {
          ...options,
          fetch: requestFetch,
          timeoutMs: input.timeoutSec * 1000,
          maxRetries: 0,
        }),
    };
    const catalog: Model<Api>[] = provider.models.map((model) => {
      const builtin = lookupBuiltinModel(provider.baseUrl, model.id, api);
      const explicitMode = model.reasoningMode ?? 'auto';
      const reasoning =
        explicitMode === 'none'
          ? false
          : explicitMode === 'multi' || explicitMode === 'toggle'
            ? true
            : (builtin?.reasoning ??
              inferModelReasoningMode({
                protocol: provider.protocol,
                providerId: provider.id,
                baseUrl: provider.baseUrl,
                modelId: model.id,
                alias: model.alias,
                desc: model.desc,
              }) !== 'none');
      const explicitFormat = model.thinkingFormat && model.thinkingFormat !== 'auto'
        ? model.thinkingFormat
        : undefined;
      const mergedCompat =
        api === 'openai-completions'
          ? {
              supportsDeveloperRole: false,
              ...(builtin && 'compat' in builtin && builtin.compat ? builtin.compat : {}),
              ...(explicitFormat ? { thinkingFormat: explicitFormat } : {}),
              ...(!reasoning
                ? { supportsReasoningEffort: false }
                : explicitFormat === 'openai' || explicitFormat === 'openrouter'
                  ? { supportsReasoningEffort: true }
                  : {}),
            }
          : undefined;
      return {
        id: model.id,
        name: model.alias || model.id,
        api,
        provider: provider.id,
        baseUrl:
          provider.protocol === 'azure'
            ? `${provider.baseUrl.replace(/\/$/, '')}/openai/deployments/${encodeURIComponent(model.id)}`
            : provider.baseUrl,
        reasoning,
        input: builtin?.input ?? ['text', 'image'],
        contextWindow: model.tokens,
        maxTokens: Math.min(8192, Math.max(256, Math.floor(model.tokens / 4))),
        cost: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
        },
        ...(builtin && 'thinkingLevelMap' in builtin && builtin.thinkingLevelMap
          ? { thinkingLevelMap: builtin.thinkingLevelMap }
          : {}),
        ...(mergedCompat ? { compat: mergedCompat } : {}),
      } as Model<Api>;
    });
    models.setProvider(
      createProvider({
        id: provider.id,
        baseUrl: provider.baseUrl,
        models: catalog,
        api: streams,
        auth: {
          apiKey: {
            name: 'SecDeck credential',
            resolve: async () => ({ auth: { apiKey: provider.apiKey } }),
          },
        },
      }),
    );
  }
  return models;
}

export function resolveEffectiveThinkingLevel(
  input: Pick<RuntimeRunInput, 'providers' | 'model'>,
  requested: ThinkingLevel | undefined,
): ThinkingLevel | undefined {
  const level: ThinkingLevel = requested ?? 'medium';
  const provider = input.providers.find((item) => item.id === input.model.provider);
  const model = provider?.models.find((item) => item.id === input.model.modelId);
  if (!provider || !model) return level;

  const api: Api =
    provider.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions';
  const builtin = lookupBuiltinModel(provider.baseUrl, model.id, api);
  const explicitMode = model.reasoningMode ?? 'auto';
  const supportsReasoning =
    explicitMode === 'none'
      ? false
      : explicitMode === 'multi' || explicitMode === 'toggle'
        ? true
        : (builtin?.reasoning ??
          inferModelReasoningMode({
            protocol: provider.protocol,
            providerId: provider.id,
            baseUrl: provider.baseUrl,
            modelId: model.id,
            alias: model.alias,
            desc: model.desc,
          }) !== 'none');

  if (!supportsReasoning) {
    return 'off';
  }
  // If a reasoning-only model explicitly marks `off: null` in its thinkingLevelMap,
  // avoid forcing an unsupported `off` parameter and let pi-ai use the model default.
  const thinkingLevelMap =
    builtin && 'thinkingLevelMap' in builtin
      ? (builtin.thinkingLevelMap as Record<string, unknown> | undefined)
      : undefined;
  if (level === 'off' && thinkingLevelMap && thinkingLevelMap.off === null) {
    return undefined;
  }
  return level;
}
