import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cloud,
  Columns2,
  Download,
  Film,
  Info,
  Laptop,
  Loader2,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  Star,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import type { ExecutionPreference, JobStatus } from '../shared/engineContracts.ts';
import {
  clientJobManager,
  resolveExecutionRuntime,
  validateToolInputs,
} from '../services/jobManager.ts';
import { downloadBatchArtifacts } from '../services/processingClient.ts';
import type {
  CompressionSettings,
  ProcessingResultPayload,
  ToolDefinition,
} from '../shared/types.ts';
import { formatBytes, formatDurationMs } from '../utils/formatters.ts';
import { CompressionPanel } from './CompressionPanel.tsx';
import { UniversalDropzone } from './UniversalDropzone.tsx';

interface ImageStudioProps {
  tool: ToolDefinition;
}

const IMAGE_CONVERSION_RECIPES: Array<{
  label: string;
  targetFormat: string;
  targetToolId?: string;
  hint: string;
}> = [
  { label: 'PNG → JPG', targetFormat: 'jpg', targetToolId: 'image-convert', hint: 'Smaller photo output' },
  { label: 'JPG → PNG', targetFormat: 'png', targetToolId: 'image-convert', hint: 'Lossless raster' },
  { label: 'PNG → WebP', targetFormat: 'webp', targetToolId: 'image-convert', hint: 'Modern web weights' },
  { label: 'JPG → WebP', targetFormat: 'webp', targetToolId: 'image-convert', hint: '~25–35% smaller' },
  { label: 'WebP → PNG', targetFormat: 'png', targetToolId: 'image-convert', hint: 'Universal alpha' },
  { label: 'WebP → JPG', targetFormat: 'jpg', targetToolId: 'image-convert', hint: 'Legacy compat' },
  { label: 'SVG → PNG', targetFormat: 'png', targetToolId: 'image-convert', hint: 'Crisp raster export' },
  { label: 'BMP / TIFF → PNG', targetFormat: 'png', targetToolId: 'image-heic-bmp', hint: 'Cloud ImageMagick' },
  { label: 'HEIC → JPG', targetFormat: 'jpg', targetToolId: 'image-heic-bmp', hint: 'Apple iOS photos' },
  { label: 'GIF → Frames', targetFormat: 'png', targetToolId: 'gif-extract-frames', hint: 'Unpack animation' },
];

export function ImageStudio({ tool }: ImageStudioProps) {
  const {
    preferences,
    executionPreference,
    browserMaxFileMb,
    runtimeLimits,
    toggleFavorite,
    recordToolUsed,
    addActiveJob,
    updateActiveJob,
    recordCompletedJob,
    recordFailedJob,
    droppedFileSeed,
    setDroppedFileSeed,
    navigateTo,
  } = useWorkspace();

  const [files, setFiles] = useState<File[]>([]);
  const [sourceDimensions, setSourceDimensions] = useState<Array<{ name: string; width: number; height: number } | null>>([]);
  const [outputFormat, setOutputFormat] = useState<string>(tool.defaultOutputFormat);
  const [localExecPref, setLocalExecPref] = useState<ExecutionPreference>(executionPreference);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [processingError, setProcessingError] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus>('idle');
  const [stageLabel, setStageLabel] = useState<string>('Ready');
  const [progressPercent, setProgressPercent] = useState<number | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessingResultPayload | null>(null);

  const [compression, setCompression] = useState<CompressionSettings>({
    enabled: tool.id === 'image-compress',
    targetSizeValue: '',
    targetSizeUnit: 'KB',
    quality: preferences.defaultImageQuality || 85,
    width: '',
    height: '',
    dimensionUnit: 'px',
    dpi: 96,
    preserveAspectRatio: true,
    lossless: false,
    resolutionPreset: 'original',
  });

  const [gifFrameRange, setGifFrameRange] = useState<string>('all');
  const [gifQuality, setGifQuality] = useState<number>(90);

  // Comparison inspector state
  const [compareMode, setCompareMode] = useState<'slider' | 'side-by-side'>('slider');
  const [sliderPercent, setSliderPercent] = useState<number>(50);
  const [inspectedIndex, setInspectedIndex] = useState<number>(0);

  const isFavorite = preferences.favoriteToolIds.includes(tool.id);

  useEffect(() => {
    setLocalExecPref(executionPreference);
  }, [executionPreference]);

  useEffect(() => {
    setOutputFormat(tool.defaultOutputFormat);
    setValidationError(null);
    setProcessingError(null);
    setJobStatus('idle');
    setStageLabel('Ready');
    setProgressPercent(null);
    setActiveJobId(null);
    setResult(null);
    setInspectedIndex(0);
    setCompression((prev) => ({
      ...prev,
      enabled: tool.id === 'image-compress',
      quality: preferences.defaultImageQuality || 85,
    }));

    if (droppedFileSeed && droppedFileSeed.length > 0) {
      setFiles(droppedFileSeed);
      setDroppedFileSeed(null);
    } else {
      setFiles([]);
    }
  }, [tool.id, tool.defaultOutputFormat]);

  // Probe natural pixel dimensions + build browser preview URLs cleanly
  const previewUrls = useMemo(() => {
    return files.map((file) => {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif'].includes(ext) || file.type.startsWith('image/')) {
        if (['heic', 'heif', 'bmp', 'tiff', 'tif'].includes(ext)) return null;
        return URL.createObjectURL(file);
      }
      return null;
    });
  }, [files]);

  useEffect(() => {
    return () => {
      for (const u of previewUrls) {
        if (u) URL.revokeObjectURL(u);
      }
    };
  }, [previewUrls]);

  useEffect(() => {
    let cancelled = false;
    if (files.length === 0) {
      setSourceDimensions([]);
      return;
    }

    Promise.all(
      files.map(
        (file, idx) =>
          new Promise<{ name: string; width: number; height: number } | null>((resolve) => {
            const url = previewUrls[idx];
            if (!url) {
              resolve(null);
              return;
            }
            const img = new Image();
            img.onload = () => resolve({ name: file.name, width: img.naturalWidth, height: img.naturalHeight });
            img.onerror = () => resolve(null);
            img.src = url;
          }),
      ),
    ).then((dims) => {
      if (!cancelled) setSourceDimensions(dims);
    });

    return () => {
      cancelled = true;
    };
  }, [files, previewUrls]);

  const routing = useMemo(
    () =>
      resolveExecutionRuntime({
        tool,
        files,
        outputFormat,
        preference: localExecPref,
        browserMaxMb: browserMaxFileMb,
      }),
    [tool, files, outputFormat, localExecPref, browserMaxFileMb],
  );

  const detectedSourceFormat = useMemo(() => {
    if (files.length === 0) return '—';
    return Array.from(new Set(files.map((f) => (f.name.split('.').pop() || 'file').toUpperCase()))).join(' + ');
  }, [files]);

  const totalInputBytes = files.reduce((sum, f) => sum + f.size, 0);
  const isRunning = jobStatus === 'validating' || jobStatus === 'uploading' || jobStatus === 'processing';

  const handleCancelOperation = () => {
    if (!activeJobId) return;
    clientJobManager.cancel(activeJobId);
    setJobStatus('cancelled');
    setStageLabel('Cancelled by user');
    setProgressPercent(null);
    updateActiveJob(activeJobId, {
      phase: 'cancelled',
      stageLabel: 'Cancelled by user',
      progressPercent: null,
    });
  };

  const handleStartProcessing = async (overrideFormat?: string) => {
    setValidationError(null);
    setProcessingError(null);
    setJobStatus('validating');
    setStageLabel('Validating images');

    const validation = validateToolInputs(tool, files, '', runtimeLimits.maxUploadSizeBytes);
    if (!validation.valid) {
      setValidationError(validation.error || 'Please upload at least one valid image.');
      setJobStatus('idle');
      setStageLabel('Ready');
      return;
    }

    const fmtToUse = overrideFormat || outputFormat;
    const jobId = clientJobManager.createJobId();
    const startedAt = Date.now();
    const labelName = files.length > 1 ? `${files.length} images (${files[0].name})` : files[0].name;

    setActiveJobId(jobId);
    setJobStatus(routing.runtime === 'cloud' ? 'uploading' : 'processing');
    setProgressPercent(routing.runtime === 'cloud' ? 0 : 10);
    setStageLabel(
      routing.runtime === 'cloud' ? 'Uploading to Cloud Sharp Engine' : 'Processing on Browser Device',
    );

    addActiveJob({
      id: jobId,
      toolId: tool.id,
      toolName: tool.name,
      fileName: labelName,
      runtime: routing.runtime,
      phase: routing.runtime === 'cloud' ? 'uploading' : 'processing',
      progressPercent: 0,
      stageLabel: routing.runtime === 'cloud' ? 'Uploading' : 'Processing locally',
      startedAtMs: startedAt,
    });

    const options: Record<string, unknown> = {
      outputFormat: fmtToUse,
      retentionMinutes: preferences.retentionMinutes,
      compressionEnabled: compression.enabled || tool.id === 'image-compress',
      targetSizeValue: compression.targetSizeValue,
      targetSizeUnit: compression.targetSizeUnit,
      quality: tool.id === 'gif-extract-frames' ? gifQuality : compression.quality,
      width: compression.width ? Number(compression.width) : undefined,
      height: compression.height ? Number(compression.height) : undefined,
      dimensionUnit: compression.dimensionUnit || 'px',
      dpi: compression.dpi || 96,
      preserveAspectRatio: compression.preserveAspectRatio,
      lossless: compression.lossless,
      resolutionPreset: compression.resolutionPreset,
      frameRange: tool.id === 'gif-extract-frames' ? gifFrameRange : undefined,
    };

    try {
      void recordToolUsed(tool.id);
      const resPayload = await clientJobManager.execute({
        jobId,
        tool,
        files,
        options,
        runtime: routing.runtime,
        onProgress: (ev) => {
          setJobStatus(ev.status);
          setProgressPercent(ev.percent);
          setStageLabel(ev.stageLabel);
          updateActiveJob(jobId, {
            phase: ev.status,
            progressPercent: ev.percent,
            stageLabel: ev.stageLabel,
          });
        },
      });

      setResult(resPayload);
      setInspectedIndex(0);
      setJobStatus('completed');
      setProgressPercent(100);
      setStageLabel(
        resPayload.runtime === 'browser'
          ? 'Completed on Browser Device'
          : 'Completed on Cloud Server',
      );
      updateActiveJob(jobId, {
        phase: 'completed',
        progressPercent: 100,
        stageLabel: 'Completed',
      });
      await recordCompletedJob(resPayload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Image processing failed.';
      if (msg.toLowerCase().includes('cancelled by user')) {
        setJobStatus('cancelled');
        setStageLabel('Cancelled by user');
        setProgressPercent(null);
        updateActiveJob(jobId, {
          phase: 'cancelled',
          stageLabel: 'Cancelled by user',
          progressPercent: null,
        });
        return;
      }

      setProcessingError(msg);
      setJobStatus('failed');
      setStageLabel('Failed');
      setProgressPercent(null);
      updateActiveJob(jobId, {
        phase: 'failed',
        stageLabel: 'Failed',
        progressPercent: null,
        errorMessage: msg,
      });
      await recordFailedJob({
        toolId: tool.id,
        fileName: labelName,
        sourceFormat: detectedSourceFormat,
        outputFormat: fmtToUse,
        originalSizeBytes: totalInputBytes,
        errorMessage: msg,
        durationMs: Date.now() - startedAt,
      });
    } finally {
      setActiveJobId(null);
    }
  };

  const applyQuickAlternative = (action: 'webp' | 'disable-lossless' | '1080p' | '720p') => {
    if (action === 'webp') {
      if (tool.outputFormats.includes('webp')) {
        setOutputFormat('webp');
      }
    } else if (action === 'disable-lossless') {
      setCompression((prev) => ({ ...prev, lossless: false }));
    } else if (action === '1080p' || action === '720p') {
      setCompression((prev) => ({ ...prev, width: '', height: '', resolutionPreset: action }));
    }
  };

  // Planned external AI Image adapters (image-bg-remove, image-upscale)
  if (tool.integrationStatus === 'planned') {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs font-mono text-amber-500 uppercase tracking-wide">
              External Service Interface Prepared
            </p>
            <h3 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
              {tool.name}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">{tool.shortDescription}</p>
          </div>
          <button
            type="button"
            onClick={() => void toggleFavorite(tool.id)}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            title="Toggle Favorite"
          >
            <Star
              className={`w-4 h-4 ${
                isFavorite ? 'fill-amber-400 text-amber-400' : 'text-slate-400'
              }`}
            />
          </button>
        </div>

        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 flex items-start gap-3">
          <Info className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
          <div className="space-y-2 text-sm text-slate-700 dark:text-slate-300">
            <p className="font-medium text-slate-900 dark:text-white">
              Requires external segmentation / super-resolution ML worker
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {tool.plannedReason || 'This engine contract is prepared for an external GPU inference service.'}
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              FLUXORA never generates fake cut-outs or synthetic upscaled previews. Use{' '}
              <button
                type="button"
                onClick={() => navigateTo('ai-enhancement', 'ai-image-enhance')}
                className="text-violet-600 dark:text-violet-400 underline font-medium"
              >
                Image Clarity & Sharpen Studio
              </button>{' '}
              for immediate sharpening, noise reduction, and exposure normalization.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const isGifTool = tool.id === 'gif-extract-frames';
  const safeInspectedIdx =
    result && result.artifacts.length > 0
      ? Math.min(inspectedIndex, result.artifacts.length - 1)
      : 0;
  const inspectedArtifact = result?.artifacts[safeInspectedIdx];
  const inspectedOriginalUrl =
    isGifTool ? previewUrls[0] : previewUrls[safeInspectedIdx] || previewUrls[0];
  const inspectedOriginalDims =
    isGifTool ? sourceDimensions[0] : sourceDimensions[safeInspectedIdx] || sourceDimensions[0];
  const canVisualCompare =
    Boolean(inspectedOriginalUrl) && Boolean(inspectedArtifact?.previewUrl);

  const ratioDeltaBytes = result ? result.originalSizeBytes - result.outputSizeBytes : 0;
  const ratioPct =
    result && result.originalSizeBytes > 0
      ? Number(((ratioDeltaBytes / result.originalSizeBytes) * 100).toFixed(1))
      : 0;

  return (
    <div className="space-y-6">
      {/* Quick Format Recipe Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
            <SlidersHorizontal className="w-3.5 h-3.5 text-violet-500" />
            Quick Conversion & Compression Presets
          </span>
          <button
            type="button"
            onClick={() => navigateTo('ai-enhancement', 'ai-image-enhance')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-violet-600 dark:text-violet-400 hover:underline"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Open Sharpening, Denoise & AI Enhancement</span>
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {IMAGE_CONVERSION_RECIPES.map((recipe) => {
            const isActiveRecipe =
              (!recipe.targetToolId || recipe.targetToolId === tool.id) &&
              outputFormat === recipe.targetFormat;
            return (
              <button
                key={recipe.label}
                type="button"
                onClick={() => {
                  if (recipe.targetToolId && recipe.targetToolId !== tool.id) {
                    navigateTo('images', recipe.targetToolId);
                  }
                  setOutputFormat(recipe.targetFormat);
                }}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  isActiveRecipe && tool.id === (recipe.targetToolId || tool.id)
                    ? 'border-violet-600 bg-violet-600/10 text-violet-700 dark:text-violet-300'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-slate-700 dark:text-slate-300 hover:border-violet-500/40'
                }`}
                title={recipe.hint}
              >
                {recipe.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Studio Card */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-6">
        {/* Studio Tool Header & Favorite */}
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800/80 pb-5">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                {tool.name}
              </h3>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                · {tool.engineName}
              </span>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400">{tool.shortDescription}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void toggleFavorite(tool.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                isFavorite
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-amber-400 text-amber-400' : ''}`} />
              <span>{isFavorite ? 'Favorited' : 'Save tool'}</span>
            </button>
          </div>
        </div>

        {/* File Dropzone */}
        <UniversalDropzone
          files={files}
          onFilesChange={(next) => {
            setFiles(next);
            setValidationError(null);
            setProcessingError(null);
          }}
          acceptedExtensions={tool.acceptedExtensions}
          multiple={tool.inputKind === 'multi-file'}
          maxFiles={tool.maxFiles || 30}
          maxSizeBytes={runtimeLimits.maxUploadSizeBytes}
          allowSampleImage={!isGifTool && tool.id !== 'image-heic-bmp'}
        />

        {/* Source File Dimensions Preview Strip */}
        {files.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {files.slice(0, 6).map((f, idx) => {
              const dims = sourceDimensions[idx];
              const thumb = previewUrls[idx];
              const ext = (f.name.split('.').pop() || 'file').toUpperCase();
              return (
                <div
                  key={`${f.name}-${idx}`}
                  className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-2.5"
                >
                  <div className="w-11 h-11 rounded-lg bg-slate-200/70 dark:bg-slate-800 overflow-hidden flex items-center justify-center shrink-0">
                    {thumb ? (
                      <img src={thumb} alt={f.name} className="w-full h-full object-cover" />
                    ) : (
                      <span className="text-[10px] font-mono font-semibold text-slate-500 dark:text-slate-400">
                        {ext}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-slate-900 dark:text-white truncate">
                      {f.name}
                    </p>
                    <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {formatBytes(f.size)}
                      {dims ? ` · ${dims.width}×${dims.height} px` : ` · ${ext} (Cloud decode)`}
                    </p>
                  </div>
                </div>
              );
            })}
            {files.length > 6 && (
              <div className="flex items-center justify-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-2.5 text-xs font-mono text-slate-500 dark:text-slate-400">
                +{files.length - 6} more queued in batch
              </div>
            )}
          </div>
        )}

        {/* Format, Target & Hybrid Runtime Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Source Input</p>
            <p className="text-sm font-mono font-semibold text-slate-900 dark:text-white mt-0.5 truncate">
              {detectedSourceFormat}
              {totalInputBytes > 0 ? ` · ${formatBytes(totalInputBytes)}` : ''}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
              Target Output Format
            </label>
            <select
              value={outputFormat}
              onChange={(e) => setOutputFormat(e.target.value)}
              className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono font-semibold text-slate-900 dark:text-white"
            >
              {tool.outputFormats.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt.toUpperCase()}
                </option>
              ))}
            </select>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Execution Engine
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-mono text-violet-600 dark:text-violet-400">
                {routing.runtime === 'browser' ? (
                  <>
                    <Laptop className="w-3 h-3" /> Device Canvas
                  </>
                ) : (
                  <>
                    <Cloud className="w-3 h-3" /> Cloud Sharp/IM
                  </>
                )}
              </span>
            </div>
            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800">
              {(['auto', 'browser', 'cloud'] as const).map((pref) => (
                <button
                  key={pref}
                  type="button"
                  disabled={pref === 'browser' && !routing.canRunInBrowser}
                  onClick={() => setLocalExecPref(pref)}
                  className={`flex-1 py-1 rounded-md text-[11px] font-medium capitalize transition-colors disabled:opacity-40 ${
                    localExecPref === pref
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {pref}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              {routing.reason}
            </p>
          </div>
        </div>

        {/* Tool-specific Settings Panel */}
        {isGifTool ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 space-y-4">
            <div className="flex items-center gap-2">
              <Film className="w-4 h-4 text-violet-500" />
              <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                GIF Frame Extraction Options
              </h4>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Frames to Extract (max 60 per job)
                </label>
                <input
                  type="text"
                  value={gifFrameRange}
                  onChange={(e) => setGifFrameRange(e.target.value)}
                  placeholder="all or e.g. 1-12, 18"
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white"
                />
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Enter <span className="font-mono">all</span> or a 1-based frame range such as{' '}
                  <span className="font-mono">1-8, 15</span>.
                </p>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
                  <span>Frame Output Quality ({outputFormat.toUpperCase()})</span>
                  <span className="font-mono">{gifQuality}%</span>
                </div>
                <input
                  type="range"
                  min={50}
                  max={100}
                  value={gifQuality}
                  onChange={(e) => setGifQuality(Number(e.target.value))}
                  className="w-full accent-violet-600"
                />
              </div>
            </div>
          </div>
        ) : (
          <CompressionPanel
            settings={compression}
            onChange={setCompression}
            originalSizeBytes={files[0]?.size || 0}
            outputFormat={outputFormat}
          />
        )}

        {/* Validation / Execution Errors */}
        {(validationError || processingError) && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
            <div className="space-y-1 text-sm">
              <p className="font-semibold text-rose-600 dark:text-rose-300">
                {validationError ? 'Validation Issue' : 'Processing Failed'}
              </p>
              <p className="text-xs text-rose-700 dark:text-rose-200">
                {validationError || processingError}
              </p>
            </div>
          </div>
        )}

        {/* Action & Progress Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2">
          <div className="flex-1 space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">{stageLabel}</span>
              {progressPercent !== null && (
                <span className="font-mono text-slate-500 dark:text-slate-400">
                  {progressPercent}%
                </span>
              )}
            </div>
            {(isRunning || jobStatus === 'completed') && (
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    jobStatus === 'completed'
                      ? 'bg-emerald-500'
                      : progressPercent === null
                        ? 'bg-violet-500 animate-pulse w-2/3'
                        : 'bg-gradient-to-r from-violet-600 to-blue-500'
                  }`}
                  style={progressPercent !== null ? { width: `${progressPercent}%` } : undefined}
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isRunning && (
              <button
                type="button"
                onClick={handleCancelOperation}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300 text-sm font-medium hover:bg-rose-500/20"
              >
                <XCircle className="w-4 h-4" />
                <span>Cancel</span>
              </button>
            )}

            {result && !isRunning && (
              <button
                type="button"
                onClick={() => {
                  setResult(null);
                  setProcessingError(null);
                  setJobStatus('idle');
                  setStageLabel('Ready');
                  setProgressPercent(null);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Reset Result</span>
              </button>
            )}

            <button
              type="button"
              disabled={isRunning}
              onClick={() => void handleStartProcessing()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-violet-600 to-blue-600 text-white text-sm font-semibold shadow-sm hover:opacity-95 disabled:opacity-50"
            >
              {isRunning ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Processing...</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  <span>
                    {files.length > 1
                      ? `Process Batch (${files.length})`
                      : `Run ${tool.name}`}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Results, Before-After Comparison & Batch Downloads */}
      {result && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80 pb-4">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-500" />
              <div>
                <h4 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Output Ready · {result.artifacts.length} file{result.artifacts.length > 1 ? 's' : ''}
                </h4>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  {result.runtime === 'browser' ? 'Device Canvas' : 'Cloud Engine'} ·{' '}
                  {formatDurationMs(result.durationMs)}
                </p>
              </div>
            </div>

            {result.artifacts.length > 1 && (
              <button
                type="button"
                onClick={() => void downloadBatchArtifacts(result.artifacts)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold hover:opacity-90"
              >
                <Archive className="w-4 h-4" />
                <span>Download All as ZIP ({result.artifacts.length} files)</span>
              </button>
            )}
          </div>

          {/* Metrics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/80 dark:border-slate-800">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Original Weight</p>
              <p className="text-sm font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                {formatBytes(result.originalSizeBytes)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/80 dark:border-slate-800">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Final Output</p>
              <p className="text-sm font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                {formatBytes(result.outputSizeBytes)}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/80 dark:border-slate-800">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Size Delta</p>
              <p
                className={`text-sm font-mono font-semibold mt-0.5 ${
                  ratioPct >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {ratioPct >= 0 ? `-${ratioPct}% smaller` : `+${Math.abs(ratioPct)}% larger`}
              </p>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-900/60 p-3 border border-slate-200/80 dark:border-slate-800">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Dimensions / Quality</p>
              <p className="text-sm font-mono font-semibold text-slate-900 dark:text-white mt-0.5">
                {result.compressionReport?.outputDimensions
                  ? `${result.compressionReport.outputDimensions.width}×${result.compressionReport.outputDimensions.height}`
                  : result.metadataReport?.extractedCount
                    ? `${String(result.metadataReport.extractedCount)} frames`
                    : result.outputFormat.toUpperCase()}
                {result.compressionReport?.qualityUsed
                  ? ` · ${result.compressionReport.qualityUsed}%`
                  : ''}
              </p>
            </div>
          </div>

          {/* Compression Report & Target-Unreachable Suggestions */}
          {result.compressionReport && (
            <div
              className={`rounded-xl border p-4 space-y-2.5 ${
                result.compressionReport.targetAchieved
                  ? 'border-emerald-500/30 bg-emerald-500/5'
                  : 'border-amber-500/40 bg-amber-500/10'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {result.compressionReport.targetAchieved ? (
                  <Info className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1 text-xs text-slate-700 dark:text-slate-200">
                  <p className="font-medium">{result.compressionReport.note}</p>
                  {result.compressionReport.suggestedAlternatives &&
                    result.compressionReport.suggestedAlternatives.length > 0 && (
                      <ul className="list-disc list-inside text-slate-600 dark:text-slate-300 space-y-0.5 pt-1">
                        {result.compressionReport.suggestedAlternatives.map((alt) => (
                          <li key={alt}>{alt}</li>
                        ))}
                      </ul>
                    )}
                </div>
              </div>

              {!result.compressionReport.targetAchieved && (
                <div className="flex flex-wrap gap-2 pl-6">
                  {outputFormat !== 'webp' && tool.outputFormats.includes('webp') && (
                    <button
                      type="button"
                      onClick={() => applyQuickAlternative('webp')}
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:border-violet-500"
                    >
                      Switch to WebP
                    </button>
                  )}
                  {compression.lossless && (
                    <button
                      type="button"
                      onClick={() => applyQuickAlternative('disable-lossless')}
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:border-violet-500"
                    >
                      Disable Lossless Mode
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => applyQuickAlternative('1080p')}
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:border-violet-500"
                  >
                    Cap Resolution at 1080p
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickAlternative('720p')}
                    className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-medium hover:border-violet-500"
                  >
                    Cap Resolution at 720p
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Before vs After Interactive Comparison Inspector */}
          {inspectedArtifact && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">
                    Before & After Preview
                  </span>
                  {result.artifacts.length > 1 && (
                    <select
                      value={safeInspectedIdx}
                      onChange={(e) => setInspectedIndex(Number(e.target.value))}
                      className="h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                    >
                      {result.artifacts.map((art, idx) => (
                        <option key={art.fileId} value={idx}>
                          {idx + 1}. {art.fileName}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {canVisualCompare && (
                  <div className="flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => setCompareMode('slider')}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium ${
                        compareMode === 'slider'
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <SplitSquareHorizontal className="w-3.5 h-3.5" />
                      <span>Split Slider</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCompareMode('side-by-side')}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium ${
                        compareMode === 'side-by-side'
                          ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      <Columns2 className="w-3.5 h-3.5" />
                      <span>Side-by-Side</span>
                    </button>
                  </div>
                )}
              </div>

              {canVisualCompare && compareMode === 'slider' ? (
                <div className="space-y-2">
                  <div className="relative h-72 sm:h-80 w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-[repeating-conic-gradient(#e2e8f0_0%_25%,#f8fafc_0%_50%)] dark:bg-[repeating-conic-gradient(#1e293b_0%_25%,#0f172a_0%_50%)] [background-size:16px_16px] select-none">
                    {/* Output (After) layer */}
                    <img
                      src={inspectedArtifact.previewUrl}
                      alt={`Converted ${inspectedArtifact.fileName}`}
                      className="absolute inset-0 w-full h-full object-contain"
                    />
                    {/* Original (Before) clipped layer */}
                    <div
                      className="absolute inset-0 overflow-hidden"
                      style={{ clipPath: `inset(0 ${100 - sliderPercent}% 0 0)` }}
                    >
                      <img
                        src={inspectedOriginalUrl || ''}
                        alt="Original source"
                        className="w-full h-full object-contain"
                      />
                    </div>
                    {/* Split Divider Line */}
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-violet-500 shadow-[0_0_8px_rgba(139,92,246,0.9)] pointer-events-none"
                      style={{ left: `${sliderPercent}%` }}
                    />
                    <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-slate-900/75 text-white text-[11px] font-mono">
                      Before ({detectedSourceFormat})
                    </span>
                    <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-violet-600/90 text-white text-[11px] font-mono">
                      After ({inspectedArtifact.format.toUpperCase()} · {formatBytes(inspectedArtifact.sizeBytes)})
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      Before
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={sliderPercent}
                      onChange={(e) => setSliderPercent(Number(e.target.value))}
                      aria-label="Before and after split comparison position"
                      className="flex-1 accent-violet-600"
                    />
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      After ({sliderPercent}%)
                    </span>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        Before · Original
                      </span>
                      <span className="font-mono text-slate-500 dark:text-slate-400">
                        {inspectedOriginalDims
                          ? `${inspectedOriginalDims.width}×${inspectedOriginalDims.height} · `
                          : ''}
                        {files[safeInspectedIdx]
                          ? formatBytes(files[safeInspectedIdx].size)
                          : formatBytes(result.originalSizeBytes)}
                      </span>
                    </div>
                    <div className="h-56 rounded-lg overflow-hidden bg-slate-200/50 dark:bg-slate-950/60 flex items-center justify-center">
                      {inspectedOriginalUrl ? (
                        <img
                          src={inspectedOriginalUrl}
                          alt="Original"
                          className="max-h-full max-w-full object-contain"
                        />
                      ) : (
                        <span className="text-xs font-mono text-slate-500 dark:text-slate-400 px-4 text-center">
                          Original format ({detectedSourceFormat}) is decoded natively by Cloud
                          ImageMagick / Sharp engine.
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-violet-600 dark:text-violet-400">
                        After · {inspectedArtifact.format.toUpperCase()}
                      </span>
                      <span className="font-mono text-slate-500 dark:text-slate-400">
                        {formatBytes(inspectedArtifact.sizeBytes)}
                      </span>
                    </div>
                    <div className="h-56 rounded-lg overflow-hidden bg-slate-200/50 dark:bg-slate-950/60 flex items-center justify-center">
                      {inspectedArtifact.previewUrl ? (
                        <img
                          src={inspectedArtifact.previewUrl}
                          alt={inspectedArtifact.fileName}
                          className="max-h-full max-w-full object-contain"
                        />
                      ) : (
                        <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                          Preview unavailable for {inspectedArtifact.format.toUpperCase()} in browser
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Output Artifacts List */}
          <div className="space-y-2">
            <h5 className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider">
              Processed Files ({result.artifacts.length})
            </h5>
            <div className="divide-y divide-slate-100 dark:divide-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              {result.artifacts.map((art, idx) => (
                <div
                  key={art.fileId}
                  className="px-4 py-3 flex items-center justify-between gap-3 bg-white dark:bg-[#0F172A] hover:bg-slate-50/80 dark:hover:bg-slate-900/40"
                >
                  <button
                    type="button"
                    onClick={() => setInspectedIndex(idx)}
                    className="flex items-center gap-3 min-w-0 flex-1 text-left"
                  >
                    {art.previewUrl ? (
                      <img
                        src={art.previewUrl}
                        alt={art.fileName}
                        className="w-10 h-10 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-[10px] font-mono font-semibold shrink-0">
                        {art.format.toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                        {art.fileName}
                      </p>
                      <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                        {art.format.toUpperCase()} · {formatBytes(art.sizeBytes)}
                      </p>
                    </div>
                  </button>

                  <a
                    href={
                      art.runtime === 'browser'
                        ? art.downloadUrl
                        : `${art.downloadUrl}?autoDelete=${preferences.autoDeleteAfterDownload ? 'true' : 'false'}`
                    }
                    download={art.fileName}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-500 shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </a>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
