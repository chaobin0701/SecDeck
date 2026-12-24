import {
  McpClient,
  StdioTransport,
  StreamableHttpTransport,
  normalizeMcpInputSchema,
  type CallToolResult,
  type Tool,
} from '@earendil-works/pi-mcp';
import {
  Client as LegacyClient,
  SSEClientTransport,
} from '@modelcontextprotocol/client';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { decryptSecret } from '@sentinelforge/shared/crypto';
import { mcpConfigSchema, toolConfigSchema } from '@sentinelforge/contracts';
import { stripSchemaDialect } from './json-schema.js';

export type McpTransportKind = 'stdio' | 'http' | 'sse';

export interface McpRuntimeStatus {
  state: 'connected' | 'connecting' | 'idle';
  transport?: McpTransportKind;
  connectedAt?: string;
  lastUsedAt?: string;
  lastPingAt?: string;
}

export interface McpPingResult {
  ok: boolean;
  skipped?: boolean;
  latencyMs: number;
  message: string;
  code?: string;
  checkedAt: string;
  runtime: McpRuntimeStatus;
}

export interface McpConnectionManagerOptions {
  /** Idle TTL for local stdio child processes (ms). Default: 10 minutes. Set 0 to disable. */
  stdioIdleTimeoutMs?: number;
  /** Heartbeat ping interval for active SSE connections (ms). Default: 90 seconds. Set 0 to disable. */
  sseHeartbeatIntervalMs?: number;
  /** Consecutive SSE heartbeat ping failures before evicting the connection. Default: 2. */
  sseMaxPingFailures?: number;
  /** Callback invoked when a server pushes notifications/tools/list_changed. */
  onToolsListChanged?: (serverId: string) => void | Promise<void>;
}

interface McpConnection {
  client: McpClient | LegacyClient;
  legacy: boolean;
  transport: McpTransportKind;
  digest: string;
  timeoutMs: number;
  openedAt: number;
  lastUsedAt: number;
  lastPingAt: number | null;
  consecutivePingFailures: number;
  stderrTail: () => string;
  idleTimer?: NodeJS.Timeout;
  heartbeatTimer?: NodeJS.Timeout;
  disposers: Array<() => void>;
}

export interface OpenedMcpConnection {
  client: McpClient | LegacyClient;
  legacy: boolean;
  timeoutMs: number;
  transport?: McpTransportKind;
  stderrTail?: () => string;
}

export type McpConnectionOpener = (
  configuration: Record<string, unknown>,
  encryptionKey: string,
) => Promise<OpenedMcpConnection>;

class McpConnectionSuperseded extends Error {}

const DEFAULT_STDIO_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_SSE_HEARTBEAT_INTERVAL_MS = 90 * 1000;
const DEFAULT_SSE_MAX_PING_FAILURES = 2;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'undefined';
}

/**
 * Computes a digest strictly over connection-relevant fields so metadata updates
 * (health, discovered tools, remark) do not needlessly evict healthy connections.
 */
export function mcpConnectionDigest(configuration: Record<string, unknown>): string {
  const connectionOnly = {
    transport: configuration.transport ?? 'http',
    url: configuration.url ?? '',
    command: configuration.command ?? '',
    args: Array.isArray(configuration.args) ? configuration.args : [],
    encryptedEnv: configuration.encryptedEnv ?? null,
    env: configuration.env ?? null,
    timeoutSec: configuration.timeoutSec ?? 30,
  };
  return createHash('sha256').update(canonicalJson(connectionOnly)).digest('hex');
}

function inferTransport(configuration: Record<string, unknown>): McpTransportKind {
  const raw = String(configuration.transport ?? 'http');
  if (raw === 'stdio' || raw === 'sse') return raw;
  return 'http';
}

function headers(
  configuration: Record<string, unknown>,
  encryptionKey: string,
) {
  if (typeof configuration.encryptedEnv !== 'string') return {};
  const decrypted = JSON.parse(
    decryptSecret(configuration.encryptedEnv, encryptionKey),
  ) as { [key: string]: unknown };
  return Object.fromEntries(
    Object.entries(decrypted).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

function sanitizeDiagnosticText(raw: string, secrets: string[] = []): string {
  let text = raw.replace(/\r/g, ' ').replace(/\s+/g, ' ').trim();
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      text = text.split(secret).join('***');
    }
  }
  text = text
    .replace(/(bearer\s+)[a-zA-Z0-9._~+/=-]+/gi, '$1***')
    .replace(/\b(sk-[a-zA-Z0-9_-]{8,}|ghp_[a-zA-Z0-9]{10,}|xox[baprs]-[a-zA-Z0-9-]+)\b/g, '***')
    .replace(/((?:api[_-]?key|token|secret|password|authorization)\s*[=:]\s*)([^\s,;'"`]+)/gi, '$1***');
  if (text.length > 180) {
    text = `${text.slice(0, 177)}...`;
  }
  return text;
}

export function formatMcpError(
  error: unknown,
  options?: { stderrTail?: string; secrets?: string[] },
): { code: string; message: string } {
  const errObj = error as
    | {
        message?: unknown;
        code?: unknown;
        status?: unknown;
        statusCode?: unknown;
        cause?: { message?: unknown; code?: unknown; status?: unknown };
        stderrTail?: unknown;
      }
    | undefined;
  const rawMessage = [
    error instanceof Error ? error.message : String(error ?? ''),
    typeof errObj?.cause?.message === 'string' ? errObj.cause.message : '',
  ]
    .filter(Boolean)
    .join(' | ');
  const errCode = String(errObj?.code ?? errObj?.cause?.code ?? '').toUpperCase();
  const statusMatch = rawMessage.match(/\bHTTP\s*(\d{3})\b|\bstatus(?:\s*code)?[:\s]+(\d{3})\b/i);
  const status =
    Number(errObj?.status ?? errObj?.statusCode ?? errObj?.cause?.status) ||
    Number(statusMatch?.[1] ?? statusMatch?.[2] ?? 0);
  const lower = rawMessage.toLowerCase();
  const stderrRaw =
    options?.stderrTail ||
    (typeof errObj?.stderrTail === 'string' ? errObj.stderrTail : '');
  const cleanStderr = stderrRaw
    ? sanitizeDiagnosticText(
        stderrRaw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-2)
          .join(' | '),
        options?.secrets,
      )
    : '';
  const suffix = cleanStderr ? `（stderr: ${cleanStderr}）` : '';

  if (errCode === 'ENOENT' || /spawn\s+\S+\s+enoent/i.test(rawMessage)) {
    return {
      code: 'COMMAND_NOT_FOUND',
      message: `启动命令不存在，请确认宿主机已安装对应可执行程序${suffix}`,
    };
  }
  if (errCode === 'EACCES') {
    return {
      code: 'PERMISSION_DENIED',
      message: `无权执行启动命令，请检查宿主机文件权限${suffix}`,
    };
  }
  if (status === 401 || status === 403 || /\b(unauthorized|forbidden)\b/i.test(lower)) {
    return {
      code: 'AUTH_FAILED',
      message: `鉴权失败 (HTTP ${status || '401/403'})，请检查 Token 或请求头环境变量`,
    };
  }
  if (status === 404 || /\b404\b/.test(lower)) {
    return {
      code: 'ENDPOINT_NOT_FOUND',
      message: '目标端点不存在或远端会话已过期 (HTTP 404)，请检查服务 URL 路径',
    };
  }
  if (status >= 500 && status < 600) {
    return {
      code: 'UPSTREAM_5XX',
      message: `远端 MCP 服务返回异常状态 (HTTP ${status})`,
    };
  }
  if (
    errCode === 'ECONNREFUSED' ||
    lower.includes('econnrefused') ||
    lower.includes('connection refused')
  ) {
    return {
      code: 'CONNECTION_REFUSED',
      message: '目标服务拒绝连接，请检查服务地址、端口及进程是否已启动',
    };
  }
  if (
    errCode === 'ENOTFOUND' ||
    errCode === 'EAI_AGAIN' ||
    lower.includes('enotfound') ||
    lower.includes('getaddrinfo')
  ) {
    return {
      code: 'DNS_FAILED',
      message: '无法解析目标域名，请检查服务地址与网络环境',
    };
  }
  if (
    errCode === 'ETIMEDOUT' ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('aborterror')
  ) {
    return {
      code: 'TIMEOUT',
      message: `连接或握手超时，请检查网络连通性或适当调大超时时间${suffix}`,
    };
  }
  if (
    lower.includes('epipe') ||
    lower.includes('broken pipe') ||
    lower.includes('closed') ||
    lower.includes('exited') ||
    lower.includes('eof')
  ) {
    return {
      code: 'TRANSPORT_CLOSED',
      message: `MCP 进程或传输通道意外断开${suffix}`,
    };
  }
  const cleanMsg = sanitizeDiagnosticText(rawMessage, options?.secrets);
  return {
    code: 'CONNECT_FAILED',
    message: cleanMsg
      ? `连接失败：${cleanMsg}${suffix}`
      : `连接失败，请检查地址、命令和凭证${suffix}`,
  };
}

function isPreExecutionDisconnectError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  const code = String((error as { code?: unknown } | undefined)?.code ?? '').toUpperCase();
  return (
    code === 'EPIPE' ||
    message.includes('epipe') ||
    message.includes('broken pipe') ||
    message.includes('connection closed') ||
    message.includes('transport closed') ||
    message.includes('not connected') ||
    message.includes('client is closed') ||
    message.includes('stream closed') ||
    (message.includes('404') && (message.includes('session') || message.includes('not found')))
  );
}

function isTransportDisconnectError(error: unknown): boolean {
  if (isPreExecutionDisconnectError(error)) return true;
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  const code = String((error as { code?: unknown } | undefined)?.code ?? '').toUpperCase();
  return (
    code === 'ECONNRESET' ||
    code === 'ERR_SOCKET_CLOSED' ||
    message.includes('econnreset') ||
    message.includes('socket hang up') ||
    message.includes('premature close') ||
    message.includes('unexpected eof') ||
    message.includes('fetch failed')
  );
}

function isMethodNotFoundError(error: unknown): boolean {
  const errObj = error as { code?: unknown; message?: unknown } | undefined;
  if (Number(errObj?.code) === -32601) return true;
  const msg = String(errObj?.message ?? '').toLowerCase();
  return msg.includes('-32601') || msg.includes('method not found');
}

async function openConnection(
  configuration: Record<string, unknown>,
  encryptionKey: string,
): Promise<OpenedMcpConnection> {
  const config = mcpConfigSchema.parse(configuration);
  const timeoutMs = config.timeoutSec * 1000;
  const credentials = headers(configuration, encryptionKey);

  if (config.transport === 'sse') {
    const client = new LegacyClient({
      name: 'SecDeck',
      version: '0.1.0',
    });
    await client.connect(
      new SSEClientTransport(new URL(config.url), {
        requestInit: { headers: credentials },
      }),
      { timeout: timeoutMs },
    );
    return { client, legacy: true, timeoutMs, transport: 'sse' };
  }

  const client = new McpClient({
    name: 'SecDeck',
    version: '0.1.0',
    requestTimeoutMs: timeoutMs,
  });
  const basePath = process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin';
  const extraBins = ['/opt/sentinelforge/npm-global/bin', '/opt/sentinelforge/bin'];
  const mergedPath = [...extraBins.filter((dir) => !basePath.split(':').includes(dir)), basePath].join(':');
  const playwrightBrowsersPath =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (existsSync('/opt/sentinelforge/playwright-browsers')
      ? '/opt/sentinelforge/playwright-browsers'
      : undefined);
  const stdioEnv: Record<string, string> = {
    PATH: mergedPath,
    ...(process.platform !== 'win32' ? { TMPDIR: '/tmp' } : {}),
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.NODE_PATH ? { NODE_PATH: process.env.NODE_PATH } : {}),
    ...(playwrightBrowsersPath ? { PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsersPath } : {}),
    ...credentials,
  };
  const stdioTransport =
    config.transport === 'stdio'
      ? new StdioTransport({
          command: config.command,
          args: config.args,
          env: stdioEnv,
          inheritEnv: false,
          stderr: 'pipe',
        })
      : null;
  const transport =
    stdioTransport ??
    new StreamableHttpTransport({
      url: new URL(config.url),
      headers: credentials,
    });
  try {
    await client.connect(transport);
  } catch (error) {
    if (stdioTransport && error && typeof error === 'object') {
      try {
        (error as { stderrTail?: string }).stderrTail = stdioTransport.stderr;
      } catch {
        /* ignore non-extensible errors */
      }
    }
    throw error;
  }
  return {
    client,
    legacy: false,
    timeoutMs,
    transport: config.transport,
    ...(stdioTransport ? { stderrTail: () => stdioTransport.stderr } : {}),
  };
}

export function normalizeMcpTool(tool: unknown): Tool {
  const value = tool as {
    name?: unknown;
    title?: unknown;
    description?: unknown;
    inputSchema?: unknown;
    outputSchema?: unknown;
    annotations?: unknown;
    execution?: unknown;
    _meta?: unknown;
  };
  return {
    name: String(value.name ?? ''),
    ...(typeof value.title === 'string' ? { title: value.title } : {}),
    ...(typeof value.description === 'string'
      ? { description: value.description }
      : {}),
    inputSchema: stripSchemaDialect(
      normalizeMcpInputSchema(
        value.inputSchema && typeof value.inputSchema === 'object'
          ? (value.inputSchema as Record<string, unknown>)
          : { type: 'object' },
      ) as Record<string, unknown>,
    ) as Tool['inputSchema'],
    ...(value.outputSchema && typeof value.outputSchema === 'object'
      ? { outputSchema: value.outputSchema as Record<string, unknown> }
      : {}),
    ...(value.annotations && typeof value.annotations === 'object'
      ? {
          annotations: value.annotations as NonNullable<
            Tool['annotations']
          >,
        }
      : {}),
    ...(value.execution && typeof value.execution === 'object'
      ? { execution: value.execution as NonNullable<Tool['execution']> }
      : {}),
    ...(value._meta && typeof value._meta === 'object'
      ? { _meta: value._meta as Record<string, unknown> }
      : {}),
  };
}

export function normalizeMcpCallResult(value: unknown): CallToolResult {
  const result = value as {
    content?: unknown;
    structuredContent?: unknown;
    isError?: unknown;
    _meta?: unknown;
  };
  return {
    content: Array.isArray(result.content)
      ? (result.content as CallToolResult['content'])
      : [],
    ...(result.structuredContent !== undefined
      ? { structuredContent: result.structuredContent }
      : {}),
    ...(typeof result.isError === 'boolean' ? { isError: result.isError } : {}),
    ...(result._meta && typeof result._meta === 'object'
      ? { _meta: result._meta as Record<string, unknown> }
      : {}),
  };
}

export function mcpToolResource(
  serverId: string,
  tool: Tool,
  enabled: boolean,
) {
  const name =
    `mcp_${serverId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10)}_${tool.name.replace(/[^a-zA-Z0-9_]/g, '_')}`.slice(
      0,
      64,
    );
  return {
    id: `mcp-tool-${serverId}-${tool.name}`,
    kind: 'tools' as const,
    name,
    enabled,
    config: toolConfigSchema.parse({
      adapter: 'mcp',
      executor: tool.name,
      serverId,
      description: tool.description ?? tool.title ?? tool.name,
      parameters: tool.inputSchema,
      ...(tool.outputSchema
        ? { structuredOutputSchema: tool.outputSchema }
        : {}),
      readOnly: tool.annotations?.readOnlyHint === true,
      requiresApproval:
        tool.annotations?.readOnlyHint !== true ||
        tool.annotations?.destructiveHint === true,
      replaySafe:
        tool.annotations?.readOnlyHint === true &&
        tool.annotations?.destructiveHint !== true &&
        tool.annotations?.idempotentHint !== false,
      scopeRequired: false,
    }),
  };
}

export class McpConnectionManager {
  private readonly connections = new Map<string, McpConnection>();
  private readonly connecting = new Map<string, Promise<McpConnection>>();
  private readonly revisions = new Map<string, symbol>();
  private readonly stdioIdleTimeoutMs: number;
  private readonly sseHeartbeatIntervalMs: number;
  private readonly sseMaxPingFailures: number;
  private toolsChangedHandler?: (serverId: string) => void | Promise<void>;
  private closing = false;

  constructor(
    private readonly open: McpConnectionOpener = openConnection,
    options: McpConnectionManagerOptions = {},
  ) {
    this.stdioIdleTimeoutMs =
      options.stdioIdleTimeoutMs ?? DEFAULT_STDIO_IDLE_TIMEOUT_MS;
    this.sseHeartbeatIntervalMs =
      options.sseHeartbeatIntervalMs ?? DEFAULT_SSE_HEARTBEAT_INTERVAL_MS;
    this.sseMaxPingFailures =
      options.sseMaxPingFailures ?? DEFAULT_SSE_MAX_PING_FAILURES;
    this.toolsChangedHandler = options.onToolsListChanged;
  }

  setToolsChangedHandler(handler: ((serverId: string) => void | Promise<void>) | undefined) {
    this.toolsChangedHandler = handler;
  }

  private clearTimers(connection: McpConnection) {
    if (connection.idleTimer) {
      clearTimeout(connection.idleTimer);
      connection.idleTimer = undefined;
    }
    if (connection.heartbeatTimer) {
      clearInterval(connection.heartbeatTimer);
      connection.heartbeatTimer = undefined;
    }
  }

  private disposeConnection(connection: McpConnection) {
    this.clearTimers(connection);
    for (const dispose of connection.disposers) {
      try {
        dispose();
      } catch {
        /* ignore listener disposal errors */
      }
    }
    connection.disposers = [];
  }

  private evictIfCurrent(serverId: string, connection: McpConnection) {
    if (this.connections.get(serverId) !== connection) return;
    this.connections.delete(serverId);
    this.disposeConnection(connection);
  }

  private touchConnection(serverId: string, connection: McpConnection) {
    connection.lastUsedAt = Date.now();
    if (connection.transport === 'stdio' && this.stdioIdleTimeoutMs > 0) {
      if (connection.idleTimer) clearTimeout(connection.idleTimer);
      connection.idleTimer = setTimeout(() => {
        if (this.connections.get(serverId) !== connection) return;
        void this.closeServer(serverId);
      }, this.stdioIdleTimeoutMs);
      connection.idleTimer.unref?.();
    }
  }

  private attachLifecycle(serverId: string, connection: McpConnection) {
    if (!connection.legacy) {
      const modern = connection.client as McpClient;
      if (typeof modern.onClose === 'function') {
        connection.disposers.push(
          modern.onClose(() => {
            this.evictIfCurrent(serverId, connection);
          }),
        );
      }
      if (typeof modern.onError === 'function') {
        connection.disposers.push(
          modern.onError(() => {
            // Transport-fatal errors also trigger onClose; avoid unhandled error callbacks.
          }),
        );
      }
      if (typeof modern.onNotification === 'function') {
        connection.disposers.push(
          modern.onNotification('notifications/tools/list_changed', () => {
            if (this.closing || this.connections.get(serverId) !== connection) return;
            void Promise.resolve(this.toolsChangedHandler?.(serverId)).catch(() => undefined);
          }),
        );
      }
    } else {
      const legacyClient = connection.client as LegacyClient & {
        onclose?: () => void;
        onerror?: (error: Error) => void;
      };
      const prevOnClose = legacyClient.onclose;
      legacyClient.onclose = () => {
        this.evictIfCurrent(serverId, connection);
        prevOnClose?.();
      };
      connection.disposers.push(() => {
        if (legacyClient.onclose) legacyClient.onclose = prevOnClose;
      });
    }

    // Stdio: schedule idle auto-reap so unused subprocesses do not leak RAM.
    this.touchConnection(serverId, connection);

    // SSE: schedule gentle keepalive ping while idle to prevent proxy/gateway silent drops.
    if (connection.transport === 'sse' && this.sseHeartbeatIntervalMs > 0) {
      connection.heartbeatTimer = setInterval(() => {
        if (this.closing || this.connections.get(serverId) !== connection) {
          this.clearTimers(connection);
          return;
        }
        if (Date.now() - connection.lastUsedAt < this.sseHeartbeatIntervalMs * 0.8) {
          return;
        }
        void this.runConnectionPing(connection, Math.min(10_000, connection.timeoutMs))
          .then(() => {
            connection.consecutivePingFailures = 0;
            connection.lastPingAt = Date.now();
          })
          .catch(() => {
            connection.consecutivePingFailures += 1;
            if (connection.consecutivePingFailures >= this.sseMaxPingFailures) {
              void this.closeServer(serverId);
            }
          });
      }, this.sseHeartbeatIntervalMs);
      connection.heartbeatTimer.unref?.();
    }
  }

  private async runConnectionPing(connection: McpConnection, timeoutMs: number): Promise<boolean> {
    try {
      if (connection.legacy) {
        const legacyClient = connection.client as LegacyClient & {
          ping?: (options?: { timeout?: number }) => Promise<unknown>;
        };
        if (typeof legacyClient.ping === 'function') {
          await legacyClient.ping({ timeout: timeoutMs });
        }
      } else {
        const modern = connection.client as McpClient;
        if (typeof modern.ping === 'function') {
          await modern.ping({ timeoutMs });
        }
      }
      return true;
    } catch (error) {
      // JSON-RPC -32601 proves the server is reachable and speaking MCP even if ping isn't implemented.
      if (isMethodNotFoundError(error)) return false;
      throw error;
    }
  }

  getRuntimeStatus(serverId: string): McpRuntimeStatus {
    const existing = this.connections.get(serverId);
    if (existing) {
      if (
        !existing.legacy &&
        typeof (existing.client as McpClient).connectionState === 'string' &&
        (existing.client as McpClient).connectionState === 'closed'
      ) {
        this.evictIfCurrent(serverId, existing);
      } else {
        return {
          state: 'connected',
          transport: existing.transport,
          connectedAt: new Date(existing.openedAt).toISOString(),
          lastUsedAt: new Date(existing.lastUsedAt).toISOString(),
          ...(existing.lastPingAt
            ? { lastPingAt: new Date(existing.lastPingAt).toISOString() }
            : {}),
        };
      }
    }
    for (const key of this.connecting.keys()) {
      if (key.startsWith(`${serverId}:`)) {
        return { state: 'connecting' };
      }
    }
    return { state: 'idle' };
  }

  private async acquireConnection(
    serverId: string,
    configuration: Record<string, unknown>,
    encryptionKey: string,
  ): Promise<{ connection: McpConnection; reused: boolean }> {
    if (this.closing) throw new Error('MCP 连接管理器正在关闭');
    const digest = mcpConnectionDigest(configuration);
    const existing = this.connections.get(serverId);
    if (existing) {
      const closed =
        !existing.legacy &&
        typeof (existing.client as McpClient).connectionState === 'string' &&
        (existing.client as McpClient).connectionState === 'closed';
      if (!closed && existing.digest === digest) {
        this.touchConnection(serverId, existing);
        return { connection: existing, reused: true };
      }
      await this.closeServer(serverId);
    }

    const openingKey = `${serverId}:${digest}`;
    let opening = this.connecting.get(openingKey);
    if (!opening) {
      const revision = Symbol(serverId);
      this.revisions.set(serverId, revision);
      opening = this.open(configuration, encryptionKey)
        .then((opened) => {
          const now = Date.now();
          const connection: McpConnection = {
            client: opened.client,
            legacy: opened.legacy,
            transport: opened.transport ?? inferTransport(configuration),
            timeoutMs: opened.timeoutMs,
            digest,
            openedAt: now,
            lastUsedAt: now,
            lastPingAt: null,
            consecutivePingFailures: 0,
            stderrTail: opened.stderrTail ?? (() => ''),
            disposers: [],
          };
          if (
            this.closing ||
            this.revisions.get(serverId) !== revision
          ) {
            void connection.client.close();
            throw this.closing
              ? new Error('MCP 连接管理器正在关闭')
              : new McpConnectionSuperseded('MCP 连接配置已被更新的请求替换');
          }
          this.connections.set(serverId, connection);
          this.attachLifecycle(serverId, connection);
          return connection;
        })
        .finally(() => {
          this.connecting.delete(openingKey);
        });
      this.connecting.set(openingKey, opening);
    }
    const connection = await opening;
    return { connection, reused: false };
  }

  async withConnection<T>(
    serverId: string,
    configuration: Record<string, unknown>,
    encryptionKey: string,
    callback: (client: McpClient | LegacyClient) => Promise<T>,
  ): Promise<T> {
    const { connection } = await this.acquireConnection(
      serverId,
      configuration,
      encryptionKey,
    );
    try {
      const value = await callback(connection.client);
      this.touchConnection(serverId, connection);
      return value;
    } catch (error) {
      if (!(error instanceof McpConnectionSuperseded))
        await this.closeServer(serverId).catch(() => undefined);
      throw error;
    }
  }

  async ping(
    serverId: string,
    configuration: Record<string, unknown>,
    encryptionKey: string,
    options?: { onlyIfConnected?: boolean; timeoutMs?: number },
  ): Promise<McpPingResult> {
    const checkedAt = new Date().toISOString();
    const transport = inferTransport(configuration);
    const existing = this.connections.get(serverId);
    if (options?.onlyIfConnected && !existing) {
      return {
        ok: true,
        skipped: true,
        latencyMs: 0,
        message:
          transport === 'stdio'
            ? '按需启动模式（当前休眠，调用时自动拉起）'
            : '当前未建立长连接',
        checkedAt,
        runtime: this.getRuntimeStatus(serverId),
      };
    }

    const startedAt = Date.now();
    let stderrTail = '';
    try {
      const { connection } = await this.acquireConnection(
        serverId,
        configuration,
        encryptionKey,
      );
      stderrTail = connection.stderrTail();
      const pingTimeoutMs = options?.timeoutMs ?? Math.min(8_000, connection.timeoutMs);
      const pingSupported = await this.runConnectionPing(connection, pingTimeoutMs);
      connection.consecutivePingFailures = 0;
      connection.lastPingAt = Date.now();
      this.touchConnection(serverId, connection);
      const latencyMs = Math.max(0, Date.now() - startedAt);
      return {
        ok: true,
        latencyMs,
        message: pingSupported
          ? `连接正常（${latencyMs}ms）`
          : `连接正常（${latencyMs}ms，服务端未实现 ping）`,
        checkedAt: new Date().toISOString(),
        runtime: this.getRuntimeStatus(serverId),
      };
    } catch (error) {
      if (!(error instanceof McpConnectionSuperseded)) {
        await this.closeServer(serverId).catch(() => undefined);
      }
      const secrets = Object.values(headers(configuration, encryptionKey));
      const formatted = formatMcpError(error, { stderrTail, secrets });
      return {
        ok: false,
        latencyMs: Math.max(0, Date.now() - startedAt),
        code: formatted.code,
        message: formatted.message,
        checkedAt: new Date().toISOString(),
        runtime: this.getRuntimeStatus(serverId),
      };
    }
  }

  async listTools(
    serverId: string,
    configuration: Record<string, unknown>,
    encryptionKey: string,
  ): Promise<Tool[]> {
    const { connection, reused } = await this.acquireConnection(
      serverId,
      configuration,
      encryptionKey,
    );
    const runList = async (conn: McpConnection) => {
      // Both clients aggregate every tools/list page when no cursor is supplied.
      const result = conn.legacy
        ? await (conn.client as LegacyClient).listTools()
        : await (conn.client as McpClient).listTools({
            timeoutMs: conn.timeoutMs,
          });
      this.touchConnection(serverId, conn);
      const tools = Array.isArray(result) ? result : result.tools;
      return tools.map(normalizeMcpTool);
    };

    try {
      return await runList(connection);
    } catch (error) {
      if (!(error instanceof McpConnectionSuperseded)) {
        await this.closeServer(serverId).catch(() => undefined);
      }
      if (reused && isTransportDisconnectError(error)) {
        const fresh = await this.acquireConnection(serverId, configuration, encryptionKey);
        try {
          return await runList(fresh.connection);
        } catch (retryError) {
          if (!(retryError instanceof McpConnectionSuperseded)) {
            await this.closeServer(serverId).catch(() => undefined);
          }
          throw retryError;
        }
      }
      throw error;
    }
  }

  async callTool(
    serverId: string,
    configuration: Record<string, unknown>,
    encryptionKey: string,
    name: string,
    argumentsValue: Record<string, unknown>,
    signal?: AbortSignal,
    options?: { replaySafe?: boolean },
  ) {
    const invoke = async (conn: McpConnection) => {
      const result = conn.legacy
        ? await (conn.client as LegacyClient).callTool(
            { name, arguments: argumentsValue },
            { signal, timeout: conn.timeoutMs },
          )
        : await (conn.client as McpClient).callTool(
            name,
            argumentsValue,
            { signal, timeoutMs: conn.timeoutMs },
          );
      this.touchConnection(serverId, conn);
      return normalizeMcpCallResult(result);
    };

    const { connection, reused } = await this.acquireConnection(
      serverId,
      configuration,
      encryptionKey,
    );
    try {
      return await invoke(connection);
    } catch (error) {
      if (!(error instanceof McpConnectionSuperseded))
        await this.closeServer(serverId).catch(() => undefined);
      const canReconnectRetry =
        reused &&
        !signal?.aborted &&
        (isPreExecutionDisconnectError(error) ||
          (options?.replaySafe === true && isTransportDisconnectError(error)));
      if (canReconnectRetry) {
        const fresh = await this.acquireConnection(serverId, configuration, encryptionKey);
        try {
          return await invoke(fresh.connection);
        } catch (retryError) {
          if (!(retryError instanceof McpConnectionSuperseded))
            await this.closeServer(serverId).catch(() => undefined);
          throw retryError;
        }
      }
      throw error;
    }
  }

  async closeServer(serverId: string) {
    this.revisions.set(serverId, Symbol(serverId));
    const connection = this.connections.get(serverId);
    this.connections.delete(serverId);
    if (connection) {
      this.disposeConnection(connection);
      await connection.client.close().catch(() => undefined);
    }
  }

  async close() {
    this.closing = true;
    const ids = [...this.connections.keys()];
    await Promise.allSettled(ids.map((id) => this.closeServer(id)));
    await Promise.allSettled([...this.connecting.values()]);
  }
}

const sharedManager = new McpConnectionManager();

export function mcpConnectionManager() {
  return sharedManager;
}
