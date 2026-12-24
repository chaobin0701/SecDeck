import { describe, expect, it } from 'vitest';
import { composeRunContext } from '../src/context-composer.js';

describe('composeRunContext', () => {
  it('emits the fixed section order and leaves Agent instructions last', () => {
    const result = composeRunContext({
      systemInstructions: 'PLATFORM_RULES',
      agentInstructions: 'AGENT_ROLE',
      project: {
        id: '00000000-0000-4000-8000-000000000002',
        name: 'Fixture project',
        endpoint: 'https://target.example.test',
        facts: [],
        factEdges: [],
        findings: [],
      },
      skills: [
        {
          id: 'skill-a',
          name: 'Skill A',
          description: 'Catalog description',
        },
      ],
      selectedSkills: [
        {
          id: 'skill-a',
          name: 'Skill A',
          description: 'Selected description',
          instructions: 'SKILL_BODY',
        },
      ],
      attachments: [
        {
          filename: 'note.txt',
          relativePath: 'input/note.txt',
          contentType: 'text/plain',
          kind: 'text',
          textPreview: 'ATTACHMENT_DATA',
        },
      ],
    });

    expect(result.promptSections.map((section) => section.key)).toEqual([
      'platform',
      'project',
      'skill_catalog',
      'skill_1',
      'instructions',
    ]);
    expect(result.promptSections.at(-1)?.content).toBe('AGENT_ROLE');
    expect(result.instructions).toContain('<platform>');
    expect(result.instructions).toContain('## 运行时说明');
    expect(result.instructions).toContain('ATTACHMENT_DATA');
    expect(result.instructions).toContain('SKILL_BODY');
    expect(result.instructions.trim().endsWith('</instructions>')).toBe(true);
  });

  it('keeps independent sessions explicit and bounds oversized sections', () => {
    const result = composeRunContext({
      systemInstructions: 'x'.repeat(210_000),
      agentInstructions: 'agent',
      project: null,
      skills: [],
      selectedSkills: [],
      attachments: [],
    });

    expect(result.promptSections[0].content).toHaveLength(32_000);
    expect(result.promptSections[0].content).toContain('内容过长，已截断');
    expect(result.promptSections[0].content).toContain('## 运行时说明');
    expect(result.promptSections[1].content).toContain('会话类型：独立会话');
    expect(result.promptSections[1].content).toContain('项目事实关系：[]');
    expect(result.context).toBe(result.promptSections[1].content);
  });

  it('groups available host CLIs by category and injects Python/Node libraries', () => {
    const result = composeRunContext({
      systemInstructions: 'RULES',
      agentInstructions: 'AGENT',
      availableHostClis: [
        { name: 'httpx', category: 'web', version: null },
        { name: 'mitmdump', category: 'api', version: null },
        { name: 'pandoc', category: 'report', version: null },
      ],
      availablePythonLibs: ['httpx', 'docxtpl'],
      availableNodeLibs: ['playwright', 'sharp'],
      project: null,
      skills: [],
      selectedSkills: [],
      attachments: [],
    });

    const platformContent = result.promptSections[0].content;
    expect(platformContent).toContain('- Web 安全：httpx');
    expect(platformContent).toContain('- API 与协议：mitmdump');
    expect(platformContent).toContain('- 报告与取证输出：pandoc');
    expect(platformContent).toContain('Python 预装能力库（python3 可直接 import）：httpx、docxtpl。');
    expect(platformContent).toContain('Node.js 预装能力库：playwright、sharp。');
  });

  it('summarizes dual-graph asset and exploration states in project context', () => {
    const result = composeRunContext({
      systemInstructions: 'RULES',
      agentInstructions: 'AGENT',
      project: {
        id: '00000000-0000-4000-8000-000000000009',
        name: 'Dual Graph Project',
        endpoint: 'https://api.example.test',
        facts: [
          {
            factKey: 'asset:api:/v1/users',
            category: 'target',
            summary: '[API] /v1/users',
            body: '',
            confidence: 'confirmed',
            status: 'active',
            graphLayer: 'asset',
            explorationState: 'unexplored',
            pinned: false,
            relatedVulnerabilityId: null,
          },
          {
            factKey: 'FACT-hyp1',
            category: 'auth',
            summary: '怀疑存在 IDOR',
            body: '',
            confidence: 'tentative',
            status: 'active',
            graphLayer: 'exploration',
            explorationState: 'testing',
            pinned: false,
            relatedVulnerabilityId: null,
          },
          {
            factKey: 'FACT-neg1',
            category: 'note',
            summary: 'SQLi 负结果',
            body: '',
            confidence: 'confirmed',
            status: 'active',
            graphLayer: 'exploration',
            explorationState: 'ruled_out',
            pinned: false,
            relatedVulnerabilityId: null,
          },
        ],
        factEdges: [],
        findings: [],
      },
      skills: [],
      selectedSkills: [],
      attachments: [],
    });

    expect(result.context).toContain(
      '双图谱状态：资产节点 1（待测 1），探索中 1，已排除 1，受阻 0',
    );
  });

  it('switches to compact frontier fact summary when project has more than 15 facts', () => {
    const facts = Array.from({ length: 18 }, (_, index) => ({
      factKey: `FACT-${index + 1}`,
      category: 'target',
      summary: `Node ${index + 1}`,
      body: `VERY_LONG_BODY_${index + 1}_`.repeat(40),
      confidence: 'confirmed',
      status: 'active',
      graphLayer: index % 2 === 0 ? 'asset' : 'exploration',
      explorationState: index === 17 ? 'testing' : 'ruled_out',
      pinned: index === 0,
      relatedVulnerabilityId: null,
    }));

    const result = composeRunContext({
      systemInstructions: 'RULES',
      agentInstructions: 'AGENT',
      project: {
        id: '00000000-0000-4000-8000-000000000010',
        name: 'Large Project',
        endpoint: 'https://large.example.test',
        facts,
        factEdges: [],
        findings: [],
      },
      skills: [],
      selectedSkills: [],
      attachments: [],
    });

    expect(result.context).toContain('项目事实（紧凑前线摘要，共 18 条');
    expect(result.context).not.toContain('VERY_LONG_BODY_');
    expect(result.context).toContain('FACT-1');
    expect(result.context).toContain('FACT-18');
  });

  it('keeps large projects well under the 32k section limit without truncating findings or intelligence', () => {
    const facts = Array.from({ length: 120 }, (_, i) => ({
      factKey: `FACT-${i + 1}`,
      category: 'target',
      summary: `详细探索事实节点 ${i + 1}：发现潜在接口与测试结论`.repeat(3),
      body: 'BODY_DETAIL_'.repeat(50),
      confidence: 'confirmed',
      status: 'active',
      graphLayer: i % 3 === 0 ? 'asset' : 'exploration',
      explorationState: i < 4 ? 'testing' : 'confirmed',
      pinned: i === 0,
      relatedVulnerabilityId: null,
    }));
    const factEdges = Array.from({ length: 80 }, (_, i) => ({
      id: `edge-${i}`,
      sourceFactKey: `FACT-${i + 1}`,
      targetFactKey: `FACT-${i + 2}`,
      edgeType: 'leads_to',
      description: '很长的边说明文字'.repeat(20),
    }));
    const findings = Array.from({ length: 40 }, (_, i) => ({
      id: `finding-${i + 1}`,
      title: `漏洞条目 #${i + 1}`,
      description: `描述 ${i + 1}`,
      severity: i < 5 ? 'critical' : 'high',
      status: 'open',
      target: `https://large.example.test/api/v1/resource/${i}`,
      evidence: '',
      recommendation: '',
      runId: null,
    }));
    const intelligence = Array.from({ length: 15 }, (_, i) => ({
      id: `intel-${i + 1}`,
      kind: 'credential' as const,
      title: `管理员凭据 #${i + 1}`,
      content: `admin${i}:password${i}`,
      evidence: 'RAW_EVIDENCE_'.repeat(300),
      confidence: 'observed' as const,
      assetKeys: ['asset:web:main'],
    }));

    const result = composeRunContext({
      systemInstructions: 'RULES',
      agentInstructions: 'AGENT',
      project: {
        id: '00000000-0000-4000-8000-000000000011',
        name: 'Huge Pentest Project',
        endpoint: 'https://large.example.test',
        facts,
        factEdges,
        findings,
        intelligence,
        goals: [{ id: 'g-1', title: '验证关键越权链路', vulnClass: 'IDOR', status: 'open', priority: 10 }],
      },
      skills: [],
      selectedSkills: [],
      attachments: [],
    });

    expect(result.context).not.toContain('内容过长，已截断');
    expect(result.context).toContain('项目事实关系：共 80 条');
    expect(result.context).toContain('项目漏洞（紧凑索引，共 40 条');
    expect(result.context).toContain('管理员凭据 #1');
    expect(result.context).not.toContain('update_project_goal');
    expect(result.context.length).toBeLessThan(20_000);
  });
});
