import { useEffect, useState } from 'react';
import { apiClient, ApiError } from '../../lib/api-client';
import type {
  ApiReportTemplate,
  ApiReportWordStructure,
  ApiWordFieldSource,
  ApiWordLayout,
} from '../../types/api';

const sources: Record<ApiWordFieldSource, string> = {
  projectName: '项目名称',
  reportTitle: '报告标题',
  reportDate: '版本日期',
  reportVersion: '报告版本号',
  custom: '导出时填写',
};
const defaults: Record<string, ApiWordFieldSource> = {
  项目名称: 'projectName',
  报告标题: 'reportTitle',
  报告日期: 'reportDate',
  版本号: 'reportVersion',
};
const inputClass =
  'w-full min-h-9 px-2 rounded-lg border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800 text-[13px]';
const buttonClass =
  'min-h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-[13px] font-medium disabled:opacity-50 cursor-pointer';

interface Props {
  template: ApiReportTemplate;
  canEdit: boolean;
  onApplied: (template: ApiReportTemplate) => void;
}

export function WordTemplateSettings({ template, canEdit, onApplied }: Props) {
  const base = `/api/v1/report-templates/${encodeURIComponent(template.id)}`;
  const [document, setDocument] = useState<{
    word: ApiReportWordStructure | null;
    layout: ApiWordLayout | null;
    revision: string;
  } | null>(null);
  const [layout, setLayout] = useState<ApiWordLayout | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    setDocument(null);
    setError('');
    void apiClient
      .get<NonNullable<typeof document>>(`${base}/word-layout`)
      .then((result) => {
        if (!active) return;
        setDocument(result);
        setLayout(result.layout);
      })
      .catch(() => {
        if (active) setError('无法读取 Word 模板结构，请检查原模板文件后重试。');
      });
    return () => {
      active = false;
    };
  }, [base, template.updatedAt, refresh]);

  const word = document?.word;
  const markers = word?.boundaries.filter(({ kind }) => kind === 'marker') ?? [];
  const starts = markers.length ? markers : (word?.boundaries ?? []);
  const chosen = starts.find(({ index }) => index === layout?.start);
  const end =
    chosen?.kind === 'marker' && layout
      ? layout.start + 1
      : (layout?.end ?? word?.blockCount ?? 0);
  const fields =
    layout && word
      ? [
          ...new Set(
            word.fields
              .filter(
                ({ block }) => block === undefined || block < layout.start || block >= end,
              )
              .map(({ name }) => name),
          ),
        ]
      : [];

  async function save() {
    if (!document) return;
    setSaving(true);
    setError('');
    try {
      const nextLayout = layout && {
        ...layout,
        fields: Object.fromEntries(
          fields.map((name) => [
            name,
            Object.hasOwn(layout.fields, name)
              ? layout.fields[name]
              : Object.hasOwn(defaults, name)
                ? defaults[name]
                : 'custom',
          ]),
        ),
      };
      const updated = await apiClient.patch<ApiReportTemplate>(`${base}/word-layout`, {
        revision: document.revision,
        layout: nextLayout,
      });
      onApplied(updated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存 Word 套版配置失败。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 text-slate-800 dark:text-slate-100">
      <div>
        <h3 className="text-[14px] font-bold">Word 原版套用</h3>
        <p className="mt-1 text-[12px] text-slate-500 dark:text-slate-400">
          指定正文替换范围，保留原模板的封面、页眉页脚和固定页面。
        </p>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 text-[12.5px] text-rose-600 dark:text-rose-400">
          <span>{error}</span>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              setError('');
              setRefresh((v) => v + 1);
            }}
          >
            重新加载
          </button>
        </div>
      )}

      {word && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="space-y-1 text-[12px]">
              <span>正文起点</span>
              <select
                className={inputClass}
                disabled={!canEdit || markers.length > 1}
                value={layout?.start ?? ''}
                onChange={(event) =>
                  setLayout(
                    event.target.value === ''
                      ? null
                      : {
                          start: Number(event.target.value),
                          end: null,
                          fields: layout?.fields ?? {},
                        },
                  )
                }
              >
                <option value="">使用标准排版</option>
                {starts.map((item) => (
                  <option key={item.index} value={item.index}>
                    {item.label}
                  </option>
                ))}
                {layout && !chosen && (
                  <option value={layout.start}>建议位置无效，请重新选择</option>
                )}
              </select>
            </label>
            {layout && chosen?.kind === 'heading' && (
              <label className="space-y-1 text-[12px]">
                <span>固定附录起点</span>
                <select
                  className={inputClass}
                  disabled={!canEdit}
                  value={layout.end ?? ''}
                  onChange={(event) =>
                    setLayout({
                      ...layout,
                      end: event.target.value === '' ? null : Number(event.target.value),
                    })
                  }
                >
                  <option value="">正文替换至文末</option>
                  {word.boundaries
                    .filter(({ index }) => index > layout.start)
                    .map((item) => (
                      <option key={item.index} value={item.index}>
                        {item.label}
                      </option>
                    ))}
                </select>
              </label>
            )}
          </div>

          {starts.length === 0 && (
            <p className="text-[12px] text-slate-500">
              请将正文起点设为 Word 标题，或单独插入一段 {'{{报告正文}}'}。
            </p>
          )}
          {markers.length > 1 && (
            <p className="text-[12px] text-slate-500">
              请在 Word 原模板中仅保留一个 {'{{报告正文}}'} 标记，再上传模板。
            </p>
          )}

          {fields.length > 0 && layout && (
            <fieldset className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <legend className="mb-2 text-[12px] font-semibold">保留页面的字段映射</legend>
              {fields.map((name) => (
                <label key={name} className="space-y-1 text-[12px]">
                  <span>{name}</span>
                  <select
                    className={inputClass}
                    disabled={!canEdit}
                    value={
                      Object.hasOwn(layout.fields, name)
                        ? layout.fields[name]
                        : Object.hasOwn(defaults, name)
                          ? defaults[name]
                          : 'custom'
                    }
                    onChange={(event) =>
                      setLayout({
                        ...layout,
                        fields: {
                          ...layout.fields,
                          [name]: event.target.value as ApiWordFieldSource,
                        },
                      })
                    }
                  >
                    {Object.entries(sources).map(([value, text]) => (
                      <option key={value} value={value}>
                        {text}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </fieldset>
          )}

          {canEdit && (
            <button
              type="button"
              onClick={() => void save()}
              disabled={
                saving ||
                Boolean(layout && !chosen) ||
                JSON.stringify(layout) === JSON.stringify(document?.layout)
              }
              className={`${buttonClass} bg-sky-700 border-sky-700 text-white`}
            >
              {saving ? '保存中…' : '保存套版配置'}
            </button>
          )}
        </>
      )}
    </section>
  );
}
