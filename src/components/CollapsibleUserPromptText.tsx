import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Bug,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  MessageSquareQuote,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { ApiRunContextReference } from '../types/api';

export interface InspectableReferenceTarget {
  kind: 'quote' | 'skill' | 'finding' | 'fact' | 'file' | 'report';
  id?: string;
  label: string;
  text?: string;
  note?: string;
}

const INLINE_REF_PATTERN = /(@Quote|@(?:技能|漏洞|事实|资料|报告):[^\s，。！？,.!?;；]+)/g;

function matchReference(
  prefix: string,
  shortLabel: string,
  references?: ApiRunContextReference[],
): ApiRunContextReference | undefined {
  if (!references || references.length === 0) return undefined;
  const kindByPrefix: Record<string, ApiRunContextReference['kind']> = {
    漏洞: 'finding',
    事实: 'fact',
    资料: 'file',
    报告: 'report',
  };
  const targetKind = kindByPrefix[prefix];
  if (!targetKind) return undefined;
  const normalizedShort = shortLabel.replace(/…$/, '').replace(/-+/g, ' ').trim().toLowerCase();
  return references.find((ref) => {
    if (ref.kind !== targetKind || ref.kind === 'quote') return false;
    const normalizedFull = ref.label.replace(/[\s，。！？,.!?;；-]+/g, ' ').trim().toLowerCase();
    return normalizedFull.startsWith(normalizedShort) || normalizedFull.includes(normalizedShort);
  });
}

function renderInlineToken(
  token: string,
  key: number,
  quoteCursor: { index: number },
  references?: ApiRunContextReference[],
  onInspect?: (target: InspectableReferenceTarget) => void,
) {
  if (token === '@Quote') {
    const quoteRefs = (references ?? []).filter(
      (r): r is Extract<ApiRunContextReference, { kind: 'quote' }> => r.kind === 'quote',
    );
    const matchedQuote = quoteRefs[quoteCursor.index] ?? quoteRefs[0];
    quoteCursor.index += 1;
    const hasNote = Boolean(matchedQuote?.note?.trim());
    const tooltip = matchedQuote
      ? `${matchedQuote.text.slice(0, 160)}${hasNote ? `\n备注：${matchedQuote.note}` : ''}`
      : '引用内容';
    const quoteSnippet = matchedQuote
      ? matchedQuote.text.replace(/\s+/g, ' ').trim()
      : '引用内容';
    return (
      <button
        key={key}
        type="button"
        onClick={() => {
          if (matchedQuote && onInspect) {
            onInspect({
              kind: 'quote',
              id: matchedQuote.id,
              label: quoteSnippet,
              text: matchedQuote.text,
              note: matchedQuote.note,
            });
          }
        }}
        title={tooltip}
        className={`inline-flex items-center gap-1 align-middle px-1.5 py-0.5 mx-0.5 rounded-md bg-white/12 border border-white/18 text-white text-[15.5px] leading-normal max-w-[200px] ${
          matchedQuote && onInspect ? 'cursor-pointer hover:bg-white/20 transition-colors' : 'cursor-default'
        }`}
      >
        <MessageSquareQuote className="w-4 h-4 shrink-0 text-sky-200/90" />
        <span className="font-bold truncate">{quoteSnippet}</span>
      </button>
    );
  }

  const colonIdx = token.indexOf(':');
  const prefix = token.slice(1, colonIdx);
  const label = token.slice(colonIdx + 1);
  const matchedRef = matchReference(prefix, label, references);
  const fullLabel = matchedRef && matchedRef.kind !== 'quote' ? matchedRef.label : label;

  const meta =
    prefix === '技能'
      ? { kind: 'skill' as const, icon: Zap, iconTone: 'text-violet-200/90', clickable: true }
      : prefix === '漏洞'
        ? { kind: 'finding' as const, icon: Bug, iconTone: 'text-rose-200/90', clickable: true }
        : prefix === '事实'
          ? { kind: 'fact' as const, icon: Sparkles, iconTone: 'text-indigo-200/90', clickable: true }
          : prefix === '资料'
            ? { kind: 'file' as const, icon: FileText, iconTone: 'text-amber-200/90', clickable: false }
            : { kind: 'report' as const, icon: FileSpreadsheet, iconTone: 'text-teal-200/90', clickable: true };

  const Icon = meta.icon;
  const canClick = meta.clickable && Boolean(onInspect);

  if (canClick) {
    return (
      <button
        key={key}
        type="button"
        onClick={() =>
          onInspect?.({
            kind: meta.kind,
            id: matchedRef?.id,
            label: fullLabel,
          })
        }
        title={`${prefix}：${fullLabel}（点击查看详情）`}
        className="inline-flex items-center gap-1 align-middle px-1.5 py-0.5 mx-0.5 rounded-md bg-white/12 hover:bg-white/20 border border-white/18 text-white text-[15.5px] leading-normal max-w-[200px] cursor-pointer transition-colors"
      >
        <Icon className={`w-4 h-4 shrink-0 ${meta.iconTone}`} />
        <span className="font-bold truncate">{label}</span>
      </button>
    );
  }

  return (
    <span
      key={key}
      title={`${prefix}：${fullLabel}`}
      className="inline-flex items-center gap-1 align-middle px-1.5 py-0.5 mx-0.5 rounded-md bg-white/12 border border-white/18 text-white text-[15.5px] leading-normal max-w-[200px]"
    >
      <Icon className={`w-4 h-4 shrink-0 ${meta.iconTone}`} />
      <span className="font-bold truncate">{label}</span>
    </span>
  );
}

export const CollapsibleUserPromptText: React.FC<{
  text: string;
  defaultCollapsed: boolean;
  references?: ApiRunContextReference[];
  onInspectReference?: (target: InspectableReferenceTarget) => void;
}> = ({ text, defaultCollapsed, references, onInspectReference }) => {
  const textRef = useRef<HTMLDivElement>(null);
  const [lineHeightPx, setLineHeightPx] = useState(24.375);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);

  const isCollapsed = isOverflowing && (manualExpanded === null ? defaultCollapsed : !manualExpanded);

  const renderedContent = useMemo(() => {
    const parts = text.split(INLINE_REF_PATTERN);
    if (parts.length === 1) return text;
    const quoteCursor = { index: 0 };
    return parts.map((part, idx) =>
      idx % 2 === 1 ? (
        renderInlineToken(part, idx, quoteCursor, references, onInspectReference)
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      ),
    );
  }, [text, references, onInspectReference]);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const measure = () => {
      const computed = window.getComputedStyle(el);
      const lineHeight = parseFloat(computed.lineHeight) || 24.375;
      setLineHeightPx(lineHeight);
      const maxTwelveLinesHeight = lineHeight * 12 + 4;
      setIsOverflowing(el.scrollHeight > maxTwelveLinesHeight);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }
  }, [text]);

  return (
    <div className="relative">
      <div className="relative">
        <div
          ref={textRef}
          style={isCollapsed ? { maxHeight: `${Math.round(lineHeightPx * 12)}px` } : undefined}
          className={`whitespace-pre-wrap break-words ${isCollapsed ? 'overflow-hidden' : ''}`}
        >
          {renderedContent}
        </div>
        {isCollapsed && (
          <div
            aria-hidden="true"
            style={{ height: `${Math.round(lineHeightPx * 2)}px` }}
            className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-brand via-brand/80 to-transparent dark:from-sky-800 dark:via-sky-800/80"
          />
        )}
      </div>
      {isOverflowing && (
        <button
          type="button"
          onClick={() => setManualExpanded((prev) => (prev === null ? defaultCollapsed : !prev))}
          className={`-mx-4 -mb-3 w-[calc(100%+2rem)] px-4 py-1.5 rounded-b-2xl bg-transparent hover:bg-white/10 flex items-center justify-center gap-1 text-[11.5px] font-normal text-white/65 hover:text-white/95 transition-colors cursor-pointer ${
            isCollapsed ? 'mt-0' : 'mt-1.5'
          }`}
        >
          <span>{isCollapsed ? '展开查看全部' : '收起'}</span>
          <ChevronDown
            className={`w-3 h-3 transition-transform ${isCollapsed ? '' : 'rotate-180'}`}
          />
        </button>
      )}
    </div>
  );
};
