import { existsSync } from 'node:fs';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { XMLParser } from 'fast-xml-parser';
import { strFromU8 } from 'fflate';
import { marked, type Token, type Tokens } from 'marked';
import PDFDocument from 'pdfkit';
import type {
  ReportExportRules,
  ReportTemplateStructureSummary,
  ReportWordLayout,
} from '@sentinelforge/database/schema';
import { applyWordLayout, inspectWordLayout, unpackReportWord } from './report-word-layout.js';
import { fitImageToBox, type ResolvedReportImage } from './report-images.js';

export async function reportStorageDir(dataDirectory: string, ...segments: string[]) {
  const dir = path.join(dataDirectory, 'reports', ...segments);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  processEntities: false,
  isArray: (tagName) =>
    ['style', 'p', 'tbl', 'tr', 'tc', 'r', 't', 'color', 'rFonts'].includes(tagName),
});

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function extractTextDeep(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractTextDeep).join('');
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    let out = '';
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('@_') || k === '#text') continue;
      if (k === 't') {
        for (const tItem of asArray(v)) {
          if (typeof tItem === 'string' || typeof tItem === 'number') {
            out += String(tItem);
          } else if (tItem && typeof tItem === 'object' && '#text' in (tItem as Record<string, unknown>)) {
            out += String((tItem as Record<string, unknown>)['#text'] ?? '');
          }
        }
      } else if (k === 'tab') {
        out += ' ';
      } else if (k === 'br') {
        out += '\n';
      } else if (k !== 'instrText' && k !== 'delText' && k !== 'posOffset') {
        out += extractTextDeep(v);
      }
    }
    return out;
  }
  return '';
}

function collectNodesByKey(node: unknown, key: string, acc: Record<string, unknown>[] = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const item of node) collectNodesByKey(item, key, acc);
    return acc;
  }
  const obj = node as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (k === key) {
      for (const item of asArray(v)) {
        if (item && typeof item === 'object') acc.push(item as Record<string, unknown>);
      }
    } else if (!k.startsWith('@_')) {
      collectNodesByKey(v, key, acc);
    }
  }
  return acc;
}

export interface QuantizedTemplateResult {
  structureSummary: ReportTemplateStructureSummary;
  markdownSpec: string;
  exportRules: ReportExportRules;
}

/**
 * Pure Node.js .docx template quantizer using fflate + fast-xml-parser (zero Python dependency).
 */
export async function quantizeDocxTemplate(docxPath: string): Promise<QuantizedTemplateResult> {
  try {
    const buf = await readFile(docxPath);
    const files = unpackReportWord(buf);

    const styleNames = new Map<string, string>();
    const styleNodes = new Map<string, Record<string, unknown>>();
    let docDefaultFont = '';

    if (files['word/styles.xml']) {
      const stylesXml = strFromU8(files['word/styles.xml']);
      const stylesDoc = xmlParser.parse(stylesXml) as Record<string, unknown>;
      const stylesRoot = (stylesDoc.styles ?? stylesDoc) as Record<string, unknown>;
      const docDefaults = stylesRoot.docDefaults as Record<string, unknown> | undefined;
      if (docDefaults) {
        const rFontsList = collectNodesByKey(docDefaults, 'rFonts');
        for (const rf of rFontsList) {
          const f = String(rf['@_eastAsia'] || rf['@_ascii'] || rf['@_hAnsi'] || '').trim();
          if (f) {
            docDefaultFont = f;
            break;
          }
        }
      }
      for (const st of asArray(stylesRoot.style as Record<string, unknown>[])) {
        const sid = String(st['@_styleId'] || '').trim();
        const nameNode = st.name as Record<string, unknown> | undefined;
        const sname = String(nameNode?.['@_val'] || sid).trim();
        if (sid) {
          styleNames.set(sid, sname || sid);
          styleNodes.set(sid, st);
        }
      }
    }

    if (!files['word/document.xml']) {
      return {
        structureSummary: { error: '无效的 .docx 文件：缺少 word/document.xml' },
        markdownSpec: '',
        exportRules: {},
      };
    }

    const docXml = strFromU8(files['word/document.xml']);
    const docParsed = xmlParser.parse(docXml) as Record<string, unknown>;
    const documentRoot = (docParsed.document ?? docParsed) as Record<string, unknown>;
    const body = (documentRoot.body ?? documentRoot) as Record<string, unknown>;

    const headings: Array<{ level: number; text: string; style: string }> = [];
    const outlineLines: string[] = [];
    const placeholders = new Set<string>();
    const styles = new Set<string>();
    const placeholderRe = /\{\{[^}]+\}\}|\{%[^%]+%\}/g;
    const fontCounter = new Map<string, number>();
    const headingColors: string[] = [];

    const paragraphs = asArray(body.p as Record<string, unknown>[]);
    for (const p of paragraphs) {
      const pPr = p.pPr as Record<string, unknown> | undefined;
      const pStyleNode = pPr?.pStyle as Record<string, unknown> | undefined;
      const sid = String(pStyleNode?.['@_val'] || '').trim();
      const sname = styleNames.get(sid) ?? sid;
      if (sname) styles.add(sname);

      let outlineLvl: number | null = null;
      const olNode = pPr?.outlineLvl as Record<string, unknown> | undefined;
      if (olNode && olNode['@_val'] !== undefined) {
        const parsedLvl = Number(olNode['@_val']);
        if (Number.isFinite(parsedLvl)) outlineLvl = parsedLvl + 1;
      }

      for (const rf of collectNodesByKey(p, 'rFonts')) {
        const f = String(rf['@_eastAsia'] || rf['@_ascii'] || rf['@_hAnsi'] || '').trim();
        if (f) fontCounter.set(f, (fontCounter.get(f) ?? 0) + 1);
      }

      const txt = extractTextDeep(p).trim();
      if (txt) {
        for (const m of txt.match(placeholderRe) ?? []) {
          placeholders.add(m.trim());
        }
      }

      const low = `${sname} ${sid}`.toLowerCase();
      const isHeading =
        low.includes('heading') ||
        low.includes('标题') ||
        low.startsWith('title') ||
        (outlineLvl !== null && outlineLvl >= 1 && outlineLvl <= 4);

      if (txt && isHeading) {
        let lvl = outlineLvl !== null && outlineLvl >= 1 && outlineLvl <= 4 ? outlineLvl : 1;
        if (outlineLvl === null) {
          const m = (sname || sid).match(/(\d+)/);
          if (m) lvl = Math.max(1, Math.min(4, Number(m[1])));
        }
        const clipped = txt.slice(0, 120);
        headings.push({ level: lvl, text: clipped, style: sname || sid });
        outlineLines.push(`${'#'.repeat(lvl)} ${clipped}`);

        for (const col of collectNodesByKey(p, 'color')) {
          const v = String(col['@_val'] || '').trim();
          if (v && !['auto', '000000'].includes(v.toLowerCase())) {
            headingColors.push(v.toUpperCase());
          }
        }
      }
    }

    for (const [sid, st] of styleNodes.entries()) {
      const sname = (styleNames.get(sid) ?? sid).toLowerCase();
      if (sname.includes('heading') || sname.includes('标题')) {
        for (const col of collectNodesByKey(st, 'color')) {
          const v = String(col['@_val'] || '').trim();
          if (v && !['auto', '000000'].includes(v.toLowerCase())) {
            headingColors.unshift(v.toUpperCase());
          }
        }
      }
    }

    const tables: Array<{ index: number; rows: number; cols: number; headers: string[] }> = [];
    const tblBgCounter = new Map<string, number>();
    const rawTables = asArray(body.tbl as Record<string, unknown>[]).slice(0, 30);

    for (let idx = 0; idx < rawTables.length; idx++) {
      const tbl = rawTables[idx];
      const rows = asArray(tbl.tr as Record<string, unknown>[]);
      let colCount = 0;
      let headers: string[] = [];
      if (rows.length > 0) {
        const firstCells = asArray(rows[0].tc as Record<string, unknown>[]);
        colCount = firstCells.length;
        headers = firstCells
          .slice(0, 12)
          .map((c) => extractTextDeep(c).trim().replace(/\s+/g, ' ').slice(0, 60));
        for (const c of firstCells) {
          for (const shd of collectNodesByKey(c, 'shd')) {
            const fill = String(shd['@_fill'] || '').trim();
            if (fill && !['auto', 'ffffff', ''].includes(fill.toLowerCase())) {
              tblBgCounter.set(fill.toUpperCase(), (tblBgCounter.get(fill.toUpperCase()) ?? 0) + 1);
            }
          }
        }
      }
      for (const r of rows) {
        for (const c of asArray(r.tc as Record<string, unknown>[])) {
          const cellTxt = extractTextDeep(c);
          for (const m of cellTxt.match(placeholderRe) ?? []) {
            placeholders.add(m.trim());
          }
        }
      }
      tables.push({ index: idx, rows: rows.length, cols: colCount, headers });
    }

    const specParts: string[] = [
      '<!-- 模板内容规范：AI 撰写与在线编辑必须严格遵循以下章节与字段结构 -->',
      '',
    ];
    if (outlineLines.length > 0) {
      specParts.push('## 文档结构大纲', ...outlineLines.slice(0, 40), '');
    } else {
      specParts.push(
        '# 安全评估报告',
        '## 一. 项目实施摘要',
        '## 二. 测试结果综述',
        '## 三. 漏洞详情',
        '## 四. 整体整改建议',
        '',
      );
    }

    if (tables.length > 0) {
      specParts.push('## 模板表格字段要求');
      for (const tb of tables.slice(0, 12)) {
        const cols = tb.headers.filter(Boolean);
        if (cols.length > 0) {
          specParts.push(
            `- 表格 ${tb.index + 1}（${tb.rows}行×${tb.cols}列）：| ${cols.join(' | ')} |`,
          );
        }
      }
      specParts.push('');
    }

    specParts.push(
      '## 单条漏洞输出规范',
      '- 按严重程度（严重 > 高危 > 中危 > 低危 > 信息）排序输出',
      '- 每条漏洞必须包含：漏洞等级、影响目标、漏洞描述、复现步骤与脱敏证据、整改建议',
    );

    let pageHeader = '';
    let pageFooter = '';
    for (const name of Object.keys(files).sort()) {
      if (/^word\/header\d*\.xml$/.test(name)) {
        const parsed = xmlParser.parse(strFromU8(files[name]));
        const t = extractTextDeep(parsed).replace(/\s+/g, ' ').trim();
        for (const m of t.match(placeholderRe) ?? []) {
          placeholders.add(m.trim());
        }
        if (!pageHeader && t) pageHeader = t.slice(0, 120);
      } else if (/^word\/footer\d*\.xml$/.test(name)) {
        const parsed = xmlParser.parse(strFromU8(files[name]));
        const t = extractTextDeep(parsed).replace(/\s+/g, ' ').trim();
        for (const m of t.match(placeholderRe) ?? []) {
          placeholders.add(m.trim());
        }
        if (!pageFooter && t) pageFooter = t.slice(0, 120);
      }
    }

    const topFont = [...fontCounter.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const detectedFont = topFont || docDefaultFont || 'Microsoft YaHei';
    const detectedHeadingColor = headingColors[0] ? `#${headingColors[0]}` : '#0369A1';
    const detectedTblBg =
      [...tblBgCounter.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'E0F2FE';

    return {
      structureSummary: {
        headings: headings.slice(0, 80),
        tables,
        paragraphCount: paragraphs.length,
        placeholders: [...placeholders].sort().slice(0, 100),
        styles: [...styles].sort().slice(0, 60),
        word: inspectWordLayout(files),
      },
      markdownSpec: specParts.join('\n'),
      exportRules: {
        fontFamily: detectedFont,
        headingColor: detectedHeadingColor,
        tableHeaderBg: detectedTblBg,
        pageHeader,
        pageFooter,
      },
    };
  } catch (err) {
    return {
      structureSummary: {
        error: err instanceof Error ? err.message : '无法解析模板结构',
      },
      markdownSpec: '',
      exportRules: {},
    };
  }
}

export async function quantizeMarkdownTemplate(mdPath: string): Promise<QuantizedTemplateResult> {
  try {
    const raw = await readFile(mdPath, 'utf8');
    const tokens = marked.lexer(raw || '');
    const headings: Array<{ level: number; text: string; style: string }> = [];
    const tables: Array<{ index: number; rows: number; cols: number; headers: string[] }> = [];
    const placeholders = new Set<string>();
    const placeholderRe = /\{\{[^}]+\}\}|\{%[^%]+%\}/g;
    let paragraphCount = 0;

    for (const m of raw.match(placeholderRe) ?? []) {
      placeholders.add(m.trim());
    }

    for (const tok of tokens) {
      if (tok.type === 'heading') {
        const h = tok as Tokens.Heading;
        headings.push({
          level: Math.max(1, Math.min(4, h.depth)),
          text: h.text.slice(0, 120),
          style: `Heading ${h.depth}`,
        });
      } else if (tok.type === 'paragraph') {
        paragraphCount += 1;
      } else if (tok.type === 'table') {
        const tb = tok as Tokens.Table;
        tables.push({
          index: tables.length,
          rows: tb.rows.length + 1,
          cols: tb.header.length,
          headers: tb.header.slice(0, 12).map((c) => c.text.trim().slice(0, 60)),
        });
      }
    }

    return {
      structureSummary: {
        headings: headings.slice(0, 80),
        tables: tables.slice(0, 30),
        paragraphCount,
        placeholders: [...placeholders].sort().slice(0, 100),
        styles: ['Markdown'],
      },
      markdownSpec: raw.trim(),
      exportRules: {
        fontFamily: 'Microsoft YaHei',
        headingColor: '#0369A1',
        tableHeaderBg: 'E0F2FE',
        pageHeader: '',
        pageFooter: '',
      },
    };
  } catch (err) {
    return {
      structureSummary: {
        error: err instanceof Error ? err.message : '无法解析 Markdown 模板',
      },
      markdownSpec: '',
      exportRules: {},
    };
  }
}

export async function inspectDocxStructure(
  docxPath: string,
): Promise<ReportTemplateStructureSummary> {
  const quantized = await quantizeDocxTemplate(docxPath);
  return quantized.structureSummary;
}

function normalizeHexColor(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw.replace(/^#/, '').trim();
  return /^[0-9A-Fa-f]{6}$/.test(cleaned) ? cleaned.toUpperCase() : fallback;
}

function inlineTokensToRuns(
  tokens: Token[] | undefined,
  fontFamily: string,
  baseColor?: string,
): TextRun[] {
  if (!tokens || tokens.length === 0) return [];
  const runs: TextRun[] = [];
  for (const tok of tokens) {
    if (tok.type === 'text' || tok.type === 'escape') {
      const t = (tok as Tokens.Text).tokens
        ? inlineTokensToRuns((tok as Tokens.Text).tokens, fontFamily, baseColor)
        : [
            new TextRun({
              text: (tok as Tokens.Text).text,
              font: fontFamily,
              color: baseColor,
              size: 21,
            }),
          ];
      runs.push(...t);
    } else if (tok.type === 'strong') {
      const inner = (tok as Tokens.Strong).tokens ?? [];
      for (const child of inlineTokensToRuns(inner, fontFamily, baseColor)) {
        runs.push(child);
      }
      if (inner.length === 0) {
        runs.push(
          new TextRun({
            text: (tok as Tokens.Strong).text,
            bold: true,
            font: fontFamily,
            color: baseColor,
            size: 21,
          }),
        );
      } else {
        // Re-wrap strong text cleanly when simple
        const plain = (tok as Tokens.Strong).text;
        runs.splice(runs.length - inner.length, inner.length);
        runs.push(
          new TextRun({
            text: plain,
            bold: true,
            font: fontFamily,
            color: baseColor,
            size: 21,
          }),
        );
      }
    } else if (tok.type === 'em') {
      runs.push(
        new TextRun({
          text: (tok as Tokens.Em).text,
          italics: true,
          font: fontFamily,
          color: baseColor,
          size: 21,
        }),
      );
    } else if (tok.type === 'codespan') {
      runs.push(
        new TextRun({
          text: ` ${(tok as Tokens.Codespan).text} `,
          font: 'Consolas',
          color: '0F172A',
          size: 19,
          shading: { type: ShadingType.CLEAR, fill: 'F1F5F9', color: 'auto' },
        }),
      );
    } else if (tok.type === 'link') {
      const linkTok = tok as Tokens.Link;
      runs.push(
        new TextRun({
          text: linkTok.text || linkTok.href,
          font: fontFamily,
          color: '0369A1',
          underline: {},
          size: 21,
        }),
      );
    } else if (tok.type === 'br') {
      runs.push(new TextRun({ break: 1 }));
    } else if ('raw' in tok && typeof tok.raw === 'string') {
      runs.push(new TextRun({ text: tok.raw, font: fontFamily, color: baseColor, size: 21 }));
    }
  }
  return runs;
}

/**
 * Pure Node.js deterministic Markdown -> .docx renderer using marked + docx.
 */
export async function renderMarkdownToDocxDeterministic(
  markdown: string,
  outDocxPath: string,
  options?: {
    exportRules?: ReportExportRules | null;
    resolveImage?: (src: string) => Promise<ResolvedReportImage | null>;
    word?: {
      original: Uint8Array;
      layout: ReportWordLayout;
      values: Record<string, string>;
      allowPartial?: boolean;
    };
  },
): Promise<boolean> {
  await mkdir(path.dirname(outDocxPath), { recursive: true, mode: 0o700 });
  const rules = options?.exportRules ?? {};
  const fontFamily = rules.fontFamily || 'Microsoft YaHei';
  const headingHex = normalizeHexColor(rules.headingColor, '0369A1');
  const tableHeaderBg = normalizeHexColor(rules.tableHeaderBg, 'E0F2FE');

  const children: Array<Paragraph | Table> = [];
  const tokens = marked.lexer(markdown || '');

  const headingLevelMap: Record<number, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
    1: HeadingLevel.HEADING_1,
    2: HeadingLevel.HEADING_2,
    3: HeadingLevel.HEADING_3,
    4: HeadingLevel.HEADING_4,
    5: HeadingLevel.HEADING_5,
    6: HeadingLevel.HEADING_6,
  };
  const headingSizes: Record<number, number> = {
    1: 34,
    2: 28,
    3: 24,
    4: 22,
  };

  const renderList = (listTok: Tokens.List, level = 0) => {
    listTok.items.forEach((item, idx) => {
      const prefix = listTok.ordered ? `${idx + 1}. ` : '• ';
      const itemText = item.text.split('\n')[0] || '';
      children.push(
        new Paragraph({
          indent: { left: 360 + level * 320 },
          spacing: { before: 40, after: 40 },
          children: [
            new TextRun({ text: prefix, bold: true, font: fontFamily, size: 21 }),
            new TextRun({ text: itemText, font: fontFamily, size: 21 }),
          ],
        }),
      );
      for (const sub of item.tokens ?? []) {
        if (sub.type === 'list') renderList(sub as Tokens.List, level + 1);
      }
    });
  };

  for (const tok of tokens) {
    if (tok.type === 'heading') {
      const h = tok as Tokens.Heading;
      const lvl = Math.max(1, Math.min(4, h.depth));
      children.push(
        new Paragraph({
          heading: headingLevelMap[lvl] ?? HeadingLevel.HEADING_3,
          spacing: { before: lvl === 1 ? 240 : 160, after: 80 },
          children: [
            new TextRun({
              text: h.text,
              bold: true,
              font: fontFamily,
              color: headingHex,
              size: headingSizes[lvl] ?? 22,
            }),
          ],
        }),
      );
    } else if (tok.type === 'paragraph') {
      const p = tok as Tokens.Paragraph;
      const inlineList = p.tokens ?? [];
      const hasImages = inlineList.some((t) => t.type === 'image');
      if (!hasImages) {
        const runs = inlineTokensToRuns(inlineList, fontFamily, '1E293B');
        children.push(
          new Paragraph({
            spacing: { before: 60, after: 80, line: 300 },
            children:
              runs.length > 0 ? runs : [new TextRun({ text: p.text, font: fontFamily, size: 21 })],
          }),
        );
      } else {
        let textBuf: Token[] = [];
        const flushTextBuf = () => {
          const runs = inlineTokensToRuns(textBuf, fontFamily, '1E293B');
          const hasVisibleText = runs.some(
            (r) => typeof (r as unknown as { root?: unknown }).root !== 'undefined',
          );
          const rawCombined = textBuf
            .map((t) => ('text' in t && typeof t.text === 'string' ? t.text : t.raw))
            .join('')
            .trim();
          if (hasVisibleText && rawCombined) {
            children.push(
              new Paragraph({
                spacing: { before: 60, after: 80, line: 300 },
                children: runs,
              }),
            );
          }
          textBuf = [];
        };

        for (const sub of inlineList) {
          if (sub.type === 'image') {
            flushTextBuf();
            const imgTok = sub as Tokens.Image;
            const resolved = options?.resolveImage
              ? await options.resolveImage(imgTok.href).catch(() => null)
              : null;
            if (resolved) {
              const fitted = fitImageToBox(resolved.width, resolved.height, 540, 360);
              children.push(
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { before: 120, after: imgTok.text ? 40 : 120 },
                  children: [
                    new ImageRun({
                      data: resolved.data,
                      type: resolved.type,
                      transformation: { width: fitted.width, height: fitted.height },
                    }),
                  ],
                }),
              );
              if (imgTok.text?.trim()) {
                children.push(
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    spacing: { before: 0, after: 120 },
                    children: [
                      new TextRun({
                        text: imgTok.text.trim(),
                        font: fontFamily,
                        color: '64748B',
                        size: 18,
                      }),
                    ],
                  }),
                );
              }
            } else {
              children.push(
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { before: 80, after: 80 },
                  children: [
                    new TextRun({
                      text: `[图片暂不可用：${imgTok.text?.trim() || imgTok.href}]`,
                      italics: true,
                      font: fontFamily,
                      color: '64748B',
                      size: 18,
                    }),
                  ],
                }),
              );
            }
          } else {
            textBuf.push(sub);
          }
        }
        flushTextBuf();
      }
    } else if (tok.type === 'list') {
      renderList(tok as Tokens.List);
    } else if (tok.type === 'code') {
      const c = tok as Tokens.Code;
      const codeLines = (c.text || '').split('\n');
      children.push(
        new Paragraph({
          spacing: { before: 80, after: 80 },
          shading: { type: ShadingType.CLEAR, fill: 'F8FAFC', color: 'auto' },
          border: {
            top: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
            bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
            left: { style: BorderStyle.SINGLE, size: 12, color: '0369A1' },
            right: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
          },
          children: codeLines.flatMap((line, i) => [
            new TextRun({ text: line || ' ', font: 'Consolas', size: 18, color: '0F172A' }),
            ...(i < codeLines.length - 1 ? [new TextRun({ break: 1 })] : []),
          ]),
        }),
      );
    } else if (tok.type === 'blockquote') {
      const bq = tok as Tokens.Blockquote;
      children.push(
        new Paragraph({
          indent: { left: 320 },
          spacing: { before: 60, after: 60 },
          border: { left: { style: BorderStyle.SINGLE, size: 16, color: '94A3B8' } },
          children: [
            new TextRun({
              text: bq.text.trim(),
              italics: true,
              font: fontFamily,
              color: '475569',
              size: 20,
            }),
          ],
        }),
      );
    } else if (tok.type === 'table') {
      const tbl = tok as Tokens.Table;
      const colCount = Math.max(1, tbl.header.length);
      const colWidthPct = Math.floor(100 / colCount);
      const borderSpec = {
        top: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
        bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
        left: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
        right: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' },
      };

      const headerRow = new TableRow({
        tableHeader: true,
        children: tbl.header.map(
          (cell) =>
            new TableCell({
              width: { size: colWidthPct, type: WidthType.PERCENTAGE },
              shading: { type: ShadingType.CLEAR, fill: tableHeaderBg, color: 'auto' },
              borders: borderSpec,
              children: [
                new Paragraph({
                  spacing: { before: 60, after: 60 },
                  children: [
                    new TextRun({
                      text: cell.text,
                      bold: true,
                      font: fontFamily,
                      color: '0F172A',
                      size: 19,
                    }),
                  ],
                }),
              ],
            }),
        ),
      });

      const bodyRows = tbl.rows.map(
        (row) =>
          new TableRow({
            children: row.map(
              (cell) =>
                new TableCell({
                  width: { size: colWidthPct, type: WidthType.PERCENTAGE },
                  borders: borderSpec,
                  children: [
                    new Paragraph({
                      spacing: { before: 50, after: 50 },
                      children: [
                        new TextRun({
                          text: cell.text,
                          font: fontFamily,
                          color: '1E293B',
                          size: 19,
                        }),
                      ],
                    }),
                  ],
                }),
            ),
          }),
      );

      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [headerRow, ...bodyRows],
        }),
        new Paragraph({ spacing: { before: 40, after: 40 }, children: [] }),
      );
    }
  }

  const doc = new Document({
    sections: [
      {
        headers: rules.pageHeader
          ? {
              default: new Header({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    children: [
                      new TextRun({
                        text: rules.pageHeader,
                        font: fontFamily,
                        size: 16,
                        color: '64748B',
                      }),
                    ],
                  }),
                ],
              }),
            }
          : undefined,
        footers: rules.pageFooter
          ? {
              default: new Footer({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({
                        text: rules.pageFooter,
                        font: fontFamily,
                        size: 16,
                        color: '64748B',
                      }),
                    ],
                  }),
                ],
              }),
            }
          : undefined,
        children:
          children.length > 0
            ? children
            : [new Paragraph({ children: [new TextRun({ text: '（空报告）', font: fontFamily })] })],
      },
    ],
  });

  const buffer = await Packer.toBuffer(doc);
  const word = options?.word;
  await writeFile(
    outDocxPath,
    word
      ? applyWordLayout(word.original, buffer, word.layout, word.values, {
          allowPartial: word.allowPartial,
        })
      : buffer,
  );
  const info = await stat(outDocxPath).catch(() => null);
  return Boolean(info?.isFile() && info.size > 0);
}

const PROJECT_FONT_DIR = path.resolve(import.meta.dirname, '../assets/fonts');

const CJK_FONT_CANDIDATES: Array<{ path: string; family?: string }> = [
  ...(process.env.REPORT_PDF_FONT_PATH ? [{ path: process.env.REPORT_PDF_FONT_PATH }] : []),
  { path: path.join(PROJECT_FONT_DIR, 'NotoSansSC-Regular.ttf') },
  { path: path.join(PROJECT_FONT_DIR, 'NotoSansSC-Regular.otf') },
  { path: path.join(PROJECT_FONT_DIR, 'report-cjk.ttf') },
  { path: '/System/Library/Fonts/Supplemental/Arial Unicode.ttf' },
  { path: '/Library/Fonts/Arial Unicode.ttf' },
  { path: '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', family: 'NotoSansCJKsc-Regular' },
  { path: '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc', family: 'NotoSansCJKsc-Regular' },
  { path: '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc', family: 'NotoSansCJKsc-Regular' },
  { path: '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', family: 'WenQuanYi Zen Hei' },
  { path: '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc', family: 'WenQuanYi Micro Hei' },
  { path: '/System/Library/Fonts/STHeiti Light.ttc', family: 'STHeitiTC-Light' },
  { path: '/System/Library/Fonts/PingFang.ttc', family: 'PingFangSC-Regular' },
];

function registerCjkFont(doc: PDFKit.PDFDocument): boolean {
  for (const cand of CJK_FONT_CANDIDATES) {
    if (!existsSync(cand.path)) continue;
    try {
      if (cand.family) {
        doc.registerFont('CJK', cand.path, cand.family);
      } else {
        doc.registerFont('CJK', cand.path);
      }
      doc.font('CJK');
      return true;
    } catch {
      // Try next font candidate
    }
  }
  return false;
}

/**
 * Route A: Pure Node.js Markdown -> PDF renderer using marked + pdfkit (zero LibreOffice/Chromium).
 */
export async function renderMarkdownToPdfPureNode(
  markdown: string,
  outPdfPath: string,
  options?: {
    title?: string;
    exportRules?: ReportExportRules | null;
    resolveImage?: (src: string) => Promise<ResolvedReportImage | null>;
  },
): Promise<boolean> {
  await mkdir(path.dirname(outPdfPath), { recursive: true, mode: 0o700 });
  const rules = options?.exportRules ?? {};
  const headingColor = `#${normalizeHexColor(rules.headingColor, '0369A1')}`;
  const tableHeaderBg = `#${normalizeHexColor(rules.tableHeaderBg, 'E0F2FE')}`;

  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 54, bottom: 54, left: 50, right: 50 },
    bufferPages: true,
    info: {
      Title: options?.title || '安全评估报告',
      Creator: 'SecDeck',
    },
  });

  const cjkFont = registerCjkFont(doc);

  const stream = createWriteStream(outPdfPath);
  doc.pipe(stream);

  const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const ensureSpace = (neededHeight: number) => {
    if (doc.y + neededHeight > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      if (cjkFont) doc.font('CJK');
    }
  };

  const tokens = marked.lexer(markdown || '');
  const headingSizes: Record<number, number> = { 1: 18, 2: 14.5, 3: 12.5, 4: 11 };

  const renderListPdf = (listTok: Tokens.List, indent = 0) => {
    listTok.items.forEach((item, idx) => {
      const prefix = listTok.ordered ? `${idx + 1}. ` : '• ';
      const lineText = item.text.split('\n')[0] || '';
      ensureSpace(20);
      doc
        .fillColor('#1E293B')
        .fontSize(10.5)
        .text(`${prefix}${lineText}`, doc.page.margins.left + indent * 14, doc.y, {
          width: pageWidth - indent * 14,
          lineGap: 3,
        });
      doc.moveDown(0.25);
      for (const sub of item.tokens ?? []) {
        if (sub.type === 'list') renderListPdf(sub as Tokens.List, indent + 1);
      }
    });
  };

  for (const tok of tokens) {
    if (tok.type === 'heading') {
      const h = tok as Tokens.Heading;
      const lvl = Math.max(1, Math.min(4, h.depth));
      ensureSpace(34);
      doc.moveDown(lvl === 1 ? 0.6 : 0.4);
      doc
        .fillColor(headingColor)
        .fontSize(headingSizes[lvl] ?? 11)
        .text(h.text, doc.page.margins.left, doc.y, { width: pageWidth, lineGap: 3 });
      doc.moveDown(0.35);
    } else if (tok.type === 'paragraph') {
      const p = tok as Tokens.Paragraph;
      const inlineList = p.tokens ?? [];
      const hasImages = inlineList.some((t) => t.type === 'image');
      if (!hasImages) {
        ensureSpace(22);
        doc
          .fillColor('#1E293B')
          .fontSize(10.5)
          .text(p.text, doc.page.margins.left, doc.y, { width: pageWidth, lineGap: 4 });
        doc.moveDown(0.45);
      } else {
        let textParts: string[] = [];
        const flushPdfText = () => {
          const combined = textParts.join('').trim();
          textParts = [];
          if (!combined) return;
          ensureSpace(22);
          doc
            .fillColor('#1E293B')
            .fontSize(10.5)
            .text(combined, doc.page.margins.left, doc.y, { width: pageWidth, lineGap: 4 });
          doc.moveDown(0.35);
        };
        for (const sub of inlineList) {
          if (sub.type === 'image') {
            flushPdfText();
            const imgTok = sub as Tokens.Image;
            const resolved = options?.resolveImage
              ? await options.resolveImage(imgTok.href).catch(() => null)
              : null;
            if (resolved && (resolved.type === 'png' || resolved.type === 'jpg')) {
              const fitted = fitImageToBox(resolved.width, resolved.height, pageWidth, 340);
              const captionExtra = imgTok.text?.trim() ? 22 : 10;
              ensureSpace(fitted.height + captionExtra + 10);
              const x = doc.page.margins.left + Math.max(0, (pageWidth - fitted.width) / 2);
              const y = doc.y;
              try {
                doc.image(resolved.data, x, y, { width: fitted.width, height: fitted.height });
                doc.y = y + fitted.height + 6;
                if (imgTok.text?.trim()) {
                  doc
                    .fillColor('#64748B')
                    .fontSize(9)
                    .text(imgTok.text.trim(), doc.page.margins.left, doc.y, {
                      width: pageWidth,
                      align: 'center',
                    });
                }
                doc.moveDown(0.45);
              } catch {
                doc
                  .fillColor('#64748B')
                  .fontSize(9)
                  .text(`[图片渲染失败：${imgTok.text?.trim() || imgTok.href}]`, doc.page.margins.left, doc.y, {
                    width: pageWidth,
                    align: 'center',
                  });
                doc.moveDown(0.4);
              }
            } else {
              ensureSpace(20);
              doc
                .fillColor('#64748B')
                .fontSize(9)
                .text(
                  `[图片暂不可用：${imgTok.text?.trim() || imgTok.href}]`,
                  doc.page.margins.left,
                  doc.y,
                  { width: pageWidth, align: 'center' },
                );
              doc.moveDown(0.4);
            }
          } else {
            textParts.push('text' in sub && typeof sub.text === 'string' ? sub.text : sub.raw);
          }
        }
        flushPdfText();
      }
    } else if (tok.type === 'list') {
      renderListPdf(tok as Tokens.List);
      doc.moveDown(0.2);
    } else if (tok.type === 'code') {
      const c = tok as Tokens.Code;
      const text = c.text || '';
      const textHeight = doc.heightOfString(text, { width: pageWidth - 20, lineGap: 2 });
      const boxHeight = Math.min(textHeight + 16, doc.page.height - 140);
      ensureSpace(Math.min(boxHeight, 120));
      const startY = doc.y;
      doc
        .save()
        .rect(doc.page.margins.left, startY, pageWidth, boxHeight)
        .fill('#F8FAFC')
        .strokeColor('#CBD5E1')
        .lineWidth(0.5)
        .stroke()
        .restore();
      doc
        .fillColor('#0F172A')
        .fontSize(9)
        .text(text, doc.page.margins.left + 10, startY + 8, {
          width: pageWidth - 20,
          lineGap: 2,
        });
      doc.y = Math.max(doc.y + 8, startY + boxHeight + 6);
    } else if (tok.type === 'blockquote') {
      const bq = tok as Tokens.Blockquote;
      ensureSpace(22);
      doc
        .fillColor('#475569')
        .fontSize(10)
        .text(bq.text.trim(), doc.page.margins.left + 14, doc.y, {
          width: pageWidth - 14,
          lineGap: 3,
        });
      doc.moveDown(0.4);
    } else if (tok.type === 'table') {
      const tbl = tok as Tokens.Table;
      const cols = Math.max(1, tbl.header.length);
      const colW = pageWidth / cols;
      const drawRow = (cells: string[], isHeader: boolean) => {
        doc.fontSize(9.5);
        const rowH =
          Math.max(
            20,
            ...cells.map(
              (cell) => doc.heightOfString(cell || ' ', { width: colW - 10, lineGap: 2 }) + 10,
            ),
          );
        ensureSpace(rowH + 4);
        const y0 = doc.y;
        for (let i = 0; i < cols; i++) {
          const x0 = doc.page.margins.left + i * colW;
          doc.save();
          if (isHeader) {
            doc.rect(x0, y0, colW, rowH).fillAndStroke(tableHeaderBg, '#CBD5E1');
          } else {
            doc.rect(x0, y0, colW, rowH).stroke('#CBD5E1');
          }
          doc.restore();
          doc
            .fillColor('#0F172A')
            .text(cells[i] || '', x0 + 5, y0 + 5, { width: colW - 10, lineGap: 2 });
        }
        doc.y = y0 + rowH;
      };
      drawRow(
        tbl.header.map((h) => h.text),
        true,
      );
      for (const r of tbl.rows) {
        drawRow(
          r.map((c) => c.text),
          false,
        );
      }
      doc.moveDown(0.6);
    }
  }

  // Page headers & footers across buffered pages
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    if (cjkFont) doc.font('CJK');
    if (rules.pageHeader) {
      doc
        .fillColor('#64748B')
        .fontSize(8.5)
        .text(rules.pageHeader, doc.page.margins.left, 24, {
          width: pageWidth,
          align: 'right',
        });
    }
    const footerLabel = rules.pageFooter
      ? `${rules.pageFooter}  (${i + 1}/${range.count})`
      : `${i + 1} / ${range.count}`;
    doc
      .fillColor('#64748B')
      .fontSize(8.5)
      .text(footerLabel, doc.page.margins.left, doc.page.height - 34, {
        width: pageWidth,
        align: 'center',
        height: 30,
      });
  }

  await new Promise<void>((resolve, reject) => {
    stream.on('finish', () => resolve());
    stream.on('error', reject);
    doc.end();
  });

  const info = await stat(outPdfPath).catch(() => null);
  return Boolean(info?.isFile() && info.size > 0);
}

/**
 * Legacy helper kept for optional callers; pure Node PDF generation uses renderMarkdownToPdfPureNode.
 */
export async function convertDocxToPdf(_docxPath: string, _outDir: string): Promise<string | null> {
  return null;
}

