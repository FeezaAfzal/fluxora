import type {
  ExecutionPreference,
  ExecutionRuntime,
  ProgressEvent,
  ValidationResult,
} from '../shared/engineContracts.ts';
import type { ProcessingResultPayload, ToolDefinition } from '../shared/types.ts';
import { runBrowserDocumentEngine } from '../engines/browser/browserDocumentEngine.ts';
import { runBrowserImageEngine } from '../engines/browser/browserImageEngine.ts';
import { runBrowserUtilityEngine } from '../engines/browser/browserUtilityEngine.ts';
import { runBrowserVideoEngine } from '../engines/browser/browserVideoEngine.ts';
import { submitCloudProcessingJob } from './processingClient.ts';

export const DEFAULT_BROWSER_MAX_MB = 8;

export interface RoutingDecision {
  runtime: ExecutionRuntime;
  reason: string;
  canRunInBrowser: boolean;
}

export function resolveExecutionRuntime(params: {
  tool: ToolDefinition;
  files: File[];
  outputFormat: string;
  preference: ExecutionPreference;
  browserMaxMb?: number;
  preferCloudReason?: string;
}): RoutingDecision {
  const {
    tool,
    files,
    outputFormat,
    preference,
    browserMaxMb = DEFAULT_BROWSER_MAX_MB,
    preferCloudReason,
  } = params;
  const totalBytes = files.reduce((s, f) => s + f.size, 0);
  const thresholdBytes = browserMaxMb * 1024 * 1024;
  const outFmt = outputFormat.toLowerCase();

  const cloudOnlyInputExt = files.find((f) => {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    return ['heic', 'heif', 'bmp', 'tiff', 'tif', 'avif'].includes(ext);
  });

  if (cloudOnlyInputExt && tool.category === 'images') {
    const ext = (cloudOnlyInputExt.name.split('.').pop() || 'file').toUpperCase();
    return {
      runtime: 'cloud',
      canRunInBrowser: false,
      reason: `${ext} input decoding requires Cloud Sharp + ImageMagick Engine.`,
    };
  }

  const browserSupportedForFormat =
    Boolean(tool.supportsBrowserExecution) &&
    (!tool.browserOutputFormats ||
      tool.browserOutputFormats.includes(outFmt === 'jpeg' ? 'jpg' : outFmt));

  if (!browserSupportedForFormat) {
    return {
      runtime: 'cloud',
      canRunInBrowser: false,
      reason: tool.supportsBrowserExecution
        ? `${outFmt.toUpperCase()} encoding uses Cloud ${tool.engineName}.`
        : `Requires server-side ${tool.engineName}.`,
    };
  }

  if (preference === 'cloud') {
    return {
      runtime: 'cloud',
      canRunInBrowser: true,
      reason: 'Cloud server processing selected by user.',
    };
  }

  if (preference === 'browser') {
    return {
      runtime: 'browser',
      canRunInBrowser: true,
      reason: 'Local browser processing selected by user (zero upload).',
    };
  }

  if (tool.category === 'video') {
    return {
      runtime: 'cloud',
      canRunInBrowser: true,
      reason:
        preferCloudReason ||
        'Auto-routed to Cloud FFmpeg (switch to Browser for local WebM canvas capture under 90s).',
    };
  }

  if (preferCloudReason) {
    return {
      runtime: 'cloud',
      canRunInBrowser: true,
      reason: preferCloudReason,
    };
  }

  // Auto Hybrid mode: lightweight files run locally in browser; large files run in cloud
  if (totalBytes <= thresholdBytes) {
    return {
      runtime: 'browser',
      canRunInBrowser: true,
      reason: `Auto-routed to Browser Device (${(totalBytes / (1024 * 1024)).toFixed(2)} MB <= ${browserMaxMb} MB threshold).`,
    };
  }

  return {
    runtime: 'cloud',
    canRunInBrowser: true,
    reason: `Auto-routed to Cloud Server (${(totalBytes / (1024 * 1024)).toFixed(2)} MB > ${browserMaxMb} MB browser threshold).`,
  };
}

export function validateToolInputs(
  tool: ToolDefinition,
  files: File[],
  textInput: string,
  maxUploadBytes: number,
): ValidationResult {
  if (
    tool.id === 'txt-to-pdf' ||
    tool.id === 'ai-doc-summarize' ||
    tool.id === 'ai-doc-translate'
  ) {
    if (files.length === 0 && !textInput.trim()) {
      return {
        valid: false,
        error:
          tool.id === 'txt-to-pdf'
            ? 'Upload a .txt file or enter plain text to generate a PDF.'
            : 'Upload a document file (PDF/TXT/MD) or paste text before running.',
        totalBytes: 0,
      };
    }
    if (files.length > 0) {
      if (files[0].size === 0) {
        return {
          valid: false,
          error: `"${files[0].name}" is empty (0 bytes) and cannot be processed.`,
          totalBytes: 0,
        };
      }
      if (files[0].size > maxUploadBytes) {
        return {
          valid: false,
          error: `"${files[0].name}" exceeds the configured ${Math.round(maxUploadBytes / (1024 * 1024))} MB limit.`,
          totalBytes: files[0].size,
        };
      }
      return { valid: true, totalBytes: files[0].size };
    }
    return { valid: true, totalBytes: new Blob([textInput]).size };
  }

  if (tool.inputKind === 'text-input') {
    if (!textInput.trim()) {
      return { valid: false, error: 'Please enter text or a URL before processing.', totalBytes: 0 };
    }
    return { valid: true, totalBytes: new Blob([textInput]).size };
  }

  if (tool.inputKind === 'single-file' || tool.inputKind === 'multi-file') {
    if (files.length === 0) {
      return { valid: false, error: 'Select or drop at least one file before starting.', totalBytes: 0 };
    }
    if (tool.id === 'pdf-merge' && files.length < 2) {
      return { valid: false, error: 'PDF Merge requires at least 2 PDF files.', totalBytes: 0 };
    }
    if (tool.id === 'audio-merge' && files.length < 2) {
      return { valid: false, error: 'Audio Merge requires at least 2 audio tracks.', totalBytes: 0 };
    }
    if (tool.id === 'video-merge' && files.length < 2) {
      return { valid: false, error: 'Video Merge requires at least 2 video files.', totalBytes: 0 };
    }
    let totalBytes = 0;
    for (const f of files) {
      if (f.size === 0) {
        return {
          valid: false,
          error: `"${f.name}" is empty (0 bytes) and cannot be processed.`,
          totalBytes,
        };
      }
      if (f.size > maxUploadBytes) {
        return {
          valid: false,
          error: `"${f.name}" exceeds the configured ${Math.round(maxUploadBytes / (1024 * 1024))} MB limit.`,
          totalBytes,
        };
      }
      totalBytes += f.size;
    }
    return { valid: true, totalBytes };
  }

  return { valid: true, totalBytes: 0 };
}

class ClientJobManager {
  private controllers = new Map<string, AbortController>();

  createJobId(): string {
    return `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  async execute(params: {
    jobId: string;
    tool: ToolDefinition;
    files: File[];
    extraFiles?: Record<string, File | File[]>;
    options: Record<string, unknown>;
    runtime: ExecutionRuntime;
    onProgress: (event: ProgressEvent) => void;
  }): Promise<ProcessingResultPayload> {
    const { jobId, tool, files, extraFiles, options, runtime, onProgress } = params;
    const controller = new AbortController();
    this.controllers.set(jobId, controller);

    try {
      if (runtime === 'browser') {
        const context = { jobId, signal: controller.signal, onProgress };
        if (tool.category === 'images') {
          return await runBrowserImageEngine({
            toolId: tool.id,
            toolName: tool.name,
            files,
            options,
            context,
          });
        }
        if (tool.category === 'documents') {
          return await runBrowserDocumentEngine({
            toolId: tool.id,
            toolName: tool.name,
            files,
            options,
            context,
          });
        }
        if (tool.category === 'utilities') {
          return await runBrowserUtilityEngine({
            toolId: tool.id,
            toolName: tool.name,
            files,
            options,
            context,
          });
        }
        if (tool.category === 'video') {
          return await runBrowserVideoEngine({
            toolId: tool.id,
            toolName: tool.name,
            files,
            extraFiles,
            options,
            context,
          });
        }
      }

      // Cloud Server Execution
      return await submitCloudProcessingJob({
        jobId,
        toolId: tool.id,
        files,
        extraFiles,
        options,
        signal: controller.signal,
        onUploadProgress: (pct) => {
          onProgress({
            jobId,
            status: 'uploading',
            percent: pct,
            stageLabel: `Uploading to Cloud Engine (${pct}%)`,
            runtime: 'cloud',
          });
        },
        onServerProcessing: (pct, stage) => {
          onProgress({
            jobId,
            status: 'processing',
            percent: pct ?? null,
            stageLabel: stage || `Running ${tool.engineName} on Cloud Server`,
            runtime: 'cloud',
          });
        },
      });
    } finally {
      this.controllers.delete(jobId);
    }
  }

  cancel(jobId: string): boolean {
    const ctrl = this.controllers.get(jobId);
    if (!ctrl) return false;
    ctrl.abort(new Error('Operation cancelled by user.'));
    this.controllers.delete(jobId);
    return true;
  }
}

export const clientJobManager = new ClientJobManager();
