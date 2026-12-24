import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { desc, eq } from 'drizzle-orm';
import type { Database } from '@sentinelforge/database';
import {
  factEdges,
  findings,
  projectFacts,
  projectFiles,
  projects,
} from '@sentinelforge/database/schema';
import { projectFilesDirectory, sanitizeUploadFilename } from '@sentinelforge/shared/workspaces';

const FONT_CANDIDATES = [
  ...(process.env.REPORT_PDF_FONT_PATH ? [process.env.REPORT_PDF_FONT_PATH] : []),
  path.resolve(import.meta.dirname, '../assets/fonts/NotoSansSC-Regular.ttf'),
  path.resolve(import.meta.dirname, '../assets/fonts/NotoSansSC-Regular.otf'),
  path.resolve(import.meta.dirname, '../assets/fonts/report-cjk.ttf'),
  '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
  '/Library/Fonts/Arial Unicode.ttf',
  '/System/Library/Fonts/PingFang.ttc',
  '/System/Library/Fonts/STHeiti Light.ttc',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
  '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
];

let cachedFontFiles: string[] | null = null;
function getExistingFontFiles(): string[] {
  if (cachedFontFiles) return cachedFontFiles;
  cachedFontFiles = FONT_CANDIDATES.filter((p) => existsSync(p)).slice(0, 3);
  return cachedFontFiles;
}

const FONT_STACK =
  'PingFang SC, Noto Sans CJK SC, Noto Sans SC, WenQuanYi Zen Hei, Microsoft YaHei, Arial Unicode MS, sans-serif';

function escXml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function clipCjkText(str: string, maxUnits: number): string {
  const clean = String(str ?? '').replace(/\s+/g, ' ').trim();
  let units = 0;
  let out = '';
  for (const ch of clean) {
    const w = ch.charCodeAt(0) > 255 ? 2 : 1;
    if (units + w > maxUnits) return `${out.trimEnd()}…`;
    out += ch;
    units += w;
  }
  return out;
}

function wrapCjkLines(str: string, maxUnitsPerLine: number, maxLines: number): string[] {
  const clean = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return [''];
  const lines: string[] = [];
  let current = '';
  let units = 0;
  for (const ch of clean) {
    const w = ch.charCodeAt(0) > 255 ? 2 : 1;
    if (units + w > maxUnitsPerLine) {
      if (lines.length === maxLines - 1) {
        lines.push(`${current.trimEnd()}…`);
        return lines;
      }
      lines.push(current);
      current = ch;
      units = w;
    } else {
      current += ch;
      units += w;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

export function renderSvgToPng(svg: string, targetWidth?: number): Buffer {
  const fontFiles = getExistingFontFiles();
  const resvg = new Resvg(svg, {
    ...(targetWidth ? { fitTo: { mode: 'width' as const, value: targetWidth } } : {}),
    font: {
      loadSystemFonts: true,
      ...(fontFiles.length > 0 ? { fontFiles } : {}),
      defaultFontFamily: 'PingFang SC',
    },
  });
  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}

export interface RiskChartInput {
  projectName: string;
  findings: Array<{
    severity: string;
    status: string;
    type?: string | null;
  }>;
}

/**
 * Generates a high-resolution PNG risk distribution chart (KPI summary + severity bars + top vuln types).
 */
export function generateRiskDistributionChartPng(input: RiskChartInput): Buffer {
  const counts: Record<'critical' | 'high' | 'medium' | 'low' | 'info', number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  let confirmed = 0;
  let fixed = 0;
  const typeCounts = new Map<string, number>();

  for (const f of input.findings) {
    const sev = f.severity.toLowerCase();
    if (sev === 'critical' || sev === 'high' || sev === 'medium' || sev === 'low' || sev === 'info') {
      counts[sev] += 1;
    } else {
      counts.info += 1;
    }
    const st = f.status.toLowerCase();
    if (st === 'confirmed') confirmed += 1;
    if (st === 'fixed') fixed += 1;
    const t = (f.type ?? '').trim();
    if (t) typeCounts.set(t, (typeCounts.get(t) ?? 0) + 1);
  }

  const total = input.findings.length;
  const highAndCrit = counts.critical + counts.high;
  const openOrOther = Math.max(0, total - confirmed - fixed);
  const topTypes = Array.from(typeCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  const width = 1200;
  const height = topTypes.length > 0 ? 640 : 560;

  const levels: Array<{
    key: keyof typeof counts;
    label: string;
    color: string;
    bg: string;
  }> = [
    { key: 'critical', label: '严重 (Critical)', color: '#DC2626', bg: '#FEE2E2' },
    { key: 'high', label: '高危 (High)', color: '#EA580C', bg: '#FFEDD5' },
    { key: 'medium', label: '中危 (Medium)', color: '#D97706', bg: '#FEF3C7' },
    { key: 'low', label: '低危 (Low)', color: '#0284C7', bg: '#E0F2FE' },
    { key: 'info', label: '信息 (Info)', color: '#64748B', bg: '#F1F5F9' },
  ];

  const maxCount = Math.max(1, ...levels.map((l) => counts[l.key]));
  const barX = 240;
  const barMaxW = 760;

  const kpis = [
    { label: '发现漏洞总数', value: String(total), accent: '#0369A1', bg: '#F0F9FF' },
    { label: '严重 / 高危', value: String(highAndCrit), accent: '#DC2626', bg: '#FEF2F2' },
    { label: '已确认风险', value: String(confirmed), accent: '#0F766E', bg: '#F0FDFA' },
    { label: '已修复 / 其他', value: `${fixed} / ${openOrOther}`, accent: '#475569', bg: '#F8FAFC' },
  ];

  const kpiSvg = kpis
    .map((k, idx) => {
      const x = 48 + idx * 280;
      return `
        <rect x="${x}" y="106" width="260" height="84" rx="12" fill="${k.bg}" stroke="#E2E8F0" stroke-width="1"/>
        <text x="${x + 20}" y="136" font-family="${FONT_STACK}" font-size="14" fill="#64748B">${escXml(k.label)}</text>
        <text x="${x + 20}" y="174" font-family="${FONT_STACK}" font-size="30" font-weight="700" fill="${k.accent}">${escXml(k.value)}</text>
      `;
    })
    .join('');

  const barsSvg = levels
    .map((lvl, idx) => {
      const y = 240 + idx * 58;
      const cnt = counts[lvl.key];
      const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
      const barW = cnt > 0 ? Math.max(10, Math.round((cnt / maxCount) * barMaxW)) : 0;
      return `
        <circle cx="60" cy="${y + 16}" r="6" fill="${lvl.color}"/>
        <text x="76" y="${y + 21}" font-family="${FONT_STACK}" font-size="15" font-weight="600" fill="#1E293B">${escXml(lvl.label)}</text>
        <rect x="${barX}" y="${y + 4}" width="${barMaxW}" height="24" rx="12" fill="#F1F5F9"/>
        ${barW > 0 ? `<rect x="${barX}" y="${y + 4}" width="${barW}" height="24" rx="12" fill="${lvl.color}"/>` : ''}
        <text x="${barX + barMaxW + 20}" y="${y + 22}" font-family="${FONT_STACK}" font-size="15" font-weight="700" fill="#0F172A">${cnt} 条</text>
        <text x="${barX + barMaxW + 86}" y="${y + 22}" font-family="${FONT_STACK}" font-size="14" fill="#64748B">(${pct}%)</text>
      `;
    })
    .join('');

  let typesSvg = '';
  if (topTypes.length > 0) {
    let cursorX = 160;
    const pills = topTypes
      .map(([name, cnt]) => {
        const text = `${clipCjkText(name, 16)} (${cnt})`;
        const pillW = Math.min(200, Math.max(88, text.length * 10 + 28));
        const x = cursorX;
        cursorX += pillW + 12;
        if (x + pillW > width - 40) return '';
        return `
          <rect x="${x}" y="556" width="${pillW}" height="32" rx="16" fill="#F0F9FF" stroke="#BAE6FD" stroke-width="1"/>
          <text x="${x + pillW / 2}" y="577" text-anchor="middle" font-family="${FONT_STACK}" font-size="13" font-weight="600" fill="#0369A1">${escXml(text)}</text>
        `;
      })
      .join('');
    typesSvg = `
      <line x1="48" y1="536" x2="${width - 48}" y2="536" stroke="#E2E8F0" stroke-width="1"/>
      <text x="48" y="577" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#475569">高频漏洞类型</text>
      ${pills}
    `;
  }

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect width="${width}" height="${height}" rx="18" fill="#FFFFFF"/>
      <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="18" fill="none" stroke="#CBD5E1" stroke-width="1"/>
      <rect x="0" y="0" width="${width}" height="6" rx="3" fill="#0369A1"/>
      <text x="48" y="52" font-family="${FONT_STACK}" font-size="24" font-weight="700" fill="#0F172A">安全风险等级分布总览</text>
      <text x="48" y="80" font-family="${FONT_STACK}" font-size="14" fill="#64748B">评估项目：${escXml(clipCjkText(input.projectName, 44))} · 统计时间：${new Date().toISOString().slice(0, 10)}</text>
      ${kpiSvg}
      ${barsSvg}
      ${typesSvg}
    </svg>
  `;

  return renderSvgToPng(svg, 1600);
}

export interface AttackGraphInput {
  projectName: string;
  endpoint?: string | null;
  facts: Array<{
    factKey: string;
    nodeKind: string;
    state: string;
    summary: string;
  }>;
  edges: Array<{
    sourceFactKey: string;
    targetFactKey: string;
    edgeType: string;
  }>;
  findings: Array<{
    id: string;
    title: string;
    severity: string;
    status: string;
  }>;
}

interface LayoutNode {
  id: string;
  col: number;
  title: string;
  badge: string;
  accent: string;
  bg: string;
  border: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Generates a high-resolution PNG layered Penetration Route / Attack Path diagram
 * from the project's exploration graph nodes, edges, and confirmed findings.
 */
export function generateAttackGraphPng(input: AttackGraphInput): Buffer {
  // Build prioritized 4-column layered attack route:
  // Col 0: Target / Scope entry
  // Col 1: Key Recon & Confirmed Facts
  // Col 2: Attack Intents / Chained Pivots
  // Col 3: Verified Vulnerabilities / Impact
  const connectedKeys = new Set<string>();
  for (const e of input.edges) {
    connectedKeys.add(e.sourceFactKey);
    connectedKeys.add(e.targetFactKey);
  }

  const scoreFact = (f: AttackGraphInput['facts'][number]) => {
    let s = 0;
    if (f.state === 'confirmed') s += 40;
    else if (f.state === 'testing') s += 20;
    else if (f.state === 'ruled_out') s -= 30;
    if (connectedKeys.has(f.factKey)) s += 25;
    if (f.nodeKind === 'finding') s += 30;
    if (f.nodeKind === 'intent') s += 15;
    return s;
  };

  const activeFacts = input.facts.filter((f) => f.state !== 'ruled_out');
  const pool = activeFacts.length > 0 ? activeFacts : input.facts;

  const col0: LayoutNode[] = [];
  const col1: LayoutNode[] = [];
  const col2: LayoutNode[] = [];
  const col3: LayoutNode[] = [];

  // Entry node
  const rootFacts = pool
    .filter((f) => f.nodeKind === 'begin' || f.nodeKind === 'goal')
    .sort((a, b) => scoreFact(b) - scoreFact(a))
    .slice(0, 2);

  if (rootFacts.length > 0) {
    for (const f of rootFacts) {
      col0.push({
        id: f.factKey,
        col: 0,
        title: f.summary,
        badge: f.nodeKind === 'goal' ? '评估目标' : '评估起点',
        accent: '#0369A1',
        bg: '#F0F9FF',
        border: '#7DD3FC',
        x: 0,
        y: 0,
        w: 250,
        h: 82,
      });
    }
  } else {
    col0.push({
      id: '__root__',
      col: 0,
      title: input.endpoint || input.projectName,
      badge: '目标入口',
      accent: '#0369A1',
      bg: '#F0F9FF',
      border: '#7DD3FC',
      x: 0,
      y: 0,
      w: 250,
      h: 82,
    });
  }

  // Col 1: Key Facts / Recon discoveries
  const factNodes = pool
    .filter((f) => f.nodeKind === 'fact' || f.nodeKind === 'hint' || f.nodeKind === 'digest')
    .sort((a, b) => scoreFact(b) - scoreFact(a))
    .slice(0, 5);
  for (const f of factNodes) {
    col1.push({
      id: f.factKey,
      col: 1,
      title: f.summary,
      badge: f.state === 'confirmed' ? '已确认事实' : '线索发现',
      accent: '#0F766E',
      bg: '#F0FDFA',
      border: '#99F6E4',
      x: 0,
      y: 0,
      w: 260,
      h: 82,
    });
  }

  // Col 2: Intents / Attack Paths
  const intentNodes = pool
    .filter((f) => f.nodeKind === 'intent')
    .sort((a, b) => scoreFact(b) - scoreFact(a))
    .slice(0, 5);
  for (const f of intentNodes) {
    col2.push({
      id: f.factKey,
      col: 2,
      title: f.summary,
      badge: f.state === 'confirmed' ? '攻击路径 · 已验证' : '攻击推演',
      accent: '#7C3AED',
      bg: '#F5F3FF',
      border: '#DDD6FE',
      x: 0,
      y: 0,
      w: 260,
      h: 82,
    });
  }

  // Col 3: Finding nodes (prefer graph finding nodes, backfill from highest-severity project findings)
  const sevRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  const sevStyle: Record<string, { label: string; accent: string; bg: string; border: string }> = {
    critical: { label: '严重漏洞', accent: '#DC2626', bg: '#FEF2F2', border: '#FCA5A5' },
    high: { label: '高危漏洞', accent: '#EA580C', bg: '#FFF7ED', border: '#FDBA74' },
    medium: { label: '中危漏洞', accent: '#D97706', bg: '#FFFBEB', border: '#FCD34D' },
    low: { label: '低危漏洞', accent: '#0284C7', bg: '#F0F9FF', border: '#7DD3FC' },
    info: { label: '信息风险', accent: '#475569', bg: '#F8FAFC', border: '#CBD5E1' },
  };

  const findingGraphNodes = pool
    .filter((f) => f.nodeKind === 'finding')
    .sort((a, b) => scoreFact(b) - scoreFact(a))
    .slice(0, 5);

  for (const f of findingGraphNodes) {
    col3.push({
      id: f.factKey,
      col: 3,
      title: f.summary,
      badge: '漏洞成果',
      accent: '#DC2626',
      bg: '#FEF2F2',
      border: '#FCA5A5',
      x: 0,
      y: 0,
      w: 270,
      h: 82,
    });
  }
  if (col3.length < 5) {
    const sortedFindings = [...input.findings].sort(
      (a, b) => (sevRank[a.severity.toLowerCase()] ?? 9) - (sevRank[b.severity.toLowerCase()] ?? 9),
    );
    for (const f of sortedFindings) {
      if (col3.length >= 5) break;
      if (col3.some((n) => n.title.includes(f.title.slice(0, 12)))) continue;
      const st = sevStyle[f.severity.toLowerCase()] ?? sevStyle.info!;
      col3.push({
        id: `finding-${f.id}`,
        col: 3,
        title: f.title,
        badge: st.label,
        accent: st.accent,
        bg: st.bg,
        border: st.border,
        x: 0,
        y: 0,
        w: 270,
        h: 82,
      });
    }
  }

  // Collapse empty intermediate columns cleanly
  const activeCols = [col0, col1, col2, col3].filter((c) => c.length > 0);
  const colHeaders = [
    { col: col0, label: '01 · 评估起点与目标' },
    { col: col1, label: '02 · 资产测绘与关键线索' },
    { col: col2, label: '03 · 攻击推演与路径' },
    { col: col3, label: '04 · 漏洞验证成果' },
  ].filter((h) => h.col.length > 0);

  const maxRows = Math.max(1, ...activeCols.map((c) => c.length));
  const topOffset = 148;
  const rowGap = 104;
  const height = Math.max(460, topOffset + maxRows * rowGap + 74);
  const colWidth = 270;
  const colGap = 68;
  const marginX = 48;
  const width = Math.max(
    1120,
    marginX * 2 + activeCols.length * colWidth + Math.max(0, activeCols.length - 1) * colGap,
  );

  // Position nodes centered vertically per column
  const nodeMap = new Map<string, LayoutNode>();
  const totalGridH = (maxRows - 1) * rowGap + 82;
  activeCols.forEach((colNodes, cIdx) => {
    const x = marginX + cIdx * (colWidth + colGap);
    const colH = (colNodes.length - 1) * rowGap + 82;
    const startY = topOffset + Math.round((totalGridH - colH) / 2);
    colNodes.forEach((n, rIdx) => {
      n.x = x;
      n.y = startY + rIdx * rowGap;
      n.w = colWidth;
      nodeMap.set(n.id, n);
    });
  });

  // Collect visible edges (real graph edges first, plus clean structural guide edges if sparse)
  const renderedEdges: Array<{ from: LayoutNode; to: LayoutNode; dashed?: boolean }> = [];
  const edgePairSet = new Set<string>();
  const addEdge = (from: LayoutNode, to: LayoutNode, dashed = false) => {
    if (from.id === to.id) return;
    const k = `${from.id}->${to.id}`;
    if (edgePairSet.has(k)) return;
    edgePairSet.add(k);
    renderedEdges.push({ from, to, dashed });
  };

  for (const e of input.edges) {
    const from = nodeMap.get(e.sourceFactKey);
    const to = nodeMap.get(e.targetFactKey);
    if (from && to && from.x < to.x) {
      addEdge(from, to, false);
    }
  }

  // Ensure every downstream node has at least one incoming visual path from previous column
  for (let cIdx = 1; cIdx < activeCols.length; cIdx++) {
    const prevCol = activeCols[cIdx - 1]!;
    const currCol = activeCols[cIdx]!;
    for (let rIdx = 0; rIdx < currCol.length; rIdx++) {
      const target = currCol[rIdx]!;
      const hasIncoming = renderedEdges.some((e) => e.to.id === target.id);
      if (!hasIncoming && prevCol.length > 0) {
        const src = prevCol[Math.min(rIdx, prevCol.length - 1)]!;
        addEdge(src, target, true);
      }
    }
  }

  const edgesSvg = renderedEdges
    .map(({ from, to, dashed }) => {
      const x1 = from.x + from.w;
      const y1 = from.y + from.h / 2;
      const x2 = to.x - 4;
      const y2 = to.y + to.h / 2;
      const dx = Math.max(32, (x2 - x1) * 0.45);
      return `<path d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}" fill="none" stroke="${
        dashed ? '#CBD5E1' : '#0284C7'
      }" stroke-width="${dashed ? 1.5 : 2}" ${
        dashed ? 'stroke-dasharray="5 4"' : ''
      } marker-end="url(#${dashed ? 'arrow-muted' : 'arrow-primary'})"/>`;
    })
    .join('');

  const headersSvg = colHeaders
    .map((h, cIdx) => {
      const x = marginX + cIdx * (colWidth + colGap);
      return `
        <rect x="${x}" y="102" width="${colWidth}" height="30" rx="8" fill="#F1F5F9"/>
        <text x="${x + 12}" y="122" font-family="${FONT_STACK}" font-size="13" font-weight="700" fill="#475569">${escXml(h.label)}</text>
      `;
    })
    .join('');

  const nodesSvg = Array.from(nodeMap.values())
    .map((n) => {
      const lines = wrapCjkLines(n.title, 28, 2);
      const textSvg = lines
        .map(
          (line, idx) =>
            `<text x="${n.x + 14}" y="${n.y + 46 + idx * 19}" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#0F172A">${escXml(line)}</text>`,
        )
        .join('');
      return `
        <rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="12" fill="${n.bg}" stroke="${n.border}" stroke-width="1.5"/>
        <rect x="${n.x}" y="${n.y + 10}" width="4" height="${n.h - 20}" rx="2" fill="${n.accent}"/>
        <text x="${n.x + 14}" y="${n.y + 23}" font-family="${FONT_STACK}" font-size="11.5" font-weight="700" fill="${n.accent}">${escXml(n.badge)}</text>
        ${textSvg}
      `;
    })
    .join('');

  const subtitle = `评估项目：${clipCjkText(input.projectName, 40)} · 探索节点 ${input.facts.length} 个 · 关系边 ${input.edges.length} 条 · 漏洞 ${input.findings.length} 项`;

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <defs>
        <marker id="arrow-primary" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#0284C7"/>
        </marker>
        <marker id="arrow-muted" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#CBD5E1"/>
        </marker>
      </defs>
      <rect width="${width}" height="${height}" rx="18" fill="#FFFFFF"/>
      <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="18" fill="none" stroke="#CBD5E1" stroke-width="1"/>
      <rect x="0" y="0" width="${width}" height="6" rx="3" fill="#0369A1"/>
      <text x="48" y="48" font-family="${FONT_STACK}" font-size="24" font-weight="700" fill="#0F172A">渗透测试攻击路径与探索线路图</text>
      <text x="48" y="76" font-family="${FONT_STACK}" font-size="14" fill="#64748B">${escXml(subtitle)}</text>
      ${headersSvg}
      ${edgesSvg}
      ${nodesSvg}
      <text x="48" y="${height - 20}" font-family="${FONT_STACK}" font-size="12" fill="#94A3B8">实线表示已记录的图谱推导关系，虚线表示阶段演进路径 · SecDeck 自动生成</text>
    </svg>
  `;

  return renderSvgToPng(svg, 1600);
}

/**
 * Generates a risk distribution chart or penetration route diagram for a project
 * and permanently archives it into project_files as a stable PNG image asset.
 */
export async function generateAndSaveProjectVisual(opts: {
  db: Database;
  dataDirectory: string;
  projectId: string;
  actorId: string;
  kind: 'risk_chart' | 'attack_graph';
}): Promise<{
  fileId: string;
  filename: string;
  caption: string;
  previewUrl: string;
  markdown: string;
  size: number;
}> {
  const [[proj], findingRows] = await Promise.all([
    opts.db.select().from(projects).where(eq(projects.id, opts.projectId)),
    opts.db
      .select({
        id: findings.id,
        title: findings.title,
        severity: findings.severity,
        status: findings.status,
        type: findings.type,
      })
      .from(findings)
      .where(eq(findings.project_id, opts.projectId))
      .orderBy(desc(findings.updated_at)),
  ]);
  const projectName = proj?.name || '安全评估项目';
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');

  let pngBytes: Buffer;
  let filename: string;
  let caption: string;

  if (opts.kind === 'risk_chart') {
    pngBytes = generateRiskDistributionChartPng({
      projectName,
      findings: findingRows,
    });
    filename = sanitizeUploadFilename(`risk-distribution-${stamp}.png`);
    caption = `${projectName} 安全风险等级分布图`;
  } else {
    const [factRows, edgeRows] = await Promise.all([
      opts.db
        .select({
          factKey: projectFacts.fact_key,
          nodeKind: projectFacts.node_kind,
          state: projectFacts.exploration_state,
          summary: projectFacts.summary,
        })
        .from(projectFacts)
        .where(eq(projectFacts.project_id, opts.projectId))
        .orderBy(desc(projectFacts.updated_at))
        .limit(120),
      opts.db
        .select({
          sourceFactKey: factEdges.source_fact_key,
          targetFactKey: factEdges.target_fact_key,
          edgeType: factEdges.edge_type,
        })
        .from(factEdges)
        .where(eq(factEdges.project_id, opts.projectId))
        .limit(200),
    ]);
    pngBytes = generateAttackGraphPng({
      projectName,
      endpoint: proj?.endpoint,
      facts: factRows,
      edges: edgeRows,
      findings: findingRows,
    });
    filename = sanitizeUploadFilename(`attack-route-${stamp}.png`);
    caption = `${projectName} 渗透攻击路径与探索线路图`;
  }

  const fileId = randomUUID();
  const projectDir = await projectFilesDirectory(opts.dataDirectory, opts.projectId);
  await writeFile(path.join(projectDir, fileId), pngBytes, { mode: 0o600 });
  const sha256 = createHash('sha256').update(pngBytes).digest('hex');

  await opts.db.insert(projectFiles).values({
    id: fileId,
    projectId: opts.projectId,
    filename,
    contentType: 'image/png',
    size: pngBytes.length,
    sha256,
    storageKey: `${opts.projectId}/${fileId}`,
    note: caption,
    createdBy: opts.actorId,
  });

  const previewUrl = `/api/v1/projects/${opts.projectId}/files/${fileId}/preview`;
  return {
    fileId,
    filename,
    caption,
    previewUrl,
    markdown: `![${caption}](${previewUrl})`,
    size: pngBytes.length,
  };
}
