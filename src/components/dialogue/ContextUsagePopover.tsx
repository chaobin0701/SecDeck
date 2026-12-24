import React, { useEffect, useRef, useState } from 'react';
import { Database, Gauge } from 'lucide-react';
import { ApiSessionContextUsage } from '../../types/api';

function useTelemetryPopoverState() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setHovered(false);
        setPinned(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setHovered(false);
        setPinned(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const containerProps = {
    ref: containerRef,
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType === 'mouse') setHovered(true);
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType === 'mouse') setHovered(false);
    },
  };

  const togglePinned = () => {
    setPinned((v) => {
      const next = !v;
      if (!next) setHovered(false);
      return next;
    });
  };

  return { open, containerProps, togglePinned };
}

interface ContextUsagePopoverProps {
  usage: ApiSessionContextUsage | null;
  modelContextWindow?: number | null;
}

function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${m % 1 === 0 ? m.toFixed(0) : m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 || k % 1 === 0 ? Math.round(k) : k.toFixed(1)}K`;
  }
  return `${Math.round(tokens)}`;
}

export const ContextUsagePopover: React.FC<ContextUsagePopoverProps> = ({
  usage,
  modelContextWindow,
}) => {
  const { open, containerProps, togglePinned } = useTelemetryPopoverState();

  if (!usage) return null;

  const contextWindow =
    modelContextWindow && modelContextWindow > 0 ? modelContextWindow : usage.contextWindow;
  const totalTokens = usage.totalTokens;
  const percent =
    contextWindow > 0 ? Math.min(100, Math.round((totalTokens / contextWindow) * 100)) : usage.percent;

  const chatTokens = typeof usage.chatTokens === 'number' ? usage.chatTokens : usage.messagesTokens;
  const toolOutputTokens =
    typeof usage.toolOutputTokens === 'number'
      ? usage.toolOutputTokens
      : Math.max(0, usage.messagesTokens - chatTokens);
  const hasSplitMessages = typeof usage.toolOutputTokens === 'number' && typeof usage.chatTokens === 'number';

  const systemPct = contextWindow > 0 ? Math.min(100, (usage.systemTokens / contextWindow) * 100) : 0;
  const toolsPct =
    contextWindow > 0 ? Math.min(100 - systemPct, (usage.toolsTokens / contextWindow) * 100) : 0;
  const chatPct =
    contextWindow > 0
      ? Math.min(100 - systemPct - toolsPct, (chatTokens / contextWindow) * 100)
      : 0;
  const toolOutPct =
    contextWindow > 0
      ? Math.min(100 - systemPct - toolsPct - chatPct, (toolOutputTokens / contextWindow) * 100)
      : 0;

  const isDanger = percent >= 85;
  const isWarn = percent >= 70 && percent < 85;

  const ringStroke = isDanger
    ? '#e11d48'
    : isWarn
      ? '#d97706'
      : '#64748b';

  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - Math.min(100, Math.max(percent, totalTokens > 0 ? 2 : 0)) / 100);

  return (
    <div className="relative" {...containerProps}>
      <button
        type="button"
        onClick={togglePinned}
        aria-expanded={open}
        title={`当前会话上下文占用 ${percent}%（~${formatTokenCount(totalTokens)} / ${formatTokenCount(contextWindow)}）`}
        className={`h-5 px-1.5 rounded-md inline-flex items-center gap-1 text-[10.5px] font-medium tabular-nums transition-colors cursor-pointer ${
          isDanger
            ? 'text-rose-600 dark:text-rose-300 hover:bg-rose-100/70 dark:hover:bg-rose-950/60'
            : isWarn
              ? 'text-amber-700 dark:text-amber-300 hover:bg-amber-100/70 dark:hover:bg-amber-950/60'
              : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-white/90 dark:hover:bg-slate-800/80'
        }`}
      >
        <svg className="h-3.5 w-3.5 -rotate-90 shrink-0" viewBox="0 0 16 16" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeOpacity="0.22"
            strokeWidth="2.2"
          />
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke={ringStroke}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <span>{percent}%</span>
      </button>

      {open && (
        <div className="fixed sm:absolute right-3 sm:right-0 bottom-20 sm:bottom-full sm:mb-2 w-[min(17.5rem,calc(100vw-1.5rem))] rounded-2xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-[0_10px_30px_-8px_rgba(15,23,42,0.16)] dark:shadow-2xl p-3.5 z-50">
          {/* Header */}
          <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
            <div className="flex items-baseline gap-1.5">
              <span className="text-slate-500 dark:text-slate-400">上下文已用</span>
              <span
                className={`font-semibold tabular-nums ${
                  isDanger
                    ? 'text-rose-600 dark:text-rose-400'
                    : isWarn
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-slate-900 dark:text-white'
                }`}
              >
                {percent}%
              </span>
            </div>
            <span className="font-mono text-[12px] font-medium text-slate-800 dark:text-slate-200 tabular-nums">
              {usage.exact ? '' : '~'}
              {formatTokenCount(totalTokens)} / {formatTokenCount(contextWindow)}
            </span>
          </div>

          {/* Multi-segment progress bar */}
          <div className="mt-2.5 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden flex gap-[1.5px]">
            {systemPct > 0 && (
              <div
                style={{ width: `${Math.max(systemPct, 1.5)}%` }}
                className="h-full bg-slate-400 dark:bg-slate-500 rounded-l-full"
              />
            )}
            {toolsPct > 0 && (
              <div
                style={{ width: `${Math.max(toolsPct, 1.5)}%` }}
                className="h-full bg-violet-400 dark:bg-violet-500"
              />
            )}
            {chatPct > 0 && (
              <div
                style={{ width: `${Math.max(chatPct, 1.5)}%` }}
                className={`h-full bg-blue-500 dark:bg-blue-400 ${toolOutPct <= 0 ? 'rounded-r-full' : ''}`}
              />
            )}
            {toolOutPct > 0 && (
              <div
                style={{ width: `${Math.max(toolOutPct, 1.5)}%` }}
                className="h-full bg-amber-400 dark:bg-amber-500 rounded-r-full"
              />
            )}
          </div>

          {/* Breakdown rows */}
          <div className="mt-3 space-y-2 text-[12px]">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <span className="h-2.5 w-2.5 rounded-[3px] bg-slate-400 dark:bg-slate-500 shrink-0" />
                <span>系统提示词</span>
              </span>
              <span className="font-mono text-slate-800 dark:text-slate-200 tabular-nums">
                ~{formatTokenCount(usage.systemTokens)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <span className="h-2.5 w-2.5 rounded-[3px] bg-violet-400 dark:bg-violet-500 shrink-0" />
                <span>工具定义</span>
              </span>
              <span className="font-mono text-slate-800 dark:text-slate-200 tabular-nums">
                ~{formatTokenCount(usage.toolsTokens)}
              </span>
            </div>
            {hasSplitMessages ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
                    <span className="h-2.5 w-2.5 rounded-[3px] bg-blue-500 dark:bg-blue-400 shrink-0" />
                    <span>对话正文</span>
                  </span>
                  <span className="font-mono text-slate-800 dark:text-slate-200 tabular-nums">
                    ~{formatTokenCount(chatTokens)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
                    <span className="h-2.5 w-2.5 rounded-[3px] bg-amber-400 dark:bg-amber-500 shrink-0" />
                    <span>工具调用与结果</span>
                  </span>
                  <span className="font-mono text-slate-800 dark:text-slate-200 tabular-nums">
                    ~{formatTokenCount(toolOutputTokens)}
                  </span>
                </div>
              </>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
                  <span className="h-2.5 w-2.5 rounded-[3px] bg-blue-500 dark:bg-blue-400 shrink-0" />
                  <span>对话消息</span>
                </span>
                <span className="font-mono text-slate-800 dark:text-slate-200 tabular-nums">
                  ~{formatTokenCount(usage.messagesTokens)}
                </span>
              </div>
            )}
          </div>

          {(usage.cacheHitRate !== null && usage.cacheHitRate !== undefined) ||
          (usage.prunedCount ?? 0) > 0 ||
          (usage.compactedCount ?? 0) > 0 ? (
            <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              {usage.cacheHitRate !== null && usage.cacheHitRate !== undefined && (
                <span className="inline-flex items-center gap-1 font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                  <span>缓存命中 {usage.cacheHitRate}%</span>
                </span>
              )}
              <span className="font-mono tabular-nums ml-auto">
                {(usage.prunedCount ?? 0) > 0 ? `裁剪 ${usage.prunedCount}` : ''}
                {(usage.prunedCount ?? 0) > 0 && (usage.compactedCount ?? 0) > 0 ? ' · ' : ''}
                {(usage.compactedCount ?? 0) > 0 ? `压缩 ${usage.compactedCount}` : ''}
              </span>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};

function formatDurationCn(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 秒';
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec < 10 ? totalSec.toFixed(1) : Math.round(totalSec)} 秒`;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.round(totalSec % 60);
  if (mins < 60) return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs} 小时 ${remMins} 分` : `${hrs} 小时`;
}

function formatTokenK(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m >= 100 || m % 1 === 0 ? Math.round(m) : m.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${k >= 100 || k % 1 === 0 ? Math.round(k) : k.toFixed(1)}K`;
  }
  return `${Math.round(n)}`;
}

const SessionStatsPill: React.FC<{ usage: ApiSessionContextUsage }> = ({ usage }) => {
  const { open, containerProps, togglePinned } = useTelemetryPopoverState();

  const turns = usage.turnsCount ?? 0;
  const steps = usage.stepsCount ?? 0;
  if (turns <= 0) return null;

  const totalDurationMs = usage.totalDurationMs ?? 0;
  const toolCallsCount = usage.toolCallsCount ?? 0;
  const avgStepMs = steps > 0 && totalDurationMs > 0 ? totalDurationMs / steps : 0;
  const prunedCount = usage.prunedCount ?? 0;
  const compactedCount = usage.compactedCount ?? 0;

  return (
    <div className="relative" {...containerProps}>
      <button
        type="button"
        onClick={togglePinned}
        aria-expanded={open}
        className="h-5 px-1.5 rounded-md inline-flex items-center gap-1 text-[10.5px] font-medium tabular-nums text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-white/90 dark:hover:bg-slate-800/80 transition-colors cursor-pointer whitespace-nowrap"
      >
        <Gauge className="w-3 h-3 text-slate-400 shrink-0" />
        <span>
          {turns}
          <span className="hidden sm:inline"> </span>轮{' '}
          {steps > 0 ? (
            <>
              {steps}
              <span className="hidden sm:inline"> </span>步
            </>
          ) : null}
        </span>
      </button>

      {open && (
        <div className="fixed sm:absolute left-3 sm:left-0 bottom-20 sm:bottom-full sm:mb-2 w-[min(16.5rem,calc(100vw-1.5rem))] rounded-2xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-[0_10px_30px_-8px_rgba(15,23,42,0.16)] dark:shadow-2xl p-3.5 z-50">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800 text-[12px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
              <Gauge className="w-3.5 h-3.5 text-slate-500" />
              <span>会话统计</span>
            </span>
            <span className="font-semibold text-slate-900 dark:text-white tabular-nums">
              {turns} 轮 {steps} 步
            </span>
          </div>
          <div className="mt-2.5 space-y-1.5 text-[11.5px]">
            {totalDurationMs > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">累计用时</span>
                <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                  {formatDurationCn(totalDurationMs)}
                </span>
              </div>
            )}
            {avgStepMs > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">平均每步耗时</span>
                <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                  {formatDurationCn(avgStepMs)}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">工具调用</span>
              <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                {toolCallsCount} 次
              </span>
            </div>
            {(prunedCount > 0 || compactedCount > 0) && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">上下文整理</span>
                <span className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                  裁剪 {prunedCount} · 压缩 {compactedCount}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

const TokenUsagePill: React.FC<{ usage: ApiSessionContextUsage }> = ({ usage }) => {
  const { open, containerProps, togglePinned } = useTelemetryPopoverState();

  const cumInput = usage.cumulativeInputTokens ?? 0;
  const cumCacheRead = usage.cumulativeCacheReadTokens ?? 0;
  const cumOutput = usage.cumulativeOutputTokens ?? 0;
  const cumReasoning = usage.cumulativeReasoningTokens ?? 0;
  const cumPrompt = cumInput + cumCacheRead;
  const cumTotal = cumPrompt + cumOutput;

  if (cumTotal <= 0 && usage.totalTokens <= 0) return null;

  const displayTotal = cumTotal > 0 ? cumTotal : usage.totalTokens;
  const hitRate =
    cumPrompt > 0
      ? Math.min(100, Math.round((cumCacheRead / cumPrompt) * 1000) / 10)
      : usage.cacheHitRate ?? null;

  return (
    <div className="relative" {...containerProps}>
      <button
        type="button"
        onClick={togglePinned}
        aria-expanded={open}
        className="h-5 px-1.5 rounded-md inline-flex items-center gap-1 text-[10.5px] font-medium tabular-nums text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-white/90 dark:hover:bg-slate-800/80 transition-colors cursor-pointer whitespace-nowrap"
      >
        <Database className="w-3 h-3 text-slate-400 shrink-0" />
        <span>
          {formatTokenCount(displayTotal)} <span className="hidden sm:inline">tok</span>
          {hitRate !== null && (
            <>
              {' · '}
              <span className="hidden sm:inline">缓存命中 </span>
              <span className={hitRate >= 50 ? 'text-emerald-600 dark:text-emerald-400' : ''}>
                {hitRate}%
              </span>
            </>
          )}
        </span>
      </button>

      {open && (
        <div className="fixed sm:absolute left-1/2 -translate-x-1/2 bottom-20 sm:bottom-full sm:mb-2 w-[min(17rem,calc(100vw-1.5rem))] rounded-2xl border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-[0_10px_30px_-8px_rgba(15,23,42,0.16)] dark:shadow-2xl p-3.5 z-50">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800 text-[12px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
              <Database className="w-3.5 h-3.5 text-slate-500" />
              <span>Token 用量</span>
              <span className="text-[10px] font-normal text-slate-400">累计</span>
            </span>
            <span
              className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums"
              title={`${Math.round(displayTotal).toLocaleString('en-US')} tok`}
            >
              {formatTokenK(displayTotal)} tok
            </span>
          </div>
          <div className="mt-2.5 space-y-1.5 text-[11.5px]">
            {hitRate !== null && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">缓存命中</span>
                <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                  {hitRate}%
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">未缓存输入</span>
              <span
                className="font-mono tabular-nums text-slate-800 dark:text-slate-200"
                title={`${Math.round(cumInput).toLocaleString('en-US')} tok`}
              >
                {formatTokenK(cumInput)} tok
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">缓存读取</span>
              <span
                className="font-mono tabular-nums text-slate-800 dark:text-slate-200"
                title={`${Math.round(cumCacheRead).toLocaleString('en-US')} tok`}
              >
                {formatTokenK(cumCacheRead)} tok
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">输出</span>
              <span
                className="font-mono tabular-nums text-slate-800 dark:text-slate-200"
                title={`${Math.round(cumOutput).toLocaleString('en-US')} tok`}
              >
                {formatTokenK(cumOutput)} tok
              </span>
            </div>
            {cumReasoning > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">其中思考</span>
                <span
                  className="font-mono tabular-nums text-slate-600 dark:text-slate-300"
                  title={`${Math.round(cumReasoning).toLocaleString('en-US')} tok`}
                >
                  {formatTokenK(cumReasoning)} tok
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const SessionTelemetryBar: React.FC<ContextUsagePopoverProps> = ({
  usage,
  modelContextWindow,
}) => {
  if (!usage) return null;

  return (
    <div className="flex flex-wrap items-center justify-center gap-1 px-1.5 pt-0 pb-0.5 select-none">
      <SessionStatsPill usage={usage} />
      {(usage.turnsCount ?? 0) > 0 && (
        <span aria-hidden="true" className="h-3 w-px bg-slate-200/90 dark:bg-slate-700/80" />
      )}
      <TokenUsagePill usage={usage} />
      <span aria-hidden="true" className="h-3 w-px bg-slate-200/90 dark:bg-slate-700/80" />
      <ContextUsagePopover usage={usage} modelContextWindow={modelContextWindow} />
    </div>
  );
};
