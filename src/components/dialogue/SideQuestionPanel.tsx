import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Cpu,
  FileCode2,
  FileText,
  GitBranch,
  History,
  Loader2,
  Maximize2,
  MessageSquare,
  MessageSquareQuote,
  Minimize2,
  Paperclip,
  Plus,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { apiClient, ApiError } from '../../lib/api-client';
import { copyToClipboard } from '../../lib/clipboard';
import { useImeGuard } from '../../lib/ime';
import {
  AUTO_ATTACH_PASTE_CHARS,
  SIDE_QUESTION_MAX_CHARS,
  createPastedTextFile,
} from '../../lib/text-attachment';
import { DraftAttachment } from '../DraftAttachment';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { Modal } from '../ui/Modal';
import { SelectionQuoteToolbar } from './SelectionQuoteToolbar';
import {
  extractSideItemTimeline,
  SideExecutionTimeline,
} from './SideExecutionTimeline';
import {
  ApiProjectReportDetail,
  ApiProvider,
  ApiReportTemplate,
  ApiSideQuestionAttachment,
  ApiSideQuestionContextMeta,
  ApiSideQuestionItem,
  ApiSideQuestionThread,
  ApiSideReportDraft,
  ApiSideTemplateDraft,
  ApiSideTimelineEntry,
} from '../../types/api';
import { ToastMessage } from '../../types/sentinelforge';

const MAX_SIDE_ATTACHMENTS = 5;
const MAX_SIDE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const THREAD_SEP = '::t:';

interface SideLiveStreamState {
  itemId: string;
  startedAtMs: number;
  timeline: ApiSideTimelineEntry[];
  isThinking: boolean;
  content: string;
}

export interface SideQuestionModelOption {
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
  isDefault?: boolean;
}

export interface SideQuestionContextHint {
  badge?: string;
  title?: string;
  subtitle?: string;
  severity?: string;
  status?: string;
}

export interface SideQuoteReference {
  id: string;
  text: string;
  note?: string;
}

interface PendingSideAttachment {
  localId: string;
  file: File;
  meta?: ApiSideQuestionAttachment;
  uploading: boolean;
}

interface SideQuestionPanelProps {
  open: boolean;
  /** Base scope key: `conv:<id>` | `finding:<id>` | `fact:<id>` | `template:<id>` | `report:<id>` */
  sessionKey: string | null;
  mode?: 'docked' | 'drawer' | 'floating' | 'embedded';
  title?: string;
  subtitle?: string;
  contextHint?: SideQuestionContextHint;
  availableModels?: SideQuestionModelOption[];
  mainModelKey?: string | null;
  initialQuestion?: string | null;
  onInitialQuestionConsumed?: () => void;
  draftAppendText?: string | null;
  onDraftAppendConsumed?: () => void;
  pendingQuoteToAdd?: SideQuoteReference | null;
  onPendingQuoteConsumed?: () => void;
  onTemplateApplied?: (updated: ApiReportTemplate) => void;
  onReportUpdated?: (updated: ApiProjectReportDetail) => void;
  onReportAutoApplied?: (changedHeading?: string) => void;
  onReportLivePreview?: (payload: {
    markdownContent: string;
    summary: string;
    changedHeading?: string;
  }) => void;
  onClose?: () => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

interface StarterPrompt {
  label: string;
  prompt: string;
}

const ITEMS_CACHE_PREFIX = 'sd_side_q_items:';
const DRAFT_CACHE_PREFIX = 'sd_side_q_draft:';
const MODEL_OVERRIDE_PREFIX = 'sd_side_q_model:';
const ACTIVE_THREAD_PREFIX = 'sd_side_q_active_thread:';

function generateThreadKey(scopeKey: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return `${scopeKey}${THREAD_SEP}${rand}`;
}

function getScopeType(
  scopeKey: string | null,
): 'conv' | 'finding' | 'fact' | 'template' | 'report' | 'other' {
  if (!scopeKey) return 'other';
  if (scopeKey.startsWith('conv:')) return 'conv';
  if (scopeKey.startsWith('finding:')) return 'finding';
  if (scopeKey.startsWith('fact:')) return 'fact';
  if (scopeKey.startsWith('template:')) return 'template';
  if (scopeKey.startsWith('report:')) return 'report';
  return 'other';
}

function readCachedActiveThread(scopeKey: string): string | null {
  try {
    const val = window.localStorage.getItem(`${ACTIVE_THREAD_PREFIX}${scopeKey}`);
    if (!val) return null;
    if (val === scopeKey || val.startsWith(`${scopeKey}${THREAD_SEP}`)) return val;
    return null;
  } catch {
    return null;
  }
}

function writeCachedActiveThread(scopeKey: string, threadKey: string | null) {
  try {
    if (threadKey) {
      window.localStorage.setItem(`${ACTIVE_THREAD_PREFIX}${scopeKey}`, threadKey);
    } else {
      window.localStorage.removeItem(`${ACTIVE_THREAD_PREFIX}${scopeKey}`);
    }
  } catch {
    // ignore storage errors
  }
}

function readCachedModelOverride(scopeKey: string): string | null {
  try {
    return window.localStorage.getItem(`${MODEL_OVERRIDE_PREFIX}${scopeKey}`) || null;
  } catch {
    return null;
  }
}

function writeCachedModelOverride(scopeKey: string, modelKey: string | null) {
  try {
    if (modelKey) {
      window.localStorage.setItem(`${MODEL_OVERRIDE_PREFIX}${scopeKey}`, modelKey);
    } else {
      window.localStorage.removeItem(`${MODEL_OVERRIDE_PREFIX}${scopeKey}`);
    }
  } catch {
    // ignore storage errors
  }
}

function readCachedItems(threadKey: string): ApiSideQuestionItem[] {
  try {
    const raw = window.localStorage.getItem(`${ITEMS_CACHE_PREFIX}${threadKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCachedItems(threadKey: string, items: ApiSideQuestionItem[]) {
  try {
    if (items.length === 0) {
      window.localStorage.removeItem(`${ITEMS_CACHE_PREFIX}${threadKey}`);
    } else {
      window.localStorage.setItem(
        `${ITEMS_CACHE_PREFIX}${threadKey}`,
        JSON.stringify(items.slice(-50)),
      );
    }
  } catch {
    // ignore quota errors
  }
}

function readCachedDraft(threadKey: string): string {
  try {
    return window.localStorage.getItem(`${DRAFT_CACHE_PREFIX}${threadKey}`) ?? '';
  } catch {
    return '';
  }
}

function writeCachedDraft(threadKey: string, draft: string) {
  try {
    if (draft) {
      window.localStorage.setItem(`${DRAFT_CACHE_PREFIX}${threadKey}`, draft);
    } else {
      window.localStorage.removeItem(`${DRAFT_CACHE_PREFIX}${threadKey}`);
    }
  } catch {
    // ignore quota errors
  }
}

function formatSeverityLabel(severity?: string): { text: string; className: string } | null {
  if (!severity) return null;
  const s = severity.toLowerCase();
  if (s === 'critical') {
    return {
      text: '严重',
      className: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70',
    };
  }
  if (s === 'high') {
    return {
      text: '高危',
      className: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/60 dark:text-orange-300 dark:border-orange-800/70',
    };
  }
  if (s === 'medium') {
    return {
      text: '中危',
      className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70',
    };
  }
  if (s === 'low') {
    return {
      text: '低危',
      className: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/70',
    };
  }
  return {
    text: '信息',
    className: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  };
}

function formatRelativeTime(iso: string): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

function getStarterPrompts(
  scopeType: 'conv' | 'finding' | 'fact' | 'template' | 'report' | 'other',
): StarterPrompt[] {
  if (scopeType === 'report') {
    return [
      {
        label: '按模板生成完整初稿',
        prompt: '请严格按照当前绑定的报告模板规范与项目已确认漏洞，生成一份完整、结构清晰的安全评估报告初稿。',
      },
      {
        label: '精简管理层摘要',
        prompt: '请将管理层摘要改写得更面向业务和管理层，提炼核心业务风险与前 3 项优先整改建议（控制在 300 字内）。',
      },
      {
        label: '合并同类低危漏洞',
        prompt: '请排查当前报告中的同类低危/配置类漏洞，将其合并为更紧凑的条目以提升报告阅读体验。',
      },
      {
        label: '检查缺证据与敏感脱敏',
        prompt: '请对当前报告做一次交付前体检：指出缺少证据或复现步骤的高中危项，并检查是否存在需要脱敏的真实凭据、Token 或内网敏感信息。',
      },
    ];
  }
  if (scopeType === 'template') {
    return [
      {
        label: '全面优化内容规范',
        prompt: '请审阅当前报告模板的结构与内容规范，整理出一份更清晰、可直接执行的 Markdown 编写规范草案。',
      },
      {
        label: '排查占位符与套版',
        prompt: '请检查模板中的占位符、页眉页脚与 Word 套版字段映射是否存在重复、遗漏或绑定不当的问题，并给出修订草案。',
      },
      {
        label: '统一漏洞章节口径',
        prompt: '请优化漏洞详情章节的编写规范，统一风险等级口径、证据格式与修复建议结构，生成修订草案。',
      },
      {
        label: '按实测反馈修订',
        prompt: '请结合历史出稿实测反馈中的问题逐条优化当前模板规范与套版配置，并生成可应用的修订草案。',
      },
    ];
  }
  if (scopeType === 'finding') {
    return [
      {
        label: '解释漏洞原理',
        prompt: '请通俗解释这个漏洞的根本成因、触发条件与安全风险。',
      },
      {
        label: '核查证据与复现',
        prompt: '请核查当前漏洞的验证证据和复现步骤是否完整，有哪些可补充的细节？',
      },
      {
        label: '起草修复方案',
        prompt: '请针对这个漏洞给出可直接落地的代码或配置修复方案，以及回归验证方法。',
      },
      {
        label: '评估利用链影响',
        prompt: '请分析这个漏洞的真实业务影响，以及是否可与项目内其他发现串联利用。',
      },
    ];
  }
  if (scopeType === 'fact') {
    return [
      {
        label: '解读节点证据',
        prompt: '请结合这个图谱节点的详情与上下游关系，解读它的核心安全含义。',
      },
      {
        label: '推导下一步利用',
        prompt: '基于当前节点和关联线索，下一步最值得深入验证的攻击面是什么？',
      },
      {
        label: '排查关联风险',
        prompt: '请核查该节点周围的关联节点和项目情报，是否存在被忽略的风险点？',
      },
      {
        label: '评估升级漏洞',
        prompt: '当前节点的证据是否足够形成可报告漏洞？还缺哪一步验真？',
      },
    ];
  }
  return [
    {
      label: '总结当前进展',
      prompt: '请简要总结目前主对话的测试进展、已确认发现与当前卡点。',
    },
    {
      label: '排查最近报错',
      prompt: '请查看最近的工具调用与报错日志，帮我定位失败原因和规避建议。',
    },
    {
      label: '梳理高危风险',
      prompt: '结合当前项目已发现的漏洞和情报线索，按优先级梳理最值得深挖的点。',
    },
    {
      label: '检查遗漏攻击面',
      prompt: '对照项目测试目标与授权范围，目前还有哪些关键攻击面尚未覆盖？',
    },
  ];
}

export const SideQuestionPanel: React.FC<SideQuestionPanelProps> = ({
  open,
  sessionKey: scopeKey,
  mode = 'docked',
  title,
  subtitle,
  contextHint,
  availableModels,
  mainModelKey,
  initialQuestion,
  onInitialQuestionConsumed,
  draftAppendText,
  onDraftAppendConsumed,
  pendingQuoteToAdd,
  onPendingQuoteConsumed,
  onTemplateApplied,
  onReportUpdated,
  onReportAutoApplied,
  onReportLivePreview,
  onClose,
  onToast,
}) => {
  const scopeType = getScopeType(scopeKey);
  const resolvedTitle =
    title ??
    (scopeType === 'finding'
      ? '漏洞 AI 追问'
      : scopeType === 'fact'
        ? '图谱节点 AI 追问'
        : scopeType === 'template'
          ? '报告模板 AI 优化'
          : scopeType === 'report'
            ? '报告 AI 助手'
            : '旁路问答');
  const resolvedHeaderSubtitle =
    subtitle ??
    (scopeType === 'finding'
      ? '结合当前漏洞详情与项目证据独立解答'
      : scopeType === 'fact'
        ? '结合当前图谱节点与关联关系独立解答'
        : scopeType === 'template'
          ? '对话打磨内容规范与 Word 套版，支持一键应用与回滚'
          : scopeType === 'report'
            ? '多轮对话生成与局部润色，实时同步右侧报告'
            : '基于主对话只读快照独立作答，不干扰主任务');

  const [activeThreadKey, setActiveThreadKey] = useState<string | null>(() => {
    if (!scopeKey) return null;
    return readCachedActiveThread(scopeKey) ?? generateThreadKey(scopeKey);
  });
  const [threads, setThreads] = useState<ApiSideQuestionThread[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(false);
  const [contextMeta, setContextMeta] = useState<ApiSideQuestionContextMeta | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [floatingExpanded, setFloatingExpanded] = useState(false);

  const [items, setItems] = useState<ApiSideQuestionItem[]>(() =>
    activeThreadKey ? readCachedItems(activeThreadKey) : [],
  );
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [draft, setDraft] = useState(() => (activeThreadKey ? readCachedDraft(activeThreadKey) : ''));
  const [pendingAttachments, setPendingAttachments] = useState<PendingSideAttachment[]>([]);
  const [pendingQuotes, setPendingQuotes] = useState<SideQuoteReference[]>([]);
  const [draggingOver, setDraggingOver] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ url: string; filename: string } | null>(null);
  const [fetchedModels, setFetchedModels] = useState<SideQuestionModelOption[]>([]);
  const [modelOverrideKey, setModelOverrideKey] = useState<string | null>(() =>
    scopeKey ? readCachedModelOverride(scopeKey) : null,
  );
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [deleteTargetThread, setDeleteTargetThread] = useState<ApiSideQuestionThread | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);
  const [applyingDraftItemId, setApplyingDraftItemId] = useState<string | null>(null);
  const [expandedDraftItemId, setExpandedDraftItemId] = useState<string | null>(null);
  const [liveStream, setLiveStream] = useState<SideLiveStreamState | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modelPickerRef = useRef<HTMLDivElement | null>(null);
  const consumedRef = useRef<string | null>(null);
  const manualNewThreadRef = useRef<boolean>(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const submittingRef = useRef<boolean>(false);
  const activeThreadKeyRef = useRef<string | null>(activeThreadKey);
  activeThreadKeyRef.current = activeThreadKey;
  const { onCompositionStart, onCompositionEnd, isImeEvent } = useImeGuard();

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  // Auto-scroll smoothly while streaming if user is already near bottom
  useEffect(() => {
    if (!liveStream) return;
    const el = listRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distFromBottom < 140) {
      el.scrollTop = el.scrollHeight;
    }
  }, [liveStream?.content, liveStream?.timeline]);

  const hasBackgroundRunning = useMemo(
    () => !submitting && items.some((it) => it.status === 'running' || it.status === 'pending'),
    [submitting, items],
  );
  const isGenerating = submitting || hasBackgroundRunning;

  const handleStopStreaming = useCallback(() => {
    abortControllerRef.current?.abort();
    if (activeThreadKey) {
      void apiClient
        .post(`/api/v1/side-questions/${encodeURIComponent(activeThreadKey)}/stop`, {})
        .catch(() => {});
    }
  }, [activeThreadKey]);

  const handleAddQuoteReference = useCallback(
    (payload: { text: string; note?: string }) => {
      const cleaned = payload.text.trim();
      if (!cleaned) return;
      const trimmedNote = payload.note?.trim();
      setHistoryOpen(false);
      setPendingQuotes((prev) => [
        ...prev.slice(-4),
        {
          id: `sq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          text: cleaned.slice(0, 4000),
          ...(trimmedNote ? { note: trimmedNote.slice(0, 1000) } : {}),
        },
      ]);
      requestAnimationFrame(() => textareaRef.current?.focus());
    },
    [],
  );

  const modelsList = useMemo(
    () => (availableModels && availableModels.length > 0 ? availableModels : fetchedModels),
    [availableModels, fetchedModels],
  );

  // Lazily fetch enabled providers/models when caller didn't pass availableModels
  useEffect(() => {
    if (!open || (availableModels && availableModels.length > 0) || fetchedModels.length > 0) return;
    let alive = true;
    void apiClient
      .get<{ data?: ApiProvider[] }>('/api/v1/providers')
      .then((res) => {
        if (!alive) return;
        const list: SideQuestionModelOption[] = [];
        for (const p of res.data ?? []) {
          if (!p.enabled) continue;
          for (const m of p.models ?? []) {
            if (m.enabled === false) continue;
            list.push({
              providerId: p.id,
              providerName: p.name,
              modelId: m.id,
              modelName: m.alias || m.id,
              isDefault: Boolean(p.isDefault && m.isDefault),
            });
          }
        }
        setFetchedModels(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, availableModels, fetchedModels.length]);

  useEffect(() => {
    if (!modelPickerOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (modelPickerRef.current && !modelPickerRef.current.contains(e.target as Node)) {
        setModelPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [modelPickerOpen]);

  const mainModelOption = useMemo(() => {
    if (!mainModelKey) return null;
    return modelsList.find((m) => `${m.providerId}::${m.modelId}` === mainModelKey) ?? null;
  }, [modelsList, mainModelKey]);

  const defaultWorkspaceModel = useMemo(
    () => modelsList.find((m) => m.isDefault) ?? modelsList[0] ?? null,
    [modelsList],
  );

  const effectiveModel = useMemo(() => {
    if (modelOverrideKey) {
      const matched = modelsList.find((m) => `${m.providerId}::${m.modelId}` === modelOverrideKey);
      if (matched) return matched;
    }
    return mainModelOption ?? defaultWorkspaceModel;
  }, [modelOverrideKey, modelsList, mainModelOption, defaultWorkspaceModel]);

  const isFollowingMain = Boolean(mainModelOption && !modelOverrideKey);

  const loadThreadMessages = useCallback(
    async (threadKey: string) => {
      if (submittingRef.current && threadKey === activeThreadKeyRef.current) {
        return;
      }
      setLoading(true);
      try {
        const res = await apiClient.get<{
          items?: ApiSideQuestionItem[];
          data?: ApiSideQuestionItem[];
          contextMeta?: ApiSideQuestionContextMeta;
        }>(`/api/v1/side-questions/${encodeURIComponent(threadKey)}`);
        if (threadKey !== activeThreadKeyRef.current) return;
        if (submittingRef.current) return;
        const nextItems = res.items ?? res.data ?? [];
        setItems(nextItems);
        writeCachedItems(threadKey, nextItems);
        if (res.contextMeta) {
          setContextMeta(res.contextMeta);
        }
      } catch (err) {
        if (threadKey !== activeThreadKeyRef.current) return;
        const msg = err instanceof ApiError ? err.message : '加载旁路问答历史失败';
        onToast({ variant: 'error', title: '加载失败', message: msg });
      } finally {
        setLoading(false);
      }
    },
    [onToast],
  );

  const loadThreads = useCallback(
    async (targetScopeKey: string, opts?: { autoSelectLatest?: boolean; silent?: boolean }) => {
      if (!opts?.silent) setThreadsLoading(true);
      try {
        const res = await apiClient.get<{
          scopeKey: string;
          threads: ApiSideQuestionThread[];
          contextMeta?: ApiSideQuestionContextMeta;
        }>(`/api/v1/side-questions/threads?scope=${encodeURIComponent(targetScopeKey)}`);
        const list = res.threads ?? [];
        setThreads(list);
        if (res.contextMeta) {
          setContextMeta(res.contextMeta);
        }
        if (opts?.autoSelectLatest && !manualNewThreadRef.current && !submittingRef.current) {
          const cached = readCachedActiveThread(targetScopeKey);
          const matchedCached = cached && list.some((t) => t.sessionKey === cached);
          if (matchedCached && cached) {
            setActiveThreadKey(cached);
          } else if (list.length > 0) {
            const latestKey = list[0]!.sessionKey;
            setActiveThreadKey(latestKey);
            writeCachedActiveThread(targetScopeKey, latestKey);
          }
        }
      } catch {
        // non-blocking metadata load
      } finally {
        if (!opts?.silent) setThreadsLoading(false);
      }
    },
    [],
  );

  // Reset scope state when opening or switching bound scope (finding / fact / conversation)
  useEffect(() => {
    if (!open || !scopeKey) return;
    manualNewThreadRef.current = false;
    setHistoryOpen(false);
    setContextMeta(null);
    setModelPickerOpen(false);
    setDeleteTargetThread(null);
    setPendingAttachments([]);
    setModelOverrideKey(readCachedModelOverride(scopeKey));

    // Reuse current activeThreadKey if it already belongs to this scope (prevents generating a
    // second key on mount while initialQuestion starts streaming on the first key).
    const currentKey = activeThreadKeyRef.current;
    const currentMatchesScope =
      Boolean(currentKey) &&
      (currentKey === scopeKey || currentKey!.startsWith(`${scopeKey}::t-`));
    const initialKey = currentMatchesScope
      ? currentKey!
      : (readCachedActiveThread(scopeKey) ?? generateThreadKey(scopeKey));
    if (initialKey !== currentKey) {
      setActiveThreadKey(initialKey);
    }
    setItems(readCachedItems(initialKey));
    setDraft(readCachedDraft(initialKey));
    void loadThreads(scopeKey, { autoSelectLatest: true });
  }, [open, scopeKey, loadThreads]);

  // Fetch messages whenever activeThreadKey changes
  useEffect(() => {
    if (!open || !activeThreadKey) return;
    setItems(readCachedItems(activeThreadKey));
    setDraft(readCachedDraft(activeThreadKey));
    setPendingAttachments([]);
    void loadThreadMessages(activeThreadKey);
  }, [open, activeThreadKey, loadThreadMessages]);

  // Background-safe generation recovery: if user switched away or refreshed while a report task was running,
  // gently poll until the background run finishes and auto-sync the right report preview.
  useEffect(() => {
    if (!open || !activeThreadKey || !scopeKey || !hasBackgroundRunning) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void apiClient
        .get<{ items?: ApiSideQuestionItem[]; data?: ApiSideQuestionItem[] }>(
          `/api/v1/side-questions/${encodeURIComponent(activeThreadKey)}`,
        )
        .then((res) => {
          if (cancelled) return;
          const nextItems = res.items ?? res.data ?? [];
          setItems(nextItems);
          writeCachedItems(activeThreadKey, nextItems);
          const stillRunning = nextItems.some(
            (it) => it.status === 'running' || it.status === 'pending',
          );
          if (!stillRunning) {
            void loadThreads(scopeKey, { silent: true });
            const last = nextItems[nextItems.length - 1];
            if (
              scopeType === 'report' ||
              last?.modelMeta?.reportDraft?.autoApplied ||
              last?.modelMeta?.reportFieldsUpdated
            ) {
              onReportAutoApplied?.(last?.modelMeta?.reportDraft?.changedHeading);
            }
          }
        })
        .catch(() => {});
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, activeThreadKey, scopeKey, scopeType, hasBackgroundRunning, loadThreads, onReportAutoApplied]);

  const handleStartNewThread = useCallback(() => {
    if (!scopeKey || submitting) return;
    manualNewThreadRef.current = true;
    const nextKey = generateThreadKey(scopeKey);
    setActiveThreadKey(nextKey);
    writeCachedActiveThread(scopeKey, nextKey);
    setItems([]);
    setDraft('');
    setPendingAttachments([]);
    setHistoryOpen(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [scopeKey, submitting]);

  const handleSelectThread = useCallback(
    (threadKey: string) => {
      if (!scopeKey || submitting) return;
      manualNewThreadRef.current = false;
      setActiveThreadKey(threadKey);
      writeCachedActiveThread(scopeKey, threadKey);
      setHistoryOpen(false);
    },
    [scopeKey, submitting],
  );

  const handleDeleteThread = async () => {
    if (!scopeKey || !deleteTargetThread || deleting) return;
    const targetKey = deleteTargetThread.sessionKey;
    setDeleting(true);
    try {
      await apiClient.delete(`/api/v1/side-questions/${encodeURIComponent(targetKey)}`);
      writeCachedItems(targetKey, []);
      writeCachedDraft(targetKey, '');
      const remaining = threads.filter((t) => t.sessionKey !== targetKey);
      setThreads(remaining);
      setDeleteTargetThread(null);

      if (activeThreadKey === targetKey) {
        if (remaining.length > 0) {
          const nextKey = remaining[0]!.sessionKey;
          manualNewThreadRef.current = false;
          setActiveThreadKey(nextKey);
          writeCachedActiveThread(scopeKey, nextKey);
        } else {
          manualNewThreadRef.current = true;
          const freshKey = generateThreadKey(scopeKey);
          setActiveThreadKey(freshKey);
          writeCachedActiveThread(scopeKey, freshKey);
          setItems([]);
          setDraft('');
          setPendingAttachments([]);
          setHistoryOpen(false);
        }
      }
      onToast({ variant: 'success', title: '已删除对话记录', message: '该条追问记录已永久移除。' });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '删除失败';
      onToast({ variant: 'error', title: '删除失败', message: msg });
    } finally {
      setDeleting(false);
    }
  };

  const uploadFiles = useCallback(
    async (fileList: File[]) => {
      if (!activeThreadKey || fileList.length === 0) return;
      const availableSlots = Math.max(0, MAX_SIDE_ATTACHMENTS - pendingAttachments.length);
      if (availableSlots === 0) {
        onToast({
          variant: 'info',
          title: '附件数量已达上限',
          message: `单次提问最多附带 ${MAX_SIDE_ATTACHMENTS} 个附件。`,
        });
        return;
      }
      const picked = fileList.slice(0, availableSlots);
      if (fileList.length > availableSlots) {
        onToast({
          variant: 'info',
          title: '部分附件未添加',
          message: `单次最多支持 ${MAX_SIDE_ATTACHMENTS} 个附件，已自动选取前 ${availableSlots} 个。`,
        });
      }
      for (const file of picked) {
        if (file.size > MAX_SIDE_ATTACHMENT_BYTES) {
          onToast({
            variant: 'error',
            title: '文件过大',
            message: `${file.name} 超过 10 MB 限制。`,
          });
          continue;
        }
        const localId = `side-att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setPendingAttachments((prev) => [...prev, { localId, file, uploading: true }]);
        try {
          const body = new FormData();
          body.append('file', file);
          const meta = await apiClient.json<ApiSideQuestionAttachment>(
            `/api/v1/side-questions/${encodeURIComponent(activeThreadKey)}/attachments`,
            { method: 'POST', body },
          );
          setPendingAttachments((prev) =>
            prev.map((item) =>
              item.localId === localId ? { ...item, meta, uploading: false } : item,
            ),
          );
        } catch (err) {
          setPendingAttachments((prev) => prev.filter((item) => item.localId !== localId));
          const msg = err instanceof ApiError ? err.message : '附件上传失败';
          onToast({ variant: 'error', title: '上传失败', message: msg });
        }
      }
    },
    [activeThreadKey, pendingAttachments.length, onToast],
  );

  useEffect(() => {
    if (activeThreadKey) {
      writeCachedDraft(activeThreadKey, draft);
    }
  }, [activeThreadKey, draft]);

  useEffect(() => {
    if (!historyOpen && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [items, submitting, historyOpen]);

  const isUploadingAttachments = pendingAttachments.some((a) => a.uploading);

  const submitQuestion = useCallback(
    async (questionText: string) => {
      const trimmed = questionText.trim();
      const readyAttachments = pendingAttachments
        .filter((a) => !a.uploading && a.meta)
        .map((a) => a.meta!);
      const activeQuotes = pendingQuotes;
      if (!activeThreadKey || !scopeKey || submitting || isUploadingAttachments) return;
      if (!trimmed && readyAttachments.length === 0 && activeQuotes.length === 0) return;

      const quotePrefix = activeQuotes
        .map((q) => {
          const quotedLines = q.text
            .split(/\r?\n/)
            .map((line) => `> ${line}`)
            .join('\n');
          return q.note
            ? `${quotedLines}\n（针对以上引用：${q.note}）`
            : quotedLines;
        })
        .join('\n\n');

      const composedQuestion = quotePrefix
        ? trimmed
          ? `${quotePrefix}\n\n${trimmed}`
          : activeQuotes.some((q) => q.note)
            ? quotePrefix
            : `${quotePrefix}\n\n请针对以上引用片段进行修改或说明。`
        : trimmed;

      if (composedQuestion.length > SIDE_QUESTION_MAX_CHARS) {
        onToast({
          variant: 'error',
          title: '问题内容过长',
          message: `单次提问最多支持 ${SIDE_QUESTION_MAX_CHARS.toLocaleString()} 字符，请点击下方「转 .txt」将其转为附件上传。`,
        });
        return;
      }

      const displayQuestion =
        composedQuestion || `请分析我上传的 ${readyAttachments.length} 个附件内容。`;
      setHistoryOpen(false);
      submittingRef.current = true;
      setSubmitting(true);
      manualNewThreadRef.current = false;
      writeCachedActiveThread(scopeKey, activeThreadKey);

      const optimisticId = `tmp-${Date.now()}`;
      setItems((prev) => [
        ...prev,
        {
          id: optimisticId,
          sessionKey: activeThreadKey,
          question: displayQuestion,
          answer: '',
          status: 'running',
          attachments: readyAttachments,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]);
      setDraft('');
      setPendingAttachments([]);
      setPendingQuotes([]);
      writeCachedDraft(activeThreadKey, '');

      const controller = new AbortController();
      abortControllerRef.current = controller;
      const streamStartedAtMs = Date.now();
      let liveTimeline: ApiSideTimelineEntry[] = [];
      let activeThoughtIdx: number | null = null;
      let activeThoughtStartMs: number | null = null;
      let accContent = '';

      setLiveStream({
        itemId: optimisticId,
        startedAtMs: streamStartedAtMs,
        timeline: [],
        isThinking: false,
        content: '',
      });

      const closeActiveThought = () => {
        if (activeThoughtIdx !== null && activeThoughtStartMs !== null) {
          const entry = liveTimeline[activeThoughtIdx];
          if (entry && entry.kind === 'thought') {
            const deltaMs = Math.max(0, Date.now() - activeThoughtStartMs);
            liveTimeline = liveTimeline.map((e, i) =>
              i === activeThoughtIdx && e.kind === 'thought'
                ? { ...e, durationMs: (e.durationMs ?? 0) + deltaMs }
                : e,
            );
          }
        }
        activeThoughtIdx = null;
        activeThoughtStartMs = null;
      };

      const syncLiveState = (isThinking: boolean) => {
        setLiveStream((prev) =>
          prev && prev.itemId === optimisticId
            ? {
                ...prev,
                timeline: [...liveTimeline],
                isThinking,
                content: accContent,
              }
            : prev,
        );
      };

      try {
        const response = await apiClient.request(
          `/api/v1/side-questions/${encodeURIComponent(activeThreadKey)}/stream`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'text/event-stream',
            },
            body: JSON.stringify({
              question: composedQuestion,
              ...(readyAttachments.length > 0
                ? { attachmentIds: readyAttachments.map((a) => a.id) }
                : {}),
              ...(effectiveModel
                ? { providerId: effectiveModel.providerId, modelId: effectiveModel.modelId }
                : {}),
            }),
            signal: controller.signal,
          },
        );

        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        let finalItem: ApiSideQuestionItem | null = null;
        let streamErrorMsg: string | null = null;

        if (contentType.includes('text/event-stream') && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let currentEvent = 'message';
          let dataLines: string[] = [];

          const handleSseEvent = (evName: string, rawData: string) => {
            if (!rawData) return;
            let payload: Record<string, unknown>;
            try {
              payload = JSON.parse(rawData) as Record<string, unknown>;
            } catch {
              return;
            }
            const type = evName !== 'message' ? evName : String(payload.type ?? '');
            if (type === 'step_start') {
              closeActiveThought();
              syncLiveState(false);
            } else if (type === 'reasoning_delta' && typeof payload.delta === 'string') {
              if (activeThoughtIdx === null) {
                activeThoughtStartMs = Date.now();
                activeThoughtIdx = liveTimeline.length;
                liveTimeline = [
                  ...liveTimeline,
                  {
                    kind: 'thought',
                    id: `live-thought-${activeThoughtIdx}`,
                    text: payload.delta,
                  },
                ];
              } else {
                const idx = activeThoughtIdx;
                liveTimeline = liveTimeline.map((e, i) =>
                  i === idx && e.kind === 'thought' ? { ...e, text: e.text + payload.delta } : e,
                );
              }
              syncLiveState(true);
            } else if (type === 'content_delta' && typeof payload.delta === 'string') {
              closeActiveThought();
              accContent += payload.delta;
              syncLiveState(false);
            } else if (type === 'tool_start' && typeof payload.name === 'string') {
              closeActiveThought();
              // Promote any intermediate text emitted before tool calls into timeline narration
              if (accContent.trim()) {
                liveTimeline = [
                  ...liveTimeline,
                  {
                    kind: 'narration',
                    id: `live-narration-${liveTimeline.length}`,
                    text: accContent.trim(),
                  },
                ];
                accContent = '';
              }
              const callId =
                typeof payload.callId === 'string' && payload.callId
                  ? payload.callId
                  : `live-tool-${liveTimeline.length}`;
              liveTimeline = [
                ...liveTimeline,
                {
                  kind: 'tool',
                  id: callId,
                  name: payload.name,
                  status: 'running',
                },
              ];
              syncLiveState(false);
            } else if (type === 'tool_end' && typeof payload.name === 'string') {
              const callId = typeof payload.callId === 'string' ? payload.callId : '';
              const nextStatus = payload.ok ? 'success' : 'failed';
              const toolDurationMs =
                typeof payload.durationMs === 'number' ? payload.durationMs : undefined;
              let updated = false;
              liveTimeline = liveTimeline.map((e) => {
                if (!updated && e.kind === 'tool' && callId && e.id === callId) {
                  updated = true;
                  return { ...e, status: nextStatus, durationMs: toolDurationMs };
                }
                return e;
              });
              if (!updated) {
                for (let i = liveTimeline.length - 1; i >= 0; i -= 1) {
                  const e = liveTimeline[i];
                  if (e && e.kind === 'tool' && e.status === 'running' && e.name === payload.name) {
                    liveTimeline = liveTimeline.map((item, idx) =>
                      idx === i && item.kind === 'tool'
                        ? { ...item, status: nextStatus, durationMs: toolDurationMs }
                        : item,
                    );
                    break;
                  }
                }
              }
              syncLiveState(false);
            } else if (
              type === 'report_preview_updated' &&
              typeof payload.markdownContent === 'string'
            ) {
              onReportLivePreview?.({
                markdownContent: payload.markdownContent,
                summary: typeof payload.summary === 'string' ? payload.summary : '',
                changedHeading:
                  typeof payload.changedHeading === 'string' ? payload.changedHeading : undefined,
              });
            } else if (type === 'done' && payload.item && typeof payload.item === 'object') {
              closeActiveThought();
              finalItem = payload.item as ApiSideQuestionItem;
            } else if (type === 'error') {
              closeActiveThought();
              streamErrorMsg =
                typeof payload.message === 'string' && payload.message
                  ? payload.message
                  : '旁路提问失败';
            }
          };

          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split(/\r?\n/);
              buffer = lines.pop() ?? '';
              for (const line of lines) {
                if (line === '') {
                  if (dataLines.length > 0) {
                    handleSseEvent(currentEvent, dataLines.join('\n'));
                    dataLines = [];
                  }
                  currentEvent = 'message';
                  continue;
                }
                if (line.startsWith(':')) continue;
                const colonIdx = line.indexOf(':');
                const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
                let val = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
                if (val.startsWith(' ')) val = val.slice(1);
                if (field === 'event') currentEvent = val || 'message';
                else if (field === 'data') dataLines.push(val);
              }
            }
            if (dataLines.length > 0) {
              handleSseEvent(currentEvent, dataLines.join('\n'));
            }
          } finally {
            try {
              reader.releaseLock();
            } catch {
              // ignore
            }
          }
        } else {
          finalItem = (await response.json()) as ApiSideQuestionItem;
        }

        if (finalItem) {
          const resolved = finalItem;
          setItems((prev) => {
            const next = prev.map((it) => (it.id === optimisticId ? resolved : it));
            writeCachedItems(activeThreadKey, next);
            return next;
          });
          if (resolved.modelMeta?.reportDraft?.autoApplied || resolved.modelMeta?.reportFieldsUpdated) {
            onReportAutoApplied?.(resolved.modelMeta?.reportDraft?.changedHeading);
          }
          void loadThreads(scopeKey, { silent: true });
        } else if (streamErrorMsg) {
          throw new Error(streamErrorMsg);
        } else {
          // Stream closed unexpectedly without done event — sync from server
          await loadThreadMessages(activeThreadKey);
          void loadThreads(scopeKey, { silent: true });
        }
      } catch (err) {
        closeActiveThought();
        const isAbort =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.name === 'AbortError');
        if (isAbort) {
          const partialText = accContent.trim();
          const stoppedTimeline: ApiSideTimelineEntry[] = liveTimeline.map((e) =>
            e.kind === 'tool' && e.status === 'running' ? { ...e, status: 'failed' as const } : e,
          );
          const totalDurationMs = Math.max(0, Date.now() - streamStartedAtMs);
          setItems((prev) => {
            const next = prev.map((it) =>
              it.id === optimisticId
                ? partialText
                  ? {
                      ...it,
                      status: 'completed' as const,
                      answer: `${partialText}\n\n*（已手动停止生成）*`,
                      modelMeta: {
                        ...(it.modelMeta ?? {}),
                        ...(stoppedTimeline.length > 0 ? { timeline: stoppedTimeline } : {}),
                        durationMs: totalDurationMs,
                        aborted: true,
                      },
                    }
                  : {
                      ...it,
                      status: 'failed' as const,
                      error: '已手动停止生成',
                      modelMeta: {
                        ...(it.modelMeta ?? {}),
                        ...(stoppedTimeline.length > 0 ? { timeline: stoppedTimeline } : {}),
                        durationMs: totalDurationMs,
                        aborted: true,
                      },
                    }
                : it,
            );
            writeCachedItems(activeThreadKey, next);
            return next;
          });
          void loadThreads(scopeKey, { silent: true });
        } else {
          const msg =
            err instanceof ApiError
              ? err.message
              : err instanceof Error
                ? err.message
                : '旁路提问失败';
          setItems((prev) => {
            const next = prev.map((it) =>
              it.id === optimisticId ? { ...it, status: 'failed' as const, error: msg } : it,
            );
            writeCachedItems(activeThreadKey, next);
            return next;
          });
          onToast({ variant: 'error', title: '旁路提问失败', message: msg });
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setLiveStream((prev) => (prev?.itemId === optimisticId ? null : prev));
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [
      activeThreadKey,
      scopeKey,
      submitting,
      isUploadingAttachments,
      pendingAttachments,
      pendingQuotes,
      effectiveModel,
      loadThreadMessages,
      loadThreads,
      onReportAutoApplied,
      onReportLivePreview,
      onToast,
    ],
  );

  useEffect(() => {
    if (!open || !pendingQuoteToAdd) return;
    handleAddQuoteReference(pendingQuoteToAdd);
    onPendingQuoteConsumed?.();
  }, [open, pendingQuoteToAdd, handleAddQuoteReference, onPendingQuoteConsumed]);

  useEffect(() => {
    if (open && activeThreadKey && initialQuestion && consumedRef.current !== initialQuestion) {
      consumedRef.current = initialQuestion;
      onInitialQuestionConsumed?.();
      void submitQuestion(initialQuestion);
    }
  }, [open, activeThreadKey, initialQuestion, onInitialQuestionConsumed, submitQuestion]);

  useEffect(() => {
    if (!open || !draftAppendText) return;
    setHistoryOpen(false);
    setDraft((prev) => (prev.trim() ? `${prev.trim()}\n\n${draftAppendText}` : draftAppendText));
    onDraftAppendConsumed?.();
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [open, draftAppendText, onDraftAppendConsumed]);

  const handleApplyReportDraft = useCallback(
    async (itemId: string, draftData: ApiSideReportDraft) => {
      if (!activeThreadKey || applyingDraftItemId) return;
      setApplyingDraftItemId(itemId);
      try {
        const updated = await apiClient.post<ApiProjectReportDetail>(
          `/api/v1/reports/${encodeURIComponent(draftData.reportId)}/apply-side-draft`,
          {
            summary: draftData.summary,
            markdownContent: draftData.markdownContent,
            requestId: itemId,
          },
        );
        const appliedAt = new Date().toISOString();
        setItems((prev) => {
          const next = prev.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  modelMeta: {
                    ...(it.modelMeta ?? {}),
                    reportDraft: {
                      ...draftData,
                      appliedAt,
                    },
                  },
                }
              : it,
          );
          writeCachedItems(activeThreadKey, next);
          return next;
        });
        onReportUpdated?.(updated);
        onToast({
          variant: 'success',
          title: '已更新报告内容',
          message: '修订已应用至右侧报告，可随时在「历史」中恢复。',
        });
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : '应用报告修订失败';
        onToast({ variant: 'error', title: '应用失败', message: msg });
      } finally {
        setApplyingDraftItemId(null);
      }
    },
    [activeThreadKey, applyingDraftItemId, onReportUpdated, onToast],
  );

  const handleApplyTemplateDraft = useCallback(
    async (itemId: string, draftData: ApiSideTemplateDraft) => {
      if (!activeThreadKey || applyingDraftItemId) return;
      setApplyingDraftItemId(itemId);
      try {
        const updated = await apiClient.post<ApiReportTemplate>(
          `/api/v1/report-templates/${encodeURIComponent(draftData.templateId)}/apply-side-draft`,
          {
            summary: draftData.summary,
            ...(draftData.markdownSpec !== undefined
              ? { markdownSpec: draftData.markdownSpec }
              : {}),
            ...(draftData.hasLayoutChange ? { layout: draftData.layout ?? null } : {}),
            requestId: itemId,
          },
        );
        const appliedAt = new Date().toISOString();
        setItems((prev) => {
          const next = prev.map((it) =>
            it.id === itemId
              ? {
                  ...it,
                  modelMeta: {
                    ...(it.modelMeta ?? {}),
                    templateDraft: {
                      ...draftData,
                      appliedAt,
                    },
                  },
                }
              : it,
          );
          writeCachedItems(activeThreadKey, next);
          return next;
        });
        onTemplateApplied?.(updated);
        onToast({
          variant: 'success',
          title: '已应用修订草案',
          message: `「${updated.title}」已更新，可在「历史版本」中随时回滚。`,
        });
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : '应用修订草案失败';
        onToast({ variant: 'error', title: '应用失败', message: msg });
      } finally {
        setApplyingDraftItemId(null);
      }
    },
    [activeThreadKey, applyingDraftItemId, onTemplateApplied, onToast],
  );

  if (!open || !scopeKey || !activeThreadKey) return null;

  // Derived context display (instant fallback from contextHint, hydrated by server contextMeta)

  const displayBadge =
    contextMeta?.badge ??
    contextHint?.badge ??
    (scopeType === 'finding'
      ? '漏洞'
      : scopeType === 'fact'
        ? '图谱节点'
        : scopeType === 'template'
          ? '报告模板'
          : scopeType === 'report'
            ? '安全报告'
            : '主对话');
  const displayTargetTitle =
    contextMeta?.title ?? contextHint?.title ?? (scopeType === 'conv' ? '当前主对话' : '绑定对象');
  const displaySeverity = formatSeverityLabel(contextMeta?.severity ?? contextHint?.severity);
  const starters = getStarterPrompts(scopeType);
  const ScopeIcon =
    scopeType === 'finding'
      ? ShieldAlert
      : scopeType === 'fact'
        ? GitBranch
        : scopeType === 'template'
          ? FileCode2
          : scopeType === 'report'
            ? FileText
            : MessageSquare;

  const includedSectionsTooltip = (() => {
    const parts: string[] = [];
    if (contextMeta?.projectName) parts.push(`项目：${contextMeta.projectName}`);
    if (contextMeta?.includedSections && contextMeta.includedSections.length > 0) {
      parts.push(`已携带：${contextMeta.includedSections.join('、')}`);
    } else {
      parts.push(`已自动携带当前${displayBadge}上下文`);
    }
    return parts.join(' | ');
  })();

  const panelBody = (
    <div
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault();
          setDraggingOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDraggingOver(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files?.length) {
          e.preventDefault();
          setDraggingOver(false);
          void uploadFiles(Array.from(e.dataTransfer.files));
        }
      }}
      className={`relative flex h-full w-full flex-col overflow-hidden bg-white dark:bg-slate-900 ${
        draggingOver ? 'ring-2 ring-inset ring-brand' : ''
      } ${
        mode === 'embedded'
          ? ''
          : mode === 'drawer'
            ? 'border-l border-slate-200 dark:border-slate-800 shadow-2xl'
            : mode === 'floating'
              ? 'rounded-2xl border border-slate-200/90 dark:border-slate-700/90 shadow-[0_20px_50px_-12px_rgba(15,23,42,0.22),0_4px_16px_-4px_rgba(15,23,42,0.08)] dark:shadow-2xl'
              : 'rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-[0_6px_24px_-6px_rgba(15,23,42,0.09),0_2px_8px_-2px_rgba(15,23,42,0.04)] dark:shadow-xl'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 px-4 py-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand/10 dark:bg-sky-950/70 text-brand dark:text-sky-300">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[13.5px] font-semibold leading-tight text-slate-900 dark:text-slate-100 truncate">
              {resolvedTitle}
            </div>
            <div className="mt-0.5 text-[11px] leading-tight text-slate-400 dark:text-slate-500 truncate">
              {resolvedHeaderSubtitle}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            title={historyOpen ? '返回当前对话' : `历史记录（${threads.length}）`}
            aria-label="切换历史记录"
            className={`relative inline-flex h-7.5 w-7.5 items-center justify-center rounded-lg transition cursor-pointer ${
              historyOpen
                ? 'bg-sky-50 text-brand-text dark:bg-sky-950/70 dark:text-sky-300'
                : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <History className="h-4 w-4" />
            {threads.length > 0 && !historyOpen && (
              <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-slate-200 dark:bg-slate-700 px-1 text-[9px] font-semibold leading-none text-slate-600 dark:text-slate-200">
                {threads.length > 9 ? '9+' : threads.length}
              </span>
            )}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleStartNewThread}
            title="新建对话"
            aria-label="新建对话"
            className="inline-flex h-7.5 w-7.5 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 disabled:opacity-40 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
          </button>
          {mode === 'floating' && (
            <button
              type="button"
              onClick={() => setFloatingExpanded((v) => !v)}
              title={floatingExpanded ? '恢复标准尺寸' : '放大窗口'}
              aria-label={floatingExpanded ? '恢复标准尺寸' : '放大窗口'}
              className="hidden sm:inline-flex h-7.5 w-7.5 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              {floatingExpanded ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          {mode !== 'embedded' && onClose && (
            <button
              type="button"
              onClick={onClose}
              title="关闭"
              aria-label="关闭"
              className="inline-flex h-7.5 w-7.5 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area: History View OR Conversation Stream */}
      {historyOpen ? (
        <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
              历史追问记录（{threads.length}）
            </span>
            <button
              type="button"
              disabled={submitting}
              onClick={handleStartNewThread}
              className="inline-flex items-center gap-1 rounded-lg bg-brand/10 dark:bg-sky-950/70 px-2.5 py-1 text-[11.5px] font-medium text-brand-text dark:text-sky-300 hover:bg-brand/15 transition cursor-pointer disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建对话</span>
            </button>
          </div>

          {threadsLoading && threads.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-[12px] text-slate-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              正在加载历史记录...
            </div>
          ) : threads.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/30 px-4 py-10 text-center">
              <History className="mx-auto mb-2 h-6 w-6 text-slate-300 dark:text-slate-600" />
              <div className="text-[12.5px] font-medium text-slate-600 dark:text-slate-300">
                暂无历史追问记录
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                发送首条问题后，对话会自动保存在这里，支持随时回看与删除。
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {threads.map((th) => {
                const isActive = th.sessionKey === activeThreadKey;
                return (
                  <div
                    key={th.sessionKey}
                    className={`group flex items-start justify-between gap-2 rounded-xl border px-3 py-2.5 transition ${
                      isActive
                        ? 'border-brand/50 bg-sky-50/70 dark:border-sky-700/80 dark:bg-sky-950/40'
                        : 'border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700 hover:bg-slate-50/70 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectThread(th.sessionKey)}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-semibold text-slate-800 dark:text-slate-100">
                          {th.title}
                        </span>
                        {isActive && (
                          <span className="shrink-0 rounded bg-brand/15 dark:bg-sky-900/70 px-1.5 py-0.5 text-[9.5px] font-semibold text-brand-text dark:text-sky-300">
                            当前
                          </span>
                        )}
                      </div>
                      {th.lastPreview && (
                        <div className="mt-1 line-clamp-1 text-[11px] text-slate-500 dark:text-slate-400">
                          {th.lastPreview}
                        </div>
                      )}
                      <div className="mt-1.5 flex items-center gap-2 text-[10.5px] text-slate-400">
                        <span>{th.messageCount} 轮问答</span>
                        <span>·</span>
                        <span>{formatRelativeTime(th.updatedAt)}</span>
                      </div>
                    </button>
                    <button
                      type="button"
                      disabled={submitting || deleting}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteTargetThread(th);
                      }}
                      title="删除此对话"
                      aria-label={`删除对话 ${th.title}`}
                      className="shrink-0 rounded-lg p-1.5 text-slate-400 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60 dark:hover:text-rose-400 cursor-pointer disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div ref={listRef} className="relative flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
          <SelectionQuoteToolbar
            containerRef={listRef}
            onQuote={handleAddQuoteReference}
            onCopied={() => onToast({ variant: 'success', title: '已复制选中文本', message: '' })}
          />
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-[12.5px] text-slate-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              正在读取对话记录...
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col justify-center py-4 space-y-4">
              <div className="flex items-start gap-3 px-0.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand/10 dark:bg-sky-950/70 text-brand dark:text-sky-300 mt-0.5">
                  <ScopeIcon className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[14.5px] font-semibold text-slate-900 dark:text-slate-100">
                    {scopeType === 'finding'
                      ? '针对这个漏洞，有什么可以帮你？'
                      : scopeType === 'fact'
                        ? '针对这个图谱节点，想了解什么？'
                        : scopeType === 'template'
                          ? '想如何优化这份报告模板？'
                          : scopeType === 'report'
                            ? '这份报告需要怎么撰写或调整？'
                            : '今天有什么可以帮你？'}
                  </div>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-slate-500 dark:text-slate-400">
                    已自动携带当前{displayBadge}上下文，输入问题即可开始独立追问。
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {starters.map((st) => (
                  <button
                    key={st.label}
                    type="button"
                    onClick={() => {
                      setDraft(st.prompt);
                      requestAnimationFrame(() => textareaRef.current?.focus());
                    }}
                    className="group flex items-center justify-between gap-2 rounded-xl border border-slate-200/90 dark:border-slate-700/80 bg-white dark:bg-slate-800/50 px-3 py-2.5 text-left text-[12px] font-medium text-slate-700 dark:text-slate-200 transition hover:border-brand/60 hover:bg-sky-50/40 dark:hover:bg-sky-950/30 hover:text-brand-text dark:hover:text-sky-300 cursor-pointer"
                  >
                    <span className="truncate">{st.label}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-slate-400 group-hover:text-brand dark:group-hover:text-sky-300 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </button>
                ))}
              </div>

              <p className="text-[11px] text-slate-400 dark:text-slate-500 px-0.5">
                快捷入口只填入草稿，发送前可以修改，不会自动发送。
              </p>
            </div>
          ) : (
            items.map((item, idx) => {
              const itemAttachments =
                item.attachments ??
                (Array.isArray(item.modelMeta?.attachments) ? item.modelMeta.attachments : []);
              return (
                <div key={item.id} className="space-y-2">
                  <div className="flex flex-col items-end gap-1.5">
                    {idx === 0 && (
                      <div
                        title={`已携带上下文：${displayBadge} · ${displayTargetTitle}`}
                        className="inline-flex max-w-[90%] items-center gap-1 rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/70 px-2 py-0.5 text-[10.5px] text-slate-500 dark:text-slate-300"
                      >
                        <ScopeIcon className="h-3 w-3 shrink-0 text-brand dark:text-sky-400" />
                        <span className="shrink-0 font-medium text-slate-600 dark:text-slate-200">
                          {displayBadge}
                        </span>
                        <span className="text-slate-300 dark:text-slate-600">·</span>
                        <span className="truncate">{displayTargetTitle}</span>
                      </div>
                    )}
                    {itemAttachments.length > 0 && (
                      <div className="flex flex-wrap justify-end gap-1.5 max-w-[90%]">
                        {itemAttachments.map((att) => {
                          const attUrl = `/api/v1/side-questions/${encodeURIComponent(
                            activeThreadKey,
                          )}/attachments/${encodeURIComponent(att.id)}`;
                          if (att.kind === 'image') {
                            return (
                              <button
                                key={att.id}
                                type="button"
                                onClick={() =>
                                  setPreviewImage({ url: attUrl, filename: att.filename })
                                }
                                title={`点击查看大图：${att.filename}`}
                                className="h-14 w-14 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 cursor-zoom-in shrink-0"
                              >
                                <img
                                  src={attUrl}
                                  alt={att.filename}
                                  className="h-full w-full object-cover"
                                />
                              </button>
                            );
                          }
                          return (
                            <a
                              key={att.id}
                              href={attUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300 hover:border-brand hover:text-brand-text max-w-[200px]"
                            >
                              <FileText className="h-3 w-3 shrink-0 text-slate-400" />
                              <span className="truncate">{att.filename}</span>
                            </a>
                          );
                        })}
                      </div>
                    )}
                    <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-brand px-3.5 py-2 text-[12.5px] leading-relaxed text-white whitespace-pre-wrap break-words">
                      {item.question}
                    </div>
                  </div>
                  <div className="px-0.5 py-0.5 text-[13px] text-slate-800 dark:text-slate-100">
                    {(() => {
                      const isLive = liveStream?.itemId === item.id;
                      const isRunningItem = item.status === 'running' || item.status === 'pending';
                      const convSessionId = scopeKey.startsWith('conv:') ? scopeKey.slice(5) : undefined;
                      const { entries: persistedEntries, durationMs: persistedDurationMs } = isLive
                        ? { entries: liveStream.timeline, durationMs: Date.now() - liveStream.startedAtMs }
                        : extractSideItemTimeline(item);

                      if (isRunningItem) {
                        const liveContent = isLive ? liveStream.content : '';
                        return (
                          <div className="space-y-2.5">
                            <SideExecutionTimeline
                              entries={persistedEntries}
                              isRunning
                              isThinking={Boolean(isLive && liveStream.isThinking)}
                              durationMs={persistedDurationMs}
                              sessionId={convSessionId}
                              onPreviewImage={(url, filename) => setPreviewImage({ url, filename })}
                            />
                            {liveContent ? (
                              <MarkdownRenderer
                                content={liveContent}
                                sessionId={convSessionId}
                                onPreviewImage={(url, filename) => setPreviewImage({ url, filename })}
                              />
                            ) : !isLive ? (
                              <div className="inline-flex items-center gap-1.5 rounded-lg bg-sky-50/80 dark:bg-sky-950/50 border border-sky-200/70 dark:border-sky-800/60 px-2.5 py-1 text-[11.5px] text-brand-text dark:text-sky-300">
                                <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                                <span>
                                  {scopeType === 'report'
                                    ? '正在后台持续生成，完成后将自动同步右侧报告...'
                                    : '正在后台执行中，请稍候...'}
                                </span>
                              </div>
                            ) : null}
                          </div>
                        );
                      }

                      if (item.status === 'failed') {
                        return (
                          <div className="space-y-2">
                            <SideExecutionTimeline
                              entries={persistedEntries}
                              isRunning={false}
                              durationMs={persistedDurationMs}
                              sessionId={convSessionId}
                              onPreviewImage={(url, filename) => setPreviewImage({ url, filename })}
                            />
                            <div className="border-l-2 border-rose-400 pl-3 py-0.5 text-[12.5px] text-rose-600 dark:text-rose-400">
                              {item.error === '已手动停止生成'
                                ? '已手动停止生成'
                                : `回答失败：${item.error || '请稍后重试'}`}
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div className="space-y-2.5">
                          <SideExecutionTimeline
                            entries={persistedEntries}
                            isRunning={false}
                            durationMs={persistedDurationMs}
                            sessionId={convSessionId}
                            onPreviewImage={(url, filename) => setPreviewImage({ url, filename })}
                          />
                          <MarkdownRenderer
                            content={item.answer || '（无回答内容）'}
                            sessionId={convSessionId}
                            onPreviewImage={(url, filename) => setPreviewImage({ url, filename })}
                          />
                        {item.modelMeta?.templateDraft && (
                          <div className="mt-2 rounded-xl border border-sky-200/80 dark:border-sky-800/70 bg-white dark:bg-slate-900/90 p-3 space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                                  <Sparkles className="h-3.5 w-3.5 text-brand shrink-0" />
                                  <span>模板修订草案</span>
                                </div>
                                <div className="mt-0.5 text-[11.5px] text-slate-600 dark:text-slate-300 leading-relaxed">
                                  {item.modelMeta.templateDraft.summary}
                                </div>
                              </div>
                              {item.modelMeta.templateDraft.appliedAt ? (
                                <span className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  <CheckCircle2 className="h-3 w-3" />
                                  <span>已应用</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={Boolean(applyingDraftItemId)}
                                  onClick={() =>
                                    void handleApplyTemplateDraft(
                                      item.id,
                                      item.modelMeta!.templateDraft!,
                                    )
                                  }
                                  className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-brand hover:bg-brand-hover px-2.5 py-1 text-[11.5px] font-semibold text-white transition cursor-pointer disabled:opacity-50"
                                >
                                  {applyingDraftItemId === item.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Check className="h-3 w-3" />
                                  )}
                                  <span>
                                    {applyingDraftItemId === item.id ? '应用中...' : '应用到模板'}
                                  </span>
                                </button>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                              <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                                {item.modelMeta.templateDraft.markdownSpec !== undefined && (
                                  <span className="rounded bg-sky-50 dark:bg-sky-950/60 px-1.5 py-0.5 font-medium text-brand-text dark:text-sky-300">
                                    更新内容规范
                                  </span>
                                )}
                                {item.modelMeta.templateDraft.hasLayoutChange && (
                                  <span className="rounded bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 font-medium text-indigo-700 dark:text-indigo-300">
                                    {item.modelMeta.templateDraft.layout
                                      ? `调整 Word 套版（${item.modelMeta.templateDraft.fieldCount ?? 0} 字段）`
                                      : '恢复标准排版'}
                                  </span>
                                )}
                              </div>
                              {item.modelMeta.templateDraft.markdownSpec && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedDraftItemId((curr) =>
                                      curr === item.id ? null : item.id,
                                    )
                                  }
                                  className="text-[11px] font-medium text-slate-500 hover:text-brand-text cursor-pointer"
                                >
                                  {expandedDraftItemId === item.id ? '收起预览' : '预览新规范'}
                                </button>
                              )}
                            </div>

                            {expandedDraftItemId === item.id &&
                              item.modelMeta.templateDraft.markdownSpec && (
                                <pre className="max-h-56 overflow-auto rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-950/70 p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 dark:text-slate-200 whitespace-pre-wrap">
                                  {item.modelMeta.templateDraft.markdownSpec}
                                </pre>
                              )}
                          </div>
                        )}
                        {item.modelMeta?.reportDraft && (
                          <div className="mt-2 rounded-xl border border-sky-200/80 dark:border-sky-800/70 bg-white dark:bg-slate-900/90 px-3 py-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-800 dark:text-slate-100">
                                  <FileText className="h-3.5 w-3.5 text-brand shrink-0" />
                                  <span>
                                    {item.modelMeta.reportDraft.mode === 'patch'
                                      ? '报告局部修订'
                                      : '报告更新草案'}
                                  </span>
                                </div>
                                <div className="mt-0.5 text-[11.5px] text-slate-600 dark:text-slate-300 leading-relaxed">
                                  {item.modelMeta.reportDraft.summary}
                                </div>
                              </div>
                              {item.modelMeta.reportDraft.appliedAt ? (
                                <span className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  <CheckCircle2 className="h-3 w-3" />
                                  <span>
                                    {item.modelMeta.reportDraft.autoApplied ? '已同步至右侧' : '已应用'}
                                  </span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={Boolean(applyingDraftItemId)}
                                  onClick={() =>
                                    void handleApplyReportDraft(
                                      item.id,
                                      item.modelMeta!.reportDraft!,
                                    )
                                  }
                                  className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-brand hover:bg-brand-hover px-2.5 py-1 text-[11.5px] font-semibold text-white transition cursor-pointer disabled:opacity-50"
                                >
                                  {applyingDraftItemId === item.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Check className="h-3 w-3" />
                                  )}
                                  <span>
                                    {applyingDraftItemId === item.id ? '应用中...' : '应用到报告'}
                                  </span>
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                        {item.answer && (
                          <div className="mt-1 flex items-center justify-end">
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await copyToClipboard(item.answer);
                                if (ok) {
                                  setCopiedItemId(item.id);
                                  window.setTimeout(() => {
                                    setCopiedItemId((curr) => (curr === item.id ? null : curr));
                                  }, 1800);
                                } else {
                                  onToast({
                                    variant: 'error',
                                    title: '复制失败',
                                    message: '浏览器未授予剪贴板权限，请手动选择复制。',
                                  });
                                }
                              }}
                              title={copiedItemId === item.id ? '已复制' : '复制回答内容'}
                              aria-label={copiedItemId === item.id ? '已复制' : '复制回答内容'}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700/70 dark:hover:text-slate-200 cursor-pointer"
                            >
                              {copiedItemId === item.id ? (
                                <Check className="h-3.5 w-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                      );
                    })()}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Input Footer */}
      <div className="border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 shrink-0">
        <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 p-2 focus-within:border-brand focus-within:bg-white dark:focus-within:bg-slate-900 transition-colors space-y-2">
          {items.length === 0 && (
            <div
              title={includedSectionsTooltip}
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 dark:border-slate-700/80 bg-white dark:bg-slate-900/80 px-2.5 py-1.5 text-[11.5px]"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="inline-flex items-center gap-1 shrink-0 font-semibold text-slate-600 dark:text-slate-300">
                  <ScopeIcon className="h-3 w-3 text-brand dark:text-sky-400" />
                  {displayBadge}
                </span>
                {displaySeverity && (
                  <span
                    className={`shrink-0 rounded border px-1 py-0.2 text-[9.5px] font-semibold leading-tight ${displaySeverity.className}`}
                  >
                    {displaySeverity.text}
                  </span>
                )}
                <span className="truncate font-medium text-slate-700 dark:text-slate-200">
                  {displayTargetTitle}
                </span>
              </div>
              {scopeType === 'conv' && contextMeta?.projectName && (
                <span className="shrink-0 max-w-[110px] truncate text-[10.5px] text-slate-400 dark:text-slate-500">
                  {contextMeta.projectName}
                </span>
              )}
            </div>
          )}
          {pendingQuotes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 px-0.5 pt-0.5">
              {pendingQuotes.map((q) => {
                const snippet = q.text.replace(/\s+/g, ' ').trim();
                return (
                  <div
                    key={q.id}
                    title={q.note ? `${q.text}\n\n备注：${q.note}` : q.text}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-sky-200/80 dark:border-sky-800/70 bg-sky-50/70 dark:bg-sky-950/50 px-2 py-1 text-[11px] text-slate-700 dark:text-slate-200"
                  >
                    <MessageSquareQuote className="h-3 w-3 shrink-0 text-sky-600 dark:text-sky-400" />
                    <span className="truncate max-w-[200px]">
                      {snippet.length > 40 ? `${snippet.slice(0, 40)}...` : snippet}
                    </span>
                    {q.note && (
                      <span className="shrink-0 max-w-[110px] truncate rounded bg-white/80 dark:bg-slate-900/70 px-1 py-0.2 text-[10px] text-brand-text dark:text-sky-300">
                        {q.note}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setPendingQuotes((prev) => prev.filter((item) => item.id !== q.id))
                      }
                      title="移除引用"
                      aria-label="移除引用"
                      className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-sky-100 hover:text-slate-700 dark:hover:bg-sky-900/60 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {pendingAttachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 px-1 pt-0.5">
              {pendingAttachments.map((att) => (
                <DraftAttachment
                  key={att.localId}
                  file={att.file}
                  filename={att.meta?.filename || att.file.name}
                  size={att.meta?.size ?? att.file.size}
                  uploading={att.uploading}
                  onPreview={(url, filename) => setPreviewImage({ url, filename })}
                  onRemove={() =>
                    setPendingAttachments((prev) =>
                      prev.filter((item) => item.localId !== att.localId),
                    )
                  }
                />
              ))}
            </div>
          )}

          <div className="space-y-1.5">
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => {
                const pastedFiles = Array.from(e.clipboardData?.files ?? []);
                if (pastedFiles.length > 0) {
                  e.preventDefault();
                  void uploadFiles(pastedFiles);
                  return;
                }
                const pastedText = e.clipboardData?.getData('text/plain') || '';
                if (
                  pastedText.length > AUTO_ATTACH_PASTE_CHARS ||
                  (pastedText.length > 0 &&
                    draft.length + pastedText.length > SIDE_QUESTION_MAX_CHARS)
                ) {
                  e.preventDefault();
                  if (pendingAttachments.length >= MAX_SIDE_ATTACHMENTS) {
                    onToast({
                      variant: 'error',
                      title: '附件数量已达上限',
                      message: `最多附带 ${MAX_SIDE_ATTACHMENTS} 个附件，请先移除部分附件后再粘贴超长文本。`,
                    });
                    return;
                  }
                  const txtFile = createPastedTextFile(pastedText);
                  void uploadFiles([txtFile]);
                  onToast({
                    variant: 'info',
                    title: '长文本已自动转为 .txt 附件',
                    message: `粘贴内容共 ${pastedText.length.toLocaleString()} 字符，已上传为 ${txtFile.name}。`,
                  });
                }
              }}
              onCompositionStart={onCompositionStart}
              onCompositionEnd={onCompositionEnd}
              onKeyDown={(e) => {
                if (isImeEvent(e)) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void submitQuestion(draft);
                }
              }}
              rows={2}
              placeholder="输入问题，按 Enter 发送..."
              className="max-h-28 w-full resize-none bg-transparent px-1 text-[12.5px] text-slate-800 dark:text-slate-100 outline-none placeholder:text-slate-400"
            />

            <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-200/60 dark:border-slate-700/60">
              <div className="flex items-center gap-1 min-w-0">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (files.length > 0) void uploadFiles(files);
                  }}
                />
                <button
                  type="button"
                  disabled={submitting || pendingAttachments.length >= MAX_SIDE_ATTACHMENTS}
                  onClick={() => fileInputRef.current?.click()}
                  title="上传附件（支持图片、日志、代码等，最多 5 个，也可粘贴截图或拖拽）"
                  aria-label="上传旁路附件"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 transition hover:bg-slate-200/70 dark:hover:bg-slate-700/70 hover:text-slate-800 dark:hover:text-slate-100 disabled:opacity-40 cursor-pointer"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                </button>

                {/* Compact Model Selector */}
                {modelsList.length > 0 && (
                  <div ref={modelPickerRef} className="relative min-w-0">
                    <button
                      type="button"
                      onClick={() => setModelPickerOpen((v) => !v)}
                      title={
                        effectiveModel
                          ? `当前模型：${effectiveModel.providerName} / ${effectiveModel.modelName}${isFollowingMain ? '（跟随主对话）' : ''}`
                          : '选择模型'
                      }
                      className="inline-flex max-w-[200px] items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700/70 transition cursor-pointer"
                    >
                      <Cpu className="h-3 w-3 shrink-0 text-slate-400" />
                      <span className="truncate">
                        {effectiveModel ? effectiveModel.modelName : '默认模型'}
                      </span>
                      {isFollowingMain && (
                        <span className="shrink-0 rounded bg-sky-50 dark:bg-sky-950/60 px-1 py-0.2 text-[9.5px] text-brand-text dark:text-sky-300">
                          同主
                        </span>
                      )}
                      <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />
                    </button>

                    {modelPickerOpen && (
                      <div className="absolute left-0 bottom-full mb-2 w-[min(17.5rem,calc(100vw-2rem))] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-1.5 z-50 space-y-1">
                        <div className="px-2 py-1 text-[10.5px] font-semibold text-slate-400">
                          选择问答模型
                        </div>
                        {mainModelOption && (
                          <button
                            type="button"
                            onClick={() => {
                              setModelOverrideKey(null);
                              writeCachedModelOverride(scopeKey, null);
                              setModelPickerOpen(false);
                            }}
                            className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition cursor-pointer ${
                              !modelOverrideKey
                                ? 'bg-sky-50 dark:bg-sky-950/60'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-[12px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                                跟随主对话
                              </div>
                              <div className="text-[10.5px] font-mono text-slate-500 truncate">
                                {mainModelOption.providerName} / {mainModelOption.modelName}
                              </div>
                            </div>
                            {!modelOverrideKey && (
                              <Check className="h-3.5 w-3.5 shrink-0 text-brand-text" />
                            )}
                          </button>
                        )}
                        <div className="max-h-52 overflow-y-auto space-y-0.5 border-t border-slate-100 dark:border-slate-800 pt-1">
                          {modelsList.map((m) => {
                            const key = `${m.providerId}::${m.modelId}`;
                            const isSelected = Boolean(modelOverrideKey && modelOverrideKey === key);
                            return (
                              <button
                                key={key}
                                type="button"
                                onClick={() => {
                                  setModelOverrideKey(key);
                                  writeCachedModelOverride(scopeKey, key);
                                  setModelPickerOpen(false);
                                }}
                                className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition cursor-pointer ${
                                  isSelected
                                    ? 'bg-sky-50 dark:bg-sky-950/60'
                                    : 'hover:bg-slate-50 dark:hover:bg-slate-800'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="text-[11.5px] font-semibold font-mono text-slate-800 dark:text-slate-100 truncate">
                                    {m.modelName}
                                  </div>
                                  <div className="text-[10px] text-slate-400 truncate">
                                    {m.providerName}
                                  </div>
                                </div>
                                {isSelected && (
                                  <Check className="h-3.5 w-3.5 shrink-0 text-brand-text" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {draft.length > AUTO_ATTACH_PASTE_CHARS && (
                  <button
                    type="button"
                    disabled={submitting || pendingAttachments.length >= MAX_SIDE_ATTACHMENTS}
                    onClick={() => {
                      const text = draft;
                      const txtFile = createPastedTextFile(text);
                      setDraft('');
                      writeCachedDraft(activeThreadKey, '');
                      void uploadFiles([txtFile]);
                      onToast({
                        variant: 'info',
                        title: '已转为 .txt 附件',
                        message: `共 ${text.length.toLocaleString()} 字符，已上传为 ${txtFile.name}。`,
                      });
                    }}
                    title="将当前长文本转为 .txt 附件上传"
                    className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-0.5 text-[10.5px] font-medium text-brand-text dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/50 disabled:opacity-40 cursor-pointer"
                  >
                    转 .txt
                  </button>
                )}
                {draft.length > 40_000 && (
                  <span
                    className={`font-mono text-[10px] tabular-nums ${
                      draft.length > SIDE_QUESTION_MAX_CHARS
                        ? 'text-rose-600 dark:text-rose-400 font-semibold'
                        : 'text-slate-400'
                    }`}
                  >
                    {draft.length.toLocaleString()}/{SIDE_QUESTION_MAX_CHARS.toLocaleString()}
                  </span>
                )}
                {isGenerating ? (
                  <button
                    type="button"
                    onClick={handleStopStreaming}
                    title="停止生成"
                    aria-label="停止生成"
                    className="flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-lg bg-rose-500 text-white transition hover:bg-rose-600 cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={
                      isUploadingAttachments ||
                      draft.trim().length > SIDE_QUESTION_MAX_CHARS ||
                      (!draft.trim() &&
                        pendingAttachments.filter((a) => a.meta).length === 0 &&
                        pendingQuotes.length === 0)
                    }
                    onClick={() => void submitQuestion(draft)}
                    title="发送"
                    aria-label="发送"
                    className="flex h-7.5 w-7.5 shrink-0 items-center justify-center rounded-lg bg-brand text-white transition hover:bg-brand-hover disabled:opacity-40 cursor-pointer"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {previewImage && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="relative max-h-[88dvh] max-w-[90vw] overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-2.5 text-[12.5px] text-slate-200">
              <span className="truncate">{previewImage.filename}</span>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex max-h-[calc(88dvh-44px)] items-center justify-center bg-slate-950 p-3">
              <img
                src={previewImage.url}
                alt={previewImage.filename}
                className="max-h-[calc(88dvh-68px)] max-w-full object-contain"
              />
            </div>
          </div>
        </div>
      )}

      <Modal
        open={Boolean(deleteTargetThread)}
        onClose={() => !deleting && setDeleteTargetThread(null)}
        title="确认删除对话记录"
        size="sm"
        bodyClassName="p-5 space-y-4"
      >
        <p className="text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
          确定永久删除追问记录{' '}
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            「{deleteTargetThread?.title}」
          </span>
          （共 {deleteTargetThread?.messageCount ?? 0} 轮）及其附件吗？此操作不可撤销，不会影响主对话或项目数据。
        </p>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            disabled={deleting}
            onClick={() => setDeleteTargetThread(null)}
            className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={deleting}
            onClick={() => void handleDeleteThread()}
            className="h-8.5 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{deleting ? '删除中...' : '确认删除'}</span>
          </button>
        </div>
      </Modal>
    </div>
  );

  if (mode === 'embedded') {
    return <div className="flex h-full w-full flex-col overflow-hidden">{panelBody}</div>;
  }

  if (mode === 'floating') {
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className={`fixed bottom-4 right-4 z-[75] flex flex-col transition-all duration-200 ${
          floatingExpanded
            ? 'w-[min(560px,calc(100vw-2rem))] h-[min(820px,calc(100dvh-3rem))]'
            : 'w-[min(420px,calc(100vw-2rem))] h-[min(650px,calc(100dvh-5rem))]'
        }`}
      >
        {panelBody}
      </div>
    );
  }

  if (mode === 'drawer') {
    return (
      <div
        className="fixed inset-0 z-[70] flex justify-end bg-slate-950/30 backdrop-blur-[1px]"
        onClick={onClose}
      >
        <div onClick={(e) => e.stopPropagation()} className="flex h-full w-full max-w-[440px]">
          {panelBody}
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 top-16 z-[70] flex justify-end bg-slate-950/35 backdrop-blur-[1px] lg:static lg:inset-auto lg:top-auto lg:z-20 lg:bg-transparent lg:backdrop-blur-none lg:shrink-0"
      onClick={onClose}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[420px] lg:w-[380px] xl:w-[400px] shrink-0 lg:py-3 lg:pr-3 xl:pr-4 lg:pl-1 flex-col overflow-hidden"
      >
        {panelBody}
      </aside>
    </div>
  );
};
