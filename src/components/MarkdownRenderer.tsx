import React, { useState } from 'react';
import { Check, Copy, ImageOff, Loader2 } from 'lucide-react';
import { GenerativeFormCard, parseUiFormSchema } from './GenerativeFormCard';
import { copyToClipboard } from '../lib/clipboard';

interface MarkdownRendererProps {
  content?: string | null;
  emptyText?: string;
  sessionId?: string;
  imagePresentation?: 'compact' | 'document';
  onCopy?: (text: string, label: string) => void;
  onPreviewImage?: (url: string, filename: string) => void;
  onFormSubmit?: (formattedText: string) => void | Promise<void>;
  formDisabled?: boolean;
}

function resolveSafeMarkdownImageUrl(rawSrc: string, sessionId?: string): string | null {
  const cleaned = rawSrc.trim().replace(/^<|>$/g, '').split(/\s+/)[0] || '';
  if (!cleaned) return null;
  if (/^\/api\/v1\/projects\/[a-zA-Z0-9_-]+\/files\/[a-zA-Z0-9_-]+\/preview$/.test(cleaned)) {
    return cleaned;
  }
  if (/^\/api\/v1\/artifacts\/[a-zA-Z0-9_-]+\/preview$/.test(cleaned)) {
    return cleaned;
  }
  if (/^\/api\/v1\/sessions\/[a-zA-Z0-9_-]+\/workspace-image\?path=/.test(cleaned)) {
    return cleaned;
  }
  if (/^\/api\/v1\/side-questions\/[^/]+\/attachments\/[a-fA-F0-9-]{8,64}$/.test(cleaned)) {
    return cleaned;
  }
  const normalized = cleaned.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  if (
    sessionId &&
    /^(output|input)\//.test(normalized) &&
    !normalized.split('/').some((seg) => seg === '..' || seg === '.')
  ) {
    return `/api/v1/sessions/${encodeURIComponent(sessionId)}/workspace-image?path=${encodeURIComponent(normalized)}`;
  }
  return null;
}

const InlineMarkdownImage: React.FC<{
  alt: string;
  rawSrc: string;
  sessionId?: string;
  presentation?: 'compact' | 'document';
  onPreviewImage?: (url: string, filename: string) => void;
}> = ({ alt, rawSrc, sessionId, presentation = 'compact', onPreviewImage }) => {
  const [failed, setFailed] = useState(false);
  const resolvedUrl = resolveSafeMarkdownImageUrl(rawSrc, sessionId);

  if (!resolvedUrl || failed) {
    return (
      <span className="my-1.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1.5 text-[12px] text-slate-500 dark:text-slate-400">
        <ImageOff className="h-3.5 w-3.5 shrink-0 opacity-70" />
        <span className="truncate max-w-xs">{alt || rawSrc}</span>
      </span>
    );
  }

  if (presentation === 'document') {
    return (
      <span className="my-4 flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => onPreviewImage?.(resolvedUrl, alt || '报告插图')}
          title="点击查看大图"
          aria-label={alt ? `查看大图：${alt}` : '查看大图'}
          className="group/md-img inline-block max-w-full overflow-hidden rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/60 dark:bg-slate-900/60 shadow-xs transition hover:border-brand/50 hover:ring-2 hover:ring-brand/15 cursor-zoom-in"
        >
          <img
            src={resolvedUrl}
            alt={alt || '报告插图'}
            loading="lazy"
            onError={() => setFailed(true)}
            className="block max-h-[520px] max-w-full object-contain transition-transform duration-200 group-hover/md-img:scale-[1.005]"
          />
        </button>
        {alt && (
          <span className="text-[12px] text-slate-500 dark:text-slate-400 text-center max-w-2xl">
            {alt}
          </span>
        )}
      </span>
    );
  }

  return (
    <span className="my-2 block">
      <button
        type="button"
        onClick={() => onPreviewImage?.(resolvedUrl, alt || '图片预览')}
        title="点击展开大图预览"
        aria-label={alt ? `预览图片：${alt}` : '预览图片'}
        className="group/md-img inline-block max-w-full overflow-hidden rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-900/70 shadow-xs transition hover:border-brand/50 hover:ring-2 hover:ring-brand/15 cursor-zoom-in"
      >
        <img
          src={resolvedUrl}
          alt={alt || '图片'}
          loading="lazy"
          onError={() => setFailed(true)}
          className="block max-h-[180px] max-w-full sm:max-w-[260px] object-contain transition-transform duration-200 group-hover/md-img:scale-[1.01]"
        />
      </button>
    </span>
  );
};

interface InlineRenderContext {
  sessionId?: string;
  imagePresentation?: 'compact' | 'document';
  onPreviewImage?: (url: string, filename: string) => void;
}

function renderInline(text: string, ctx?: InlineRenderContext): React.ReactNode[] {
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\))/g;
  const parts = text.split(tokenRegex);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="mx-0.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-brand-text dark:text-sky-300 font-mono text-[13.5px] border border-slate-200/80 dark:border-slate-700 break-all"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900 dark:text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    const imgMatch = part.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const [, alt, rawSrc] = imgMatch;
      return (
        <InlineMarkdownImage
          key={idx}
          alt={alt}
          rawSrc={rawSrc}
          sessionId={ctx?.sessionId}
          presentation={ctx?.imagePresentation}
          onPreviewImage={ctx?.onPreviewImage}
        />
      );
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const [, label, href] = linkMatch;
      const safeHref = /^https?:\/\//i.test(href) ? href : '#';
      return (
        <a
          key={idx}
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          className="text-brand-text dark:text-sky-400 underline underline-offset-2 hover:text-brand-hover"
        >
          {label}
        </a>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const CodeBlockCard: React.FC<{
  lang: string;
  code: string;
  onCopy?: (text: string, label: string) => void;
}> = ({ lang, code, onCopy }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void copyToClipboard(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
    onCopy?.(code, lang ? `${lang.toUpperCase()} 代码块` : '代码/报文内容');
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0f172a] overflow-hidden my-2">
      <div className="flex items-center justify-between px-3 py-1.5 bg-slate-900/90 border-b border-slate-800 text-[11px]">
        <span className="font-mono uppercase tracking-wider text-slate-400">
          {lang || 'RAW'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[13px] leading-relaxed font-mono text-sky-100 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = React.memo(({
  content,
  emptyText = '尚未补充',
  sessionId,
  imagePresentation = 'compact',
  onCopy,
  onPreviewImage,
  onFormSubmit,
  formDisabled = false,
}) => {
  const inlineCtx: InlineRenderContext = { sessionId, imagePresentation, onPreviewImage };
  if (!content || !content.trim()) {
    return (
      <div className="text-[12px] italic text-slate-400 dark:text-slate-500 py-1">
        {emptyText}
      </div>
    );
  }

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      const isClosed = i < lines.length && lines[i].trim().startsWith('```');
      i += 1; // skip closing fence
      const rawCode = codeLines.join('\n');
      if (lang.toLowerCase() === 'ui-form') {
        if (!isClosed) {
          blocks.push(
            <div
              key={`uiform-loading-${i}`}
              className="my-2.5 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center gap-2 text-[12.5px] text-slate-500 dark:text-slate-400"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-text" />
              <span>正在生成交互表单...</span>
            </div>
          );
          continue;
        }
        const formSchema = parseUiFormSchema(rawCode);
        if (formSchema) {
          blocks.push(
            <GenerativeFormCard
              key={`uiform-${i}`}
              schema={formSchema}
              disabled={formDisabled}
              onSubmit={onFormSubmit}
            />
          );
          continue;
        }
      }
      blocks.push(
        <CodeBlockCard
          key={`code-${i}`}
          lang={lang}
          code={rawCode}
          onCopy={onCopy}
        />
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const cls =
        level === 1
          ? 'text-[20px] font-bold text-slate-900 dark:text-white mt-4 mb-1.5'
          : level === 2
          ? 'text-[18px] font-bold text-slate-900 dark:text-white mt-4 mb-1.5'
          : 'text-[16px] font-semibold text-slate-800 dark:text-slate-100 mt-3 mb-1';
      blocks.push(
        <div
          key={`h-${i}`}
          className={`${cls} break-words [overflow-wrap:anywhere]`}
        >
          {renderInline(text, inlineCtx)}
        </div>
      );
      i += 1;
      continue;
    }

    // GFM Table
    if (
      line.trim().startsWith('|') &&
      i + 1 < lines.length &&
      /^\s*\|?\s*[:\-| ]+\s*\|?\s*$/.test(lines[i + 1]) &&
      lines[i + 1].includes('-')
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseCells(line);
      i += 2; // skip header & separator
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseCells(lines[i]));
        i += 1;
      }
      blocks.push(
        <div
          key={`tbl-${i}`}
          className="my-2 min-w-0 max-w-full overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700"
        >
          <table className="w-full text-left border-collapse text-[13.5px]">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300">
              <tr>
                {headers.map((h, idx) => (
                  <th
                    key={idx}
                    className="px-3 py-2 font-semibold border-b border-slate-200 dark:border-slate-700 whitespace-nowrap"
                  >
                    {renderInline(h, inlineCtx)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((r, rIdx) => (
                <tr key={rIdx} className="bg-white dark:bg-slate-900">
                  {headers.map((_, cIdx) => (
                    <td
                      key={cIdx}
                      className="px-3 py-2 text-slate-700 dark:text-slate-300 align-top"
                    >
                      {renderInline(r[cIdx] || '', inlineCtx)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="list-disc pl-6 space-y-1.5 text-[15px] text-slate-700 dark:text-slate-300 my-1.5 min-w-0">
          {items.map((item, idx) => (
            <li key={idx} className="leading-[1.75] break-words [overflow-wrap:anywhere]">
              {renderInline(item, inlineCtx)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="list-decimal pl-6 space-y-1.5 text-[15px] text-slate-700 dark:text-slate-300 my-1.5 min-w-0">
          {items.map((item, idx) => (
            <li key={idx} className="leading-[1.75] break-words [overflow-wrap:anywhere]">
              {renderInline(item, inlineCtx)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (gather contiguous non-special lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].trim().startsWith('|') && i + 1 < lines.length && lines[i + 1].includes('---'))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p
        key={`p-${i}`}
        className="min-w-0 text-[15px] leading-[1.75] text-slate-700 dark:text-slate-300 my-1.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
      >
        {renderInline(paraLines.join('\n'), inlineCtx)}
      </p>
    );
  }

  return <div className="min-w-0 max-w-full space-y-2">{blocks}</div>;
});
MarkdownRenderer.displayName = 'MarkdownRenderer';
