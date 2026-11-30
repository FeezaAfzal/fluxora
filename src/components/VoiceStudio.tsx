import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  FileText,
  Loader2,
  Mic,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import type { JobStatus } from '../shared/engineContracts.ts';
import { clientJobManager } from '../services/jobManager.ts';
import type { ProcessingResultPayload, ToolDefinition } from '../shared/types.ts';
import { formatBytes, formatDurationMs } from '../utils/formatters.ts';
import { AudioWaveformPlayer } from './AudioWaveformPlayer.tsx';
import { MicrophoneRecorder } from './MicrophoneRecorder.tsx';
import { UniversalDropzone } from './UniversalDropzone.tsx';

interface VoiceStudioProps {
  tool: ToolDefinition;
}

interface VoiceOption {
  id: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  label: string;
  timbre: string;
}

interface SampleValidationResult {
  validated: boolean;
  speakerLabel: string;
  metrics: {
    durationSec: number;
    sampleRate: number;
    channels: number;
    codec: string;
    bitrateKbps: number | null;
    meanVolumeDb: number | null;
    maxVolumeDb: number | null;
  };
  warnings: string[];
  designSuggestion: {
    vocalSummary: string;
    recommendedStylePrompt: string;
    suggestedBaseVoice: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  } | null;
  externalCloningAvailable: boolean;
}

const VOICE_OPTIONS: VoiceOption[] = [
  { id: 'Kore', label: 'Kore', timbre: 'Clear & Composed Alto' },
  { id: 'Puck', label: 'Puck', timbre: 'Warm Conversational Tenor' },
  { id: 'Charon', label: 'Charon', timbre: 'Deep Authoritative Baritone' },
  { id: 'Fenrir', label: 'Fenrir', timbre: 'Crisp Energetic Mid-Range' },
  { id: 'Zephyr', label: 'Zephyr', timbre: 'Bright Expressive Soprano' },
];

const STYLE_PRESETS = [
  { label: 'Studio Narrator', prompt: 'Speak clearly with calm studio pacing and crisp diction.' },
  { label: 'Warm Podcast Host', prompt: 'Conversational, friendly podcast tone with natural breath pacing.' },
  { label: 'Broadcast News', prompt: 'Measured, authoritative news anchor cadence with clear emphasis.' },
  { label: 'Calm Instructor', prompt: 'Patient, articulate instructional delivery ideal for tutorials.' },
  { label: 'Energetic Promo', prompt: 'Upbeat, bright promotional voice with engaging inflection.' },
];

const VOICE_LANGUAGES = [
  'English',
  'Spanish',
  'French',
  'German',
  'Portuguese',
  'Italian',
  'Japanese',
  'Korean',
  'Hindi',
  'Arabic',
];

export function VoiceStudio({ tool }: VoiceStudioProps) {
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
  } = useWorkspace();

  const [textInput, setTextInput] = useState<string>(
    'Welcome to FLUXORA Studio. Every format works cleanly inside one intelligent workspace.',
  );
  const [outputFormat, setOutputFormat] = useState<'wav' | 'mp3'>('wav');
  const [voiceName, setVoiceName] = useState<VoiceOption['id']>('Kore');
  const [language, setLanguage] = useState<string>('English');
  const [stylePrompt, setStylePrompt] = useState<string>(STYLE_PRESETS[0].prompt);

  // Dual-speaker dialogue state
  const [speakerAName, setSpeakerAName] = useState('Alex');
  const [speakerAVoice, setSpeakerAVoice] = useState<VoiceOption['id']>('Puck');
  const [speakerAStyle, setSpeakerAStyle] = useState('Warm, inquisitive co-host');
  const [speakerBName, setSpeakerBName] = useState('Sam');
  const [speakerBVoice, setSpeakerBVoice] = useState<VoiceOption['id']>('Kore');
  const [speakerBStyle, setSpeakerBStyle] = useState('Thoughtful, articulate subject expert');
  const [dialogueLines, setDialogueLines] = useState<Array<{ speaker: 'A' | 'B'; text: string }>>([
    { speaker: 'A', text: 'Let us walk through how hybrid browser and cloud processing speeds up conversions.' },
    { speaker: 'B', text: '<breath> Right, lightweight image conversions finish on your device in milliseconds, while heavy media tasks stream to FFmpeg.' },
  ]);

  // Authorized Custom Voice workflow state
  const [sampleFiles, setSampleFiles] = useState<File[]>([]);
  const [showSampleRecorder, setShowSampleRecorder] = useState(false);
  const [consentAttested, setConsentAttested] = useState(false);
  const [speakerName, setSpeakerName] = useState('');
  const [validatingSample, setValidatingSample] = useState(false);
  const [validationResult, setValidationResult] = useState<SampleValidationResult | null>(null);
  const [customProvider, setCustomProvider] = useState<'gemini-voice-design' | 'external-cloning'>(
    'gemini-voice-design',
  );

  // Job state
  const [validationError, setValidationError] = useState<string | null>(null);
  const [processingError, setProcessingError] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus>('idle');
  const [stageLabel, setStageLabel] = useState('Ready');
  const [progressPercent, setProgressPercent] = useState<number | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessingResultPayload | null>(null);

  const isFavorite = preferences.favoriteToolIds.includes(tool.id);

  useEffect(() => {
    setOutputFormat(tool.defaultOutputFormat === 'mp3' ? 'mp3' : 'wav');
    setValidationError(null);
    setProcessingError(null);
    setJobStatus('idle');
    setStageLabel('Ready');
    setProgressPercent(null);
    setActiveJobId(null);
    setResult(null);
    setValidationResult(null);
  }, [tool.id, tool.defaultOutputFormat]);

  const samplePreviewUrl = useMemo(() => {
    if (!sampleFiles[0]) return null;
    return URL.createObjectURL(sampleFiles[0]);
  }, [sampleFiles]);

  useEffect(() => {
    return () => {
      if (samplePreviewUrl) URL.revokeObjectURL(samplePreviewUrl);
    };
  }, [samplePreviewUrl]);

  const handleLoadTxtScript = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const content = await f.text();
      if (content.trim()) {
        setTextInput(content.slice(0, 8000));
        setValidationError(null);
      }
    } catch {
      setValidationError('Could not read uploaded .txt script.');
    } finally {
      e.target.value = '';
    }
  };

  const handleValidateSample = async () => {
    setValidationError(null);
    setProcessingError(null);
    if (!sampleFiles[0]) {
      setValidationError('Step 1: Upload or record a voice sample first.');
      return;
    }
    if (!consentAttested) {
      setValidationError(
        'Step 2: Explicit speaker ownership or written permission confirmation is mandatory before validating a recording.',
      );
      return;
    }

    setValidatingSample(true);
    try {
      const form = new FormData();
      form.append('file', sampleFiles[0]);
      form.append('consentAttested', 'true');
      form.append('speakerName', speakerName.trim());

      const res = await fetch('/api/voice/validate-sample', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Voice sample validation failed.');
      }

      const validatedData = data as SampleValidationResult;
      setValidationResult(validatedData);

      // Automatically prefill matching Voice Design attributes when available
      if (validatedData.designSuggestion) {
        setVoiceName(validatedData.designSuggestion.suggestedBaseVoice);
        setStylePrompt(validatedData.designSuggestion.recommendedStylePrompt);
      }
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Validation failed.');
    } finally {
      setValidatingSample(false);
    }
  };

  const handleGenerateSpeech = async () => {
    setValidationError(null);
    setProcessingError(null);
    setResult(null);

    if (tool.id === 'ai-voice-design') {
      const cleanLines = dialogueLines.filter((l) => l.text.trim().length > 0);
      if (cleanLines.length < 2) {
        setValidationError('Dual-Speaker Dialogue requires at least 2 non-empty dialogue lines.');
        return;
      }
    } else if (!textInput.trim()) {
      setValidationError('Enter the script text you want synthesized.');
      return;
    }

    if (tool.id === 'ai-voice-custom') {
      if (!sampleFiles[0]) {
        setValidationError('Upload or record an authorized voice sample (Step 1).');
        return;
      }
      if (!consentAttested) {
        setValidationError('Confirm voice ownership / speaker permission (Step 2).');
        return;
      }
      if (!validationResult?.validated) {
        setValidationError('Validate your recording (Step 3) before generating audio.');
        return;
      }
    }

    const jobId = clientJobManager.createJobId();
    setActiveJobId(jobId);
    setJobStatus('uploading');
    setStageLabel('Preparing Gemini 3.8 TTS request');
    setProgressPercent(25);

    addActiveJob({
      id: jobId,
      toolId: tool.id,
      toolName: tool.name,
      fileName: sampleFiles[0]?.name || `${tool.id}.txt`,
      runtime: 'cloud',
      phase: 'uploading',
      progressPercent: 25,
      stageLabel: 'Synthesizing voice',
      startedAtMs: Date.now(),
    });

    const filesForJob = tool.id === 'ai-voice-custom' ? sampleFiles : [];
    const options: Record<string, unknown> =
      tool.id === 'ai-voice-design'
        ? {
            outputFormat,
            retentionMinutes: preferences.retentionMinutes,
            speakerAName,
            speakerAVoice,
            speakerAStyle,
            speakerBName,
            speakerBVoice,
            speakerBStyle,
            dialogueLines: dialogueLines.filter((l) => l.text.trim()),
          }
        : {
            outputFormat,
            retentionMinutes: preferences.retentionMinutes,
            text: textInput,
            voiceName,
            language,
            style: stylePrompt,
            consentAttested: tool.id === 'ai-voice-custom' ? consentAttested : undefined,
            provider: tool.id === 'ai-voice-custom' ? customProvider : undefined,
          };

    const startedAt = Date.now();
    try {
      const payload = await clientJobManager.execute({
        jobId,
        tool,
        files: filesForJob,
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

      updateActiveJob(jobId, {
        phase: 'completed',
        progressPercent: 100,
        stageLabel: 'Completed',
      });
      await recordToolUsed(tool.id);
      await recordCompletedJob(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Speech synthesis failed.';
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
          fileName: sampleFiles[0]?.name || `${tool.id}.txt`,
          sourceFormat: sampleFiles[0] ? sampleFiles[0].name.split('.').pop() || 'audio' : 'text',
          outputFormat,
          originalSizeBytes: sampleFiles[0]?.size || textInput.length,
          errorMessage: msg,
          durationMs: Date.now() - startedAt,
        });
      }
    } finally {
      setActiveJobId(null);
    }
  };

  const handleCancel = () => {
    if (activeJobId) clientJobManager.cancel(activeJobId);
  };

  const isRunning = jobStatus === 'uploading' || jobStatus === 'processing';

  return (
    <div className="space-y-6">
      {/* Voice Studio Header */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-medium">
              <span className="text-violet-600 dark:text-violet-400 font-semibold">AI Voice Studio</span>
              <span>·</span>
              <span>{tool.engineName}</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400">
                <Cloud className="w-3.5 h-3.5" />
                Server-Side AI Synthesis
              </span>
            </div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
              {tool.name}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
              {tool.shortDescription}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void toggleFavorite(tool.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium shrink-0 transition-colors ${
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

      {/* Gemini availability notice */}
      {capabilities && !capabilities.gemini && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex items-start gap-3 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
          <div>
            <p className="font-semibold">GEMINI_API_KEY not detected on server</p>
            <p className="mt-0.5 opacity-90">
              AI Voice speech synthesis executes strictly server-side using GEMINI_API_KEY. Set GEMINI_API_KEY in your environment Secrets to generate spoken audio.
            </p>
          </div>
        </div>
      )}

      {/* AUTHORIZED CUSTOM AI VOICE 8-STEP WORKFLOW */}
      {tool.id === 'ai-voice-custom' && (
        <div className="rounded-xl border border-violet-500/30 bg-white dark:bg-[#0F172A] p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-violet-500" />
                <span>Authorized Custom Voice Workflow</span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Follow steps 1–4 to authorize and validate a speaker recording before generating speech.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Step 1: Upload / Record Voice Sample */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  1. Upload or Record Voice Sample (10–30s recommended)
                </span>
                <button
                  type="button"
                  onClick={() => setShowSampleRecorder((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
                >
                  <Mic className="w-3.5 h-3.5 text-rose-500" />
                  <span>{showSampleRecorder ? 'Hide Recorder' : 'Record Mic'}</span>
                </button>
              </div>

              {showSampleRecorder && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3">
                  <MicrophoneRecorder
                    label="Record Speaker Sample"
                    onRecordingComplete={(f) => {
                      setSampleFiles([f]);
                      setValidationResult(null);
                      setShowSampleRecorder(false);
                    }}
                  />
                </div>
              )}

              <UniversalDropzone
                files={sampleFiles}
                onFilesChange={(next) => {
                  setSampleFiles(next);
                  setValidationResult(null);
                }}
                acceptedExtensions={tool.acceptedExtensions}
                multiple={false}
                maxFiles={1}
                maxSizeBytes={runtimeLimits.maxUploadSizeBytes}
                onValidationError={setValidationError}
              />

              {samplePreviewUrl && sampleFiles[0] && (
                <AudioWaveformPlayer
                  src={samplePreviewUrl}
                  title={sampleFiles[0].name}
                  subtitle={formatBytes(sampleFiles[0].size)}
                />
              )}
            </div>

            {/* Steps 2, 3 & 4: Consent Gate, Recording Validator & Honest Provider Selection */}
            <div className="space-y-4">
              {/* Step 2: Explicit Permission Confirmation */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 space-y-3">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  2. Explicit Voice Ownership & Permission Confirmation
                </p>
                <input
                  type="text"
                  value={speakerName}
                  onChange={(e) => setSpeakerName(e.target.value)}
                  placeholder="Authorized speaker full name or label (optional)"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                />
                <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer leading-relaxed">
                  <input
                    type="checkbox"
                    checked={consentAttested}
                    onChange={(e) => {
                      setConsentAttested(e.target.checked);
                      if (!e.target.checked) setValidationResult(null);
                    }}
                    className="mt-0.5 rounded accent-violet-600"
                  />
                  <span>
                    I solemnly attest that I own this voice or hold explicit written authorization from the speaker to analyze and synthesize speech from this recording.
                  </span>
                </label>
              </div>

              {/* Step 3: Validate Recording */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    3. Acoustic Stream & Quality Validation
                  </span>
                  <button
                    type="button"
                    disabled={validatingSample || !sampleFiles[0] || !consentAttested}
                    onClick={() => void handleValidateSample()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-45 text-white text-xs font-semibold transition-colors"
                  >
                    {validatingSample && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{validatingSample ? 'Validating...' : 'Validate Sample'}</span>
                  </button>
                </div>

                {validationResult && (
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>
                        Validated ({validationResult.metrics.durationSec.toFixed(1)}s ·{' '}
                        {validationResult.metrics.sampleRate} Hz ·{' '}
                        {validationResult.metrics.codec.toUpperCase()})
                      </span>
                    </div>
                    {validationResult.warnings.map((w) => (
                      <p key={w} className="text-amber-600 dark:text-amber-300 text-[11px]">
                        • {w}
                      </p>
                    ))}
                    {validationResult.designSuggestion && (
                      <div className="rounded-lg border border-violet-500/25 bg-violet-500/5 p-2.5 text-[11px] text-slate-700 dark:text-slate-300 space-y-1">
                        <p className="font-semibold text-violet-600 dark:text-violet-400">
                          Matched Base Persona: {validationResult.designSuggestion.suggestedBaseVoice}
                        </p>
                        <p>{validationResult.designSuggestion.vocalSummary}</p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Step 4: Honest Voice Provider Connection */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 space-y-2.5">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  4. Connect Speech Synthesis Provider
                </p>
                <div className="space-y-2">
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer text-xs">
                    <input
                      type="radio"
                      name="voiceProvider"
                      checked={customProvider === 'gemini-voice-design'}
                      onChange={() => setCustomProvider('gemini-voice-design')}
                      className="mt-0.5 accent-violet-600"
                    />
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        Gemini 3.8 Voice Design (Persona & Style Synthesis — Active)
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Synthesizes expressive speech matching the validated vocal brief & tone using built-in Gemini voices (not biometric voiceprint cloning).
                      </p>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer text-xs">
                    <input
                      type="radio"
                      name="voiceProvider"
                      checked={customProvider === 'external-cloning'}
                      onChange={() => setCustomProvider('external-cloning')}
                      className="mt-0.5 accent-violet-600"
                    />
                    <div className="flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold text-slate-900 dark:text-white">
                          External Biometric Voice Cloning API (ElevenLabs / Dedicated Endpoint)
                        </p>
                        <span
                          className={`font-mono text-[11px] ${
                            capabilities?.voiceCloningProvider
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {capabilities?.voiceCloningProvider
                            ? 'Configured'
                            : 'Credentials Required'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        True biometric cloning requires server-side third-party credentials (ELEVENLABS_API_KEY). FLUXORA never simulates voice cloning.
                      </p>
                    </div>
                  </label>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Script / Dialogue Editor & Voice Generation Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Script Editor or Dual-Speaker Dialogue Builder */}
        <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
          {tool.id === 'ai-voice-design' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Users className="w-4 h-4 text-violet-500" />
                  <span>Multi-Speaker Dialogue Builder</span>
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    setDialogueLines((prev) => [
                      ...prev,
                      {
                        speaker: prev[prev.length - 1]?.speaker === 'A' ? 'B' : 'A',
                        text: '',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-violet-500/50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Turn</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3.5">
                <div className="space-y-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-violet-600 dark:text-violet-400">
                    Speaker A
                  </span>
                  <input
                    type="text"
                    value={speakerAName}
                    onChange={(e) => setSpeakerAName(e.target.value)}
                    placeholder="Speaker A Name"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  />
                  <select
                    value={speakerAVoice}
                    onChange={(e) => setSpeakerAVoice(e.target.value as VoiceOption['id'])}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  >
                    {VOICE_OPTIONS.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label} — {v.timbre}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={speakerAStyle}
                    onChange={(e) => setSpeakerAStyle(e.target.value)}
                    placeholder="Speaker A Vocal Style"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  />
                </div>

                <div className="space-y-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                    Speaker B
                  </span>
                  <input
                    type="text"
                    value={speakerBName}
                    onChange={(e) => setSpeakerBName(e.target.value)}
                    placeholder="Speaker B Name"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  />
                  <select
                    value={speakerBVoice}
                    onChange={(e) => setSpeakerBVoice(e.target.value as VoiceOption['id'])}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  >
                    {VOICE_OPTIONS.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label} — {v.timbre}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={speakerBStyle}
                    onChange={(e) => setSpeakerBStyle(e.target.value)}
                    placeholder="Speaker B Vocal Style"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="space-y-2.5">
                {dialogueLines.map((line, idx) => (
                  <div key={idx} className="flex items-start gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setDialogueLines((prev) =>
                          prev.map((l, i) =>
                            i === idx ? { ...l, speaker: l.speaker === 'A' ? 'B' : 'A' } : l,
                          ),
                        )
                      }
                      className={`px-2.5 py-2 rounded-lg text-xs font-semibold shrink-0 border ${
                        line.speaker === 'A'
                          ? 'border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                          : 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                      }`}
                      title="Click to toggle speaker"
                    >
                      {line.speaker === 'A' ? speakerAName || 'A' : speakerBName || 'B'}
                    </button>
                    <textarea
                      rows={2}
                      value={line.text}
                      onChange={(e) =>
                        setDialogueLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, text: e.target.value } : l)),
                        )
                      }
                      placeholder="Enter dialogue line (supports cues like <breath>, <laugh>, |yeah|)"
                      className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-2 text-xs text-slate-900 dark:text-white"
                    />
                    {dialogueLines.length > 2 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDialogueLines((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="p-2 rounded-lg text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  {tool.id === 'ai-voice-custom'
                    ? '5. Script to Synthesize'
                    : 'Narration Script Editor'}
                </h2>
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-violet-500/50 cursor-pointer">
                  <FileText className="w-3.5 h-3.5 text-violet-500" />
                  <span>Load .TXT File</span>
                  <input
                    type="file"
                    accept=".txt,text/plain"
                    className="hidden"
                    onChange={(e) => void handleLoadTxtScript(e)}
                  />
                </label>
              </div>

              <textarea
                rows={8}
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="Enter text to synthesize into spoken studio audio..."
                className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 p-3.5 text-sm text-slate-900 dark:text-slate-100 leading-relaxed focus:outline-none focus:ring-2 focus:ring-violet-500/40"
              />
              <p className="text-[11px] font-mono text-slate-400 text-right">
                {textInput.length} / 8000 characters
              </p>
            </div>
          )}
        </div>

        {/* Right: Language, Voice Persona, Speaking Style & Export Controls */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-5">
          {tool.id !== 'ai-voice-design' && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                  {tool.id === 'ai-voice-custom' ? '6. Language & Base Voice Persona' : 'Spoken Language'}
                </label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                >
                  {VOICE_LANGUAGES.map((lang) => (
                    <option key={lang} value={lang}>
                      {lang}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-2">
                  Voice Character
                </label>
                <div className="grid grid-cols-1 gap-1.5">
                  {VOICE_OPTIONS.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setVoiceName(v.id)}
                      className={`px-3 py-2 rounded-lg border text-left flex items-center justify-between text-xs transition-colors ${
                        voiceName === v.id
                          ? 'border-violet-600 bg-violet-600/10 text-violet-700 dark:text-violet-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-violet-500/40'
                      }`}
                    >
                      <span className="font-semibold">{v.label}</span>
                      <span className="text-[11px] opacity-80">{v.timbre}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Speaking Style & Direction Prompt
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {STYLE_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setStylePrompt(preset.prompt)}
                      className={`px-2 py-1 rounded-md border text-[11px] transition-colors ${
                        stylePrompt === preset.prompt
                          ? 'border-violet-600 bg-violet-600 text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={stylePrompt}
                  onChange={(e) => setStylePrompt(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  placeholder="Describe pacing, warmth, and delivery..."
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-2">
              Export Format
            </label>
            <div className="flex gap-2">
              {(['wav', 'mp3'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => setOutputFormat(fmt)}
                  className={`flex-1 py-2 rounded-lg border text-xs font-mono font-semibold uppercase transition-colors ${
                    outputFormat === fmt
                      ? 'border-violet-600 bg-violet-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {fmt}
                </button>
              ))}
            </div>
          </div>

          {(validationError || processingError) && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
              <span>{validationError || processingError}</span>
            </div>
          )}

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
                <div className="h-full bg-gradient-to-r from-violet-600 to-blue-500 animate-pulse w-3/4" />
              </div>
            </div>
          )}

          <div className="flex items-center gap-2.5 pt-1">
            {!isRunning ? (
              <button
                type="button"
                onClick={() => void handleGenerateSpeech()}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-violet-600 to-blue-600 hover:from-violet-500 hover:to-blue-500 text-white text-sm font-semibold shadow-sm transition-all"
              >
                <Sparkles className="w-4 h-4" />
                <span>
                  {tool.id === 'ai-voice-custom'
                    ? 'Generate Authorized Voice Audio'
                    : `Synthesize ${outputFormat.toUpperCase()}`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleCancel}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300 text-sm font-semibold"
              >
                <XCircle className="w-4 h-4" />
                <span>Cancel</span>
              </button>
            )}

            <button
              type="button"
              disabled={isRunning}
              onClick={() => {
                setResult(null);
                setValidationError(null);
                setProcessingError(null);
              }}
              className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
              title="Clear output"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Generated Voice Output Player & Download */}
      {result && result.artifacts[0] && (
        <div className="rounded-xl border border-emerald-500/30 bg-white dark:bg-[#0F172A] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-500" />
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Synthesized Audio Ready
                </h3>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  {result.artifacts[0].format.toUpperCase()} · {formatBytes(result.outputSizeBytes)} ·{' '}
                  {formatDurationMs(result.durationMs)}
                </p>
              </div>
            </div>
            {result.artifacts[0].downloadUrl && (
              <a
                href={`${result.artifacts[0].downloadUrl}?autoDelete=${
                  preferences.autoDeleteAfterDownload ? 'true' : 'false'
                }`}
                download={result.artifacts[0].fileName}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Download {result.artifacts[0].format.toUpperCase()}</span>
              </a>
            )}
          </div>

          {result.artifacts[0].previewUrl && (
            <AudioWaveformPlayer
              src={result.artifacts[0].previewUrl}
              title={result.artifacts[0].fileName}
              subtitle={`${result.artifacts[0].format.toUpperCase()} · ${formatBytes(
                result.artifacts[0].sizeBytes,
              )}`}
            />
          )}
        </div>
      )}
    </div>
  );
}
