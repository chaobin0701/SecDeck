import React from 'react';
import { Bug, FileSpreadsheet, FileText, FolderX, Loader2, Sparkles, Zap } from 'lucide-react';
import type { ApiProjectMentionItem } from '../../types/api';

export type MentionCategoryFilter = 'all' | 'finding' | 'fact' | 'file' | 'report' | 'skill';

export type UnifiedMentionItem =
  | ApiProjectMentionItem
  | {
      kind: 'skill';
      id: string;
      title: string;
      subtitle: string;
      badge?: string;
    };

interface ProjectMentionPopoverProps {
  hasProject: boolean;
  projectName?: string;
  loading: boolean;
  items: UnifiedMentionItem[];
  category: MentionCategoryFilter;
  onCategoryChange: (cat: MentionCategoryFilter) => void;
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onSelect: (item: UnifiedMentionItem) => void;
}

const CATEGORIES: Array<{ id: MentionCategoryFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'finding', label: '漏洞' },
  { id: 'fact', label: '事实' },
  { id: 'file', label: '资料' },
  { id: 'report', label: '报告' },
  { id: 'skill', label: '技能' },
];

function kindBadgeMeta(kind: UnifiedMentionItem['kind']) {
  switch (kind) {
    case 'finding':
      return {
        label: '漏洞',
        icon: Bug,
        tone: 'text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/50',
      };
    case 'fact':
      return {
        label: '事实',
        icon: Sparkles,
        tone: 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/50',
      };
    case 'file':
      return {
        label: '资料',
        icon: FileText,
        tone: 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/50',
      };
    case 'report':
      return {
        label: '报告',
        icon: FileSpreadsheet,
        tone: 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50',
      };
    case 'skill':
      return {
        label: '技能',
        icon: Zap,
        tone: 'text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-950/50',
      };
  }
}

export const ProjectMentionPopover: React.FC<ProjectMentionPopoverProps> = ({
  hasProject,
  projectName,
  loading,
  items,
  category,
  onCategoryChange,
  activeIndex,
  onHoverIndex,
  onSelect,
}) => {
  const showProjectEmptyHint =
    !hasProject &&
    (category === 'finding' || category === 'fact' || category === 'file' || category === 'report');

  return (
    <div
      data-dialogue-popover="true"
      className="absolute left-3 right-3 sm:right-auto sm:w-[460px] bottom-full mb-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xl p-2 z-50 space-y-2"
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
          {hasProject
            ? `引用上下文 · ${projectName || '当前项目'}`
            : '引用上下文（未绑定项目，仅可引用技能）'}
        </div>
        <span className="text-[10.5px] font-mono text-slate-400 shrink-0">
          ↑↓ 切换 · Enter 确认
        </span>
      </div>

      <div className="flex items-center gap-1 px-0.5 overflow-x-auto">
        {CATEGORIES.map((cat) => {
          const active = category === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onCategoryChange(cat.id)}
              className={`px-2 py-0.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-brand text-brand-fg'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {cat.label}
            </button>
          );
        })}
      </div>

      {showProjectEmptyHint ? (
        <div className="py-5 px-3 text-center space-y-1.5 text-[12px] text-slate-500 dark:text-slate-400">
          <FolderX className="w-5 h-5 mx-auto text-slate-300 dark:text-slate-600" />
          <div>当前为独立会话，绑定项目后即可通过 @ 引用漏洞、事实、资料与报告。</div>
        </div>
      ) : loading && items.length === 0 ? (
        <div className="py-6 flex items-center justify-center gap-2 text-[12px] text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>正在加载项目引用项…</span>
        </div>
      ) : items.length === 0 ? (
        <div className="py-5 text-center text-[12px] text-slate-400">
          {hasProject
            ? '未找到匹配的项目内容或技能'
            : '暂无匹配技能（绑定项目后可引用漏洞、事实、资料与报告）'}
        </div>
      ) : (
        <div className="max-h-60 overflow-y-auto space-y-0.5">
          {items.map((item, idx) => {
            const meta = kindBadgeMeta(item.kind);
            const Icon = meta.icon;
            const active = idx === activeIndex;
            return (
              <button
                key={`${item.kind}:${item.id}`}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(item);
                }}
                onMouseEnter={() => onHoverIndex(idx)}
                className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-50 dark:bg-sky-950/60'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${meta.tone}`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-slate-900 dark:text-white truncate">
                      {item.kind === 'skill' ? `@${item.title}` : item.title}
                    </div>
                    {item.subtitle && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {item.subtitle}
                      </div>
                    )}
                  </div>
                </div>
                <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10.5px] font-mono text-slate-600 dark:text-slate-300 shrink-0">
                  {item.badge || meta.label}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
