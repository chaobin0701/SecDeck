import type { FastifyRequest } from 'fastify';

function firstHeader(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function isLoopbackAddress(address: string | undefined) {
  const normalized = address?.replace(/^::ffff:/, '');
  return normalized === '127.0.0.1' || normalized === '::1';
}

function parseOrigin(protocol: string, host: string | undefined) {
  if (!host || /[\s/\\?#]/.test(host)) return undefined;
  try {
    const url = new URL(`${protocol}://${host}`);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function resolveRequestOrigin(request: FastifyRequest, fallbackOrigin: string) {
  const host = request.headers.host;
  const trustedForwardedProtocol = isLoopbackAddress(request.socket.remoteAddress)
    ? firstHeader(request.headers['x-forwarded-proto'])
    : undefined;
  const protocol =
    trustedForwardedProtocol === 'http' || trustedForwardedProtocol === 'https'
      ? trustedForwardedProtocol
      : request.protocol;
  return parseOrigin(protocol, host) ?? fallbackOrigin;
}

export function isTrustedBrowserOrigin(request: FastifyRequest, trustedOrigins: string[]) {
  const origin = request.headers.origin;
  if (!origin) return false;
  if (trustedOrigins.includes(origin)) return true;

  // The API only listens on loopback in the local and tunneled deployment.
  // A matching Host/Origin from that proxy is the currently served site.
  if (!isLoopbackAddress(request.socket.remoteAddress)) return false;
  const originUrl = parseOrigin('https', origin.replace(/^https?:\/\//, ''));
  return originUrl === origin && new URL(origin).host === request.headers.host;
}
