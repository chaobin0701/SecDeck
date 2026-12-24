import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { decryptSecret, encryptSecret } from '@sentinelforge/shared/crypto';
import type { WebSearchBackend } from '@sentinelforge/contracts';

const execFileAsync = promisify(execFile);

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  backend: WebSearchBackend;
  query: string;
  results: WebSearchResultItem[];
}

export interface WebSearchKeyStatus {
  tavily: boolean;
  brave: boolean;
  deepseek: boolean;
}

type EncryptedKeysMap = Partial<Record<'tavily' | 'brave' | 'deepseek', string>>;

export function extractWebSearchKeyStatus(rawPlatformValue: unknown): WebSearchKeyStatus {
  const map = readEncryptedKeysMap(rawPlatformValue);
  return {
    tavily: Boolean(map.tavily),
    brave: Boolean(map.brave),
    deepseek: Boolean(map.deepseek),
  };
}

function readEncryptedKeysMap(rawPlatformValue: unknown): EncryptedKeysMap {
  if (!rawPlatformValue || typeof rawPlatformValue !== 'object' || Array.isArray(rawPlatformValue)) {
    return {};
  }
  const raw = (rawPlatformValue as Record<string, unknown>).webSearchEncryptedKeys;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  return {
    ...(typeof record.tavily === 'string' && record.tavily ? { tavily: record.tavily } : {}),
    ...(typeof record.brave === 'string' && record.brave ? { brave: record.brave } : {}),
    ...(typeof record.deepseek === 'string' && record.deepseek ? { deepseek: record.deepseek } : {}),
  };
}

export function mergeEncryptedWebSearchKeys(
  rawPlatformValue: unknown,
  patch: Partial<Record<'tavily' | 'brave' | 'deepseek', string>> | undefined,
  encryptionKey: string,
): EncryptedKeysMap {
  const current = readEncryptedKeysMap(rawPlatformValue);
  if (!patch) return current;
  const next: EncryptedKeysMap = { ...current };
  for (const provider of ['tavily', 'brave', 'deepseek'] as const) {
    const incoming = patch[provider];
    if (incoming === undefined) continue;
    const trimmed = incoming.trim();
    if (!trimmed) {
      delete next[provider];
    } else {
      next[provider] = encryptSecret(trimmed, encryptionKey);
    }
  }
  return next;
}

export function resolveWebSearchApiKey(
  rawPlatformValue: unknown,
  backend: WebSearchBackend,
  encryptionKey: string,
): string | null {
  if (backend === 'ddgs') return null;
  const map = readEncryptedKeysMap(rawPlatformValue);
  const encrypted = map[backend];
  if (!encrypted) return null;
  try {
    return decryptSecret(encrypted, encryptionKey);
  } catch {
    return null;
  }
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe80:')
  ) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function validateProxyUrl(proxyUrl: string): string {
  const trimmed = proxyUrl.trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('搜索代理地址格式无效，请使用 http://、https:// 或 socks5:// 协议');
  }
  if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsed.protocol)) {
    throw new Error('搜索代理仅支持 http / https / socks5 协议');
  }
  return parsed.toString();
}

async function httpRequestText(input: {
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  proxyUrl?: string;
  timeoutMs?: number;
}): Promise<{ status: number; body: string }> {
  const method = input.method ?? 'GET';
  const timeoutMs = input.timeoutMs ?? 20000;
  const proxy = input.proxyUrl ? validateProxyUrl(input.proxyUrl) : '';

  if (proxy) {
    const args = [
      '-sS',
      '-L',
      '--max-time',
      String(Math.max(3, Math.ceil(timeoutMs / 1000))),
      '--proxy',
      proxy,
      '-X',
      method,
      '-w',
      '\n__HTTP_STATUS__:%{http_code}',
    ];
    for (const [key, value] of Object.entries(input.headers ?? {})) {
      args.push('-H', `${key}: ${value}`);
    }
    if (input.body !== undefined) {
      args.push('--data-raw', input.body);
    }
    args.push(input.url);
    const { stdout } = await execFileAsync('curl', args, {
      maxBuffer: 4 * 1024 * 1024,
      timeout: timeoutMs + 2000,
    });
    const marker = '\n__HTTP_STATUS__:';
    const idx = stdout.lastIndexOf(marker);
    if (idx === -1) return { status: 200, body: stdout };
    return {
      status: Number(stdout.slice(idx + marker.length).trim()) || 0,
      body: stdout.slice(0, idx),
    };
  }

  const response = await fetch(input.url, {
    method,
    headers: input.headers,
    body: input.body,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  return { status: response.status, body: text };
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<\/(p|div|li|tr|h[1-6]|br|section|article)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim(),
  );
}

function parseDuckDuckGoHtml(html: string, limit: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const blockRegex =
    /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(html)) !== null && results.length < limit) {
    let rawUrl = decodeHtmlEntities(match[1] ?? '').trim();
    if (rawUrl.startsWith('//')) rawUrl = `https:${rawUrl}`;
    try {
      const parsed = new URL(rawUrl, 'https://duckduckgo.com');
      const uddg = parsed.searchParams.get('uddg');
      if (uddg) rawUrl = decodeURIComponent(uddg);
    } catch {
      // Keep rawUrl
    }
    const title = stripHtmlTags(match[2] ?? '').trim();
    const snippet = stripHtmlTags(match[3] ?? match[4] ?? '').trim();
    if (!title || !rawUrl) continue;
    results.push({ title, url: rawUrl, snippet });
  }
  return results;
}

export async function executeWebSearch(input: {
  backend: WebSearchBackend;
  query: string;
  count?: number;
  proxyUrl?: string;
  apiKey?: string | null;
}): Promise<WebSearchResponse> {
  const count = Math.min(Math.max(Math.floor(input.count ?? 5), 1), 10);
  const query = input.query.trim();
  if (!query) throw new Error('搜索关键词不能为空');

  if (input.backend === 'ddgs') {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await httpRequestText({
      url,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SecDeck/1.0)',
        Accept: 'text/html',
      },
      proxyUrl: input.proxyUrl,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`DuckDuckGo 搜索失败（HTTP ${res.status}）`);
    }
    return {
      backend: 'ddgs',
      query,
      results: parseDuckDuckGoHtml(res.body, count),
    };
  }

  const apiKey = input.apiKey?.trim();
  if (!apiKey) {
    throw new Error(`未配置 ${input.backend} 搜索引擎 API Key，请前往「系统管理 → 运行设置」配置`);
  }

  if (input.backend === 'tavily') {
    const res = await httpRequestText({
      url: 'https://api.tavily.com/search',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: count,
        search_depth: 'basic',
      }),
      proxyUrl: input.proxyUrl,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Tavily 搜索失败（HTTP ${res.status}）：${res.body.slice(0, 200)}`);
    }
    const parsed = JSON.parse(res.body) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    return {
      backend: 'tavily',
      query,
      results: (parsed.results ?? []).slice(0, count).map((item) => ({
        title: String(item.title ?? ''),
        url: String(item.url ?? ''),
        snippet: String(item.content ?? ''),
      })),
    };
  }

  if (input.backend === 'brave') {
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
    const res = await httpRequestText({
      url,
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': apiKey,
      },
      proxyUrl: input.proxyUrl,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Brave 搜索失败（HTTP ${res.status}）：${res.body.slice(0, 200)}`);
    }
    const parsed = JSON.parse(res.body) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
    };
    return {
      backend: 'brave',
      query,
      results: (parsed.web?.results ?? []).slice(0, count).map((item) => ({
        title: String(item.title ?? ''),
        url: String(item.url ?? ''),
        snippet: String(item.description ?? ''),
      })),
    };
  }

  // deepseek
  const res = await httpRequestText({
    url: 'https://api.deepseek.com/v1/tools/search',
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, count }),
    proxyUrl: input.proxyUrl,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`DeepSeek 搜索失败（HTTP ${res.status}）：${res.body.slice(0, 200)}`);
  }
  const parsed = JSON.parse(res.body) as {
    results?: Array<{ title?: string; url?: string; snippet?: string; content?: string }>;
    data?: Array<{ title?: string; url?: string; snippet?: string; content?: string }>;
    items?: Array<{ title?: string; url?: string; snippet?: string; content?: string }>;
  };
  const list = parsed.results ?? parsed.data ?? parsed.items ?? [];
  return {
    backend: 'deepseek',
    query,
    results: list.slice(0, count).map((item) => ({
      title: String(item.title ?? ''),
      url: String(item.url ?? ''),
      snippet: String(item.snippet ?? item.content ?? ''),
    })),
  };
}

export async function executeWebFetch(input: {
  url: string;
  maxChars?: number;
  proxyUrl?: string;
}): Promise<{ url: string; status: number; content: string; truncated: boolean }> {
  let parsed: URL;
  try {
    parsed = new URL(input.url.trim());
  } catch {
    throw new Error('无效的 URL 地址');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('web_fetch 仅支持 HTTP/HTTPS 协议');
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('web_fetch 仅用于检索公网资料，禁止访问内网或回环地址');
  }
  const maxChars = Math.min(Math.max(Math.floor(input.maxChars ?? 12000), 500), 30000);
  const res = await httpRequestText({
    url: parsed.toString(),
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; SecDeck/1.0)',
      Accept: 'text/html, text/plain, application/json;q=0.9',
    },
    proxyUrl: input.proxyUrl,
  });
  if (res.status < 200 || res.status >= 400) {
    throw new Error(`页面抓取失败（HTTP ${res.status}）`);
  }
  const extracted = /<html|<body|<div|<p/i.test(res.body)
    ? stripHtmlTags(res.body)
    : res.body.trim();
  const truncated = extracted.length > maxChars;
  return {
    url: parsed.toString(),
    status: res.status,
    content: truncated ? `${extracted.slice(0, maxChars)}\n\n...[已截断]` : extracted,
    truncated,
  };
}
