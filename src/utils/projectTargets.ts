import { ProjectFactItem, ProjectVulnerabilityItem } from '../types/sentinelforge';

export function extractTargetHost(raw?: string | null): string {
  const value = (raw || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value.includes('://') ? value : `https://${value}`);
    const host = parsed.hostname.toLowerCase();
    if (!host) return '';
    return parsed.port && parsed.port !== '80' && parsed.port !== '443'
      ? `${host}:${parsed.port}`
      : host;
  } catch {
    const match = value.match(/(?:https?:\/\/)?([a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?::\d+)?|\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?)/);
    return match?.[1]?.toLowerCase() || '';
  }
}

export function extractHostFromVuln(vuln: ProjectVulnerabilityItem): string {
  return extractTargetHost(vuln.target);
}

export function extractHostFromFact(fact: ProjectFactItem, knownHosts: string[] = []): string {
  const haystack = `${fact.summary}\n${fact.body}`.toLowerCase();
  for (const host of knownHosts) {
    if (host && haystack.includes(host.toLowerCase())) {
      return host;
    }
  }
  const urlMatch = haystack.match(/https?:\/\/([a-z0-9.-]+(?::\d+)?)/i);
  if (urlMatch?.[1]) return urlMatch[1].toLowerCase();
  const bracketMatch = fact.summary.match(/^\[([^\]]+)\]/);
  if (bracketMatch?.[1]) {
    const host = extractTargetHost(bracketMatch[1]);
    if (host) return host;
  }
  return '';
}

export function parseTargetListInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,;，；]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}
