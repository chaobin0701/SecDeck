import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import type { ApiRunContextReference } from '../../types/api';

export type InlineMentionKind = 'quote' | 'skill' | 'finding' | 'fact' | 'file' | 'report';

export interface InlineMentionChip {
  kind: InlineMentionKind;
  id: string;
  label: string;
  version?: number;
  text?: string;
  note?: string;
  messageId?: string;
  role?: 'user' | 'assistant';
}

export interface MentionTriggerState {
  query: string;
  replaceLength: number;
}

export interface RichMentionPayload {
  text: string;
  skillIds: string[];
  references: ApiRunContextReference[];
}

export interface RichMentionInputHandle {
  focus: () => void;
  clear: () => void;
  setText: (text: string) => void;
  insertMention: (chip: InlineMentionChip, replaceLength: number) => void;
  updateQuoteNote: (id: string, note: string) => void;
  clearProjectMentions: () => void;
  extractPayload: () => RichMentionPayload;
}

interface RichMentionInputProps {
  disabled?: boolean;
  placeholder?: string;
  onChangeText: (plainText: string) => void;
  onMentionTrigger: (trigger: MentionTriggerState | null) => void;
  onInspectMention?: (chip: InlineMentionChip) => void;
  onPasteFiles: (files: File[]) => void;
  onPasteLongText?: (text: string) => boolean;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onBlur?: () => void;
  onActivity?: () => void;
}

const SVG_ICONS: Record<InlineMentionKind, string> = {
  quote:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 12a2 2 0 0 0 2-2V8H8"/><path d="M14 12a2 2 0 0 0 2-2V8h-2"/></svg>',
  skill:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>',
  finding:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/></svg>',
  fact:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>',
  file:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>',
  report:
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h2"/><path d="M14 13h2"/><path d="M8 17h2"/><path d="M14 17h2"/></svg>',
};

const CHIP_TONES: Record<
  InlineMentionKind,
  { kindLabel: string; iconClass: string; textClass: string; clickable: boolean }
> = {
  quote: {
    kindLabel: 'Quote',
    iconClass: 'text-sky-600/80 dark:text-sky-400/85',
    textClass: 'text-slate-700 dark:text-slate-200',
    clickable: true,
  },
  skill: {
    kindLabel: '技能',
    iconClass: 'text-violet-500/80 dark:text-violet-400/85',
    textClass: 'text-slate-700 dark:text-slate-200',
    clickable: true,
  },
  finding: {
    kindLabel: '漏洞',
    iconClass: 'text-rose-500/80 dark:text-rose-400/85',
    textClass: 'text-slate-700 dark:text-slate-200',
    clickable: true,
  },
  fact: {
    kindLabel: '事实',
    iconClass: 'text-indigo-500/80 dark:text-indigo-400/85',
    textClass: 'text-slate-700 dark:text-slate-200',
    clickable: true,
  },
  file: {
    kindLabel: '资料',
    iconClass: 'text-amber-600/80 dark:text-amber-400/85',
    textClass: 'text-slate-700 dark:text-slate-200',
    clickable: false,
  },
  report: {
    kindLabel: '报告',
    iconClass: 'text-teal-600/80 dark:text-teal-400/85',
    textClass: 'text-slate-700 dark:text-slate-200',
    clickable: true,
  },
};

function sanitizeInlineTokenLabel(raw: string, fallbackId: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\s，。！？,.!?;；]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!cleaned) return fallbackId.slice(0, 12);
  return cleaned.length > 24 ? `${cleaned.slice(0, 24)}…` : cleaned;
}

function buildQuoteTitle(text: string, note?: string): string {
  const snippet = text.replace(/\s+/g, ' ').trim();
  const base = snippet.length > 160 ? `${snippet.slice(0, 160)}…` : snippet;
  return note?.trim() ? `引用：${base}\n备注：${note.trim()}\n（点击编辑备注）` : `引用：${base}\n（点击查看或添加备注）`;
}

function createMentionElement(chip: InlineMentionChip): HTMLSpanElement {
  const tone = CHIP_TONES[chip.kind];
  const wrapper = document.createElement('span');
  wrapper.contentEditable = 'false';
  wrapper.dataset.mentionKind = chip.kind;
  wrapper.dataset.mentionId = chip.id;
  wrapper.dataset.mentionLabel = chip.label;
  if (typeof chip.version === 'number') {
    wrapper.dataset.mentionVersion = String(chip.version);
  }
  if (chip.text !== undefined) {
    wrapper.dataset.mentionText = chip.text;
  }
  if (chip.note !== undefined) {
    wrapper.dataset.mentionNote = chip.note;
  }
  if (chip.messageId) {
    wrapper.dataset.mentionMessageId = chip.messageId;
  }
  if (chip.role) {
    wrapper.dataset.mentionRole = chip.role;
  }

  wrapper.title =
    chip.kind === 'quote'
      ? buildQuoteTitle(chip.text || chip.label, chip.note)
      : tone.clickable
        ? `${tone.kindLabel}：${chip.label}（点击查看详情）`
        : `${tone.kindLabel}：${chip.label}`;

  wrapper.className = `inline-flex items-center gap-1 align-middle mx-1 px-1 py-0.5 rounded-md hover:bg-slate-100/90 dark:hover:bg-slate-800/80 transition-colors select-none ${
    tone.clickable ? 'cursor-pointer' : 'cursor-default'
  }`;

  const iconSpan = document.createElement('span');
  iconSpan.className = `inline-flex items-center justify-center shrink-0 ${tone.iconClass}`;
  iconSpan.innerHTML = SVG_ICONS[chip.kind];

  const labelSpan = document.createElement('span');
  labelSpan.className = `text-[15.5px] font-bold leading-normal truncate max-w-[180px] ${tone.textClass}`;
  labelSpan.textContent =
    chip.kind === 'quote'
      ? (chip.text || chip.label).replace(/\s+/g, ' ').trim()
      : chip.label;
  labelSpan.dataset.mentionLabelText = 'true';

  wrapper.appendChild(iconSpan);
  wrapper.appendChild(labelSpan);
  return wrapper;
}

function readChipFromElement(el: HTMLElement): InlineMentionChip | null {
  const kind = el.dataset.mentionKind as InlineMentionKind | undefined;
  const id = el.dataset.mentionId;
  const label = el.dataset.mentionLabel;
  if (!kind || !id || !label) return null;
  const versionNum = el.dataset.mentionVersion ? Number(el.dataset.mentionVersion) : undefined;
  return {
    kind,
    id,
    label,
    ...(typeof versionNum === 'number' && Number.isFinite(versionNum) ? { version: versionNum } : {}),
    ...(el.dataset.mentionText !== undefined ? { text: el.dataset.mentionText } : {}),
    ...(el.dataset.mentionNote !== undefined ? { note: el.dataset.mentionNote } : {}),
    ...(el.dataset.mentionMessageId ? { messageId: el.dataset.mentionMessageId } : {}),
    ...(el.dataset.mentionRole === 'user' || el.dataset.mentionRole === 'assistant'
      ? { role: el.dataset.mentionRole }
      : {}),
  };
}

function serializeEditor(root: HTMLElement): RichMentionPayload {
  const textParts: string[] = [];
  const skillIds: string[] = [];
  const references: ApiRunContextReference[] = [];

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      textParts.push((node.textContent || '').replace(/\u00a0/g, ' '));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const chip = readChipFromElement(el);
    if (chip) {
      if (chip.kind === 'quote') {
        textParts.push('@Quote');
        const quoteText = (chip.text || chip.label || '').trim();
        if (quoteText && !references.some((item) => item.kind === 'quote' && item.id === chip.id)) {
          references.push({
            kind: 'quote',
            id: chip.id,
            text: quoteText.slice(0, 8000),
            ...(chip.note?.trim() ? { note: chip.note.trim().slice(0, 2000) } : {}),
            ...(chip.messageId ? { messageId: chip.messageId } : {}),
            ...(chip.role ? { role: chip.role } : {}),
          });
        }
        return;
      }

      const prefix = CHIP_TONES[chip.kind].kindLabel;
      const tokenLabel = sanitizeInlineTokenLabel(chip.label, chip.id);
      textParts.push(`@${prefix}:${tokenLabel}`);
      if (chip.kind === 'skill') {
        if (!skillIds.includes(chip.id)) skillIds.push(chip.id);
      } else if (!references.some((item) => item.kind === chip.kind && item.id === chip.id)) {
        if (chip.kind === 'report') {
          references.push({
            kind: 'report',
            id: chip.id,
            label: chip.label,
            ...(typeof chip.version === 'number' ? { version: chip.version } : {}),
          });
        } else {
          references.push({
            kind: chip.kind,
            id: chip.id,
            label: chip.label,
          });
        }
      }
      return;
    }
    if (el.tagName === 'BR') {
      textParts.push('\n');
      return;
    }
    const isBlock = el.tagName === 'DIV' || el.tagName === 'P';
    if (isBlock && textParts.length > 0 && !textParts[textParts.length - 1].endsWith('\n')) {
      textParts.push('\n');
    }
    el.childNodes.forEach(walk);
  };

  root.childNodes.forEach(walk);
  return {
    text: textParts.join('').replace(/\n+$/, ''),
    skillIds,
    references,
  };
}

export const RichMentionInput = forwardRef<RichMentionInputHandle, RichMentionInputProps>(
  (
    {
      disabled = false,
      placeholder = '',
      onChangeText,
      onMentionTrigger,
      onInspectMention,
      onPasteFiles,
      onPasteLongText,
      onKeyDown,
      onBlur,
      onActivity,
    },
    ref,
  ) => {
    const editorRef = useRef<HTMLDivElement>(null);
    const composingRef = useRef(false);
    const lastCompositionEndAtRef = useRef(0);
    const savedRangeRef = useRef<Range | null>(null);
    const [isEmpty, setIsEmpty] = React.useState(true);

    const syncEmptyAndText = () => {
      const el = editorRef.current;
      if (!el) return;
      const hasMention = Boolean(el.querySelector('[data-mention-kind]'));
      const rawText = (el.textContent || '').replace(/\u00a0/g, ' ').trim();
      setIsEmpty(!hasMention && rawText.length === 0);
      onChangeText(serializeEditor(el).text);
    };

    const detectMentionTrigger = () => {
      if (composingRef.current) return;
      const el = editorRef.current;
      if (!el) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) {
        onMentionTrigger(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!el.contains(range.startContainer)) {
        onMentionTrigger(null);
        return;
      }
      savedRangeRef.current = range.cloneRange();
      if (range.startContainer.nodeType !== Node.TEXT_NODE) {
        onMentionTrigger(null);
        return;
      }
      const textNode = range.startContainer as Text;
      const beforeCursor = textNode.data.slice(0, range.startOffset).replace(/\u00a0/g, ' ');
      const match = beforeCursor.match(/(?:^|\s)@([^\s@]*)$/);
      if (!match) {
        onMentionTrigger(null);
        return;
      }
      const query = match[1] || '';
      onMentionTrigger({ query, replaceLength: query.length + 1 });
    };

    useImperativeHandle(ref, () => ({
      focus: () => {
        editorRef.current?.focus();
      },
      clear: () => {
        if (!editorRef.current) return;
        editorRef.current.innerHTML = '';
        savedRangeRef.current = null;
        setIsEmpty(true);
        onChangeText('');
        onMentionTrigger(null);
      },
      setText: (nextText: string) => {
        const el = editorRef.current;
        if (!el) return;
        el.textContent = nextText;
        savedRangeRef.current = null;
        setIsEmpty(nextText.trim().length === 0);
        onChangeText(nextText);
      },
      updateQuoteNote: (id: string, note: string) => {
        const el = editorRef.current;
        if (!el) return;
        const target = Array.from(el.querySelectorAll<HTMLElement>('[data-mention-kind="quote"]')).find(
          (node) => node.dataset.mentionId === id,
        );
        if (!target) return;
        const trimmed = note.trim();
        if (trimmed) {
          target.dataset.mentionNote = trimmed;
        } else {
          delete target.dataset.mentionNote;
        }
        target.title = buildQuoteTitle(target.dataset.mentionText || '', trimmed);
        syncEmptyAndText();
      },
      clearProjectMentions: () => {
        const el = editorRef.current;
        if (!el) return;
        const nodes = el.querySelectorAll<HTMLElement>(
          '[data-mention-kind="finding"], [data-mention-kind="fact"], [data-mention-kind="file"], [data-mention-kind="report"]',
        );
        if (nodes.length === 0) return;
        nodes.forEach((node) => node.remove());
        syncEmptyAndText();
      },
      insertMention: (chip: InlineMentionChip, replaceLength: number) => {
        const el = editorRef.current;
        if (!el) return;
        el.focus();
        const sel = window.getSelection();
        if (!sel) return;

        let range: Range | null = null;
        if (sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)) {
          range = sel.getRangeAt(0).cloneRange();
        } else if (savedRangeRef.current && el.contains(savedRangeRef.current.startContainer)) {
          range = savedRangeRef.current.cloneRange();
        } else {
          range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
        }

        if (replaceLength > 0 && range.startContainer.nodeType === Node.TEXT_NODE) {
          const textNode = range.startContainer as Text;
          const start = Math.max(0, range.startOffset - replaceLength);
          range.setStart(textNode, start);
          range.deleteContents();
        }

        const mentionNode = createMentionElement(chip);
        const trailingSpace = document.createTextNode('\u00a0');

        range.insertNode(trailingSpace);
        range.insertNode(mentionNode);

        const nextRange = document.createRange();
        nextRange.setStartAfter(trailingSpace);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
        savedRangeRef.current = nextRange.cloneRange();

        onMentionTrigger(null);
        syncEmptyAndText();
      },
      extractPayload: () => {
        if (!editorRef.current) {
          return { text: '', skillIds: [], references: [] };
        }
        return serializeEditor(editorRef.current);
      },
    }));

    return (
      <div className="relative w-full">
        {isEmpty && placeholder && (
          <div
            aria-hidden="true"
            className="pointer-events-none select-none absolute inset-0 text-[14.5px] leading-relaxed text-slate-400 truncate"
          >
            {placeholder}
          </div>
        )}
        <div
          ref={editorRef}
          role="textbox"
          aria-multiline="true"
          aria-label="消息内容"
          aria-disabled={disabled}
          contentEditable={!disabled}
          suppressContentEditableWarning
          onInput={() => {
            onActivity?.();
            syncEmptyAndText();
            detectMentionTrigger();
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
            lastCompositionEndAtRef.current = performance.now();
            onActivity?.();
            syncEmptyAndText();
            detectMentionTrigger();
          }}
          onClick={(e) => {
            const target = e.target as HTMLElement | null;
            const mentionHost = target?.closest<HTMLElement>('[data-mention-kind]');
            if (mentionHost && editorRef.current?.contains(mentionHost)) {
              const chip = readChipFromElement(mentionHost);
              if (chip && CHIP_TONES[chip.kind].clickable && onInspectMention) {
                e.preventDefault();
                e.stopPropagation();
                onInspectMention(chip);
                return;
              }
            }
            detectMentionTrigger();
          }}
          onKeyUp={(e) => {
            if (
              e.key === 'ArrowLeft' ||
              e.key === 'ArrowRight' ||
              e.key === 'Home' ||
              e.key === 'End'
            ) {
              detectMentionTrigger();
            }
          }}
          onKeyDown={(e) => {
            const native = e.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
            if (
              native?.isComposing ||
              e.keyCode === 229 ||
              native?.keyCode === 229 ||
              e.key === 'Process' ||
              composingRef.current ||
              (e.key === 'Enter' && performance.now() - lastCompositionEndAtRef.current < 100)
            ) {
              return;
            }
            onKeyDown?.(e);
          }}
          onBlur={() => {
            onBlur?.();
          }}
          onPaste={(event) => {
            onActivity?.();
            const files = Array.from(event.clipboardData.files);
            if (files.length > 0) {
              if (!event.clipboardData.getData('text/plain')) {
                event.preventDefault();
              }
              onPasteFiles(files);
              return;
            }
            event.preventDefault();
            const plain = event.clipboardData.getData('text/plain');
            if (!plain) return;
            if (onPasteLongText?.(plain)) return;
            const sel = window.getSelection();
            if (!sel || sel.rangeCount === 0) return;
            const range = sel.getRangeAt(0);
            range.deleteContents();
            const node = document.createTextNode(plain);
            range.insertNode(node);
            range.setStartAfter(node);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            syncEmptyAndText();
            detectMentionTrigger();
          }}
          className={`relative z-10 w-full min-h-[58px] max-h-[180px] overflow-y-auto bg-transparent text-[14.5px] text-slate-900 dark:text-slate-100 focus:outline-none leading-relaxed whitespace-pre-wrap break-words ${
            disabled ? 'opacity-60 pointer-events-none' : ''
          }`}
        />
      </div>
    );
  },
);

RichMentionInput.displayName = 'RichMentionInput';
