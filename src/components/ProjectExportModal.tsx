import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Download, FileCode2, FileText, FolderArchive, Globe } from 'lucide-react';
import { Modal } from './ui/Modal';
import { apiClient, ApiError } from '../lib/api-client';
import {
  ProjectFactItem,
  ProjectRecord,
  ProjectVulnerabilityItem,
  ToastMessage,
  VulnerabilitySeverity,
} from '../types/sentinelforge';
import { extractHostFromFact, extractHostFromVuln } from '../utils/projectTargets';

export interface ProjectExportModalProps {
  open: boolean;
  project: ProjectRecord | null;
  vulns: ProjectVulnerabilityItem[];
  facts: ProjectFactItem[];
  onClose: () => void;
  onToast: (toast: Omit<ToastMessage, 'id'>) => void;
}

const SEVERITY_LABELS: Record<VulnerabilitySeverity, string> = {
  critical: '严重',
  high: '高危',
  medium: '中危',
  low: '低危',
  info: '信息',
};

const SEVERITY_DOT: Record<VulnerabilitySeverity, string> = {
  critical: 'bg-rose-600',
  high: 'bg-orange-500',
  medium: 'bg-amber-500',
  low: 'bg-sky-500',
  info: 'bg-slate-400',
};

export const ProjectExportModal: React.FC<ProjectExportModalProps> = ({
  open,
  project,
  vulns,
  facts,
  onClose,
  onToast,
}) => {
  const [format, setFormat] = useState<'markdown' | 'json' | 'archive'>('markdown');
  const [customTitle, setCustomTitle] = useState('');
  const [hostFilter, setHostFilter] = useState<string>('all');
  const [selectedFindingIds, setSelectedFindingIds] = useState<Set<string>>(new Set());
  const [includeFacts, setIncludeFacts] = useState(false);
  const [factsExpanded, setFactsExpanded] = useState(false);
  const [selectedFactIds, setSelectedFactIds] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);

  const activeFacts = useMemo(
    () => facts.filter((f) => f.status !== 'deprecated'),
    [facts]
  );

  const knownHosts = useMemo(() => {
    const hosts = new Set<string>();
    vulns.forEach((v) => {
      const h = extractHostFromVuln(v);
      if (h) hosts.add(h);
    });
    return Array.from(hosts).sort((a, b) => a.localeCompare(b));
  }, [vulns]);

  useEffect(() => {
    if (!open || !project) return;
    setCustomTitle(project.name);
    setHostFilter('all');
    setSelectedFindingIds(new Set(vulns.map((v) => v.id)));
    setIncludeFacts(false);
    setFactsExpanded(false);
    setSelectedFactIds(new Set(activeFacts.map((f) => f.id)));
  }, [open, project, vulns, activeFacts]);

  const visibleVulns = useMemo(() => {
    if (hostFilter === 'all') return vulns;
    if (hostFilter === '__none__') return vulns.filter((v) => !extractHostFromVuln(v));
    return vulns.filter((v) => extractHostFromVuln(v) === hostFilter);
  }, [vulns, hostFilter]);

  const visibleFacts = useMemo(() => {
    if (hostFilter === 'all') return activeFacts;
    if (hostFilter === '__none__') {
      return activeFacts.filter((f) => !extractHostFromFact(f, knownHosts));
    }
    return activeFacts.filter((f) => extractHostFromFact(f, knownHosts) === hostFilter);
  }, [activeFacts, hostFilter, knownHosts]);

  const handleSelectByHost = (host: string) => {
    setHostFilter(host);
    if (host === 'all') return;
    const matchingVulns =
      host === '__none__'
        ? vulns.filter((v) => !extractHostFromVuln(v))
        : vulns.filter((v) => extractHostFromVuln(v) === host);
    setSelectedFindingIds(new Set(matchingVulns.map((v) => v.id)));
    const matchingFacts =
      host === '__none__'
        ? activeFacts.filter((f) => !extractHostFromFact(f, knownHosts))
        : activeFacts.filter((f) => extractHostFromFact(f, knownHosts) === host);
    setSelectedFactIds(new Set(matchingFacts.map((f) => f.id)));
    if (project && host !== '__none__') {
      setCustomTitle(`${project.name} - ${host}`);
    } else if (project) {
      setCustomTitle(project.name);
    }
  };

  const toggleFinding = (id: string) => {
    setSelectedFindingIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleFact = (id: string) => {
    setSelectedFactIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExport = async () => {
    if (!project || exporting) return;
    setExporting(true);
    const ext = format === 'markdown' ? 'md' : format === 'archive' ? 'zip' : 'json';
    const finalTitle = customTitle.trim() || project.name;
    const safeFilename = `${finalTitle.replace(/[\\/:*?"<>|]+/g, '-')}.${ext}`;
    try {
      await apiClient.downloadPost(
        `/api/v1/projects/${encodeURIComponent(project.id)}/report`,
        {
          format,
          title: finalTitle,
          findingIds: Array.from(selectedFindingIds),
          factIds: includeFacts ? Array.from(selectedFactIds) : [],
          includeFacts,
        },
        safeFilename
      );
      onToast({ title: '导出成功', message: `已下载 ${safeFilename}` });
      onClose();
    } catch (err) {
      onToast({
        title: '导出失败',
        message: err instanceof ApiError ? err.message : '无法导出报告',
        variant: 'error',
      });
    } finally {
      setExporting(false);
    }
  };

  if (!project) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="导出项目报告"
      size="xl"
      bodyClassName="p-5 space-y-4 max-h-[75vh] overflow-y-auto"
      footer={
        <div className="flex items-center justify-between gap-3">
          <div className="text-[12.5px] text-slate-500">
            已选 <span className="font-semibold text-slate-800 dark:text-slate-100">{selectedFindingIds.size}</span> 条漏洞
            {includeFacts && (
              <>
                {' '}·{' '}
                <span className="font-semibold text-slate-800 dark:text-slate-100">{selectedFactIds.size}</span> 条事实
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-[13px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExport()}
              className="h-9 px-4 rounded-lg bg-brand hover:bg-brand-hover text-brand-fg text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exporting ? '导出中...' : '确认导出'}</span>
            </button>
          </div>
        </div>
      }
    >
      {/* Title + Format */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
            报告标题（可选）
          </label>
          <input
            type="text"
            value={customTitle}
            onChange={(e) => setCustomTitle(e.target.value)}
            placeholder={project.name}
            className="w-full h-9.5 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13.5px] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-brand"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-200">
            导出格式
          </label>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: 'markdown', label: 'Markdown', icon: FileText },
                { id: 'json', label: 'JSON', icon: FileCode2 },
                { id: 'archive', label: '证据包 ZIP', icon: FolderArchive },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = format === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFormat(opt.id)}
                  className={`h-9.5 px-2.5 rounded-lg border text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    active
                      ? 'border-brand bg-sky-50 dark:bg-sky-950/60 text-brand-text dark:text-sky-300'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Host / Site Quick Filter */}
      {knownHosts.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[12px] font-semibold text-slate-500">
            按站点快速圈选（点击站点将自动勾选该站点下的漏洞与事实）
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => {
                setHostFilter('all');
                setCustomTitle(project.name);
              }}
              className={`px-2.5 py-1 rounded-lg border text-[12px] font-medium cursor-pointer transition-colors ${
                hostFilter === 'all'
                  ? 'border-brand bg-sky-50 dark:bg-sky-950/60 text-brand-text'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50'
              }`}
            >
              全部站点 ({vulns.length})
            </button>
            {knownHosts.map((host) => {
              const count = vulns.filter((v) => extractHostFromVuln(v) === host).length;
              return (
                <button
                  key={host}
                  type="button"
                  onClick={() => handleSelectByHost(host)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[12px] font-mono cursor-pointer transition-colors ${
                    hostFilter === host
                      ? 'border-brand bg-sky-50 dark:bg-sky-950/60 text-brand-text'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <Globe className="w-3 h-3 opacity-70" />
                  <span>{host}</span>
                  <span className="opacity-70">({count})</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Findings Checklist */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
        <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
            选择要导出的漏洞 ({selectedFindingIds.size} / {vulns.length})
          </span>
          <div className="flex items-center gap-2 text-[12px]">
            <button
              type="button"
              onClick={() => {
                setSelectedFindingIds((prev) => {
                  const next = new Set(prev);
                  visibleVulns.forEach((v) => next.add(v.id));
                  return next;
                });
              }}
              className="text-brand-text hover:underline cursor-pointer"
            >
              全选当前
            </button>
            <span className="text-slate-300">|</span>
            <button
              type="button"
              onClick={() => {
                setSelectedFindingIds((prev) => {
                  const next = new Set(prev);
                  visibleVulns.forEach((v) => next.delete(v.id));
                  return next;
                });
              }}
              className="text-slate-500 hover:underline cursor-pointer"
            >
              清空当前
            </button>
          </div>
        </div>

        <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
          {visibleVulns.length === 0 ? (
            <div className="px-4 py-6 text-center text-[12.5px] text-slate-400">
              当前筛选范围内暂无漏洞记录
            </div>
          ) : (
            visibleVulns.map((v) => {
              const checked = selectedFindingIds.has(v.id);
              return (
                <label
                  key={v.id}
                  className="flex items-start gap-2.5 px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    onClick={() => toggleFinding(v.id)}
                    className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors cursor-pointer ${
                      checked
                        ? 'bg-brand border-brand text-white'
                        : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                    }`}
                  >
                    {checked && <Check className="w-3 h-3" />}
                  </button>
                  <div className="min-w-0 flex-1" onClick={() => toggleFinding(v.id)}>
                    <div className="flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${SEVERITY_DOT[v.severity]}`} />
                      <span className="text-[11.5px] font-medium text-slate-500 shrink-0">
                        {SEVERITY_LABELS[v.severity]}
                      </span>
                      <span className="text-[13px] font-medium text-slate-800 dark:text-slate-100 truncate">
                        {v.title}
                      </span>
                    </div>
                    {v.target && (
                      <div className="text-[11.5px] font-mono text-slate-400 truncate mt-0.5">
                        {v.target}
                      </div>
                    )}
                  </div>
                </label>
              );
            })
          )}
        </div>
      </div>

      {/* Optional Facts Checklist */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
        <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 flex items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={includeFacts}
              onChange={(e) => {
                setIncludeFacts(e.target.checked);
                if (e.target.checked) setFactsExpanded(true);
              }}
              className="rounded border-slate-300 text-brand-text focus:ring-brand"
            />
            <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">
              附带项目事实 ({includeFacts ? selectedFactIds.size : 0} / {activeFacts.length})
            </span>
          </label>

          {activeFacts.length > 0 && (
            <button
              type="button"
              onClick={() => setFactsExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[12px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              <span>{factsExpanded ? '收起列表' : '展开勾选'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${factsExpanded ? 'rotate-180' : ''}`}
              />
            </button>
          )}
        </div>

        {factsExpanded && activeFacts.length > 0 && (
          <div className="border-t border-slate-200 dark:border-slate-700">
            <div className="px-3.5 py-1.5 bg-white dark:bg-slate-900 border-b border-slate-100 dark:border-slate-800 flex justify-end gap-2 text-[12px]">
              <button
                type="button"
                onClick={() => {
                  setIncludeFacts(true);
                  setSelectedFactIds((prev) => {
                    const next = new Set(prev);
                    visibleFacts.forEach((f) => next.add(f.id));
                    return next;
                  });
                }}
                className="text-brand-text hover:underline cursor-pointer"
              >
                全选当前
              </button>
              <span className="text-slate-300">|</span>
              <button
                type="button"
                onClick={() => {
                  setSelectedFactIds((prev) => {
                    const next = new Set(prev);
                    visibleFacts.forEach((f) => next.delete(f.id));
                    return next;
                  });
                }}
                className="text-slate-500 hover:underline cursor-pointer"
              >
                清空当前
              </button>
            </div>
            <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {visibleFacts.map((f) => {
                const checked = includeFacts && selectedFactIds.has(f.id);
                return (
                  <label
                    key={f.id}
                    className="flex items-start gap-2.5 px-3.5 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      onClick={() => {
                        if (!includeFacts) setIncludeFacts(true);
                        toggleFact(f.id);
                      }}
                      className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors cursor-pointer ${
                        checked
                          ? 'bg-brand border-brand text-white'
                          : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                      }`}
                    >
                      {checked && <Check className="w-3 h-3" />}
                    </button>
                    <div
                      className="min-w-0 flex-1"
                      onClick={() => {
                        if (!includeFacts) setIncludeFacts(true);
                        toggleFact(f.id);
                      }}
                    >
                      <div className="text-[12.5px] font-medium text-slate-800 dark:text-slate-100 truncate">
                        {f.summary}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 truncate">
                        {f.fact_key}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
