import React from 'react';
import { HelpCircle, Loader2 } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-brand hover:bg-brand-hover text-brand-fg shadow-xs border border-transparent',
  secondary:
    'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700',
  ghost:
    'bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 border border-transparent',
  danger:
    'bg-rose-600 hover:bg-rose-700 text-white shadow-xs border border-transparent',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-8 px-2.5 text-[12px]',
  md: 'h-9 px-3.5 text-[12.5px]',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'secondary',
      size = 'md',
      loading = false,
      disabled,
      className = '',
      type = 'button',
      children,
      ...rest
    },
    ref
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
        {...rest}
      >
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />}
        {children}
      </button>
    );
  }
);
Button.displayName = 'Button';

export const inputBaseClassName =
  'h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-brand dark:focus:border-sky-500 transition-colors';

export const selectBaseClassName =
  'h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 focus:outline-none focus:border-brand dark:focus:border-sky-500 transition-colors';

export type DataScopeTone = 'workspace' | 'me' | 'filtered';

export interface ScopeBadgeProps {
  scope: DataScopeTone;
  label?: string;
  title?: string;
  className?: string;
}

const SCOPE_BADGE_STYLES: Record<DataScopeTone, { defaultLabel: string; classes: string }> = {
  workspace: {
    defaultLabel: '全工作空间',
    classes:
      'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 border-sky-200/80 dark:border-sky-800/80',
  },
  me: {
    defaultLabel: '仅个人',
    classes:
      'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  },
  filtered: {
    defaultLabel: '已筛选',
    classes:
      'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200/80 dark:border-amber-800/80',
  },
};

export const ScopeBadge: React.FC<ScopeBadgeProps> = ({
  scope,
  label,
  title,
  className = '',
}) => {
  const meta = SCOPE_BADGE_STYLES[scope];
  return (
    <span
      title={title}
      className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-semibold whitespace-nowrap ${meta.classes} ${className}`}
    >
      {label ?? meta.defaultLabel}
    </span>
  );
};

export interface InfoTooltipProps {
  content: React.ReactNode;
  side?: 'top' | 'bottom';
  align?: 'left' | 'center' | 'right';
  className?: string;
  children?: React.ReactNode;
}

export const InfoTooltip: React.FC<InfoTooltipProps> = ({
  content,
  side = 'top',
  align = 'center',
  className = '',
  children,
}) => {
  const sidePos = side === 'top' ? 'bottom-full mb-2' : 'top-full mt-2';
  const alignPos =
    align === 'left'
      ? 'left-0'
      : align === 'right'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2';

  return (
    <span
      tabIndex={0}
      role="note"
      onClick={(e) => e.stopPropagation()}
      className={`group/tip relative inline-flex items-center align-middle text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 focus:outline-none cursor-help ${className}`}
    >
      {children ?? <HelpCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
      <span
        className={`pointer-events-none invisible opacity-0 group-hover/tip:visible group-hover/tip:opacity-100 group-focus-within/tip:visible group-focus-within/tip:opacity-100 transition-opacity duration-150 absolute z-50 ${sidePos} ${alignPos} w-max max-w-[260px] rounded-lg bg-slate-900 dark:bg-slate-800 text-white dark:text-slate-100 border border-slate-700/80 px-2.5 py-1.5 text-[11.5px] font-normal leading-relaxed shadow-lg whitespace-normal text-left`}
      >
        {content}
      </span>
    </span>
  );
};
