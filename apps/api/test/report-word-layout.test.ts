import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Document, Header, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from 'docx';
import { strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { renderMarkdownToDocxDeterministic, renderMarkdownToPdfPureNode } from '../src/report-docx.js';
import { exportWordAsPdf } from '../src/report-word-pdf.js';
import { defaultWordLayout, inspectWordLayout, resolveWordFields, unpackReportWord, validateWordLayout } from '../src/report-word-layout.js';

const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

describe('Report Word template exports', () => {
  it('keeps the existing document parts and fills placeholders split between runs', async () => {
    const source = await Packer.toBuffer(new Document({
      sections: [{
        headers: { default: new Header({ children: [new Paragraph({ children: [
          new ImageRun({ data: image, type: 'png', transformation: { width: 24, height: 24 } }),
          new TextRun('项目 {{项目'), new TextRun('名称}}'),
        ] })] }) },
        children: [
          new Paragraph({ children: [
            new TextRun({ text: '封面 {{项目', bold: true }),
            new TextRun({ text: '名称}} / {{客户名称}}', italics: true }),
          ] }),
          new Paragraph({ text: '{{报告正文}}', pageBreakBefore: true }),
          new Paragraph('固定附录'),
        ],
      }],
    }));
    const original = unpackReportWord(source);
    const layout = defaultWordLayout(inspectWordLayout(original));
    expect(layout?.fields).toEqual({ 项目名称: 'projectName', 客户名称: 'custom' });
    const valid = validateWordLayout(source, layout!);
    const snapshot = { storageKey: 'fixture.docx', layout: valid, values: { projectName: '项目 & 样例' }, revision: null, exportRules: null };
    expect(() => resolveWordFields(snapshot, {})).toThrow('客户名称');
    const values = resolveWordFields(snapshot, { 客户名称: '客户样例' });
    const directory = await mkdtemp(path.join(tmpdir(), 'report-word-test-'));
    try {
      const file = path.join(directory, 'report.docx');
      await renderMarkdownToDocxDeterministic('# 正文标题\n\n新正文保留 {{原样文本}}。', file, { word: { original: source, layout: valid, values } });
      const output = unpackReportWord(await readFile(file));
      for (const key of Object.keys(original).filter((name) => name.includes('/media/') || name.endsWith('.rels'))) {
        expect(output[key]).toEqual(original[key]);
      }
      const main = strFromU8(output['word/document.xml']);
      const header = strFromU8(output['word/header1.xml']);
      expect(main).toContain('封面 项目 &amp; 样例');
      expect(main).toContain(' / 客户样例');
      expect(main).toContain('pageBreakBefore');
      expect(main).toContain('新正文保留 {{原样文本}}');
      expect(main).toContain('固定附录');
      expect(main).not.toContain('{{报告正文}}');
      expect(header).toContain('项目 &amp; 样例');
      expect(header).not.toContain('{{项目');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('writes the PDF footer on the same page as a short report', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'report-pdf-test-'));
    try {
      const file = path.join(directory, 'report.pdf');
      await renderMarkdownToPdfPureNode('# Heading\n\nShort body.', file, { exportRules: { pageFooter: 'Report footer' } });
      const pdf = await readFile(file, 'latin1');
      expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.runIf(process.env.REPORT_TEST_WORD_PDF === '1')('uses installed sans and serif fonts for missing Chinese template fonts', async () => {
    const paragraph = (text: string, name: string) => new Paragraph({
      children: [new TextRun({ text, font: { ascii: name, hAnsi: name, eastAsia: name, cs: name } })],
    });
    const template = await Packer.toBuffer(new Document({
      sections: [{
        headers: { default: new Header({ children: [paragraph('特殊字体页眉', 'Missing Decorative & Custom')] }) },
        children: [
          paragraph('黑体封面', 'Missing 黑体'),
          new Table({ rows: [new TableRow({ children: [
            new TableCell({ children: [paragraph('宋体表格', 'Missing 宋体')] }),
          ] })] }),
          new Paragraph('{{报告正文}}'),
        ],
      }],
    }));
    const layout = defaultWordLayout(inspectWordLayout(unpackReportWord(template)))!;
    const directory = await mkdtemp(path.join(tmpdir(), 'report-pdf-font-test-'));
    try {
      const file = path.join(directory, 'report.docx');
      await renderMarkdownToDocxDeterministic('# 套版正文\n\n测试报告', file, {
        word: { original: template, layout, values: {} },
      });
      const original = await readFile(file);
      const pdf = await exportWordAsPdf(file, directory);
      expect(pdf).toBeTruthy();
      const text = execFileSync('pdftotext', ['-layout', pdf!, '-'], { encoding: 'utf8' });
      expect(text).toContain('特殊字体页眉');
      expect(text).toContain('黑体封面');
      expect(text).toContain('宋体表格');
      expect(text).toContain('套版正文');
      expect(text.trim().split('\f')).toHaveLength(1);
      const fonts = execFileSync('pdffonts', [pdf!], { encoding: 'utf8' }).split('\n');
      expect(fonts.filter((line) => /(?:SourceHanSans|NotoSansCJK|PingFang|HiraginoSansGB|Heiti|YaHei|SimHei|WenQuanYi)/i.test(line))
        .some((line) => /\byes\s+yes\s+yes\b/.test(line))).toBe(true);
      expect(fonts.filter((line) => /(?:SourceHanSerif|NotoSerifCJK|Songti|STSong|SimSun)/i.test(line))
        .some((line) => /\byes\s+yes\s+yes\b/.test(line))).toBe(true);
      expect(await readFile(file)).toEqual(original);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 75_000);
});
