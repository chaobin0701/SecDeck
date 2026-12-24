import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { PageHeader, SystemPageContainer } from '../components/ui/PageLayout';
import { FormCardSkeleton } from '../components/ui/PageStates';
import { Modal } from '../components/ui/Modal';
import { ApiError, apiClient } from '../lib/api-client';
import {
  CONTEXT_WINDOW_PRESETS,
  PROVIDER_PRESETS,
  type ProviderPreset,
} from '../lib/provider-presets';
import {
  ApiProvider,
  ApiProviderModel,
  CurrentIdentity,
  hasPermission,
} from '../types/api';
import {
  LlmModelConfig,
  LlmProviderConfig,
  PrimaryNavRoute,
  ToastMessage,
} from '../types/sentinelforge';

interface ProvidersSettingsViewProps {
  identity: CurrentIdentity | null;
  activeRoute: PrimaryNavRoute;
  onNavigate: (route: PrimaryNavRoute) => void;
  providers: LlmProviderConfig[];
  initializing?: boolean;
  onRefreshProviders: () => Promise<void>;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

interface EditableProvider extends LlmProviderConfig {
  isNew?: boolean;
  pendingApiKey?: string;
  clearKey?: boolean;
}

function toEditableList(list: LlmProviderConfig[]): EditableProvider[] {
  return JSON.parse(JSON.stringify(list));
}

export const ProvidersSettingsView: React.FC<ProvidersSettingsViewProps> = ({
  identity,
  activeRoute,
  onNavigate,
  providers,
  initializing = false,
  onRefreshProviders,
  onToast,
}) => {
  const canManage = hasPermission(identity, 'providers:manage');

  const [draftProviders, setDraftProviders] = useState<EditableProvider[]>(() =>
    toEditableList(providers)
  );
  const [selectedId, setSelectedId] = useState<string>(providers[0]?.id || '');
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const [saving, setSaving] = useState(false);

  // API Key visibility & confirmation modals
  const [showApiKey, setShowApiKey] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  // Connection test
  const [testingConn, setTestingConn] = useState(false);

  // Fetch & inline add models
  const [fetchingModels, setFetchingModels] = useState(false);
  const [inlineAddOpen, setInlineAddOpen] = useState(false);
  const [newModelId, setNewModelId] = useState('');
  const [newModelAlias, setNewModelAlias] = useState('');
  const [newModelTokens, setNewModelTokens] = useState(128000);
  const [modelSearch, setModelSearch] = useState('');
  const [advancedHeadersOpen, setAdvancedHeadersOpen] = useState(false);

  // Add Provider Preset Modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(PROVIDER_PRESETS[0].id);
  const [addName, setAddName] = useState(PROVIDER_PRESETS[0].name);
  const [addProtocol, setAddProtocol] = useState<LlmProviderConfig['protocol']>(
    PROVIDER_PRESETS[0].protocol,
  );
  const [addBaseUrl, setAddBaseUrl] = useState(PROVIDER_PRESETS[0].baseUrl);
  const [addApiKey, setAddApiKey] = useState('');
  const [addShowKey, setAddShowKey] = useState(false);
  const [addCustomizingUrl, setAddCustomizingUrl] = useState(false);
  const [addSubmitting, setAddSubmitting] = useState<'save' | 'fetch' | null>(null);

  useEffect(() => {
    setModelSearch('');
    setShowApiKey(false);
    setAdvancedHeadersOpen(false);
  }, [selectedId]);

  useEffect(() => {
    setDraftProviders(toEditableList(providers));
    setHasUnsaved(false);
    setSelectedId((prev) => {
      if (prev && providers.some((p) => p.id === prev)) return prev;
      return providers[0]?.id || '';
    });
  }, [providers]);

  const currentProvider =
    draftProviders.find((p) => p.id === selectedId) || draftProviders[0] || null;

  const updateCurrentProvider = (updater: (p: EditableProvider) => EditableProvider) => {
    if (!currentProvider) return;
    setDraftProviders((prev) =>
      prev.map((p) => (p.id === currentProvider.id ? updater(p) : p))
    );
    setHasUnsaved(true);
  };

  const buildPayload = (prov: EditableProvider) => {
    const models = prov.models.map((m) => ({
      id: m.id.trim(),
      alias: (m.alias || '').trim(),
      tokens: Math.min(10_000_000, Math.max(1, Math.round(Number(m.tokens) || 128000))),
      isDefault: Boolean(m.isDefault) && m.enabled !== false,
      enabled: m.enabled !== false,
      desc: (m.desc || '').trim(),
      reasoningMode: m.reasoningMode || 'auto',
      thinkingFormat: m.thinkingFormat || 'auto',
    }));

    const customHeaders = (prov.customHeaders || [])
      .map((h) => ({ name: h.name.trim(), value: h.value }))
      .filter((h) => h.name.length > 0);

    const payload: Record<string, unknown> = {
      name: prov.name.trim(),
      protocol: prov.protocol,
      baseUrl: prov.baseUrl.trim().replace(/\/$/, ''),
      apiVersion: (prov.apiVersion || '2024-10-21').trim(),
      isDefault: Boolean(prov.isDefault),
      enabled: Boolean(prov.enabled),
      models,
      customHeaders,
    };

    if (prov.pendingApiKey && prov.pendingApiKey.trim()) {
      payload.apiKey = prov.pendingApiKey.trim();
    } else if (prov.clearKey) {
      payload.clearKey = true;
    }

    return payload;
  };

  const handleSaveCurrentProvider = async () => {
    if (!currentProvider) return;
    if (!canManage) {
      onToast({
        title: '权限不足',
        message: '当前账号缺少 providers:manage 权限，无法修改模型服务商配置。',
        variant: 'error',
      });
      return;
    }
    if (!currentProvider.name.trim() || !currentProvider.baseUrl.trim()) {
      onToast({
        title: '校验失败',
        message: '配置名称与 API Base URL 为必填项。',
        variant: 'error',
      });
      return;
    }

    setSaving(true);
    try {
      const payload = buildPayload(currentProvider);
      let saved: ApiProvider;
      if (currentProvider.isNew) {
        saved = await apiClient.post<ApiProvider>('/api/v1/providers', payload);
      } else {
        saved = await apiClient.put<ApiProvider>(
          `/api/v1/providers/${encodeURIComponent(currentProvider.id)}`,
          payload
        );
      }
      await onRefreshProviders();
      if (saved?.id) setSelectedId(saved.id);
      setHasUnsaved(false);
      onToast({
        title: '配置已保存',
        message: currentProvider.name,
      });
    } catch (err) {
      onToast({
        title: '保存服务商失败',
        message: err instanceof ApiError ? err.message : '请检查表单格式与网络状态',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const applyAddPreset = (preset: ProviderPreset) => {
    setSelectedPresetId(preset.id);
    setAddName(preset.id === 'custom' ? '' : preset.name);
    setAddProtocol(preset.protocol);
    setAddBaseUrl(preset.baseUrl);
    setAddCustomizingUrl(preset.id === 'custom');
  };

  const handleAddProvider = () => {
    if (!canManage) {
      onToast({
        title: '权限不足',
        message: '需要 providers:manage 权限才能新增服务商。',
        variant: 'error',
      });
      return;
    }
    const defaultPreset = PROVIDER_PRESETS[0];
    applyAddPreset(defaultPreset);
    setAddApiKey('');
    setAddShowKey(false);
    setAddModalOpen(true);
  };

  const handleCreateProviderFromModal = async (fetchModels: boolean) => {
    if (!canManage || addSubmitting) return;
    const preset = PROVIDER_PRESETS.find((p) => p.id === selectedPresetId);
    const trimmedName = (addName.trim() || preset?.name || '').trim();
    const trimmedUrl = addBaseUrl.trim();
    const trimmedKey = addApiKey.trim();

    if (!trimmedName) {
      onToast({ title: '请填写服务商名称', message: '名称不能为空。', variant: 'error' });
      return;
    }
    if (!trimmedUrl) {
      onToast({ title: '请填写 API Base URL', message: '接入地址不能为空。', variant: 'error' });
      return;
    }
    if (fetchModels && preset?.requiresKey !== false && !trimmedKey) {
      onToast({
        title: '请填写 API Key',
        message: '拉取上游模型需要有效的 API Key。',
        variant: 'error',
      });
      return;
    }

    setAddSubmitting(fetchModels ? 'fetch' : 'save');
    try {
      let discoveredModels: Array<{
        id: string;
        alias: string;
        tokens: number;
        isDefault: boolean;
        enabled: boolean;
        desc: string;
        reasoningMode: 'auto';
        thinkingFormat: 'auto';
      }> = [];

      if (fetchModels) {
        try {
          type DiscoveryEntry = string | ApiProviderModel;
          const res = await apiClient.post<
            { models?: DiscoveryEntry[]; data?: DiscoveryEntry[] } | DiscoveryEntry[]
          >('/api/v1/providers/discover-models', {
            protocol: addProtocol,
            baseUrl: trimmedUrl,
            apiVersion: '2024-10-21',
            ...(trimmedKey ? { apiKey: trimmedKey } : {}),
          });
          const entries = Array.isArray(res)
            ? res
            : Array.isArray(res?.models)
              ? res.models
              : Array.isArray(res?.data)
                ? res.data
                : [];
          const seen = new Set<string>();
          for (const entry of entries) {
            const m: Partial<ApiProviderModel> = typeof entry === 'string' ? { id: entry } : entry;
            const id = m?.id?.trim();
            if (!id || seen.has(id)) continue;
            seen.add(id);
            discoveredModels.push({
              id,
              alias: (m.alias || id).trim(),
              tokens: Math.min(10_000_000, Math.max(1, Math.round(Number(m.tokens) || 128000))),
              isDefault: false,
              enabled: false,
              desc: (m.desc || '').trim(),
              reasoningMode: 'auto',
              thinkingFormat: 'auto',
            });
          }
        } catch (discoverErr) {
          onToast({
            title: '拉取上游模型失败，已继续保存服务商',
            message:
              discoverErr instanceof ApiError
                ? discoverErr.message
                : '请检查 API Key 或网络连通性后重试拉取',
            variant: 'error',
          });
        }
      }

      const saved = await apiClient.post<ApiProvider>('/api/v1/providers', {
        name: trimmedName,
        protocol: addProtocol,
        baseUrl: trimmedUrl,
        apiVersion: '2024-10-21',
        ...(trimmedKey ? { apiKey: trimmedKey } : {}),
        isDefault: draftProviders.length === 0,
        enabled: true,
        models: discoveredModels,
        customHeaders: [],
      });

      await onRefreshProviders();
      if (saved?.id) setSelectedId(saved.id);
      setHasUnsaved(false);
      setAddModalOpen(false);
      onToast({
        title: discoveredModels.length > 0 ? '服务商已创建并拉取模型' : '服务商已创建',
        message:
          discoveredModels.length > 0
            ? `「${trimmedName}」已拉取 ${discoveredModels.length} 个模型，请勾选需要启用的模型后保存。`
            : `「${trimmedName}」已添加，可随时点击「拉取上游模型」或手动添加模型。`,
      });
    } catch (err) {
      onToast({
        title: '创建服务商失败',
        message: err instanceof ApiError ? err.message : '请检查配置与网络状态',
        variant: 'error',
      });
    } finally {
      setAddSubmitting(null);
    }
  };

  const handleDeleteCurrentProvider = async () => {
    if (!currentProvider) return;
    if (currentProvider.isNew) {
      const remaining = draftProviders.filter((p) => p.id !== currentProvider.id);
      setDraftProviders(remaining);
      setSelectedId(remaining[0]?.id || '');
      setConfirmDeleteOpen(false);
      setHasUnsaved(false);
      return;
    }
    try {
      await apiClient.delete(`/api/v1/providers/${encodeURIComponent(currentProvider.id)}`);
      setConfirmDeleteOpen(false);
      await onRefreshProviders();
      onToast({
        title: '服务商已删除',
        message: `已移除 ${currentProvider.name}。`,
        variant: 'info',
      });
    } catch (err) {
      onToast({
        title: '删除失败',
        message: err instanceof ApiError ? err.message : '操作未成功',
        variant: 'error',
      });
    }
  };

  const handlePingTest = async () => {
    if (!currentProvider || testingConn) return;
    const baseUrl = currentProvider.baseUrl.trim().replace(/\/+$/, '');
    if (!baseUrl) {
      onToast({
        title: '请先填写 API Base URL',
        message: '连通性测试需要有效的接口地址。',
        variant: 'info',
      });
      return;
    }
    const inlineKey = currentProvider.pendingApiKey?.trim();
    if (!inlineKey && (!currentProvider.hasKey || currentProvider.clearKey)) {
      onToast({
        title: '请先输入 API Key',
        message: '输入有效的 API Key 后即可直接测试连通性。',
        variant: 'info',
      });
      return;
    }
    setTestingConn(true);
    try {
      const res = await apiClient.post<{
        ok: boolean;
        latencyMs?: number;
        message?: string;
      }>('/api/v1/providers/test', {
        providerId: currentProvider.isNew ? undefined : currentProvider.id,
        protocol: currentProvider.protocol,
        baseUrl,
        apiVersion: (currentProvider.apiVersion || '2024-10-21').trim(),
        ...(inlineKey ? { apiKey: inlineKey } : {}),
        models: currentProvider.models.map((m) => ({
          id: m.id.trim(),
          alias: (m.alias || '').trim(),
          tokens: Math.min(10_000_000, Math.max(1, Math.round(Number(m.tokens) || 128000))),
          isDefault: Boolean(m.isDefault) && m.enabled !== false,
          enabled: m.enabled !== false,
          desc: (m.desc || '').trim(),
          reasoningMode: m.reasoningMode || 'auto',
          thinkingFormat: m.thinkingFormat || 'auto',
        })),
        customHeaders: (currentProvider.customHeaders || [])
          .map((h) => ({ name: h.name.trim(), value: h.value }))
          .filter((h) => h.name.length > 0),
      });
      const latencyText = typeof res.latencyMs === 'number' ? ` (RTT ${res.latencyMs}ms)` : '';
      const msg = res.message
        ? `${res.message}${latencyText}`
        : res.ok
        ? `连接测试通过${latencyText}`
        : `连接测试失败${latencyText}`;
      onToast({
        title: res.ok ? '连接测试通过' : '连接测试失败',
        message: msg,
        variant: res.ok ? 'success' : 'error',
      });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '无法完成连通性测试';
      onToast({
        title: '测试请求失败',
        message: msg,
        variant: 'error',
      });
    } finally {
      setTestingConn(false);
    }
  };

  const handleFetchModels = async () => {
    if (!currentProvider) return;
    const baseUrl = currentProvider.baseUrl.trim().replace(/\/+$/, '');
    if (!baseUrl) {
      onToast({
        title: '请先填写 API Base URL',
        message: '拉取上游模型需要有效的接口地址。',
        variant: 'info',
      });
      return;
    }
    const inlineKey = currentProvider.pendingApiKey?.trim();
    if (!inlineKey && (!currentProvider.hasKey || currentProvider.clearKey)) {
      onToast({
        title: '请先输入 API Key',
        message: '直接输入 API Key 后即可立即拉取上游模型，无需先保存。',
        variant: 'info',
      });
      return;
    }
    setFetchingModels(true);
    try {
      type DiscoveryEntry = string | ApiProviderModel;
      const res = await apiClient.post<
        { models?: DiscoveryEntry[]; data?: DiscoveryEntry[] } | DiscoveryEntry[]
      >('/api/v1/providers/discover-models', {
        providerId: currentProvider.isNew ? undefined : currentProvider.id,
        protocol: currentProvider.protocol,
        baseUrl,
        apiVersion: (currentProvider.apiVersion || '2024-10-21').trim(),
        ...(inlineKey ? { apiKey: inlineKey } : {}),
        customHeaders: (currentProvider.customHeaders || [])
          .map((h) => ({ name: h.name.trim(), value: h.value }))
          .filter((h) => h.name.length > 0),
      });
      const entries = Array.isArray(res)
        ? res
        : Array.isArray(res?.models)
        ? res.models
        : Array.isArray(res?.data)
        ? res.data
        : [];
      const discovered = entries.flatMap((entry) => {
        const model: Partial<ApiProviderModel> = typeof entry === 'string' ? { id: entry } : entry;
        const id = model?.id?.trim();
        return id ? [{ ...model, id }] : [];
      });
      if (discovered.length === 0) {
        onToast({
          title: '未发现新增模型',
          message: '上游接口返回空模型列表，请检查接入地址或手动添加。',
          variant: 'info',
        });
        return;
      }
      let addedCount = 0;
      updateCurrentProvider((p) => {
        const existingMap = new Map(p.models.map((m) => [m.id, m]));
        const merged = new Map(existingMap);
        for (const m of discovered) {
          const prev = existingMap.get(m.id);
          if (!prev) addedCount += 1;
          merged.set(m.id, {
            id: m.id,
            alias: prev?.alias || m.alias || m.id,
            tokens: prev?.tokens || m.tokens || 128000,
            isDefault: Boolean(prev?.isDefault && prev?.enabled !== false),
            enabled: prev ? prev.enabled !== false : false,
            desc: prev?.desc || m.desc || '',
          });
        }
        const mergedList = [...merged.values()];
        const existingDefaultId = mergedList.find((m) => m.isDefault && m.enabled !== false)?.id;
        return {
          ...p,
          models: mergedList.map((m) => ({
            ...m,
            isDefault: Boolean(existingDefaultId && m.id === existingDefaultId),
          })),
        };
      });
      if (addedCount > 0) {
        setModelSearch('');
      }
      onToast({
        title: '模型列表拉取成功',
        message:
          addedCount > 0
            ? `已新增 ${addedCount} 个上游模型（默认未启用），请开启所需模型后保存。`
            : `上游共返回 ${discovered.length} 个模型，均已存在于当前列表中。`,
      });
    } catch (err) {
      onToast({
        title: '拉取模型列表失败',
        message: err instanceof ApiError ? err.message : '请确认服务商地址与 API Key 有效',
        variant: 'error',
      });
    } finally {
      setFetchingModels(false);
    }
  };

  return (
    <SystemPageContainer>
      <PageHeader
        breadcrumb={[{ label: '系统治理' }, { label: '模型服务商' }]}
        title="模型服务商配置"
        actions={
          <>
            <button
              type="button"
              onClick={handleAddProvider}
              disabled={!canManage}
              className="h-9 px-3.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-700 dark:text-slate-200 text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-brand-text" />
              <span>新增服务商</span>
            </button>
            <button
              type="button"
              onClick={handleSaveCurrentProvider}
              disabled={!canManage || !currentProvider || saving}
              className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[12px] font-semibold flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? '保存中...' : '保存当前设置'}</span>
            </button>
          </>
        }
      />

      {!canManage && (
        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 flex items-center gap-2.5 text-[12px] text-amber-800 dark:text-amber-200">
          <Lock className="w-4 h-4 shrink-0" />
          <span>
            当前登录角色（{identity?.user.roleId}）仅有只读查看权限，如需新增、编辑密钥或测活模型服务商请联系管理员授权{' '}
            <code className="font-mono">providers:manage</code>。
          </span>
        </div>
      )}

      {initializing && draftProviders.length === 0 ? (
        <FormCardSkeleton fields={4} />
      ) : draftProviders.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-10 text-center space-y-3">
              <Info className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
              <div className="text-[14px] font-bold text-slate-800 dark:text-slate-100">
                暂未配置任何大模型服务商
              </div>
              <p className="text-[12px] text-slate-500 max-w-md mx-auto">
                添加服务商后即可选择模型。
              </p>
              {canManage && (
                <button
                  type="button"
                  onClick={handleAddProvider}
                  className="px-4 py-2 rounded-lg bg-brand text-brand-fg text-[12px] font-semibold cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>立即配置首个服务商</span>
                </button>
              )}
            </div>
          ) : (
            currentProvider && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                  {/* Left Column: Provider List (4 cols) */}
                  <div className="lg:col-span-4 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="font-display font-bold text-[14px] text-slate-900 dark:text-white">
                          已配置服务商
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                          {draftProviders.length} 家
                        </span>
                      </div>
                      {canManage && (
                        <button
                          type="button"
                          onClick={handleAddProvider}
                          className="px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 text-brand-text dark:text-sky-300 border border-sky-200 dark:border-sky-800 text-[12px] font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>新增</span>
                        </button>
                      )}
                    </div>

                    <div className="space-y-2.5">
                      {draftProviders.map((p) => {
                        const isActive = p.id === currentProvider.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setSelectedId(p.id)}
                            className={`w-full text-left p-3.5 rounded-xl border-2 transition-all cursor-pointer ${
                              isActive
                                ? 'border-brand bg-sky-50/40 dark:bg-sky-950/30'
                                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div
                                  className={`w-8 h-8 rounded-lg ${p.avatarBg} text-white font-bold flex items-center justify-center text-[12px] shrink-0`}
                                >
                                  {p.avatarText}
                                </div>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-semibold text-[13px] text-slate-900 dark:text-white truncate">
                                      {p.name}
                                    </span>
                                    {p.isDefault && (
                                      <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 text-[10px] font-semibold shrink-0">
                                        默认
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] font-mono text-slate-500 truncate">
                                    {p.baseUrl.replace(/^https?:\/\//, '')}
                                  </div>
                                </div>
                              </div>
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0 ${
                                  p.enabled
                                    ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    p.enabled ? 'bg-emerald-500' : 'bg-slate-400'
                                  }`}
                                />
                                <span>{p.enabled ? '就绪' : '停用'}</span>
                              </span>
                            </div>

                            <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] font-mono text-slate-500">
                              <span>
                                已启用 {p.models.filter((m) => m.enabled !== false).length} / 共{' '}
                                {p.models.length} 个模型
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>


                  </div>

                  {/* Right Column: Provider Detail Editor (8 cols) */}
                  <div className="lg:col-span-8 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 shadow-2xs space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-10 h-10 rounded-xl ${currentProvider.avatarBg} text-white font-bold flex items-center justify-center text-[14px]`}
                        >
                          {currentProvider.avatarText}
                        </div>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h2 className="font-display font-bold text-[16px] text-slate-900 dark:text-white">
                              {currentProvider.name}
                            </h2>
                            {currentProvider.isDefault && (
                              <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 text-[11px] font-semibold">
                                默认服务商
                              </span>
                            )}
                            {hasUnsaved && (
                              <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 text-[11px] font-medium">
                                存在未保存修改
                              </span>
                            )}
                          </div>
                          <p className="text-[12px] text-slate-500 mt-0.5">
                            协议: {currentProvider.protocol.toUpperCase()}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <label className="flex items-center gap-2 text-[12px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                          <span>启用</span>
                          <input
                            type="checkbox"
                            disabled={!canManage}
                            checked={currentProvider.enabled}
                            onChange={(e) =>
                              updateCurrentProvider((p) => ({ ...p, enabled: e.target.checked }))
                            }
                            className="w-4 h-4 accent-brand rounded cursor-pointer"
                          />
                        </label>
                        {canManage && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setDraftProviders((prev) =>
                                  prev.map((p) => ({
                                    ...p,
                                    isDefault: p.id === currentProvider.id,
                                  }))
                                );
                                setHasUnsaved(true);
                                onToast({
                                  title: '已标记默认服务商',
                                  message: `请点击保存按钮将 ${currentProvider.name} 持久化为默认服务商。`,
                                });
                              }}
                              className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[12px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                            >
                              设为默认
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteOpen(true)}
                              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-400 hover:text-rose-600 cursor-pointer"
                              title="删除服务商"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Base Form Fields */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <label className="text-[12px] font-medium text-slate-700 dark:text-slate-200">
                          配置名称
                        </label>
                        <input
                          type="text"
                          disabled={!canManage}
                          value={currentProvider.name}
                          onChange={(e) =>
                            updateCurrentProvider((p) => ({ ...p, name: e.target.value }))
                          }
                          className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-[13px] text-slate-900 dark:text-white focus:outline-none focus:border-sky-500 disabled:opacity-60"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[12px] font-medium text-slate-700 dark:text-slate-200">
                          协议适配器
                        </label>
                        <select
                          disabled={!canManage}
                          value={currentProvider.protocol}
                          onChange={(e) =>
                            updateCurrentProvider((p) => ({
                              ...p,
                              protocol: e.target.value as LlmProviderConfig['protocol'],
                            }))
                          }
                          className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-[13px] text-slate-900 dark:text-white focus:outline-none focus:border-sky-500 disabled:opacity-60"
                        >
                          <option value="openai">OpenAI 兼容协议</option>
                          <option value="anthropic">Anthropic Claude 协议</option>
                          <option value="azure">Azure OpenAI 服务</option>
                        </select>
                      </div>

                      <div className="md:col-span-2 space-y-1">
                        <label className="text-[12px] font-medium text-slate-700 dark:text-slate-200">
                          API Base URL
                        </label>
                        <input
                          type="url"
                          disabled={!canManage}
                          value={currentProvider.baseUrl}
                          onChange={(e) =>
                            updateCurrentProvider((p) => ({ ...p, baseUrl: e.target.value }))
                          }
                          onBlur={(e) =>
                            updateCurrentProvider((p) => ({
                              ...p,
                              baseUrl: e.target.value.trim().replace(/\/+$/, ''),
                            }))
                          }
                          className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono text-[12px] text-slate-900 dark:text-white focus:outline-none focus:border-sky-500 disabled:opacity-60"
                        />
                      </div>

                      {currentProvider.protocol === 'azure' && (
                        <div className="md:col-span-2 space-y-1">
                          <label className="text-[12px] font-medium text-slate-700 dark:text-slate-200">
                            Azure API Version
                          </label>
                          <input
                            type="text"
                            disabled={!canManage}
                            value={currentProvider.apiVersion || '2024-10-21'}
                            onChange={(e) =>
                              updateCurrentProvider((p) => ({ ...p, apiVersion: e.target.value }))
                            }
                            className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono text-[12px]"
                          />
                        </div>
                      )}

                      {/* API Key */}
                      <div className="md:col-span-2 space-y-1">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                            <KeyRound className="w-4 h-4 text-slate-500" />
                            <span>API 鉴权凭证</span>
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {currentProvider.pendingApiKey?.trim()
                              ? '已输入新密钥（可直接拉取模型，保存后持久化）'
                              : currentProvider.clearKey
                                ? '保存后将清除现有密钥'
                                : currentProvider.hasKey
                                  ? '已加密保存'
                                  : '未配置'}
                          </span>
                        </div>

                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                          <div className="relative flex-1">
                            <input
                              type={showApiKey ? 'text' : 'password'}
                              disabled={!canManage}
                              autoComplete="new-password"
                              value={currentProvider.pendingApiKey ?? ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                updateCurrentProvider((p) => ({
                                  ...p,
                                  pendingApiKey: val,
                                  clearKey: false,
                                }));
                              }}
                              placeholder={
                                currentProvider.clearKey
                                  ? '保存后将清除现有密钥，或输入新密钥...'
                                  : currentProvider.hasKey
                                    ? '••••••••（已保存，如需更换直接输入新密钥）'
                                    : '输入 API Key (sk-...)'
                              }
                              className="w-full h-9 pl-3 pr-9 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono text-[12.5px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-sky-500 disabled:opacity-60"
                            />
                            <button
                              type="button"
                              onClick={() => setShowApiKey((prev) => !prev)}
                              title={showApiKey ? '隐藏密钥' : '显示密钥'}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                            >
                              {showApiKey ? (
                                <EyeOff className="w-4 h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                          {canManage && (
                            <div className="flex items-center gap-2">
                              {currentProvider.hasKey &&
                                !currentProvider.clearKey &&
                                !currentProvider.pendingApiKey?.trim() && (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmClearOpen(true)}
                                    className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 hover:bg-rose-50 text-[12px] font-medium text-rose-600 cursor-pointer whitespace-nowrap"
                                  >
                                    清除
                                  </button>
                                )}
                              <button
                                type="button"
                                disabled={testingConn}
                                aria-busy={testingConn}
                                onClick={handlePingTest}
                                className="h-9 px-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 hover:bg-slate-50 text-[12px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-wait flex items-center gap-1.5"
                              >
                                <Wifi className="w-3.5 h-3.5" />
                                <span>{testingConn ? '测试中' : '测试'}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Associated Models Table */}
                    {(() => {
                      const enabledModelsCount = currentProvider.models.filter(
                        (m) => m.enabled !== false
                      ).length;
                      const q = modelSearch.trim().toLowerCase();
                      const visibleModels = currentProvider.models.filter((m) => {
                        if (!q) return true;
                        return (
                          m.id.toLowerCase().includes(q) ||
                          (m.alias || '').toLowerCase().includes(q) ||
                          (m.desc || '').toLowerCase().includes(q)
                        );
                      });
                      const handleToggleModelEnabled = (modelId: string) => {
                        updateCurrentProvider((p) => {
                          const target = p.models.find((item) => item.id === modelId);
                          if (!target) return p;
                          const nextEnabled = target.enabled === false;
                          const nextModels = p.models.map((item) =>
                            item.id === modelId
                              ? {
                                  ...item,
                                  enabled: nextEnabled,
                                  isDefault: nextEnabled ? item.isDefault : false,
                                }
                              : item
                          );
                          const hasEnabledDefault = nextModels.some(
                            (item) => item.enabled !== false && item.isDefault
                          );
                          if (!hasEnabledDefault) {
                            const fallback = nextModels.find((item) => item.enabled !== false);
                            if (fallback) {
                              return {
                                ...p,
                                models: nextModels.map((item) => ({
                                  ...item,
                                  isDefault: item.id === fallback.id,
                                })),
                              };
                            }
                          }
                          return { ...p, models: nextModels };
                        });
                      };

                      return (
                    <div className="space-y-3 pt-1">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="font-display font-bold text-[14px] text-slate-900 dark:text-white">
                              关联模型与上下文窗口
                            </h3>
                            <span className="px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-900/60 text-brand-text dark:text-sky-300 font-mono text-[11px] font-semibold">
                              已启用 {enabledModelsCount} / 共 {currentProvider.models.length}
                            </span>
                          </div>
                        </div>
                        {canManage && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={handleFetchModels}
                              disabled={fetchingModels}
                              className="h-8 px-3 rounded-lg bg-sky-50 dark:bg-sky-950/60 hover:bg-sky-100 text-brand-text dark:text-sky-300 border border-sky-200 dark:border-sky-800 text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${fetchingModels ? 'animate-spin' : ''}`}
                              />
                              <span>{fetchingModels ? '拉取中...' : '拉取上游模型'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setInlineAddOpen(!inlineAddOpen)}
                              className="h-8 px-3 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 text-slate-700 dark:text-slate-200 text-[12px] font-semibold flex items-center gap-1 cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>手动添加</span>
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Search Bar */}
                      <div className="relative max-w-xs">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={modelSearch}
                          onChange={(e) => setModelSearch(e.target.value)}
                          placeholder="搜索模型 ID 或别名..."
                          className="w-full h-8 pl-8 pr-7 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-brand"
                        />
                        {modelSearch && (
                          <button
                            type="button"
                            onClick={() => setModelSearch('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                            aria-label="清空搜索"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-x-auto max-h-[420px] overflow-y-auto">
                        <table className="w-full text-left border-collapse text-[12px]">
                          <thead className="sticky top-0 z-10">
                            <tr className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-slate-500 font-semibold">
                              <th className="py-2.5 px-3 w-14 text-center">启用</th>
                              <th className="py-2.5 px-3 w-12 text-center">默认</th>
                              <th className="py-2.5 px-3">模型 ID</th>
                              <th className="py-2.5 px-3">显示别名</th>
                              <th className="py-2.5 px-3 min-w-[230px]">上下文窗口</th>
                              <th className="py-2.5 px-3 text-right w-14">操作</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {visibleModels.length === 0 ? (
                              <tr>
                                <td
                                  colSpan={6}
                                  className="py-8 px-4 text-center text-[12.5px] text-slate-400"
                                >
                                  {modelSearch.trim()
                                    ? '没有匹配搜索条件的模型'
                                    : '暂无模型，请点击「拉取上游模型」或「手动添加」'}
                                </td>
                              </tr>
                            ) : (
                              visibleModels.map((m) => {
                                const isEnabled = m.enabled !== false;
                                return (
                              <tr
                                key={m.id}
                                className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-opacity ${
                                  isEnabled ? '' : 'opacity-65'
                                }`}
                              >
                                <td className="py-2.5 px-3 text-center">
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={isEnabled}
                                    aria-label={`${isEnabled ? '停用' : '启用'}模型 ${m.id}`}
                                    disabled={!canManage}
                                    onClick={() => handleToggleModelEnabled(m.id)}
                                    className={`relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                                      isEnabled
                                        ? 'bg-brand dark:bg-sky-600'
                                        : 'bg-slate-300 dark:bg-slate-700'
                                    }`}
                                  >
                                    <span
                                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                                        isEnabled ? 'translate-x-4' : 'translate-x-0.5'
                                      }`}
                                    />
                                  </button>
                                </td>
                                <td className="py-2.5 px-3 text-center">
                                  <input
                                    type="radio"
                                    name="default_model"
                                    disabled={!canManage || !isEnabled}
                                    checked={Boolean(m.isDefault && isEnabled)}
                                    onChange={() =>
                                      updateCurrentProvider((p) => ({
                                        ...p,
                                        models: p.models.map((item) => ({
                                          ...item,
                                          isDefault: item.id === m.id,
                                        })),
                                      }))
                                    }
                                    title={isEnabled ? '设为默认模型' : '请先启用此模型再设为默认'}
                                    className="w-4 h-4 accent-brand cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                                  />
                                </td>
                                <td className="py-2.5 px-3">
                                  <div className="font-mono font-semibold text-slate-900 dark:text-white">
                                    {m.id}
                                  </div>
                                  {m.desc && (
                                    <div className="text-[11px] text-slate-400">{m.desc}</div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3">
                                  <input
                                    type="text"
                                    disabled={!canManage}
                                    value={m.alias}
                                    onChange={(e) =>
                                      updateCurrentProvider((p) => ({
                                        ...p,
                                        models: p.models.map((item) =>
                                          item.id === m.id
                                            ? { ...item, alias: e.target.value }
                                            : item
                                        ),
                                      }))
                                    }
                                    className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[12px] text-slate-700 dark:text-slate-200 w-32 focus:outline-none focus:border-sky-500 disabled:opacity-60"
                                  />
                                </td>
                                <td className="py-2.5 px-3">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <input
                                      type="number"
                                      disabled={!canManage}
                                      min={1}
                                      max={10000000}
                                      step={1000}
                                      value={m.tokens}
                                      onChange={(e) =>
                                        updateCurrentProvider((p) => ({
                                          ...p,
                                          models: p.models.map((item) =>
                                            item.id === m.id
                                              ? {
                                                  ...item,
                                                  tokens: Math.max(
                                                    1,
                                                    parseInt(e.target.value, 10) || 128000
                                                  ),
                                                }
                                              : item
                                          ),
                                        }))
                                      }
                                      className="h-7 w-22 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono text-[12px] text-slate-800 dark:text-slate-100 tabular-nums disabled:opacity-60"
                                    />
                                    {CONTEXT_WINDOW_PRESETS.map((preset) => (
                                      <button
                                        key={preset}
                                        type="button"
                                        disabled={!canManage}
                                        onClick={() =>
                                          updateCurrentProvider((p) => ({
                                            ...p,
                                            models: p.models.map((item) =>
                                              item.id === m.id ? { ...item, tokens: preset } : item
                                            ),
                                          }))
                                        }
                                        className={`px-1.5 py-0.5 rounded font-mono text-[10px] cursor-pointer ${
                                          m.tokens === preset
                                            ? 'bg-sky-100 dark:bg-sky-900/70 text-brand-text dark:text-sky-300 font-bold'
                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
                                        }`}
                                      >
                                        {preset / 1000}k
                                      </button>
                                    ))}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right">
                                  {canManage && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        updateCurrentProvider((p) => {
                                          const remaining = p.models.filter((item) => item.id !== m.id);
                                          if (m.isDefault) {
                                            const fallback = remaining.find(
                                              (item) => item.enabled !== false
                                            );
                                            if (fallback) {
                                              return {
                                                ...p,
                                                models: remaining.map((item) => ({
                                                  ...item,
                                                  isDefault: item.id === fallback.id,
                                                })),
                                              };
                                            }
                                          }
                                          return { ...p, models: remaining };
                                        });
                                      }}
                                      className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                      title="移除此模型"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </td>
                              </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      </div>

                      {inlineAddOpen && canManage && (
                        <div className="p-3 rounded-xl border border-dashed border-sky-300 dark:border-sky-700 bg-sky-50/50 dark:bg-sky-950/20 flex flex-wrap items-center gap-2 text-[12px]">
                          <input
                            type="text"
                            value={newModelId}
                            onChange={(e) => setNewModelId(e.target.value)}
                            placeholder="模型 ID (如 deepseek-chat)"
                            className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono flex-1 min-w-[160px]"
                          />
                          <input
                            type="text"
                            value={newModelAlias}
                            onChange={(e) => setNewModelAlias(e.target.value)}
                            placeholder="显示别名"
                            className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 w-32"
                          />
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              value={newModelTokens}
                              onChange={(e) => setNewModelTokens(Number(e.target.value) || 128000)}
                              placeholder="Tokens"
                              className="h-8 w-24 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                            />
                            {CONTEXT_WINDOW_PRESETS.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => setNewModelTokens(preset)}
                                className={`px-1.5 py-1 rounded font-mono text-[10.5px] cursor-pointer ${
                                  newModelTokens === preset
                                    ? 'bg-sky-100 dark:bg-sky-900/70 text-brand-text dark:text-sky-300 font-bold'
                                    : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-brand/60'
                                }`}
                              >
                                {preset / 1000}k
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              if (!newModelId.trim()) return;
                              if (currentProvider.models.some((m) => m.id === newModelId.trim())) {
                                onToast({
                                  title: '模型已存在',
                                  message: '请使用不同的模型 ID。',
                                  variant: 'error',
                                });
                                return;
                              }
                              updateCurrentProvider((p) => ({
                                ...p,
                                models: [
                                  ...p.models,
                                  {
                                    id: newModelId.trim(),
                                    alias: newModelAlias.trim() || newModelId.trim(),
                                    tokens: newModelTokens,
                                    isDefault: !p.models.some(
                                      (item) => item.enabled !== false && item.isDefault
                                    ),
                                    enabled: true,
                                    desc: '手动添加',
                                    reasoningMode: 'auto',
                                    thinkingFormat: 'auto',
                                  },
                                ],
                              }));
                              setNewModelId('');
                              setNewModelAlias('');
                              setInlineAddOpen(false);
                            }}
                            className="h-8 px-3 rounded-lg bg-brand text-brand-fg font-semibold cursor-pointer"
                          >
                            确认添加
                          </button>
                          <button
                            type="button"
                            onClick={() => setInlineAddOpen(false)}
                            className="h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>
                      );
                    })()}

                    {/* Collapsible Advanced Settings: Custom Request Headers */}
                    <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setAdvancedHeadersOpen((prev) => !prev)}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-slate-100/70 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
                            高级设置 · 自定义请求头
                          </span>
                          {(currentProvider.customHeaders || []).filter((h) => h.name.trim()).length > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300 font-mono text-[10.5px]">
                              {(currentProvider.customHeaders || []).filter((h) => h.name.trim()).length}
                            </span>
                          )}
                        </div>
                        <ChevronDown
                          className={`w-4 h-4 text-slate-400 transition-transform ${
                            advancedHeadersOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {advancedHeadersOpen && (
                        <div className="px-3.5 pb-3.5 pt-2 space-y-2.5 border-t border-slate-200/60 dark:border-slate-800">
                          <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                            支持为中转站或企业网关附加自定义 HTTP 请求头，值中可使用{' '}
                            <code className="px-1 py-0.5 rounded bg-slate-200/70 dark:bg-slate-800 font-mono text-[11px]">
                              {'{{sessionId}}'}
                            </code>{' '}
                            动态注入当前会话 ID（OpenCode 的 <code className="font-mono">x-opencode-session</code> 已内置自动注入，无需手动配置）。
                          </p>

                          {(currentProvider.customHeaders || []).length > 0 && (
                            <div className="space-y-1.5">
                              {(currentProvider.customHeaders || []).map((header, idx) => (
                                <div key={idx} className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    disabled={!canManage}
                                    value={header.name}
                                    onChange={(e) =>
                                      updateCurrentProvider((p) => ({
                                        ...p,
                                        customHeaders: (p.customHeaders || []).map((item, i) =>
                                          i === idx ? { ...item, name: e.target.value } : item
                                        ),
                                      }))
                                    }
                                    placeholder="Header 名称（如 X-Custom-Session）"
                                    className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[12px] text-slate-800 dark:text-slate-100 w-52 focus:outline-none focus:border-brand disabled:opacity-60"
                                  />
                                  <input
                                    type="text"
                                    disabled={!canManage}
                                    value={header.value}
                                    onChange={(e) =>
                                      updateCurrentProvider((p) => ({
                                        ...p,
                                        customHeaders: (p.customHeaders || []).map((item, i) =>
                                          i === idx ? { ...item, value: e.target.value } : item
                                        ),
                                      }))
                                    }
                                    placeholder="Header 值（支持 {{sessionId}}）"
                                    className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-[12px] text-slate-800 dark:text-slate-100 flex-1 min-w-0 focus:outline-none focus:border-brand disabled:opacity-60"
                                  />
                                  {canManage && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateCurrentProvider((p) => ({
                                          ...p,
                                          customHeaders: (p.customHeaders || []).filter(
                                            (_, i) => i !== idx
                                          ),
                                        }))
                                      }
                                      title="删除请求头"
                                      className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}

                          {canManage && (
                            <button
                              type="button"
                              onClick={() =>
                                updateCurrentProvider((p) => ({
                                  ...p,
                                  customHeaders: [
                                    ...(p.customHeaders || []),
                                    { name: '', value: '' },
                                  ],
                                }))
                              }
                              className="h-7 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[12px] font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>添加请求头</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Bottom Save Bar */}
                    <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-[12px] text-slate-500">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        <span>保存后配置将同步至对话与 Agent 调度中心。</span>
                      </div>
                      {canManage && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setDraftProviders(toEditableList(providers));
                              setHasUnsaved(false);
                              onToast({
                                title: '已放弃未保存更改',
                                message: '表单已还原为服务端最新配置。',
                                variant: 'info',
                              });
                            }}
                            className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-slate-600 dark:text-slate-300 text-[12px] font-medium cursor-pointer"
                          >
                            放弃修改
                          </button>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={handleSaveCurrentProvider}
                            className="h-8 px-4 rounded-lg bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>{saving ? '保存中...' : '保存此服务商配置'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )
          )}

        {/* Confirm Clear Key Modal */}
        {confirmClearOpen && (
          <div
            onClick={() => setConfirmClearOpen(false)}
            className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-sm w-full p-5 space-y-4"
            >
              <div className="flex items-center gap-2 text-rose-600 font-bold text-[14px]">
                <AlertTriangle className="w-5 h-5" />
                <span>确认清除当前 API Key 吗？</span>
              </div>
              <p className="text-[12px] text-slate-500">
                保存后将清空服务端保存的 API Key，该服务商将无法继续发起推理调用。
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmClearOpen(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] text-slate-600 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateCurrentProvider((p) => ({
                      ...p,
                      pendingApiKey: undefined,
                      clearKey: true,
                      hasKey: false,
                      keyMasked: '已标记清除（待保存）',
                    }));
                    setConfirmClearOpen(false);
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-rose-600 text-white text-[12px] font-semibold cursor-pointer"
                >
                  确认清除
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Confirm Delete Provider Modal */}
        {confirmDeleteOpen && currentProvider && (
          <div
            onClick={() => setConfirmDeleteOpen(false)}
            className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xl max-w-sm w-full p-5 space-y-4"
            >
              <div className="flex items-center gap-2 text-rose-600 font-bold text-[14px]">
                <AlertTriangle className="w-5 h-5" />
                <span>确认删除服务商「{currentProvider.name}」？</span>
              </div>
              <p className="text-[12px] text-slate-500">
                删除后绑定此服务商模型的 Agent 与会话将无法继续调度，该操作不可恢复。
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteOpen(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12px] text-slate-600 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleDeleteCurrentProvider}
                  className="px-3.5 py-1.5 rounded-lg bg-rose-600 text-white text-[12px] font-semibold cursor-pointer"
                >
                  确认删除
                </button>
              </div>
            </div>
          </div>
      )}
      {/* Add Provider Preset Modal */}
      <Modal
        open={addModalOpen}
        onClose={() => {
          if (!addSubmitting) setAddModalOpen(false);
        }}
        title="新增模型服务商"
        size="lg"
        bodyClassName="p-5 space-y-4"
      >
        <div className="space-y-3">
          {(
            [
              { key: 'domestic', label: '国内主流' },
              { key: 'international', label: '国际 / 聚合' },
              { key: 'local', label: '本地 / 自定义' },
            ] as const
          ).map((group) => {
            const items = PROVIDER_PRESETS.filter((p) => p.group === group.key);
            return (
              <div key={group.key} className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                  {group.label}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {items.map((preset) => {
                    const active = selectedPresetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={Boolean(addSubmitting)}
                        onClick={() => applyAddPreset(preset)}
                        className={`px-3 py-1.5 rounded-lg border text-[12px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'border-brand bg-sky-50/90 dark:bg-sky-950/60 text-brand-text dark:text-sky-300 font-semibold shadow-2xs'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 hover:border-brand/50'
                        }`}
                      >
                        {preset.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-3">
          {selectedPresetId !== 'custom' && !addCustomizingUrl ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2 text-[12px]">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="font-semibold text-slate-800 dark:text-slate-100">
                  {addName}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700 font-mono text-[10.5px] text-slate-600 dark:text-slate-300">
                  {addProtocol}
                </span>
                <span className="font-mono text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
                  {addBaseUrl}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setAddCustomizingUrl(true)}
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-brand-text dark:text-sky-400 hover:underline cursor-pointer shrink-0"
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>修改名称 / 地址</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  服务商名称 *
                </label>
                <input
                  type="text"
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  placeholder="例如：公司内部网关 / One-API"
                  className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12.5px] focus:outline-none focus:border-brand"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  兼容协议
                </label>
                <select
                  value={addProtocol}
                  onChange={(e) =>
                    setAddProtocol(e.target.value as LlmProviderConfig['protocol'])
                  }
                  className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12.5px] focus:outline-none focus:border-brand"
                >
                  <option value="openai">OpenAI 兼容</option>
                  <option value="anthropic">Anthropic 协议</option>
                  <option value="azure">Azure OpenAI</option>
                </select>
              </div>
              <div className="space-y-1 sm:col-span-2">
                <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                  API Base URL *
                </label>
                <input
                  type="url"
                  value={addBaseUrl}
                  onChange={(e) => setAddBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  className="w-full h-9 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12.5px] focus:outline-none focus:border-brand"
                />
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
              API Key
              {PROVIDER_PRESETS.find((p) => p.id === selectedPresetId)?.requiresKey === false
                ? '（可选）'
                : ' *'}
            </label>
            <div className="relative">
              <input
                type={addShowKey ? 'text' : 'password'}
                value={addApiKey}
                onChange={(e) => setAddApiKey(e.target.value)}
                placeholder={
                  PROVIDER_PRESETS.find((p) => p.id === selectedPresetId)?.keyPlaceholder ||
                  '输入 API Key'
                }
                className="w-full h-9 pl-3 pr-9 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[12.5px] focus:outline-none focus:border-brand"
              />
              <button
                type="button"
                onClick={() => setAddShowKey((v) => !v)}
                aria-label={addShowKey ? '隐藏密钥' : '显示密钥'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                {addShowKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            disabled={Boolean(addSubmitting)}
            onClick={() => setAddModalOpen(false)}
            className="h-9 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            disabled={Boolean(addSubmitting)}
            onClick={() => void handleCreateProviderFromModal(false)}
            className="h-9 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            {addSubmitting === 'save' ? '保存中...' : '仅保存'}
          </button>
          <button
            type="button"
            disabled={Boolean(addSubmitting)}
            onClick={() => void handleCreateProviderFromModal(true)}
            className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {addSubmitting === 'fetch' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>{addSubmitting === 'fetch' ? '创建并拉取中...' : '保存并拉取模型'}</span>
          </button>
        </div>
      </Modal>

    </SystemPageContainer>
  );
};
