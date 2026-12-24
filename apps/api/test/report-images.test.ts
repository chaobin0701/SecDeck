import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import { strFromU8 } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderMarkdownToDocxDeterministic, renderMarkdownToPdfPureNode } from '../src/report-docx.js';
import { fitImageToBox, parseRasterImageInfo } from '../src/report-images.js';
import { unpackReportWord } from '../src/report-word-layout.js';

// Valid 1x1 red PNG (68 bytes)
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let workDir = '';

beforeAll(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'sf-report-img-test-'));
});

afterAll(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

describe('Report Markdown image parsing and multi-format embedding', () => {
  it('parses PNG dimensions and fits aspect ratio safely', () => {
    const info = parseRasterImageInfo(TINY_PNG);
    expect(info).not.toBeNull();
    expect(info?.type).toBe('png');
    expect(info?.width).toBe(1);
    expect(info?.height).toBe(1);

    const fitted = fitImageToBox(1600, 900, 540, 360);
    expect(fitted.width).toBe(540);
    expect(fitted.height).toBe(304);
  });

  it('embeds Markdown images into standard Word (.docx) and degrades missing images gracefully', async () => {
    const outDocx = path.join(workDir, 'standard.docx');
    const md = [
      '# 渗透测试报告',
      '',
      '下图展示了关键漏洞验证截图：',
      '',
      '![图 4-1 SQL 注入取证截图](/api/v1/projects/p1/files/f1/preview)',
      '',
      '![图 4-2 缺失图片测试](/api/v1/projects/p1/files/missing/preview)',
    ].join('\n');

    const ok = await renderMarkdownToDocxDeterministic(md, outDocx, {
      resolveImage: async (src) => (src.includes('/f1/') ? parseRasterImageInfo(TINY_PNG) : null),
    });
    expect(ok).toBe(true);

    const pkg = unpackReportWord(new Uint8Array(await readFile(outDocx)));
    const mediaKeys = Object.keys(pkg).filter((k) => k.startsWith('word/media/'));
    expect(mediaKeys.length).toBeGreaterThanOrEqual(1);

    const docXml = strFromU8(pkg['word/document.xml']!);
    expect(docXml).toContain('图 4-1 SQL 注入取证截图');
    expect(docXml).toContain('图片暂不可用：图 4-2 缺失图片测试');
    expect(docXml).toMatch(/blip[^>]+embed="rId\d+"/);
  });

  it('migrates embedded Markdown images cleanly into custom Word templates without rId/media loss', async () => {
    // Build a realistic custom Word template with cover placeholder + body marker
    const tplDoc = new Document({
      sections: [
        {
          children: [
            new Paragraph({
              children: [new TextRun({ text: '项目名称：{{项目名称}}' })],
            }),
            new Paragraph({
              children: [new TextRun({ text: '{{报告正文}}' })],
            }),
          ],
        },
      ],
    });
    const templateBytes = new Uint8Array(await Packer.toBuffer(tplDoc));

    const outDocx = path.join(workDir, 'templated.docx');
    const md = [
      '## 1. 攻击路径图',
      '',
      '![图 1-1 渗透线路图](/api/v1/projects/p1/files/graph1/preview)',
    ].join('\n');

    const ok = await renderMarkdownToDocxDeterministic(md, outDocx, {
      resolveImage: async (src) =>
        src.includes('/graph1/') ? parseRasterImageInfo(TINY_PNG) : null,
      word: {
        original: templateBytes,
        layout: {
          start: 1,
          end: null,
          fields: { 项目名称: 'projectName' },
        },
        values: { 项目名称: 'owasp-juice.shop' },
      },
    });
    expect(ok).toBe(true);

    const pkg = unpackReportWord(new Uint8Array(await readFile(outDocx)));
    const migratedMedia = Object.keys(pkg).filter((k) => k.startsWith('word/media/sf_img_'));
    expect(migratedMedia).toHaveLength(1);

    const docXml = strFromU8(pkg['word/document.xml']!);
    const relsXml = strFromU8(pkg['word/_rels/document.xml.rels']!);
    const ctXml = strFromU8(pkg['[Content_Types].xml']!);

    expect(docXml).toContain('owasp-juice.shop');
    expect(docXml).toContain('图 1-1 渗透线路图');

    const embedMatch = docXml.match(/r:embed="(rId\d+)"/);
    expect(embedMatch).not.toBeNull();
    const migratedRelId = embedMatch![1]!;
    expect(relsXml).toContain(`Id="${migratedRelId}"`);
    expect(relsXml).toContain('Target="media/sf_img_1.png"');
    expect(ctXml).toContain('Extension="png"');
    expect(ctXml).toContain('image/png');
  });

  it('embeds PNG images into pure-Node PDF export cleanly', async () => {
    const outPdf = path.join(workDir, 'report.pdf');
    const md = [
      '# PDF 插图测试',
      '',
      '![图 1 渗透验证截图](/api/v1/projects/p1/files/f1/preview)',
      '',
      '![图 2 缺失兜底](/api/v1/projects/p1/files/none/preview)',
    ].join('\n');

    const ok = await renderMarkdownToPdfPureNode(md, outPdf, {
      title: 'PDF 插图测试',
      resolveImage: async (src) => (src.includes('/f1/') ? parseRasterImageInfo(TINY_PNG) : null),
    });
    expect(ok).toBe(true);
    const pdfBytes = await readFile(outPdf);
    expect(pdfBytes.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(pdfBytes.length).toBeGreaterThan(800);
  });
});
