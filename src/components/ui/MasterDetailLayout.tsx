import React, { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

export interface MasterDetailLayoutProps {
  /** Left master list pane (rendered inside a fixed-width panel on desktop) */
  master: React.ReactNode;
  /** Optional header/search area pinned at the top of the left pane */
  masterHeader?: React.ReactNode;
  /** Optional footer pinned at the bottom of the left pane */
  masterFooter?: React.ReactNode;
  /** Right detail workspace */
  detail: React.ReactNode;
  /** Width class for the left pane on desktop */
  masterWidthClass?: string;
  /** Optional extra class on the outer container */
  className?: string;
}

export const MasterDetailLayout: React.FC<MasterDetailLayoutProps> = ({
  master,
  masterHeader,
  masterFooter,
  detail,
  masterWidthClass = 'lg:w-[296px]',
  className = '',
}) => {
  const [mobileListOpen, setMobileListOpen] = useState(true);

  return (
    <div
      className={`flex flex-col lg:flex-row rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-2xs lg:min-h-[600px] lg:h-[calc(100dvh-11.5rem)] ${className}`}
    >
      <aside
        className={`w-full ${masterWidthClass} shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30 flex flex-col`}
      >
        <div className="lg:hidden px-3 py-2 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2 bg-white/80 dark:bg-slate-900/80">
          <span className="text-[12px] font-semibold text-slate-600 dark:text-slate-300">
            列表目录
          </span>
          <button
            type="button"
            onClick={() => setMobileListOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <span>{mobileListOpen ? '收起列表' : '展开列表'}</span>
            {mobileListOpen ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        <div
          className={`${
            mobileListOpen ? 'flex' : 'hidden lg:flex'
          } flex-col max-h-[260px] lg:max-h-none lg:flex-1 lg:min-h-0`}
        >
          {masterHeader && (
            <div className="p-3 border-b border-slate-100 dark:border-slate-800/80 shrink-0">
              {masterHeader}
            </div>
          )}
          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">{master}</div>
          {masterFooter && (
            <div className="px-3 py-2 border-t border-slate-100 dark:border-slate-800/80 text-[12px] text-slate-500 shrink-0">
              {masterFooter}
            </div>
          )}
        </div>
      </aside>
      <section className="flex-1 min-w-0 min-h-0 overflow-y-auto bg-white dark:bg-slate-900">
        {detail}
      </section>
    </div>
  );
};
