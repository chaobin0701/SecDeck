import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  BellRing,
  Check,
  CheckCircle2,
  Command,
  FolderKanban,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Palette,
  Search,
  Settings,
  ShieldAlert,
  Sun,
  X,
} from 'lucide-react';
import {
  BrowserNotificationStatus,
  getBrowserNotificationStatus,
  requestBrowserNotificationPermission,
  setBrowserNotificationSettings,
  subscribeBrowserNotificationSettings,
} from '../lib/browserNotifications';
import {
  ACCENT_THEMES,
  AccentThemeId,
  applyAccentTheme,
  getSavedAccentTheme,
} from '../lib/themes';
import { apiClient } from '../lib/api-client';
import { ApiApproval, CurrentIdentity, hasPermission } from '../types/api';
import { PrimaryNavRoute } from '../types/sentinelforge';

interface TopNavProps {
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  onNavigateSection?: (section: 'dashboard' | 'dialogue' | 'projects' | 'system') => void;
  onPrefetchRoute?: (route: PrimaryNavRoute) => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  activeTaskText: string;
  onOpenCommandPalette: () => void;
  identity: CurrentIdentity | null;
  approvals: ApiApproval[];
  onOpenSessionById?: (sessionId: string) => void;
  onLogout: () => Promise<void>;
}

function getInitials(name?: string, email?: string): string {
  const source = (name || email || 'SF').trim();
  if (/^[\u4e00-\u9fa5]/.test(source)) {
    return source.slice(0, 1);
  }
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export const TopNav: React.FC<TopNavProps> = ({
  activeRoute,
  onNavigate,
  onNavigateSection,
  onPrefetchRoute,
  darkMode,
  onToggleDarkMode,
  activeTaskText,
  onOpenCommandPalette,
  identity,
  approvals,
  onOpenSessionById,
  onLogout,
}) => {
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [stoppingImpersonation, setStoppingImpersonation] = useState(false);
  const [decidingApprovalId, setDecidingApprovalId] = useState<string | null>(null);
  const [decidedIds, setDecidedIds] = useState<Record<string, 'approved' | 'rejected'>>({});
  const [accentTheme, setAccentTheme] = useState<AccentThemeId>(() => getSavedAccentTheme());
  const [notifyStatus, setNotifyStatus] = useState<BrowserNotificationStatus>(() =>
    getBrowserNotificationStatus()
  );

  useEffect(() => {
    return subscribeBrowserNotificationSettings(setNotifyStatus);
  }, []);
  const notificationsRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handlePointerOrFocus = (e: Event) => {
      const target = e.target as Node;
      if (notificationsRef.current && !notificationsRef.current.contains(target)) {
        setNotificationsOpen(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(target)) {
        setUserMenuOpen(false);
      }
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(target)) {
        setMobileMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNotificationsOpen(false);
        setUserMenuOpen(false);
        setMobileMenuOpen(false);
      }
    };
    const handleBlur = () => {
      setNotificationsOpen(false);
      setUserMenuOpen(false);
      setMobileMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerOrFocus);
    document.addEventListener('focusin', handlePointerOrFocus);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleBlur);
    return () => {
      document.removeEventListener('mousedown', handlePointerOrFocus);
      document.removeEventListener('focusin', handlePointerOrFocus);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  const isSystemActive =
    activeRoute.startsWith('settings-') ||
    ['report-templates', 'tools', 'mcp', 'skills', 'agents'].includes(activeRoute);

  const navItems: {
    id: 'dashboard' | 'dialogue' | 'projects' | 'system';
    label: string;
    icon: React.ReactNode;
    active: boolean;
    target: PrimaryNavRoute;
  }[] = [
    {
      id: 'dashboard',
      label: '安全总览',
      icon: <LayoutDashboard className="w-[17px] h-[17px]" />,
      active: activeRoute === 'dashboard',
      target: 'dashboard',
    },
    {
      id: 'dialogue',
      label: '对话与运行',
      icon: <MessageSquare className="w-[17px] h-[17px]" />,
      active: activeRoute === 'dialogue',
      target: 'dialogue',
    },
    {
      id: 'projects',
      label: '项目管理',
      icon: <FolderKanban className="w-[17px] h-[17px]" />,
      active: activeRoute === 'projects',
      target: 'projects',
    },
    {
      id: 'system',
      label: '系统管理',
      icon: <Settings className="w-[17px] h-[17px]" />,
      active: isSystemActive,
      target: 'settings-providers',
    },
  ];

  const pendingApprovals = approvals.filter((a) => a.status === 'pending' && !decidedIds[a.id]);
  const canDecideApprovals = hasPermission(identity, 'approvals:decide');
  const initials = getInitials(identity?.user.name, identity?.user.email);

  const handleQuickApprovalDecision = async (
    approvalId: string,
    decision: 'approve' | 'reject'
  ) => {
    if (decidingApprovalId) return;
    setDecidingApprovalId(approvalId);
    // Optimistically mark decided immediately so the user gets 0ms feedback; roll back on error.
    setDecidedIds((prev) => ({
      ...prev,
      [approvalId]: decision === 'approve' ? 'approved' : 'rejected',
    }));
    try {
      await apiClient.post(`/api/v1/approvals/${encodeURIComponent(approvalId)}/decision`, {
        decision,
        reason: decision === 'approve' ? '管理员在通知面板快捷批准' : '管理员在通知面板快捷拒绝',
      });
    } catch {
      setDecidedIds((prev) => {
        const next = { ...prev };
        delete next[approvalId];
        return next;
      });
    } finally {
      setDecidingApprovalId(null);
    }
  };

  const handleLogoutClick = async () => {
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
      setUserMenuOpen(false);
    }
  };

  const isImpersonating = Boolean(identity?.impersonation?.active);

  const handleStopImpersonation = async () => {
    if (stoppingImpersonation) return;
    setStoppingImpersonation(true);
    try {
      await apiClient.post('/api/v1/auth/stop-impersonate');
      window.location.assign('/settings/permissions');
    } catch {
      setStoppingImpersonation(false);
    }
  };

  return (
    <>
      {isImpersonating && identity?.impersonation && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-0 left-0 right-0 h-10 z-[60] bg-amber-500 dark:bg-amber-600 text-slate-950 dark:text-white px-4 flex items-center justify-center gap-3 text-[12.5px] font-semibold shadow-sm"
        >
          <span className="truncate">
            正在模拟「{identity.user.name}」的视角
            <span className="hidden sm:inline opacity-80 font-normal ml-1.5">
              （发起管理员：{identity.impersonation.actorName} · 模拟期间禁止修改密码/MFA/API Key）
            </span>
          </span>
          <button
            type="button"
            disabled={stoppingImpersonation}
            onClick={() => void handleStopImpersonation()}
            className="shrink-0 h-6.5 px-2.5 rounded-md bg-slate-950/90 hover:bg-slate-950 text-white text-[11.5px] font-semibold disabled:opacity-60 transition-colors cursor-pointer"
          >
            {stoppingImpersonation ? '正在退出...' : '退出模拟并回到管理员'}
          </button>
        </div>
      )}
      <header
        className={`fixed left-0 right-0 h-16 z-50 bg-[#f5f6f8] dark:bg-slate-950 transition-colors ${
          isImpersonating ? 'top-10' : 'top-0'
        }`}
      >
      <div className="h-full w-full flex items-center justify-between gap-2 sm:gap-3 pr-3 sm:pr-6">
        {/* Zone 1: Brand (centered in 300px sidebar column on desktop) + Primary Nav */}
        <div className="flex items-center min-w-0">
          <div className="md:w-[300px] shrink-0 px-3 sm:px-3.5 flex items-center md:justify-center">
            <button
              type="button"
              onClick={() => {
                onNavigate('dashboard');
                setNotificationsOpen(false);
                setUserMenuOpen(false);
              }}
              className="flex items-center gap-2.5 group whitespace-nowrap shrink-0 cursor-pointer"
            >
              <img
                src="/assets/secdeck/secdeck-shield-blue-fade.png?v=4"
                alt="SecDeck"
                className="h-9 w-9 object-contain drop-shadow-xs transition-transform group-hover:scale-105"
              />
              <span className="font-display text-[20px] font-extrabold tracking-tight leading-none text-slate-900 dark:text-white">
                Sec<span className="text-brand-text dark:text-sky-400">Deck</span>
              </span>
            </button>
          </div>

          <nav aria-label="主导航" className="hidden md:flex items-center gap-1.5">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={item.active ? 'page' : undefined}
                onMouseEnter={() => onPrefetchRoute?.(item.target)}
                onFocus={() => onPrefetchRoute?.(item.target)}
                onClick={() => {
                  if (onNavigateSection) {
                    onNavigateSection(item.id);
                  } else {
                    onNavigate(item.target);
                  }
                  setNotificationsOpen(false);
                  setUserMenuOpen(false);
                }}
                className={`px-3.5 py-2 rounded-xl text-[14px] whitespace-nowrap shrink-0 flex items-center gap-2 transition-all cursor-pointer ${
                  item.active
                    ? 'bg-brand text-brand-fg font-semibold shadow-sm ring-1 ring-brand/20'
                    : 'font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-white/85 dark:hover:bg-slate-800/90 hover:shadow-2xs'
                }`}
              >
                <span className={item.active ? 'text-brand-fg' : 'text-slate-500 dark:text-slate-400'}>
                  {item.icon}
                </span>
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        {/* Zone 2: Right Utility Controls (flush right-aligned) */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 ml-auto">
          {/* Mobile Navigation Menu Trigger */}
          <div className="relative md:hidden" ref={mobileMenuRef}>
            <button
              type="button"
              aria-expanded={mobileMenuOpen}
              aria-label={mobileMenuOpen ? '关闭主导航菜单' : '打开主导航菜单'}
              onClick={() => {
                setMobileMenuOpen((prev) => !prev);
                setNotificationsOpen(false);
                setUserMenuOpen(false);
              }}
              className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {mobileMenuOpen ? <X className="w-4.5 h-4.5" /> : <Menu className="w-4.5 h-4.5" />}
            </button>
            {mobileMenuOpen && (
              <div className="fixed right-3 top-[4.25rem] w-[min(16rem,calc(100vw-1.5rem))] bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-2 z-50 space-y-1">
                {navItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={item.active ? 'page' : undefined}
                    onClick={() => {
                      if (onNavigateSection) {
                        onNavigateSection(item.id);
                      } else {
                        onNavigate(item.target);
                      }
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full px-3 py-2 rounded-lg text-[13px] font-medium flex items-center gap-2.5 transition-colors cursor-pointer ${
                      item.active
                        ? 'bg-brand text-brand-fg shadow-xs'
                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className={item.active ? 'text-white' : 'text-slate-400 dark:text-slate-500'}>
                      {item.icon}
                    </span>
                    <span>{item.label}</span>
                  </button>
                ))}
                <div className="pt-1.5 mt-1.5 border-t border-slate-100 dark:border-slate-800 space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      onOpenCommandPalette();
                      setMobileMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 rounded-lg text-[12.5px] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Search className="w-3.5 h-3.5 text-slate-400" />
                      <span>快速搜索</span>
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">⌘K</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onNavigate('dialogue');
                      setMobileMenuOpen(false);
                    }}
                    className="w-full px-3 py-1.5 rounded-lg text-[11.5px] text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
                  >
                    <span className="w-2 h-2 rounded-full bg-brand shrink-0" />
                    <span className="truncate">{activeTaskText}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('dialogue')}
            className="hidden xl:flex items-center gap-2 px-3 py-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span className="w-2 h-2 rounded-full bg-brand shrink-0" />
            <span>{activeTaskText}</span>
          </button>

          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="hidden md:flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 text-[12px] transition-colors border border-slate-200/70 dark:border-slate-700 cursor-pointer whitespace-nowrap"
          >
            <Search className="w-3.5 h-3.5" />
            <span>搜索</span>
            <kbd className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 text-[10px] font-mono text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
              <Command className="w-2.5 h-2.5" />K
            </kbd>
          </button>

          <button
            type="button"
            onClick={onToggleDarkMode}
            title={darkMode ? '切换至浅色模式' : '切换至深色模式'}
            className="w-9 h-9 md:w-8 md:h-8 rounded-lg flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {/* Approvals Notifications Bell */}
          <div className="relative" ref={notificationsRef}>
            <button
              type="button"
              onClick={() => {
                setNotificationsOpen((prev) => !prev);
                setUserMenuOpen(false);
              }}
              title="安全告警与审批通知"
              className="w-9 h-9 md:w-8 md:h-8 rounded-lg relative flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              {pendingApprovals.length > 0 && (
                <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-rose-500" />
              )}
            </button>
            {notificationsOpen && (
              <div className="fixed sm:absolute right-3 sm:right-0 top-[4.25rem] sm:top-full sm:mt-2 w-[min(20rem,calc(100vw-1.5rem))] bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-3 z-50 space-y-2.5">
                <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                  <span className="text-[13px] font-bold text-slate-900 dark:text-white">
                    审批与安全通知
                  </span>
                  <span className="text-[11px] font-mono text-sky-600 dark:text-sky-400">
                    {pendingApprovals.length} 项待处理
                  </span>
                </div>

                {/* Browser Notification Controls */}
                <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {notifyStatus.enabled ? (
                        <BellRing className="w-3.5 h-3.5 text-brand-text dark:text-sky-400 shrink-0" />
                      ) : (
                        <BellOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      <span className="text-[12px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                        浏览器桌面通知
                      </span>
                    </div>

                    {notifyStatus.supported && notifyStatus.permission === 'denied' ? (
                      <span className="text-[11px] font-medium text-rose-600 dark:text-rose-400 shrink-0">
                        已被拦截
                      </span>
                    ) : notifyStatus.supported && notifyStatus.permission === 'default' ? (
                      <button
                        type="button"
                        onClick={() => void requestBrowserNotificationPermission().then(setNotifyStatus)}
                        className="px-2 py-1 rounded-md bg-brand hover:bg-brand-hover text-brand-fg text-[11px] font-semibold transition-colors cursor-pointer shrink-0"
                      >
                        开启通知
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setNotifyStatus(
                            setBrowserNotificationSettings({ enabled: !notifyStatus.enabled })
                          )
                        }
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer shrink-0 ${
                          notifyStatus.enabled
                            ? 'bg-sky-50 border-sky-200 text-brand-text dark:bg-sky-950/60 dark:border-sky-800 dark:text-sky-300'
                            : 'bg-white border-slate-200 text-slate-500 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-400'
                        }`}
                      >
                        {notifyStatus.enabled ? '已开启' : '已关闭'}
                      </button>
                    )}
                  </div>

                  {notifyStatus.supported && notifyStatus.permission === 'denied' ? (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                      请在浏览器地址栏左侧站点权限中允许「通知」后再开启。
                    </p>
                  ) : (
                    <label className="flex items-center justify-between gap-2 text-[11.5px] text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                      <span>仅后台 / 切走页面时提醒</span>
                      <input
                        type="checkbox"
                        checked={notifyStatus.backgroundOnly}
                        onChange={(e) =>
                          setNotifyStatus(
                            setBrowserNotificationSettings({ backgroundOnly: e.target.checked })
                          )
                        }
                        className="h-3.5 w-3.5 rounded accent-brand cursor-pointer"
                      />
                    </label>
                  )}

                  {(!notifyStatus.supported || !notifyStatus.secureContext) && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 leading-snug">
                      当前为非 HTTPS 环境，若系统弹窗受限将自动使用标签页标题闪烁与站内提醒。
                    </p>
                  )}
                </div>

                {pendingApprovals.length === 0 ? (
                  <div className="py-5 text-center space-y-1.5">
                    <CheckCircle2 className="w-6 h-6 text-emerald-500 mx-auto" />
                    <div className="text-[12px] font-medium text-slate-600 dark:text-slate-300">
                      暂无待审批事项
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {pendingApprovals.map((ap) => {
                      const isOtherRequester =
                        Boolean(ap.requesterId) && ap.requesterId !== identity?.user.id;
                      return (
                        <div
                          key={ap.id}
                          className="w-full text-left p-2.5 rounded-lg bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/70 dark:border-rose-800/40 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-1.5 text-[12px] font-semibold text-rose-700 dark:text-rose-300">
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">{ap.toolName} 等待审批</span>
                            </span>
                            {isOtherRequester && ap.requesterName && (
                              <span className="shrink-0 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 text-[10px] font-semibold">
                                {ap.requesterName}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                            {ap.projectName ? `[${ap.projectName}] ` : ''}
                            {ap.sessionTitle || `会话 ${ap.sessionId.slice(0, 8)}`} · 需{' '}
                            {ap.requiredSignatures} 次签名
                          </p>
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            {!isOtherRequester ? (
                              <button
                                type="button"
                                onClick={() => {
                                  if (onOpenSessionById && ap.sessionId) {
                                    onOpenSessionById(ap.sessionId);
                                  } else {
                                    onNavigate('dialogue');
                                  }
                                  setNotificationsOpen(false);
                                }}
                                className="text-[11px] font-semibold text-brand-text dark:text-sky-400 hover:underline cursor-pointer"
                              >
                                前往会话处理 →
                              </button>
                            ) : (
                              <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                                他人会话 · 可直接审批
                              </span>
                            )}
                            {canDecideApprovals && (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={decidingApprovalId === ap.id}
                                  onClick={() => void handleQuickApprovalDecision(ap.id, 'reject')}
                                  className="h-6 px-2 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                                >
                                  拒绝
                                </button>
                                <button
                                  type="button"
                                  disabled={decidingApprovalId === ap.id}
                                  onClick={() => void handleQuickApprovalDecision(ap.id, 'approve')}
                                  className="h-6 px-2 rounded bg-brand hover:bg-brand-hover text-[11px] font-semibold text-brand-fg disabled:opacity-50 cursor-pointer"
                                >
                                  批准
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Current User Profile Menu */}
          <div className="relative" ref={userMenuRef}>
            <button
              type="button"
              onClick={() => {
                setUserMenuOpen((prev) => !prev);
                setNotificationsOpen(false);
              }}
              className="flex items-center gap-2 pl-2 border-l border-slate-200 dark:border-slate-700 cursor-pointer"
              title={
                identity
                  ? `${identity.user.name} (${identity.user.email})`
                  : '当前账户'
              }
            >
              <div className="w-7 h-7 rounded-full bg-brand text-brand-fg font-semibold text-[11px] flex items-center justify-center shadow-xs">
                {initials}
              </div>
              <span className="hidden xl:inline text-[12px] font-semibold text-slate-700 dark:text-slate-200 max-w-[120px] truncate">
                {identity?.user.name || identity?.user.email || '已登录'}
              </span>
            </button>

            {userMenuOpen && (
              <div className="fixed sm:absolute right-3 sm:right-0 top-[4.25rem] sm:top-full sm:mt-2 w-[min(18rem,calc(100vw-1.5rem))] bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-xl p-3 z-50 space-y-2.5">
                <div className="pb-2.5 border-b border-slate-100 dark:border-slate-800 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-bold text-slate-900 dark:text-white truncate">
                      {identity?.user.name || '未知用户'}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-brand-soft text-brand-text text-[10px] font-mono font-semibold shrink-0">
                      {identity?.user.roleId || 'member'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {identity?.user.email}
                  </div>
                  {identity?.workspace?.name && (
                    <div className="text-[11px] text-slate-400">
                      工作空间: {identity.workspace.name}
                    </div>
                  )}
                </div>

                {/* Theme Accent Swatch Picker */}
                <div className="pb-2.5 border-b border-slate-100 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Palette className="w-3.5 h-3.5 text-brand-text" />
                      <span>主题色系</span>
                    </span>
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      {ACCENT_THEMES.find((t) => t.id === accentTheme)?.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {ACCENT_THEMES.map((t) => {
                      const active = t.id === accentTheme;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          title={`${t.name} · ${t.description}`}
                          aria-label={`切换主题色系：${t.name}`}
                          aria-pressed={active}
                          onClick={() => {
                            setAccentTheme(t.id);
                            applyAccentTheme(t.id);
                          }}
                          style={{ backgroundColor: darkMode ? t.swatchDark : t.swatch }}
                          className={`w-6 h-6 rounded-full flex items-center justify-center transition-transform cursor-pointer ${
                            active
                              ? 'ring-2 ring-offset-2 ring-offset-white dark:ring-offset-slate-900 ring-slate-900 dark:ring-white scale-110'
                              : 'opacity-80 hover:opacity-100 hover:scale-105'
                          }`}
                        >
                          {active && (
                            <Check
                              className={`w-3.5 h-3.5 ${
                                darkMode && (t.id === 'graphite' || t.id === 'amber' || t.id === 'radar')
                                  ? 'text-slate-950'
                                  : 'text-white'
                              }`}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onNavigate('settings-permissions');
                    setUserMenuOpen(false);
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-[12px] text-slate-700 dark:text-slate-200 flex items-center gap-2 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5 text-slate-400" />
                  <span>权限与系统治理</span>
                </button>

                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={handleLogoutClick}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[12px] font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{loggingOut ? '正在退出...' : '退出登录'}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
    </>
  );
};
