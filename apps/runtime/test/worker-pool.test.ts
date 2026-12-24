import { describe, expect, it } from 'vitest';
import {
  extractHostCapabilityLines,
  isWorkerToolAllowed,
  parseWorkerStructuredReply,
  resolveSubAgentPreset,
} from '../src/worker-pool.js';

describe('worker-pool', () => {
  it('exposes full core capabilities to workers while blocking recursion and main-UI controls', () => {
    for (const allowed of [
      'read',
      'write',
      'edit',
      'bash',
      'powershell',
      'browser_navigate',
      'browser_interact',
      'browser_network',
      'browser_auth_state',
      'browser_screenshot',
      'load_skill',
      'get_graph_frontier',
      'list_project_facts',
      'list_project_findings',
    ]) {
      expect(isWorkerToolAllowed(allowed)).toBe(true);
    }

    expect(isWorkerToolAllowed('dispatch_workers')).toBe(false);
    expect(isWorkerToolAllowed('ask_user')).toBe(false);
    expect(isWorkerToolAllowed('update_task_progress')).toBe(false);
    for (const name of ['save_finding', 'save_project_fact', 'create_project', 'update_finding', 'set_project_constraints', 'unlock_deferred_tools']) {
      expect(isWorkerToolAllowed(name), name).toBe(false);
      expect(isWorkerToolAllowed(name, { readOnly: true }), name).toBe(false);
    }
    expect(isWorkerToolAllowed('custom_read', { readOnly: true })).toBe(true);
    expect(isWorkerToolAllowed('custom_write', { readOnly: false })).toBe(false);
    expect(isWorkerToolAllowed('unknown')).toBe(false);
  });

  it('resolves sub-agent presets by exact id, name, or unique partial match', () => {
    const subAgents = [
      {
        id: 'agent-sub-recon',
        name: '资产测绘与侦察子 Agent',
        description: '',
        instructions: '',
        workerPreset: 'recon' as const,
      },
      {
        id: 'agent-sub-reporter',
        name: '报告撰写与交付子 Agent',
        description: '',
        instructions: '',
        workerPreset: 'report' as const,
      },
    ];

    expect(resolveSubAgentPreset(subAgents, 'agent-sub-recon')?.id).toBe('agent-sub-recon');
    expect(resolveSubAgentPreset(subAgents, '报告撰写与交付子 Agent')?.id).toBe(
      'agent-sub-reporter',
    );
    expect(resolveSubAgentPreset(subAgents, 'reporter')?.id).toBe('agent-sub-reporter');
    expect(resolveSubAgentPreset(subAgents, 'Agent')).toBeUndefined(); // ambiguous
  });

  it('extracts host CLI and Python/Node capability lines from platform prompt section', () => {
    const summary = extractHostCapabilityLines([
      {
        key: 'platform',
        tagged: true,
        content: [
          '其他规则',
          '宿主机已就绪 CLI（可通过 bash 直接调用）：',
          '- Web 安全：curl、httpx、nuclei',
          '- 报告与取证输出：pandoc、soffice',
          'Python 预装能力库（python3 可直接 import）：httpx、docxtpl。',
          'Node.js 预装能力库：playwright、sharp。',
          '并行子 Agent 编排已开启',
        ].join('\n'),
      },
    ]);

    expect(summary).toContain('宿主机已就绪 CLI');
    expect(summary).toContain('httpx、nuclei');
    expect(summary).toContain('Python 预装能力库');
    expect(summary).toContain('Node.js 预装能力库');
    expect(summary).not.toContain('并行子 Agent 编排已开启');
  });

  it('parses fenced, raw, trailing mixed-prose JSON and falls back cleanly on plain text', () => {
    const structured = parseWorkerStructuredReply(`
已完成探测，结果如下：
\`\`\`json
{
  "conclusion": "发现 2 个未鉴权 API 端点",
  "discoveredAssets": [{"kind": "api", "identifier": "GET /v1/users", "attributes": {"statusCode": 200}}],
  "hypotheses": [{"summary": "可能存在 IDOR", "explorationState": "unexplored"}],
  "findings": [{"title": "未授权访问用户列表", "severity": "high", "target": "/v1/users", "evidence": "HTTP 200"}],
  "artifactPaths": ["output/users-poc.png"]
}
\`\`\`
`);
    expect(structured.conclusion).toBe('发现 2 个未鉴权 API 端点');
    expect(structured.discoveredAssets).toHaveLength(1);
    expect(structured.hypotheses[0]?.explorationState).toBe('unexplored');
    expect(structured.findings[0]?.severity).toBe('high');
    expect(structured.artifactPaths).toEqual(['output/users-poc.png']);

    const unfenced = parseWorkerStructuredReply(
      '分析完成：{"conclusion":"提取了 12 条路由","discoveredAssets":[{"kind":"api","identifier":"/api/v2/me"}]}',
    );
    expect(unfenced.conclusion).toBe('提取了 12 条路由');
    expect(unfenced.discoveredAssets).toHaveLength(1);

    const fallback = parseWorkerStructuredReply('仅输出了一段纯文本结论。');
    expect(fallback.conclusion).toBe('仅输出了一段纯文本结论。');
    expect(fallback.discoveredAssets).toEqual([]);
    expect(fallback.findings).toEqual([]);
  });
});
