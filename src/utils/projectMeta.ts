import {
  FactCategory,
  FactConfidence,
  FactEdgeType,
  FactExplorationState,
  FactGraphLayer,
  FactStatus,
  VulnerabilitySeverity,
  VulnerabilityStatus,
} from '../types/sentinelforge';

export const FACT_CATEGORY_META: Record<
  FactCategory,
  {
    label: string;
    shortTag: string;
    badgeClass: string;
    nodeAccent: string;
  }
> = {
  target: {
    label: '目标资产 (target)',
    shortTag: 'target',
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 border-sky-200 dark:border-sky-800',
    nodeAccent: 'border-l-4 border-l-sky-600',
  },
  infra: {
    label: '基础设施 (infra)',
    shortTag: 'infra',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
    nodeAccent: 'border-l-4 border-l-emerald-600',
  },
  auth: {
    label: '认证鉴权 (auth)',
    shortTag: 'auth',
    badgeClass:
      'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
    nodeAccent: 'border-l-4 border-l-indigo-600',
  },
  business: {
    label: '业务逻辑 (business)',
    shortTag: 'business',
    badgeClass:
      'bg-cyan-50 dark:bg-cyan-950/60 text-cyan-700 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800',
    nodeAccent: 'border-l-4 border-l-cyan-600',
  },
  finding: {
    label: '安全发现 (finding)',
    shortTag: 'finding',
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    nodeAccent: 'border-l-4 border-l-amber-500',
  },
  chain: {
    label: '利用链路 (chain)',
    shortTag: 'chain',
    badgeClass:
      'bg-orange-50 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800',
    nodeAccent: 'border-l-4 border-l-orange-500',
  },
  exploit: {
    label: '利用方式 (exploit)',
    shortTag: 'exploit',
    badgeClass:
      'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
    nodeAccent: 'border-l-4 border-l-rose-600',
  },
  poc: {
    label: '验证样本 (poc)',
    shortTag: 'poc',
    badgeClass:
      'bg-violet-50 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800',
    nodeAccent: 'border-l-4 border-l-violet-600',
  },
  note: {
    label: '评估备注 (note)',
    shortTag: 'note',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
    nodeAccent: 'border-l-4 border-l-slate-400',
  },
};

export const FACT_CONFIDENCE_META: Record<
  FactConfidence,
  { label: string; badgeClass: string }
> = {
  confirmed: {
    label: '已确认',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  tentative: {
    label: '待确认',
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800 border-dashed',
  },
};

export const FACT_STATUS_META: Record<
  FactStatus,
  { label: string; badgeClass: string }
> = {
  active: {
    label: '有效',
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/50 text-brand-text dark:text-sky-300 border-sky-200 dark:border-sky-800',
  },
  deprecated: {
    label: '已废弃',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-300 dark:border-slate-700',
  },
};

export const FACT_GRAPH_LAYER_META: Record<
  FactGraphLayer,
  { label: string; shortLabel: string; badgeClass: string }
> = {
  asset: {
    label: '资产图谱',
    shortLabel: '资产',
    badgeClass:
      'bg-cyan-50 dark:bg-cyan-950/50 text-cyan-700 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800',
  },
  exploration: {
    label: '探索图谱',
    shortLabel: '探索',
    badgeClass:
      'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
  },
};

export const FACT_EXPLORATION_STATE_META: Record<
  FactExplorationState,
  { label: string; badgeClass: string }
> = {
  unexplored: {
    label: '待探索',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  },
  testing: {
    label: '探索中',
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  },
  confirmed: {
    label: '已验证',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  ruled_out: {
    label: '已排除',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border-slate-200 dark:border-slate-700 line-through',
  },
  blocked: {
    label: '受阻',
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  },
};

export const FACT_EDGE_TYPE_META: Record<
  FactEdgeType,
  { label: string; shortLabel: string; strokeColor: string }
> = {
  discovered_on: {
    label: 'discovered_on · 发现于',
    shortLabel: '发现于',
    strokeColor: '#0284c7',
  },
  depends_on: {
    label: 'depends_on · 依赖',
    shortLabel: '依赖',
    strokeColor: '#6366f1',
  },
  supports: {
    label: 'supports · 支持结论',
    shortLabel: '支持',
    strokeColor: '#059669',
  },
  leads_to: {
    label: 'leads_to · 引向后续发现',
    shortLabel: '引向',
    strokeColor: '#d97706',
  },
  verifies: {
    label: 'verifies · 验证',
    shortLabel: '验证',
    strokeColor: '#7c3aed',
  },
  contradicts: {
    label: 'contradicts · 与结论冲突',
    shortLabel: '冲突',
    strokeColor: '#dc2626',
  },
  spawns: {
    label: 'spawns · 派生探索',
    shortLabel: '派生',
    strokeColor: '#0ea5e9',
  },
  derived_from: {
    label: 'derived_from · 源自',
    shortLabel: '源自',
    strokeColor: '#6366f1',
  },
  yields: {
    label: 'yields · 产出发现',
    shortLabel: '产出',
    strokeColor: '#10b981',
  },
  proves: {
    label: 'proves · 因果证明',
    shortLabel: '证明',
    strokeColor: '#e11d48',
  },
  covers: {
    label: 'covers · 摘要折叠覆盖',
    shortLabel: '折叠',
    strokeColor: '#9333ea',
  },
};

export const VULN_SEVERITY_META: Record<
  VulnerabilitySeverity,
  { label: string; shortLabel: string; badgeClass: string; borderColor: string }
> = {
  critical: {
    label: '严重',
    shortLabel: '严重',
    badgeClass:
      'bg-rose-600 text-white border-rose-700',
    borderColor: '#e11d48',
  },
  high: {
    label: '高危',
    shortLabel: '高危',
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-800',
    borderColor: '#d97706',
  },
  medium: {
    label: '中危',
    shortLabel: '中危',
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
    borderColor: '#0284c7',
  },
  low: {
    label: '低危',
    shortLabel: '低危',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700',
    borderColor: '#64748b',
  },
  info: {
    label: '信息',
    shortLabel: '信息',
    badgeClass:
      'bg-slate-50 dark:bg-slate-800/70 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700',
    borderColor: '#94a3b8',
  },
};

export const VULN_STATUS_META: Record<
  VulnerabilityStatus,
  { label: string; badgeClass: string }
> = {
  open: {
    label: '待处理',
    badgeClass:
      'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
  },
  pending: {
    label: '待研判',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  },
  in_progress: {
    label: '验证中',
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  },
  confirmed: {
    label: '已确认',
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  },
  resolved: {
    label: '已解决',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  fixed: {
    label: '已修复',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  ignored: {
    label: '已忽略',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700',
  },
  duplicate: {
    label: '重复',
    badgeClass:
      'bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800',
  },
  risk_accepted: {
    label: '风险接受',
    badgeClass:
      'bg-orange-50 dark:bg-orange-950/50 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800',
  },
  false_positive: {
    label: '误报',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-300 dark:border-slate-700 line-through',
  },
};
