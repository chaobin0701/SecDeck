import React from 'react';

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
}

interface PageShellProps {
  children: React.ReactNode;
  size?: 'default' | 'wide';
  className?: string;
  innerClassName?: string;
  refreshing?: boolean;
}

const PAGE_WIDTH_MAP = {
  default: 'max-w-[1440px]',
  wide: 'max-w-[1600px]',
} as const;

export const RefreshingBar: React.FC<{ active?: boolean }> = ({ active }) => {
  if (!active) return null;
  return (
    <div
      aria-hidden="true"
      className="fixed top-16 left-0 right-0 z-40 h-[2px] overflow-hidden bg-sky-100/70 dark:bg-sky-950/60 pointer-events-none"
    >
      <div className="h-full w-1/3 bg-brand dark:bg-sky-400 sf-progress-bar" />
    </div>
  );
};

export const PageShell: React.FC<PageShellProps> = ({
  children,
  size = 'default',
  className = '',
  innerClassName = '',
  refreshing = false,
}) => {
  return (
    <div className={`min-h-[calc(100dvh-4rem)] bg-[#f4f7fb] dark:bg-slate-950 ${className}`}>
      <RefreshingBar active={refreshing} />
      <main
        className={`${PAGE_WIDTH_MAP[size]} mx-auto w-full px-3.5 sm:px-6 py-4 sm:py-6 space-y-4 sm:space-y-5 ${innerClassName}`}
      >
        {children}
      </main>
    </div>
  );
};

interface SystemPageContainerProps {
  children: React.ReactNode;
  size?: 'default' | 'narrow';
  className?: string;
  refreshing?: boolean;
}

const SYSTEM_WIDTH_MAP = {
  default: 'max-w-[1600px]',
  narrow: 'max-w-[1360px]',
} as const;

export const SystemPageContainer: React.FC<SystemPageContainerProps> = ({
  children,
  size = 'default',
  className = '',
  refreshing = false,
}) => {
  return (
    <>
      <RefreshingBar active={refreshing} />
      <main className="flex-1 min-w-0 px-3.5 sm:px-8 lg:px-10 py-4 sm:py-6">
        <div className={`${SYSTEM_WIDTH_MAP[size]} w-full space-y-5 ${className}`}>
          {children}
        </div>
      </main>
    </>
  );
};

interface PageHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  breadcrumb?: BreadcrumbItem[];
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  subtitle,
  breadcrumb,
  badge,
  actions,
  className = '',
}) => {
  return (
    <div
      className={`flex flex-col lg:flex-row lg:items-center justify-between gap-3.5 ${className}`}
    >
      <div className="min-w-0 space-y-1">
        {breadcrumb && breadcrumb.length > 0 && (
          <nav
            aria-label="页面路径"
            className="flex flex-wrap items-center gap-1.5 text-[12px] text-slate-500 dark:text-slate-400"
          >
            {breadcrumb.map((item, index) => {
              const isLast = index === breadcrumb.length - 1;
              return (
                <React.Fragment key={`${item.label}-${index}`}>
                  {index > 0 && (
                    <span className="text-slate-300 dark:text-slate-600 select-none">/</span>
                  )}
                  {item.onClick && !isLast ? (
                    <button
                      type="button"
                      onClick={item.onClick}
                      className="hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                    >
                      {item.label}
                    </button>
                  ) : (
                    <span
                      className={
                        isLast
                          ? 'text-brand-text dark:text-sky-400 font-medium'
                          : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      {item.label}
                    </span>
                  )}
                </React.Fragment>
              );
            })}
          </nav>
        )}
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-display text-[20px] sm:text-[22px] font-bold tracking-tight text-slate-900 dark:text-white">
            {title}
          </h1>
          {badge}
        </div>
        {subtitle && (
          <div className="text-[12.5px] text-slate-500 dark:text-slate-400">{subtitle}</div>
        )}
      </div>

      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>
      )}
    </div>
  );
};
