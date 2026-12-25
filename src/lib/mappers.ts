import {
  ApiProject,
  ApiProvider,
  ApiSession,
  EXECUTION_STATE_LABELS,
  formatRelativeTime,
  formatShortTime,
} from '../types/api';
import {
  ExecutionState,
  LlmProviderConfig,
  ProjectRecord,
  SessionItem,
} from '../types/sentinelforge';

export function mapApiProjectToRecord(p: ApiProject): ProjectRecord {
  const allowedTargets = Array.from(
    new Set(
      [
        ...(p.endpoint ? [p.endpoint.trim()] : []),
        ...((p.allowedTargets || []).map((item) => item.trim())),
      ].filter(Boolean)
    )
  );
  return {
    id: p.id,
    name: p.name,
    endpoint: p.endpoint || allowedTargets[0] || '',
    allowedTargets,
    visibility: p.visibility || 'workspace',
    memberIds: p.memberIds || [],
    goal: p.goal || '',
    constraints: p.constraints || '',
    remark: p.remark || '',
    updatedText: `${formatRelativeTime(p.updatedAt || p.createdAt)}更新`,
    archived: Boolean(p.archived),
    findingsCount: p.findingsCount,
    highCritFindingsCount: p.highCritFindingsCount,
    factsCount: p.factsCount,
    sessionsCount: p.sessionsCount,
    createdBy: p.createdBy,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export function mapApiSessionToItem(
  s: ApiSession,
  projectsById: Map<string, ProjectRecord>
): SessionItem {
  const proj = s.projectId ? projectsById.get(s.projectId) : undefined;
  const status: ExecutionState = s.latestRun?.status || 'success';
  const statusLabel = s.archived
    ? '历史归档'
    : s.latestRun
    ? EXECUTION_STATE_LABELS[status] || status
    : '就绪';
  const subtitle = s.latestRun?.error
    ? s.latestRun.error
    : s.latestRun?.content
    ? s.latestRun.content
    : s.latestRun?.output
    ? s.latestRun.output
    : proj
    ? `所属项目: ${proj.name}`
    : '独立安全评估会话';

  return {
    id: s.id,
    title: s.title,
    subtitle,
    project: proj ? proj.name : '独立安全与专项',
    projectId: s.projectId,
    group: s.projectId ? 'project' : 'standalone',
    status,
    statusLabel,
    timeLabel: formatShortTime(s.latestRun?.updatedAt || s.updatedAt || s.createdAt),
    pinned: Boolean(s.pinned),
    archived: Boolean(s.archived),
    prompt: s.latestRun?.content || undefined,
    model: s.latestRun?.modelId || undefined,
    agent: s.latestRun?.agentId || undefined,
    approvalPolicy: s.approvalPolicy || 'full',
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    latestRun: s.latestRun || null,
  };
}

function getProviderAvatarMeta(protocol: ApiProvider['protocol'], name: string) {
  const lower = name.toLowerCase();
  if (lower.includes('deepseek')) {
    return { avatarText: 'DS', avatarBg: 'bg-blue-600' };
  }
  if (protocol === 'anthropic' || lower.includes('claude')) {
    return { avatarText: 'AN', avatarBg: 'bg-indigo-600' };
  }
  if (protocol === 'azure' || lower.includes('azure')) {
    return { avatarText: 'AZ', avatarBg: 'bg-sky-600' };
  }
  return { avatarText: 'OA', avatarBg: 'bg-emerald-600' };
}

export function mapApiProviderToConfig(p: ApiProvider): LlmProviderConfig {
  const { avatarText, avatarBg } = getProviderAvatarMeta(p.protocol, p.name);
  const rtt =
    typeof p.latencyMs === 'number'
      ? `${p.latencyMs}ms`
      : p.lastCheckOk === true
      ? '连通正常'
      : p.lastCheckOk === false
      ? '探测异常'
      : '未探测';

  return {
    id: p.id,
    name: p.name,
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    apiVersion: p.apiVersion || '2024-10-21',
    key: '',
    keyMasked: p.keyMasked || (p.hasKey ? '••••••••' : '未配置密钥'),
    hasKey: Boolean(p.hasKey),
    isDefault: Boolean(p.isDefault),
    enabled: Boolean(p.enabled),
    avatarText,
    avatarBg,
    rtt,
    lastCheckedAt: p.lastCheckedAt ?? null,
    lastCheckOk: p.lastCheckOk ?? null,
    lastCheckMessage: p.lastCheckMessage ?? null,
    latencyMs: p.latencyMs ?? null,
    models: (p.models || []).map((m) => ({
      id: m.id,
      alias: m.alias || m.id,
      tokens: m.tokens || 128000,
      isDefault: Boolean(m.isDefault),
      enabled: m.enabled !== false,
      desc: m.desc || '',
      reasoningMode: m.reasoningMode || 'auto',
      thinkingFormat: m.thinkingFormat || 'auto',
    })),
    customHeaders: (p.customHeaders || []).map((h) => ({
      name: h.name,
      value: h.value,
    })),
  };
}
