import http from 'node:http';
import https from 'node:https';
import { resolveTarget } from '@sentinelforge/core';

export async function scopedHttp(
  argumentsValue: Record<string, unknown>,
  scope: string[],
  signal: AbortSignal,
  timeoutMs: number,
  historicalScope: string[] = scope,
) {
  let target = String(argumentsValue.url);
  const method = String(argumentsValue.method ?? 'GET').toUpperCase();
  for (let redirects = 0; redirects <= 5; redirects++) {
    const resolved = await resolveTarget(target, scope);
    await resolveTarget(target, historicalScope, resolved.addresses);
    const pinned = resolved.addresses[0];
    const result = await new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      body: string;
      truncated: boolean;
    }>((resolve, reject) => {
      const headers = { ...((argumentsValue.headers as Record<string, string>) ?? {}) };
      for (const key of Object.keys(headers))
        if (/^(host|connection|transfer-encoding|content-length)$/i.test(key)) delete headers[key];
      const request = (resolved.url.protocol === 'https:' ? https : http).request(
        resolved.url,
        {
          method,
          headers,
          signal,
          timeout: timeoutMs,
          lookup: (_hostname, options, callback) => {
            if (options.all) callback(null, [{ address: pinned.address, family: pinned.family }]);
            else callback(null, pinned.address, pinned.family);
          },
        },
        (response) => {
          let body = '';
          let bytes = 0;
          let truncated = false;
          response.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes <= 1024 * 1024) body += chunk.toString('utf8');
            else truncated = true;
          });
          response.once('end', () =>
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body,
              truncated,
            }),
          );
          response.once('error', reject);
        },
      );
      request.once('timeout', () => request.destroy(new Error('HTTP 请求超时')));
      request.once('error', reject);
      if (argumentsValue.body && !['GET', 'HEAD'].includes(method))
        request.write(String(argumentsValue.body));
      request.end();
    });
    if ([301, 302, 303, 307, 308].includes(result.status) && result.headers.location) {
      // Redirects with credentials or write methods need a new explicit tool call.
      if (
        !['GET', 'HEAD'].includes(method) ||
        Object.keys((argumentsValue.headers as object) ?? {}).length
      )
        return { ...result, url: target, redirectRequiresConfirmation: true };
      target = new URL(result.headers.location, target).href;
      continue;
    }
    return { ...result, url: target };
  }
  throw new Error('HTTP 重定向次数超过限制');
}
