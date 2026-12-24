import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { inspectWordPdfFonts } from './report-word-layout.js';

const exec = promisify(execFile);

const sans = ['Source Han Sans SC', 'Noto Sans CJK SC', 'PingFang SC', 'Hiragino Sans GB', 'Heiti SC', 'Microsoft YaHei', 'SimHei', 'WenQuanYi Zen Hei'];
const serif = ['Source Han Serif SC', 'Noto Serif CJK SC', 'Songti SC', 'STSong', 'SimSun'];

function escapeXml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function isSerif(family: string, classification: string | null) {
  if (/sans|黑|圆体|hei|苹方|pingfang|yahei/i.test(family)) return false;
  return /宋|明體|明朝|mingliu|simsun|fangsong|serif/i.test(family) || classification === 'roman';
}

function fallbackRules(families: Map<string, string | null>) {
  return [...families].map(([family, classification]) => {
    const fallbacks = isSerif(family, classification) ? [...serif, ...sans] : [...sans, ...serif];
    const alternatives = fallbacks.filter((name) => name.toLowerCase() !== family.toLowerCase());
    return `<match target="pattern">
    <test name="family" compare="eq"><string>${escapeXml(family)}</string></test>
    <edit name="family" mode="append" binding="strong">${alternatives.map((name) => `<string>${name}</string>`).join('')}</edit>
  </match>`;
  }).join('\n  ');
}

async function conversionFontConfig(profile: string, families: Map<string, string | null>) {
  const base = process.env.REPORT_SOFFICE_FONTCONFIG_FILE || process.env.FONTCONFIG_FILE;
  const system = process.platform === 'darwin' && !base ? `
  <dir>/System/Library/Fonts</dir>
  <dir>/Library/Fonts</dir>
  <dir prefix="home">Library/Fonts</dir>
  <dir>/System/Library/Assets/com_apple_MobileAsset_Font3</dir>
  <dir>/System/Library/Assets/com_apple_MobileAsset_Font4</dir>
  <cachedir prefix="xdg">fontconfig</cachedir>` : `
  <include ignore_missing="yes">${escapeXml(base || 'fonts.conf')}</include>`;
  const file = path.join(profile, 'report-fonts.conf');
  await writeFile(file, `<?xml version="1.0"?>
<fontconfig>${system}
  ${fallbackRules(families)}
</fontconfig>`);
  return file;
}

export class WordPdfFontsUnavailableError extends Error {}

export async function exportWordAsPdf(docxPath: string, outDir: string) {
  const profile = await mkdtemp(path.join(tmpdir(), 'sf-word-pdf-'));
  try {
    const { families, hasHanText } = inspectWordPdfFonts(await readFile(docxPath));
    const env = { ...process.env, FONTCONFIG_FILE: await conversionFontConfig(profile, families) };
    if (hasHanText) {
      const inventory = await exec('fc-list', [':lang=zh-cn', '--format=%{family}\\n'], {
        env, timeout: 10_000, maxBuffer: 512 * 1024,
      }).catch(() => null);
      if (inventory && !inventory.stdout.trim()) {
        throw new WordPdfFontsUnavailableError('PDF 转换环境缺少可用的中文字体。请先下载 Word。');
      }
    }
    await exec(process.env.REPORT_SOFFICE_PATH || 'soffice', [
      `-env:UserInstallation=${pathToFileURL(profile).href}`,
      '--headless', '--convert-to', 'pdf:writer_pdf_Export', '--outdir', outDir, docxPath,
    ], { env, timeout: 60_000, maxBuffer: 512 * 1024 });
    const pdf = path.join(outDir, `${path.basename(docxPath, '.docx')}.pdf`);
    return (await stat(pdf).catch(() => null))?.size ? pdf : null;
  } catch (error) {
    if (error instanceof WordPdfFontsUnavailableError) throw error;
    return null;
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
