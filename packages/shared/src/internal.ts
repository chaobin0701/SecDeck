import { timingSafeEqual } from 'node:crypto';

export function validServiceToken(header: string | undefined, token: string) {
  const supplied = Buffer.from(header ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export async function internalFetch<T>(
  base: string,
  route: string,
  token: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(new URL(route, base), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Internal service returned HTTP ${response.status}`);
  return response.json() as Promise<T>;
}
