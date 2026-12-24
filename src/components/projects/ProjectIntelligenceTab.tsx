import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lightbulb,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { apiClient, ApiError } from '../../lib/api-client';
import { runOptimistic } from '../../lib/optimistic';
import { ApiProjectIntelligenceItem, formatLocalDateTime } from '../../types/api';
import { ToastMessage } from '../../types/sentinelforge';
import { Modal } from '../ui/Modal';

interface ProjectIntelligenceTabProps {
  projectId: string;
  canWrite: boolean;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

const KIND_META: Record<
  ApiProjectIntelligenceItem['kind'],
  { label: string; shortLabel: string; badge: string; icon: React.ComponentType<{ className?: string }> }
> = {
  credential: {
    label: '凭证 / Token',
    shortLabel: '凭证',
    badge: 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
    icon: KeyRound,
  },
  sensitive_data: {
    label: '敏感数据',
    shortLabel: '敏感数据',
    badge: 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    icon: ShieldCheck,
  },
  lead: {
    label: '关键线索',
    shortLabel: '线索',
    badge: 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
    icon: Lightbulb,
  },
};

function maskSecret(value: string): string {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (compact.length <= 6) return '••••••';
  return `${compact.slice(0, 6)}${'•'.repeat(Math.min(18, Math.max(6, compact.length - 6)))}`;
}

function summarizeContent(item: ApiProjectIntelligenceItem): string {
  if (item.kind === 'credential') {
    return maskSecret(item.content);
  }
  return item.content.replace(/\s+/g, ' ').trim();
}

export const ProjectIntelligenceTab: React.FC<ProjectIntelligenceTabProps> = ({
  projectId,
  canWrite,
  onToast,
}) => {
  const [items, setItems] = useState<ApiProjectIntelligenceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [kindFilter, setKindFilter] = useState<'all' | ApiProjectIntelligenceItem['kind']>('all');
  const [selectedItem, setSelectedItem] = useState<ApiProjectIntelligenceItem | null>(null);
  const [detailRevealed, setDetailRevealed] = useState(false);
  const [pendingDeleteItem, setPendingDeleteItem] = useState<ApiProjectIntelligenceItem | null>(
    null
  );
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);

  const [kind, setKind] = useState<ApiProjectIntelligenceItem['kind']>('credential');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [evidence, setEvidence] = useState('');
  const [assetKeysText, setAssetKeysText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{ data: ApiProjectIntelligenceItem[] }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/intelligence`,
      );
      setItems(res.data ?? []);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '加载情报库失败';
      onToast({ variant: 'error', title: '加载失败', message: msg });
    } finally {
      setLoading(false);
    }
  }, [projectId, onToast]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  const filtered = useMemo(
    () => (kindFilter === 'all' ? items : items.filter((i) => i.kind === kindFilter)),
    [items, kindFilter],
  );

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim() || submitting) return;
    setSubmitting(true);
    try {
      const assetKeys = assetKeysText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await apiClient.post<ApiProjectIntelligenceItem & { deduplicated?: boolean }>(
        `/api/v1/projects/${encodeURIComponent(projectId)}/intelligence`,
        {
          kind,
          title: title.trim(),
          content: content.trim(),
          evidence: evidence.trim(),
          confidence: 'observed',
          assetKeys,
        },
      );
      if (created.deduplicated) {
        onToast({ variant: 'info', title: '情报已存在', message: '指纹去重命中，已保留现有记录。' });
      } else {
        setItems((prev) => [created, ...prev]);
        onToast({ variant: 'success', title: '情报已入库', message: '该记录永久免疫图谱压缩，并自动注入后续对话。' });
      }
      setTitle('');
      setContent('');
      setEvidence('');
      setAssetKeysText('');
      setShowAdd(false);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '保存情报失败';
      onToast({ variant: 'error', title: '保存失败', message: msg });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDeleteItem || deletingId) return;
    const target = pendingDeleteItem;
    const itemId = target.id;
    setDeletingId(itemId);
    await runOptimistic({
      snapshot: () => ({ prevItems: items, prevSelected: selectedItem }),
      apply: () => {
        setItems((prev) => prev.filter((i) => i.id !== itemId));
        setSelectedItem((prev) => (prev?.id === itemId ? null : prev));
        setPendingDeleteItem(null);
      },
      request: () =>
        apiClient.delete(
          `/api/v1/projects/${encodeURIComponent(projectId)}/intelligence/${encodeURIComponent(itemId)}`,
        ),
      onSuccess: () => {
        onToast({ variant: 'success', title: '已删除情报', message: '情报记录已移除。' });
      },
      rollback: (prev) => {
        setItems(prev.prevItems);
        setSelectedItem(prev.prevSelected);
      },
      onError: (err) => {
        const msg = err instanceof ApiError ? err.message : '删除失败';
        onToast({ variant: 'error', title: '删除失败', message: msg });
      },
    });
    setDeletingId(null);
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast({ variant: 'success', title: '已复制', message: '情报内容已复制到剪贴板。' });
    } catch {
      onToast({ variant: 'error', title: '复制失败', message: '浏览器拒绝了剪贴板访问。' });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `全部 (${items.length})` },
              {
                id: 'credential',
                label: `凭证 (${items.filter((i) => i.kind === 'credential').length})`,
              },
              {
                id: 'sensitive_data',
                label: `敏感数据 (${items.filter((i) => i.kind === 'sensitive_data').length})`,
              },
              { id: 'lead', label: `线索 (${items.filter((i) => i.kind === 'lead').length})` },
            ] as const
          ).map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setKindFilter(chip.id)}
              className={`rounded-full border px-3 py-1 text-[12px] font-medium transition cursor-pointer ${
                kindFilter === chip.id
                  ? 'border-brand bg-brand-soft text-brand-text'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-slate-300'
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>

        {canWrite && (
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[12px] font-medium text-white hover:bg-brand-hover cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            登记情报
          </button>
        )}
      </div>

      {showAdd && (
        <form
          onSubmit={handleAdd}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                情报类型
              </label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as ApiProjectIntelligenceItem['kind'])}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-[12.5px] text-slate-900 dark:text-slate-100"
              >
                <option value="credential">凭证 / Token</option>
                <option value="sensitive_data">敏感数据</option>
                <option value="lead">关键线索</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
                标题
              </label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                placeholder="例如：测试环境管理员 JWT / 内部 Swagger 接口地址"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[12.5px] text-slate-900 dark:text-slate-100 outline-none focus:border-brand"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-slate-600 dark:text-slate-300">
              情报内容（凭证类默认脱敏展示）
            </label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              required
              rows={2}
              placeholder="输入账号密码、Bearer Token、敏感字段或关键发现..."
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-[12px] text-slate-900 dark:text-slate-100 outline-none focus:border-brand"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <input
              value={assetKeysText}
              onChange={(e) => setAssetKeysText(e.target.value)}
              placeholder="关联资产（逗号分隔，如 api.example.com, /admin）"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[12px] text-slate-900 dark:text-slate-100 outline-none focus:border-brand"
            />
            <input
              value={evidence}
              onChange={(e) => setEvidence(e.target.value)}
              placeholder="来源说明或证据备注（可选）"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[12px] text-slate-900 dark:text-slate-100 outline-none focus:border-brand"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-[12px] text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-brand-hover disabled:opacity-50 cursor-pointer"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              保存到情报库
            </button>
          </div>
        </form>
      )}

      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center py-12 text-[12.5px] text-slate-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          正在加载项目情报库...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 py-12 text-center">
          <KeyRound className="mx-auto mb-2 h-6 w-6 text-slate-400/70" />
          <div className="text-[13px] font-medium text-slate-700 dark:text-slate-200">暂无高价值情报</div>
          <p className="mt-1 text-[12px] text-slate-400">
            凭证、敏感数据与关键线索支持指纹自动去重，并在图谱压缩时永久保留。
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200/90 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden max-h-[380px] overflow-y-auto bg-white dark:bg-slate-900">
          {filtered.map((item) => {
            const meta = KIND_META[item.kind];
            const Icon = meta.icon;
            const preview = summarizeContent(item);
            const assetCount = item.assetKeys?.length ?? 0;

            return (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setDetailRevealed(false);
                  setSelectedItem(item);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setDetailRevealed(false);
                    setSelectedItem(item);
                  }
                }}
                className="group px-3 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${meta.badge}`}
                    >
                      <Icon className="h-3 w-3" />
                      {meta.shortLabel}
                    </span>
                    <span className="truncate text-[13px] font-medium text-slate-900 dark:text-slate-100">
                      {item.title}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 min-w-0 text-[11.5px] text-slate-400">
                    <span className="truncate font-mono">{preview}</span>
                    {assetCount > 0 && (
                      <span className="shrink-0 text-[10.5px] text-slate-400">
                        · {assetCount} 资产
                      </span>
                    )}
                  </div>
                </div>

                <div
                  className="flex shrink-0 items-center gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setDetailRevealed(false);
                      setSelectedItem(item);
                    }}
                    title="查看详情"
                    className="h-7 w-7 rounded-md hover:bg-sky-50 dark:hover:bg-sky-950/40 text-slate-400 hover:text-brand-text inline-flex items-center justify-center cursor-pointer"
                  >
                    <Eye className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopy(item.content)}
                    title="复制内容"
                    className="h-7 w-7 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 inline-flex items-center justify-center cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => setPendingDeleteItem(item)}
                      title="删除情报"
                      className="h-7 w-7 rounded-md hover:bg-rose-50 dark:hover:bg-rose-950/40 text-slate-400 hover:text-rose-600 inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(selectedItem)}
        onClose={() => {
          setSelectedItem(null);
          setDetailRevealed(false);
        }}
        title={selectedItem?.title || '情报详情'}
        size="lg"
        bodyClassName="p-5 space-y-4"
      >
        {selectedItem && (() => {
          const meta = KIND_META[selectedItem.kind];
          const Icon = meta.icon;
          const isSecret = selectedItem.kind === 'credential';
          const displayContent =
            isSecret && !detailRevealed ? maskSecret(selectedItem.content) : selectedItem.content;

          return (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${meta.badge}`}
                  >
                    <Icon className="h-3 w-3" />
                    {meta.label}
                  </span>
                  <span className="rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                    {selectedItem.confidence === 'observed' ? '已观测' : '推断'}
                  </span>
                </div>
                <span className="font-mono text-[11.5px] text-slate-400">
                  {formatLocalDateTime(selectedItem.updatedAt || selectedItem.createdAt)}
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-slate-600 dark:text-slate-300">
                    情报内容
                  </span>
                  <div className="flex items-center gap-1.5">
                    {isSecret && (
                      <button
                        type="button"
                        onClick={() => setDetailRevealed((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11.5px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        {detailRevealed ? (
                          <>
                            <EyeOff className="h-3 w-3" />
                            隐藏凭证
                          </>
                        ) : (
                          <>
                            <Eye className="h-3 w-3" />
                            显示明文
                          </>
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopy(selectedItem.content)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-[11.5px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  </div>
                </div>
                <pre className="max-h-[300px] overflow-auto whitespace-pre-wrap break-all rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/60 p-3.5 font-mono text-[12px] leading-relaxed text-slate-800 dark:text-slate-200">
                  {displayContent}
                </pre>
              </div>

              {selectedItem.evidence && (
                <div className="space-y-1.5">
                  <span className="block text-[12px] font-medium text-slate-600 dark:text-slate-300">
                    来源 / 证据
                  </span>
                  <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words">
                    {selectedItem.evidence}
                  </div>
                </div>
              )}

              {selectedItem.assetKeys && selectedItem.assetKeys.length > 0 && (
                <div className="space-y-1.5">
                  <span className="block text-[12px] font-medium text-slate-600 dark:text-slate-300">
                    关联资产 ({selectedItem.assetKeys.length})
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedItem.assetKeys.map((asset) => (
                      <span
                        key={asset}
                        className="rounded-md border border-slate-200/80 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all"
                      >
                        {asset}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <div>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => setPendingDeleteItem(selectedItem)}
                      className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      删除记录
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy(selectedItem.content)}
                    className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    复制内容
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedItem(null);
                      setDetailRevealed(false);
                    }}
                    className="h-8.5 px-4 rounded-lg bg-brand hover:bg-brand-hover text-white text-[12.5px] font-medium cursor-pointer"
                  >
                    关闭
                  </button>
                </div>
              </div>
            </>
          );
        })()}
      </Modal>
      <Modal
        open={Boolean(pendingDeleteItem)}
        onClose={() => !deletingId && setPendingDeleteItem(null)}
        title="确认删除情报记录"
        size="sm"
        bodyClassName="p-5 space-y-4"
      >
        <p className="text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
          确定删除情报「
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            {pendingDeleteItem?.title}
          </span>
          」吗？此操作不可撤销。
        </p>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            disabled={Boolean(deletingId)}
            onClick={() => setPendingDeleteItem(null)}
            className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={Boolean(deletingId)}
            onClick={() => void handleConfirmDelete()}
            className="h-8.5 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[12.5px] font-semibold disabled:opacity-50 cursor-pointer"
          >
            {deletingId ? '删除中...' : '确认删除'}
          </button>
        </div>
      </Modal>
    </div>
  );
};
