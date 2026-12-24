import { DOMParser, XMLSerializer, type Document, type Element, type Node } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type {
  ReportTemplateStructureSummary,
  ReportWordLayout,
  ReportWordSnapshot,
} from '@sentinelforge/database/schema';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const wpDrawing = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkgRelNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
const contentTypesNs = 'http://schemas.openxmlformats.org/package/2006/content-types';
const imageRelType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const xml = 'http://www.w3.org/XML/1998/namespace';
const mainPart = 'word/document.xml';
const mainRelsPart = 'word/_rels/document.xml.rels';
const contentTypesPart = '[Content_Types].xml';
const bodyMarker = '{{报告正文}}';
const fieldPattern = /\{\{\s*([^{}\r\n]{1,120}?)\s*\}\}/g;
const parser = new DOMParser({ onError: (level, message) => {
  if (level !== 'warning') throw new Error(message);
} });
const serializer = new XMLSerializer();
type WordStructure = NonNullable<ReportTemplateStructureSummary['word']>;
type Package = Record<string, Uint8Array>;

export class ReportWordError extends Error {}

export function unpackReportWord(bytes: Uint8Array): Package {
  let expanded = 0;
  return unzipSync(bytes, { filter: ({ originalSize }) => {
    expanded += originalSize;
    if (expanded > 160 * 1024 * 1024) throw new ReportWordError('Word 模板解压后超过 160 MB');
    return true;
  } });
}

export function inspectWordPdfFonts(bytes: Uint8Array) {
  const files = unpackReportWord(bytes);
  const families = new Map<string, string | null>();
  let hasHanText = false;
  for (const [name, content] of Object.entries(files)) {
    if (!name.startsWith('word/') || !name.endsWith('.xml')) continue;
    const document = parse(content);
    for (const entry of elements(document, 'font')) {
      const family = entry.getAttributeNS(word, 'name')?.trim();
      if (family) families.set(family, elements(entry, 'family')[0]?.getAttributeNS(word, 'val') ?? null);
    }
    for (const run of elements(document, 'rFonts')) {
      for (const attribute of ['ascii', 'hAnsi', 'eastAsia', 'cs']) {
        const family = run.getAttributeNS(word, attribute)?.trim();
        if (family && !families.has(family)) families.set(family, null);
      }
    }
    for (const tag of ['latin', 'ea', 'cs', 'font']) {
      for (const entry of Array.from(document.getElementsByTagNameNS(drawing, tag))) {
        const family = entry.getAttribute('typeface')?.trim();
        if (family && !family.startsWith('+') && !families.has(family)) families.set(family, null);
      }
    }
    hasHanText ||= [...elements(document, 't'), ...Array.from(document.getElementsByTagNameNS(drawing, 't'))]
      .some((entry) => /\p{Script=Han}/u.test(entry.textContent ?? ''));
  }
  return { families, hasHanText };
}

function parse(bytes: Uint8Array | undefined): Document {
  if (!bytes) throw new ReportWordError('Word 模板缺少文档组件');
  const source = strFromU8(bytes);
  if (/<!DOCTYPE/i.test(source)) throw new ReportWordError('Word 模板包含不支持的 XML 文档类型');
  return parser.parseFromString(source, 'application/xml');
}

function elements(node: Document | Element, name: string) {
  return Array.from(node.getElementsByTagNameNS(word, name));
}

function childElements(node: Element) {
  return Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);
}

function bodyOf(document: Document) {
  const body = elements(document, 'body')[0];
  if (!body) throw new ReportWordError('Word 模板缺少正文');
  return body;
}

function textNodes(paragraph: Element) {
  return elements(paragraph, 't').filter((node) => {
    let parent: Node | null = node.parentNode;
    while (parent && !(parent.namespaceURI === word && parent.localName === 'p')) {
      parent = parent.parentNode;
    }
    return parent === paragraph;
  });
}

function paragraphText(paragraph: Element) {
  return textNodes(paragraph).map((node) => node.textContent ?? '').join('');
}

function contentParts(files: Package) {
  const types = parse(files['[Content_Types].xml']);
  return Array.from(types.getElementsByTagNameNS('*', 'Override')).flatMap((entry) => {
    const type = entry.getAttribute('ContentType');
    const part: 'header' | 'footer' | null = type?.endsWith('wordprocessingml.header+xml') ? 'header' :
      type?.endsWith('wordprocessingml.footer+xml') ? 'footer' : null;
    const key = entry.getAttribute('PartName')?.replace(/^\//, '');
    return part && key && files[key] ? [{ part, key }] : [];
  });
}

function heading(paragraph: Element, styles: Set<string>) {
  const styleId = elements(paragraph, 'pStyle')[0]?.getAttributeNS(word, 'val') ?? '';
  return styles.has(styleId) || /^(?:heading|标题)\s*\d+$/i.test(styleId) ||
    elements(paragraph, 'outlineLvl').some((element) => /^[0-8]$/.test(element.getAttributeNS(word, 'val') ?? ''));
}

function templateStyles(files: Package) {
  return files['word/styles.xml'] ? elements(parse(files['word/styles.xml']), 'style') : [];
}

export function inspectWordLayout(files: Package): WordStructure {
  const body = bodyOf(parse(files[mainPart]));
  const blocks = childElements(body);
  const styles = new Set<string>();
  for (const style of templateStyles(files)) {
    const id = style.getAttributeNS(word, 'styleId');
    const name = elements(style, 'name')[0]?.getAttributeNS(word, 'val') ?? '';
    if (id && (/^(?:heading|标题)\s*\d+$/i.test(name) ||
      elements(style, 'outlineLvl').some((element) => /^[0-8]$/.test(element.getAttributeNS(word, 'val') ?? '')))) {
      styles.add(id);
    }
  }
  const boundaries: WordStructure['boundaries'] = [];
  const fields: WordStructure['fields'] = [];
  function addFields(paragraph: Element, part: 'body' | 'header' | 'footer', block?: number) {
    for (const match of paragraphText(paragraph).matchAll(fieldPattern)) {
      const name = match[1].trim();
      if (name && name !== '报告正文') fields.push({ name, part, ...(block === undefined ? {} : { block }) });
    }
  }
  for (const [index, block] of blocks.entries()) {
    if (block.namespaceURI === word && block.localName === 'p') {
      const label = paragraphText(block).trim();
      if (label === bodyMarker) boundaries.push({ index, label, kind: 'marker' });
      else if (label && heading(block, styles)) boundaries.push({ index, label: label.slice(0, 200), kind: 'heading' });
      addFields(block, 'body', index);
    }
    for (const paragraph of elements(block, 'p')) addFields(paragraph, 'body', index);
  }
  for (const { part, key } of contentParts(files)) {
    for (const paragraph of elements(parse(files[key]), 'p')) addFields(paragraph, part, undefined);
  }
  return { boundaries, fields, blockCount: blocks.length };
}

export function retainedWordFields(structure: WordStructure, layout: Pick<ReportWordLayout, 'start' | 'end'>) {
  const marker = structure.boundaries.some((boundary) => boundary.index === layout.start && boundary.kind === 'marker');
  const end = marker ? layout.start + 1 : (layout.end ?? structure.blockCount);
  return [...new Set(structure.fields.filter(({ block }) =>
    block === undefined || block < layout.start || block >= end,
  ).map(({ name }) => name))];
}

export function defaultWordLayout(structure: WordStructure): ReportWordLayout | null {
  const markers = structure.boundaries.filter(({ kind }) => kind === 'marker');
  if (markers.length !== 1) return null;
  const layout: ReportWordLayout = { start: markers[0].index, end: null, fields: {} };
  const sources: Record<string, ReportWordLayout['fields'][string]> = {
    项目名称: 'projectName', 报告标题: 'reportTitle', 报告日期: 'reportDate', 版本号: 'reportVersion',
  };
  layout.fields = Object.fromEntries(retainedWordFields(structure, layout).map((name) => [
    name, Object.hasOwn(sources, name) ? sources[name] : 'custom',
  ]));
  return layout;
}

function replacementRange(body: Element, structure: WordStructure, layout: ReportWordLayout) {
  const blocks = childElements(body);
  const start = structure.boundaries.find(({ index }) => index === layout.start);
  const markers = structure.boundaries.filter(({ kind }) => kind === 'marker');
  const namedEnd = structure.boundaries.find(({ index }) => index === layout.end);
  if (!start || (markers.length > 0 && (markers.length !== 1 || start.kind !== 'marker')))
    throw new ReportWordError('请选择有效的正文起点，且 {{报告正文}} 标记只能出现一次');
  if (layout.end !== null && (start.kind === 'marker' || !namedEnd || layout.end <= layout.start))
    throw new ReportWordError('固定附录起点必须位于正文起点之后');
  const finalSection = blocks.findIndex((block) => block.namespaceURI === word && block.localName === 'sectPr');
  const end = start.kind === 'marker' ? start.index + 1 : (layout.end ?? (finalSection < 0 ? blocks.length : finalSection));
  const replaced = blocks.slice(start.index, end);
  if (replaced.some((block) => elements(block, 'sectPr').length))
    throw new ReportWordError('正文范围包含分节符，请缩小替换范围或使用 {{报告正文}} 标记');
  return { replaced, start, namedEnd };
}

export function validateWordLayout(bytes: Uint8Array, layout: ReportWordLayout) {
  const files = unpackReportWord(bytes);
  const structure = inspectWordLayout(files);
  replacementRange(bodyOf(parse(files[mainPart])), structure, layout);
  const fieldNames = retainedWordFields(structure, layout);
  if (Object.keys(layout.fields).some((name) => !fieldNames.includes(name)))
    throw new ReportWordError('字段映射包含保留页面中不存在的字段');
  return { ...layout, fields: Object.fromEntries(fieldNames.map((name) => [
    name, Object.hasOwn(layout.fields, name) ? layout.fields[name] : 'custom',
  ])) };
}

export function resolveWordFields(snapshot: ReportWordSnapshot, supplied: Record<string, string>) {
  if (!snapshot.layout) return {};
  const values = Object.fromEntries(Object.entries(snapshot.layout.fields).map(([name, source]) => [
    name, ((Object.hasOwn(supplied, name) ? supplied[name] : undefined) ??
      (snapshot.fieldValues && Object.hasOwn(snapshot.fieldValues, name) ? snapshot.fieldValues[name] : undefined) ??
      (source === 'custom' ? undefined : snapshot.values[source]) ?? '').trim(),
  ]));
  const missing = Object.keys(values).filter((name) => !values[name]);
  if (missing.length) throw new ReportWordError(`请填写模板字段 ${missing.join('、')}`);
  return values;
}

export function resolveWordFieldsLenient(
  snapshot: ReportWordSnapshot,
  supplied: Record<string, string>,
): { values: Record<string, string>; missing: string[] } {
  const builtinDefaults: Record<string, string> = {
    项目名称: snapshot.values.projectName,
    报告标题: snapshot.values.reportTitle,
    报告日期: snapshot.values.reportDate,
    日期: snapshot.values.reportDate,
    版本号: snapshot.values.reportVersion,
  };
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(builtinDefaults)) {
    if (v?.trim()) values[k] = v.trim();
  }
  const missing: string[] = [];
  if (snapshot.layout) {
    for (const [name, source] of Object.entries(snapshot.layout.fields)) {
      const resolved = (
        (Object.hasOwn(supplied, name) ? supplied[name] : undefined) ??
        (snapshot.fieldValues && Object.hasOwn(snapshot.fieldValues, name)
          ? snapshot.fieldValues[name]
          : undefined) ??
        (source === 'custom' ? builtinDefaults[name] : snapshot.values[source]) ??
        ''
      ).trim();
      if (resolved) {
        values[name] = resolved;
      } else {
        missing.push(name);
      }
    }
  }
  for (const [k, v] of Object.entries(supplied)) {
    const trimmed = String(v ?? '').trim();
    if (trimmed) values[k] = trimmed;
  }
  return { values, missing };
}

function fillParagraph(paragraph: Element, values: Record<string, string>) {
  const nodes = textNodes(paragraph);
  let offset = 0;
  const parts = nodes.map((node) => {
    const start = offset;
    offset += node.textContent?.length ?? 0;
    return { node, start, end: offset };
  });
  for (const match of [...paragraphText(paragraph).matchAll(fieldPattern)].reverse()) {
    const name = match[1].trim();
    if (!Object.hasOwn(values, name)) continue;
    const from = match.index;
    const to = from + match[0].length;
    const overlapping = parts.filter(({ start, end }) => start < to && end > from);
    overlapping.forEach(({ node, start, end }, index) => {
      const text = node.textContent ?? '';
      node.textContent = (index === 0 ? text.slice(0, from - start) + values[name] : '') +
        (end >= to ? text.slice(to - start) : '');
      node.setAttributeNS(xml, 'xml:space', 'preserve');
    });
  }
}

function normalizedHeading(value: string) {
  return value.trim().replace(/^[一二三四五六七八九十\d.、．()（）\s]+[.、．)\s]\s*/, '').replace(/\s/g, '');
}

export function applyWordLayout(
  original: Uint8Array,
  rendered: Uint8Array,
  layout: ReportWordLayout,
  values: Record<string, string>,
  options?: { allowPartial?: boolean },
) {
  const files = unpackReportWord(original);
  const structure = inspectWordLayout(files);
  const document = parse(files[mainPart]);
  const body = bodyOf(document);
  const { replaced, start, namedEnd } = replacementRange(body, structure, layout);
  if (!options?.allowPartial) {
    const missing = retainedWordFields(structure, layout).filter((name) => !Object.hasOwn(values, name) || !values[name]);
    if (missing.length) throw new ReportWordError(`请填写模板字段 ${missing.join('、')}`);
  }
  for (const paragraph of elements(body, 'p')) fillParagraph(paragraph, values);
  for (const { key } of contentParts(files)) {
    const part = parse(files[key]);
    for (const paragraph of elements(part, 'p')) fillParagraph(paragraph, values);
    files[key] = strToU8(serializer.serializeToString(part));
  }
  const renderedFiles = unpackReportWord(rendered);
  const generated = bodyOf(parse(renderedFiles[mainPart]));
  const content = childElements(generated).filter((node) => node.localName !== 'sectPr');
  function matchHeading(label: string, from: number) {
    const expected = normalizedHeading(label);
    return content.findIndex((node, index) => index >= from && node.localName === 'p' &&
      heading(node, new Set()) && normalizedHeading(paragraphText(node)) === expected);
  }
  const from = start.kind === 'heading' ? Math.max(0, matchHeading(start.label, 0)) : 0;
  const to = namedEnd ? matchHeading(namedEnd.label, from + 1) : -1;
  const inserted = content.slice(from, to < 0 ? undefined : to);
  const headingStyles = new Map<string, string>();
  for (const style of templateStyles(files)) {
    const name = elements(style, 'name')[0]?.getAttributeNS(word, 'val') ?? '';
    const level = name.match(/^(?:heading|标题)\s*([1-9])$/i)?.[1];
    const id = style.getAttributeNS(word, 'styleId');
    if (level && id) headingStyles.set(`Heading${level}`, id);
  }
  for (const node of inserted) {
    for (const style of elements(node, 'pStyle')) {
      const id = headingStyles.get(style.getAttributeNS(word, 'val') ?? '');
      if (id) style.setAttributeNS(word, 'w:val', id);
    }
  }
  const pageBreak = elements(replaced[0], 'pageBreakBefore')[0];
  if (pageBreak && inserted[0]?.localName === 'p') {
    const properties = elements(inserted[0], 'pPr')[0];
    if (properties && !elements(properties, 'pageBreakBefore').length) {
      const following = childElements(properties).find(({ localName }) =>
        !['pStyle', 'keepNext', 'keepLines'].includes(localName ?? ''));
      properties.insertBefore(generated.ownerDocument!.importNode(pageBreak, true), following ?? null);
    }
  }

  // Migrate embedded images (word/media/*, document.xml.rels rIds, wp:docPr IDs, [Content_Types].xml)
  // so custom Word templates preserve all Markdown-embedded images without collisions or corruption.
  const renderedImageRels = new Map<string, string>();
  if (renderedFiles[mainRelsPart]) {
    const rDoc = parse(renderedFiles[mainRelsPart]);
    for (const rel of Array.from(rDoc.getElementsByTagNameNS(pkgRelNs, 'Relationship'))) {
      const relId = rel.getAttribute('Id') ?? '';
      const relType = rel.getAttribute('Type') ?? '';
      const relTarget = rel.getAttribute('Target') ?? '';
      if (relId && relType === imageRelType && relTarget) {
        const mediaKey = relTarget.startsWith('/')
          ? relTarget.slice(1)
          : `word/${relTarget.replace(/^\.\//, '')}`;
        if (renderedFiles[mediaKey]) renderedImageRels.set(relId, mediaKey);
      }
    }
  }

  const blipsToMigrate: Array<{ blip: Element; oldRelId: string }> = [];
  for (const node of inserted) {
    for (const blip of Array.from(node.getElementsByTagNameNS(drawing, 'blip'))) {
      const oldRelId = blip.getAttributeNS(relNs, 'embed') || blip.getAttribute('r:embed') || '';
      if (oldRelId && renderedImageRels.has(oldRelId)) {
        blipsToMigrate.push({ blip, oldRelId });
      }
    }
  }

  if (blipsToMigrate.length > 0) {
    const tplRelsDoc = files[mainRelsPart]
      ? parse(files[mainRelsPart])
      : parser.parseFromString(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${pkgRelNs}"/>`,
          'application/xml',
        );
    let maxRelNum = 0;
    for (const rel of Array.from(tplRelsDoc.getElementsByTagNameNS(pkgRelNs, 'Relationship'))) {
      const m = (rel.getAttribute('Id') ?? '').match(/^rId(\d+)$/i);
      if (m) maxRelNum = Math.max(maxRelNum, Number(m[1]));
    }
    const existingDocPrIds = Array.from(document.getElementsByTagNameNS(wpDrawing, 'docPr'))
      .map((el) => Number(el.getAttribute('id') ?? 0))
      .filter((n) => Number.isFinite(n));
    let nextDocPrId = (existingDocPrIds.length > 0 ? Math.max(...existingDocPrIds) : 0) + 1;

    const ctDoc = files[contentTypesPart] ? parse(files[contentTypesPart]) : null;
    const declaredExt = new Set<string>();
    if (ctDoc) {
      for (const def of Array.from(ctDoc.getElementsByTagNameNS(contentTypesNs, 'Default'))) {
        const ext = (def.getAttribute('Extension') ?? '').toLowerCase();
        if (ext) declaredExt.add(ext);
      }
    }
    const extMimeMap: Record<string, string> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
    };

    const relIdRemap = new Map<string, string>();
    let mediaSeq = 1;
    for (const { blip, oldRelId } of blipsToMigrate) {
      let newRelId = relIdRemap.get(oldRelId);
      if (!newRelId) {
        const oldMediaKey = renderedImageRels.get(oldRelId)!;
        const extMatch = oldMediaKey.match(/\.([a-zA-Z0-9]+)$/);
        const ext = (extMatch?.[1] ?? 'png').toLowerCase();
        let newTarget = `media/sf_img_${mediaSeq}.${ext}`;
        while (files[`word/${newTarget}`]) {
          mediaSeq += 1;
          newTarget = `media/sf_img_${mediaSeq}.${ext}`;
        }
        mediaSeq += 1;
        files[`word/${newTarget}`] = renderedFiles[oldMediaKey]!;
        maxRelNum += 1;
        newRelId = `rId${maxRelNum}`;
        const relEl = tplRelsDoc.createElementNS(pkgRelNs, 'Relationship');
        relEl.setAttribute('Id', newRelId);
        relEl.setAttribute('Type', imageRelType);
        relEl.setAttribute('Target', newTarget);
        tplRelsDoc.documentElement?.appendChild(relEl);
        relIdRemap.set(oldRelId, newRelId);

        if (ctDoc && !declaredExt.has(ext) && extMimeMap[ext]) {
          const defEl = ctDoc.createElementNS(contentTypesNs, 'Default');
          defEl.setAttribute('Extension', ext);
          defEl.setAttribute('ContentType', extMimeMap[ext]!);
          ctDoc.documentElement?.appendChild(defEl);
          declaredExt.add(ext);
        }
      }
      blip.setAttributeNS(relNs, 'r:embed', newRelId);
    }

    for (const node of inserted) {
      for (const docPr of Array.from(node.getElementsByTagNameNS(wpDrawing, 'docPr'))) {
        docPr.setAttribute('id', String(nextDocPrId));
        nextDocPrId += 1;
      }
    }

    files[mainRelsPart] = strToU8(serializer.serializeToString(tplRelsDoc));
    if (ctDoc) {
      files[contentTypesPart] = strToU8(serializer.serializeToString(ctDoc));
    }
  }

  for (const node of inserted) body.insertBefore(document.importNode(node, true), replaced[0]);
  for (const node of replaced) body.removeChild(node);
  files[mainPart] = strToU8(serializer.serializeToString(document));
  return zipSync(files);
}
