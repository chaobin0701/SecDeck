import { describe, expect, it } from 'vitest';
import { orchestrationBlueprintSchema } from '@sentinelforge/contracts';
import {
  compileAgentCapabilityRules,
  loadBuiltinOrchestrations,
  validateOrchestrationBlueprintAgainstCatalog,
  type CapabilityCatalogSnapshot,
} from '../src/orchestrations.js';

const mockCatalog: CapabilityCatalogSnapshot = {
  tools: [
    { id: 'builtin-read', name: 'read', adapter: 'native', readOnly: true, enabled: true },
    { id: 'builtin-bash', name: 'bash', adapter: 'native', readOnly: false, enabled: true },
    { id: 'builtin-web_search', name: 'web_search', adapter: 'builtin', readOnly: true, enabled: true },
    { id: 'builtin-dispatch_workers', name: 'dispatch_workers', adapter: 'native', readOnly: false, enabled: true },
  ],
  skills: [
    { id: 'sfl-skill-code-audit', name: 'code-audit', description: 'Code audit', enabled: true },
    { id: 'sfl-skill-api-agent', name: 'api-agent', description: 'API testing', enabled: true },
    { id: 'skill-pentest-report-authoring', name: 'pentest-report-authoring', description: 'Report', enabled: true },
  ],
  mcpServers: [
    { id: 'mcp-playwright-browser', name: 'Playwright Browser', transport: 'stdio', enabled: true, toolCount: 25 },
  ],
  agents: [],
};

describe('multi-agent orchestration blueprints', () => {
  it('loads all 3 built-in production blueprints cleanly without schema or DAG errors', async () => {
    const blueprints = await loadBuiltinOrchestrations();
    expect(blueprints.map((b) => b.id)).toEqual([
      'code-audit-team',
      'vuln-retest-team',
      'web-pentest-team',
    ]);
    for (const bp of blueprints) {
      const validation = validateOrchestrationBlueprintAgainstCatalog(bp, mockCatalog);
      expect(validation.valid, `${bp.id}: ${JSON.stringify(validation.errors)}`).toBe(true);
      expect(validation.errors).toHaveLength(0);
    }
  });

  it('rejects delegation cycles, self-delegation, and unknown sub-agents while warning on least-privilege violations', () => {
    const invalidBp = orchestrationBlueprintSchema.parse({
      id: 'bad-cycle',
      name: 'Invalid Cyclic Blueprint',
      orchestrator: {
        agentId: 'main-1',
        name: 'Main',
        subAgentAccessMode: 'selected',
        allowedSubAgentIds: ['sub-a', 'sub-missing'],
      },
      subAgents: [
        {
          agentId: 'sub-a',
          name: 'Sub A',
          workerPreset: 'report',
          enableWebSearch: true,
          allowedToolNames: ['web_search'],
        },
        {
          agentId: 'sub-b',
          name: 'Sub B',
          workerPreset: 'verify',
        },
      ],
      delegationEdges: [
        { fromAgentId: 'sub-a', toAgentId: 'sub-b', mode: 'delegate' },
        { fromAgentId: 'sub-b', toAgentId: 'sub-a', mode: 'delegate' },
      ],
    });

    const validation = validateOrchestrationBlueprintAgainstCatalog(invalidBp, mockCatalog);
    expect(validation.valid).toBe(false);
    expect(validation.errors.map((e) => e.code)).toContain('DELEGATION_CYCLE');
    expect(validation.errors.map((e) => e.code)).toContain('UNKNOWN_SUBAGENT');
    expect(validation.warnings.map((w) => w.code)).toContain('LEAST_PRIVILEGE_REPORT_TOOL');
    expect(validation.warnings.map((w) => w.code)).toContain('LEAST_PRIVILEGE_REPORT_SEARCH');
  });

  it('compiles high-level skill/tool/MCP allowlists into strict per-agent visibility rows', () => {
    const rules = compileAgentCapabilityRules(
      {
        allowedSkillIds: ['sfl-skill-code-audit'],
        deniedToolNames: ['web_search'],
        allowedMcpServerIds: ['mcp-playwright-browser'],
      },
      mockCatalog,
    );
    expect(rules).not.toBeNull();
    const skillRules = rules!.filter((r) => r.resourceKind === 'skill');
    expect(skillRules.find((r) => r.resourceId === 'sfl-skill-code-audit')?.enabled).toBe(true);
    expect(skillRules.find((r) => r.resourceId === 'sfl-skill-api-agent')?.enabled).toBe(false);

    const toolRule = rules!.find((r) => r.resourceKind === 'tool' && r.resourceId === 'builtin-web_search');
    expect(toolRule?.enabled).toBe(false);

    const mcpRule = rules!.find((r) => r.resourceKind === 'mcp' && r.resourceId === 'mcp-playwright-browser');
    expect(mcpRule?.enabled).toBe(true);
    expect(mcpRule?.deferred).toBe(false);
  });
});
