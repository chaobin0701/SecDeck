import { describe, expect, it } from 'vitest';
import {
  edgeInputSchema,
  findingCaseCreateSchema,
  findingDetailPatchSchema,
  findingRetestCreateSchema,
  findingRetestPatchSchema,
  findingStatusSchema,
  projectIntelligenceInputSchema,
  sideQuestionSubmitSchema,
} from '@sentinelforge/contracts';
import {
  computeHotNodeKeys,
  computeStructuralColdKeys,
  groupConnectedColdBlocks,
  type CompactionEdge,
  type CompactionNode,
} from '../src/graph-compactor.js';
import { buildFindingLineageSubgraph } from '../src/modules/finding-lifecycle.js';
import { intelligenceFingerprint } from '../src/modules/intelligence-and-graph.js';

describe('Bundle C/D/E Contracts & Schemas', () => {
  it('accepts all 9 lifecycle statuses plus legacy open', () => {
    const statuses = [
      'open',
      'pending',
      'in_progress',
      'confirmed',
      'resolved',
      'fixed',
      'false_positive',
      'ignored',
      'duplicate',
      'risk_accepted',
    ];
    for (const s of statuses) {
      expect(findingStatusSchema.parse(s)).toBe(s);
    }
    expect(() => findingStatusSchema.parse('unknown_status')).toThrow();
  });

  it('validates side-question, finding detail patch, retest, case, and intelligence inputs', () => {
    expect(sideQuestionSubmitSchema.parse({ question: '这一步为什么要扫 8080？' }).question).toBe(
      '这一步为什么要扫 8080？',
    );
    expect(
      findingDetailPatchSchema.parse({ status: 'risk_accepted', remark: '内部运维网段暂缓修复' }),
    ).toMatchObject({ status: 'risk_accepted', remark: '内部运维网段暂缓修复' });
    expect(
      findingRetestCreateSchema.parse({ notes: '补丁已上线，准备复测', launchAgent: false }),
    ).toMatchObject({ notes: '补丁已上线，准备复测', launchAgent: false });
    expect(
      findingRetestPatchSchema.parse({ verdict: 'fixed', notes: 'Payload 无效' }),
    ).toMatchObject({ verdict: 'fixed' });
    expect(
      findingCaseCreateSchema.parse({ title: '同源 IDOR 越权', findingIds: ['f1', 'f2'] }),
    ).toMatchObject({ title: '同源 IDOR 越权', findingIds: ['f1', 'f2'] });
    expect(
      projectIntelligenceInputSchema.parse({
        kind: 'credential',
        title: '测试管理员 JWT',
        content: 'eyJhbGciOi...',
      }),
    ).toMatchObject({ kind: 'credential', confidence: 'observed' });
  });

  it('accepts all 5 new causal edge types in edgeInputSchema', () => {
    for (const edgeType of ['spawns', 'derived_from', 'yields', 'proves', 'covers'] as const) {
      expect(
        edgeInputSchema.parse({
          id: `edge-${edgeType}`,
          source_fact_key: 'goal:auth',
          target_fact_key: 'intent:jwt',
          edge_type: edgeType,
        }).edge_type,
      ).toBe(edgeType);
    }
  });
});

describe('Bundle E: Cold-Digest Graph Compactor', () => {
  const nodes: CompactionNode[] = [
    { id: '1', factKey: 'begin:root', nodeKind: 'begin', explorationState: 'confirmed', summary: '起点', coldSinceRound: 1, contentVersion: 1 },
    { id: '2', factKey: 'goal:rce', nodeKind: 'goal', explorationState: 'testing', summary: 'RCE目标', coldSinceRound: 1, contentVersion: 1 },
    { id: '3', factKey: 'intent:live', nodeKind: 'intent', explorationState: 'testing', summary: '活跃意图', coldSinceRound: null, contentVersion: 1 },
    { id: '4', factKey: 'fact:live-child', nodeKind: 'fact', explorationState: 'confirmed', summary: '活跃产出的事实', coldSinceRound: null, contentVersion: 1 },
    { id: '5', factKey: 'intent:dead', nodeKind: 'intent', explorationState: 'ruled_out', summary: '已排除意图', coldSinceRound: 1, contentVersion: 1 },
    { id: '6', factKey: 'fact:cold-1', nodeKind: 'fact', explorationState: 'ruled_out', summary: '冷事实1', coldSinceRound: 1, contentVersion: 1 },
    { id: '7', factKey: 'fact:cold-2', nodeKind: 'fact', explorationState: 'ruled_out', summary: '冷事实2', coldSinceRound: 1, contentVersion: 1 },
    { id: '8', factKey: 'hint:user', nodeKind: 'hint', explorationState: 'confirmed', summary: '人工提示', coldSinceRound: 1, contentVersion: 1 },
    { id: '9', factKey: 'finding:sqli', nodeKind: 'finding', explorationState: 'confirmed', summary: 'SQL注入漏洞', coldSinceRound: 1, contentVersion: 1 },
  ];

  const edges: CompactionEdge[] = [
    { sourceFactKey: 'begin:root', targetFactKey: 'goal:rce', edgeType: 'spawns' },
    { sourceFactKey: 'goal:rce', targetFactKey: 'intent:live', edgeType: 'spawns' },
    { sourceFactKey: 'intent:live', targetFactKey: 'fact:live-child', edgeType: 'yields' },
    { sourceFactKey: 'goal:rce', targetFactKey: 'intent:dead', edgeType: 'spawns' },
    { sourceFactKey: 'intent:dead', targetFactKey: 'fact:cold-1', edgeType: 'yields' },
    { sourceFactKey: 'fact:cold-1', targetFactKey: 'fact:cold-2', edgeType: 'derived_from' },
  ];

  it('keeps live intents, their ancestors, and their direct children hot', () => {
    const hot = computeHotNodeKeys(nodes, edges);
    expect(hot.has('intent:live')).toBe(true);
    expect(hot.has('goal:rce')).toBe(true);
    expect(hot.has('begin:root')).toBe(true);
    expect(hot.has('fact:live-child')).toBe(true);
    expect(hot.has('intent:dead')).toBe(false);
    expect(hot.has('fact:cold-1')).toBe(false);
  });

  it('never marks begin, goal, hint, finding, or digest nodes as cold', () => {
    const cold = computeStructuralColdKeys(nodes, edges);
    expect(cold.has('begin:root')).toBe(false);
    expect(cold.has('goal:rce')).toBe(false);
    expect(cold.has('hint:user')).toBe(false);
    expect(cold.has('finding:sqli')).toBe(false);
    expect(cold.has('intent:live')).toBe(false);
    expect(cold.has('fact:live-child')).toBe(false);
    // Dead branch IS structurally cold
    expect(cold.has('intent:dead')).toBe(true);
    expect(cold.has('fact:cold-1')).toBe(true);
    expect(cold.has('fact:cold-2')).toBe(true);
  });

  it('groups connected cold nodes into a single compaction block', () => {
    const cold = computeStructuralColdKeys(nodes, edges);
    const blocks = groupConnectedColdBlocks(cold, edges);
    expect(blocks.length).toBe(1);
    expect(new Set(blocks[0])).toEqual(new Set(['intent:dead', 'fact:cold-1', 'fact:cold-2']));
  });
});

describe('Bundle D/E: Finding Lineage Subgraph & Intelligence Fingerprint', () => {
  it('traces upstream causal lineage from a finding node back to root', () => {
    const facts = [
      { id: 'n1', fact_key: 'goal:auth', related_vulnerability_id: null },
      { id: 'n2', fact_key: 'intent:jwt-alg', related_vulnerability_id: null },
      { id: 'n3', fact_key: 'finding:jwt-none', related_vulnerability_id: 'vuln-1' },
      { id: 'n4', fact_key: 'fact:unrelated', related_vulnerability_id: null },
    ];
    const edges = [
      { source_fact_key: 'goal:auth', target_fact_key: 'intent:jwt-alg', edge_type: 'spawns' },
      { source_fact_key: 'intent:jwt-alg', target_fact_key: 'finding:jwt-none', edge_type: 'proves' },
    ];
    const sub = buildFindingLineageSubgraph({
      findingId: 'vuln-1',
      findingNodeId: 'n3',
      facts,
      edges,
    });
    expect(sub.nodes.map((n) => n.fact_key).sort()).toEqual([
      'finding:jwt-none',
      'goal:auth',
      'intent:jwt-alg',
    ]);
    expect(sub.edges).toHaveLength(2);
  });

  it('produces deterministic fingerprints ignoring title case and surrounding whitespace', () => {
    const fp1 = intelligenceFingerprint('credential', '  Admin JWT  ', 'Bearer abc');
    const fp2 = intelligenceFingerprint('credential', 'admin jwt', '  Bearer abc ');
    const fp3 = intelligenceFingerprint('lead', 'admin jwt', 'Bearer abc');
    expect(fp1).toBe(fp2);
    expect(fp1).not.toBe(fp3);
  });
});
