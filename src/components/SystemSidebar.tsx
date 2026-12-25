import React, { Suspense, useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import {
  Activity,
  Archive,
  Bug,
  Cpu,
  Database,
  FileText,
  Layers,
  Lock,
  PanelLeft,
  Settings,
  Sliders,
  Sparkles,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react';
import { BackendPermission, CurrentIdentity, hasPermission } from '../types/api';
import { PrimaryNavRoute } from '../types/sentinelforge';
import { PageContentSkeleton } from './ui/PageStates';

interface SystemSidebarProps {
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  identity?: CurrentIdentity | null;
}

interface SidebarGroup {
  title: string;
  items: {
    route: PrimaryNavRoute;
    label: string;
    icon: React.ReactNode;
    requiredPermission?: BackendPermission;
  }[];
}

const SYSTEM_MENU_GROUPS: SidebarGroup[] = [
  {
    title: 'AI 与能力编排',
    items: [
      {
        route: 'settings-providers',
        label: '模型服务商',
        icon: <Sliders className="w-4 h-4" />,
        requiredPermission: 'providers:manage',
      },
      {
        route: 'agents',
        label: 'Agent 配置',
        icon: <Cpu className="w-4 h-4" />,
      },
      {
        route: 'skills',
        label: '技能管理',
        icon: <Sparkles className="w-4 h-4" />,
      },
      {
        route: 'mcp',
        label: 'MCP 服务',
        icon: <Layers className="w-4 h-4" />,
      },
      {
        route: 'tools',
        label: 'Tool 基础工具',
        icon: <Wrench className="w-4 h-4" />,
      },
      {
        route: 'settings-runtime',
        label: '运行参数',
        icon: <Settings className="w-4 h-4" />,
        requiredPermission: 'platform:manage',
      },
      {
        route: 'settings-debug',
        label: '调试',
        icon: <Bug className="w-4 h-4" />,
      },
    ],
  },
  {
    title: '模板中心',
    items: [
      {
        route: 'report-templates',
        label: '报告模板',
        icon: <FileText className="w-4 h-4" />,
      },
      {
        route: 'settings-project-templates',
        label: '项目模板库',
        icon: <FileText className="w-4 h-4" />,
      },
    ],
  },
  {
    title: '系统治理',
    items: [
      {
        route: 'settings-permissions',
        label: '权限治理',
        icon: <UserCheck className="w-4 h-4" />,
        requiredPermission: 'members:manage',
      },
      {
        route: 'settings-usage',
        label: '模型用量',
        icon: <Activity className="w-4 h-4" />,
      },
      {
        route: 'settings-storage',
        label: '存储管理',
        icon: <Database className="w-4 h-4" />,
        requiredPermission: 'platform:manage',
      },
      {
        route: 'settings-archived-sessions',
        label: '已归档对话',
        icon: <Archive className="w-4 h-4" />,
      },
      {
        route: 'settings-audit',
        label: '系统审计日志',
        icon: <FileText className="w-4 h-4" />,
        requiredPermission: 'audit:read',
      },
    ],
  },
];

interface SystemSidebarDrawerProps extends SystemSidebarProps {
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export const SystemSidebar: React.FC<SystemSidebarDrawerProps> = ({
  activeRoute,
  onNavigate,
  identity,
  mobileOpen = false,
  onCloseMobile,
}) => {
  return (
    <aside
      className={`${
        mobileOpen
          ? 'fixed inset-y-0 left-0 top-16 z-50 flex w-[min(260px,85vw)] shadow-2xl md:static md:inset-auto md:top-auto md:z-auto md:w-[228px] md:shadow-none'
          : 'hidden md:flex md:w-[228px]'
      } shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex-col md:sticky md:top-16 md:h-[calc(100dvh-4rem)] md:max-h-[calc(100dvh-4rem)] overflow-y-auto transition-[width] duration-200 ease-out`}
    >
      <div className="md:hidden flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800/80 shrink-0">
        <span className="text-[14px] font-bold text-slate-900 dark:text-white">系统管理</span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="关闭系统管理菜单"
          className="h-9 w-9 shrink-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 flex items-center justify-center cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-3 space-y-5 flex-1 overflow-y-auto">
        {SYSTEM_MENU_GROUPS.map((group, idx) => (
          <div
            key={group.title}
            className={idx > 0 ? 'pt-3 border-t border-slate-100 dark:border-slate-800' : ''}
          >
            <div className="px-2.5 pb-2 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
              {group.title}
            </div>
            <div className="space-y-1">
              {group.items.map((item) => {
                const active = activeRoute === item.route;
                const restricted =
                  Boolean(item.requiredPermission && identity) &&
                  !hasPermission(identity, item.requiredPermission!);
                return (
                  <button
                    key={item.route}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      onNavigate(item.route);
                      onCloseMobile?.();
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-brand text-brand-fg shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span className={active ? 'text-white' : 'text-slate-400 dark:text-slate-500'}>
                        {item.icon}
                      </span>
                      <span className="truncate">{item.label}</span>
                    </span>
                    {restricted && (
                      <span title="需要更高管理权限">
                        <Lock
                          className={`w-3 h-3 shrink-0 ${
                            active ? 'text-sky-200' : 'text-slate-400'
                          }`}
                        />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
};

export const SystemLayout: React.FC<SystemSidebarProps> = ({
  activeRoute,
  onNavigate,
  identity,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [activeRoute]);

  const activeEntry = SYSTEM_MENU_GROUPS.flatMap((group) =>
    group.items.map((item) => ({ groupTitle: group.title, item })),
  ).find((entry) => entry.item.route === activeRoute);

  return (
    <div className="flex flex-col md:flex-row min-h-[calc(100dvh-4rem)] bg-[#f4f7fb] dark:bg-slate-950">
      {/* Mobile System Drawer Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 top-16 z-40 bg-slate-950/35 backdrop-blur-[1px] md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Mobile Compact Header Trigger */}
      <div className="md:hidden sticky top-16 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-3.5 h-12 flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="打开系统管理菜单"
          title="系统管理菜单"
          className="h-8.5 w-8.5 shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer"
        >
          <PanelLeft className="w-4 h-4" />
        </button>
        <div className="flex items-center gap-1.5 min-w-0 text-[13.5px]">
          {activeEntry && (
            <>
              <span className="text-slate-400 dark:text-slate-500 shrink-0">
                {activeEntry.groupTitle}
              </span>
              <span className="text-slate-300 dark:text-slate-600 shrink-0">/</span>
              <span className="font-semibold text-slate-900 dark:text-white truncate">
                {activeEntry.item.label}
              </span>
            </>
          )}
        </div>
      </div>

      <SystemSidebar
        activeRoute={activeRoute}
        onNavigate={onNavigate}
        identity={identity}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />
      <div className="flex-1 min-w-0 flex flex-col">
        <Suspense fallback={<PageContentSkeleton compact />}>
          <Outlet />
        </Suspense>
      </div>
    </div>
  );
};
