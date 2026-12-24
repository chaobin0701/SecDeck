import { describe, expect, it } from 'vitest';
import { getProjectScope } from '@sentinelforge/core';
import { builtinTools } from '@sentinelforge/tool-registry';
import { mcpConfigSchema, runtimeSettingsPatchSchema, toolConfigSchema } from '@sentinelforge/contracts';
import { filterCapabilitiesForAgent } from '../src/agent-capabilities.js';
import { assertToolOutput } from '../src/tools/output-contract.js';
import { computeTextSimilarity } from '../src/tools/gateway.js';

describe('hardening contracts', () => {
  it('uses all explicit scope targets and falls back to historical endpoints', () => {
    expect(
      getProjectScope({
        endpoint: 'https://legacy.test',
        allowedTargets: [' https://a.test ', 'https://b.test', 'https://a.test', ' '],
      }),
    ).toEqual(['https://a.test', 'https://b.test']);
    expect(getProjectScope({ endpoint: ' https://legacy.test ', allowedTargets: [] })).toEqual([
      'https://legacy.test',
    ]);
    expect(getProjectScope(null)).toEqual([]);
    expect(getProjectScope({ endpoint: ' ' })).toEqual([]);
  });

  it('preserves omitted settings fields across repeated validation', () => {
    expect(
      runtimeSettingsPatchSchema.parse(runtimeSettingsPatchSchema.parse({ maxLoops: 12 })),
    ).toEqual({ maxLoops: 12 });
  });

  it('validates all save_finding output variants including archived evidence', () => {
    const tool = builtinTools.find((definition) => definition.name === 'save_finding')!;
    const result = { id: 'finding', findingId: 'finding', projectId: 'project', saved: true };
    expect(() => assertToolOutput(tool, result)).not.toThrow();
    expect(() =>
      assertToolOutput(tool, {
        ...result,
        evidenceTruncated: true,
        archivedEvidenceFiles: ['output/evidence/raw.txt (12 bytes)'],
        possibleDuplicates: [
          {
            id: 'dup-1',
            title: 'SSTI 模板注入漏洞',
            target: '/profile',
            severity: 'critical',
            status: 'open',
            similarity: 0.92,
          },
        ],
        warning: '检测到 1 条高度相似的已有漏洞',
      }),
    ).not.toThrow();
    expect(() => assertToolOutput(tool, { ...result, archivedEvidenceFiles: [123] })).toThrow(
      '输出契约',
    );
    expect(() => assertToolOutput(tool, { ...result, unknown: true })).toThrow('输出契约');
  });

  it('validates get_project, create_project, fact mutations, projected findings, and patchSteps contracts', () => {
    const getProject = builtinTools.find((d) => d.name === 'get_project')!;
    expect(() =>
      assertToolOutput(getProject, {
        id: 'proj-1',
        name: 'Juice Shop',
        endpoint: 'https://juice.example.test',
        remark: '',
        allowedTargets: ['https://juice.example.test'],
        archived: false,
        factCount: 12,
        findingCount: 5,
        fileCount: 3,
      }),
    ).not.toThrow();

    const createProject = builtinTools.find((d) => d.name === 'create_project')!;
    expect(() =>
      assertToolOutput(createProject, {
        id: 'proj-1',
        name: 'Juice Shop',
        endpoint: 'https://juice.example.test',
        remark: '',
        allowedTargets: ['https://juice.example.test'],
        archived: false,
        updatedAt: '2026-12-18T00:00:00.000Z',
        reused: true,
        message: '已命中并复用现有活跃项目，避免重复创建',
      }),
    ).not.toThrow();

    const saveFact = builtinTools.find((d) => d.name === 'save_project_fact')!;
    expect(() =>
      assertToolOutput(saveFact, {
        id: 'fact-1',
        factKey: 'FACT-abcdef1234',
        projectId: 'proj-1',
        saved: true,
        updated: false,
      }),
    ).not.toThrow();

    const listFindings = builtinTools.find((d) => d.name === 'list_project_findings')!;
    expect(() =>
      assertToolOutput(listFindings, {
        findings: [{ id: 'f-1', title: 'SSTI', severity: 'critical', status: 'open' }],
      }),
    ).not.toThrow();

    const edgeTool = builtinTools.find((d) => d.name === 'create_project_fact_edge')!;
    const edgeProps = (edgeTool.parameters as unknown as { properties: Record<string, unknown> })
      .properties;
    expect(edgeProps.sourceFactId).toBeDefined();
    expect(edgeProps.targetFactId).toBeDefined();

    const progressTool = builtinTools.find((d) => d.name === 'update_task_progress')!;
    const progressProps = (progressTool.parameters as unknown as { properties: Record<string, unknown> })
      .properties;
    expect(progressProps.patchSteps).toBeDefined();

    expect(
      computeTextSimilarity('用户资料页 username 参数存在 SSTI 模板注入漏洞', '用户资料页 username 参数 SSTI 模板注入'),
    ).toBeGreaterThanOrEqual(0.7);
    expect(
      computeTextSimilarity('SQL 注入登录绕过', '前端 Angular DOM XSS 漏洞'),
    ).toBeLessThan(0.2);
  });

  it('defaults list_project_facts to compact summary and supports report context auto-dump contract', () => {
    const factsTool = builtinTools.find((d) => d.name === 'list_project_facts')!;
    const factsProps = (factsTool.parameters as unknown as { properties: Record<string, { default?: unknown }> }).properties;
    expect(factsProps.includeBody.default).toBe(false);
    expect(factsProps.factId).toBeDefined();
    expect(factsProps.factKey).toBeDefined();
    expect(() =>
      assertToolOutput(factsTool, {
        facts: [
          {
            id: 'f-1',
            factKey: 'FACT-1',
            category: 'endpoint',
            summary: 'Login API',
            body: '',
            bodyBytes: 1200,
            bodyIncluded: false,
            confidence: 'confirmed',
            status: 'active',
            graphLayer: 'exploration',
            nodeKind: 'fact',
            explorationState: 'confirmed',
            attributes: {},
            pinned: false,
            relatedVulnerabilityId: null,
            edges: [],
          },
        ],
      }),
    ).not.toThrow();

    const reportTool = builtinTools.find((d) => d.name === 'get_project_report_context')!;
    const reportProps = (reportTool.parameters as unknown as { properties: Record<string, { default?: unknown }> }).properties;
    expect(reportProps.inline.default).toBe(false);
  });

  it('defers mcp-playwright-browser tools by default and validates Playwright MCP stdio config', () => {
    const parsedMcp = mcpConfigSchema.parse({
      transport: 'stdio',
      command: 'playwright-mcp',
      args: ['--headless', '--isolated'],
      timeoutSec: 60,
      defaultDeferred: true,
    });
    expect(parsedMcp.defaultDeferred).toBe(true);
    expect(parsedMcp.args).toEqual(['--headless', '--isolated']);

    const mockPwTool = {
      id: 'mcp-tool-pw-navigate',
      kind: 'tools',
      name: 'mcp_playwright_browser_navigate',
      enabled: true,
      config: toolConfigSchema.parse({
        name: 'mcp_playwright_browser_navigate',
        executor: 'mcp:mcp-playwright-browser:browser_navigate',
        adapter: 'mcp',
        serverId: 'mcp-playwright-browser',
        description: 'Navigate with Playwright MCP',
        parameters: { type: 'object', properties: {} },
      }),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const mockUnlock = {
      id: 'builtin-unlock_deferred_tools',
      kind: 'tools',
      name: 'unlock_deferred_tools',
      enabled: true,
      config: toolConfigSchema.parse({
        name: 'unlock_deferred_tools',
        executor: 'unlock_deferred_tools',
        adapter: 'builtin',
        description: 'Unlock deferred tools',
        parameters: { type: 'object', properties: {} },
      }),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const defaultFiltered = filterCapabilitiesForAgent({
      visibilityRows: [],
      tools: [mockPwTool, mockUnlock],
      skills: [],
      webSearchEnabled: false,
      agentEnableWebSearch: false,
    });
    expect(defaultFiltered.deferredTools.map((t) => t.resource.name)).toContain(
      'mcp_playwright_browser_navigate',
    );
    expect(defaultFiltered.activeTools.map((t) => t.name)).toEqual(['unlock_deferred_tools']);

    const eagerOverride = filterCapabilitiesForAgent({
      visibilityRows: [
        {
          resourceKind: 'mcp',
          resourceId: 'mcp-playwright-browser',
          subToolName: '',
          enabled: true,
          deferred: false,
          gateSkillId: null,
        },
      ],
      tools: [mockPwTool, mockUnlock],
      skills: [],
      webSearchEnabled: false,
      agentEnableWebSearch: false,
    });
    expect(eagerOverride.deferredTools).toHaveLength(0);
    expect(eagerOverride.activeTools.map((t) => t.name)).toContain('mcp_playwright_browser_navigate');
  });
});
