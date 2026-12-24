import { ApiMcpRuntimeStatus, ApiResource, ApiToolManagement } from '../../types/api';

export interface ParsedMcpServer {
  id: string;
  name: string;
  enabled: boolean;
  transport: 'stdio' | 'http' | 'sse';
  url: string;
  command: string;
  args: string[];
  envVars: { key: string; value: string }[];
  timeoutSec: number;
  remark: string;
  tools: { name: string; description?: string; raw: unknown }[];
  health: {
    ok: boolean;
    message: string;
    checkedAt?: string;
    latencyMs?: number;
    code?: string;
  } | null;
  runtime?: ApiMcpRuntimeStatus;
  rawConfig: Record<string, unknown>;
}

export interface ParsedSkill {
  id: string;
  name: string;
  enabled: boolean;
  description: string;
  instructions: string;
  updatedAt: string;
  directory: string;
  entrypoint: string;
  digest: string;
  source: Record<string, unknown> | null;
}

export interface SkillTreeEntry {
  path: string;
  type: 'file' | 'directory';
  size: number;
  contentType: string;
  updatedAt: string;
}

export interface SkillFileValue {
  path: string;
  encoding: 'utf8' | 'base64';
  content: string;
  contentType: string;
  size: number;
  digest: string;
  updatedAt: string;
}

export interface ParsedAgent {
  id: string;
  name: string;
  enabled: boolean;
  description: string;
  instructions: string;
  useCorePrompt: boolean;
  agentRole: 'main' | 'sub';
  allowSubAgents: boolean;
  subAgentAccessMode: 'all' | 'selected';
  allowedSubAgentIds: string[];
  maxParallelWorkers: number;
  workerPreset: 'recon' | 'verify' | 'report';
  archived: boolean;
  enableWebSearch: boolean;
  thinkingLevel: 'off' | 'low' | 'medium' | 'high' | null;
  workerMaxSteps: number | null;
  workerTimeoutSec: number | null;
  wrapupPrompt: string;
  wrapupMaxTurns: number;
  timeoutWrapupPrompt: string;
  maxLoops: number | null;
  inferenceTimeout: number | null;
  updatedAt: string;
  rawConfig: Record<string, unknown>;
}

export interface ParsedTool {
  availability?: ApiResource['availability'];
  id: string;
  name: string;
  enabled: boolean;
  adapter: 'builtin' | 'native' | 'cli' | 'mcp';
  executor: string;
  description: string;
  parameters: Record<string, unknown>;
  requiresApproval: boolean;
  replaySafe: boolean;
  readOnly: boolean;
  timeoutSec: number;
  rateLimit: number;
  command: string[];
  serverId: string;
  scopeRequired: boolean;
  targetPaths: string[];
  management: ApiToolManagement;
  rawConfig: Record<string, unknown>;
}

export function unwrapList<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === 'object' && Array.isArray((res as { data?: unknown }).data)) {
    return (res as { data: T[] }).data;
  }
  return [];
}

export function formatBytes(bytes?: number | null): string {
  const value = typeof bytes === 'number' && Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  const scaled = value / Math.pow(1024, idx);
  return `${scaled >= 100 || idx === 0 ? scaled.toFixed(0) : scaled.toFixed(1)} ${units[idx]}`;
}
