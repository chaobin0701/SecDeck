import { ProjectVulnerabilityItem } from '../types/sentinelforge';
import { VULN_SEVERITY_META, VULN_STATUS_META } from './projectMeta';

function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\r\n]+/g, '-')
    .replace(/\s+/g, '_')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 80);
  return cleaned || 'vulnerability';
}

export function buildVulnerabilityMarkdown(
  vuln: ProjectVulnerabilityItem,
  projectName?: string
): string {
  const severityLabel = VULN_SEVERITY_META[vuln.severity]?.label || vuln.severity;
  const statusLabel = VULN_STATUS_META[vuln.status]?.label || vuln.status;

  const lines: string[] = [
    `# ${vuln.title}`,
    '',
    `- **严重等级**：${severityLabel}`,
    `- **当前状态**：${statusLabel}`,
  ];

  if (projectName) lines.push(`- **所属项目**：${projectName}`);
  if (vuln.type) lines.push(`- **漏洞类型**：${vuln.type}`);
  if (vuln.target) lines.push(`- **影响目标**：\`${vuln.target}\``);
  if (vuln.created_at) lines.push(`- **创建时间**：${vuln.created_at}`);
  if (vuln.updated_at) lines.push(`- **更新时间**：${vuln.updated_at}`);

  const sections: Array<{ label: string; value?: string | null }> = [
    { label: '漏洞描述', value: vuln.description },
    { label: '前置条件', value: vuln.preconditions },
    { label: '复现步骤', value: vuln.reproduction_steps },
    { label: '验证证据', value: vuln.evidence },
    { label: '危害影响', value: vuln.impact },
    { label: '修复建议', value: vuln.recommendation },
    { label: '复测记录', value: vuln.retest_notes },
  ];

  for (const sec of sections) {
    if (sec.value && sec.value.trim()) {
      lines.push('', `## ${sec.label}`, '', sec.value.trim());
    }
  }

  lines.push('');
  return lines.join('\n');
}

function triggerTextDownload(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function downloadVulnerabilityMarkdown(
  vuln: ProjectVulnerabilityItem,
  projectName?: string
) {
  const md = buildVulnerabilityMarkdown(vuln, projectName);
  const base = sanitizeFilename(vuln.title);
  triggerTextDownload(md, `${base}.md`, 'text/markdown;charset=utf-8');
}

export function downloadVulnerabilityJson(
  vuln: ProjectVulnerabilityItem,
  projectName?: string
) {
  const payload = {
    exportedAt: new Date().toISOString(),
    projectName: projectName || undefined,
    vulnerability: vuln,
  };
  const base = sanitizeFilename(vuln.title);
  triggerTextDownload(
    JSON.stringify(payload, null, 2),
    `${base}.json`,
    'application/json;charset=utf-8'
  );
}
