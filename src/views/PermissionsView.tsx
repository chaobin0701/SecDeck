import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  UserCheck,
  UserPlus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { ListRowsSkeleton, Skeleton } from '../components/ui/PageStates';
import { ApiError, apiClient } from '../lib/api-client';
import { copyToClipboard } from '../lib/clipboard';
import {
  ALL_BACKEND_PERMISSIONS,
  ApiMember,
  ApiRole,
  BackendPermission,
  CurrentIdentity,
  PERMISSION_LABELS,
  formatRelativeTime,
  hasPermission,
} from '../types/api';
import { PrimaryNavRoute, ToastMessage } from '../types/sentinelforge';

interface PermissionsViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

function unwrapList<T>(res: { data?: T[] } | T[] | null | undefined): T[] {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (Array.isArray(res.data)) return res.data;
  return [];
}

function getInitialChar(name: string, email: string): string {
  const src = (name || email || 'U').trim();
  return src.slice(0, 1).toUpperCase();
}

function getRoleBadgeClass(roleId: string): string {
  const lower = roleId.toLowerCase();
  if (lower.includes('admin')) {
    return 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300';
  }
  if (lower.includes('red') || lower.includes('lead')) {
    return 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300';
  }
  if (lower.includes('auditor') || lower.includes('viewer')) {
    return 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300';
  }
  return 'bg-sky-50 dark:bg-sky-950/60 border-sky-200 dark:border-sky-800 text-brand-text dark:text-sky-300';
}

export const PermissionsView: React.FC<PermissionsViewProps> = ({
  identity,
  activeRoute,
  onNavigate,
  onToast,
}) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const canManage = hasPermission(identity, 'members:manage');

  const activeTab: 'members' | 'roles' =
    searchParams.get('tab') === 'roles' ? 'roles' : 'members';
  const searchQuery = searchParams.get('q') || '';
  const roleFilter = searchParams.get('role') || 'ALL';
  const setActiveTab = (value: 'members' | 'roles') => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value === 'members') next.delete('tab');
        else next.set('tab', value);
        return next;
      },
      { replace: true }
    );
  };
  const setSearchQuery = (value: string) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set('q', value);
        else next.delete('q');
        return next;
      },
      { replace: true }
    );
  };
  const setRoleFilter = (value: string) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value && value !== 'ALL') next.set('role', value);
        else next.delete('role');
        return next;
      },
      { replace: true }
    );
  };
  const [members, setMembers] = useState<ApiMember[]>([]);
  const [roles, setRoles] = useState<ApiRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);

  // Add / Edit Member Modal
  const [memberModal, setMemberModal] = useState<{
    mode: 'create' | 'edit';
    id?: string;
    name: string;
    email: string;
    password: string;
    roleId: string;
    banned: boolean;
  } | null>(null);
  const [modalShowPassword, setModalShowPassword] = useState(false);
  const [submittingMember, setSubmittingMember] = useState(false);

  // Reset Password Modal
  const [resetPwdModal, setResetPwdModal] = useState<{
    member: ApiMember;
    password: string;
    generatedPassword?: string | null;
  } | null>(null);
  const [showResetPwd, setShowResetPwd] = useState(false);
  const [resettingPwd, setResettingPwd] = useState(false);
  const [copiedTempPwd, setCopiedTempPwd] = useState(false);
  const [impersonatingId, setImpersonatingId] = useState<string | null>(null);
  const [actionMenu, setActionMenu] = useState<{
    member: ApiMember;
    top: number;
    right: number;
    openUp: boolean;
  } | null>(null);

  useEffect(() => {
    if (!actionMenu) return;
    const close = () => setActionMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [actionMenu]);

  // Create / Edit Role Modal
  const [roleModal, setRoleModal] = useState<{
    mode: 'create' | 'edit';
    id?: string;
    name: string;
    description: string;
    permissions: BackendPermission[];
    requiresDualSign: boolean;
  } | null>(null);
  const [submittingRole, setSubmittingRole] = useState(false);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [mRes, rRes] = await Promise.all([
        apiClient.get<{ data: ApiMember[] } | ApiMember[]>('/api/v1/members'),
        apiClient.get<{ data: ApiRole[] } | ApiRole[]>('/api/v1/roles'),
      ]);
      setMembers(unwrapList(mRes));
      setRoles(unwrapList(rRes));
      setForbidden(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setForbidden(true);
      } else {
        onToast({
          title: '加载成员与角色失败',
          message: err instanceof ApiError ? err.message : '请检查网络与接口状态',
          variant: 'error',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const roleMap = useMemo(() => {
    const map: Record<string, ApiRole> = {};
    roles.forEach((r) => {
      map[r.id] = r;
    });
    return map;
  }, [roles]);

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      const matchesQ =
        !q ||
        m.name.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q);
      const matchesRole = roleFilter === 'ALL' || m.roleId === roleFilter;
      return matchesQ && matchesRole;
    });
  }, [members, searchQuery, roleFilter]);

  const openCreateMemberModal = () => {
    setModalShowPassword(false);
    setMemberModal({
      mode: 'create',
      name: '',
      email: '',
      password: '',
      roleId: roles[0]?.id || 'analyst',
      banned: false,
    });
  };

  const openEditMemberModal = (m: ApiMember) => {
    setMemberModal({
      mode: 'edit',
      id: m.id,
      name: m.name,
      email: m.email,
      password: '',
      roleId: m.roleId,
      banned: Boolean(m.banned),
    });
  };

  const handleSaveMember = async () => {
    if (!memberModal) return;
    const name = memberModal.name.trim();
    const email = memberModal.email.trim();
    const password = memberModal.password;

    if (!name || !email) {
      onToast({
        title: '请填写完整信息',
        message: '账号名称与邮箱均为必填项。',
        variant: 'error',
      });
      return;
    }

    if (memberModal.mode === 'create' && (password.length < 12 || password.length > 128)) {
      onToast({
        title: '密码长度不符合规范',
        message: '新建成员密码长度需为 12 至 128 位字符。',
        variant: 'error',
      });
      return;
    }

    setSubmittingMember(true);
    try {
      if (memberModal.mode === 'create') {
        await apiClient.post('/api/v1/members', {
          name,
          email,
          password,
          roleId: memberModal.roleId,
        });
        onToast({
          title: '成员已创建',
          message: `已创建账号 ${name}（${email}）并分配角色 ${roleMap[memberModal.roleId]?.name || memberModal.roleId}。`,
        });
      } else if (memberModal.id) {
        await apiClient.patch(`/api/v1/members/${encodeURIComponent(memberModal.id)}`, {
          name,
          email,
          roleId: memberModal.roleId,
          banned: memberModal.banned,
        });
        onToast({
          title: '成员信息已更新',
          message: `${name} 的账户状态与角色绑定已保存。`,
        });
      }
      setMemberModal(null);
      await fetchAll();
    } catch (err) {
      onToast({
        title: '保存成员失败',
        message: err instanceof ApiError ? err.message : '操作未能完成',
        variant: 'error',
      });
    } finally {
      setSubmittingMember(false);
    }
  };

  const handleToggleBan = async (m: ApiMember) => {
    try {
      await apiClient.patch(`/api/v1/members/${encodeURIComponent(m.id)}`, {
        banned: !m.banned,
      });
      onToast({
        title: m.banned ? '已恢复成员访问' : '已停用成员账号',
        message: `${m.name} (${m.email}) 状态已更新。`,
      });
      await fetchAll();
    } catch (err) {
      onToast({
        title: '状态变更失败',
        message: err instanceof ApiError ? err.message : '请检查权限与网络',
        variant: 'error',
      });
    }
  };

  const handleRevokeSessions = async (m: ApiMember) => {
    try {
      await apiClient.post(`/api/v1/members/${encodeURIComponent(m.id)}/revoke-sessions`, {});
      onToast({
        title: '会话已强制吊销',
        message: `${m.name} 的所有在线令牌与会话已失效。`,
      });
    } catch (err) {
      onToast({
        title: '吊销会话失败',
        message: err instanceof ApiError ? err.message : '操作未能完成',
        variant: 'error',
      });
    }
  };

  const handleImpersonateMember = async (member: ApiMember) => {
    if (impersonatingId) return;
    setImpersonatingId(member.id);
    try {
      await apiClient.post(`/api/v1/members/${encodeURIComponent(member.id)}/impersonate`);
      onToast({
        title: '已切换为模拟视角',
        message: `正在进入「${member.name}」的工作台视角…`,
      });
      window.location.assign('/');
    } catch (err) {
      setImpersonatingId(null);
      onToast({
        title: '模拟登录失败',
        message: err instanceof ApiError ? err.message : '操作未能完成',
        variant: 'error',
      });
    }
  };

  const handleResetPasswordSubmit = async () => {
    if (!resetPwdModal || resettingPwd) return;
    if (resetPwdModal.password.length < 12 || resetPwdModal.password.length > 128) {
      onToast({
        title: '密码长度不符合规范',
        message: '新密码长度需在 12 至 128 位之间。',
        variant: 'error',
      });
      return;
    }
    setResettingPwd(true);
    try {
      await apiClient.post(
        `/api/v1/members/${encodeURIComponent(resetPwdModal.member.id)}/reset-password`,
        { password: resetPwdModal.password }
      );
      onToast({
        title: '密码重置成功',
        message: `已更新 ${resetPwdModal.member.name} 的登录密码并吊销旧会话。`,
      });
      setResetPwdModal(null);
    } catch (err) {
      onToast({
        title: '重置密码失败',
        message: err instanceof ApiError ? err.message : '操作未能完成',
        variant: 'error',
      });
    } finally {
      setResettingPwd(false);
    }
  };

  const handleGenerateTempPassword = async () => {
    if (!resetPwdModal || resettingPwd) return;
    setResettingPwd(true);
    setCopiedTempPwd(false);
    try {
      const res = await apiClient.post<{ ok: boolean; temporaryPassword?: string }>(
        `/api/v1/members/${encodeURIComponent(resetPwdModal.member.id)}/reset-password`,
        { generate: true }
      );
      if (res.temporaryPassword) {
        setResetPwdModal((prev) =>
          prev ? { ...prev, password: '', generatedPassword: res.temporaryPassword } : prev
        );
        onToast({
          title: '已生成临时密码',
          message: `已为 ${resetPwdModal.member.name} 生成 16 位随机临时密码，请复制后妥善交付。`,
        });
      }
    } catch (err) {
      onToast({
        title: '生成临时密码失败',
        message: err instanceof ApiError ? err.message : '操作未能完成',
        variant: 'error',
      });
    } finally {
      setResettingPwd(false);
    }
  };

  const handleCopyTempPassword = async (value: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedTempPwd(true);
      onToast({ title: '已复制到剪贴板', message: '临时密码已复制，请提醒成员登录后及时修改。' });
      window.setTimeout(() => setCopiedTempPwd(false), 2000);
    }
  };

  const openCreateRoleModal = () => {
    setRoleModal({
      mode: 'create',
      name: '',
      description: '',
      permissions: ['projects:read', 'runs:execute'],
      requiresDualSign: false,
    });
  };

  const openEditRoleModal = (role: ApiRole) => {
    setRoleModal({
      mode: 'edit',
      id: role.id,
      name: role.name,
      description: role.description || '',
      permissions: [...(role.permissions || [])],
      requiresDualSign: Boolean(role.requiresDualSign),
    });
  };

  const handleSaveRole = async () => {
    if (!roleModal || !roleModal.name.trim()) {
      onToast({
        title: '请输入角色名称',
        message: '角色名称不能为空。',
        variant: 'error',
      });
      return;
    }

    setSubmittingRole(true);
    try {
      const payload = {
        name: roleModal.name.trim(),
        description: roleModal.description.trim(),
        permissions: roleModal.permissions,
        requiresDualSign: roleModal.requiresDualSign,
      };
      if (roleModal.mode === 'create') {
        await apiClient.post('/api/v1/roles', payload);
        onToast({
          title: '自定义角色已创建',
          message: `已创建角色「${payload.name}」。`,
        });
      } else if (roleModal.id) {
        await apiClient.put(`/api/v1/roles/${encodeURIComponent(roleModal.id)}`, payload);
        onToast({
          title: '角色权限已更新',
          message: `已保存「${payload.name}」的权限矩阵。`,
        });
      }
      setRoleModal(null);
      await fetchAll();
    } catch (err) {
      onToast({
        title: '保存角色失败',
        message: err instanceof ApiError ? err.message : '操作未能完成',
        variant: 'error',
      });
    } finally {
      setSubmittingRole(false);
    }
  };

  const builtInCount = roles.filter((r) => r.system).length;
  const customCount = roles.length - builtInCount;

  const initialLoading = loading && members.length === 0 && roles.length === 0;

  return (
    <SystemPageContainer refreshing={loading && !initialLoading}>
      <PageHeader
        breadcrumb={[{ label: '系统治理' }, { label: '权限治理' }]}
        title="权限治理与成员管理"
        actions={
          !forbidden ? (
            <>
              <button
                type="button"
                onClick={fetchAll}
                disabled={loading}
                className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-[12px] font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>刷新</span>
              </button>
              <button
                type="button"
                disabled={!canManage}
                onClick={openCreateRoleModal}
                className="h-9 px-3.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-[12px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4 text-slate-500" />
                <span>创建自定义角色</span>
              </button>
              <button
                type="button"
                disabled={!canManage}
                onClick={openCreateMemberModal}
                className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[12px] font-semibold flex items-center gap-1.5 shadow-xs cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                <span>新增成员</span>
              </button>
            </>
          ) : undefined
        }
      />

        {forbidden ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center space-y-3">
            <div className="w-12 h-12 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <h2 className="font-display text-[16px] font-bold text-slate-900 dark:text-white">
              当前账号暂无成员与角色管理权限 (403)
            </h2>
            <p className="text-[12.5px] text-slate-500 max-w-md mx-auto">
              当前角色为 <span className="font-mono font-semibold">{identity?.user.roleId}</span>，缺少{' '}
              <code className="font-mono">members:manage</code> 权限。如需新增团队成员或调整权限矩阵，请联系工作空间超级管理员。
            </p>
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="px-4 py-2 rounded-lg bg-brand text-brand-fg text-[12px] font-semibold cursor-pointer"
            >
              返回安全总览
            </button>
          </div>
        ) : initialLoading ? (
          <div role="status" aria-live="polite" aria-label="正在加载权限与成员数据" className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[0, 1].map((i) => (
                <div
                  key={i}
                  className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                >
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-8 w-24" />
                  <Skeleton className="h-3.5 w-40" />
                </div>
              ))}
            </div>
            <ListRowsSkeleton rows={5} />
          </div>
        ) : (
          <>
            {/* 2 Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-2">
                <div className="flex items-center justify-between text-[12px] text-slate-500">
                  <span>成员</span>
                  <Users className="w-4 h-4 text-brand-text" />
                </div>
                <div className="flex items-baseline gap-1.5 font-display tabular-nums">
                  <span className="text-[28px] font-extrabold text-slate-900 dark:text-white leading-none">
                    {members.length}
                  </span>
                  <span className="text-[13px] font-semibold text-slate-500">人</span>
                </div>
                <div className="text-[11px] text-slate-400">
                  正常可用 {members.filter((m) => !m.banned).length} 人 · 已停用{' '}
                  {members.filter((m) => m.banned).length} 人
                </div>
              </div>

              <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-2">
                <div className="flex items-center justify-between text-[12px] text-slate-500">
                  <span>角色</span>
                  <Shield className="w-4 h-4 text-indigo-600" />
                </div>
                <div className="flex items-baseline gap-1.5 font-display tabular-nums">
                  <span className="text-[28px] font-extrabold text-slate-900 dark:text-white leading-none">
                    {roles.length}
                  </span>
                  <span className="text-[13px] font-semibold text-slate-500">个</span>
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    {builtInCount} 系统角色
                  </span>
                  <span className="px-2 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-semibold">
                    {customCount} 自定义角色
                  </span>
                </div>
              </div>
            </div>

            {/* Sub-Tabs Bar */}
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-1.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: 'members', label: '成员管理', count: String(members.length) },
                    { key: 'roles', label: '角色权限配置', count: String(roles.length) },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setActiveTab(t.key)}
                    className={`px-3 py-2 rounded-lg text-[13px] font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                      activeTab === t.key
                        ? 'bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 font-semibold border border-sky-200/80 dark:border-sky-800'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span>{t.label}</span>
                    <span className="px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-900 text-brand-text dark:text-sky-300 font-mono text-[11px] font-bold">
                      {t.count}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* TAB 1: MEMBERS */}
            {activeTab === 'members' && (
              <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-2xs overflow-hidden">
                <div className="p-3.5 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2 flex-1">
                    <div className="relative w-full sm:w-60">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="按姓名或邮箱筛选..."
                        className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
                      />
                    </div>
                    <select
                      value={roleFilter}
                      onChange={(e) => setRoleFilter(e.target.value)}
                      className="h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] text-slate-700 dark:text-slate-200"
                    >
                      <option value="ALL">全部角色</option>
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="text-[12px] text-slate-500">共 {filteredMembers.length} 名成员</div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[12px]">
                    <thead>
                      <tr className="bg-slate-50/80 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 font-semibold whitespace-nowrap">
                        <th className="py-3 px-4">成员信息</th>
                        <th className="py-3 px-3">邮箱</th>
                        <th className="py-3 px-3">绑定角色</th>
                        <th className="py-3 px-3">账户状态</th>
                        <th className="py-3 px-3">创建时间</th>
                        <th className="py-3 px-4 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredMembers.map((m) => {
                        const boundRole = roleMap[m.roleId];
                        const roleLabel = boundRole?.name || m.roleId;
                        const isSelf = identity?.user.id === m.id;
                        const isMenuOpen = actionMenu?.member.id === m.id;
                        return (
                          <tr
                            key={m.id}
                            className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                          >
                            <td className="py-3.5 px-4">
                              <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-full bg-brand text-brand-fg font-bold flex items-center justify-center text-[12px] shrink-0">
                                  {getInitialChar(m.name, m.email)}
                                </div>
                                <div className="min-w-0 font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                                  <span className="truncate">{m.name}</span>
                                  {isSelf && (
                                    <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-950 text-brand-text dark:text-sky-300 text-[10px] font-medium shrink-0">
                                      当前账号
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-3.5 px-3 font-mono text-slate-700 dark:text-slate-200 whitespace-nowrap">
                              {m.email}
                            </td>
                            <td className="py-3.5 px-3 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold whitespace-nowrap ${getRoleBadgeClass(
                                  m.roleId
                                )}`}
                              >
                                <Shield className="w-3 h-3 shrink-0" />
                                <span>{roleLabel}</span>
                              </span>
                            </td>
                            <td className="py-3.5 px-3 whitespace-nowrap">
                              {m.banned ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[11px] font-semibold whitespace-nowrap">
                                  <Ban className="w-3 h-3 shrink-0" />
                                  已停用
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold whitespace-nowrap">
                                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                                  正常
                                </span>
                              )}
                            </td>
                            <td className="py-3.5 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                              {formatRelativeTime(m.createdAt)}
                            </td>
                            <td className="py-3.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEditMemberModal(m)}
                                  className="h-7 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-brand-text dark:text-sky-400 text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  <span>编辑</span>
                                </button>
                                <button
                                  type="button"
                                  aria-label="更多操作"
                                  aria-expanded={isMenuOpen}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isMenuOpen) {
                                      setActionMenu(null);
                                      return;
                                    }
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const openUp = window.innerHeight - rect.bottom < 200;
                                    setActionMenu({
                                      member: m,
                                      top: openUp ? rect.top - 6 : rect.bottom + 6,
                                      right: Math.max(12, window.innerWidth - rect.right),
                                      openUp,
                                    });
                                  }}
                                  className={`h-7 w-7 rounded-lg border inline-flex items-center justify-center transition-colors cursor-pointer ${
                                    isMenuOpen
                                      ? 'border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300'
                                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400'
                                  }`}
                                  title="更多操作"
                                >
                                  <MoreHorizontal className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {!loading && filteredMembers.length === 0 && (
                        <tr>
                          <td colSpan={6} className="py-10 text-center text-slate-400">
                            暂无匹配的成员记录
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 2: ROLES */}
            {activeTab === 'roles' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {roles.map((role) => {
                  const boundCount = members.filter((m) => m.roleId === role.id).length;
                  const rolePerms = new Set(role.permissions || []);
                  return (
                    <div
                      key={role.id}
                      className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-2xs flex flex-col justify-between space-y-4"
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-display font-bold text-[15px] text-slate-900 dark:text-white">
                                {role.name}
                              </h3>
                              <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                                {role.id}
                              </span>
                              {role.requiresDualSign && (
                                <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                                  高危双人复核
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-1">
                              已绑定 {boundCount} 名成员 · 已开启 {rolePerms.size} /{' '}
                              {ALL_BACKEND_PERMISSIONS.length} 项权限
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => openEditRoleModal(role)}
                            className="h-8 px-3 rounded-lg bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 border border-sky-200 dark:border-sky-800 text-brand-text dark:text-sky-300 text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5" />
                            <span>配置权限</span>
                          </button>
                        </div>

                        <p className="text-[12px] text-slate-500 dark:text-slate-400 leading-relaxed">
                          {role.description || '无角色描述说明'}
                        </p>

                        <div className="space-y-1.5 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                          {ALL_BACKEND_PERMISSIONS.map((perm) => {
                            const allowed = rolePerms.has(perm);
                            const meta = PERMISSION_LABELS[perm];
                            return (
                              <div
                                key={perm}
                                className="flex items-center justify-between gap-2 text-[12px]"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  {allowed ? (
                                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                  ) : (
                                    <XCircle className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                                  )}
                                  <span
                                    className={`truncate ${
                                      allowed
                                        ? 'text-slate-800 dark:text-slate-100 font-medium'
                                        : 'text-slate-400 dark:text-slate-500'
                                    }`}
                                  >
                                    {meta.title}
                                  </span>
                                </div>
                                <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                  {perm}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

      {/* Add / Edit Member Modal */}
      {memberModal && (
        <div
          onClick={() => setMemberModal(null)}
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <h3 className="font-display font-bold text-[15px] text-slate-900 dark:text-white">
                {memberModal.mode === 'create' ? '新增工作空间成员' : '编辑成员信息与角色'}
              </h3>
              <button
                type="button"
                onClick={() => setMemberModal(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-[12px]">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  账号名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={memberModal.name}
                  onChange={(e) =>
                    setMemberModal((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                  }
                  placeholder="例如: security_admin"
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
                <p className="mt-1 text-[10.5px] text-slate-400">
                  账号名称在同一工作空间内不可重复，可用于登录。
                </p>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  登录邮箱 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="email"
                  value={memberModal.email}
                  onChange={(e) =>
                    setMemberModal((prev) => (prev ? { ...prev, email: e.target.value } : prev))
                  }
                  placeholder="user@company.local"
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                />
              </div>

              {memberModal.mode === 'create' && (
                <div>
                  <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                    初始登录密码 (12–128 位) <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type={modalShowPassword ? 'text' : 'password'}
                      value={memberModal.password}
                      onChange={(e) =>
                        setMemberModal((prev) =>
                          prev ? { ...prev, password: e.target.value } : prev
                        )
                      }
                      placeholder="不少于 12 位高强度密码"
                      className="w-full h-9 pl-3 pr-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setModalShowPassword((v) => !v)}
                      className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      {modalShowPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  绑定角色
                </label>
                <select
                  value={memberModal.roleId}
                  onChange={(e) =>
                    setMemberModal((prev) => (prev ? { ...prev, roleId: e.target.value } : prev))
                  }
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.id})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setMemberModal(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] text-slate-600 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submittingMember}
                onClick={handleSaveMember}
                className="px-3.5 py-1.5 rounded-lg bg-brand disabled:opacity-50 text-brand-fg text-[12px] font-semibold cursor-pointer"
              >
                {submittingMember
                  ? '保存中...'
                  : memberModal.mode === 'create'
                  ? '确认创建'
                  : '保存修改'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetPwdModal && (
        <div
          onClick={() => setResetPwdModal(null)}
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-sm w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <h3 className="font-display font-bold text-[15px] text-slate-900 dark:text-white">
                重置成员密码 — {resetPwdModal.member.name}
              </h3>
              <button
                type="button"
                onClick={() => setResetPwdModal(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-[12px]">
              {resetPwdModal.generatedPassword ? (
                <div className="space-y-3">
                  <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-[11.5px] text-amber-800 dark:text-amber-200 leading-relaxed">
                    已为 <span className="font-semibold">{resetPwdModal.member.name}</span> 生成一次性临时密码并吊销旧会话。
                    <strong className="block mt-1">关闭此弹窗后将无法再次查看明文，请立即复制并安全交付。</strong>
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[13px] font-bold tracking-wider text-slate-900 dark:text-white select-all break-all">
                      {resetPwdModal.generatedPassword}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyTempPassword(resetPwdModal.generatedPassword!)}
                      className="h-9 px-3 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {copiedTempPwd ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedTempPwd ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-slate-500">
                    为 <span className="font-mono">{resetPwdModal.member.email}</span> 设置新登录密码 (12–128 位)，或直接一键生成 16 位高强度临时密码。
                  </p>
                  <button
                    type="button"
                    disabled={resettingPwd}
                    onClick={() => void handleGenerateTempPassword()}
                    className="w-full h-9 px-3 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/40 hover:bg-sky-100 dark:hover:bg-sky-900/50 text-brand-text dark:text-sky-300 text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{resettingPwd ? '正在生成...' : '一键随机生成 16 位临时密码'}</span>
                  </button>
                  <div className="relative">
                    <input
                      type={showResetPwd ? 'text' : 'password'}
                      value={resetPwdModal.password}
                      onChange={(e) =>
                        setResetPwdModal((prev) =>
                          prev ? { ...prev, password: e.target.value } : prev
                        )
                      }
                      placeholder="或手动输入新密码 (至少 12 位)"
                      className="w-full h-9 pl-3 pr-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetPwd((v) => !v)}
                      className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      {showResetPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </>
              )}
            </div>
            <div className="flex justify-end gap-2">
              {resetPwdModal.generatedPassword ? (
                <button
                  type="button"
                  onClick={() => setResetPwdModal(null)}
                  className="px-4 py-1.5 rounded-lg bg-brand text-brand-fg text-[12px] font-semibold cursor-pointer"
                >
                  我已复制，关闭
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setResetPwdModal(null)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] text-slate-600 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={resettingPwd || !resetPwdModal.password}
                    onClick={handleResetPasswordSubmit}
                    className="px-3.5 py-1.5 rounded-lg bg-brand disabled:opacity-50 text-brand-fg text-[12px] font-semibold cursor-pointer"
                  >
                    {resettingPwd ? '重置中...' : '确认重置'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Role & Permissions Modal */}
      {roleModal && (
        <div
          onClick={() => setRoleModal(null)}
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-xl w-full p-5 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
              <h3 className="font-display font-bold text-[15px] text-slate-900 dark:text-white">
                {roleModal.mode === 'create' ? '创建自定义角色并配置权限' : '修改角色与权限矩阵'}
              </h3>
              <button
                type="button"
                onClick={() => setRoleModal(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-[12px]">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  角色名称 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={roleModal.name}
                  onChange={(e) =>
                    setRoleModal((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                  }
                  placeholder="例如: API 网关专项审计员"
                  className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  角色职责说明
                </label>
                <textarea
                  rows={2}
                  value={roleModal.description}
                  onChange={(e) =>
                    setRoleModal((prev) =>
                      prev ? { ...prev, description: e.target.value } : prev
                    )
                  }
                  placeholder="描述该角色的业务分工与平台访问范围..."
                  className="w-full p-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800"
                />
              </div>

              <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 cursor-pointer">
                <div>
                  <div className="font-semibold text-slate-800 dark:text-slate-100">
                    要求高危操作双人复核签名
                  </div>
                  <div className="text-[11px] text-slate-500">
                    开启后涉及高危审批动作时需多名安全主管联合确认
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={roleModal.requiresDualSign}
                  onChange={(e) =>
                    setRoleModal((prev) =>
                      prev ? { ...prev, requiresDualSign: e.target.checked } : prev
                    )
                  }
                  className="w-4 h-4 accent-brand"
                />
              </label>

              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    权限码矩阵
                  </span>
                  <span className="text-[11px] text-slate-400">
                    已选 {roleModal.permissions.length} / {ALL_BACKEND_PERMISSIONS.length} 项
                  </span>
                </div>

                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {ALL_BACKEND_PERMISSIONS.map((perm) => {
                    const checked = roleModal.permissions.includes(perm);
                    const meta = PERMISSION_LABELS[perm];
                    return (
                      <label
                        key={perm}
                        className={`p-3 rounded-xl border flex items-start justify-between gap-3 cursor-pointer transition-colors ${
                          checked
                            ? 'border-sky-200 dark:border-sky-800 bg-sky-50/40 dark:bg-sky-950/25'
                            : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                            <span>{meta.title}</span>
                            <code className="text-[10px] font-mono text-slate-400">{perm}</code>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {meta.description}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setRoleModal((prev) => {
                              if (!prev) return prev;
                              const next = e.target.checked
                                ? [...prev.permissions, perm]
                                : prev.permissions.filter((p) => p !== perm);
                              return { ...prev, permissions: next };
                            })
                          }
                          className="w-4 h-4 mt-0.5 accent-brand rounded cursor-pointer shrink-0"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setRoleModal(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] text-slate-600 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submittingRole}
                onClick={handleSaveRole}
                className="px-3.5 py-1.5 rounded-lg bg-brand disabled:opacity-50 text-brand-fg text-[12px] font-semibold cursor-pointer"
              >
                {submittingRole
                  ? '保存中...'
                  : roleModal.mode === 'create'
                  ? '创建角色'
                  : '保存权限配置'}
              </button>
            </div>
          </div>
        </div>
      )}

      {actionMenu && (() => {
        const m = actionMenu.member;
        const isSelf = identity?.user.id === m.id;
        const canImpersonate = canManage && !isSelf && !m.banned && !identity?.impersonation?.active;
        return (
          <div
            role="menu"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: actionMenu.top,
              right: actionMenu.right,
              transform: actionMenu.openUp ? 'translateY(-100%)' : undefined,
            }}
            className="z-50 w-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1.5 text-[12px]"
          >
            {canImpersonate && (
              <button
                type="button"
                role="menuitem"
                disabled={impersonatingId === m.id}
                onClick={() => {
                  setActionMenu(null);
                  void handleImpersonateMember(m);
                }}
                className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/50 disabled:opacity-50 cursor-pointer"
                title="以该成员身份临时模拟登录（1小时有效，全程审计）"
              >
                <UserCheck className="w-3.5 h-3.5 shrink-0" />
                <span>{impersonatingId === m.id ? '切换中...' : '模拟登录'}</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setActionMenu(null);
                setShowResetPwd(false);
                setCopiedTempPwd(false);
                setResetPwdModal({ member: m, password: '', generatedPassword: null });
              }}
              className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5 shrink-0 text-slate-400" />
              <span>重置密码</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setActionMenu(null);
                void handleRevokeSessions(m);
              }}
              className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0 text-slate-400" />
              <span>强制下线</span>
            </button>
            {!isSelf && (
              <>
                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setActionMenu(null);
                    void handleToggleBan(m);
                  }}
                  className={`w-full px-3 py-1.5 text-left flex items-center gap-2 cursor-pointer ${
                    m.banned
                      ? 'text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                      : 'text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                  }`}
                >
                  {m.banned ? (
                    <>
                      <UserCheck className="w-3.5 h-3.5 shrink-0" />
                      <span>启用账号</span>
                    </>
                  ) : (
                    <>
                      <Ban className="w-3.5 h-3.5 shrink-0" />
                      <span>停用账号</span>
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        );
      })()}
    </SystemPageContainer>
  );
};
