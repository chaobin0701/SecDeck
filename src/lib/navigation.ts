import type { PrimaryNavRoute } from '../types/sentinelforge';

export const ROUTE_PATHS: Record<PrimaryNavRoute, string> = {
  dashboard: '/',
  dialogue: '/sessions',
  projects: '/projects',
  tools: '/tools',
  mcp: '/mcp',
  skills: '/skills',
  agents: '/agents',
  'report-templates': '/settings/report-templates',
  'settings-providers': '/settings/providers',
  'settings-permissions': '/settings/permissions',
  'settings-storage': '/settings/storage',
  'settings-usage': '/settings/usage',
  'settings-runtime': '/settings/runtime',
  'settings-project-templates': '/settings/project-templates',
  'settings-audit': '/settings/audit',
  'settings-debug': '/settings/debug',
  'settings-archived-sessions': '/settings/archived-sessions',
};

const PRIMARY_ROUTE_PATHS: Array<[string, PrimaryNavRoute]> = [
  ['/sessions', 'dialogue'],
  ['/projects-split', 'projects'],
  ['/projects', 'projects'],
  ['/settings/report-templates', 'report-templates'],
  ['/tools', 'tools'],
  ['/mcp', 'mcp'],
  ['/skills', 'skills'],
  ['/agents', 'agents'],
  ['/settings/providers', 'settings-providers'],
  ['/settings/permissions', 'settings-permissions'],
  ['/settings/storage', 'settings-storage'],
  ['/settings/usage', 'settings-usage'],
  ['/settings/runtime', 'settings-runtime'],
  ['/settings/project-templates', 'settings-project-templates'],
  ['/settings/audit', 'settings-audit'],
  ['/settings/debug', 'settings-debug'],
  ['/settings/archived-sessions', 'settings-archived-sessions'],
];

export function primaryRouteFromPath(pathname: string): PrimaryNavRoute {
  const match = PRIMARY_ROUTE_PATHS.find(
    ([path]) => pathname === path || pathname.startsWith(`${path}/`)
  );
  return match?.[1] ?? 'dashboard';
}

export function isSystemRoute(route: PrimaryNavRoute): boolean {
  return (
    route.startsWith('settings-') ||
    route === 'report-templates' ||
    route === 'tools' ||
    route === 'mcp' ||
    route === 'skills' ||
    route === 'agents'
  );
}

export function sanitizeReturnTo(rawValue: string | null | undefined): string | null {
  if (!rawValue) return null;
  const value = rawValue.trim();
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return null;
  }

  try {
    const target = new URL(value, window.location.origin);
    if (target.origin !== window.location.origin || target.pathname === '/login') {
      return null;
    }
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}

export function currentInternalPath(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

export function loginPathForCurrentLocation(): string {
  return `/login?returnTo=${encodeURIComponent(currentInternalPath())}`;
}

export type ProjectTabKey =
  | 'sessions'
  | 'broadcast'
  | 'vulns'
  | 'graph'
  | 'intelligence'
  | 'files'
  | 'reports';

export const PROJECT_TAB_KEYS: readonly ProjectTabKey[] = [
  'sessions',
  'broadcast',
  'vulns',
  'graph',
  'intelligence',
  'files',
  'reports',
] as const;

export function normalizeProjectTab(raw?: string | null): ProjectTabKey {
  if (!raw) return 'sessions';
  const normalized = raw.trim().toLowerCase();
  if ((PROJECT_TAB_KEYS as readonly string[]).includes(normalized)) {
    return normalized as ProjectTabKey;
  }
  if (normalized === 'facts') return 'graph';
  if (normalized === 'intel') return 'intelligence';
  if (normalized === 'overview' || normalized === 'settings') return 'sessions';
  return 'sessions';
}

export function projectPath(
  projectId: string,
  tab: ProjectTabKey | 'overview' | 'facts' | 'settings' = 'sessions',
  extra?: URLSearchParams
): string {
  const safeTab = normalizeProjectTab(tab);
  const params = new URLSearchParams(extra);
  params.delete('tab');
  const query = params.toString();
  const base = `/projects/${encodeURIComponent(projectId)}/${safeTab}`;
  return query ? `${base}?${query}` : base;
}

export function projectFindingPath(projectId: string, findingId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/vulns/${encodeURIComponent(findingId)}`;
}

export function projectReportPath(projectId: string, reportId: string): string {
  return `/projects/${encodeURIComponent(projectId)}/reports/${encodeURIComponent(reportId)}`;
}

export function sessionPath(
  sessionId?: string | null,
  projectId?: string | null,
  extra?: URLSearchParams
): string {
  const path = sessionId ? `/sessions/${encodeURIComponent(sessionId)}` : '/sessions';
  const params = new URLSearchParams(extra);
  if (projectId) {
    params.set('project', projectId);
  } else if (!extra?.has('project')) {
    params.delete('project');
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

const LAST_SESSION_STORAGE_KEY = 'sentinel-forge:last-session';

export interface SavedLastSession {
  sessionId: string;
  projectId?: string | null;
}

export function saveLastSession(sessionId: string, projectId?: string | null): void {
  if (!sessionId) return;
  try {
    const payload: SavedLastSession = {
      sessionId,
      projectId: projectId ?? null,
    };
    localStorage.setItem(LAST_SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

export function loadLastSession(): SavedLastSession | null {
  try {
    const raw = localStorage.getItem(LAST_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedLastSession>;
    if (typeof parsed?.sessionId === 'string' && parsed.sessionId.trim()) {
      return {
        sessionId: parsed.sessionId.trim(),
        projectId: typeof parsed.projectId === 'string' ? parsed.projectId : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearLastSession(onlyIfSessionId?: string): void {
  try {
    if (onlyIfSessionId) {
      const current = loadLastSession();
      if (current?.sessionId !== onlyIfSessionId) return;
    }
    localStorage.removeItem(LAST_SESSION_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

const LAST_SYSTEM_PATH_STORAGE_KEY = 'sentinel-forge:last-system-path';
const LAST_PROJECT_LOCATION_STORAGE_KEY = 'sentinel-forge:last-project-location';

export interface SavedLastProjectLocation {
  projectId: string;
  tab: ProjectTabKey;
}

export function saveLastSystemPath(path: string): void {
  const safe = sanitizeReturnTo(path);
  if (!safe) return;
  const pathname = safe.split('?')[0]?.split('#')[0] || safe;
  if (!isSystemRoute(primaryRouteFromPath(pathname))) return;
  try {
    localStorage.setItem(LAST_SYSTEM_PATH_STORAGE_KEY, safe);
  } catch {
    // ignore storage errors
  }
}

export function loadLastSystemPath(): string | null {
  try {
    const raw = localStorage.getItem(LAST_SYSTEM_PATH_STORAGE_KEY);
    const safe = sanitizeReturnTo(raw);
    if (!safe) return null;
    const pathname = safe.split('?')[0]?.split('#')[0] || safe;
    return isSystemRoute(primaryRouteFromPath(pathname)) ? safe : null;
  } catch {
    return null;
  }
}

export function saveLastProjectLocation(projectId: string, tab: ProjectTabKey): void {
  if (!projectId) return;
  try {
    const payload: SavedLastProjectLocation = {
      projectId,
      tab: normalizeProjectTab(tab),
    };
    localStorage.setItem(LAST_PROJECT_LOCATION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

export function loadLastProjectLocation(): SavedLastProjectLocation | null {
  try {
    const raw = localStorage.getItem(LAST_PROJECT_LOCATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedLastProjectLocation>;
    if (typeof parsed?.projectId === 'string' && parsed.projectId.trim()) {
      return {
        projectId: parsed.projectId.trim(),
        tab: normalizeProjectTab(parsed.tab),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearLastProjectLocation(onlyIfProjectId?: string): void {
  try {
    if (onlyIfProjectId) {
      const current = loadLastProjectLocation();
      if (current?.projectId !== onlyIfProjectId) return;
    }
    localStorage.removeItem(LAST_PROJECT_LOCATION_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}
