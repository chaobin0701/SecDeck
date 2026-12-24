import { useEffect, useState } from 'react';
import { FileText, Loader2, X } from 'lucide-react';

interface DraftAttachmentProps {
  file?: File;
  filename: string;
  size?: number;
  uploading?: boolean;
  pending?: boolean;
  onRemove?: () => void;
  onPreview?: (url: string, filename: string) => void;
}

export function DraftAttachment({
  file,
  filename,
  size,
  uploading,
  pending,
  onRemove,
  onPreview,
}: DraftAttachmentProps) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);

  const isImage =
    Boolean(file?.type?.startsWith('image/')) ||
    /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(filename);

  useEffect(() => {
    setPreviewFailed(false);
    if (!file || !file.type.startsWith('image/')) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Image thumbnail mode: no filename or file size, click to preview, top-right delete, upload/pending visual state
  if (isImage && previewUrl && !previewFailed) {
    return (
      <div
        className="relative group/thumb h-14 w-14 shrink-0"
        data-draft-attachment
      >
        <button
          type="button"
          onClick={() => onPreview?.(previewUrl, filename)}
          title={uploading ? '上传中…' : pending ? '待随消息上传（点击查看大图）' : '点击查看大图'}
          className={`relative h-full w-full overflow-hidden rounded-xl border transition-all cursor-zoom-in block ${
            uploading
              ? 'border-sky-300 dark:border-sky-700 bg-sky-50/40 dark:bg-sky-950/30'
              : pending
                ? 'border-amber-400/90 dark:border-amber-500/80 ring-2 ring-amber-300/40 dark:ring-amber-500/25 bg-amber-50/40'
                : 'border-slate-200/90 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-slate-300 dark:hover:border-slate-600'
          }`}
        >
          <img
            src={previewUrl}
            alt={filename}
            width={56}
            height={56}
            onError={() => setPreviewFailed(true)}
            className={`h-full w-full object-cover transition-opacity ${
              uploading ? 'opacity-55' : pending ? 'opacity-85' : 'opacity-100'
            }`}
          />
          {uploading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/40">
              <Loader2 aria-label="上传中" className="h-4 w-4 animate-spin text-white" />
              <div className="absolute bottom-0 inset-x-0 h-1 bg-white/25 overflow-hidden">
                <div className="h-full w-2/3 bg-sky-400 animate-pulse" />
              </div>
            </div>
          )}
          {!uploading && pending && (
            <div className="absolute bottom-0 inset-x-0 bg-amber-500/85 text-white text-[9.5px] font-medium leading-tight py-0.5 text-center">
              待上传
            </div>
          )}
        </button>

        {!uploading && onRemove && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            aria-label={`移除图片 ${filename}`}
            title="移除图片"
            className="absolute -top-1.5 -right-1.5 z-10 flex h-4.5 w-4.5 cursor-pointer items-center justify-center rounded-full bg-slate-800/85 text-white shadow-xs hover:bg-rose-600 transition-colors"
          >
            <X aria-hidden="true" className="h-3 w-3" />
          </button>
        )}
      </div>
    );
  }

  // Non-image file pill (compact inside composer)
  return (
    <div
      className={`relative inline-flex max-w-[200px] items-center gap-1.5 h-9 px-2.5 rounded-xl border text-[12px] transition-colors ${
        uploading
          ? 'border-sky-300 bg-sky-50/70 dark:border-sky-800 dark:bg-sky-950/40'
          : pending
            ? 'border-amber-300/90 bg-amber-50/70 dark:border-amber-700/80 dark:bg-amber-950/30'
            : 'border-slate-200 bg-slate-50/80 dark:border-slate-700 dark:bg-slate-800/70'
      }`}
      data-draft-attachment
    >
      {uploading ? (
        <Loader2 aria-label="上传中" className="h-3.5 w-3.5 shrink-0 animate-spin text-brand-text" />
      ) : (
        <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
      )}
      <span className="truncate text-slate-700 dark:text-slate-200" title={filename}>
        {filename}
      </span>
      {!uploading && size !== undefined && (
        <span className="text-[10.5px] font-mono text-slate-400 shrink-0">
          {`${Math.max(1, Math.ceil(size / 1024))}K`}
        </span>
      )}
      {!uploading && onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`移除附件 ${filename}`}
          className="ml-0.5 flex h-4.5 w-4.5 shrink-0 cursor-pointer items-center justify-center rounded-full text-slate-400 hover:bg-slate-200/80 hover:text-rose-600 dark:hover:bg-slate-700"
        >
          <X aria-hidden="true" className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}
