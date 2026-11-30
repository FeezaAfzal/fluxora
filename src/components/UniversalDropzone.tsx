import React, { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, File as FileIcon, Image as ImageIcon, Trash2, UploadCloud } from 'lucide-react';
import { formatBytes } from '../utils/formatters.ts';

const SAMPLE_IMAGE_URL = '/src/assets/images/sample_architectural_photo_1794895969454.jpg';

interface UniversalDropzoneProps {
  files: File[];
  onFilesChange: (files: File[]) => void;
  acceptedExtensions: string[];
  multiple?: boolean;
  maxFiles?: number;
  maxSizeBytes?: number;
  allowSampleImage?: boolean;
  onValidationError?: (msg: string | null) => void;
}

export function UniversalDropzone({
  files,
  onFilesChange,
  acceptedExtensions,
  multiple = false,
  maxFiles = 10,
  maxSizeBytes = 50 * 1024 * 1024,
  allowSampleImage = false,
  onValidationError,
}: UniversalDropzoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);

  const acceptAll = acceptedExtensions.includes('*') || acceptedExtensions.length === 0;
  const acceptAttr = acceptAll ? undefined : acceptedExtensions.join(',');

  const validateAndMerge = (incoming: FileList | File[]) => {
    const arr = Array.from(incoming);
    if (arr.length === 0) return;

    const valid: File[] = [];
    for (const file of arr) {
      if (file.size === 0) {
        onValidationError?.(
          `"${file.name}" is empty (0 bytes) and cannot be processed.`,
        );
        return;
      }
      if (file.size > maxSizeBytes) {
        onValidationError?.(
          `"${file.name}" exceeds the ${formatBytes(maxSizeBytes)} single-file security limit.`,
        );
        return;
      }
      if (!acceptAll) {
        const ext = `.${file.name.split('.').pop()?.toLowerCase() || ''}`;
        if (!acceptedExtensions.includes(ext)) {
          onValidationError?.(
            `Unsupported file format "${ext}". Allowed: ${acceptedExtensions.join(', ')}`,
          );
          return;
        }
      }
      valid.push(file);
    }

    onValidationError?.(null);
    if (!multiple) {
      onFilesChange([valid[0]]);
    } else {
      onFilesChange([...files, ...valid].slice(0, maxFiles));
    }
  };

  const handleLoadSamplePhoto = async () => {
    setLoadingSample(true);
    onValidationError?.(null);
    try {
      const resp = await fetch(SAMPLE_IMAGE_URL);
      const blob = await resp.blob();
      const sampleFile = new File([blob], 'sample_architectural_pavilion.jpg', {
        type: 'image/jpeg',
      });
      if (!multiple) {
        onFilesChange([sampleFile]);
      } else {
        onFilesChange([...files, sampleFile].slice(0, maxFiles));
      }
    } catch {
      onValidationError?.('Could not load sample studio photograph.');
    } finally {
      setLoadingSample(false);
    }
  };

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          validateAndMerge(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        className={`rounded-xl border-2 border-dashed p-6 sm:p-8 text-center cursor-pointer transition-colors ${
          isDragging
            ? 'border-violet-500 bg-violet-500/10'
            : 'border-slate-300 dark:border-slate-700/90 bg-slate-50/70 dark:bg-slate-900/40 hover:border-violet-400 dark:hover:border-violet-500/60'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple={multiple}
          accept={acceptAttr}
          className="hidden"
          onChange={(e) => {
            if (e.target.files) {
              validateAndMerge(e.target.files);
              e.target.value = '';
            }
          }}
        />
        <div className="flex flex-col items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-violet-600/10 dark:bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center">
            <UploadCloud className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Drag and drop {multiple ? 'files' : 'a file'} here, or click to browse
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {acceptAll
                ? `Any standard file up to ${formatBytes(maxSizeBytes)}`
                : `Accepted: ${acceptedExtensions.join(', ')} · Max ${formatBytes(maxSizeBytes)}`}
            </p>
          </div>

          {allowSampleImage && (
            <button
              type="button"
              disabled={loadingSample}
              onClick={(e) => {
                e.stopPropagation();
                void handleLoadSamplePhoto();
              }}
              className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-violet-500/60 transition-colors"
            >
              <ImageIcon className="w-3.5 h-3.5 text-violet-500" />
              <span>{loadingSample ? 'Loading sample...' : 'Load sample studio photo'}</span>
            </button>
          )}
        </div>
      </div>

      {files.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-[#0F172A]/80">
          {files.map((file, idx) => (
            <div
              key={`${file.name}-${idx}`}
              className="px-4 py-2.5 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <FileIcon className="w-4 h-4 text-slate-400 shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {file.name}
                  </p>
                  <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    {formatBytes(file.size)} · {file.type || 'application/octet-stream'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {multiple && files.length > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={idx === 0}
                      aria-label={`Move ${file.name} up`}
                      onClick={() => {
                        if (idx === 0) return;
                        const next = [...files];
                        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                        onFilesChange(next);
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 transition-colors"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === files.length - 1}
                      aria-label={`Move ${file.name} down`}
                      onClick={() => {
                        if (idx === files.length - 1) return;
                        const next = [...files];
                        [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                        onFilesChange(next);
                      }}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 transition-colors"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => onFilesChange(files.filter((_, i) => i !== idx))}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10 transition-colors shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
