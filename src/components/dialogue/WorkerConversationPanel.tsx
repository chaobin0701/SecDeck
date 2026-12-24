import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Loader2,
  Sparkles,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import { MarkdownRenderer } from '../MarkdownRenderer';

import type { WorkerTranscriptItem, WorkerConversationRecord, WorkerBatchViewData } from '../../types/workers';
export type { WorkerTranscriptItem, WorkerLiveToolEvent, WorkerConversationRecord, WorkerBatchViewData } from '../../types/workers';

interface WorkerConversationPanelProps {
  open: boolean;
  batch: WorkerBatchViewData | null;
  selectedWorkerId: string | null;
  onSelectWorker: (workerId: string) => void;
  onClose: () => void;
  mode?: 'docked' | 'drawer';
}

const ROLE_LABELS: Record<string, string> = {
  recon: '只读测绘',
  verify: '单点验真',
  report: '报告整理',
};

const STATUS_META: Record<
  WorkerConversationRecord['status'],
  { label: string; dot: string; badge: string }
> = {
  running: {
    label: '执行中',
    dot: 'bg-sky-500 animate-pulse',
    badge: 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  },
  success: {
    label: '已完成',
    dot: 'bg-emerald-500',
    badge: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  timeout: {
    label: '预算上限',
    dot: 'bg-amber-500',
    badge: 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  },
  failed: {
    label: '失败',
    dot: 'bg-rose-500',
    badge: 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
  },
  cancelled: {
    label: '已中止',
    dot: 'bg-slate-400',
    badge: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  },
};

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m${s}s`;
}

/** Strip trailing raw structured-handoff JSON fence so conclusion reads cleanly. */
function stripTrailingStructuredJson(text: string): string {
  return text
    .replace(/```json\s*\{[\s\S]*?"conclusion"[\s\S]*?\}\s*```\s*$/i, '')
    .trim();
}

const CONCLUSION_COLLAPSE_PX = 260;

const CollapsibleWorkerConclusion: React.FC<{ content: string; workerKey: string }> = ({
  content,
  workerKey,
}) => {
  const contentRef = useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [workerKey]);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const measure = () => {
      setIsOverflowing(el.scrollHeight > CONCLUSION_COLLAPSE_PX + 8);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => observer.disconnect();
    }
  }, [content, workerKey]);

  const isCollapsed = isOverflowing && !expanded;

  return (
    <div className="rounded-2xl rounded-tl-sm border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/50 px-3.5 py-3 text-[12.5px] leading-relaxed text-slate-800 dark:text-slate-100">
      <div className="relative">
        <div
          ref={contentRef}
          style={isCollapsed ? { maxHeight: `${CONCLUSION_COLLAPSE_PX}px` } : undefined}
          className={isCollapsed ? 'overflow-hidden' : ''}
        >
          <MarkdownRenderer content={content} />
        </div>
        {isCollapsed && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-slate-50 via-slate-50/85 to-transparent dark:from-slate-800 dark:via-slate-800/80"
          />
        )}
      </div>
      {isOverflowing && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className={`-mx-3.5 -mb-3 w-[calc(100%+1.75rem)] px-3.5 py-1.5 rounded-b-2xl border-t border-slate-200/60 dark:border-slate-700/60 bg-transparent hover:bg-slate-100/80 dark:hover:bg-slate-700/40 flex items-center justify-center gap-1 text-[11.5px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-colors cursor-pointer ${
            isCollapsed ? 'mt-0' : 'mt-2'
          }`}
        >
          <span>{isCollapsed ? '展开查看全部' : '收起'}</span>
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${isCollapsed ? '' : 'rotate-180'}`}
          />
        </button>
      )}
    </div>
  );
};

const CollapsibleToolCard: React.FC<{
  toolName: string;
  args?: string;
  output?: string;
  status: 'running' | 'done' | 'error';
}> = ({ toolName, args, output, status }) => {
  const [expanded, setExpanded] = useState(status === 'error');
  return (
    <div className="rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-white dark:bg-slate-900 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          {status === 'running' ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-500" />
          ) : status === 'error' ? (
            <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
          )}
          <Terminal className="h-3 w-3 shrink-0 text-slate-400" />
          <span className="font-mono text-[11.5px] font-semibold text-slate-800 dark:text-slate-100 shrink-0">
            {toolName}
          </span>
          {args && (
            <span className="truncate font-mono text-[11px] text-slate-400">{args}</span>
          )}
        </div>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        )}
      </button>
      {expanded && (
        <div className="border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2.5 space-y-2">
          {args && (
            <div>
              <div className="mb-1 text-[10.5px] font-medium text-slate-400">入参</div>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-100/80 dark:bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                {args}
              </pre>
            </div>
          )}
          {output !== undefined && output !== '' && (
            <div>
              <div className="mb-1 text-[10.5px] font-medium text-slate-400">
                {status === 'error' ? '错误输出' : '返回结果'}
              </div>
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-slate-100/80 dark:bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                {output}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const WorkerConversationPanel: React.FC<WorkerConversationPanelProps> = ({
  open,
  batch,
  selectedWorkerId,
  onSelectWorker,
  onClose,
  mode = 'docked',
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [instructionExpanded, setInstructionExpanded] = useState(false);
  const [processExpanded, setProcessExpanded] = useState(false);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});

  const activeWorker =
    batch?.workers.find((w) => w.workerId === selectedWorkerId) ?? batch?.workers[0] ?? null;

  // Auto-expand process while running, default collapsed when finished
  useEffect(() => {
    setInstructionExpanded(false);
    setProcessExpanded(activeWorker?.status === 'running');
  }, [activeWorker?.workerId, activeWorker?.status]);

  useEffect(() => {
    if (!open || !scrollRef.current) return;
    if (activeWorker?.status === 'running') {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [open, activeWorker?.workerId, activeWorker?.liveTools?.length, activeWorker?.status]);

  // Normalize chronological transcript (also auto-fixes legacy reversed transcripts)
  const { instructionText, processSteps, finalReplyText } = useMemo(() => {
    if (!activeWorker) {
      return { instructionText: '', processSteps: [] as WorkerTranscriptItem[], finalReplyText: '' };
    }
    const raw = Array.isArray(activeWorker.transcript) ? activeWorker.transcript : [];
    const normalized =
      raw.length > 1 && raw[raw.length - 1]?.kind === 'instruction' && raw[0]?.kind !== 'instruction'
        ? [...raw].reverse()
        : raw;

    const firstInstruction = normalized.find((item) => item.kind === 'instruction')?.text || '';
    const instr = firstInstruction || (activeWorker.intent ? `【战术意图】${activeWorker.intent}` : '');

    const nonInstruction = normalized.filter((item) => item.kind !== 'instruction');

    // Separate the final assistant reply (last assistant item with text) from intermediate process steps
    let finalIdx = -1;
    for (let i = nonInstruction.length - 1; i >= 0; i -= 1) {
      if (nonInstruction[i].kind === 'assistant' && nonInstruction[i].text?.trim()) {
        finalIdx = i;
        break;
      }
    }

    const steps = nonInstruction.filter((item, idx) => {
      if (idx === finalIdx) return Boolean(item.thinking);
      return true;
    });

    const finalRawText = finalIdx >= 0 ? nonInstruction[finalIdx].text || '' : '';
    const cleanedFinal = stripTrailingStructuredJson(finalRawText);

    return {
      instructionText: instr,
      processSteps: steps,
      finalReplyText: cleanedFinal,
    };
  }, [activeWorker]);

  if (!open || !batch || !activeWorker) return null;

  const statusMeta = STATUS_META[activeWorker.status] ?? STATUS_META.running;
  const liveTools = activeWorker.liveTools ?? [];
  const hasSteps = processSteps.length > 0 || liveTools.length > 0;
  const stepCountLabel =
    processSteps.length > 0
      ? processSteps.filter((s) => s.kind === 'tool').length || processSteps.length
      : liveTools.length || activeWorker.toolCallCount;

  // Prefer clean markdown conclusion: cleanedFinal if richer than short conclusion, else structured conclusion
  const conclusionText =
    finalReplyText && (!activeWorker.conclusion || finalReplyText.length > activeWorker.conclusion.length)
      ? finalReplyText
      : activeWorker.conclusion || finalReplyText || '';

  const panelBody = (
    <div
      className={
        mode === 'drawer'
          ? 'relative ml-auto flex h-full w-full max-w-[460px] flex-col bg-white dark:bg-slate-900 shadow-2xl border-l border-slate-200 dark:border-slate-800'
          : 'flex h-full w-full flex-col rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_6px_24px_-6px_rgba(15,23,42,0.09),0_2px_8px_-2px_rgba(15,23,42,0.04)] dark:shadow-xl overflow-hidden'
      }
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 px-4 py-3 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Bot className="h-4 w-4 text-brand shrink-0" />
            <h3 className="truncate text-[13.5px] font-semibold text-slate-900 dark:text-slate-100">
              子 Agent 对话
            </h3>
            <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-500">
              {activeWorker.workerId}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[11px] text-slate-400">
            {activeWorker.title}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="关闭子对话面板"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Sibling worker switcher */}
      {batch.workers.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2 shrink-0">
          {batch.workers.map((w) => {
            const isSel = w.workerId === activeWorker.workerId;
            const wm = STATUS_META[w.status] ?? STATUS_META.running;
            return (
              <button
                key={w.workerId}
                type="button"
                onClick={() => onSelectWorker(w.workerId)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition cursor-pointer ${
                  isSel
                    ? 'border-brand bg-white dark:bg-slate-900 text-brand-text shadow-2xs'
                    : 'border-slate-200/80 dark:border-slate-700 bg-transparent text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-800'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${wm.dot}`} />
                <span className="max-w-[130px] truncate">{w.title || w.workerId}</span>
                <span className="font-mono text-[10px] text-slate-400">{w.toolCallCount}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Meta strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 px-4 py-2 text-[11px] bg-slate-50/40 dark:bg-slate-900/50 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${statusMeta.badge}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${statusMeta.dot}`} />
            {statusMeta.label}
          </span>
          <span className="rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-0.5 text-slate-600 dark:text-slate-300">
            {ROLE_LABELS[activeWorker.role] || activeWorker.role}
          </span>
          {activeWorker.subAgentName && (
            <span className="rounded-full bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 text-indigo-600 dark:text-indigo-300">
              {activeWorker.subAgentName}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 font-mono text-slate-400">
          <span>{activeWorker.toolCallCount} 次工具</span>
          {activeWorker.durationMs ? (
            <span className="inline-flex items-center gap-0.5">
              <Clock className="h-3 w-3" />
              {formatDuration(activeWorker.durationMs)}
            </span>
          ) : null}
        </div>
      </div>

      {/* Main flow: 1) Instruction (collapsible) -> 2) Execution Process (default collapsed) -> 3) Conclusion */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5">
        {/* 1. Dispatched instruction bubble */}
        {instructionText && (
          <div className="flex justify-end">
            <div className="max-w-[92%] rounded-2xl rounded-tr-sm bg-brand px-3.5 py-2.5 text-[12px] leading-relaxed text-white">
              <div
                className={
                  instructionExpanded
                    ? 'whitespace-pre-wrap break-words'
                    : 'line-clamp-3 whitespace-pre-wrap break-words'
                }
              >
                {instructionText}
              </div>
              {instructionText.length > 140 && (
                <button
                  type="button"
                  onClick={() => setInstructionExpanded((v) => !v)}
                  className="mt-1.5 text-[11px] font-medium text-white/80 hover:text-white underline underline-offset-2 cursor-pointer"
                >
                  {instructionExpanded ? '收起指令' : '展开完整指令'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* 2. Execution Process (default collapsed when finished, expanded while running) */}
        {hasSteps && (
          <div>
            <button
              type="button"
              onClick={() => setProcessExpanded((v) => !v)}
              aria-expanded={processExpanded}
              className="inline-flex items-center gap-1.5 py-0.5 text-[12.5px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
            >
              <span>
                {activeWorker.status === 'running'
                  ? '执行中'
                  : activeWorker.durationMs
                    ? `执行过程（已执行 ${formatDuration(activeWorker.durationMs)}）`
                    : '执行过程'}
                {stepCountLabel > 0 ? ` · ${stepCountLabel} 步` : ''}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                  processExpanded ? 'rotate-180' : ''
                }`}
              />
            </button>

            {processExpanded && (
              <div className="mt-2 border-l-2 border-slate-200/80 dark:border-slate-800 pl-3 space-y-2.5">
                {processSteps.length > 0
                  ? processSteps.map((item) => {
                      if (item.kind === 'tool') {
                        return (
                          <CollapsibleToolCard
                            key={item.id}
                            toolName={item.toolName || 'tool'}
                            args={item.args}
                            output={item.output}
                            status={item.isError ? 'error' : 'done'}
                          />
                        );
                      }
                      const showThink = Boolean(expandedThinking[item.id]);
                      const cleanedStepText = item.text ? stripTrailingStructuredJson(item.text) : '';
                      if (!item.thinking && !cleanedStepText) return null;
                      return (
                        <div
                          key={item.id}
                          className="rounded-xl border border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2 text-[12px] text-slate-700 dark:text-slate-200 space-y-1.5"
                        >
                          {item.thinking && (
                            <div>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedThinking((prev) => ({
                                    ...prev,
                                    [item.id]: !prev[item.id],
                                  }))
                                }
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                              >
                                <Sparkles className="h-3 w-3" />
                                <span>{showThink ? '收起思考过程' : '查看思考过程'}</span>
                              </button>
                              {showThink && (
                                <div className="mt-1.5 rounded-lg border border-slate-200/70 dark:border-slate-700/70 bg-white/80 dark:bg-slate-900/60 p-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400 whitespace-pre-wrap">
                                  {item.thinking}
                                </div>
                              )}
                            </div>
                          )}
                          {cleanedStepText && <MarkdownRenderer content={cleanedStepText} />}
                        </div>
                      );
                    })
                  : liveTools.map((t) => (
                      <CollapsibleToolCard
                        key={t.id}
                        toolName={t.toolName}
                        args={t.argsPreview}
                        output={t.resultPreview}
                        status={t.status === 'start' ? 'running' : t.status}
                      />
                    ))}
              </div>
            )}
          </div>
        )}

        {/* Running indicator */}
        {activeWorker.status === 'running' && (
          <div className="flex items-center gap-2 rounded-xl border border-sky-200/70 dark:border-sky-800/70 bg-sky-50/60 dark:bg-sky-950/30 px-3 py-2.5 text-[12px] text-sky-700 dark:text-sky-300">
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
            <span>子 Agent 正在独立执行探测与分析，完成后自动落盘完整对话轨迹…</span>
          </div>
        )}

        {/* 3. Final Conclusion */}
        {(conclusionText || activeWorker.error) && (
          <div className="space-y-2.5">
            {(typeof activeWorker.discoveredAssetsCount === 'number' &&
              activeWorker.discoveredAssetsCount > 0) ||
            (typeof activeWorker.findingsCount === 'number' &&
              activeWorker.findingsCount > 0) ? (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                {typeof activeWorker.discoveredAssetsCount === 'number' &&
                  activeWorker.discoveredAssetsCount > 0 && (
                    <span className="rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 py-0.5 font-mono text-slate-600 dark:text-slate-300">
                      发现资产 {activeWorker.discoveredAssetsCount}
                    </span>
                  )}
                {typeof activeWorker.findingsCount === 'number' &&
                  activeWorker.findingsCount > 0 && (
                    <span className="rounded-full border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-2 py-0.5 font-mono text-rose-600 dark:text-rose-300">
                      疑似发现 {activeWorker.findingsCount}
                    </span>
                  )}
              </div>
            ) : null}

            {conclusionText && (
              <CollapsibleWorkerConclusion
                content={conclusionText}
                workerKey={`${batch.batchId}:${activeWorker.workerId}`}
              />
            )}

            {activeWorker.error && (
              <div className="flex items-start gap-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200/70 dark:border-rose-800/70 px-3 py-2 text-[11.5px] text-rose-600 dark:text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                <span className="break-all">{activeWorker.error}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (mode === 'drawer') {
    return (
      <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/35 backdrop-blur-[1px]">
        <div className="absolute inset-0" onClick={onClose} />
        {panelBody}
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
