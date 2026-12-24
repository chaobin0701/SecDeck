import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, Check, Copy, MessageSquareQuote } from 'lucide-react';
import { copyToClipboard } from '../../lib/clipboard';

interface HighlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface SelectionState {
  text: string;
  messageId?: string;
  role?: 'user' | 'assistant';
  top: number;
  left: number;
  rects: HighlightRect[];
}

interface SelectionQuoteToolbarProps {
  containerRef: React.RefObject<HTMLElement | null>;
  onQuote: (payload: {
    text: string;
    messageId?: string;
    role?: 'user' | 'assistant';
    note?: string;
  }) => void;
  onCopied?: () => void;
}

export const SelectionQuoteToolbar: React.FC<SelectionQuoteToolbarProps> = ({
  containerRef,
  onQuote,
  onCopied,
}) => {
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [step, setStep] = useState<'actions' | 'note'>('actions');
  const [noteInput, setNoteInput] = useState('');
  const [justCopied, setJustCopied] = useState(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const selectionRef = useRef<SelectionState | null>(null);
  const noteRef = useRef('');
  selectionRef.current = selection;
  noteRef.current = noteInput;

  useEffect(() => {
    const readSelection = () => {
      const container = containerRef.current;
      if (!container) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        return;
      }
      const text = sel.toString().trim();
      if (!text || text.length < 2) {
        return;
      }
      const range = sel.getRangeAt(0);
      const ancestor = range.commonAncestorContainer;
      if (!container.contains(ancestor)) {
        return;
      }
      const el =
        ancestor.nodeType === Node.ELEMENT_NODE
          ? (ancestor as HTMLElement)
          : ancestor.parentElement;
      const msgHost = el?.closest<HTMLElement>('[data-quote-message-id]');
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const rects: HighlightRect[] = Array.from(range.getClientRects())
        .filter((r) => r.width > 0 && r.height > 0)
        .map((r) => ({
          top: r.top,
          left: r.left,
          width: r.width,
          height: r.height,
        }));

      const barWidth = 220;
      const clampedLeft = Math.min(
        window.innerWidth - barWidth - 16,
        Math.max(16, rect.left + rect.width / 2 - barWidth / 2),
      );
      const top =
        rect.top > 72 ? rect.top - 48 : Math.min(window.innerHeight - 60, rect.bottom + 10);

      setStep('actions');
      setNoteInput('');
      setJustCopied(false);
      setSelection({
        text: text.slice(0, 8000),
        messageId: msgHost?.dataset.quoteMessageId || undefined,
        role:
          msgHost?.dataset.quoteRole === 'user'
            ? 'user'
            : msgHost?.dataset.quoteRole === 'assistant'
              ? 'assistant'
              : undefined,
        top,
        left: clampedLeft,
        rects,
      });
    };

    const handleMouseUp = (event: MouseEvent) => {
      if (toolbarRef.current?.contains(event.target as Node)) return;
      window.setTimeout(readSelection, 10);
    };

    const handleMouseDown = (event: MouseEvent) => {
      if (toolbarRef.current?.contains(event.target as Node)) return;
      setSelection(null);
      setStep('actions');
      setNoteInput('');
    };

    const handleScroll = () => {
      if (selectionRef.current) {
        setSelection(null);
        setStep('actions');
        setNoteInput('');
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'l') {
        const current = selectionRef.current;
        if (current) {
          event.preventDefault();
          const trimmedNote = noteRef.current.trim();
          onQuote({
            text: current.text,
            messageId: current.messageId,
            role: current.role,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          });
          window.getSelection()?.removeAllRanges();
          setSelection(null);
          setStep('actions');
          setNoteInput('');
        }
      } else if (event.key === 'Escape' && selectionRef.current) {
        setSelection(null);
        setStep('actions');
        setNoteInput('');
      }
    };

    const container = containerRef.current;
    document.addEventListener('mouseup', handleMouseUp);
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    container?.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      document.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
      container?.removeEventListener('scroll', handleScroll);
    };
  }, [containerRef, onQuote]);

  if (!selection) return null;

  const submitQuote = () => {
    const trimmedNote = noteInput.trim();
    onQuote({
      text: selection.text,
      messageId: selection.messageId,
      role: selection.role,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    });
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    setStep('actions');
    setNoteInput('');
  };

  const handleCopy = () => {
    const textToCopy = selection.text;
    void copyToClipboard(textToCopy).then((ok) => {
      if (ok) {
        setJustCopied(true);
        onCopied?.();
      }
      window.setTimeout(() => {
        window.getSelection()?.removeAllRanges();
        setSelection(null);
        setStep('actions');
        setJustCopied(false);
      }, ok ? 380 : 0);
    });
  };

  const noteBarLeft = Math.min(
    window.innerWidth - 326,
    Math.max(16, selection.left - 40),
  );

  return (
    <>
      {/* Persistent soft highlight overlay while typing note so selection visual never vanishes */}
      {step === 'note' &&
        selection.rects.map((r, idx) => (
          <div
            key={idx}
            aria-hidden="true"
            style={{
              top: r.top,
              left: r.left,
              width: r.width,
              height: r.height,
            }}
            className="fixed z-[78] pointer-events-none bg-sky-400/25 dark:bg-sky-400/20 rounded-[2px]"
          />
        ))}

      {step === 'actions' ? (
        <div
          ref={toolbarRef}
          style={{ top: selection.top, left: selection.left }}
          className="fixed z-[85] rounded-full border border-slate-200/90 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-xl p-1 flex items-center divide-x divide-slate-200/80 dark:divide-slate-700/80"
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setStep('note')}
            className="px-3 py-1 text-[12.5px] font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-l-full inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
          >
            <MessageSquareQuote className="w-3.5 h-3.5 text-sky-600/85 dark:text-sky-400" />
            <span>添加到对话</span>
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleCopy}
            className="px-3 py-1 text-[12.5px] font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-r-full inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
          >
            {justCopied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-500" />
                <span>已复制</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                <span>复制</span>
              </>
            )}
          </button>
        </div>
      ) : (
        <div
          ref={toolbarRef}
          style={{ top: selection.top, left: noteBarLeft }}
          className="fixed z-[85] w-[min(310px,calc(100vw-1.5rem))] rounded-full border border-slate-200/90 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-xl pl-3 pr-1.5 py-1 flex items-center gap-2"
        >
          <MessageSquareQuote className="w-3.5 h-3.5 text-sky-600/80 dark:text-sky-400 shrink-0" />
          <input
            type="text"
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submitQuote();
              } else if (e.key === 'Escape') {
                setSelection(null);
                setStep('actions');
                setNoteInput('');
              }
            }}
            autoFocus
            placeholder="添加备注..."
            className="flex-1 min-w-0 h-7 bg-transparent text-[12.5px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={submitQuote}
            title="添加到对话（⌘L）"
            aria-label="添加引用到对话"
            className="w-7 h-7 rounded-full bg-slate-900 dark:bg-sky-600 hover:bg-slate-700 dark:hover:bg-sky-500 text-white inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </>
  );
};
