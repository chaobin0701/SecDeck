import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

function matchesAddress(address: string, scope: string): boolean {
  if (!scope.includes('/')) return address === scope;
  try {
    const [network, bits] = ipaddr.parseCIDR(scope);
    const candidate = ipaddr.parse(address);
    return candidate.kind() === network.kind() && candidate.match(network, bits);
  } catch {
    return false;
  }
}
export async function resolveTarget(
  target: string,
  scopes: string[],
  knownAddresses?: Array<{ address: string; family: number }>,
  enforceScope = true,
) {
  const url = new URL(target.includes('://') ? target : `http://${target}`);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('目标必须是无嵌入凭证的 HTTP 或 HTTPS 地址');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const addresses =
    knownAddresses ??
    (isIP(hostname)
      ? [{ address: hostname, family: isIP(hostname) }]
      : await lookup(hostname, { all: true }));
  if (!addresses.length) throw new Error('无法解析目标主机地址');
  if (!enforceScope) return { url, hostname, addresses };
  const directMatch = scopes.some((scope) => {
    if (scope.startsWith('*.'))
      return hostname.endsWith(scope.slice(1)) && hostname !== scope.slice(2);
    if (isIP(scope) || (/^.+\/\d+$/.test(scope) && !scope.includes('://'))) return false;
    try {
      const allowed = new URL(scope.includes('://') ? scope : `http://${scope}`);
      const sameHost = allowed.hostname === url.hostname;
      if (!scope.includes('://')) return sameHost && (!allowed.port || allowed.port === url.port);
      const path = allowed.pathname.replace(/\/$/, '');
      return (
        sameHost &&
        allowed.protocol === url.protocol &&
        allowed.port === url.port &&
        (!path || url.pathname === path || url.pathname.startsWith(`${path}/`))
      );
    } catch {
      return false;
    }
  });
  if (
    !addresses.length ||
    (!directMatch &&
      !addresses.every((candidate) =>
        scopes.some((scope) => matchesAddress(candidate.address, scope)),
      ))
  )
    throw new Error('目标超出项目允许的测试范围');
  return { url, hostname, addresses };
}

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        /authorization|cookie|password|secret|api.?key|token/i.test(key)
          ? '[REDACTED]'
          : redact(item),
      ]),
    );
  return value;
}

/** Historical endpoint-only projects use their entry address as the initial scope. */
export function getProjectScope(project?: {
  endpoint?: string | null;
  allowedTargets?: string[] | null;
} | null): string[] {
  const targets = (project?.allowedTargets ?? []).map((target) => target.trim()).filter(Boolean);
  if (targets.length) return [...new Set(targets)];
  const endpoint = project?.endpoint?.trim();
  return endpoint ? [endpoint] : [];
}
