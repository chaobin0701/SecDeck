import React, { useMemo, useState } from 'react';
import { Brain, ChevronDown, Loader2, Wrench } from 'lucide-react';
import { ApiSideQuestionItem, ApiSideTimelineEntry } from '../../types/api';
import { MarkdownRenderer } from '../MarkdownRenderer';

export const SIDE_TOOL_LABELS: Record<string, string> = {
  get_findings_batch: '批量读取漏洞详情',
  get_finding: '核查漏洞详情',
  list_findings: '读取漏洞清单',
  list_project_facts: '检索探索图谱',
  get_fact_neighbors: '核查图谱关联',
  list_project_intelligence: '检索项目情报库',
  get_project: '读取项目配置',
  search_conversation_messages: '检索主对话历史',
  read_conversation_messages: '读取主对话全文',
  get_session_tool_calls: '核查执行日志',
  get_tool_call_detail: '读取工具详细报文',
  list_project_files: '查看项目资料目录',
  read_project_file: '读取项目资料文件',
  load_skill: '载入技能规范',
  propose_report_update: '生成报告完整初稿',
  append_report_section: '分批追加报告章节',
  propose_report_patch: '局部修订报告正文',
  update_report_fields: '填写模板封面字段',
  save_chat_image_to_project: '归档图片至项目资料库',
  generate_risk_chart: '生成风险等级分布图',
  generate_attack_graph_image: '生成渗透线路图',
  list_report_history: '查看报告历史版本',
  rollback_report_version: '恢复报告历史版本',
  propose_template_update: '生成模板修订草案',
};

export function formatSideToolLabel(name: string): string {
  return SIDE_TOOL_LABELS[name] ?? name;
}

export function formatExecutionDuration(ms?: number): string {
  if (!ms || ms < 100) return '';
  if (ms < 1000) return `${Math.max(0.1, ms / 1000).toFixed(1)}s`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min}m ${sec}s` : `${min}m`;
}

export function extractSideItemTimeline(item: ApiSideQuestionItem): {
  entries: ApiSideTimelineEntry[];
  durationMs: number;
} {
  const metaDuration =
    typeof item.modelMeta?.durationMs === 'number' && item.modelMeta.durationMs > 0
      ? item.modelMeta.durationMs
      : (() => {
          const start = new Date(item.createdAt).getTime();
          const end = new Date(item.updatedAt).getTime();
          return Number.isFinite(start) && Number.isFinite(end) && end > start ? end - start : 0;
        })();

  if (Array.isArray(item.modelMeta?.timeline) && item.modelMeta.timeline.length > 0) {
    return { entries: item.modelMeta.timeline, durationMs: metaDuration };
  }

  // Graceful fallback for historical turns created before timeline persistence
  const entries: ApiSideTimelineEntry[] = [];
  const reasoning = typeof item.modelMeta?.reasoning === 'string' ? item.modelMeta.reasoning.trim() : '';
  if (reasoning) {
    entries.push({
      kind: 'thought',
      id: `legacy-thought-${item.id}`,
      text: reasoning,
      ...(typeof item.modelMeta?.reasoningDurationMs === 'number' && item.modelMeta.reasoningDurationMs > 0
        ? { durationMs: item.modelMeta.reasoningDurationMs }
        : {}),
    });
  }
  const toolsUsed = Array.isArray(item.usage?.toolsUsed) ? item.usage.toolsUsed : [];
  toolsUsed.forEach((t, idx) => {
    if (!t?.name) return;
    entries.push({
      kind: 'tool',
      id: `legacy-tool-${item.id}-${idx}`,
      name: t.name,
      status: t.ok === false ? 'failed' : 'success',
    });
  });

  return { entries, durationMs: metaDuration };
}

type GroupedEntry =
  | { kind: 'tool-group'; tools: Array<Extract<ApiSideTimelineEntry, { kind: 'tool' }>> }
  | { kind: 'thought'; entry: Extract<ApiSideTimelineEntry, { kind: 'thought' }> }
  | { kind: 'narration'; entry: Extract<ApiSideTimelineEntry, { kind: 'narration' }> };

function groupTimelineEntries(entries: ApiSideTimelineEntry[]): GroupedEntry[] {
  const result: GroupedEntry[] = [];
  let toolBuffer: Array<Extract<ApiSideTimelineEntry, { kind: 'tool' }>> = [];
  const flushTools = () => {
    if (toolBuffer.length > 0) {
      result.push({ kind: 'tool-group', tools: toolBuffer });
      toolBuffer = [];
    }
  };
  for (const entry of entries) {
    if (entry.kind === 'tool') {
      toolBuffer.push(entry);
    } else {
      flushTools();
      if (entry.kind === 'thought') {
        result.push({ kind: 'thought', entry });
      } else {
        result.push({ kind: 'narration', entry });
      }
    }
  }
  flushTools();
  return result;
}

interface SideExecutionTimelineProps {
  entries: ApiSideTimelineEntry[];
  isRunning: boolean;
  isThinking?: boolean;
  durationMs?: number;
  sessionId?: string;
  onPreviewImage?: (url: string, filename: string) => void;
}

export const SideExecutionTimeline: React.FC<SideExecutionTimelineProps> = ({
  entries,
  isRunning,
  isThinking = false,
  durationMs = 0,
  sessionId,
  onPreviewImage,
}) => {
  // User override: null means follow automatic behavior (expanded while streaming, auto-collapsed when done)
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});

  const isOpen = userExpanded !== null ? userExpanded : isRunning;
  const grouped = useMemo(() => groupTimelineEntries(entries), [entries]);
  const stepCount = entries.length;

  if (!isRunning && stepCount === 0) return null;

  const durationLabel = formatExecutionDuration(durationMs);

  const renderToolRow = (
    tool: Extract<ApiSideTimelineEntry, { kind: 'tool' }>,
    nested = false,
  ) => {
    const label = formatSideToolLabel(tool.name);
    const toolDur = formatExecutionDuration(tool.durationMs);
    return (
      <div
        key={tool.id}
        className={`flex min-h-6 items-center gap-1.5 py-0.5 text-[12.5px] text-slate-500 dark:text-slate-400 ${
          nested ? '' : ''
        }`}
      >
        {tool.status === 'running' ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand" />
        ) : (
          <Wrench className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
        )}
        <span className="min-w-0 truncate">{label}</span>
        {tool.status === 'running' ? (
          <span className="shrink-0 text-[11.5px] font-medium text-sky-600 dark:text-sky-400">
            执行中
          </span>
        ) : tool.status === 'failed' ? (
          <span className="shrink-0 text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
            失败
          </span>
        ) : toolDur ? (
          <span className="shrink-0 text-[11px] text-slate-400 tabular-nums">{toolDur}</span>
        ) : null}
      </div>
    );
  };

  const renderToolGroup = (tools: Array<Extract<ApiSideTimelineEntry, { kind: 'tool' }>>) => {
    if (tools.length === 1) return renderToolRow(tools[0]!);
    const uniqueLabels = [...new Set(tools.map((t) => formatSideToolLabel(t.name)))];
    const summaryNames =
      uniqueLabels.length <= 3
        ? uniqueLabels.join('、')
        : `${uniqueLabels.slice(0, 3).join('、')} 等`;
    const failedCount = tools.filter((t) => t.status === 'failed').length;
    const anyRunning = tools.some((t) => t.status === 'running');
    return (
      <details key={`tg-${tools[0]!.id}`} className="group/tool-group" open={anyRunning}>
        <summary className="inline-flex max-w-full cursor-pointer list-none items-center gap-1.5 py-0.5 text-[12.5px] text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 [&::-webkit-details-marker]:hidden">
          {anyRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand" />
          ) : (
            <Wrench className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          )}
          <span className="min-w-0 truncate">
            调用了 {tools.length} 次工具（{summaryNames}）
          </span>
          {failedCount > 0 ? (
            <span className="shrink-0 text-[11.5px] text-rose-600 dark:text-rose-400">
              {failedCount} 项异常
            </span>
          ) : anyRunning ? (
            <span className="shrink-0 text-[11.5px] text-sky-600 dark:text-sky-400">执行中</span>
          ) : null}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform group-open/tool-group:rotate-180" />
        </summary>
        <div className="ml-1.5 mt-0.5 space-y-0.5 border-l border-slate-200/80 pl-3 dark:border-slate-700/80">
          {tools.map((tool) => renderToolRow(tool, true))}
        </div>
      </details>
    );
  };

  return (
    <div className="mb-2">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setUserExpanded((prev) => !(prev !== null ? prev : isRunning))}
        className="inline-flex cursor-pointer items-center gap-1.5 py-0.5 text-[13px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-colors"
      >
        {isRunning && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand" />}
        <span>
          {isRunning
            ? stepCount > 0
              ? `执行过程 · ${stepCount} 步`
              : '正在思考与读取上下文...'
            : durationLabel
              ? `已执行 ${durationLabel}${stepCount > 0 ? ` · ${stepCount} 步` : ''}`
              : `执行过程${stepCount > 0 ? ` · ${stepCount} 步` : ''}`}
        </span>
        {stepCount > 0 && (
          <ChevronDown
            className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        )}
      </button>

      {isOpen && stepCount > 0 && (
        <div className="mt-1.5 border-l-2 border-slate-200/80 pl-3.5 dark:border-slate-800 space-y-2">
          {grouped.map((g, gIdx) => {
            if (g.kind === 'tool-group') {
              return renderToolGroup(g.tools);
            }
            if (g.kind === 'narration') {
              return (
                <div
                  key={g.entry.id}
                  className="text-[13px] leading-relaxed text-slate-700 dark:text-slate-200"
                >
                  <MarkdownRenderer
                    content={g.entry.text}
                    sessionId={sessionId}
                    onPreviewImage={onPreviewImage}
                  />
                </div>
              );
            }
            const thought = g.entry;
            const isLastEntry = gIdx === grouped.length - 1;
            const isActivelyStreamingThought = Boolean(isRunning && isThinking && isLastEntry);
            const manual = expandedThoughts[thought.id];
            const thoughtOpen = manual !== undefined ? manual : isActivelyStreamingThought;
            const thoughtDur = formatExecutionDuration(thought.durationMs);

            return (
              <div key={thought.id} className="space-y-1">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedThoughts((prev) => ({
                      ...prev,
                      [thought.id]: !thoughtOpen,
                    }))
                  }
                  className="inline-flex items-center gap-1.5 py-0.5 text-[12.5px] text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer transition-colors"
                >
                  {isActivelyStreamingThought ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-brand" />
                  ) : (
                    <Brain className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  )}
                  <span>
                    {isActivelyStreamingThought
                      ? '正在思考...'
                      : thoughtDur
                        ? `思考过程（${thoughtDur}）`
                        : '思考过程'}
                  </span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                      thoughtOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {thoughtOpen && (
                  <div className="max-h-48 overflow-y-auto rounded-lg bg-slate-50/90 dark:bg-slate-900/60 border border-slate-200/60 dark:border-slate-800 px-2.5 py-2 text-[12px] leading-relaxed text-slate-500 dark:text-slate-400 whitespace-pre-wrap break-words">
                    {thought.text}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
