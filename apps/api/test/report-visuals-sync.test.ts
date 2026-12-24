import { describe, expect, it } from 'vitest';
import {
  factEdges,
  findings,
  projectFacts,
  projectFiles,
  type ReportSourceBaseline,
} from '@sentinelforge/database/schema';
import {
  generateAttackGraphPng,
  generateRiskDistributionChartPng,
} from '../src/report-charts.js';
import { parseRasterImageInfo } from '../src/report-images.js';
import {
  captureReportSourceBaseline,
  computeReportSyncDiff,
} from '../src/report-sync.js';

interface MockState {
  findings: Array<{
    id: string;
    title: string;
    severity: string;
    status: string;
    createdAt: Date;
    updatedAt: Date;
  }>;
  facts: Array<{
    factKey: string;
    nodeKind: string;
    state: string;
    summary: string;
    createdAt: Date;
    updatedAt: Date;
  }>;
  edges: Array<{ id: string; createdAt: Date }>;
  files: Array<{
    id: string;
    filename: string;
    contentType: string;
    note: string;
    createdAt: Date;
  }>;
}

function makeMockDb(state: MockState) {
  const resolveTable = (table: unknown): unknown[] => {
    if (table === findings) return state.findings;
    if (table === projectFacts) return state.facts;
    if (table === factEdges) return state.edges;
    if (table === projectFiles) return state.files;
    return [];
  };

  return {
    select: () => ({
      from: (table: unknown) => {
        const rows = resolveTable(table);
        const chain: Record<string, unknown> = {
          where: () => chain,
          orderBy: () => chain,
          limit: () => Promise.resolve(rows),
          then: (
            onFulfilled?: (v: unknown) => unknown,
            onRejected?: (e: unknown) => unknown,
          ) => Promise.resolve(rows).then(onFulfilled, onRejected),
        };
        return chain;
      },
    }),
  };
}

describe('Report visual charts (@resvg/resvg-js) & project sync diff', () => {
  it('renders a valid high-DPI PNG for the risk distribution chart', () => {
    const png = generateRiskDistributionChartPng({
      projectName: 'owasp-juice.shop 安全评估',
      findings: [
        { severity: 'critical', status: 'confirmed' },
        { severity: 'critical', status: 'fixed' },
        { severity: 'high', status: 'confirmed' },
        { severity: 'high', status: 'confirmed' },
        { severity: 'medium', status: 'open' },
        { severity: 'low', status: 'open' },
        { severity: 'info', status: 'open' },
      ],
    });
    expect(png.length).toBeGreaterThan(4000);
    const info = parseRasterImageInfo(png);
    expect(info).not.toBeNull();
    expect(info?.type).toBe('png');
    expect(info!.width).toBeGreaterThan(1000);
    expect(info!.height).toBeGreaterThan(500);
  });

  it('renders a valid high-DPI PNG for the layered penetration attack path diagram', () => {
    const png = generateAttackGraphPng({
      projectName: 'owasp-juice.shop',
      endpoint: 'https://juice.example.com',
      facts: [
        {
          factKey: 'GOAL-01',
          nodeKind: 'goal',
          state: 'verified',
          summary: '获取系统管理员权限并验证敏感数据泄露面',
        },
        {
          factKey: 'ASSET-01',
          nodeKind: 'asset',
          state: 'confirmed',
          summary: '发现 REST 登录接口 /rest/user/login 与商品搜索接口 /rest/products/search',
        },
        {
          factKey: 'INTENT-01',
          nodeKind: 'intent',
          state: 'verified',
          summary: '利用 SQL 注入绕过登录并枚举管理员哈希凭据',
        },
        {
          factKey: 'FINDING-01',
          nodeKind: 'finding',
          state: 'verified',
          summary: '登录接口 SQL 注入导致管理员账户接管',
        },
      ],
      edges: [
        { sourceFactKey: 'GOAL-01', targetFactKey: 'ASSET-01', edgeType: 'leads_to' },
        { sourceFactKey: 'ASSET-01', targetFactKey: 'INTENT-01', edgeType: 'leads_to' },
        { sourceFactKey: 'INTENT-01', targetFactKey: 'FINDING-01', edgeType: 'proves' },
      ],
      findings: [
        { id: 'f1', title: '登录接口 SQL 注入导致认证绕过', severity: 'critical', status: 'confirmed' },
        { id: 'f2', title: '商品搜索接口 SQL 注入导出凭据', severity: 'high', status: 'confirmed' },
      ],
    });
    expect(png.length).toBeGreaterThan(5000);
    const info = parseRasterImageInfo(png);
    expect(info).not.toBeNull();
    expect(info?.type).toBe('png');
    expect(info!.width).toBeGreaterThan(1200);
    expect(info!.height).toBeGreaterThan(500);
  });

  it('captures sourceBaseline and detects exact finding/graph/image diffs after updates', async () => {
    const t0 = new Date('2026-12-18T10:00:00.000Z');
    const t1 = new Date('2026-12-18T11:30:00.000Z');
    const state: MockState = {
      findings: [
        {
          id: 'f-1',
          title: '登录 SQL 注入',
          severity: 'critical',
          status: 'confirmed',
          createdAt: t0,
          updatedAt: t0,
        },
        {
          id: 'f-old',
          title: '旧信息泄露',
          severity: 'low',
          status: 'open',
          createdAt: t0,
          updatedAt: t0,
        },
      ],
      facts: [
        {
          factKey: 'FACT-1',
          nodeKind: 'asset',
          state: 'hypothesis',
          // Intentionally > 160 chars to guard against false-positive diffs from baseline truncation
          summary:
            '发现管理后台 /admin 及多个高价值内部只读接口，包含完整的用户列表、订单查询、配置导出与日志检索端点，响应体中存在潜在敏感字段泄露与越权风险。同时确认 /infrastructure/ 目录索引泄露 IaC 配置与私钥材料，需要结合 Cookie-only 与 Bearer Token 两种鉴权载体进一步交叉核验其访问控制一致性，并核查历史静态资源与 EXIF 元数据暴露范围。',
          createdAt: t0,
          updatedAt: t0,
        },
      ],
      edges: [{ id: 'e-1', createdAt: t0 }],
      files: [
        {
          id: 'img-1',
          filename: 'initial.png',
          contentType: 'image/png',
          note: '初始截图',
          createdAt: t0,
        },
      ],
    };

    const db = makeMockDb(state);
    // @ts-expect-error minimal test double for select()
    const baseline: ReportSourceBaseline = await captureReportSourceBaseline(db, 'proj-1');
    expect(Object.keys(baseline.findings)).toEqual(['f-1', 'f-old']);
    expect(baseline.edgesCount).toBe(1);
    expect(baseline.imageIds).toEqual(['img-1']);

    // No changes yet -> diff should be clean
    // @ts-expect-error minimal test double for select()
    const cleanDiff = await computeReportSyncDiff(db, 'proj-1', {
      createdAt: t0,
      wordSnapshot: { layout: null, values: {}, sourceBaseline: baseline },
    });
    expect(cleanDiff.hasUpdates).toBe(false);
    expect(cleanDiff.totalChanges).toBe(0);

    // Simulate subsequent pentest progress: fix f-1, remove f-old, add f-2, evolve FACT-1, add FACT-2, add edge & screenshot
    state.findings = [
      {
        id: 'f-1',
        title: '登录 SQL 注入',
        severity: 'critical',
        status: 'fixed',
        createdAt: t0,
        updatedAt: t1,
      },
      {
        id: 'f-2',
        title: '越权修改订单状态',
        severity: 'high',
        status: 'confirmed',
        createdAt: t1,
        updatedAt: t1,
      },
    ];
    state.facts.push({
      factKey: 'FACT-2',
      nodeKind: 'finding',
      state: 'verified',
      summary: '验证订单接口 BOLA 越权',
      createdAt: t1,
      updatedAt: t1,
    });
    state.facts[0] = {
      ...state.facts[0]!,
      state: 'verified',
      updatedAt: t1,
    };
    state.edges.push({ id: 'e-2', createdAt: t1 });
    state.files.push({
      id: 'img-2',
      filename: 'bola-poc.png',
      contentType: 'image/png',
      note: 'BOLA 越权取证截图',
      createdAt: t1,
    });

    // @ts-expect-error minimal test double for select()
    const diff = await computeReportSyncDiff(db, 'proj-1', {
      createdAt: t0,
      wordSnapshot: { layout: null, values: {}, sourceBaseline: baseline },
    });

    expect(diff.hasUpdates).toBe(true);
    expect(diff.addedFindings).toHaveLength(1);
    expect(diff.addedFindings[0]!.id).toBe('f-2');
    expect(diff.updatedFindings).toHaveLength(1);
    expect(diff.updatedFindings[0]!.prevStatus).toBe('confirmed');
    expect(diff.updatedFindings[0]!.status).toBe('fixed');
    expect(diff.removedFindingsCount).toBe(1);
    expect(diff.addedFacts).toHaveLength(1);
    expect(diff.updatedFacts).toHaveLength(1);
    expect(diff.updatedFacts[0]!.prevState).toBe('hypothesis');
    expect(diff.updatedFacts[0]!.state).toBe('verified');
    expect(diff.edgesDelta).toBe(1);
    expect(diff.addedImages).toHaveLength(1);
    expect(diff.addedImages[0]!.previewUrl).toBe('/api/v1/projects/proj-1/files/img-2/preview');
  });
});
