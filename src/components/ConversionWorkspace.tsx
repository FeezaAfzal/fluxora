import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Cloud,
  Download,
  Info,
  Laptop,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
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
import { ColorConverterWidget } from './ColorConverterWidget.tsx';

interface ConversionWorkspaceProps {
  tool: ToolDefinition;
}

export function ConversionWorkspace({ tool }: ConversionWorkspaceProps) {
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
  } = useWorkspace();

  const [files, setFiles] = useState<File[]>([]);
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
    preserveAspectRatio: true,
    lossless: false,
    resolutionPreset: 'original',
  });

  const [pdfAngle, setPdfAngle] = useState<90 | 180 | 270>(90);
  const [pdfPageRange, setPdfPageRange] = useState<string>('');
  const [audioBitrate, setAudioBitrate] = useState<string>('128k');
  const [videoCrf, setVideoCrf] = useState<number>(26);
  const [videoMaxHeight, setVideoMaxHeight] = useState<string>('');
  const [trimStart, setTrimStart] = useState<string>('00:00:00');
  const [trimDuration, setTrimDuration] = useState<string>('10');

  const [textInput, setTextInput] = useState<string>(
    tool.id === 'qr-generate'
      ? 'https://fluxora.ai'
      : 'Welcome to FLUXORA. Upload documents, audio, video, or images to transform formats cleanly.',
  );
  const [voiceName, setVoiceName] = useState<'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr'>(
    'Kore',
  );
  const [voiceStyle, setVoiceStyle] = useState<string>('Clear, warm studio narrator');
  const [voiceConsentChecked, setVoiceConsentChecked] = useState<boolean>(false);
  const [enhanceMode, setEnhanceMode] = useState<'balanced' | 'sharpen' | 'denoise' | 'vivid'>(
    'balanced',
  );
  const [includeAiInspection, setIncludeAiInspection] = useState<boolean>(false);
  const [qrSize, setQrSize] = useState<number>(512);
  const [qrDarkColor, setQrDarkColor] = useState<string>('#0F172A');
  const [zipArchiveName, setZipArchiveName] = useState<string>('fluxora_bundle');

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

  const originalPreviewUrl = useMemo(() => {
    const first = files[0];
    if (!first || !first.type.startsWith('image/')) return null;
    return URL.createObjectURL(first);
  }, [files]);

  useEffect(() => {
    return () => {
      if (originalPreviewUrl) URL.revokeObjectURL(originalPreviewUrl);
    };
  }, [originalPreviewUrl]);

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
    if (tool.inputKind === 'text-input') return 'TEXT';
    if (files.length === 0) return '—';
    const exts = Array.from(
      new Set(
        files.map((f) => (f.name.split('.').pop() || 'file').toUpperCase()),
      ),
    );
    return exts.join(' + ');
  }, [files, tool.inputKind]);

  const totalInputBytes = files.reduce((sum, f) => sum + f.size, 0);
  const allowsSampleImage =
    tool.category === 'images' ||
    tool.category === 'ai-enhancement' ||
    tool.id === 'images-to-pdf' ||
    tool.id === 'metadata-inspect';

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

  const handleStartProcessing = async () => {
    setValidationError(null);
    setProcessingError(null);
    setJobStatus('validating');
    setStageLabel('Validating inputs');

    const validation = validateToolInputs(
      tool,
      files,
      textInput,
      runtimeLimits.maxUploadSizeBytes,
    );
    if (!validation.valid) {
      setValidationError(validation.error || 'Invalid input.');
      setJobStatus('idle');
      setStageLabel('Ready');
      return;
    }

    const jobId = clientJobManager.createJobId();
    const startedAt = Date.now();
    const labelName = files[0]?.name || textInput.slice(0, 36);

    setActiveJobId(jobId);
    setJobStatus(routing.runtime === 'cloud' ? 'uploading' : 'processing');
    setProgressPercent(routing.runtime === 'cloud' ? 0 : 10);
    setStageLabel(
      routing.runtime === 'cloud' ? 'Uploading to Cloud Engine' : 'Starting on Browser Device',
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
      outputFormat,
      retentionMinutes: preferences.retentionMinutes,
      compressionEnabled: compression.enabled || tool.id === 'image-compress',
      targetSizeValue: compression.targetSizeValue,
      targetSizeUnit: compression.targetSizeUnit,
      quality: compression.quality,
      width: compression.width ? Number(compression.width) : undefined,
      height: compression.height ? Number(compression.height) : undefined,
      dimensionUnit: compression.dimensionUnit || 'px',
      dpi: compression.dpi || 96,
      preserveAspectRatio: compression.preserveAspectRatio,
      lossless: compression.lossless,
      resolutionPreset: compression.resolutionPreset,
      angle: pdfAngle,
      pageRange: pdfPageRange,
      bitrate: audioBitrate,
      crf: videoCrf,
      maxHeight: videoMaxHeight ? Number(videoMaxHeight) : undefined,
      startTime: trimStart,
      durationSec: trimDuration,
      text: textInput,
      voiceName,
      style: voiceStyle,
      enhanceMode,
      includeAiInspection,
      size: qrSize,
      darkColor: qrDarkColor,
      archiveName: zipArchiveName,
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
      const msg = err instanceof Error ? err.message : 'Processing failed.';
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
        errorMessage: msg,
        progressPercent: null,
      });
      await recordFailedJob({
        toolId: tool.id,
        fileName: labelName,
        sourceFormat: files[0]?.name.split('.').pop() || 'text',
        outputFormat,
        originalSizeBytes: totalInputBytes,
        errorMessage: msg,
        durationMs: Date.now() - startedAt,
      });
    } finally {
      setActiveJobId(null);
    }
  };

  if (tool.id === 'color-convert') {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Utilities · Browser Device Engine
            </p>
            <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white mt-0.5">
              {tool.name}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              {tool.shortDescription}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void toggleFavorite(tool.id)}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-500 hover:text-amber-500"
          >
            <Star className={`w-4 h-4 ${isFavorite ? 'fill-amber-500 text-amber-500' : ''}`} />
          </button>
        </div>
        <ColorConverterWidget />
      </div>
    );
  }

  if (tool.integrationStatus === 'planned') {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Engine Interface Contract · {tool.engineName}
            </p>
            <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white mt-0.5">
              {tool.name}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              {tool.shortDescription}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void toggleFavorite(tool.id)}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-500 hover:text-amber-500"
          >
            <Star className={`w-4 h-4 ${isFavorite ? 'fill-amber-500 text-amber-500' : ''}`} />
          </button>
        </div>

        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 flex items-start gap-3">
          <Info className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
          <div className="space-y-1 text-sm">
            <p className="font-semibold text-slate-900 dark:text-white">
              Not Yet Integrated — Scheduled Cloud Adapter
            </p>
            <p className="text-slate-600 dark:text-slate-300">
              {tool.plannedReason ||
                'This module is registered in the FLUXORA engine architecture and awaits its dedicated worker dependency.'}
            </p>
          </div>
        </div>

        {tool.requiresVoiceConsent && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
              <ShieldAlert className="w-4 h-4 text-violet-500" />
              <span>Voice Replication Authorization & Anti-Impersonation Policy</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              When custom voice enrollment is enabled in Stage 2, users must pass explicit consent
              attestation and live voice-print verification. Unauthorized impersonation of public
              figures or third parties without verifiable permission is strictly prohibited.
            </p>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 pt-1">
              <input
                type="checkbox"
                checked={voiceConsentChecked}
                onChange={(e) => setVoiceConsentChecked(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-700"
              />
              <span>I acknowledge the explicit voice consent requirement for future enrollment.</span>
            </label>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800 text-xs">
          <div>
            <p className="text-slate-500 dark:text-slate-400">Accepted Inputs</p>
            <p className="font-mono text-slate-900 dark:text-white mt-1">
              {tool.acceptedExtensions.length > 0 ? tool.acceptedExtensions.join(', ') : 'Text input'}
            </p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Target Output Formats</p>
            <p className="font-mono text-slate-900 dark:text-white mt-1">
              {tool.outputFormats.map((f) => f.toUpperCase()).join(', ')}
            </p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Adapter Interface</p>
            <p className="font-mono text-slate-900 dark:text-white mt-1">{tool.engineName}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 sm:p-6 space-y-6">
      {/* Header + Execution Runtime Indicator */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1 font-medium text-violet-600 dark:text-violet-400">
              {routing.runtime === 'browser' ? (
                <Laptop className="w-3.5 h-3.5" />
              ) : (
                <Cloud className="w-3.5 h-3.5" />
              )}
              <span>
                {routing.runtime === 'browser' ? 'Browser Device Engine' : 'Cloud Server Engine'}
              </span>
            </span>
            <span aria-hidden="true">·</span>
            <span>{tool.engineName}</span>
          </div>
          <h2 className="font-display text-xl font-bold text-slate-900 dark:text-white">
            {tool.name}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">{tool.shortDescription}</p>
        </div>

        <button
          type="button"
          onClick={() => void toggleFavorite(tool.id)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
        >
          <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-amber-500 text-amber-500' : ''}`} />
          <span>{isFavorite ? 'Favorited' : 'Favorite'}</span>
        </button>
      </div>

      {/* Step 1 & 2: File Upload or Text Input */}
      {tool.inputKind === 'text-input' ? (
        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            {tool.id === 'qr-generate'
              ? 'URL or Text Payload'
              : 'Script / Narration Text (max 4,000 chars)'}
          </label>
          <textarea
            rows={tool.id === 'qr-generate' ? 2 : 5}
            maxLength={4000}
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            placeholder="Enter content here..."
            className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/40"
          />
          <p className="text-xs font-mono text-slate-500 dark:text-slate-400 text-right">
            {textInput.length} / 4000 characters
          </p>
        </div>
      ) : (
        <UniversalDropzone
          files={files}
          onFilesChange={(next) => {
            setFiles(next);
            setResult(null);
            setProcessingError(null);
            if (jobStatus === 'completed' || jobStatus === 'cancelled' || jobStatus === 'failed') {
              setJobStatus('idle');
              setStageLabel('Ready');
              setProgressPercent(null);
            }
          }}
          acceptedExtensions={tool.acceptedExtensions}
          multiple={tool.inputKind === 'multi-file'}
          maxFiles={tool.maxFiles ?? runtimeLimits.maxFilesPerRequest}
          maxSizeBytes={runtimeLimits.maxUploadSizeBytes}
          allowSampleImage={allowsSampleImage}
          onValidationError={setValidationError}
        />
      )}

      {/* Source Format -> Target Format + Hybrid Runtime Strip */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
        <div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">Source Format</p>
          <p className="font-mono text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
            {detectedSourceFormat}
            {totalInputBytes > 0 ? ` · ${formatBytes(totalInputBytes)}` : ''}
          </p>
        </div>

        <div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">Target Format</p>
          {tool.outputFormats.length > 1 ? (
            <div className="flex flex-wrap gap-1.5">
              {tool.outputFormats.map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => setOutputFormat(fmt)}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold uppercase tracking-wider border transition-colors whitespace-nowrap ${
                    outputFormat === fmt
                      ? 'border-violet-600 bg-violet-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-violet-500/50'
                  }`}
                >
                  {fmt}
                </button>
              ))}
            </div>
          ) : (
            <p className="font-mono text-sm font-semibold text-slate-900 dark:text-white uppercase">
              {outputFormat}
            </p>
          )}
        </div>

        <div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
            Execution Runtime
          </p>
          {routing.canRunInBrowser ? (
            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800 w-fit">
              {(
                [
                  { id: 'auto', label: 'Auto' },
                  { id: 'browser', label: 'Browser' },
                  { id: 'cloud', label: 'Cloud' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLocalExecPref(opt.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    localExecPref === opt.id
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Cloud Server Required
            </p>
          )}
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">{routing.reason}</p>
        </div>
      </div>

      {/* Step 4: Relevant Customization Settings */}
      {tool.supportsCompression && (
        <CompressionPanel
          settings={compression}
          onChange={setCompression}
          originalSizeBytes={totalInputBytes}
          outputFormat={outputFormat}
        />
      )}

      {tool.id === 'pdf-rotate' && (
        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Rotation Angle
          </label>
          <div className="flex gap-2">
            {([90, 180, 270] as const).map((deg) => (
              <button
                key={deg}
                type="button"
                onClick={() => setPdfAngle(deg)}
                className={`px-3.5 py-2 rounded-lg text-xs font-mono border transition-colors ${
                  pdfAngle === deg
                    ? 'border-violet-600 bg-violet-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                {deg}° Clockwise
              </button>
            ))}
          </div>
        </div>
      )}

      {tool.id === 'pdf-split' && outputFormat === 'pdf' && (
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Page Range to Extract (e.g. 1-3, 5)
          </label>
          <input
            type="text"
            value={pdfPageRange}
            onChange={(e) => setPdfPageRange(e.target.value)}
            placeholder="1-2, 4"
            className="h-9 w-full max-w-xs px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white"
          />
        </div>
      )}

      {(tool.id === 'audio-convert' || tool.id === 'audio-compress' || tool.id === 'video-to-mp3') && (
        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Audio Bitrate
          </label>
          <div className="flex flex-wrap gap-2">
            {['64k', '96k', '128k', '192k', '320k'].map((br) => (
              <button
                key={br}
                type="button"
                onClick={() => setAudioBitrate(br)}
                className={`px-3 py-1.5 rounded-lg text-xs font-mono border ${
                  audioBitrate === br
                    ? 'border-violet-600 bg-violet-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
              >
                {br}
              </button>
            ))}
          </div>
        </div>
      )}

      {(tool.id === 'audio-trim' || tool.id === 'video-trim') && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-md">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Start Time (HH:MM:SS)
            </label>
            <input
              type="text"
              value={trimStart}
              onChange={(e) => setTrimStart(e.target.value)}
              className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Duration (seconds)
            </label>
            <input
              type="number"
              min="1"
              value={trimDuration}
              onChange={(e) => setTrimDuration(e.target.value)}
              className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white"
            />
          </div>
        </div>
      )}

      {(tool.id === 'video-compress' || tool.id === 'video-convert') && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
              <span>CRF Quality (lower = sharper)</span>
              <span className="font-mono text-slate-900 dark:text-white">{videoCrf}</span>
            </div>
            <input
              type="range"
              min={18}
              max={34}
              value={videoCrf}
              onChange={(e) => setVideoCrf(Number(e.target.value))}
              className="w-full accent-violet-600"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Max Resolution Height (optional)
            </label>
            <select
              value={videoMaxHeight}
              onChange={(e) => setVideoMaxHeight(e.target.value)}
              className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
            >
              <option value="">Original Resolution</option>
              <option value="1080">1080p Full HD</option>
              <option value="720">720p HD</option>
              <option value="480">480p SD</option>
            </select>
          </div>
        </div>
      )}

      {tool.id === 'ai-voice-tts' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Studio Voice Persona
            </label>
            <div className="flex flex-wrap gap-1.5">
              {(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setVoiceName(v)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                    voiceName === v
                      ? 'border-violet-600 bg-violet-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Delivery Style Direction
            </label>
            <input
              type="text"
              value={voiceStyle}
              onChange={(e) => setVoiceStyle(e.target.value)}
              className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
            />
          </div>
        </div>
      )}

      {tool.id === 'ai-image-enhance' && (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Enhancement Profile
            </label>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'balanced', label: 'Balanced Clarity' },
                  { id: 'sharpen', label: 'Detail Sharpening' },
                  { id: 'denoise', label: 'Grain & Noise Reduction' },
                  { id: 'vivid', label: 'Dynamic Exposure & Color' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setEnhanceMode(m.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                    enhanceMode === m.id
                      ? 'border-violet-600 bg-violet-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeAiInspection}
              onChange={(e) => setIncludeAiInspection(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-700 text-violet-600"
            />
            <span>Include Gemini Vision technical quality inspection report</span>
          </label>
        </div>
      )}

      {tool.id === 'qr-generate' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-md">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Output Width (px)
            </label>
            <input
              type="number"
              min={128}
              max={2048}
              step={64}
              value={qrSize}
              onChange={(e) => setQrSize(Number(e.target.value))}
              className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Foreground Color
            </label>
            <input
              type="color"
              value={qrDarkColor}
              onChange={(e) => setQrDarkColor(e.target.value)}
              className="h-9 w-20 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer bg-transparent"
            />
          </div>
        </div>
      )}

      {tool.id === 'zip-create' && (
        <div className="space-y-1.5 max-w-xs">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Archive Filename
          </label>
          <input
            type="text"
            value={zipArchiveName}
            onChange={(e) => setZipArchiveName(e.target.value)}
            className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white"
          />
        </div>
      )}

      {/* Validation, Cancellation & Error Banners */}
      {(validationError || processingError) && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 flex items-start gap-3 text-sm text-red-700 dark:text-red-300">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-semibold">Processing Error</p>
            <p>{validationError || processingError}</p>
          </div>
        </div>
      )}

      {jobStatus === 'cancelled' && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 flex items-center gap-2.5 text-xs text-amber-700 dark:text-amber-300">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>Processing was cancelled before completion. No output artifact was saved.</span>
        </div>
      )}

      {/* Step 5, 6, 7: Actual Processing Status, Progress Indicator & Cancel Action */}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
        <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
          <span>Status: {stageLabel}</span>
          {progressPercent !== null && isRunning && ` (${progressPercent}%)`}
          {jobStatus === 'idle' && files.length > 0 && ` · ${files.length} file(s) · ${formatBytes(totalInputBytes)}`}
          {jobStatus === 'completed' && result && ` · ${formatDurationMs(result.durationMs)}`}
        </div>

        <div className="flex items-center gap-2.5">
          {isRunning && (
            <button
              type="button"
              onClick={handleCancelOperation}
              className="h-10 px-4 rounded-lg border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 text-sm font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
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
                setJobStatus('idle');
                setStageLabel('Ready');
                setProgressPercent(null);
                setProcessingError(null);
              }}
              className="h-10 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Reset</span>
            </button>
          )}

          <button
            type="button"
            disabled={isRunning}
            onClick={() => void handleStartProcessing()}
            className="h-10 px-5 rounded-lg bg-gradient-to-r from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-2 transition-all whitespace-nowrap"
          >
            {isRunning ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>
                  {progressPercent !== null ? `${stageLabel} (${progressPercent}%)` : stageLabel}
                </span>
              </>
            ) : (
              <>
                <Play className="w-4 h-4" />
                <span>Start Processing</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Real Progress Bar (determinate when measured, indeterminate pulse during server compute) */}
      {isRunning && (
        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full transition-all duration-150 ${
              progressPercent === null
                ? 'w-full bg-blue-500 animate-pulse'
                : 'bg-violet-600'
            }`}
            style={progressPercent !== null ? { width: `${progressPercent}%` } : undefined}
          />
        </div>
      )}

      {/* Step 8, 9, 10: Result Summary, Previews, Size Comparison & Downloads */}
      {result && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-5 h-5 shrink-0" />
              <div>
                <span className="font-display font-semibold text-base block">
                  Processing Completed
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Executed via{' '}
                  {result.runtime === 'browser' ? 'Browser Device (Local)' : 'Cloud Server (Node.js)'}
                </span>
              </div>
            </div>

            {result.artifacts.length > 1 && (
              <button
                type="button"
                onClick={() => void downloadBatchArtifacts(result.artifacts)}
                className="h-9 px-3.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90"
              >
                <Archive className="w-3.5 h-3.5" />
                <span>Download All ({result.artifacts.length}) as ZIP</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-3 border-y border-slate-200/70 dark:border-slate-800/80 text-xs">
            <div>
              <p className="text-slate-500 dark:text-slate-400">Original Size</p>
              <p className="font-mono text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                {formatBytes(result.originalSizeBytes)}
              </p>
            </div>
            <div>
              <p className="text-slate-500 dark:text-slate-400">Output Size</p>
              <p className="font-mono text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                {formatBytes(result.outputSizeBytes)}
              </p>
            </div>
            <div>
              <p className="text-slate-500 dark:text-slate-400">Size Delta</p>
              <p className="font-mono text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                {result.originalSizeBytes > 0
                  ? `${(((result.outputSizeBytes - result.originalSizeBytes) / result.originalSizeBytes) * 100).toFixed(1)}%`
                  : 'N/A'}
              </p>
            </div>
            <div>
              <p className="text-slate-500 dark:text-slate-400">Elapsed Time</p>
              <p className="font-mono text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                {formatDurationMs(result.durationMs)}
              </p>
            </div>
          </div>

          {result.compressionReport && (
            <div className="text-xs text-slate-700 dark:text-slate-300 space-y-1">
              <p className="font-medium">
                {result.compressionReport.targetAchieved
                  ? 'Compression Summary: '
                  : 'Target Size Notice: '}
                <span className="font-normal">{result.compressionReport.note}</span>
              </p>
              {result.compressionReport.originalDimensions &&
                result.compressionReport.outputDimensions && (
                  <p className="font-mono text-slate-500 dark:text-slate-400">
                    Dimensions: {result.compressionReport.originalDimensions.width}×
                    {result.compressionReport.originalDimensions.height} px →{' '}
                    {result.compressionReport.outputDimensions.width}×
                    {result.compressionReport.outputDimensions.height} px · Quality:{' '}
                    {result.compressionReport.qualityUsed}%
                  </p>
                )}
            </div>
          )}

          {result.artifacts[0]?.mimeType.startsWith('image/') && result.artifacts[0].previewUrl && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {originalPreviewUrl && (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Before ({formatBytes(result.originalSizeBytes)})
                  </p>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 overflow-hidden aspect-video flex items-center justify-center">
                    <img
                      src={originalPreviewUrl}
                      alt="Original input preview"
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  After ({formatBytes(result.artifacts[0].sizeBytes)})
                </p>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 overflow-hidden aspect-video flex items-center justify-center">
                  <img
                    src={result.artifacts[0].previewUrl}
                    alt="Processed output preview"
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              </div>
            </div>
          )}

          {result.artifacts[0]?.mimeType.startsWith('audio/') && result.artifacts[0].previewUrl && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Audio Output Preview
              </p>
              <audio controls src={result.artifacts[0].previewUrl} className="w-full" />
            </div>
          )}

          {result.artifacts[0]?.mimeType.startsWith('video/') && result.artifacts[0].previewUrl && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Video Output Preview
              </p>
              <video
                controls
                src={result.artifacts[0].previewUrl}
                className="w-full max-h-80 rounded-lg bg-black"
              />
            </div>
          )}

          {result.metadataReport && (
            <pre className="p-4 rounded-lg bg-slate-950 text-slate-200 text-xs font-mono overflow-x-auto">
              {JSON.stringify(result.metadataReport, null, 2)}
            </pre>
          )}

          {result.textOutput && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Generated Text / Transcript Preview
              </p>
              <pre className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap max-h-64 overflow-y-auto">
                {result.textOutput}
              </pre>
            </div>
          )}

          <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
            {result.artifacts.map((art) => (
              <div
                key={art.fileId}
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                    {art.fileName}
                  </p>
                  <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    {art.format.toUpperCase()} · {formatBytes(art.sizeBytes)} ·{' '}
                    {art.runtime === 'browser' ? 'Local Browser Blob' : 'Cloud Storage'}
                  </p>
                </div>
                <a
                  href={
                    art.runtime === 'browser'
                      ? art.downloadUrl
                      : `${art.downloadUrl}?autoDelete=${preferences.autoDeleteAfterDownload ? 'true' : 'false'}`
                  }
                  download={art.fileName}
                  className="h-9 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </a>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
