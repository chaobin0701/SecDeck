import React, { useState } from 'react';
import {
  Bug,
  Check,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  FileText,
  MessageSquareQuote,
  NotebookPen,
  Sparkles,
  X,
} from 'lucide-react';
import type { ApiRunContextReference } from '../../types/api';

function getReferenceMeta(ref: ApiRunContextReference) {
  switch (ref.kind) {
    case 'quote':
      return {
        kindLabel: 'Quote',
        title: ref.text.replace(/\s+/g, ' ').trim(),
        icon: MessageSquareQuote,
        chipClass:
          'bg-sky-50 dark:bg-sky-950/60 border-sky-200 dark:border-sky-800/70 text-sky-700 dark:text-sky-300',
      };
    case 'finding':
      return {
        kindLabel: '漏洞',
        title: ref.label,
        icon: Bug,
        chipClass:
          'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300',
      };
    case 'fact':
      return {
        kindLabel: '事实',
        title: ref.label,
        icon: Sparkles,
        chipClass:
          'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-200 dark:border-indigo-800/70 text-indigo-700 dark:text-indigo-300',
      };
    case 'file':
      return {
        kindLabel: '资料',
        title: ref.label,
        icon: FileText,
        chipClass:
          'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800/70 text-amber-700 dark:text-amber-300',
      };
    case 'report':
      return {
        kindLabel: ref.version ? `报告 v${ref.version}` : '报告',
        title: ref.label,
        icon: FileSpreadsheet,
        chipClass:
          'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300',
      };
  }
}

interface ContextReferenceTrayProps {
  references: ApiRunContextReference[];
  onUpdateNote: (id: string, note: string) => void;
  onRemove: (id: string) => void;
}

export const ContextReferenceTray: React.FC<ContextReferenceTrayProps> = ({
  references,
  onUpdateNote,
  onRemove,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState('');

  if (references.length === 0) return null;

  const editingRef = references.find((item) => item.id === editingId) ?? null;

  const openEditor = (ref: ApiRunContextReference) => {
    if (editingId === ref.id) {
      setEditingId(null);
      return;
    }
    setEditingId(ref.id);
    setDraftNote(ref.note || '');
  };

  const commitNote = () => {
    if (!editingRef) return;
    onUpdateNote(editingRef.id, draftNote.trim());
    setEditingId(null);
  };

  return (
    <div className="px-3 pt-2.5 pb-1 space-y-2 border-b border-slate-100 dark:border-slate-800/80">
      <div className="flex flex-wrap items-center gap-1.5">
        {references.map((ref) => {
          const meta = getReferenceMeta(ref);
          const Icon = meta.icon;
          const hasNote = Boolean(ref.note?.trim());
          const isEditing = editingId === ref.id;
          return (
            <div
              key={ref.id}
              className={`inline-flex items-center gap-1.5 max-w-[280px] pl-2 pr-1 py-1 rounded-lg border text-[11.5px] transition-all ${meta.chipClass} ${
                isEditing ? 'ring-2 ring-sky-400/50' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => openEditor(ref)}
                title={
                  ref.kind === 'quote'
                    ? `${ref.text}${hasNote ? `\n\n备注：${ref.note}` : '\n\n点击添加或编辑备注'}`
                    : `${meta.kindLabel}：${meta.title}${hasNote ? `\n备注：${ref.note}` : '\n点击添加备注'}`
                }
                className="inline-flex items-center gap-1.5 min-w-0 cursor-pointer text-left"
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="font-semibold shrink-0">@{meta.kindLabel}</span>
                <span className="truncate opacity-90">{meta.title}</span>
                {hasNote && (
                  <span className="inline-flex items-center gap-0.5 px-1 py-0.2 rounded bg-white/75 dark:bg-slate-900/70 text-[10px] font-semibold shrink-0">
                    <NotebookPen className="w-2.5 h-2.5" />
                    备注
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (editingId === ref.id) setEditingId(null);
                  onRemove(ref.id);
                }}
                aria-label="移除引用"
                className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}
      </div>

      {editingRef && (
        <div className="rounded-xl border border-sky-200 dark:border-sky-800/70 bg-sky-50/60 dark:bg-slate-900/90 p-2.5 space-y-2 text-[12px]">
          {editingRef.kind === 'quote' && (
            <div className="text-[11.5px] text-slate-600 dark:text-slate-300 bg-white/80 dark:bg-slate-800/80 border border-slate-200/70 dark:border-slate-700/70 rounded-lg px-2.5 py-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap leading-relaxed">
              {editingRef.text}
            </div>
          )}
          <div className="flex items-center gap-1.5">
            <NotebookPen className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
            <input
              type="text"
              value={draftNote}
              onChange={(e) => setDraftNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitNote();
                } else if (e.key === 'Escape') {
                  setEditingId(null);
                }
              }}
              placeholder="为这条引用添加备注或纠偏说明（回车保存）..."
              autoFocus
              className="flex-1 h-7 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[12px] text-slate-800 dark:text-slate-100 focus:outline-none focus:border-brand"
            />
            <button
              type="button"
              onClick={commitNote}
              className="h-7 px-2.5 rounded-lg bg-brand text-brand-fg text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Check className="w-3 h-3" />
              保存
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

interface MessageReferenceBadgesProps {
  references?: ApiRunContextReference[];
  onInspect?: (ref: ApiRunContextReference) => void;
}

export const MessageReferenceBadges: React.FC<MessageReferenceBadgesProps> = ({
  references,
  onInspect,
}) => {
  if (!references || references.length === 0) return null;

  return (
    <div className="mb-1.5 flex flex-wrap justify-end gap-1.5">
      {references.map((ref) => {
        const meta = getReferenceMeta(ref);
        const Icon = meta.icon;
        const clickable = ref.kind !== 'file' && Boolean(onInspect);
        return (
          <button
            key={ref.id}
            type="button"
            onClick={() => {
              if (clickable) onInspect?.(ref);
            }}
            title={
              ref.kind === 'quote'
                ? `${ref.text}${ref.note ? `\n备注：${ref.note}` : ''}`
                : `${meta.kindLabel}：${meta.title}`
            }
            className={`inline-flex items-center gap-1 max-w-[240px] px-2 py-0.5 rounded-lg border text-[11px] font-medium ${meta.chipClass} ${
              clickable ? 'cursor-pointer hover:opacity-85 transition-opacity' : 'cursor-default'
            }`}
          >
            <Icon className="w-3 h-3 shrink-0" />
            <span className="font-semibold shrink-0">{meta.kindLabel}</span>
            <span className="truncate">{meta.title}</span>
            {ref.note && (
              <span className="px-1 rounded bg-white/70 dark:bg-slate-900/60 text-[10px] shrink-0">
                含备注
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};
