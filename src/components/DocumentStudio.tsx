import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Info,
  Laptop,
  Loader2,
  Play,
  RotateCcw,
  Star,
  X,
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
import {
  renderPdfThumbnails,
  renderSinglePdfPagePreview,
  type PdfRenderedThumbnail,
} from '../engines/browser/pdfjsService.ts';
import type { ProcessingResultPayload, ToolDefinition } from '../shared/types.ts';
import { formatBytes, formatDurationMs } from '../utils/formatters.ts';
import { UniversalDropzone } from './UniversalDropzone.tsx';

interface DocumentStudioProps {
  tool: ToolDefinition;
}

type PdfCompressionPreset = 'screen' | 'ebook' | 'printer' | 'prepress' | 'structural';
type PdfPageSize = 'original' | 'a4' | 'letter';

function formatSelectedPagesToRange(pages: number[]): string {
  if (pages.length === 0) return '';
  const sorted = Array.from(new Set(pages)).sort((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i];
    } else {
      parts.push(start === end ? `${start}` : `${start}-${end}`);
      start = sorted[i];
      end = sorted[i];
    }
  }
  parts.push(start === end ? `${start}` : `${start}-${end}`);
  return parts.join(', ');
}

export function DocumentStudio({ tool }: DocumentStudioProps) {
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

  // Document-specific controls
  const [pageRange, setPageRange] = useState<string>('');
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [pageOrder, setPageOrder] = useState<number[]>([]);
  const [dpi, setDpi] = useState<number>(150);
  const [imageQuality, setImageQuality] = useState<number>(88);
  const [pdfAngle, setPdfAngle] = useState<90 | 180 | 270>(90);
  const [pdfPreset, setPdfPreset] = useState<PdfCompressionPreset>('ebook');
  const [pageSize, setPageSize] = useState<PdfPageSize>('original');
  const [txtFontSize, setTxtFontSize] = useState<number>(11);
  const [textInput, setTextInput] = useState<string>(
    'FLUXORA Document Studio\n\nPaste or upload plain text to generate a clean, paginated A4 or US Letter PDF document.',
  );

  // PDF.js visual inspection state
  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null);
  const [thumbnails, setThumbnails] = useState<PdfRenderedThumbnail[]>([]);
  const [loadingThumbs, setLoadingThumbs] = useState<boolean>(false);
  const [pdfInspectError, setPdfInspectError] = useState<string | null>(null);
  const [zoomedPage, setZoomedPage] = useState<{ page: number; dataUrl: string } | null>(null);
  const [loadingZoom, setLoadingZoom] = useState<boolean>(false);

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
    setPageRange('');
    setSelectedPages([]);
    setPageOrder([]);
    setZoomedPage(null);

    if (tool.id === 'txt-to-pdf' && pageSize === 'original') {
      setPageSize('a4');
    }

    if (droppedFileSeed && droppedFileSeed.length > 0) {
      setFiles(droppedFileSeed);
      setDroppedFileSeed(null);
    } else {
      setFiles([]);
    }
  }, [tool.id, tool.defaultOutputFormat]);

  // Render PDF.js thumbnails whenever a single PDF is active
  const primaryPdfFile = useMemo(() => {
    if (files.length !== 1) return null;
    const f = files[0];
    if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
      return f;
    }
    return null;
  }, [files]);

  useEffect(() => {
    if (!primaryPdfFile) {
      setPdfPageCount(null);
      setThumbnails([]);
      setPdfInspectError(null);
      setPageOrder([]);
      setSelectedPages([]);
      return;
    }

    const controller = new AbortController();
    setLoadingThumbs(true);
    setPdfInspectError(null);

    renderPdfThumbnails({
      file: primaryPdfFile,
      maxWidth: 160,
      maxPages: 36,
      signal: controller.signal,
    })
      .then(({ pageCount, thumbnails: thumbs }) => {
        if (controller.signal.aborted) return;
        setPdfPageCount(pageCount);
        setThumbnails(thumbs);
        const initialOrder = Array.from({ length: pageCount }, (_, i) => i + 1);
        setPageOrder(initialOrder);
        if (tool.id === 'pdf-extract') {
          setSelectedPages([1]);
          setPageRange('1');
        } else {
          setSelectedPages([]);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setPdfPageCount(null);
        setThumbnails([]);
        setPdfInspectError(err instanceof Error ? err.message : 'Unable to inspect PDF.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingThumbs(false);
      });

    return () => controller.abort();
  }, [primaryPdfFile, tool.id]);

  const preferCloudReason = useMemo(() => {
    if (tool.id === 'pdf-compress' && pdfPreset !== 'structural') {
      return `Cloud Ghostscript (/${pdfPreset}) active for true image downsampling & PDF compression.`;
    }
    return undefined;
  }, [tool.id, pdfPreset]);

  const routing = useMemo(
    () =>
      resolveExecutionRuntime({
        tool,
        files,
        outputFormat,
        preference: localExecPref,
        browserMaxMb: browserMaxFileMb,
        preferCloudReason,
      }),
    [tool, files, outputFormat, localExecPref, browserMaxFileMb, preferCloudReason],
  );

  const detectedSourceFormat = useMemo(() => {
    if (files.length === 0) return tool.id === 'txt-to-pdf' ? 'TEXT' : '—';
    return Array.from(
      new Set(files.map((f) => (f.name.split('.').pop() || 'file').toUpperCase())),
    ).join(' + ');
  }, [files, tool.id]);

  const totalInputBytes = files.reduce((sum, f) => sum + f.size, 0);
  const isRunning =
    jobStatus === 'validating' || jobStatus === 'uploading' || jobStatus === 'processing';

  const supportsPageSelection = [
    'pdf-to-png',
    'pdf-to-jpg',
    'pdf-to-webp',
    'pdf-to-txt',
    'pdf-split',
    'pdf-extract',
    'pdf-rotate',
  ].includes(tool.id);

  const toggleThumbnailPage = (pageNum: number) => {
    const next = selectedPages.includes(pageNum)
      ? selectedPages.filter((p) => p !== pageNum)
      : [...selectedPages, pageNum];
    setSelectedPages(next);
    setPageRange(formatSelectedPagesToRange(next));
  };

  const moveOrderIndex = (idx: number, direction: -1 | 1) => {
    const target = idx + direction;
    if (target < 0 || target >= pageOrder.length) return;
    const next = [...pageOrder];
    [next[idx], next[target]] = [next[target], next[idx]];
    setPageOrder(next);
  };

  const handleOpenZoomPreview = async (pageNum: number) => {
    if (!primaryPdfFile) return;
    setLoadingZoom(true);
    try {
      const dataUrl = await renderSinglePdfPagePreview(primaryPdfFile, pageNum, 780);
      setZoomedPage({ page: pageNum, dataUrl });
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Preview render failed.');
    } finally {
      setLoadingZoom(false);
    }
  };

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

    if (pdfInspectError) {
      setValidationError(pdfInspectError);
      return;
    }

    setJobStatus('validating');
    setStageLabel('Validating document inputs');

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

    if (tool.id === 'pdf-extract' && !pageRange.trim()) {
      setValidationError('Select at least one page or enter a page range (e.g. 1-3, 5).');
      setJobStatus('idle');
      setStageLabel('Ready');
      return;
    }

    const jobId = clientJobManager.createJobId();
    const startedAt = Date.now();
    const labelName = files[0]?.name || `${tool.name} text`;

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

    const effectivePageSize: PdfPageSize =
      tool.id === 'txt-to-pdf' && pageSize === 'original' ? 'a4' : pageSize;

    const options: Record<string, unknown> = {
      outputFormat,
      retentionMinutes: preferences.retentionMinutes,
      pageRange,
      pageOrder: tool.id === 'pdf-reorder' ? pageOrder : undefined,
      dpi,
      quality: imageQuality,
      angle: pdfAngle,
      pdfPreset,
      pageSize: effectivePageSize,
      fontSize: txtFontSize,
      text: tool.id === 'txt-to-pdf' && files.length === 0 ? textInput : undefined,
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
      const msg = err instanceof Error ? err.message : 'Document processing failed.';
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
        sourceFormat: files[0]?.name.split('.').pop() || 'txt',
        outputFormat,
        originalSizeBytes: totalInputBytes,
        errorMessage: msg,
        durationMs: Date.now() - startedAt,
      });
    } finally {
      setActiveJobId(null);
    }
  };

  // Planned / External-Service Office Converters
  if (tool.integrationStatus === 'planned') {
    const isOfficeAvailable = Boolean(capabilities?.libreoffice);
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Office Conversion Adapter · {tool.engineName}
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
              External Service Required — Compatible Integration Prepared
            </p>
            <p className="text-slate-600 dark:text-slate-300">
              {tool.plannedReason ||
                'This conversion adapter is wired cleanly on the backend (officeEngine.ts) and awaits an external LibreOffice headless worker.'}
            </p>
            <p className="text-xs font-mono text-slate-500 dark:text-slate-400 pt-1">
              Host Worker Detection: {isOfficeAvailable ? 'LibreOffice Detected' : 'soffice binary not installed'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
          <div>
            <p className="text-slate-500 dark:text-slate-400">Accepted Inputs</p>
            <p className="font-mono text-slate-900 dark:text-white mt-1">
              {tool.acceptedExtensions.join(', ')}
            </p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Target Format</p>
            <p className="font-mono text-slate-900 dark:text-white mt-1">
              {tool.outputFormats.map((f) => f.toUpperCase()).join(', ')}
            </p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Backend Module</p>
            <p className="font-mono text-slate-900 dark:text-white mt-1">
              server/engines/officeEngine.ts
            </p>
          </div>
        </div>
      </div>
    );
  }

  const allowsSampleImage = ['png-to-pdf', 'jpg-to-pdf', 'images-to-pdf'].includes(tool.id);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 sm:p-6 space-y-6">
      {/* Tool Header */}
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

      {/* Upload Dropzone + Optional Text Composer for TXT to PDF */}
      <div className="space-y-4">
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

        {tool.id === 'txt-to-pdf' && files.length === 0 && (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Or Type / Paste Plain Text Directly
            </label>
            <textarea
              rows={5}
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder="Enter text to format as a multi-page PDF..."
              className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/40"
            />
          </div>
        )}
      </div>

      {/* PDF.js Inspection Error (Encrypted / Corrupted PDF) */}
      {pdfInspectError && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 flex items-start gap-3 text-sm text-red-700 dark:text-red-300">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-semibold">PDF Inspection Failed</p>
            <p>{pdfInspectError}</p>
          </div>
        </div>
      )}

      {/* Live PDF.js Page Thumbnails & Interactive Selector / Reorderer */}
      {primaryPdfFile && !pdfInspectError && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs">
              <FileText className="w-4 h-4 text-violet-500" />
              <span className="font-semibold text-slate-900 dark:text-white">
                PDF.js Document Preview
              </span>
              {pdfPageCount !== null && (
                <span className="font-mono text-slate-500 dark:text-slate-400">
                  · {pdfPageCount} {pdfPageCount === 1 ? 'page' : 'pages'}
                  {pdfPageCount > 36 ? ' (showing first 36 thumbnails)' : ''}
                </span>
              )}
            </div>

            {supportsPageSelection && pdfPageCount && (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    const all = Array.from({ length: pdfPageCount }, (_, i) => i + 1);
                    setSelectedPages(all);
                    setPageRange(`1-${pdfPageCount}`);
                  }}
                  className="text-violet-600 dark:text-violet-400 hover:underline font-medium"
                >
                  Select All
                </button>
                <span className="text-slate-400">·</span>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPages([]);
                    setPageRange('');
                  }}
                  className="text-slate-500 dark:text-slate-400 hover:underline"
                >
                  Clear
                </button>
              </div>
            )}

            {tool.id === 'pdf-reorder' && pageOrder.length > 1 && (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setPageOrder([...pageOrder].reverse())}
                  className="text-violet-600 dark:text-violet-400 hover:underline font-medium"
                >
                  Reverse Order
                </button>
                <span className="text-slate-400">·</span>
                <button
                  type="button"
                  onClick={() =>
                    setPageOrder(Array.from({ length: pageOrder.length }, (_, i) => i + 1))
                  }
                  className="text-slate-500 dark:text-slate-400 hover:underline"
                >
                  Reset
                </button>
              </div>
            )}
          </div>

          {loadingThumbs ? (
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 py-4">
              <Loader2 className="w-4 h-4 animate-spin text-violet-500" />
              <span>Rendering PDF page thumbnails via PDF.js...</span>
            </div>
          ) : tool.id === 'pdf-reorder' ? (
            <div className="space-y-2">
              <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                Output sequence: {pageOrder.join(', ')}
              </p>
              <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-2.5 max-h-72 overflow-y-auto pr-1">
                {pageOrder.map((pageNum, idx) => {
                  const thumb = thumbnails.find((t) => t.pageNumber === pageNum);
                  return (
                    <div
                      key={`${pageNum}-${idx}`}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-1.5 flex flex-col items-center gap-1.5"
                    >
                      {thumb ? (
                        <img
                          src={thumb.dataUrl}
                          alt={`Page ${pageNum}`}
                          className="w-full h-24 object-contain bg-white rounded"
                        />
                      ) : (
                        <div className="w-full h-24 flex items-center justify-center bg-slate-100 dark:bg-slate-900 rounded text-xs font-mono text-slate-500">
                          P.{pageNum}
                        </div>
                      )}
                      <div className="flex items-center justify-between w-full px-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveOrderIndex(idx, -1)}
                          aria-label={`Move page ${pageNum} earlier`}
                          className="p-0.5 text-slate-500 hover:text-slate-900 dark:hover:text-white disabled:opacity-30"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                        </button>
                        <span className="text-[11px] font-mono font-semibold text-slate-700 dark:text-slate-200">
                          #{pageNum}
                        </span>
                        <button
                          type="button"
                          disabled={idx === pageOrder.length - 1}
                          onClick={() => moveOrderIndex(idx, 1)}
                          aria-label={`Move page ${pageNum} later`}
                          className="p-0.5 text-slate-500 hover:text-slate-900 dark:hover:text-white disabled:opacity-30"
                        >
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-2.5 max-h-64 overflow-y-auto pr-1">
              {thumbnails.map((thumb) => {
                const isSelected = selectedPages.includes(thumb.pageNumber);
                return (
                  <div
                    key={thumb.pageNumber}
                    className={`group relative rounded-lg border p-1.5 transition-colors bg-white dark:bg-slate-950 ${
                      isSelected
                        ? 'border-violet-500 ring-2 ring-violet-500/25'
                        : 'border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        supportsPageSelection
                          ? toggleThumbnailPage(thumb.pageNumber)
                          : void handleOpenZoomPreview(thumb.pageNumber)
                      }
                      className="w-full block text-left"
                    >
                      <img
                        src={thumb.dataUrl}
                        alt={`Page ${thumb.pageNumber}`}
                        className="w-full h-24 object-contain bg-white rounded"
                      />
                      <p className="text-[11px] font-mono text-center text-slate-600 dark:text-slate-300 mt-1">
                        Page {thumb.pageNumber}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenZoomPreview(thumb.pageNumber)}
                      title={`Inspect page ${thumb.pageNumber}`}
                      className="absolute top-2 right-2 p-1 rounded bg-slate-900/75 text-white opacity-0 group-hover:opacity-100 transition-opacity"
                    >
                      <Eye className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Zoom Preview Modal / Drawer */}
      {(zoomedPage || loadingZoom) && (
        <div className="rounded-xl border border-violet-500/30 bg-slate-50 dark:bg-slate-950 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-mono font-semibold text-slate-700 dark:text-slate-200">
              {loadingZoom ? 'Rendering high-resolution page...' : `PDF.js Live Render · Page ${zoomedPage?.page}`}
            </span>
            <button
              type="button"
              onClick={() => setZoomedPage(null)}
              className="p-1 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          {zoomedPage && (
            <div className="max-h-[420px] overflow-auto flex justify-center bg-slate-200/50 dark:bg-slate-900 rounded-lg p-3">
              <img
                src={zoomedPage.dataUrl}
                alt={`Zoomed page ${zoomedPage.page}`}
                className="max-w-full rounded shadow-sm"
              />
            </div>
          )}
        </div>
      )}

      {/* Format & Hybrid Runtime Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
        <div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">Source Format</p>
          <p className="font-mono text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
            {detectedSourceFormat}
            {totalInputBytes > 0 ? ` · ${formatBytes(totalInputBytes)}` : ''}
            {pdfPageCount ? ` · ${pdfPageCount}p` : ''}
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
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300'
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

      {/* Document Tool Controls */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {supportsPageSelection && (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Page Selection {tool.id === 'pdf-extract' ? '(Required)' : '(Optional · Blank = All)'}
            </label>
            <input
              type="text"
              value={pageRange}
              onChange={(e) => setPageRange(e.target.value)}
              placeholder="e.g. 1-3, 5"
              className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white"
            />
          </div>
        )}

        {(tool.id === 'pdf-to-png' || tool.id === 'pdf-to-jpg' || tool.id === 'pdf-to-webp') && (
          <>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Image Resolution (DPI)
              </label>
              <select
                value={dpi}
                onChange={(e) => setDpi(Number(e.target.value))}
                className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
              >
                <option value={72}>72 DPI (Web Draft)</option>
                <option value={150}>150 DPI (Standard)</option>
                <option value={200}>200 DPI (Crisp Document)</option>
                <option value={300}>300 DPI (Print High-Res)</option>
              </select>
            </div>

            {(tool.id === 'pdf-to-jpg' || tool.id === 'pdf-to-webp') && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
                  <span>Output Quality</span>
                  <span className="font-mono text-slate-900 dark:text-white">{imageQuality}%</span>
                </div>
                <input
                  type="range"
                  min={25}
                  max={100}
                  value={imageQuality}
                  onChange={(e) => setImageQuality(Number(e.target.value))}
                  className="w-full accent-violet-600 mt-2"
                />
              </div>
            )}
          </>
        )}

        {tool.id === 'pdf-rotate' && (
          <div className="space-y-1.5 sm:col-span-2">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Rotation Angle
            </label>
            <div className="flex flex-wrap gap-2">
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

        {tool.id === 'pdf-compress' && (
          <div className="space-y-1.5 sm:col-span-2">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              PDF Compression Preset
            </label>
            <select
              value={pdfPreset}
              onChange={(e) => setPdfPreset(e.target.value as PdfCompressionPreset)}
              className="h-9 w-full max-w-md px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
            >
              <option value="ebook">Balanced 150 DPI (/ebook · Cloud Ghostscript)</option>
              <option value="screen">Maximum Compression 72 DPI (/screen · Cloud Ghostscript)</option>
              <option value="printer">High Quality 300 DPI (/printer · Cloud Ghostscript)</option>
              <option value="structural">Lossless Stream Compaction (Browser pdf-lib)</option>
            </select>
          </div>
        )}

        {['png-to-pdf', 'jpg-to-pdf', 'images-to-pdf'].includes(tool.id) && (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              PDF Page Sizing
            </label>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(e.target.value as PdfPageSize)}
              className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
            >
              <option value="original">Match Each Image Dimensions</option>
              <option value="a4">Fit to A4 Portrait</option>
              <option value="letter">Fit to US Letter Portrait</option>
            </select>
          </div>
        )}

        {tool.id === 'txt-to-pdf' && (
          <>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Page Size
              </label>
              <select
                value={pageSize === 'letter' ? 'letter' : 'a4'}
                onChange={(e) => setPageSize(e.target.value as PdfPageSize)}
                className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
              >
                <option value="a4">A4 (210 × 297 mm)</option>
                <option value="letter">US Letter (8.5 × 11 in)</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Body Font Size (pt)
              </label>
              <input
                type="number"
                min={9}
                max={20}
                value={txtFontSize}
                onChange={(e) => setTxtFontSize(Number(e.target.value) || 11)}
                className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white"
              />
            </div>
          </>
        )}
      </div>

      {/* Validation & Error Banners */}
      {(validationError || processingError) && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 flex items-start gap-3 text-sm text-red-700 dark:text-red-300">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <p className="font-semibold">Document Error</p>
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

      {/* Action Footer & Progress */}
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
                <span>Convert Document</span>
              </>
            )}
          </button>
        </div>
      </div>

      {isRunning && (
        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div
            className={`h-full transition-all duration-150 ${
              progressPercent === null ? 'w-full bg-blue-500 animate-pulse' : 'bg-violet-600'
            }`}
            style={progressPercent !== null ? { width: `${progressPercent}%` } : undefined}
          />
        </div>
      )}

      {/* Results, Multi-Page Image Gallery, PDF Preview, Extracted TXT & Downloads */}
      {result && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-5 h-5 shrink-0" />
              <div>
                <span className="font-display font-semibold text-base block">
                  Document Conversion Completed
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
            <p className="text-xs text-slate-700 dark:text-slate-300">
              <span className="font-semibold">Compression Summary: </span>
              {result.compressionReport.note}
            </p>
          )}

          {/* Rendered Page Gallery for PDF to PNG / JPG / WebP */}
          {result.artifacts.length > 0 && result.artifacts[0].mimeType.startsWith('image/') && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Rendered Page Output ({result.artifacts.length} image
                {result.artifacts.length === 1 ? '' : 's'})
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[420px] overflow-y-auto pr-1">
                {result.artifacts.map((art) => (
                  <div
                    key={art.fileId}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-2 space-y-2"
                  >
                    {art.previewUrl && (
                      <img
                        src={art.previewUrl}
                        alt={art.fileName}
                        className="w-full h-44 object-contain bg-slate-100 dark:bg-slate-900 rounded"
                      />
                    )}
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono truncate text-slate-700 dark:text-slate-300">
                        {art.fileName}
                      </span>
                      <a
                        href={`${art.downloadUrl}${result.runtime === 'cloud' && preferences.autoDeleteAfterDownload ? '?autoDelete=true' : ''}`}
                        download={art.fileName}
                        className="text-violet-600 dark:text-violet-400 font-semibold shrink-0 hover:underline"
                      >
                        Save
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Embedded PDF Preview */}
          {result.artifacts[0]?.mimeType === 'application/pdf' && result.artifacts[0].previewUrl && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Output PDF Preview
              </p>
              <iframe
                title="Output PDF preview"
                src={result.artifacts[0].previewUrl}
                className="w-full h-80 rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
              />
            </div>
          )}

          {/* Extracted Text Preview */}
          {result.textOutput && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Extracted Text Output
              </p>
              <pre className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-xs font-mono text-slate-800 dark:text-slate-200 max-h-64 overflow-auto whitespace-pre-wrap">
                {result.textOutput}
              </pre>
            </div>
          )}

          {/* Downloadable Artifacts List */}
          <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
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
                    {art.format.toUpperCase()} · {formatBytes(art.sizeBytes)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {art.previewUrl && (
                    <a
                      href={art.previewUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Preview</span>
                    </a>
                  )}
                  <a
                    href={`${art.downloadUrl}${result.runtime === 'cloud' && preferences.autoDeleteAfterDownload ? '?autoDelete=true' : ''}`}
                    download={art.fileName}
                    className="h-8 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
