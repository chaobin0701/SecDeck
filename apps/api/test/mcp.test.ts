import { describe, expect, it, vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import {
  LATEST_PROTOCOL_VERSION,
  McpClient,
  isJsonRpcRequest,
} from '@earendil-works/pi-mcp';
import { createInMemoryTransportPair } from '@earendil-works/pi-mcp/testing';
import {
  McpConnectionManager,
  formatMcpError,
  mcpConnectionDigest,
  mcpToolResource,
  normalizeMcpCallResult,
  normalizeMcpTool,
  type OpenedMcpConnection,
} from '../src/tools/mcp.js';

function connection(client: Record<string, unknown>): OpenedMcpConnection {
  return {
    client: client as unknown as McpClient,
    legacy: false,
    timeoutMs: 1000,
  };
}

async function readJsonBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    jsonrpc: '2.0';
    id?: string | number;
    method?: string;
    params?: Record<string, unknown>;
  };
}

function writeJsonRpc(response: ServerResponse, id: string | number, result: unknown) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
}

function initializeResult() {
  return {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: { tools: {} },
    serverInfo: { name: 'mcp-test-fixture', version: '1.0.0' },
  };
}

async function startHttpFixture(
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
) {
  const server = createServer((request, response) => {
    void handler(request, response).catch((error) => {
      response.writeHead(500, { 'content-type': 'text/plain' });
      response.end(error instanceof Error ? error.message : 'fixture failed');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('MCP fixture did not bind a TCP port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

describe('McpConnectionManager', () => {
  it('discovers and calls tools through the official Stdio transport', async () => {
    const serverScript = String.raw`
      let buffer = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        buffer += chunk;
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline < 0) break;
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          const message = JSON.parse(line);
          if (message.id === undefined) continue;
          let result;
          if (message.method === "initialize") {
            result = {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "stdio-fixture", version: "1.0.0" }
            };
          } else if (message.method === "tools/list") {
            result = {
              tools: [{
                name: "stdio_tool",
                description: "Stdio fixture",
                inputSchema: { type: "object", properties: {} }
              }]
            };
          } else if (message.method === "tools/call") {
            result = {
              content: [{ type: "text", text: "stdio result" }],
              structuredContent: { transport: "stdio" }
            };
          } else {
            result = {};
          }
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result
          }) + "\n");
        }
      });
    `;
    const manager = new McpConnectionManager();
    const configuration = {
      transport: 'stdio',
      command: process.execPath,
      args: ['-e', serverScript],
      timeoutSec: 5,
    };

    const tools = await manager.listTools('stdio-server', configuration, 'key');
    const result = await manager.callTool(
      'stdio-server',
      configuration,
      'key',
      'stdio_tool',
      {},
    );

    expect(tools.map((tool) => tool.name)).toEqual(['stdio_tool']);
    expect(result).toMatchObject({
      content: [{ type: 'text', text: 'stdio result' }],
      structuredContent: { transport: 'stdio' },
    });
    await manager.close();
  });

  it('uses the official Streamable HTTP transport', async () => {
    let initializations = 0;
    const fixture = await startHttpFixture(async (request, response) => {
      if (request.method === 'GET') {
        response.writeHead(405);
        response.end();
        return;
      }
      if (request.method !== 'POST') {
        response.writeHead(404);
        response.end();
        return;
      }
      const message = await readJsonBody(request);
      if (message.id === undefined) {
        response.writeHead(202);
        response.end();
        return;
      }
      if (message.method === 'initialize') {
        initializations += 1;
        writeJsonRpc(response, message.id, initializeResult());
      } else if (message.method === 'tools/list') {
        writeJsonRpc(response, message.id, {
          tools: [
            {
              name: 'http_tool',
              description: 'Streamable HTTP fixture',
              inputSchema: { type: 'object', properties: {} },
              annotations: {
                readOnlyHint: true,
                destructiveHint: false,
                idempotentHint: true,
              },
            },
          ],
        });
      } else if (message.method === 'tools/call') {
        writeJsonRpc(response, message.id, {
          content: [{ type: 'text', text: 'http result' }],
          structuredContent: { transport: 'http' },
        });
      } else {
        writeJsonRpc(response, message.id, {});
      }
    });
    const manager = new McpConnectionManager();
    const configuration = {
      transport: 'http',
      url: fixture.url,
      timeoutSec: 5,
    };
    try {
      const tools = await manager.listTools('http-server', configuration, 'key');
      const result = await manager.callTool(
        'http-server',
        configuration,
        'key',
        'http_tool',
        {},
      );
      await manager.listTools('http-server', configuration, 'key');

      expect(tools.map((tool) => tool.name)).toEqual(['http_tool']);
      expect(result.structuredContent).toEqual({ transport: 'http' });
      expect(initializations).toBe(1);
    } finally {
      await manager.close();
      await fixture.close();
    }
  });

  it('keeps the legacy SSE adapter and aggregates its tool pages', async () => {
    const cursors: Array<string | undefined> = [];
    let stream: ServerResponse | undefined;
    const fixture = await startHttpFixture(async (request, response) => {
      if (request.method === 'GET' && request.url?.startsWith('/sse')) {
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        response.write('event: endpoint\ndata: /messages?sessionId=fixture\n\n');
        stream = response;
        return;
      }
      if (request.method === 'POST' && request.url?.startsWith('/messages')) {
        const message = await readJsonBody(request);
        response.writeHead(202);
        response.end();
        if (message.id === undefined || !stream) return;
        const params = message.params as { cursor?: unknown } | undefined;
        cursors.push(
          typeof params?.cursor === 'string' ? params.cursor : undefined,
        );
        let result: unknown;
        if (message.method === 'initialize') {
          result = initializeResult();
        } else if (message.method === 'tools/list') {
          result =
            params?.cursor === 'sse-page-2'
              ? {
                  tools: [
                    {
                      name: 'sse_page_two',
                      inputSchema: { type: 'object' },
                    },
                  ],
                }
              : {
                  tools: [
                    {
                      name: 'sse_page_one',
                      inputSchema: { type: 'object' },
                    },
                  ],
                  nextCursor: 'sse-page-2',
                };
        } else if (message.method === 'tools/call') {
          result = {
            content: [{ type: 'text', text: 'sse result' }],
          };
        } else {
          result = {};
        }
        stream.write(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result,
          })}\n\n`,
        );
        return;
      }
      response.writeHead(404);
      response.end();
    });
    const manager = new McpConnectionManager();
    const configuration = {
      transport: 'sse',
      url: `${fixture.url}/sse`,
      timeoutSec: 5,
    };
    try {
      const tools = await manager.listTools('sse-server', configuration, 'key');
      const result = await manager.callTool(
        'sse-server',
        configuration,
        'key',
        'sse_page_one',
        {},
      );

      expect(tools.map((tool) => tool.name)).toEqual([
        'sse_page_one',
        'sse_page_two',
      ]);
      expect(result.content).toEqual([{ type: 'text', text: 'sse result' }]);
      expect(cursors).toEqual([
        undefined,
        undefined,
        'sse-page-2',
        undefined,
      ]);
    } finally {
      await manager.close();
      stream?.destroy();
      await fixture.close();
    }
  });

  it('returns every tool page through the official paginated client', async () => {
    const { client: clientTransport, server } =
      createInMemoryTransportPair();
    const cursors: Array<string | undefined> = [];
    const client = new McpClient({
      name: 'SentinelForge test',
      version: '1.0.0',
    });
    server.onMessage(async (message) => {
      if (!isJsonRpcRequest(message)) return;
      if (message.method === 'initialize') {
        await server.send({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'pagination-fixture', version: '1.0.0' },
          },
        });
        return;
      }
      if (message.method === 'tools/list') {
        const params = message.params as
          | { cursor?: unknown }
          | undefined;
        const cursor =
          typeof params?.cursor === 'string' ? params.cursor : undefined;
        cursors.push(cursor);
        await server.send({
          jsonrpc: '2.0',
          id: message.id,
          result:
            cursor === 'page-2'
              ? {
                  tools: [
                    {
                      name: 'page-two',
                      inputSchema: { type: 'object' },
                    },
                  ],
                }
              : {
                  tools: [
                    {
                      name: 'page-one',
                      inputSchema: { type: 'object' },
                    },
                  ],
                  nextCursor: 'page-2',
                },
        });
      }
    });
    await server.start();
    await client.connect(clientTransport);

    const manager = new McpConnectionManager(async () => ({
      client,
      legacy: false,
      timeoutMs: 1000,
    }));
    const tools = await manager.listTools(
      'server-a',
      { transport: 'http', url: 'https://mcp.example.test', timeoutSec: 10 },
      'key',
    );

    expect(tools.map((tool) => tool.name)).toEqual(['page-one', 'page-two']);
    expect(cursors).toEqual([undefined, 'page-2']);
    await manager.close();
  });

  it('merges concurrent connects and reuses a healthy connection', async () => {
    const listTools = vi.fn(async () => ({ tools: [{ name: 'scan' }] }));
    const close = vi.fn(async () => undefined);
    const opener = vi.fn(async () => {
      await delay(20);
      return connection({ listTools, close });
    });
    const manager = new McpConnectionManager(opener);
    const configuration = {
      transport: 'http',
      url: 'https://mcp.example.test',
      timeoutSec: 10,
    };

    await Promise.all([
      manager.listTools('server-a', configuration, 'key'),
      manager.listTools('server-a', configuration, 'key'),
    ]);
    await manager.listTools('server-a', configuration, 'key');

    expect(opener).toHaveBeenCalledTimes(1);
    expect(listTools).toHaveBeenCalledTimes(3);
    await manager.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('invalidates a connection when the canonical configuration changes', async () => {
    const closeFirst = vi.fn(async () => undefined);
    const closeSecond = vi.fn(async () => undefined);
    const opener = vi
      .fn()
      .mockResolvedValueOnce(
        connection({
          listTools: vi.fn(async () => ({ tools: [] })),
          close: closeFirst,
        }),
      )
      .mockResolvedValueOnce(
        connection({
          listTools: vi.fn(async () => ({ tools: [] })),
          close: closeSecond,
        }),
      );
    const manager = new McpConnectionManager(opener);

    await manager.listTools(
      'server-a',
      { transport: 'http', url: 'https://one.example.test', timeoutSec: 10 },
      'key',
    );
    await manager.listTools(
      'server-a',
      { timeoutSec: 10, url: 'https://two.example.test', transport: 'http' },
      'key',
    );

    expect(opener).toHaveBeenCalledTimes(2);
    expect(closeFirst).toHaveBeenCalledTimes(1);
    await manager.close();
    expect(closeSecond).toHaveBeenCalledTimes(1);
  });

  it('passes official structured results and closes a failed connection', async () => {
    const close = vi.fn(async () => undefined);
    const callTool = vi.fn(async () => ({
      content: [
        { type: 'text', text: 'summary' },
        {
          type: 'image',
          data: 'aGVsbG8=',
          mimeType: 'image/png',
        },
      ],
      structuredContent: { count: 2 },
      isError: false,
      _meta: { source: 'fixture' },
    }));
    const manager = new McpConnectionManager(async () =>
      connection({ callTool, close }),
    );

    const result = await manager.callTool(
      'server-a',
      { transport: 'http', url: 'https://mcp.example.test', timeoutSec: 10 },
      'key',
      'scan',
      { target: 'https://target.example.test' },
    );

    expect(result).toMatchObject({
      content: [
        { type: 'text', text: 'summary' },
        { type: 'image', mimeType: 'image/png' },
      ],
      structuredContent: { count: 2 },
      isError: false,
      _meta: { source: 'fixture' },
    });
    expect(callTool).toHaveBeenCalledWith(
      'scan',
      { target: 'https://target.example.test' },
      expect.objectContaining({ timeoutMs: 1000 }),
    );
    await manager.close();
  });

  it('auto-reaps idle stdio connections and transparently reconnects on next call', async () => {
    const closeFirst = vi.fn(async () => undefined);
    const closeSecond = vi.fn(async () => undefined);
    const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }));
    const opener = vi
      .fn()
      .mockResolvedValueOnce({
        ...connection({ callTool, close: closeFirst }),
        transport: 'stdio' as const,
      })
      .mockResolvedValueOnce({
        ...connection({ callTool, close: closeSecond }),
        transport: 'stdio' as const,
      });
    const manager = new McpConnectionManager(opener, { stdioIdleTimeoutMs: 40 });
    const cfg = { transport: 'stdio', command: 'node', args: ['-v'], timeoutSec: 5 };

    await manager.callTool('stdio-idle', cfg, 'key', 'ping_tool', {});
    expect(manager.getRuntimeStatus('stdio-idle').state).toBe('connected');

    await delay(90);
    expect(closeFirst).toHaveBeenCalledTimes(1);
    expect(manager.getRuntimeStatus('stdio-idle').state).toBe('idle');

    // Ping with onlyIfConnected should NOT wake a sleeping stdio server.
    const skipped = await manager.ping('stdio-idle', cfg, 'key', { onlyIfConnected: true });
    expect(skipped.skipped).toBe(true);
    expect(opener).toHaveBeenCalledTimes(1);

    // Subsequent tool call transparently respawns.
    await manager.callTool('stdio-idle', cfg, 'key', 'ping_tool', {});
    expect(opener).toHaveBeenCalledTimes(2);
    await manager.close();
    expect(closeSecond).toHaveBeenCalledTimes(1);
  });

  it('self-heals a reused connection when a pre-execution transport disconnect occurs', async () => {
    const closeFirst = vi.fn(async () => undefined);
    const closeSecond = vi.fn(async () => undefined);
    const callFirst = vi
      .fn()
      .mockResolvedValueOnce({ content: [{ type: 'text', text: 'first-ok' }] })
      .mockRejectedValueOnce(new Error('write EPIPE: connection closed'));
    const callSecond = vi.fn(async () => ({ content: [{ type: 'text', text: 'recovered' }] }));
    const opener = vi
      .fn()
      .mockResolvedValueOnce(connection({ callTool: callFirst, close: closeFirst }))
      .mockResolvedValueOnce(connection({ callTool: callSecond, close: closeSecond }));

    const manager = new McpConnectionManager(opener);
    const cfg = { transport: 'http', url: 'https://mcp.example.test', timeoutSec: 5 };

    const first = await manager.callTool('self-heal', cfg, 'key', 'scan', {});
    expect(first.content).toEqual([{ type: 'text', text: 'first-ok' }]);

    const second = await manager.callTool('self-heal', cfg, 'key', 'scan', {});
    expect(second.content).toEqual([{ type: 'text', text: 'recovered' }]);
    expect(opener).toHaveBeenCalledTimes(2);
    expect(closeFirst).toHaveBeenCalledTimes(1);
    await manager.close();
  });

  it('evicts immediately on onClose and forwards notifications/tools/list_changed', async () => {
    let closeCb: (() => void) | undefined;
    let notifyCb: ((params: unknown) => void) | undefined;
    const onToolsListChanged = vi.fn();
    const opener = vi.fn(async () =>
      connection({
        listTools: vi.fn(async () => []),
        close: vi.fn(async () => undefined),
        onClose: (cb: () => void) => {
          closeCb = cb;
          return () => undefined;
        },
        onNotification: (method: string, cb: (params: unknown) => void) => {
          if (method === 'notifications/tools/list_changed') notifyCb = cb;
          return () => undefined;
        },
      }),
    );

    const manager = new McpConnectionManager(opener, { onToolsListChanged });
    const cfg = { transport: 'http', url: 'https://mcp.example.test', timeoutSec: 5 };
    await manager.listTools('notify-srv', cfg, 'key');
    expect(manager.getRuntimeStatus('notify-srv').state).toBe('connected');

    notifyCb?.({});
    expect(onToolsListChanged).toHaveBeenCalledWith('notify-srv');

    closeCb?.();
    expect(manager.getRuntimeStatus('notify-srv').state).toBe('idle');
    await manager.close();
  });

  it('ignores non-connection metadata in digest and formats sanitized error diagnostics', () => {
    const base = {
      transport: 'http',
      url: 'https://mcp.example.test',
      timeoutSec: 10,
      tools: [],
      health: { ok: true, message: 'old', checkedAt: '2026-01-01T00:00:00Z' },
    };
    const updatedMeta = {
      ...base,
      remark: 'updated remark',
      tools: [{ name: 't1' }],
      health: { ok: true, message: 'new', checkedAt: '2026-12-18T00:00:00Z' },
    };
    expect(mcpConnectionDigest(base)).toBe(mcpConnectionDigest(updatedMeta));

    const authErr = formatMcpError(new Error('HTTP 401 Unauthorized Bearer sk-supersecret12345'));
    expect(authErr.code).toBe('AUTH_FAILED');
    expect(authErr.message).not.toContain('sk-supersecret12345');

    const enoent = formatMcpError(Object.assign(new Error('spawn npx ENOENT'), { code: 'ENOENT' }));
    expect(enoent.code).toBe('COMMAND_NOT_FOUND');
  });
});

describe('MCP tool normalization', () => {
  it('maps annotations to risk, approval and replay behavior', () => {
    const readTool = normalizeMcpTool({
      name: 'inspect',
      description: 'Inspect a target',
      inputSchema: { type: 'object', properties: {} },
      outputSchema: {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    });
    const managedRead = mcpToolResource('server-a', readTool, true);
    expect(managedRead.config).toMatchObject({
      adapter: 'mcp',
      executor: 'inspect',
      readOnly: true,
      requiresApproval: false,
      replaySafe: true,
      structuredOutputSchema: readTool.outputSchema,
      scopeRequired: false,
    });

    const destructive = normalizeMcpTool({
      name: 'delete',
      inputSchema: { type: 'object' },
      annotations: {
        readOnlyHint: true,
        destructiveHint: true,
        idempotentHint: true,
      },
    });
    const managedDestructive = mcpToolResource('server-a', destructive, true);
    expect(managedDestructive.config).toMatchObject({
      readOnly: true,
      requiresApproval: true,
      replaySafe: false,
    });
  });

  it('normalizes an empty or malformed legacy result without leaking it', () => {
    expect(normalizeMcpCallResult({ content: 'invalid' })).toEqual({
      content: [],
    });
  });
});
