import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  Film,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Star,
  Volume2,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import type { JobStatus } from '../shared/engineContracts.ts';
import { clientJobManager, validateToolInputs } from '../services/jobManager.ts';
import { downloadBatchArtifacts } from '../services/processingClient.ts';
import type { ProcessingResultPayload, ToolDefinition } from '../shared/types.ts';
import { formatBytes, formatDurationMs } from '../utils/formatters.ts';
import { AudioWaveformPlayer } from './AudioWaveformPlayer.tsx';
import { MicrophoneRecorder } from './MicrophoneRecorder.tsx';
import { UniversalDropzone } from './UniversalDropzone.tsx';

interface AudioStudioProps {
  tool: ToolDefinition;
}

interface AudioInspectionReport {
  durationSec: number;
  sampleRate: number;
  channels: number;
  codec: string;
  bitrateKbps: number | null;
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
}

const AUDIO_CONVERSION_RECIPES: Array<{
  label: string;
  targetFormat: string;
  toolId: string;
  hint: string;
}> = [
  { label: 'MP3 → WAV', targetFormat: 'wav', toolId: 'audio-convert', hint: 'Uncompressed PCM' },
  { label: 'WAV → MP3', targetFormat: 'mp3', toolId: 'audio-convert', hint: 'Compact stereo' },
  { label: 'M4A → MP3', targetFormat: 'mp3', toolId: 'audio-convert', hint: 'Universal playback' },
  { label: 'AAC → WAV', targetFormat: 'wav', toolId: 'audio-convert', hint: 'Editing master' },
  { label: 'FLAC → MP3', targetFormat: 'mp3', toolId: 'audio-convert', hint: 'Portable library' },
  { label: 'OGG → MP3', targetFormat: 'mp3', toolId: 'audio-convert', hint: 'Cross-device' },
  { label: 'Trim Clip', targetFormat: 'mp3', toolId: 'audio-trim', hint: 'Cut exact window' },
  { label: 'Merge Tracks', targetFormat: 'mp3', toolId: 'audio-merge', hint: 'Concat multiple files' },
  { label: 'Split Audio', targetFormat: 'mp3', toolId: 'audio-split', hint: 'Intervals or ranges' },
  { label: 'Noise Reduction', targetFormat: 'wav', toolId: 'audio-noise-reduce', hint: 'FFT hiss cleanup' },
];

const LANGUAGES = [
  { value: 'auto', label: 'Auto-detect spoken language' },
  { value: 'English', label: 'English' },
  { value: 'Spanish', label: 'Spanish (Español)' },
  { value: 'French', label: 'French (Français)' },
  { value: 'German', label: 'German (Deutsch)' },
  { value: 'Portuguese', label: 'Portuguese (Português)' },
  { value: 'Italian', label: 'Italian (Italiano)' },
  { value: 'Japanese', label: 'Japanese (日本語)' },
  { value: 'Korean', label: 'Korean (한국어)' },
  { value: 'Chinese (Mandarin)', label: 'Chinese / Mandarin (中文)' },
  { value: 'Hindi', label: 'Hindi (हिन्दी)' },
  { value: 'Arabic', label: 'Arabic (العربية)' },
];

export function AudioStudio({ tool }: AudioStudioProps) {
  const {
    preferences,
    runtimeLimits,
    capabilities,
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
  const [showRecorder, setShowRecorder] = useState(false);
  const [outputFormat, setOutputFormat] = useState<string>(tool.defaultOutputFormat);
  const [inspectReport, setInspectReport] = useState<AudioInspectionReport | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  // Editing & Transcoding parameters
  const [bitrate, setBitrate] = useState<string>('192k');
  const [mono, setMono] = useState<boolean>(false);
  const [trimStart, setTrimStart] = useState<string>('0');
  const [trimDuration, setTrimDuration] = useState<string>('15');
  const [splitMode, setSplitMode] = useState<'interval' | 'ranges'>('interval');
  const [chunkSeconds, setChunkSeconds] = useState<number>(15);
  const [rangesSpec, setRangesSpec] = useState<string>('0-10, 10-25');
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(1.25);
  const [volumeDb, setVolumeDb] = useState<number>(3);
  const [normalizeLoudness, setNormalizeLoudness] = useState<boolean>(false);
  const [noiseFloorDb, setNoiseFloorDb] = useState<number>(-25);
  const [highpassHz, setHighpassHz] = useState<number>(80);

  // Audio Intelligence parameters
  const [language, setLanguage] = useState<string>('auto');
  const [translateToEnglish, setTranslateToEnglish] = useState<boolean>(false);

  // Job Execution state
  const [validationError, setValidationError] = useState<string | null>(null);
  const [processingError, setProcessingError] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus>('idle');
  const [stageLabel, setStageLabel] = useState<string>('Ready');
  const [progressPercent, setProgressPercent] = useState<number | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessingResultPayload | null>(null);
  const [transcriptDraft, setTranscriptDraft] = useState<string>('');
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const [downloadingBatch, setDownloadingBatch] = useState(false);

  const isFavorite = preferences.favoriteToolIds.includes(tool.id);

  useEffect(() => {
    setOutputFormat(tool.defaultOutputFormat);
    setValidationError(null);
    setProcessingError(null);
    setJobStatus('idle');
    setStageLabel('Ready');
    setProgressPercent(null);
    setActiveJobId(null);
    setResult(null);
    setTranscriptDraft('');
    setInspectReport(null);

    if (tool.id === 'audio-compress') {
      setBitrate('64k');
    } else {
      setBitrate('192k');
    }

    if (droppedFileSeed && droppedFileSeed.length > 0) {
      setFiles(droppedFileSeed);
      setDroppedFileSeed(null);
    } else {
      setFiles([]);
    }
  }, [tool.id, tool.defaultOutputFormat]);

  // Browser preview object URL for the primary audio track
  const primaryAudioUrl = useMemo(() => {
    if (!files[0]) return null;
    return URL.createObjectURL(files[0]);
  }, [files]);

  useEffect(() => {
    return () => {
      if (primaryAudioUrl) URL.revokeObjectURL(primaryAudioUrl);
    };
  }, [primaryAudioUrl]);

  // Real ffprobe + volumedetect inspection of primary uploaded track
  useEffect(() => {
    const primary = files[0];
    if (!primary || primary.size === 0) {
      setInspectReport(null);
      return;
    }

    let cancelled = false;
    setInspectLoading(true);
    const form = new FormData();
    form.append('file', primary);

    fetch('/api/audio/inspect', { method: 'POST', body: form })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.report) {
          setInspectReport(data.report as AudioInspectionReport);
        }
      })
      .catch(() => {
        if (!cancelled) setInspectReport(null);
      })
      .finally(() => {
        if (!cancelled) setInspectLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [files]);

  const handleRecordingComplete = (recordedFile: File) => {
    setValidationError(null);
    if (tool.inputKind === 'multi-file') {
      setFiles((prev) => [...prev, recordedFile].slice(0, tool.maxFiles || 20));
    } else {
      setFiles([recordedFile]);
    }
    setShowRecorder(false);
  };

  const handleProcess = async () => {
    setValidationError(null);
    setProcessingError(null);
    setResult(null);

    const validation = validateToolInputs(tool, files, '', runtimeLimits.maxUploadSizeBytes);
    if (!validation.valid) {
      setValidationError(validation.error || 'Please upload a valid audio file.');
      return;
    }

    if (tool.id === 'audio-split' && splitMode === 'ranges' && !rangesSpec.trim()) {
      setValidationError('Enter second ranges to extract (e.g. "0-10, 10-25").');
      return;
    }

    const jobId = clientJobManager.createJobId();
    setActiveJobId(jobId);
    setJobStatus('uploading');
    setStageLabel('Uploading audio to FFmpeg / AI Cloud Engine');
    setProgressPercent(0);

    addActiveJob({
      id: jobId,
      toolId: tool.id,
      toolName: tool.name,
      fileName: files[0]?.name || tool.name,
      runtime: 'cloud',
      phase: 'uploading',
      progressPercent: 0,
      stageLabel: 'Uploading audio',
      startedAtMs: Date.now(),
    });

    const options: Record<string, unknown> = {
      outputFormat,
      retentionMinutes: preferences.retentionMinutes,
      bitrate,
      mono,
      startTime: trimStart,
      durationSec: trimDuration,
      splitMode,
      chunkSeconds,
      rangesSpec,
      speed: speedMultiplier,
      volumeDb,
      normalizeLoudness,
      noiseFloorDb,
      highpassHz,
      language,
      translateToEnglish,
    };

    const startedAt = Date.now();
    try {
      const payload = await clientJobManager.execute({
        jobId,
        tool,
        files,
        options,
        runtime: 'cloud',
        onProgress: (ev) => {
          setJobStatus(ev.status);
          setStageLabel(ev.stageLabel);
          setProgressPercent(ev.percent);
          updateActiveJob(jobId, {
            phase: ev.status,
            progressPercent: ev.percent,
            stageLabel: ev.stageLabel,
          });
        },
      });

      setJobStatus('completed');
      setStageLabel('Completed');
      setProgressPercent(100);
      setResult(payload);
      if (payload.textOutput) {
        setTranscriptDraft(payload.textOutput);
      }

      updateActiveJob(jobId, {
        phase: 'completed',
        progressPercent: 100,
        stageLabel: 'Completed',
      });
      await recordToolUsed(tool.id);
      await recordCompletedJob(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Audio processing failed.';
      const isCancelled = msg.toLowerCase().includes('cancel');
      setJobStatus(isCancelled ? 'cancelled' : 'failed');
      setStageLabel(isCancelled ? 'Cancelled' : 'Failed');
      setProcessingError(msg);
      updateActiveJob(jobId, {
        phase: isCancelled ? 'cancelled' : 'failed',
        progressPercent: null,
        stageLabel: isCancelled ? 'Cancelled' : 'Failed',
        errorMessage: isCancelled ? undefined : msg,
      });

      if (!isCancelled) {
        await recordFailedJob({
          toolId: tool.id,
          fileName: files[0]?.name || tool.name,
          sourceFormat: files[0]?.name.split('.').pop()?.toLowerCase() || 'audio',
          outputFormat,
          originalSizeBytes: validation.totalBytes,
          errorMessage: msg,
          durationMs: Date.now() - startedAt,
        });
      }
    } finally {
      setActiveJobId(null);
    }
  };

  const handleCancel = () => {
    if (activeJobId) {
      clientJobManager.cancel(activeJobId);
    }
  };

  const handleReset = () => {
    setFiles([]);
    setResult(null);
    setTranscriptDraft('');
    setInspectReport(null);
    setValidationError(null);
    setProcessingError(null);
    setJobStatus('idle');
    setProgressPercent(null);
  };

  const handleCopyTranscript = async () => {
    if (!transcriptDraft) return;
    try {
      await navigator.clipboard.writeText(transcriptDraft);
      setCopiedTranscript(true);
      window.setTimeout(() => setCopiedTranscript(false), 1800);
    } catch {
      // Clipboard blocked in non-HTTPS iframe
    }
  };

  const handleDownloadAllBatch = async () => {
    if (!result || result.artifacts.length === 0) return;
    setDownloadingBatch(true);
    try {
      await downloadBatchArtifacts(result.artifacts);
    } catch (err) {
      setProcessingError(err instanceof Error ? err.message : 'Batch ZIP export failed.');
    } finally {
      setDownloadingBatch(false);
    }
  };

  const isRunning = jobStatus === 'uploading' || jobStatus === 'processing';
  const isIntelligenceTool = tool.id === 'audio-transcribe' || tool.id === 'audio-subtitles';
  const trimStartNum = Number.parseFloat(trimStart) || 0;
  const trimDurationNum = Number.parseFloat(trimDuration) || 0;

  return (
    <div className="space-y-6">
      {/* Studio Header Card */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-medium">
              <span className="text-violet-600 dark:text-violet-400 font-semibold">Audio Studio</span>
              <span>·</span>
              <span>{tool.engineName}</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400">
                <Cloud className="w-3.5 h-3.5" />
                Cloud Stream Processing
              </span>
            </div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              {tool.name}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
              {tool.shortDescription}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigateTo('video', 'video-to-mp3')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-violet-500/50 transition-colors"
            >
              <Film className="w-3.5 h-3.5 text-violet-500" />
              <span>Extract Audio from Video</span>
            </button>
            <button
              type="button"
              onClick={() => void toggleFavorite(tool.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
                isFavorite
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-current' : ''}`} />
              <span>{isFavorite ? 'Favorited' : 'Favorite'}</span>
            </button>
          </div>
        </div>

        {/* Quick Conversion & Editing Recipe Presets */}
        <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800/80">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">
            Quick Audio Recipes
          </p>
          <div className="flex flex-wrap gap-1.5">
            {AUDIO_CONVERSION_RECIPES.map((recipe) => {
              const active =
                tool.id === recipe.toolId &&
                (recipe.toolId !== 'audio-convert' || outputFormat === recipe.targetFormat);
              return (
                <button
                  key={recipe.label}
                  type="button"
                  onClick={() => {
                    if (recipe.toolId !== tool.id) {
                      navigateTo('audio', recipe.toolId);
                    }
                    setOutputFormat(recipe.targetFormat);
                  }}
                  title={recipe.hint}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                    active
                      ? 'border-violet-500 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                      : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-violet-500/40'
                  }`}
                >
                  {recipe.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Capability warning if FFmpeg or Gemini unavailable */}
      {isIntelligenceTool && capabilities && !capabilities.gemini && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex items-start gap-3 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
          <div>
            <p className="font-semibold">GEMINI_API_KEY not detected on server</p>
            <p className="mt-0.5 opacity-90">
              Speech transcription and SRT subtitle generation use Gemini 3.5 Transcribe server-side. Configure GEMINI_API_KEY in runtime Secrets to execute AI intelligence jobs.
            </p>
          </div>
        </div>
      )}

      {/* Main Studio Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Audio Upload / Microphone / Live Waveform */}
        <div className="lg:col-span-7 space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {tool.id === 'audio-merge' ? 'Audio Tracks to Merge (In Order)' : 'Source Audio Track'}
              </h2>
              <button
                type="button"
                onClick={() => setShowRecorder((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-violet-500/50 transition-colors"
              >
                <Mic className="w-3.5 h-3.5 text-rose-500" />
                <span>{showRecorder ? 'Hide Microphone' : 'Record Audio'}</span>
              </button>
            </div>

            {showRecorder && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3.5">
                <MicrophoneRecorder
                  label="Capture Microphone Input"
                  onRecordingComplete={handleRecordingComplete}
                />
              </div>
            )}

            <UniversalDropzone
              files={files}
              onFilesChange={(next) => {
                setFiles(next);
                setResult(null);
              }}
              acceptedExtensions={tool.acceptedExtensions}
              multiple={tool.inputKind === 'multi-file'}
              maxFiles={tool.maxFiles || 20}
              maxSizeBytes={runtimeLimits.maxUploadSizeBytes}
              onValidationError={setValidationError}
            />

            {/* Primary Track Live Waveform & FFprobe Stream Telemetry */}
            {primaryAudioUrl && files[0] && (
              <div className="space-y-3 pt-1">
                <AudioWaveformPlayer
                  src={primaryAudioUrl}
                  title={files[0].name}
                  subtitle={
                    inspectReport
                      ? `${inspectReport.codec.toUpperCase()} · ${inspectReport.sampleRate} Hz · ${
                          inspectReport.channels === 1 ? 'Mono' : `${inspectReport.channels}ch Stereo`
                        }`
                      : inspectLoading
                        ? 'Probing audio stream...'
                        : formatBytes(files[0].size)
                  }
                  trimStartSec={tool.id === 'audio-trim' ? trimStartNum : undefined}
                  trimDurationSec={tool.id === 'audio-trim' ? trimDurationNum : undefined}
                />

                {inspectReport && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 bg-slate-50/70 dark:bg-slate-900/50">
                      <span className="text-slate-400 block text-[11px]">Duration</span>
                      <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                        {inspectReport.durationSec.toFixed(2)}s
                      </span>
                    </div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 bg-slate-50/70 dark:bg-slate-900/50">
                      <span className="text-slate-400 block text-[11px]">Codec / Rate</span>
                      <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                        {inspectReport.codec.toUpperCase()} · {(inspectReport.sampleRate / 1000).toFixed(1)}kHz
                      </span>
                    </div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 bg-slate-50/70 dark:bg-slate-900/50">
                      <span className="text-slate-400 block text-[11px]">Bitrate</span>
                      <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                        {inspectReport.bitrateKbps ? `${inspectReport.bitrateKbps} kbps` : 'Lossless / VBR'}
                      </span>
                    </div>
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 bg-slate-50/70 dark:bg-slate-900/50">
                      <span className="text-slate-400 block text-[11px]">Mean / Peak</span>
                      <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                        {inspectReport.meanVolumeDb !== null ? `${inspectReport.meanVolumeDb} dB` : '—'} /{' '}
                        {inspectReport.maxVolumeDb !== null ? `${inspectReport.maxVolumeDb} dB` : '—'}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Contextual Audio Controls & Actions */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
              <SlidersHorizontal className="w-4 h-4 text-violet-500" />
              <span>Studio Controls</span>
            </div>

            {/* Output Format Selector */}
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-2">
                Output Format
              </label>
              <div className="flex flex-wrap gap-2">
                {tool.outputFormats.map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setOutputFormat(fmt)}
                    className={`px-3.5 py-2 rounded-lg text-xs font-mono uppercase font-semibold border transition-colors ${
                      outputFormat === fmt
                        ? 'border-violet-600 bg-violet-600 text-white'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-violet-500/50'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>

            {/* Trim Audio Controls */}
            {tool.id === 'audio-trim' && (
              <div className="space-y-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                      Start Time (s or HH:MM:SS)
                    </label>
                    <input
                      type="text"
                      value={trimStart}
                      onChange={(e) => setTrimStart(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-white"
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                      Duration (seconds)
                    </label>
                    <input
                      type="text"
                      value={trimDuration}
                      onChange={(e) => setTrimDuration(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-white"
                      placeholder="15"
                    />
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Scissors className="w-3.5 h-3.5 text-violet-500" />
                  <span>Shaded violet window on the waveform previews your exact cut bounds.</span>
                </p>
              </div>
            )}

            {/* Split Audio Controls */}
            {tool.id === 'audio-split' && (
              <div className="space-y-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setSplitMode('interval')}
                    className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
                      splitMode === 'interval'
                        ? 'border-violet-600 bg-violet-600/10 text-violet-700 dark:text-violet-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Fixed Intervals
                  </button>
                  <button
                    type="button"
                    onClick={() => setSplitMode('ranges')}
                    className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
                      splitMode === 'ranges'
                        ? 'border-violet-600 bg-violet-600/10 text-violet-700 dark:text-violet-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Custom Ranges
                  </button>
                </div>

                {splitMode === 'interval' ? (
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                      Segment Duration (seconds per clip)
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={600}
                      value={chunkSeconds}
                      onChange={(e) => setChunkSeconds(Math.max(2, Number(e.target.value) || 15))}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                      Time Ranges in Seconds (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={rangesSpec}
                      onChange={(e) => setRangesSpec(e.target.value)}
                      placeholder="0-10, 10-25, 30-45"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm font-mono text-slate-900 dark:text-white"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Audio Speed Controls */}
            {tool.id === 'audio-speed' && (
              <div className="space-y-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-600 dark:text-slate-300 font-medium">Playback Speed</span>
                  <span className="font-mono font-semibold text-violet-600 dark:text-violet-400">
                    {speedMultiplier.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2.5}
                  step={0.05}
                  value={speedMultiplier}
                  onChange={(e) => setSpeedMultiplier(Number(e.target.value))}
                  className="w-full accent-violet-600"
                />
                <div className="flex flex-wrap gap-1.5">
                  {[0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setSpeedMultiplier(val)}
                      className={`px-2.5 py-1 rounded-md text-xs font-mono border ${
                        Math.abs(speedMultiplier - val) < 0.01
                          ? 'border-violet-600 bg-violet-600 text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {val}x
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Volume & EBU R128 Loudness Controls */}
            {(tool.id === 'audio-volume' || tool.id === 'audio-merge') && (
              <div className="space-y-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                {tool.id === 'audio-volume' && (
                  <>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-600 dark:text-slate-300 font-medium">Gain Offset</span>
                      <span className="font-mono font-semibold text-violet-600 dark:text-violet-400">
                        {volumeDb >= 0 ? `+${volumeDb}` : volumeDb} dB
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-18}
                      max={18}
                      step={1}
                      value={volumeDb}
                      onChange={(e) => setVolumeDb(Number(e.target.value))}
                      className="w-full accent-violet-600"
                    />
                  </>
                )}
                <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={normalizeLoudness}
                    onChange={(e) => setNormalizeLoudness(e.target.checked)}
                    className="mt-0.5 rounded accent-violet-600"
                  />
                  <span>
                    Apply <strong>EBU R128 Loudness Normalization</strong> (-16 LUFS broadcast standard)
                  </span>
                </label>
              </div>
            )}

            {/* Spectral Noise Reduction Controls */}
            {tool.id === 'audio-noise-reduce' && (
              <div className="space-y-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1.5">
                    FFT Noise Reduction Intensity
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { label: 'Light (-20 dB)', val: -20 },
                      { label: 'Balanced (-25 dB)', val: -25 },
                      { label: 'Aggressive (-35 dB)', val: -35 },
                    ].map((preset) => (
                      <button
                        key={preset.val}
                        type="button"
                        onClick={() => setNoiseFloorDb(preset.val)}
                        className={`px-2.5 py-2 rounded-lg border text-xs font-medium transition-colors ${
                          noiseFloorDb === preset.val
                            ? 'border-violet-600 bg-violet-600/10 text-violet-700 dark:text-violet-300'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={highpassHz > 0}
                    onChange={(e) => setHighpassHz(e.target.checked ? 80 : 0)}
                    className="mt-0.5 rounded accent-violet-600"
                  />
                  <span>Enable 80 Hz high-pass filter to remove AC hum & low desk rumble</span>
                </label>
              </div>
            )}

            {/* Bitrate & Mono Controls for FFmpeg Encoding Tools */}
            {!isIntelligenceTool && !['wav', 'flac'].includes(outputFormat) && (
              <div className="space-y-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    Encoding Bitrate
                  </label>
                  <select
                    value={bitrate}
                    onChange={(e) => setBitrate(e.target.value)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-mono text-slate-900 dark:text-white"
                  >
                    <option value="32k">32 kbps (Compact Voice)</option>
                    <option value="64k">64 kbps (Spoken Podcast)</option>
                    <option value="96k">96 kbps (Balanced Mono/Stereo)</option>
                    <option value="128k">128 kbps (Standard Audio)</option>
                    <option value="192k">192 kbps (High Quality)</option>
                    <option value="320k">320 kbps (Studio Maximum)</option>
                  </select>
                </div>

                {tool.id !== 'audio-merge' && (
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mono}
                      onChange={(e) => setMono(e.target.checked)}
                      className="rounded accent-violet-600"
                    />
                    <span>Downmix to Single-Channel Mono (halves voice file size)</span>
                  </label>
                )}
              </div>
            )}

            {/* Audio Intelligence (Transcription & SRT/VTT Subtitles) Controls */}
            {isIntelligenceTool && (
              <div className="space-y-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                    Spoken Source Language
                  </label>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.value} value={l.value}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={translateToEnglish}
                    onChange={(e) => setTranslateToEnglish(e.target.checked)}
                    className="mt-0.5 rounded accent-violet-600"
                  />
                  <span>Translate transcript / subtitles into English while preserving timestamps</span>
                </label>
              </div>
            )}

            {/* Errors */}
            {(validationError || processingError) && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
                <span>{validationError || processingError}</span>
              </div>
            )}

            {/* Progress Bar */}
            {isRunning && (
              <div className="space-y-2 rounded-lg border border-violet-500/30 bg-violet-500/5 p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-2 font-medium text-violet-700 dark:text-violet-300">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {stageLabel}
                  </span>
                  {progressPercent !== null && (
                    <span className="font-mono text-violet-600 dark:text-violet-400">
                      {progressPercent}%
                    </span>
                  )}
                </div>
                <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full bg-gradient-to-r from-violet-600 to-blue-500 transition-all ${
                      progressPercent === null ? 'animate-pulse w-3/4' : ''
                    }`}
                    style={progressPercent !== null ? { width: `${progressPercent}%` } : undefined}
                  />
                </div>
              </div>
            )}

            {/* Execute / Cancel / Reset Buttons */}
            <div className="flex items-center gap-2.5 pt-1">
              {!isRunning ? (
                <button
                  type="button"
                  onClick={() => void handleProcess()}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-sm font-semibold shadow-sm transition-all"
                >
                  {isIntelligenceTool ? <Sparkles className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  <span>
                    {isIntelligenceTool ? `Run ${tool.name}` : `Export ${outputFormat.toUpperCase()}`}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleCancel}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300 text-sm font-semibold"
                >
                  <XCircle className="w-4 h-4" />
                  <span>Cancel Job</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleReset}
                disabled={isRunning}
                title="Reset studio workspace"
                className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Results & Output Comparison / Transcript Viewer */}
      {result && (
        <div className="rounded-xl border border-emerald-500/30 bg-white dark:bg-[#0F172A] p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Processing Complete ({result.artifacts.length} file
                  {result.artifacts.length === 1 ? '' : 's'})
                </h3>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  {formatBytes(result.originalSizeBytes)} → {formatBytes(result.outputSizeBytes)} ·{' '}
                  {formatDurationMs(result.durationMs)}
                </p>
              </div>
            </div>

            {result.artifacts.length > 1 && (
              <button
                type="button"
                disabled={downloadingBatch}
                onClick={() => void handleDownloadAllBatch()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors"
              >
                <Archive className="w-4 h-4" />
                <span>{downloadingBatch ? 'Packaging ZIP...' : 'Download All as ZIP'}</span>
              </button>
            )}
          </div>

          {/* Audio Output Comparison Player(s) */}
          {!isIntelligenceTool && result.artifacts.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {primaryAudioUrl && files[0] && (
                <AudioWaveformPlayer
                  src={primaryAudioUrl}
                  title={`Original: ${files[0].name}`}
                  subtitle={formatBytes(files[0].size)}
                />
              )}
              {result.artifacts[0]?.previewUrl && (
                <AudioWaveformPlayer
                  src={result.artifacts[0].previewUrl}
                  title={`Output: ${result.artifacts[0].fileName}`}
                  subtitle={formatBytes(result.artifacts[0].sizeBytes)}
                />
              )}
            </div>
          )}

          {/* Transcript / Subtitle Editable Viewer */}
          {isIntelligenceTool && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5 text-violet-500" />
                  <span>Generated {result.outputFormat.toUpperCase()} Output (Editable Preview)</span>
                </label>
                <button
                  type="button"
                  onClick={() => void handleCopyTranscript()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-violet-500/50"
                >
                  {copiedTranscript ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Text</span>
                    </>
                  )}
                </button>
              </div>
              <textarea
                rows={10}
                value={transcriptDraft}
                onChange={(e) => setTranscriptDraft(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 p-3.5 text-xs font-mono text-slate-800 dark:text-slate-200 leading-relaxed"
              />
            </div>
          )}

          {/* Artifact Download Rows */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800">
            {result.artifacts.map((art) => {
              const dlHref = art.downloadUrl
                ? `${art.downloadUrl}${art.downloadUrl.includes('?') ? '&' : '?'}autoDelete=${
                    preferences.autoDeleteAfterDownload ? 'true' : 'false'
                  }`
                : undefined;
              return (
                <div
                  key={art.fileId}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                      {art.fileName}
                    </p>
                    <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      {art.format.toUpperCase()} · {formatBytes(art.sizeBytes)}
                    </p>
                  </div>
                  {dlHref && (
                    <a
                      href={dlHref}
                      download={art.fileName}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
