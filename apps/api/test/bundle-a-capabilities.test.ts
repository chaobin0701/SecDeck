import { describe, expect, it } from 'vitest';
import { filterCapabilitiesForAgent } from '../src/agent-capabilities.js';
import {
  executeWebFetch,
  extractWebSearchKeyStatus,
  mergeEncryptedWebSearchKeys,
  resolveWebSearchApiKey,
} from '../src/web-search.js';

function makeToolResource(input: {
  id: string;
  name: string;
  adapter?: 'builtin' | 'native' | 'cli' | 'mcp';
  serverId?: string;
}) {
  return {
    id: input.id,
    kind: 'tools' as const,
    name: input.name,
    enabled: true,
    config: {
      adapter: input.adapter ?? 'builtin',
      executor: input.name,
      description: `${input.name} desc`,
      parameters: { type: 'object', properties: {} },
      ...(input.serverId ? { serverId: input.serverId } : {}),
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe('Bundle A: Agent capability matrix, deferred tools & web search', () => {
  const allTools = [
    makeToolResource({ id: 'builtin-bash', name: 'bash', adapter: 'native' }),
    makeToolResource({ id: 'builtin-web_search', name: 'web_search', adapter: 'builtin' }),
    makeToolResource({ id: 'builtin-web_fetch', name: 'web_fetch', adapter: 'builtin' }),
    makeToolResource({
      id: 'builtin-unlock_deferred_tools',
      name: 'unlock_deferred_tools',
      adapter: 'builtin',
    }),
    makeToolResource({
      id: 'mcp-tool-1',
      name: 'mcp__scanner__port_scan',
      adapter: 'mcp',
      serverId: 'mcp-srv-1',
    }),
    makeToolResource({
      id: 'mcp-tool-2',
      name: 'mcp__scanner__vuln_lookup',
      adapter: 'mcp',
      serverId: 'mcp-srv-1',
    }),
  ];
  const allSkills = [
    { id: 'skill-recon', name: 'recon-skill' },
    { id: 'skill-audit', name: 'code-audit' },
  ];

  it('enforces web_search double gate and default-allow backward compatibility', () => {
    const blocked = filterCapabilitiesForAgent({
      visibilityRows: [],
      tools: allTools,
      skills: allSkills,
      webSearchEnabled: true,
      agentEnableWebSearch: false,
    });
    expect(blocked.activeTools.map((t) => t.name)).not.toContain('web_search');
    expect(blocked.activeTools.map((t) => t.name)).not.toContain('web_fetch');
    expect(blocked.activeTools.map((t) => t.name)).not.toContain('unlock_deferred_tools');
    expect(blocked.visibleSkills).toHaveLength(2);

    const allowed = filterCapabilitiesForAgent({
      visibilityRows: [],
      tools: allTools,
      skills: allSkills,
      webSearchEnabled: true,
      agentEnableWebSearch: true,
    });
    expect(allowed.activeTools.map((t) => t.name)).toContain('web_search');
    expect(allowed.activeTools.map((t) => t.name)).toContain('web_fetch');
  });

  it('filters per-agent skills/tools and defers MCP tools until unlocked or skill-selected', () => {
    const rules = [
      {
        resourceKind: 'skill' as const,
        resourceId: 'skill-audit',
        subToolName: '',
        enabled: false,
        deferred: false,
        gateSkillId: null,
      },
      {
        resourceKind: 'mcp' as const,
        resourceId: 'mcp-srv-1',
        subToolName: 'mcp__scanner__port_scan',
        enabled: true,
        deferred: true,
        gateSkillId: null,
      },
      {
        resourceKind: 'mcp' as const,
        resourceId: 'mcp-srv-1',
        subToolName: 'mcp__scanner__vuln_lookup',
        enabled: true,
        deferred: false,
        gateSkillId: 'skill-recon',
      },
    ];

    const withoutSkill = filterCapabilitiesForAgent({
      visibilityRows: rules,
      tools: allTools,
      skills: allSkills,
      selectedSkillIds: [],
      webSearchEnabled: false,
      agentEnableWebSearch: false,
    });
    expect(withoutSkill.visibleSkills.map((s) => s.id)).toEqual(['skill-recon']);
    expect(withoutSkill.deferredTools.map((d) => d.resource.name)).toEqual([
      'mcp__scanner__port_scan',
      'mcp__scanner__vuln_lookup',
    ]);
    expect(withoutSkill.activeTools.map((t) => t.name)).toContain('unlock_deferred_tools');
    expect(withoutSkill.activeTools.map((t) => t.name)).not.toContain('mcp__scanner__port_scan');

    const withSkill = filterCapabilitiesForAgent({
      visibilityRows: rules,
      tools: allTools,
      skills: allSkills,
      selectedSkillIds: ['skill-recon'],
      webSearchEnabled: false,
      agentEnableWebSearch: false,
    });
    expect(withSkill.activeTools.map((t) => t.name)).toContain('mcp__scanner__vuln_lookup');
    expect(withSkill.deferredTools.map((d) => d.resource.name)).toEqual([
      'mcp__scanner__port_scan',
    ]);
  });

  it('encrypts, resolves, and clears web search API keys safely', () => {
    const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const stored = mergeEncryptedWebSearchKeys({}, { tavily: 'tvly-secret-123' }, encKey);
    const platformObj = { webSearchEncryptedKeys: stored };
    expect(extractWebSearchKeyStatus(platformObj)).toEqual({
      tavily: true,
      brave: false,
      deepseek: false,
    });
    expect(resolveWebSearchApiKey(platformObj, 'tavily', encKey)).toBe('tvly-secret-123');
    expect(resolveWebSearchApiKey(platformObj, 'ddgs', encKey)).toBeNull();

    const cleared = mergeEncryptedWebSearchKeys(platformObj, { tavily: '' }, encKey);
    expect(extractWebSearchKeyStatus({ webSearchEncryptedKeys: cleared }).tavily).toBe(false);
  });

  it('blocks private and loopback addresses in web_fetch', async () => {
    await expect(executeWebFetch({ url: 'http://127.0.0.1:3000/api' })).rejects.toThrow(
      /禁止访问内网或回环地址/,
    );
    await expect(executeWebFetch({ url: 'http://169.254.169.254/latest/meta-data' })).rejects.toThrow(
      /禁止访问内网或回环地址/,
    );
    await expect(executeWebFetch({ url: 'http://10.0.0.5/internal' })).rejects.toThrow(
      /禁止访问内网或回环地址/,
    );
  });
});
