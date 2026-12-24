export type AccentThemeId = 'radar' | 'cobalt' | 'amber' | 'violet' | 'graphite';

export interface AccentThemeMeta {
  id: AccentThemeId;
  name: string;
  description: string;
  swatch: string;
  swatchDark: string;
}

export const ACCENT_STORAGE_KEY = 'sd-accent';
export const DEFAULT_ACCENT_THEME: AccentThemeId = 'cobalt';

export const ACCENT_THEMES: AccentThemeMeta[] = [
  {
    id: 'radar',
    name: '雷达翡翠绿',
    description: 'SecDeck 默认战术雷达主色',
    swatch: '#047857',
    swatchDark: '#10b981',
  },
  {
    id: 'cobalt',
    name: '深海战术蓝',
    description: '经典冷静安全控制台蓝',
    swatch: '#0369a1',
    swatchDark: '#38bdf8',
  },
  {
    id: 'amber',
    name: '警戒琥珀金',
    description: '红队演练高辨识暖琥珀',
    swatch: '#b45309',
    swatchDark: '#f59e0b',
  },
  {
    id: 'violet',
    name: '量子暗紫',
    description: 'AI 多智能体编排极客紫',
    swatch: '#6d28d9',
    swatchDark: '#a78bfa',
  },
  {
    id: 'graphite',
    name: '极简石墨',
    description: '高对比黑白灰极客单色',
    swatch: '#1e293b',
    swatchDark: '#e2e8f0',
  },
];

const VALID_IDS = new Set<string>(ACCENT_THEMES.map((t) => t.id));

export function normalizeAccentTheme(value: string | null | undefined): AccentThemeId {
  return value && VALID_IDS.has(value) ? (value as AccentThemeId) : DEFAULT_ACCENT_THEME;
}

export function getSavedAccentTheme(): AccentThemeId {
  if (typeof window === 'undefined') return DEFAULT_ACCENT_THEME;
  try {
    return normalizeAccentTheme(window.localStorage.getItem(ACCENT_STORAGE_KEY));
  } catch {
    return DEFAULT_ACCENT_THEME;
  }
}

export function applyAccentTheme(themeId: AccentThemeId): void {
  const resolved = normalizeAccentTheme(themeId);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.accent = resolved;
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, resolved);
    } catch {
      // Ignore storage failures
    }
  }
}
