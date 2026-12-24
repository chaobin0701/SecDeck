import React, { useMemo, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';

export interface UiFormOptionObject {
  label: string;
  value?: string;
  description?: string;
}

export type UiFormOption = string | UiFormOptionObject;

export type UiFormFieldType =
  | 'radio'
  | 'checkbox'
  | 'select'
  | 'text'
  | 'textarea'
  | 'number'
  | 'date'
  | 'switch';

export interface UiFormField {
  id: string;
  label: string;
  type: UiFormFieldType;
  required?: boolean;
  description?: string;
  placeholder?: string;
  defaultValue?: string | string[] | number | boolean;
  options?: UiFormOption[];
  allowCustom?: boolean;
  customPlaceholder?: string;
  min?: number;
  max?: number;
  step?: number;
  rows?: number;
  trueLabel?: string;
  falseLabel?: string;
}

export interface UiFormSchema {
  title?: string;
  description?: string;
  submitLabel?: string;
  fields: UiFormField[];
}

const VALID_FIELD_TYPES = new Set<UiFormFieldType>([
  'radio',
  'checkbox',
  'select',
  'text',
  'textarea',
  'number',
  'date',
  'switch',
]);

export function parseUiFormSchema(raw: string): UiFormSchema | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (!Array.isArray(obj.fields) || obj.fields.length === 0) return null;

    const fields: UiFormField[] = [];
    for (let idx = 0; idx < obj.fields.length; idx += 1) {
      const f = obj.fields[idx];
      if (!f || typeof f !== 'object' || Array.isArray(f)) continue;
      const rec = f as Record<string, unknown>;
      const type = typeof rec.type === 'string' && VALID_FIELD_TYPES.has(rec.type as UiFormFieldType)
        ? (rec.type as UiFormFieldType)
        : null;
      const label = typeof rec.label === 'string' ? rec.label.trim() : '';
      if (!type || !label) continue;
      const id =
        typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `field_${idx + 1}`;
      const options = Array.isArray(rec.options)
        ? rec.options.filter(
            (opt): opt is UiFormOption =>
              (typeof opt === 'string' && opt.trim().length > 0) ||
              (Boolean(opt) &&
                typeof opt === 'object' &&
                typeof (opt as UiFormOptionObject).label === 'string' &&
                (opt as UiFormOptionObject).label.trim().length > 0)
          )
        : undefined;

      if ((type === 'radio' || type === 'checkbox' || type === 'select') && (!options || options.length === 0)) {
        continue;
      }

      fields.push({
        id,
        label,
        type,
        required: Boolean(rec.required),
        description: typeof rec.description === 'string' ? rec.description.trim() : undefined,
        placeholder: typeof rec.placeholder === 'string' ? rec.placeholder : undefined,
        defaultValue: rec.defaultValue as UiFormField['defaultValue'],
        options,
        allowCustom: Boolean(rec.allowCustom),
        customPlaceholder:
          typeof rec.customPlaceholder === 'string' ? rec.customPlaceholder : undefined,
        min: typeof rec.min === 'number' ? rec.min : undefined,
        max: typeof rec.max === 'number' ? rec.max : undefined,
        step: typeof rec.step === 'number' ? rec.step : undefined,
        rows: typeof rec.rows === 'number' ? rec.rows : undefined,
        trueLabel: typeof rec.trueLabel === 'string' ? rec.trueLabel : undefined,
        falseLabel: typeof rec.falseLabel === 'string' ? rec.falseLabel : undefined,
      });
    }

    if (fields.length === 0) return null;
    return {
      title: typeof obj.title === 'string' ? obj.title.trim() : undefined,
      description: typeof obj.description === 'string' ? obj.description.trim() : undefined,
      submitLabel: typeof obj.submitLabel === 'string' ? obj.submitLabel.trim() : undefined,
      fields,
    };
  } catch {
    return null;
  }
}

function normalizeOption(opt: UiFormOption): { label: string; value: string; description?: string } {
  if (typeof opt === 'string') {
    const trimmed = opt.trim();
    return { label: trimmed, value: trimmed };
  }
  const label = opt.label.trim();
  const value = typeof opt.value === 'string' && opt.value.trim() ? opt.value.trim() : label;
  return { label, value, description: opt.description?.trim() };
}

interface GenerativeFormCardProps {
  schema: UiFormSchema;
  disabled?: boolean;
  onSubmit?: (formattedText: string) => void | Promise<void>;
}

export const GenerativeFormCard: React.FC<GenerativeFormCardProps> = ({
  schema,
  disabled = false,
  onSubmit,
}) => {
  const initialValues = useMemo(() => {
    const map: Record<string, string | string[] | boolean> = {};
    for (const field of schema.fields) {
      if (field.type === 'checkbox') {
        map[field.id] = Array.isArray(field.defaultValue)
          ? field.defaultValue.map(String)
          : [];
      } else if (field.type === 'switch') {
        map[field.id] = Boolean(field.defaultValue);
      } else if (field.defaultValue !== undefined && field.defaultValue !== null) {
        map[field.id] = String(field.defaultValue);
      } else {
        map[field.id] = '';
      }
    }
    return map;
  }, [schema]);

  const [values, setValues] = useState<Record<string, string | string[] | boolean>>(initialValues);
  const [customTexts, setCustomTexts] = useState<Record<string, string>>({});
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const isLocked = disabled || submitted || submitting || !onSubmit;

  const setFieldValue = (fieldId: string, next: string | string[] | boolean) => {
    setValues((prev) => ({ ...prev, [fieldId]: next }));
    setValidationErrors((prev) => {
      if (!prev[fieldId]) return prev;
      const copy = { ...prev };
      delete copy[fieldId];
      return copy;
    });
  };

  const toggleCheckbox = (fieldId: string, val: string) => {
    const current = Array.isArray(values[fieldId]) ? (values[fieldId] as string[]) : [];
    const next = current.includes(val)
      ? current.filter((item) => item !== val)
      : [...current, val];
    setFieldValue(fieldId, next);
  };

  const formatFieldAnswer = (field: UiFormField): string => {
    const raw = values[field.id];
    const custom = (customTexts[field.id] || '').trim();
    if (field.type === 'switch') {
      return raw ? field.trueLabel || '是' : field.falseLabel || '否';
    }
    if (field.type === 'checkbox') {
      const arr = Array.isArray(raw) ? [...raw] : [];
      if (custom) arr.push(custom);
      return arr.join('、');
    }
    if (field.type === 'radio') {
      const selected = typeof raw === 'string' ? raw.trim() : '';
      return [selected, custom].filter(Boolean).join('；');
    }
    return typeof raw === 'string' ? raw.trim() : '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLocked) return;

    const errors: Record<string, string> = {};
    const parts: string[] = [];

    for (const field of schema.fields) {
      const answer = formatFieldAnswer(field);
      if (field.required && !answer) {
        errors[field.id] = '请填写此项';
      } else if (answer || field.type === 'switch') {
        parts.push(`${field.label}：${answer || '未填写'}`);
      }
    }

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      return;
    }

    if (parts.length === 0) return;

    const formatted = `我的回答：${parts.join('；')}`;
    setSubmitting(true);
    try {
      await onSubmit(formatted);
      setSubmitted(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="my-2.5 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 p-3.5 shadow-xs space-y-3"
    >
      {(schema.title || schema.description) && (
        <div className="space-y-0.5 pb-1.5 border-b border-slate-100 dark:border-slate-800">
          {schema.title && (
            <div className="text-[14px] font-semibold text-slate-900 dark:text-slate-100">
              {schema.title}
            </div>
          )}
          {schema.description && (
            <div className="text-[12px] text-slate-500 dark:text-slate-400">
              {schema.description}
            </div>
          )}
        </div>
      )}

      <div className="space-y-3">
        {schema.fields.map((field, idx) => {
          const error = validationErrors[field.id];
          const val = values[field.id];
          const normalizedOptions = (field.options || []).map(normalizeOption);

          return (
            <div
              key={field.id}
              className={
                idx > 0
                  ? 'pt-2.5 border-t border-slate-100 dark:border-slate-800/80 space-y-1.5'
                  : 'space-y-1.5'
              }
            >
              <div className="flex items-baseline justify-between gap-2">
                <label className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                  {field.label}
                  {field.required && <span className="ml-1 text-rose-500">*</span>}
                </label>
                {error && <span className="text-[11.5px] text-rose-500 shrink-0">{error}</span>}
              </div>

              {field.description && (
                <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                  {field.description}
                </p>
              )}

              {field.type === 'radio' && (
                <div className="flex flex-col gap-1.5">
                  {normalizedOptions.map((opt) => {
                    const checked = val === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={isLocked}
                        onClick={() => setFieldValue(field.id, checked ? '' : opt.value)}
                        className={`w-full text-left rounded-lg border px-3 py-1.5 transition-colors cursor-pointer disabled:cursor-default ${
                          checked
                            ? 'border-brand bg-sky-50/90 text-brand-text dark:border-sky-500 dark:bg-sky-950/60 dark:text-sky-200 ring-1 ring-brand/20'
                            : 'border-slate-200 bg-slate-50/50 hover:border-sky-300 hover:bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:bg-slate-900 dark:text-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`h-3.5 w-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                                checked
                                  ? 'border-brand bg-brand dark:border-sky-400 dark:bg-sky-400'
                                  : 'border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              {checked && <span className="h-1.5 w-1.5 rounded-full bg-white dark:bg-slate-950" />}
                            </span>
                            <span className="text-[13px] font-medium">{opt.label}</span>
                            {opt.description && (
                              <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                                {opt.description}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                  {field.allowCustom && (
                    <input
                      type="text"
                      disabled={isLocked}
                      value={customTexts[field.id] || ''}
                      onChange={(e) =>
                        setCustomTexts((prev) => ({ ...prev, [field.id]: e.target.value }))
                      }
                      placeholder={field.customPlaceholder || '其他补充...'}
                      className="w-full h-8 px-2.5 rounded-lg bg-slate-50/60 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-brand"
                    />
                  )}
                </div>
              )}

              {field.type === 'checkbox' && (
                <div className="flex flex-col gap-1.5">
                  {normalizedOptions.map((opt) => {
                    const selected = Array.isArray(val) && val.includes(opt.value);
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={isLocked}
                        onClick={() => toggleCheckbox(field.id, opt.value)}
                        className={`w-full text-left rounded-lg border px-3 py-1.5 transition-colors cursor-pointer disabled:cursor-default ${
                          selected
                            ? 'border-brand bg-sky-50/90 text-brand-text dark:border-sky-500 dark:bg-sky-950/60 dark:text-sky-200 ring-1 ring-brand/20'
                            : 'border-slate-200 bg-slate-50/50 hover:border-sky-300 hover:bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:bg-slate-900 dark:text-slate-200'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`h-3.5 w-3.5 rounded border flex items-center justify-center shrink-0 ${
                              selected
                                ? 'border-brand bg-brand text-brand-fg dark:border-sky-400 dark:bg-sky-400 dark:text-slate-950'
                                : 'border-slate-300 dark:border-slate-600'
                            }`}
                          >
                            {selected && <Check className="w-2.5 h-2.5" />}
                          </span>
                          <span className="text-[13px] font-medium">{opt.label}</span>
                          {opt.description && (
                            <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                              {opt.description}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                  {field.allowCustom && (
                    <input
                      type="text"
                      disabled={isLocked}
                      value={customTexts[field.id] || ''}
                      onChange={(e) =>
                        setCustomTexts((prev) => ({ ...prev, [field.id]: e.target.value }))
                      }
                      placeholder={field.customPlaceholder || '其他补充...'}
                      className="w-full h-8 px-2.5 rounded-lg bg-slate-50/60 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-700 text-[12.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-brand"
                    />
                  )}
                </div>
              )}

              {field.type === 'select' && (
                <select
                  disabled={isLocked}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) => setFieldValue(field.id, e.target.value)}
                  className="w-full h-8.5 px-2.5 rounded-lg bg-slate-50/60 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-700 text-[13px] text-slate-800 dark:text-slate-100 focus:outline-none focus:border-brand"
                >
                  <option value="">{field.placeholder || '请选择...'}</option>
                  {normalizedOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}

              {(field.type === 'text' || field.type === 'number' || field.type === 'date') && (
                <input
                  type={field.type}
                  disabled={isLocked}
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) => setFieldValue(field.id, e.target.value)}
                  placeholder={field.placeholder || '请输入...'}
                  className="w-full h-8.5 px-2.5 rounded-lg bg-slate-50/60 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-700 text-[13px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-brand"
                />
              )}

              {field.type === 'textarea' && (
                <textarea
                  rows={field.rows || 3}
                  disabled={isLocked}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) => setFieldValue(field.id, e.target.value)}
                  placeholder={field.placeholder || '请输入详细内容...'}
                  className="w-full p-2.5 rounded-lg bg-slate-50/60 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-700 text-[13px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-brand"
                />
              )}

              {field.type === 'switch' && (
                <label className="h-8.5 px-3 rounded-lg bg-slate-50/60 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-[12.5px] text-slate-700 dark:text-slate-200">
                    {val ? field.trueLabel || '是' : field.falseLabel || '否'}
                  </span>
                  <input
                    type="checkbox"
                    disabled={isLocked}
                    checked={Boolean(val)}
                    onChange={(e) => setFieldValue(field.id, e.target.checked)}
                    className="h-4 w-4 accent-brand"
                  />
                </label>
              )}
            </div>
          );
        })}
      </div>

      {onSubmit && (
        <div className="flex items-center justify-end pt-1">
          <button
            type="submit"
            disabled={isLocked}
            className={`h-8 px-4 rounded-lg text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:cursor-default ${
              submitted
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                : 'bg-brand hover:bg-brand-hover disabled:opacity-50 text-brand-fg'
            }`}
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {submitted && <Check className="w-3.5 h-3.5" />}
            <span>
              {submitted ? '已提交' : submitting ? '发送中...' : schema.submitLabel || '提交回答'}
            </span>
          </button>
        </div>
      )}
    </form>
  );
};
