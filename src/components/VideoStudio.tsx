import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  Cloud,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  Laptop,
  Loader2,
  Music,
  Play,
  RotateCcw,
  Sparkles,
  Star,
  Subtitles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import type { ExecutionPreference, ExecutionRuntime, JobStatus } from '../shared/engineContracts.ts';
import {
  clientJobManager,
  resolveExecutionRuntime,
  validateToolInputs,
} from '../services/jobManager.ts';
import type { ProcessingResultPayload, ToolDefinition } from '../shared/types.ts';
import { formatBytes, formatDurationMs } from '../utils/formatters.ts';
import { AudioWaveformPlayer } from './AudioWaveformPlayer.tsx';
import { UniversalDropzone } from './UniversalDropzone.tsx';

interface VideoStudioProps {
  tool: ToolDefinition;
}

interface VideoInspectionReport {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
  bitrateKbps: number | null;
}

interface AudioInspectionReport {
  durationSec: number;
  sampleRate: number;
  channels: number;
  codec: string;
  bitrateKbps: number | null;
}

interface QuickRecipe {
  label: string;
  toolId: string;
  targetFormat: string;
  hint: string;
  audioMode?: 'keep' | 'remove' | 'replace';
}

const VIDEO_QUICK_RECIPES: QuickRecipe[] = [
  { label: 'MP4 → MOV', toolId: 'video-convert', targetFormat: 'mov', hint: 'QuickTime master' },
  { label: 'MOV → MP4', toolId: 'video-convert', targetFormat: 'mp4', hint: 'Web H.264' },
  { label: 'MKV → MP4', toolId: 'video-convert', targetFormat: 'mp4', hint: 'Universal playback' },
  { label: 'AVI → MP4', toolId: 'video-convert', targetFormat: 'mp4', hint: 'Modern container' },
  { label: 'WebM → MP4', toolId: 'video-convert', targetFormat: 'mp4', hint: 'Cross-device' },
  { label: 'MP4 → GIF', toolId: 'video-to-gif', targetFormat: 'gif', hint: 'Palette loop' },
  { label: 'GIF → MP4', toolId: 'video-convert', targetFormat: 'mp4', hint: 'Compact H.264' },
  { label: 'Extract MP3', toolId: 'video-to-mp3', targetFormat: 'mp3', hint: 'Audio stream' },
  { label: 'Extract WAV', toolId: 'video-to-mp3', targetFormat: 'wav', hint: 'PCM master' },
  { label: 'Trim Video', toolId: 'video-trim', targetFormat: 'mp4', hint: 'Exact window' },
  { label: 'Merge Videos', toolId: 'video-merge', targetFormat: 'mp4', hint: 'Multi-clip join' },
  { label: 'Resize & Mute', toolId: 'video-edit', targetFormat: 'mp4', hint: 'WxH / FPS / Audio', audioMode: 'remove' },
  { label: 'Burn Subtitles', toolId: 'video-subtitles', targetFormat: 'mp4', hint: 'SRT / AI captions' },
  { label: 'Waveform Video', toolId: 'audio-video-waveform', targetFormat: 'mp4', hint: 'Audio-to-Video' },
  { label: 'Music Visualizer', toolId: 'audio-video-visualizer', targetFormat: 'mp4', hint: 'Bars / Spectrum' },
  { label: 'Image Slideshow', toolId: 'audio-video-slideshow', targetFormat: 'mp4', hint: 'Photos + Audio' },
  { label: 'Animated Audio', toolId: 'audio-video-animated', targetFormat: 'mp4', hint: 'Motion gradient' },
  { label: 'Podcast Video', toolId: 'audio-video-podcast', targetFormat: 'mp4', hint: 'Wave + Captions' },
];

const CAPTION_LANGUAGES = [
  { value: 'auto', label: 'Auto-detect language' },
  { value: 'English', label: 'English' },
  { value: 'Spanish', label: 'Spanish (Español)' },
  { value: 'French', label: 'French (Français)' },
  { value: 'German', label: 'German (Deutsch)' },
  { value: 'Portuguese', label: 'Portuguese (Português)' },
  { value: 'Italian', label: 'Italian (Italiano)' },
  { value: 'Japanese', label: 'Japanese (日本語)' },
  { value: 'Korean', label: 'Korean (한국어)' },
  { value: 'Hindi', label: 'Hindi (हिन्दी)' },
];

export function VideoStudio({ tool }: VideoStudioProps) {
  const {
    preferences,
    executionPreference,
    browserMaxFileMb,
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

  const isAudioToVideo = tool.id.startsWith('audio-video-');
  const isFavorite = preferences.favoriteToolIds.includes(tool.id);

  // Primary & Auxiliary files
  const [files, setFiles] = useState<File[]>([]);
  const [backgroundImage, setBackgroundImage] = useState<File | null>(null);
  const [slideImages, setSlideImages] = useState<File[]>([]);
  const [replacementAudio, setReplacementAudio] = useState<File | null>(null);
  const [subtitleFile, setSubtitleFile] = useState<File | null>(null);

  // Stream inspections
  const [videoReport, setVideoReport] = useState<VideoInspectionReport | null>(null);
  const [audioReport, setAudioReport] = useState<AudioInspectionReport | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  // Common Output & Runtime
  const [outputFormat, setOutputFormat] = useState<string>(tool.defaultOutputFormat);
  const [localExecPref, setLocalExecPref] = useState<ExecutionPreference>(executionPreference);
  const [crf, setCrf] = useState<number>(23);

  // Trim options
  const [startTime, setStartTime] = useState<string>('0');
  const [durationSec, setDurationSec] = useState<string>('10');

  // Resize / Resolution / FPS / Audio Track
  const [resolutionMode, setResolutionMode] = useState<'original' | '480p' | '720p' | '1080p' | '2160p' | 'custom'>('original');
  const [targetWidth, setTargetWidth] = useState<number>(1280);
  const [targetHeight, setTargetHeight] = useState<number>(720);
  const [fpsOption, setFpsOption] = useState<string>('original');
  const [audioMode, setAudioMode] = useState<'keep' | 'remove' | 'replace'>('keep');
  const [audioBitrate, setAudioBitrate] = useState<string>('192k');

  // GIF parameters
  const [gifFps, setGifFps] = useState<number>(12);
  const [gifWidth, setGifWidth] = useState<number>(480);

  // Subtitles & Podcast Captions
  const [captionMode, setCaptionMode] = useState<'upload' | 'paste' | 'ai'>('paste');
  const [subtitleText, setSubtitleText] = useState<string>(
    '1\n00:00:00,200 --> 00:00:03,500\nWelcome to FLUXORA Video Studio.\n',
  );
  const [subtitleFontSize, setSubtitleFontSize] = useState<number>(22);
  const [captionLanguage, setCaptionLanguage] = useState<string>('auto');

  // Audio-to-Video Studio options
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [avResolution, setAvResolution] = useState<'480p' | '720p' | '1080p'>('720p');
  const [waveformStyle, setWaveformStyle] = useState<'line' | 'p2p' | 'cline' | 'bars' | 'spectrum' | 'vectorscope'>(
    tool.id === 'audio-video-visualizer' ? 'bars' : 'cline',
  );
  const [accentColor, setAccentColor] = useState<string>('#7C3AED');
  const [backgroundColor, setBackgroundColor] = useState<string>('#0B1120');
  const [titleText, setTitleText] = useState<string>('');
  const [subtitleOverlayText, setSubtitleOverlayText] = useState<string>('');

  // Pending quick-recipe overrides
  const pendingRecipeRef = useRef<QuickRecipe | null>(null);

  // Execution State
  const [validationError, setValidationError] = useState<string | null>(null);
  const [processingError, setProcessingError] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus>('idle');
  const [stageLabel, setStageLabel] = useState<string>('Ready');
  const [progressPercent, setProgressPercent] = useState<number | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessingResultPayload | null>(null);
  const [copiedSrt, setCopiedSrt] = useState<boolean>(false);

  const bgInputRef = useRef<HTMLInputElement | null>(null);
  const slidesInputRef = useRef<HTMLInputElement | null>(null);
  const repAudioInputRef = useRef<HTMLInputElement | null>(null);
  const subFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const recipe = pendingRecipeRef.current;
    pendingRecipeRef.current = null;

    setOutputFormat(recipe?.targetFormat || tool.defaultOutputFormat);
    setLocalExecPref(executionPreference);
    setValidationError(null);
    setProcessingError(null);
    setJobStatus('idle');
    setStageLabel('Ready');
    setProgressPercent(null);
    setActiveJobId(null);
    setResult(null);
    setVideoReport(null);
    setAudioReport(null);

    setCrf(tool.id === 'video-compress' ? 28 : 23);
    setAudioMode(recipe?.audioMode || 'keep');
    setWaveformStyle(tool.id === 'audio-video-visualizer' ? 'bars' : 'cline');

    if (tool.id === 'video-subtitles' || tool.id === 'audio-video-podcast') {
      setCaptionMode('paste');
    }

    if (droppedFileSeed && droppedFileSeed.length > 0) {
      setFiles(droppedFileSeed);
      setDroppedFileSeed(null);
    } else {
      // Preserve files when jumping across video tools if compatible, otherwise reset
      setFiles([]);
      setSlideImages([]);
      setBackgroundImage(null);
      setReplacementAudio(null);
      setSubtitleFile(null);
    }
  }, [tool.id, tool.defaultOutputFormat]);

  // Preview URLs
  const primaryMediaUrl = useMemo(() => {
    if (!files[0]) return null;
    return URL.createObjectURL(files[0]);
  }, [files]);

  const bgPreviewUrl = useMemo(() => {
    if (!backgroundImage) return null;
    return URL.createObjectURL(backgroundImage);
  }, [backgroundImage]);

  const slidePreviewUrls = useMemo(() => {
    return slideImages.map((f) => URL.createObjectURL(f));
  }, [slideImages]);

  useEffect(() => {
    return () => {
      if (primaryMediaUrl) URL.revokeObjectURL(primaryMediaUrl);
    };
  }, [primaryMediaUrl]);

  useEffect(() => {
    return () => {
      if (bgPreviewUrl) URL.revokeObjectURL(bgPreviewUrl);
    };
  }, [bgPreviewUrl]);

  useEffect(() => {
    return () => {
      for (const u of slidePreviewUrls) URL.revokeObjectURL(u);
    };
  }, [slidePreviewUrls]);

  // Real FFprobe inspection of primary upload
  useEffect(() => {
    const primary = files[0];
    if (!primary || primary.size === 0) {
      setVideoReport(null);
      setAudioReport(null);
      return;
    }

    let cancelled = false;
    setInspectLoading(true);
    const form = new FormData();
    form.append('file', primary);

    const endpoint = isAudioToVideo ? '/api/audio/inspect' : '/api/video/inspect';
    fetch(endpoint, { method: 'POST', body: form })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.report) return;
        if (isAudioToVideo) {
          setAudioReport(data.report as AudioInspectionReport);
          setVideoReport(null);
        } else {
          setVideoReport(data.report as VideoInspectionReport);
          setAudioReport(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setVideoReport(null);
          setAudioReport(null);
        }
      })
      .finally(() => {
        if (!cancelled) setInspectLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [files, isAudioToVideo]);

  const routing = useMemo(() => {
    return resolveExecutionRuntime({
      tool,
      files,
      outputFormat,
      preference: localExecPref,
      browserMaxMb: browserMaxFileMb,
    });
  }, [tool, files, outputFormat, localExecPref, browserMaxFileMb]);

  const applyQuickRecipe = (recipe: QuickRecipe) => {
    if (recipe.toolId === tool.id) {
      setOutputFormat(recipe.targetFormat);
      if (recipe.audioMode) setAudioMode(recipe.audioMode);
      setResult(null);
      setProcessingError(null);
      setValidationError(null);
    } else {
      pendingRecipeRef.current = recipe;
      navigateTo('video', recipe.toolId);
    }
  };

  const handleSelectRuntimePreference = (pref: ExecutionPreference) => {
    setLocalExecPref(pref);
    if (pref === 'browser' && tool.supportsBrowserExecution && tool.browserOutputFormats?.length) {
      setOutputFormat(tool.browserOutputFormats[0]);
    }
  };

  const handleSlidesSelected = (fileList: FileList | null) => {
    if (!fileList) return;
    const incoming = Array.from(fileList).filter((f) => f.size > 0);
    setSlideImages((prev) => [...prev, ...incoming].slice(0, 20));
    setValidationError(null);
  };

  const handleProcess = async () => {
    setValidationError(null);
    setProcessingError(null);
    setResult(null);

    const validation = validateToolInputs(tool, files, '', runtimeLimits.maxUploadSizeBytes);
    if (!validation.valid) {
      setValidationError(validation.error || 'Please upload valid media before starting.');
      return;
    }

    if (tool.id === 'video-edit' && audioMode === 'replace' && !replacementAudio) {
      setValidationError('Upload a replacement audio track (MP3, WAV, M4A, or AAC).');
      return;
    }

    if (tool.id === 'video-subtitles') {
      if (captionMode === 'upload' && !subtitleFile) {
        setValidationError('Upload a .srt or .vtt subtitle file, or switch to Paste / AI Auto-Captions.');
        return;
      }
      if (captionMode === 'paste' && !subtitleText.trim()) {
        setValidationError('Paste SRT or WebVTT caption cues, or enable AI Auto-Captions.');
        return;
      }
    }

    if (tool.id === 'audio-video-slideshow' && slideImages.length === 0 && !backgroundImage) {
      setValidationError('Add at least 1 slide photo for the Audio Image Slideshow.');
      return;
    }

    const extraFiles: Record<string, File | File[]> = {};
    if (backgroundImage) extraFiles.background = backgroundImage;
    if (replacementAudio && audioMode === 'replace') extraFiles.replacementAudio = replacementAudio;
    if (subtitleFile && captionMode === 'upload') extraFiles.subtitleFile = subtitleFile;
    if (slideImages.length > 0 && tool.id === 'audio-video-slideshow') {
      extraFiles.slides = slideImages;
    }

    // Build FFmpeg / Browser Video options
    const options: Record<string, unknown> = {
      outputFormat,
      retentionMinutes: preferences.retentionMinutes,
      crf,
    };

    if (tool.id === 'video-trim') {
      options.startTime = startTime.trim() || '0';
      options.durationSec = durationSec.trim() || '10';
    }

    if (tool.id === 'video-merge') {
      if (resolutionMode === '480p' || resolutionMode === '720p' || resolutionMode === '1080p') {
        options.resolution = resolutionMode;
      }
      if (fpsOption !== 'original') options.fps = Number(fpsOption);
    }

    if (tool.id === 'video-edit' || tool.id === 'video-convert' || tool.id === 'video-compress') {
      if (resolutionMode === 'custom') {
        options.targetWidth = targetWidth;
        options.targetHeight = targetHeight;
      } else if (resolutionMode !== 'original') {
        options.maxHeight = Number(resolutionMode.replace('p', ''));
      }
      if (fpsOption !== 'original') options.fps = Number(fpsOption);
      if (tool.id === 'video-edit') {
        options.audioMode = audioMode;
      }
    }

    if (tool.id === 'video-to-gif' || outputFormat === 'gif') {
      options.fps = gifFps;
      options.targetWidth = gifWidth;
    }

    if (tool.id === 'video-to-mp3') {
      options.bitrate = audioBitrate;
    }

    if (tool.id === 'video-subtitles') {
      if (captionMode === 'paste') options.subtitleText = subtitleText;
      if (captionMode === 'ai') {
        options.autoGenerateCaptions = true;
        options.language = captionLanguage;
      }
      options.fontSize = subtitleFontSize;
    }

    if (isAudioToVideo) {
      options.aspectRatio = aspectRatio;
      options.resolution = avResolution;
      options.waveformStyle = waveformStyle;
      options.accentColor = accentColor;
      options.backgroundColor = backgroundColor;
      options.titleText = titleText;
      options.subtitleText = subtitleOverlayText;

      if (tool.id === 'audio-video-podcast') {
        if (captionMode === 'paste' && subtitleText.trim()) {
          options.captionText = subtitleText;
        } else if (captionMode === 'ai') {
          options.autoGenerateCaptions = true;
          options.language = captionLanguage;
        }
      }
    }

    const activeRuntime: ExecutionRuntime = routing.runtime;
    const jobId = clientJobManager.createJobId();
    setActiveJobId(jobId);
    setJobStatus(activeRuntime === 'browser' ? 'processing' : 'uploading');
    setStageLabel(
      activeRuntime === 'browser'
        ? 'Initializing Browser Canvas WebM renderer'
        : 'Uploading media to Cloud FFmpeg Video Engine',
    );
    setProgressPercent(0);

    addActiveJob({
      id: jobId,
      toolId: tool.id,
      toolName: tool.name,
      fileName: files[0]?.name || tool.name,
      runtime: activeRuntime,
      phase: activeRuntime === 'browser' ? 'processing' : 'uploading',
      progressPercent: 0,
      stageLabel: activeRuntime === 'browser' ? 'Browser rendering' : 'Uploading',
      startedAtMs: Date.now(),
    });

    const startedAt = Date.now();
    try {
      const payload = await clientJobManager.execute({
        jobId,
        tool,
        files,
        extraFiles,
        options,
        runtime: activeRuntime,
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

      updateActiveJob(jobId, {
        phase: 'completed',
        progressPercent: 100,
        stageLabel: 'Completed',
      });
      await recordToolUsed(tool.id);
      await recordCompletedJob(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Video processing failed.';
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
          sourceFormat: files[0]?.name.split('.').pop()?.toLowerCase() || 'video',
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
    setBackgroundImage(null);
    setSlideImages([]);
    setReplacementAudio(null);
    setSubtitleFile(null);
    setVideoReport(null);
    setAudioReport(null);
    setResult(null);
    setValidationError(null);
    setProcessingError(null);
    setJobStatus('idle');
    setProgressPercent(null);
  };

  const handleCopySrt = async (txt: string) => {
    try {
      await navigator.clipboard.writeText(txt);
      setCopiedSrt(true);
      window.setTimeout(() => setCopiedSrt(false), 1800);
    } catch {
      // Clipboard blocked in non-HTTPS iframe
    }
  };

  const isRunning = jobStatus === 'uploading' || jobStatus === 'processing';
  const primaryExt = files[0]?.name.split('.').pop()?.toLowerCase() || '';
  const isPrimaryGif = primaryExt === 'gif';
  const resultArt = result?.artifacts[0];
  const isResultVideo =
    resultArt && ['mp4', 'mov', 'webm', 'mkv', 'avi'].includes(resultArt.format.toLowerCase());
  const isResultAudio =
    resultArt && ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'].includes(resultArt.format.toLowerCase());
  const isResultGif = resultArt?.format.toLowerCase() === 'gif';

  return (
    <div className="space-y-6">
      {/* Studio Header Card */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-medium text-violet-600 dark:text-violet-400">Video Studio</span>
              <span>·</span>
              <span className="font-mono">{tool.engineName}</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1 font-mono text-emerald-600 dark:text-emerald-400">
                {routing.runtime === 'browser' ? (
                  <Laptop className="w-3.5 h-3.5" />
                ) : (
                  <Cloud className="w-3.5 h-3.5" />
                )}
                <span>
                  {capabilities?.ffmpeg || routing.runtime === 'browser'
                    ? routing.runtime === 'browser'
                      ? 'Browser WebM Active'
                      : 'FFmpeg Ready'
                    : 'FFmpeg Unavailable'}
                </span>
              </span>
            </div>
            <h3 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              {tool.name}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">{tool.shortDescription}</p>
          </div>

          <button
            type="button"
            onClick={() => void toggleFavorite(tool.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              isFavorite
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300'
                : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-current' : ''}`} />
            <span>{isFavorite ? 'Pinned' : 'Pin Tool'}</span>
          </button>
        </div>

        {/* Quick Recipes Bar */}
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80">
          <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400 mb-2">
            Quick Video & Audio-to-Video Recipes
          </p>
          <div className="flex flex-wrap gap-1.5">
            {VIDEO_QUICK_RECIPES.map((recipe) => {
              const isActive =
                recipe.toolId === tool.id &&
                recipe.targetFormat === outputFormat &&
                (!recipe.audioMode || recipe.audioMode === audioMode);
              return (
                <button
                  key={`${recipe.label}-${recipe.toolId}`}
                  type="button"
                  onClick={() => applyQuickRecipe(recipe)}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                    isActive
                      ? 'border-violet-600 bg-violet-600 text-white'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-700 dark:text-slate-300 hover:border-violet-500/50'
                  }`}
                >
                  <span>{recipe.label}</span>
                  <span
                    className={`text-[10px] ${
                      isActive ? 'text-violet-100' : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {recipe.hint}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Upload, Preview Stage & Auxiliary Assets */}
        <div className="lg:col-span-7 space-y-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                {isAudioToVideo
                  ? '1. Upload Source Audio Track'
                  : tool.inputKind === 'multi-file'
                    ? '1. Upload Video Clips (Ordered)'
                    : '1. Upload Source Video or GIF'}
              </span>
              {files.length > 0 && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              )}
            </div>

            <UniversalDropzone
              files={files}
              onFilesChange={(next) => {
                setFiles(next);
                setResult(null);
                setProcessingError(null);
              }}
              acceptedExtensions={tool.acceptedExtensions}
              multiple={tool.inputKind === 'multi-file'}
              maxFiles={tool.maxFiles || 1}
              maxSizeBytes={runtimeLimits.maxUploadSizeBytes}
              onValidationError={setValidationError}
            />

            {/* Stream Probe Readout */}
            {files[0] && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 px-3.5 py-2.5 text-xs flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {inspectLoading ? (
                  <span className="inline-flex items-center gap-1.5 text-slate-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Inspecting stream with FFprobe...
                  </span>
                ) : videoReport ? (
                  <>
                    <Film className="w-3.5 h-3.5 text-violet-500 shrink-0" />
                    <span>
                      {videoReport.width}×{videoReport.height}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span>{videoReport.fps} fps</span>
                    <span className="text-slate-400">·</span>
                    <span>{videoReport.videoCodec.toUpperCase()}</span>
                    <span className="text-slate-400">·</span>
                    <span>
                      {videoReport.hasAudio
                        ? `Audio: ${videoReport.audioCodec?.toUpperCase() || 'YES'}`
                        : 'Silent (No Audio)'}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span>{videoReport.durationSec}s</span>
                    {videoReport.bitrateKbps && (
                      <>
                        <span className="text-slate-400">·</span>
                        <span>{videoReport.bitrateKbps} kbps</span>
                      </>
                    )}
                  </>
                ) : audioReport ? (
                  <>
                    <Music className="w-3.5 h-3.5 text-violet-500 shrink-0" />
                    <span>{audioReport.durationSec}s</span>
                    <span className="text-slate-400">·</span>
                    <span>{audioReport.sampleRate} Hz</span>
                    <span className="text-slate-400">·</span>
                    <span>{audioReport.channels === 1 ? 'Mono' : `${audioReport.channels}ch`}</span>
                    <span className="text-slate-400">·</span>
                    <span>{audioReport.codec.toUpperCase()}</span>
                    {audioReport.bitrateKbps && (
                      <>
                        <span className="text-slate-400">·</span>
                        <span>{audioReport.bitrateKbps} kbps</span>
                      </>
                    )}
                  </>
                ) : null}
              </div>
            )}

            {/* Primary Media Player */}
            {primaryMediaUrl && (
              <div className="space-y-2">
                {isAudioToVideo ? (
                  <AudioWaveformPlayer
                    src={primaryMediaUrl}
                    title={files[0].name}
                    subtitle={formatBytes(files[0].size)}
                  />
                ) : isPrimaryGif ? (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 p-3 flex justify-center">
                    <img
                      src={primaryMediaUrl}
                      alt={files[0].name}
                      className="max-h-72 rounded-lg object-contain"
                    />
                  </div>
                ) : (
                  <video
                    controls
                    src={primaryMediaUrl}
                    className="w-full max-h-80 rounded-xl bg-black border border-slate-200 dark:border-slate-800"
                  />
                )}
              </div>
            )}
          </div>

          {/* Live Aspect-Ratio Stage Preview for Audio-to-Video */}
          {isAudioToVideo && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Frame Composition Preview
                </span>
                <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {aspectRatio} · {avResolution} ·{' '}
                  {routing.runtime === 'browser' ? 'WEBM (Browser)' : outputFormat.toUpperCase()}
                </span>
              </div>

              <div className="flex justify-center bg-slate-100 dark:bg-slate-950/60 rounded-xl p-4 border border-slate-200 dark:border-slate-800/80">
                <div
                  className="relative overflow-hidden rounded-lg border border-slate-700/60 flex flex-col items-center justify-between p-4 text-center shadow-sm"
                  style={{
                    backgroundColor,
                    aspectRatio: aspectRatio === '16:9' ? '16 / 9' : aspectRatio === '9:16' ? '9 / 16' : '1 / 1',
                    width: aspectRatio === '9:16' ? '190px' : aspectRatio === '1:1' ? '260px' : '100%',
                    maxWidth: aspectRatio === '16:9' ? '460px' : undefined,
                    backgroundImage:
                      tool.id === 'audio-video-slideshow' && slidePreviewUrls[0]
                        ? `url(${slidePreviewUrls[0]})`
                        : bgPreviewUrl
                          ? `url(${bgPreviewUrl})`
                          : tool.id === 'audio-video-animated'
                            ? 'linear-gradient(135deg, #1E1B4B 0%, #0F172A 55%, #312E81 100%)'
                            : undefined,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                  }}
                >
                  <div className="space-y-1 z-10 w-full px-2 pt-1">
                    {titleText.trim() && (
                      <p className="font-display font-bold text-white text-sm sm:text-base drop-shadow-sm truncate">
                        {titleText}
                      </p>
                    )}
                    {subtitleOverlayText.trim() && (
                      <p
                        className="text-xs font-medium drop-shadow-sm truncate"
                        style={{ color: accentColor }}
                      >
                        {subtitleOverlayText}
                      </p>
                    )}
                  </div>

                  {/* Visual Waveform / Spectrum / Slideshow motif */}
                  {tool.id !== 'audio-video-slideshow' && (
                    <div className="z-10 w-5/6 flex items-end justify-center gap-1 h-14 pb-1">
                      {Array.from({ length: 24 }).map((_, i) => {
                        const hPct =
                          waveformStyle === 'line'
                            ? 28 + Math.sin(i * 0.7) * 18
                            : 24 + ((i * 19 + 7) % 68);
                        return (
                          <span
                            key={i}
                            className="flex-1 rounded-sm opacity-90"
                            style={{
                              height: `${hPct}%`,
                              backgroundColor: accentColor,
                            }}
                          />
                        );
                      })}
                    </div>
                  )}

                  {(tool.id === 'audio-video-podcast' || tool.id === 'video-subtitles') && (
                    <div className="z-10 px-2 py-0.5 rounded bg-black/65 text-[10px] font-medium text-white max-w-full truncate">
                      {captionMode === 'ai'
                        ? 'AI Auto-Generated Subtitles'
                        : subtitleFile?.name ||
                          subtitleText
                            .split('\n')
                            .find((l) => l.trim() && !/^\d+$/.test(l.trim()) && !l.includes('-->')) ||
                          'Caption track'}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Slideshow Photo Uploader & Reorderer */}
          {tool.id === 'audio-video-slideshow' && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    2. Slideshow Photos ({slideImages.length}/20)
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Each photo receives equal screen time across the audio duration.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => slidesInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-lg border border-violet-500/40 bg-violet-600/10 text-xs font-medium text-violet-600 dark:text-violet-300 hover:bg-violet-600/20 whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>Add Photos</span>
                </button>
                <input
                  ref={slidesInputRef}
                  type="file"
                  multiple
                  accept=".png,.jpg,.jpeg,.webp"
                  className="hidden"
                  onChange={(e) => {
                    handleSlidesSelected(e.target.files);
                    e.target.value = '';
                  }}
                />
              </div>

              {slideImages.length > 0 && (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800">
                  {slideImages.map((img, idx) => (
                    <div key={`${img.name}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={slidePreviewUrls[idx]}
                          alt={img.name}
                          className="w-10 h-10 rounded object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            Slide {idx + 1}: {img.name}
                          </p>
                          <p className="text-[11px] font-mono text-slate-500">{formatBytes(img.size)}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => {
                            const next = [...slideImages];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            setSlideImages(next);
                          }}
                          className="p-1 rounded text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === slideImages.length - 1}
                          onClick={() => {
                            const next = [...slideImages];
                            [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                            setSlideImages(next);
                          }}
                          className="p-1 rounded text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setSlideImages(slideImages.filter((_, i) => i !== idx))}
                          className="p-1 rounded text-slate-400 hover:text-red-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Subtitle / Caption Input Panel for video-subtitles & audio-video-podcast */}
          {(tool.id === 'video-subtitles' || tool.id === 'audio-video-podcast') && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Subtitles className="w-4 h-4 text-violet-500" />
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Subtitles & Captions Source
                  </h4>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'paste', label: 'Paste SRT/VTT' },
                      { id: 'upload', label: 'Upload .SRT/.VTT' },
                      { id: 'ai', label: 'AI Auto-Captions' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setCaptionMode(m.id)}
                      className={`px-2.5 py-1 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
                        captionMode === m.id
                          ? 'border-violet-600 bg-violet-600 text-white'
                          : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {captionMode === 'upload' && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-3">
                  <div className="text-xs text-slate-600 dark:text-slate-300 truncate">
                    {subtitleFile ? (
                      <span className="font-medium">
                        {subtitleFile.name} ({formatBytes(subtitleFile.size)})
                      </span>
                    ) : (
                      'Select a .srt or .vtt subtitle track'
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => subFileInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-medium whitespace-nowrap"
                    >
                      Choose File
                    </button>
                    {subtitleFile && (
                      <button
                        type="button"
                        onClick={() => setSubtitleFile(null)}
                        className="text-xs text-slate-400 hover:text-red-500"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <input
                    ref={subFileInputRef}
                    type="file"
                    accept=".srt,.vtt"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      setSubtitleFile(f);
                      e.target.value = '';
                    }}
                  />
                </div>
              )}

              {captionMode === 'paste' && (
                <textarea
                  rows={4}
                  value={subtitleText}
                  onChange={(e) => setSubtitleText(e.target.value)}
                  placeholder={'1\n00:00:00,000 --> 00:00:03,000\nYour caption text here.'}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-violet-500"
                />
              )}

              {captionMode === 'ai' && (
                <div className="space-y-3 rounded-lg border border-violet-500/30 bg-violet-500/5 p-3.5">
                  <div className="flex items-center gap-2 text-xs font-medium text-violet-700 dark:text-violet-300">
                    <Sparkles className="w-4 h-4 shrink-0" />
                    <span>Gemini 3.5 Transcribe generates timed SRT captions automatically before burning into video frames.</span>
                  </div>
                  <label className="block space-y-1">
                    <span className="text-xs text-slate-600 dark:text-slate-300">Spoken Language</span>
                    <select
                      value={captionLanguage}
                      onChange={(e) => setCaptionLanguage(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                    >
                      {CAPTION_LANGUAGES.map((l) => (
                        <option key={l.value} value={l.value}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}

              {tool.id === 'video-subtitles' && (
                <div className="flex items-center justify-between gap-4 text-xs">
                  <span className="text-slate-600 dark:text-slate-300">
                    Subtitle Font Size ({subtitleFontSize}px)
                  </span>
                  <input
                    type="range"
                    min={14}
                    max={40}
                    value={subtitleFontSize}
                    onChange={(e) => setSubtitleFontSize(Number(e.target.value))}
                    className="w-44 accent-violet-600"
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Configuration, Execution & Export */}
        <div className="lg:col-span-5 space-y-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
              Processing Settings
            </h4>

            {/* Hybrid Runtime Selector when tool supports Browser Canvas */}
            {tool.supportsBrowserExecution && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Execution Runtime (Hybrid)
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'auto', label: 'Auto (Cloud)' },
                      { id: 'browser', label: 'Browser WebM' },
                      { id: 'cloud', label: 'Cloud FFmpeg' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleSelectRuntimePreference(opt.id)}
                      className={`px-2.5 py-2 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
                        localExecPref === opt.id
                          ? 'border-violet-600 bg-violet-600 text-white'
                          : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-violet-500/40'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{routing.reason}</p>
              </div>
            )}

            {/* Output Format Selector */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Output Format
              </label>
              <div className="flex flex-wrap gap-1.5">
                {tool.outputFormats.map((fmt) => {
                  const disabledByBrowser =
                    localExecPref === 'browser' &&
                    tool.browserOutputFormats &&
                    !tool.browserOutputFormats.includes(fmt);
                  return (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => {
                        setOutputFormat(fmt);
                        if (disabledByBrowser) setLocalExecPref('cloud');
                      }}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-mono uppercase transition-colors whitespace-nowrap ${
                        outputFormat === fmt
                          ? 'border-violet-600 bg-violet-600 text-white'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-violet-500/40'
                      }`}
                    >
                      .{fmt}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Trim Video Parameters */}
            {tool.id === 'video-trim' && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <label className="space-y-1">
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    Start Time (sec or HH:MM:SS)
                  </span>
                  <input
                    type="text"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    placeholder="0"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    Clip Duration (seconds)
                  </span>
                  <input
                    type="text"
                    value={durationSec}
                    onChange={(e) => setDurationSec(e.target.value)}
                    placeholder="10"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                  />
                </label>
              </div>
            )}

            {/* Audio Extraction Bitrate */}
            {tool.id === 'video-to-mp3' && outputFormat !== 'wav' && outputFormat !== 'flac' && (
              <label className="block space-y-1">
                <span className="text-xs text-slate-600 dark:text-slate-300">Audio Bitrate</span>
                <select
                  value={audioBitrate}
                  onChange={(e) => setAudioBitrate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                >
                  <option value="128k">128 kbps (Compact)</option>
                  <option value="192k">192 kbps (Standard)</option>
                  <option value="256k">256 kbps (High)</option>
                  <option value="320k">320 kbps (Studio)</option>
                </select>
              </label>
            )}

            {/* Resolution & Frame Rate Controls */}
            {(tool.id === 'video-convert' ||
              tool.id === 'video-edit' ||
              tool.id === 'video-merge' ||
              tool.id === 'video-compress') &&
              outputFormat !== 'gif' && (
                <div className="space-y-3 pt-1">
                  <div className="grid grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="text-xs text-slate-600 dark:text-slate-300">Resolution</span>
                      <select
                        value={resolutionMode}
                        onChange={(e) =>
                          setResolutionMode(e.target.value as typeof resolutionMode)
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                      >
                        <option value="original">Keep Original</option>
                        <option value="480p">480p (SD)</option>
                        <option value="720p">720p (HD)</option>
                        <option value="1080p">1080p (Full HD)</option>
                        {tool.id !== 'video-merge' && <option value="2160p">4K (2160p)</option>}
                        {tool.id === 'video-edit' && <option value="custom">Custom W×H</option>}
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-xs text-slate-600 dark:text-slate-300">Frame Rate</span>
                      <select
                        value={fpsOption}
                        onChange={(e) => setFpsOption(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                      >
                        <option value="original">Keep Original FPS</option>
                        <option value="24">24 fps (Cinema)</option>
                        <option value="30">30 fps (Standard)</option>
                        <option value="60">60 fps (Smooth)</option>
                      </select>
                    </label>
                  </div>

                  {resolutionMode === 'custom' && tool.id === 'video-edit' && (
                    <div className="grid grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="text-xs text-slate-600 dark:text-slate-300">Width (px)</span>
                        <input
                          type="number"
                          min={120}
                          max={3840}
                          step={2}
                          value={targetWidth}
                          onChange={(e) => setTargetWidth(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-xs text-slate-600 dark:text-slate-300">Height (px)</span>
                        <input
                          type="number"
                          min={120}
                          max={3840}
                          step={2}
                          value={targetHeight}
                          onChange={(e) => setTargetHeight(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs font-mono"
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}

            {/* Video Edit Audio Track Replace/Remove */}
            {tool.id === 'video-edit' && (
              <div className="space-y-2.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Audio Track Action
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'keep', label: 'Keep Audio' },
                      { id: 'remove', label: 'Mute / Strip' },
                      { id: 'replace', label: 'Replace Track' },
                    ] as const
                  ).map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setAudioMode(mode.id)}
                      className={`px-2 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
                        audioMode === mode.id
                          ? 'border-violet-600 bg-violet-600 text-white'
                          : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>

                {audioMode === 'replace' && (
                  <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-3 flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-600 dark:text-slate-300 truncate">
                      {replacementAudio
                        ? `${replacementAudio.name} (${formatBytes(replacementAudio.size)})`
                        : 'Upload replacement audio (.mp3, .wav, .m4a)'}
                    </span>
                    <button
                      type="button"
                      onClick={() => repAudioInputRef.current?.click()}
                      className="px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-medium whitespace-nowrap shrink-0"
                    >
                      Select Audio
                    </button>
                    <input
                      ref={repAudioInputRef}
                      type="file"
                      accept=".mp3,.wav,.m4a,.aac,.flac,.ogg"
                      className="hidden"
                      onChange={(e) => {
                        setReplacementAudio(e.target.files?.[0] || null);
                        e.target.value = '';
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {/* GIF Palette Parameters */}
            {(tool.id === 'video-to-gif' || outputFormat === 'gif') && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <label className="space-y-1">
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    GIF Frame Rate ({gifFps} fps)
                  </span>
                  <input
                    type="range"
                    min={6}
                    max={24}
                    value={gifFps}
                    onChange={(e) => setGifFps(Number(e.target.value))}
                    className="w-full accent-violet-600"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-slate-600 dark:text-slate-300">Max Width (px)</span>
                  <select
                    value={gifWidth}
                    onChange={(e) => setGifWidth(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-1.5 text-xs font-mono"
                  >
                    <option value={320}>320 px (Small)</option>
                    <option value={480}>480 px (Balanced)</option>
                    <option value={640}>640 px (Crisp)</option>
                    <option value={720}>720 px (HD)</option>
                  </select>
                </label>
              </div>
            )}

            {/* Video Compression CRF Slider */}
            {tool.id === 'video-compress' && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-600 dark:text-slate-300">
                    CRF Compression Level ({crf})
                  </span>
                  <span className="font-mono text-slate-500">
                    {crf <= 21 ? 'Near-Lossless' : crf <= 27 ? 'Balanced' : 'Compact File'}
                  </span>
                </div>
                <input
                  type="range"
                  min={18}
                  max={34}
                  value={crf}
                  onChange={(e) => setCrf(Number(e.target.value))}
                  className="w-full accent-violet-600"
                />
              </div>
            )}

            {/* Audio-to-Video Generator Controls */}
            {isAudioToVideo && (
              <div className="space-y-3.5 pt-1">
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-xs text-slate-600 dark:text-slate-300">Aspect Ratio</span>
                    <div className="grid grid-cols-3 gap-1">
                      {(['16:9', '9:16', '1:1'] as const).map((ar) => (
                        <button
                          key={ar}
                          type="button"
                          onClick={() => setAspectRatio(ar)}
                          className={`py-1.5 rounded-lg border text-xs font-mono transition-colors ${
                            aspectRatio === ar
                              ? 'border-violet-600 bg-violet-600 text-white'
                              : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {ar}
                        </button>
                      ))}
                    </div>
                  </label>

                  <label className="space-y-1">
                    <span className="text-xs text-slate-600 dark:text-slate-300">Resolution</span>
                    <select
                      value={avResolution}
                      onChange={(e) => setAvResolution(e.target.value as '480p' | '720p' | '1080p')}
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-1.5 text-xs font-mono"
                    >
                      <option value="480p">480p (Fast)</option>
                      <option value="720p">720p (HD)</option>
                      <option value="1080p">1080p (Full HD)</option>
                    </select>
                  </label>
                </div>

                {tool.id !== 'audio-video-slideshow' && (
                  <div className="space-y-1">
                    <span className="text-xs text-slate-600 dark:text-slate-300">
                      {tool.id === 'audio-video-visualizer' ? 'Visualizer Mode' : 'Waveform Style'}
                    </span>
                    <select
                      value={waveformStyle}
                      onChange={(e) =>
                        setWaveformStyle(e.target.value as typeof waveformStyle)
                      }
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs"
                    >
                      {tool.id === 'audio-video-visualizer' ? (
                        <>
                          <option value="bars">Reactive Frequency Bars (Logarithmic)</option>
                          <option value="spectrum">Spectral Heatmap Waterfall</option>
                          <option value="vectorscope">Stereo Lissajous Vectorscope</option>
                        </>
                      ) : (
                        <>
                          <option value="cline">Centered Mirrored Waveform</option>
                          <option value="line">Classic Oscilloscope Line</option>
                          <option value="p2p">Peak-to-Peak Point Wave</option>
                        </>
                      )}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-xs text-slate-600 dark:text-slate-300">Title Overlay</span>
                    <input
                      type="text"
                      value={titleText}
                      onChange={(e) => setTitleText(e.target.value)}
                      placeholder="Optional title text"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-1.5 text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs text-slate-600 dark:text-slate-300">
                      Subtitle / Artist
                    </span>
                    <input
                      type="text"
                      value={subtitleOverlayText}
                      onChange={(e) => setSubtitleOverlayText(e.target.value)}
                      placeholder="Optional subtitle"
                      className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-1.5 text-xs"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs">
                    <span className="text-slate-600 dark:text-slate-300">Accent Color</span>
                    <input
                      type="color"
                      value={accentColor}
                      onChange={(e) => setAccentColor(e.target.value)}
                      className="w-7 h-6 rounded cursor-pointer bg-transparent border-0"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs">
                    <span className="text-slate-600 dark:text-slate-300">Canvas Backdrop</span>
                    <input
                      type="color"
                      value={backgroundColor}
                      onChange={(e) => setBackgroundColor(e.target.value)}
                      className="w-7 h-6 rounded cursor-pointer bg-transparent border-0"
                    />
                  </label>
                </div>

                {tool.id !== 'audio-video-slideshow' && (
                  <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-3 flex items-center justify-between gap-2">
                    <div className="text-xs text-slate-600 dark:text-slate-300 truncate">
                      {backgroundImage
                        ? `Backdrop: ${backgroundImage.name}`
                        : 'Optional Background Image (.png, .jpg, .webp)'}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => bgInputRef.current?.click()}
                        className="px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-medium whitespace-nowrap"
                      >
                        Upload Cover
                      </button>
                      {backgroundImage && (
                        <button
                          type="button"
                          onClick={() => setBackgroundImage(null)}
                          className="text-xs text-slate-400 hover:text-red-500"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <input
                      ref={bgInputRef}
                      type="file"
                      accept=".png,.jpg,.jpeg,.webp"
                      className="hidden"
                      onChange={(e) => {
                        setBackgroundImage(e.target.files?.[0] || null);
                        e.target.value = '';
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Errors */}
            {validationError && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{validationError}</span>
              </div>
            )}

            {processingError && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 flex items-start gap-2 text-xs text-red-700 dark:text-red-300">
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{processingError}</span>
              </div>
            )}

            {/* Progress Readout */}
            {isRunning && (
              <div className="rounded-lg border border-violet-500/30 bg-violet-500/5 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-violet-700 dark:text-violet-300 truncate">
                    {stageLabel}
                  </span>
                  <span className="font-mono tabular-nums text-violet-600 dark:text-violet-400">
                    {progressPercent !== null ? `${progressPercent}%` : '...'}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-violet-600 to-blue-500 transition-all duration-300"
                    style={{ width: `${progressPercent ?? 35}%` }}
                  />
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isRunning}
                onClick={() => void handleProcess()}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 disabled:opacity-50 text-white text-sm font-semibold transition-all whitespace-nowrap"
              >
                {isRunning ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Processing Video...</span>
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4" />
                    <span>
                      {isAudioToVideo
                        ? 'Render Video'
                        : tool.id === 'video-to-mp3'
                          ? `Extract .${outputFormat.toUpperCase()}`
                          : `Export .${outputFormat.toUpperCase()}`}
                    </span>
                  </>
                )}
              </button>

              {isRunning && (
                <button
                  type="button"
                  onClick={handleCancel}
                  className="px-3.5 py-2.5 rounded-xl border border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-300 text-xs font-medium hover:bg-red-500/20 whitespace-nowrap shrink-0"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>

          {/* Completed Export Result Card */}
          {result && resultArt && (
            <div className="rounded-xl border border-emerald-500/40 bg-white dark:bg-[#0F172A] p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    Export Ready ({result.runtime === 'browser' ? 'Browser WebM' : 'Cloud FFmpeg'})
                  </p>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white break-all">
                    {resultArt.fileName}
                  </h4>
                </div>
                <a
                  href={`${resultArt.downloadUrl}${
                    resultArt.runtime === 'cloud'
                      ? `?autoDelete=${preferences.autoDeleteAfterDownload}`
                      : ''
                  }`}
                  download={resultArt.fileName}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </a>
              </div>

              <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>Original: {formatBytes(result.originalSizeBytes)}</span>
                <span>→</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  Output: {formatBytes(resultArt.sizeBytes)}
                </span>
                <span>·</span>
                <span>{formatDurationMs(result.durationMs)}</span>
              </div>

              {isResultVideo && resultArt.previewUrl && (
                <video
                  controls
                  src={resultArt.previewUrl}
                  className="w-full max-h-72 rounded-xl bg-black border border-slate-200 dark:border-slate-800"
                />
              )}

              {isResultGif && resultArt.previewUrl && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 p-3 flex justify-center">
                  <img
                    src={resultArt.previewUrl}
                    alt={resultArt.fileName}
                    className="max-h-64 rounded-lg object-contain"
                  />
                </div>
              )}

              {isResultAudio && resultArt.previewUrl && (
                <AudioWaveformPlayer
                  src={resultArt.previewUrl}
                  title={resultArt.fileName}
                  subtitle={formatBytes(resultArt.sizeBytes)}
                />
              )}

              {result.textOutput && (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Subtitle Track (.SRT)
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopySrt(result.textOutput || '')}
                      className="inline-flex items-center gap-1 text-violet-600 dark:text-violet-400 hover:underline whitespace-nowrap"
                    >
                      {copiedSrt ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedSrt ? 'Copied' : 'Copy SRT'}</span>
                    </button>
                  </div>
                  <pre className="max-h-40 overflow-y-auto rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3 text-[11px] font-mono text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
                    {result.textOutput}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
