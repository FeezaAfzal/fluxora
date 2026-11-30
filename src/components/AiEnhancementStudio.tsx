import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Columns2,
  Copy,
  Download,
  FileSearch,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Info,
  Languages,
  Loader2,
  MessageSquare,
  Mic,
  Paperclip,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  Star,
  Table2,
  Volume2,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import type { JobStatus } from '../shared/engineContracts.ts';
import { clientJobManager, validateToolInputs } from '../services/jobManager.ts';
import type { PageId, ProcessingResultPayload, ToolDefinition } from '../shared/types.ts';
import { formatBytes, formatDurationMs } from '../utils/formatters.ts';
import { UniversalDropzone } from './UniversalDropzone.tsx';

interface AiEnhancementStudioProps {
  tool: ToolDefinition;
}

type StudioTab = 'tool' | 'media-hub' | 'assistant' | 'specs';

interface ExtractedTable {
  title: string;
  headers: string[];
  rows: string[][];
}

interface AssistantSuggestion {
  toolId: string;
  toolName: string;
  category: string;
  reason: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachmentName?: string;
  suggestedSettings?: string[];
  recommendedTools?: AssistantSuggestion[];
  timestampMs: number;
}

const IMAGE_AI_TOOL_IDS = new Set([
  'ai-image-enhance',
  'ai-image-upscale',
  'ai-photo-restore',
  'image-bg-remove',
  'ai-object-remove',
]);

const TARGET_LANGUAGES = [
  'Spanish',
  'French',
  'German',
  'Portuguese',
  'Italian',
  'Japanese',
  'Korean',
  'Chinese (Simplified)',
  'Arabic',
  'Hindi',
  'Dutch',
];

const OCR_LANGUAGES = [
  { value: 'auto', label: 'Auto-detect language' },
  { value: 'English', label: 'English' },
  { value: 'Spanish', label: 'Spanish' },
  { value: 'French', label: 'French' },
  { value: 'German', label: 'German' },
  { value: 'Portuguese', label: 'Portuguese' },
  { value: 'Japanese', label: 'Japanese' },
  { value: 'Chinese', label: 'Chinese' },
  { value: 'Arabic', label: 'Arabic' },
  { value: 'Hindi', label: 'Hindi' },
];

export function AiEnhancementStudio({ tool }: AiEnhancementStudioProps) {
  const {
    preferences,
    runtimeLimits,
    capabilities,
    history,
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

  const [activeTab, setActiveTab] = useState<StudioTab>('tool');
  const [files, setFiles] = useState<File[]>([]);
  const [textInput, setTextInput] = useState<string>('');
  const [outputFormat, setOutputFormat] = useState<string>(tool.defaultOutputFormat);
  const [sourceDimensions, setSourceDimensions] = useState<{ width: number; height: number } | null>(null);

  // Image Intelligence parameters
  const [enhanceMode, setEnhanceMode] = useState<'balanced' | 'sharpen' | 'denoise' | 'color' | 'vivid'>(
    'color',
  );
  const [scaleFactor, setScaleFactor] = useState<2 | 3 | 4>(2);
  const [sharpenStrength, setSharpenStrength] = useState<'subtle' | 'crisp' | 'strong'>('crisp');
  const [upscaleDenoise, setUpscaleDenoise] = useState<boolean>(true);
  const [quality, setQuality] = useState<number>(92);
  const [includeAiInspection, setIncludeAiInspection] = useState<boolean>(false);

  // Old photo restoration toggles
  const [reduceSpeckle, setReduceSpeckle] = useState<boolean>(true);
  const [fixFade, setFixFade] = useState<boolean>(true);
  const [neutralizeSepia, setNeutralizeSepia] = useState<boolean>(true);
  const [sharpenDetail, setSharpenDetail] = useState<boolean>(true);

  // Background removal options
  const [bgMode, setBgMode] = useState<'backdrop-cutout' | 'removebg-api'>('backdrop-cutout');
  const [fuzzPercent, setFuzzPercent] = useState<number>(14);

  // Document Intelligence options
  const [languageHint, setLanguageHint] = useState<string>('auto');
  const [summaryStyle, setSummaryStyle] = useState<'executive' | 'concise' | 'bullets'>('executive');
  const [targetLanguage, setTargetLanguage] = useState<string>('Spanish');

  // Job state
  const [validationError, setValidationError] = useState<string | null>(null);
  const [processingError, setProcessingError] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus>('idle');
  const [stageLabel, setStageLabel] = useState<string>('Ready');
  const [progressPercent, setProgressPercent] = useState<number | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessingResultPayload | null>(null);

  // Preview helpers
  const [compareMode, setCompareMode] = useState<'slider' | 'side-by-side'>('slider');
  const [sliderPercent, setSliderPercent] = useState<number>(50);
  const [copiedText, setCopiedText] = useState<boolean>(false);
  const [tableViewMode, setTableViewMode] = useState<'table' | 'raw'>('table');

  // Smart File Assistant state
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Attach a PDF, image, audio, video, or data file and ask what it contains, which FLUXORA conversion or compression settings work best, or paste an error to diagnose.',
      timestampMs: Date.now(),
    },
  ]);
  const [chatInput, setChatInput] = useState<string>('');
  const [chatAttachment, setChatAttachment] = useState<File | null>(null);
  const [chatBusy, setChatBusy] = useState<boolean>(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const chatAttachInputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const isFavorite = preferences.favoriteToolIds.includes(tool.id);
  const isImageAiTool = IMAGE_AI_TOOL_IDS.has(tool.id);
  const supportsTextOrFile = tool.id === 'ai-doc-summarize' || tool.id === 'ai-doc-translate';
  const latestFailedJob = useMemo(() => history.find((h) => h.status === 'failed') || null, [history]);

  useEffect(() => {
    setOutputFormat(tool.defaultOutputFormat);
    setValidationError(null);
    setProcessingError(null);
    setResult(null);
    setJobStatus('idle');
    setProgressPercent(null);
    setActiveTab('tool');
  }, [tool.id, tool.defaultOutputFormat]);

  useEffect(() => {
    if (droppedFileSeed && droppedFileSeed.length > 0) {
      setFiles([droppedFileSeed[0]]);
      setDroppedFileSeed(null);
    }
  }, [droppedFileSeed, setDroppedFileSeed]);

  const previewInputUrl = useMemo(() => {
    if (!files[0] || !isImageAiTool) return null;
    return URL.createObjectURL(files[0]);
  }, [files, isImageAiTool]);

  useEffect(() => {
    if (!previewInputUrl) {
      setSourceDimensions(null);
      return;
    }
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (alive) setSourceDimensions({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      if (alive) setSourceDimensions(null);
    };
    img.src = previewInputUrl;
    return () => {
      alive = false;
      URL.revokeObjectURL(previewInputUrl);
    };
  }, [previewInputUrl]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages, chatBusy]);

  const isRunning = jobStatus === 'uploading' || jobStatus === 'processing';

  const handleRun = async () => {
    setValidationError(null);
    setProcessingError(null);

    if (tool.integrationStatus !== 'integrated') {
      setProcessingError(
        tool.plannedReason || `${tool.name} requires an unconfigured external service key.`,
      );
      return;
    }

    const validation = validateToolInputs(tool, files, textInput, runtimeLimits.maxUploadSizeBytes);
    if (!validation.valid) {
      setValidationError(validation.error || 'Please check your input before running.');
      return;
    }

    const jobId = clientJobManager.createJobId();
    const startedAt = Date.now();
    const displayFile =
      files[0]?.name || (textInput.trim() ? `Text (${textInput.trim().length} chars)` : tool.name);

    setActiveJobId(jobId);
    setJobStatus('uploading');
    setProgressPercent(0);
    setStageLabel('Preparing Cloud AI Worker');
    setResult(null);

    addActiveJob({
      id: jobId,
      toolId: tool.id,
      toolName: tool.name,
      fileName: displayFile,
      runtime: 'cloud',
      phase: 'uploading',
      progressPercent: 0,
      stageLabel: 'Preparing Cloud AI Worker',
      startedAtMs: startedAt,
    });

    try {
      await recordToolUsed(tool.id);

      const options: Record<string, unknown> = {
        outputFormat,
        retentionMinutes: preferences.retentionMinutes,
      };

      if (tool.id === 'ai-image-enhance') {
        options.enhanceMode = enhanceMode;
        options.quality = quality;
        options.includeAiInspection = includeAiInspection;
      } else if (tool.id === 'ai-image-upscale') {
        options.scaleFactor = scaleFactor;
        options.sharpenStrength = sharpenStrength;
        options.denoise = upscaleDenoise;
        options.quality = quality;
        options.includeAiInspection = includeAiInspection;
      } else if (tool.id === 'ai-photo-restore') {
        options.reduceSpeckle = reduceSpeckle;
        options.fixFade = fixFade;
        options.neutralizeSepia = neutralizeSepia;
        options.sharpenDetail = sharpenDetail;
        options.quality = quality;
        options.includeAiInspection = includeAiInspection;
      } else if (tool.id === 'image-bg-remove') {
        options.bgMode = bgMode;
        options.fuzzPercent = fuzzPercent;
      } else if (tool.id === 'ai-doc-ocr' || tool.id === 'ai-image-to-text' || tool.id === 'ai-pdf-searchable') {
        options.languageHint = languageHint;
      } else if (tool.id === 'ai-doc-summarize') {
        options.summaryStyle = summaryStyle;
        if (!files[0] && textInput.trim()) {
          options.text = textInput;
        }
      } else if (tool.id === 'ai-doc-translate') {
        options.targetLanguage = targetLanguage;
        if (!files[0] && textInput.trim()) {
          options.text = textInput;
        }
      }

      const payload = await clientJobManager.execute({
        jobId,
        tool,
        files,
        options,
        runtime: 'cloud',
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

      setJobStatus('completed');
      setProgressPercent(100);
      setStageLabel('Completed');
      setResult(payload);
      updateActiveJob(jobId, {
        phase: 'completed',
        progressPercent: 100,
        stageLabel: 'Completed',
      });
      await recordCompletedJob(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI processing failed.';
      const isCancelled = msg.toLowerCase().includes('cancelled');
      setJobStatus(isCancelled ? 'cancelled' : 'failed');
      setProcessingError(msg);
      setStageLabel(isCancelled ? 'Cancelled' : 'Failed');
      updateActiveJob(jobId, {
        phase: isCancelled ? 'cancelled' : 'failed',
        errorMessage: msg,
        stageLabel: isCancelled ? 'Cancelled' : 'Failed',
      });
      if (!isCancelled) {
        await recordFailedJob({
          toolId: tool.id,
          fileName: displayFile,
          sourceFormat: files[0]?.name.split('.').pop()?.toLowerCase() || 'txt',
          outputFormat,
          originalSizeBytes: files.reduce((s, f) => s + f.size, 0) || new Blob([textInput]).size,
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
    setTextInput('');
    setResult(null);
    setValidationError(null);
    setProcessingError(null);
    setJobStatus('idle');
    setProgressPercent(null);
    setStageLabel('Ready');
  };

  const handleCopyText = async (txt: string) => {
    try {
      await navigator.clipboard.writeText(txt);
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleAskAssistant = async (overridePrompt?: string) => {
    const prompt = (overridePrompt ?? chatInput).trim();
    if (!prompt && !chatAttachment) {
      setChatError('Enter a question or attach a file for inspection.');
      return;
    }
    setChatError(null);

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: prompt || `Inspect attached file "${chatAttachment?.name}" and recommend tools & settings.`,
      attachmentName: chatAttachment?.name,
      timestampMs: Date.now(),
    };
    const updatedMessages = [...chatMessages, userMsg];
    setChatMessages(updatedMessages);
    if (!overridePrompt) setChatInput('');
    setChatBusy(true);

    try {
      const form = new FormData();
      form.append('question', userMsg.content);
      if (chatAttachment) {
        form.append('file', chatAttachment);
      }
      form.append(
        'messagesJson',
        JSON.stringify(
          updatedMessages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
        ),
      );
      form.append(
        'recentHistoryJson',
        JSON.stringify(
          history.slice(0, 6).map((h) => ({
            toolId: h.toolId,
            toolName: h.toolName,
            sourceFormat: h.sourceFormat,
            outputFormat: h.outputFormat,
            status: h.status,
            errorMessage: h.errorMessage,
          })),
        ),
      );
      if (processingError || latestFailedJob?.errorMessage) {
        form.append('lastErrorMessage', processingError || latestFailedJob?.errorMessage || '');
      }

      const resp = await fetch('/api/assistant/chat', {
        method: 'POST',
        body: form,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.error || `Assistant returned HTTP ${resp.status}`);
      }

      const replyMsg: ChatMessage = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        content: data.reply || 'Inspection complete.',
        suggestedSettings: Array.isArray(data.suggestedSettings) ? data.suggestedSettings : [],
        recommendedTools: Array.isArray(data.recommendedTools) ? data.recommendedTools : [],
        timestampMs: Date.now(),
      };
      setChatMessages((prev) => [...prev, replyMsg]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Smart File Assistant request failed.');
    } finally {
      setChatBusy(false);
    }
  };

  const openAssistantWithError = (errMsg: string) => {
    setActiveTab('assistant');
    void handleAskAssistant(
      `Explain this processing error and how I should fix or reconfigure it:\n"${errMsg}"`,
    );
  };

  const primaryArtifact = result?.artifacts?.[0] || null;
  const extractedTables = Array.isArray(result?.metadataReport?.tables)
    ? (result.metadataReport.tables as ExtractedTable[])
    : null;

  const afterPreviewUrl =
    primaryArtifact && isImageAiTool
      ? primaryArtifact.previewUrl || primaryArtifact.downloadUrl
      : null;

  return (
    <div className="space-y-6">
      {/* Studio Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'tool' as const, label: 'Image & Document AI', icon: Sparkles },
            { id: 'assistant' as const, label: 'Smart File Assistant', icon: Bot },
            { id: 'media-hub' as const, label: 'Media Intelligence', icon: Mic },
            { id: 'specs' as const, label: 'Requirements & Privacy', icon: ShieldCheck },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap border transition-colors ${
                  active
                    ? 'border-violet-600 bg-violet-600/10 text-violet-700 dark:text-violet-300'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => toggleFavorite(tool.id)}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium border inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
            isFavorite
              ? 'border-amber-400/50 bg-amber-500/10 text-amber-600 dark:text-amber-300'
              : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-amber-400 text-amber-400' : ''}`} />
          <span>{isFavorite ? 'Saved' : 'Favorite'}</span>
        </button>
      </div>

      {/* TAB 1: IMAGE & DOCUMENT INTELLIGENCE */}
      {activeTab === 'tool' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left Column: Upload & Parameters */}
          <div className="xl:col-span-5 space-y-5">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
                    {tool.name}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    {tool.shortDescription}
                  </p>
                </div>
              </div>

              {tool.integrationStatus === 'planned' ? (
                <div className="rounded-lg border border-amber-300 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/20 p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                        External Generative Service Required
                      </p>
                      <p className="text-xs text-amber-800 dark:text-amber-300/90 leading-relaxed">
                        {tool.plannedReason}
                      </p>
                      <p className="text-[11px] font-mono text-amber-700 dark:text-amber-400">
                        Clipdrop Key Status: {capabilities?.clipdropApi ? 'Configured' : 'Not Configured'}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => navigateTo('ai-enhancement', 'image-bg-remove')}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:border-violet-500 whitespace-nowrap"
                    >
                      Open Background Removal
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateTo('ai-enhancement', 'ai-photo-restore')}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:border-violet-500 whitespace-nowrap"
                    >
                      Open Photo Restoration
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <UniversalDropzone
                    files={files}
                    onFilesChange={(nextFiles) => {
                      setFiles(nextFiles.slice(0, 1));
                      setProcessingError(null);
                      if (nextFiles.length === 0) setResult(null);
                    }}
                    acceptedExtensions={tool.acceptedExtensions}
                    multiple={false}
                    maxFiles={1}
                    maxSizeBytes={runtimeLimits.maxUploadSizeBytes}
                    allowSampleImage={isImageAiTool}
                    onValidationError={setValidationError}
                  />

                  {sourceDimensions && (
                    <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      Detected Resolution: {sourceDimensions.width} × {sourceDimensions.height} px ·{' '}
                      {formatBytes(files[0]?.size || 0)}
                    </p>
                  )}

                  {supportsTextOrFile && (
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Or Paste Source Text Directly
                      </label>
                      <textarea
                        rows={5}
                        value={textInput}
                        onChange={(e) => setTextInput(e.target.value)}
                        placeholder={
                          tool.id === 'ai-doc-summarize'
                            ? 'Paste an article, report, transcript, or notes here to summarize without uploading a file...'
                            : 'Paste paragraphs or markdown here to translate...'
                        }
                        className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-violet-500/50"
                      />
                    </div>
                  )}

                  {/* TOOL-SPECIFIC PARAMETERS */}
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-4">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-violet-500" />
                      <span>Engine Parameters</span>
                    </div>

                    {/* AI Upscaler Controls */}
                    {tool.id === 'ai-image-upscale' && (
                      <div className="space-y-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                            Scale Factor
                          </label>
                          <div className="grid grid-cols-3 gap-2">
                            {([2, 3, 4] as const).map((factor) => (
                              <button
                                key={factor}
                                type="button"
                                onClick={() => setScaleFactor(factor)}
                                className={`py-2 rounded-lg text-xs font-mono font-semibold border transition-colors ${
                                  scaleFactor === factor
                                    ? 'border-violet-600 bg-violet-600 text-white'
                                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-violet-500/50'
                                }`}
                              >
                                {factor}x Upscale
                              </button>
                            ))}
                          </div>
                          {sourceDimensions && (
                            <p className="mt-1.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              Projected Output: {Math.min(8192, sourceDimensions.width * scaleFactor)} ×{' '}
                              {Math.min(8192, sourceDimensions.height * scaleFactor)} px (8,192px edge cap)
                            </p>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Detail Sharpening
                            </label>
                            <select
                              value={sharpenStrength}
                              onChange={(e) =>
                                setSharpenStrength(e.target.value as 'subtle' | 'crisp' | 'strong')
                              }
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                            >
                              <option value="subtle">Subtle (Natural)</option>
                              <option value="crisp">Crisp (Recommended)</option>
                              <option value="strong">Strong (Graphics/Text)</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Output Format
                            </label>
                            <select
                              value={outputFormat}
                              onChange={(e) => setOutputFormat(e.target.value)}
                              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono uppercase text-slate-900 dark:text-slate-100"
                            >
                              {tool.outputFormats.map((f) => (
                                <option key={f} value={f}>
                                  {f.toUpperCase()}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={upscaleDenoise}
                            onChange={(e) => setUpscaleDenoise(e.target.checked)}
                            className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                          />
                          <span>Pre-denoise JPEG artifacts before Lanczos3 upscaling</span>
                        </label>
                      </div>
                    )}

                    {/* Low-Res Enhancement Controls */}
                    {tool.id === 'ai-image-enhance' && (
                      <div className="space-y-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                            Enhancement Profile
                          </label>
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                            {[
                              { id: 'color' as const, label: 'Color Enhance' },
                              { id: 'sharpen' as const, label: 'Deconvolution Sharpen' },
                              { id: 'denoise' as const, label: 'Noise Removal' },
                              { id: 'vivid' as const, label: 'Vivid Contrast' },
                              { id: 'balanced' as const, label: 'Balanced Clarity' },
                            ].map((m) => (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => setEnhanceMode(m.id)}
                                className={`px-2.5 py-2 rounded-lg text-xs font-medium border text-left transition-colors ${
                                  enhanceMode === m.id
                                    ? 'border-violet-600 bg-violet-600 text-white'
                                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-violet-500/50'
                                }`}
                              >
                                {m.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Output Format
                          </label>
                          <select
                            value={outputFormat}
                            onChange={(e) => setOutputFormat(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono uppercase text-slate-900 dark:text-slate-100"
                          >
                            {tool.outputFormats.map((f) => (
                              <option key={f} value={f}>
                                {f.toUpperCase()}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}

                    {/* Old Photo Restoration Controls */}
                    {tool.id === 'ai-photo-restore' && (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-slate-700 dark:text-slate-300">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={reduceSpeckle}
                              onChange={(e) => setReduceSpeckle(e.target.checked)}
                              className="rounded border-slate-300 text-violet-600"
                            />
                            <span>Dust & Speckle Removal</span>
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={fixFade}
                              onChange={(e) => setFixFade(e.target.checked)}
                              className="rounded border-slate-300 text-violet-600"
                            />
                            <span>Recover Faded Contrast</span>
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={neutralizeSepia}
                              onChange={(e) => setNeutralizeSepia(e.target.checked)}
                              className="rounded border-slate-300 text-violet-600"
                            />
                            <span>Neutralize Yellowing Cast</span>
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={sharpenDetail}
                              onChange={(e) => setSharpenDetail(e.target.checked)}
                              className="rounded border-slate-300 text-violet-600"
                            />
                            <span>Crisp Edge Recovery</span>
                          </label>
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Output Format
                          </label>
                          <select
                            value={outputFormat}
                            onChange={(e) => setOutputFormat(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono uppercase text-slate-900 dark:text-slate-100"
                          >
                            {tool.outputFormats.map((f) => (
                              <option key={f} value={f}>
                                {f.toUpperCase()}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}

                    {/* Background Removal Controls */}
                    {tool.id === 'image-bg-remove' && (
                      <div className="space-y-3">
                        <div className="space-y-2">
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                            Segmentation Engine
                          </label>
                          <div className="grid grid-cols-1 gap-2">
                            <button
                              type="button"
                              onClick={() => setBgMode('backdrop-cutout')}
                              className={`p-3 rounded-lg border text-left transition-colors ${
                                bgMode === 'backdrop-cutout'
                                  ? 'border-violet-600 bg-violet-600/10 text-slate-900 dark:text-white'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold">
                                  Studio Backdrop Alpha Cutout (Built-In)
                                </span>
                                <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                                  Active
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                                Removes uniform studio/solid backgrounds from outer borders into true PNG/WebP transparency.
                              </p>
                            </button>

                            <button
                              type="button"
                              onClick={() => setBgMode('removebg-api')}
                              className={`p-3 rounded-lg border text-left transition-colors ${
                                bgMode === 'removebg-api'
                                  ? 'border-violet-600 bg-violet-600/10 text-slate-900 dark:text-white'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold">
                                  Remove.bg Neural Subject Segmentation
                                </span>
                                <span
                                  className={`text-[11px] font-mono ${
                                    capabilities?.removeBgApi
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-amber-600 dark:text-amber-400'
                                  }`}
                                >
                                  {capabilities?.removeBgApi ? 'Active' : 'Key Required'}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                                Complex foreground cutouts via server REMOVE_BG_API_KEY (returns honest 501 if unconfigured).
                              </p>
                            </button>
                          </div>
                        </div>

                        {bgMode === 'backdrop-cutout' && (
                          <div>
                            <div className="flex justify-between text-xs mb-1">
                              <span className="text-slate-600 dark:text-slate-400">
                                Edge Color Tolerance (Fuzz)
                              </span>
                              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                                {fuzzPercent}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={2}
                              max={40}
                              value={fuzzPercent}
                              onChange={(e) => setFuzzPercent(Number(e.target.value))}
                              className="w-full accent-violet-600"
                            />
                          </div>
                        )}

                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Transparent Output Format
                          </label>
                          <select
                            value={outputFormat}
                            onChange={(e) => setOutputFormat(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono uppercase text-slate-900 dark:text-slate-100"
                          >
                            <option value="png">PNG (Lossless Alpha)</option>
                            <option value="webp">WEBP (Alpha)</option>
                          </select>
                        </div>
                      </div>
                    )}

                    {/* Vision AI Review checkbox for image enhancement / upscale / restore */}
                    {(tool.id === 'ai-image-enhance' ||
                      tool.id === 'ai-image-upscale' ||
                      tool.id === 'ai-photo-restore') && (
                      <div className="space-y-2.5 pt-1">
                        {outputFormat !== 'png' && (
                          <div>
                            <div className="flex justify-between text-xs mb-1">
                              <span className="text-slate-600 dark:text-slate-400">Encoding Quality</span>
                              <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                                {quality}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={60}
                              max={100}
                              value={quality}
                              onChange={(e) => setQuality(Number(e.target.value))}
                              className="w-full accent-violet-600"
                            />
                          </div>
                        )}
                        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={includeAiInspection}
                            onChange={(e) => setIncludeAiInspection(e.target.checked)}
                            className="rounded border-slate-300 text-violet-600"
                          />
                          <span>Include Gemini Vision technical assessment note</span>
                        </label>
                      </div>
                    )}

                    {/* OCR / Searchable PDF / Image-to-Text Controls */}
                    {(tool.id === 'ai-doc-ocr' ||
                      tool.id === 'ai-image-to-text' ||
                      tool.id === 'ai-pdf-searchable') && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Source Language Hint
                          </label>
                          <select
                            value={languageHint}
                            onChange={(e) => setLanguageHint(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                          >
                            {OCR_LANGUAGES.map((l) => (
                              <option key={l.value} value={l.value}>
                                {l.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Output Format
                          </label>
                          <select
                            value={outputFormat}
                            onChange={(e) => setOutputFormat(e.target.value)}
                            disabled={tool.outputFormats.length <= 1}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono uppercase text-slate-900 dark:text-slate-100 disabled:opacity-70"
                          >
                            {tool.outputFormats.map((f) => (
                              <option key={f} value={f}>
                                {f.toUpperCase()}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}

                    {/* Document Summarization Controls */}
                    {tool.id === 'ai-doc-summarize' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Summary Depth
                          </label>
                          <select
                            value={summaryStyle}
                            onChange={(e) =>
                              setSummaryStyle(e.target.value as 'executive' | 'concise' | 'bullets')
                            }
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                          >
                            <option value="executive">Executive Brief (Structured)</option>
                            <option value="concise">Concise Abstract</option>
                            <option value="bullets">Key Takeaways & Actions</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Export Format
                          </label>
                          <select
                            value={outputFormat}
                            onChange={(e) => setOutputFormat(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono uppercase text-slate-900 dark:text-slate-100"
                          >
                            <option value="md">MARKDOWN (.MD)</option>
                            <option value="txt">PLAIN TEXT (.TXT)</option>
                          </select>
                        </div>
                      </div>
                    )}

                    {/* Document Translation Controls */}
                    {tool.id === 'ai-doc-translate' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Target Language
                          </label>
                          <select
                            value={targetLanguage}
                            onChange={(e) => setTargetLanguage(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                          >
                            {TARGET_LANGUAGES.map((lang) => (
                              <option key={lang} value={lang}>
                                {lang}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Export Format
                          </label>
                          <select
                            value={outputFormat}
                            onChange={(e) => setOutputFormat(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono uppercase text-slate-900 dark:text-slate-100"
                          >
                            <option value="txt">PLAIN TEXT (.TXT)</option>
                            <option value="md">MARKDOWN (.MD)</option>
                            <option value="pdf">PDF DOCUMENT (.PDF)</option>
                          </select>
                        </div>
                      </div>
                    )}

                    {/* Table Extraction Controls */}
                    {tool.id === 'ai-doc-tables' && (
                      <div>
                        <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Structured Table Output
                        </label>
                        <div className="grid grid-cols-3 gap-2">
                          {[
                            { id: 'csv', label: 'CSV Spreadsheet' },
                            { id: 'json', label: 'JSON Schema' },
                            { id: 'md', label: 'Markdown Table' },
                          ].map((fmt) => (
                            <button
                              key={fmt.id}
                              type="button"
                              onClick={() => setOutputFormat(fmt.id)}
                              className={`py-2 px-2 rounded-lg text-xs font-medium border transition-colors ${
                                outputFormat === fmt.id
                                  ? 'border-violet-600 bg-violet-600 text-white'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              {fmt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Validation / Error Banners */}
                  {validationError && (
                    <div className="rounded-lg border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/30 p-3 flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{validationError}</span>
                    </div>
                  )}

                  {processingError && (
                    <div className="rounded-lg border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/30 p-3 space-y-2 text-xs text-rose-800 dark:text-rose-200">
                      <div className="flex items-start gap-2">
                        <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{processingError}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => openAssistantWithError(processingError)}
                        className="inline-flex items-center gap-1.5 text-[11px] font-semibold underline hover:text-rose-950 dark:hover:text-white"
                      >
                        <Bot className="w-3.5 h-3.5" />
                        <span>Explain error with Smart File Assistant</span>
                      </button>
                    </div>
                  )}

                  {/* Actions */}
                  <div className="flex items-center gap-2 pt-1">
                    {isRunning ? (
                      <button
                        type="button"
                        onClick={handleCancel}
                        className="flex-1 py-2.5 px-4 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
                      >
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Cancel ({progressPercent !== null ? `${progressPercent}%` : 'Running'})</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleRun}
                        className="flex-1 py-2.5 px-4 rounded-lg bg-gradient-to-r from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shadow-sm transition-all"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Run {tool.name}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleReset}
                      disabled={isRunning}
                      className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                      title="Reset workspace"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  </div>

                  {isRunning && (
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px] text-slate-500 dark:text-slate-400">
                        <span>{stageLabel}</span>
                        <span className="font-mono tabular-nums">
                          {progressPercent !== null ? `${progressPercent}%` : 'Working'}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-violet-500 to-blue-500 transition-all duration-300"
                          style={{ width: `${progressPercent ?? 45}%` }}
                        />
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Right Column: Live Output & Visual Inspector */}
          <div className="xl:col-span-7 space-y-5">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 min-h-[420px] flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  {isImageAiTool ? (
                    <ImageIcon className="w-4 h-4 text-violet-500" />
                  ) : (
                    <FileSearch className="w-4 h-4 text-violet-500" />
                  )}
                  <h4 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
                    {isImageAiTool ? 'Visual Comparison & Export' : 'Extracted Intelligence & Export'}
                  </h4>
                </div>

                {primaryArtifact && (
                  <a
                    href={`${primaryArtifact.downloadUrl}${
                      preferences.autoDeleteAfterDownload ? '?autoDelete=true' : ''
                    }`}
                    download={primaryArtifact.fileName}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download {primaryArtifact.format.toUpperCase()}</span>
                  </a>
                )}
              </div>

              {/* Empty Waiting State */}
              {!result && (
                <div className="flex-1 flex flex-col items-center justify-center text-center py-14 px-4 space-y-3">
                  <div className="w-11 h-11 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-center text-violet-500">
                    <Wand2 className="w-5 h-5" />
                  </div>
                  <div className="space-y-1 max-w-md">
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                      Ready for {tool.name}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {isImageAiTool
                        ? 'Upload an image on the left to inspect before-and-after pixels, dimensions, and download your processed output.'
                        : 'Upload a PDF or image on the left to extract searchable text, structured tables, summaries, or translations.'}
                    </p>
                  </div>
                </div>
              )}

              {/* Image AI Results */}
              {result && isImageAiTool && afterPreviewUrl && (
                <div className="space-y-4 pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {result.compressionReport?.originalDimensions &&
                      result.compressionReport?.outputDimensions ? (
                        <span>
                          {result.compressionReport.originalDimensions.width}×
                          {result.compressionReport.originalDimensions.height} →{' '}
                          {result.compressionReport.outputDimensions.width}×
                          {result.compressionReport.outputDimensions.height} px ·{' '}
                        </span>
                      ) : null}
                      {formatBytes(result.originalSizeBytes)} → {formatBytes(result.outputSizeBytes)} ·{' '}
                      {formatDurationMs(result.durationMs)}
                    </div>

                    {previewInputUrl && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setCompareMode('slider')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border ${
                            compareMode === 'slider'
                              ? 'border-violet-600 bg-violet-600/10 text-violet-600 dark:text-violet-300'
                              : 'border-slate-200 dark:border-slate-700 text-slate-500'
                          }`}
                        >
                          <SplitSquareHorizontal className="w-3 h-3" />
                          <span>Split</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setCompareMode('side-by-side')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border ${
                            compareMode === 'side-by-side'
                              ? 'border-violet-600 bg-violet-600/10 text-violet-600 dark:text-violet-300'
                              : 'border-slate-200 dark:border-slate-700 text-slate-500'
                          }`}
                        >
                          <Columns2 className="w-3 h-3" />
                          <span>Side-by-Side</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Visual Comparison Canvas (checkerboard behind transparency) */}
                  {previewInputUrl && compareMode === 'slider' ? (
                    <div className="space-y-2">
                      <div
                        className="relative w-full h-80 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden select-none"
                        style={{
                          backgroundImage:
                            'linear-gradient(45deg, #cbd5e1 25%, transparent 25%), linear-gradient(-45deg, #cbd5e1 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #cbd5e1 75%), linear-gradient(-45deg, transparent 75%, #cbd5e1 75%)',
                          backgroundSize: '16px 16px',
                          backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                        }}
                      >
                        <img
                          src={afterPreviewUrl}
                          alt="Processed output"
                          className="absolute inset-0 w-full h-full object-contain"
                        />
                        <div
                          className="absolute inset-0 overflow-hidden"
                          style={{ clipPath: `inset(0 ${100 - sliderPercent}% 0 0)` }}
                        >
                          <img
                            src={previewInputUrl}
                            alt="Original source"
                            className="w-full h-full object-contain bg-slate-100 dark:bg-slate-900"
                          />
                        </div>
                        <div
                          className="absolute top-0 bottom-0 w-0.5 bg-violet-500 pointer-events-none"
                          style={{ left: `${sliderPercent}%` }}
                        />
                        <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-slate-900/75 text-white text-[10px] font-mono">
                          Before
                        </span>
                        <span className="absolute top-2 right-2 px-2 py-0.5 rounded bg-violet-600/90 text-white text-[10px] font-mono">
                          After
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={sliderPercent}
                        onChange={(e) => setSliderPercent(Number(e.target.value))}
                        className="w-full accent-violet-600"
                      />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {previewInputUrl && (
                        <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-2 bg-slate-50 dark:bg-slate-900">
                          <p className="text-[11px] font-mono text-slate-500 mb-1">Before (Original)</p>
                          <img
                            src={previewInputUrl}
                            alt="Before"
                            className="w-full h-60 object-contain rounded"
                          />
                        </div>
                      )}
                      <div
                        className="rounded-lg border border-slate-200 dark:border-slate-800 p-2"
                        style={{
                          backgroundImage:
                            'linear-gradient(45deg, #cbd5e1 25%, transparent 25%), linear-gradient(-45deg, #cbd5e1 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #cbd5e1 75%), linear-gradient(-45deg, transparent 75%, #cbd5e1 75%)',
                          backgroundSize: '16px 16px',
                          backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                        }}
                      >
                        <p className="text-[11px] font-mono text-slate-700 bg-white/80 inline-block px-1.5 rounded mb-1">
                          After ({primaryArtifact?.format.toUpperCase()})
                        </p>
                        <img
                          src={afterPreviewUrl}
                          alt="After"
                          className="w-full h-60 object-contain rounded"
                        />
                      </div>
                    </div>
                  )}

                  {result.compressionReport?.note && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-2">
                      {result.compressionReport.note}
                    </p>
                  )}

                  {result.textOutput && (
                    <div className="rounded-lg border border-violet-200 dark:border-violet-500/30 bg-violet-50/60 dark:bg-violet-950/20 p-3.5 space-y-1.5">
                      <p className="text-xs font-semibold text-violet-800 dark:text-violet-300">
                        Gemini Vision Technical Assessment
                      </p>
                      <p className="text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                        {result.textOutput}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Document AI Results (OCR, Searchable PDF, Summary, Translation, Tables) */}
              {result && !isImageAiTool && (
                <div className="space-y-4 pt-4 flex-1 flex flex-col">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-medium">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        Completed in {formatDurationMs(result.durationMs)} ·{' '}
                        {formatBytes(result.outputSizeBytes)}
                        {typeof result.metadataReport?.pageCount === 'number'
                          ? ` · ${result.metadataReport.pageCount} page(s)`
                          : ''}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {extractedTables && extractedTables.length > 0 && (
                        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setTableViewMode('table')}
                            className={`px-2.5 py-1 text-[11px] font-medium ${
                              tableViewMode === 'table'
                                ? 'bg-violet-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Table Grid
                          </button>
                          <button
                            type="button"
                            onClick={() => setTableViewMode('raw')}
                            className={`px-2.5 py-1 text-[11px] font-medium ${
                              tableViewMode === 'raw'
                                ? 'bg-violet-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Raw {result.outputFormat.toUpperCase()}
                          </button>
                        </div>
                      )}

                      {result.textOutput && (
                        <button
                          type="button"
                          onClick={() => handleCopyText(result.textOutput || '')}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 hover:border-violet-500"
                        >
                          {copiedText ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-500" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copy Text</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Structured HTML Table Grid */}
                  {extractedTables && extractedTables.length > 0 && tableViewMode === 'table' ? (
                    <div className="space-y-4 overflow-y-auto max-h-[460px]">
                      {extractedTables.map((tbl, tIdx) => (
                        <div
                          key={tIdx}
                          className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden"
                        >
                          <div className="px-3 py-2 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
                              <Table2 className="w-3.5 h-3.5 text-violet-500" />
                              {tbl.title || `Table ${tIdx + 1}`}
                            </span>
                            <span className="text-[11px] font-mono tabular-nums text-slate-500">
                              {tbl.rows.length} rows × {tbl.headers.length} cols
                            </span>
                          </div>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="bg-slate-100/80 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700">
                                  {tbl.headers.map((h, hIdx) => (
                                    <th
                                      key={hIdx}
                                      className="px-3 py-2 font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap"
                                    >
                                      {h}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                {tbl.rows.map((row, rIdx) => (
                                  <tr key={rIdx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                                    {row.map((cell, cIdx) => (
                                      <td
                                        key={cIdx}
                                        className="px-3 py-2 text-slate-700 dark:text-slate-300 font-mono text-[11px]"
                                      >
                                        {cell}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <pre className="flex-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 p-4 text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap overflow-y-auto max-h-[460px] leading-relaxed">
                      {result.textOutput || 'Binary artifact ready for download above.'}
                    </pre>
                  )}

                  {tool.id === 'ai-pdf-searchable' && primaryArtifact && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Invisible selectable Helvetica OCR layer embedded over each scanned page. Download and test text search/selection inside any PDF reader.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SMART FILE ASSISTANT */}
      {activeTab === 'assistant' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Quick-Actions & Attachment Card */}
          <div className="lg:col-span-4 space-y-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
              <div className="space-y-1">
                <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white inline-flex items-center gap-2">
                  <Bot className="w-4 h-4 text-violet-500" />
                  <span>Smart File Assistant</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Powered by Gemini 4 Hydrogen with live access to FLUXORA&apos;s format registry, compression rules, and error context.
                </p>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Attach File for Inspection (Optional)
                </label>
                <input
                  ref={chatAttachInputRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    const picked = e.target.files?.[0] || null;
                    setChatAttachment(picked);
                    e.target.value = '';
                  }}
                />
                {chatAttachment ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-violet-300 dark:border-violet-500/40 bg-violet-50/70 dark:bg-violet-950/20 px-3 py-2 text-xs">
                    <div className="truncate">
                      <span className="font-medium text-slate-900 dark:text-white">
                        {chatAttachment.name}
                      </span>
                      <span className="ml-2 font-mono text-[11px] text-slate-500">
                        {formatBytes(chatAttachment.size)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setChatAttachment(null)}
                      className="text-slate-400 hover:text-rose-500"
                      title="Remove attachment"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => chatAttachInputRef.current?.click()}
                    className="w-full py-2.5 px-3 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:border-violet-500 inline-flex items-center justify-center gap-2"
                  >
                    <Paperclip className="w-3.5 h-3.5" />
                    <span>Attach PDF, Image, Audio, Video, or Data File</span>
                  </button>
                )}
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Quick Diagnostic Prompts
                </p>
                <div className="space-y-1.5">
                  {[
                    'Inspect this file and recommend the best output format and settings.',
                    'Which compression settings reduce file size without noticeable loss?',
                    'What file formats and engines are supported in FLUXORA?',
                    ...(latestFailedJob
                      ? [
                          `Explain why "${latestFailedJob.toolName}" failed: ${latestFailedJob.errorMessage || 'Unknown error'}`,
                        ]
                      : ['Explain common FFmpeg and target-size compression errors.']),
                  ].map((prompt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      disabled={chatBusy}
                      onClick={() => handleAskAssistant(prompt)}
                      className="w-full text-left px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:border-violet-500/60 bg-slate-50/70 dark:bg-slate-900/60 text-xs text-slate-700 dark:text-slate-300 transition-colors"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Right Chat Thread */}
          <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-col h-[540px]">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-violet-500" />
                <span className="font-display font-semibold text-sm text-slate-900 dark:text-white">
                  Assistant Thread
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  setChatMessages([
                    {
                      id: 'reset',
                      role: 'assistant',
                      content: 'Conversation cleared. Attach a file or ask anything about formats, compression, or errors.',
                      timestampMs: Date.now(),
                    },
                  ])
                }
                className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                Clear chat
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {chatMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-xl px-4 py-3 text-xs leading-relaxed space-y-2.5 ${
                      msg.role === 'user'
                        ? 'bg-violet-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-900 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {msg.attachmentName && (
                      <div className="text-[11px] font-mono opacity-85 inline-flex items-center gap-1">
                        <Paperclip className="w-3 h-3" />
                        <span>{msg.attachmentName}</span>
                      </div>
                    )}
                    <p className="whitespace-pre-wrap">{msg.content}</p>

                    {msg.suggestedSettings && msg.suggestedSettings.length > 0 && (
                      <div className="pt-2 border-t border-slate-200 dark:border-slate-700/80 space-y-1">
                        <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                          Recommended Settings:
                        </p>
                        <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                          {msg.suggestedSettings.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {msg.recommendedTools && msg.recommendedTools.length > 0 && (
                      <div className="pt-2 border-t border-slate-200 dark:border-slate-700/80 space-y-2">
                        <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                          Launch Recommended Studio Tools:
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {msg.recommendedTools.map((rec) => (
                            <button
                              key={rec.toolId}
                              type="button"
                              onClick={() => navigateTo(rec.category as PageId, rec.toolId)}
                              title={rec.reason}
                              className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-violet-400/50 text-violet-700 dark:text-violet-300 text-[11px] font-medium inline-flex items-center gap-1.5 hover:bg-violet-600 hover:text-white transition-colors whitespace-nowrap"
                            >
                              <span>{rec.toolName}</span>
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {chatBusy && (
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-500" />
                  <span>Analyzing file and FLUXORA tool registry...</span>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            {chatError && (
              <div className="mx-5 mb-2 px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-500/40 text-xs text-rose-700 dark:text-rose-200">
                {chatError}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAskAssistant();
              }}
              className="p-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2"
            >
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Ask about your attached document, formats, compression, or processing errors..."
                className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-violet-500/50"
              />
              <button
                type="submit"
                disabled={chatBusy}
                className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 3: MEDIA INTELLIGENCE HUB */}
      {activeTab === 'media-hub' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[
            {
              title: 'Audio Transcription',
              desc: 'Verbatim speech-to-text across MP3, WAV, M4A, FLAC, and OGG with multi-speaker detection.',
              engine: 'Gemini 3.5 Transcribe',
              active: capabilities?.gemini ?? false,
              page: 'audio' as PageId,
              toolId: 'audio-transcribe',
              icon: FileText,
            },
            {
              title: 'Automatic Subtitle Generation',
              desc: 'Generate timestamped SubRip (.srt) and WebVTT (.vtt) captions, or burn subtitles straight onto video frames.',
              engine: 'Gemini 3.5 + 4 Hydrogen Alignment',
              active: capabilities?.gemini ?? false,
              page: 'audio' as PageId,
              toolId: 'audio-subtitles',
              icon: Languages,
            },
            {
              title: 'AI Text-to-Speech',
              desc: 'Synthesize expressive studio narration and dual-speaker dialogue into downloadable WAV or MP3 audio.',
              engine: 'Gemini 3.8 Flash TTS',
              active: capabilities?.gemini ?? false,
              page: 'ai-voice' as PageId,
              toolId: 'ai-voice-tts',
              icon: Volume2,
            },
            {
              title: 'Authorized Custom Voice Studio',
              desc: 'Record or upload a voice sample with explicit ownership consent, validate acoustics, and synthesize custom voice audio.',
              engine: 'Gemini 3.8 Voice Design / ElevenLabs API',
              active: capabilities?.gemini ?? false,
              page: 'ai-voice' as PageId,
              toolId: 'ai-voice-custom',
              icon: Mic,
            },
            {
              title: 'Audio Cleanup & Denoising',
              desc: 'Suppress background hiss, hum, and room floor using FFmpeg FFT spectral denoising + highpass filtering.',
              engine: 'FFmpeg AFFTDN Cloud',
              active: capabilities?.ffmpeg ?? false,
              page: 'audio' as PageId,
              toolId: 'audio-noise-reduce',
              icon: Wand2,
            },
            {
              title: 'Video Auto-Subtitler',
              desc: 'Auto-transcribe spoken video dialogue into SRT and burn high-contrast captions onto MP4/MOV/WebM clips.',
              engine: 'FFmpeg libass + Gemini 3.5',
              active: (capabilities?.ffmpeg ?? false) && (capabilities?.gemini ?? false),
              page: 'video' as PageId,
              toolId: 'video-subtitles',
              icon: FileSpreadsheet,
            },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <div
                key={card.toolId}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 flex flex-col justify-between space-y-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="w-8 h-8 rounded-lg bg-violet-600/10 text-violet-600 dark:text-violet-400 flex items-center justify-center">
                      <Icon className="w-4 h-4" />
                    </div>
                    <span
                      className={`text-[11px] font-mono ${
                        card.active
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {card.active ? 'Active' : 'Unavailable'}
                    </span>
                  </div>
                  <h4 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
                    {card.title}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    {card.desc}
                  </p>
                </div>
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-mono text-slate-400 truncate">{card.engine}</span>
                  <button
                    type="button"
                    onClick={() => navigateTo(card.page, card.toolId)}
                    className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <span>Open Tool</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 4: REQUIREMENTS, LIMITS & PRIVACY */}
      {activeTab === 'specs' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
            <h4 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
              Processing Engines & External Keys
            </h4>
            <ul className="space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <li>
                <strong>Document AI & Assistant:</strong> Gemini 4 Hydrogen + Ghostscript (`png16m`) + PDF.js + PDF-Lib run with the server&apos;s secured <code className="font-mono">GEMINI_API_KEY</code>.
              </li>
              <li>
                <strong>Upscaling, Restoration & Color:</strong> Sharp Lanczos3 resampling, deconvolution sharpening, and ImageMagick despeckle run locally in Cloud C++ pipelines.
              </li>
              <li>
                <strong>Background Removal:</strong> Studio Backdrop Alpha Cutout uses ImageMagick floodfill transparency locally; neural subject segmentation requires server <code className="font-mono">REMOVE_BG_API_KEY</code>.
              </li>
              <li>
                <strong>Generative Object Removal:</strong> Requires <code className="font-mono">CLIPDROP_API_KEY</code> or a billing-enabled generative key; returns HTTP 501 honestly when unconfigured.
              </li>
            </ul>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
            <h4 className="font-display font-semibold text-sm text-slate-900 dark:text-white">
              Usage Limits & Data Privacy
            </h4>
            <ul className="space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <li>
                <strong>Upload Ceiling:</strong> <span className="font-mono tabular-nums">{runtimeLimits.maxUploadSizeMb} MB</span> max per uploaded file; executable extensions are strictly blocked.
              </li>
              <li>
                <strong>PDF Page Caps:</strong> OCR & Searchable PDF process up to <span className="font-mono tabular-nums">12</span> pages per request at 150 DPI; Table Extraction processes up to <span className="font-mono tabular-nums">8</span> pages.
              </li>
              <li>
                <strong>Upscale Edge Ceiling:</strong> Scaled outputs are capped safely at <span className="font-mono tabular-nums">8,192 px</span> max edge while preserving aspect ratio.
              </li>
              <li>
                <strong>Ephemeral Storage & Keys:</strong> API keys stay strictly on the Node.js server. Output artifacts expire automatically after <span className="font-mono tabular-nums">{preferences.retentionMinutes}</span> minutes or immediately on download when Auto-Delete is enabled.
              </li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
