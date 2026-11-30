import type { EngineExecutionContext } from '../../shared/engineContracts.ts';
import type { ProcessedFileArtifact, ProcessingResultPayload } from '../../shared/types.ts';

function replaceExt(fileName: string, newExt: string): string {
  const idx = fileName.lastIndexOf('.');
  const stem = idx > 0 ? fileName.slice(0, idx) : fileName;
  return `${stem}.${newExt}`;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('Operation cancelled by user.');
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Browser failed to encode image as ${mimeType}.`));
        } else {
          resolve(blob);
        }
      },
      mimeType,
      quality,
    );
  });
}

function resolvePresetSpec(
  preset?: string,
): { width?: number; height?: number; mode: 'ceiling' | 'cover' } | null {
  switch (preset) {
    case '4k':
      return { height: 2160, mode: 'ceiling' };
    case '1080p':
      return { height: 1080, mode: 'ceiling' };
    case '720p':
      return { height: 720, mode: 'ceiling' };
    case '480p':
      return { height: 480, mode: 'ceiling' };
    case 'square-1080':
      return { width: 1080, height: 1080, mode: 'cover' };
    case 'story-1080':
      return { width: 1080, height: 1920, mode: 'cover' };
    case 'og-1200':
      return { width: 1200, height: 630, mode: 'cover' };
    default:
      return null;
  }
}

function convertUnitToPixels(value: number | undefined, unit: string, dpi: number): number | undefined {
  if (!value || !Number.isFinite(value) || value <= 0) return undefined;
  const effectiveDpi = Math.max(36, Math.min(1200, Number.isFinite(dpi) ? dpi : 96));
  let px: number;
  switch (unit) {
    case 'in':
      px = value * effectiveDpi;
      break;
    case 'cm':
      px = (value / 2.54) * effectiveDpi;
      break;
    case 'mm':
      px = (value / 25.4) * effectiveDpi;
      break;
    case 'px':
    default:
      px = value;
      break;
  }
  return Math.max(1, Math.min(16000, Math.round(px)));
}

function buildAlternatives(format: string, lossless: boolean): string[] {
  const list: string[] = [];
  if (lossless) {
    list.push('Disable lossless mode to enable perceptual bitrate compression');
  }
  if (format === 'png') {
    list.push('Switch output format to WebP or JPG for smaller file sizes');
  } else if (format === 'jpg') {
    list.push('Switch output format to WebP (~25% smaller at equivalent clarity)');
  }
  list.push('Reduce output dimensions (e.g. 1080p, 720p, or lower custom width/height)');
  return list;
}

export async function runBrowserImageEngine(params: {
  toolId: string;
  toolName: string;
  files: File[];
  options: Record<string, unknown>;
  context: EngineExecutionContext;
}): Promise<ProcessingResultPayload> {
  const { toolId, toolName, files, options, context } = params;
  const { jobId, signal, onProgress } = context;
  const startedAt = Date.now();

  const rawFmt = String(options.outputFormat || 'webp').toLowerCase();
  const format = rawFmt === 'jpeg' ? 'jpg' : rawFmt;
  const mimeByFmt: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    webp: 'image/webp',
  };
  const mimeType = mimeByFmt[format];
  if (!mimeType) {
    throw new Error(`Format "${format}" requires Cloud Sharp Engine.`);
  }

  for (const f of files) {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    if (['heic', 'heif', 'bmp', 'tiff', 'tif', 'avif'].includes(ext)) {
      throw new Error(`Input format ".${ext}" requires Cloud ImageMagick/Sharp Engine.`);
    }
    if (f.size === 0) {
      throw new Error(`"${f.name}" is empty (0 bytes) and cannot be processed.`);
    }
  }

  const artifacts: ProcessedFileArtifact[] = [];
  let totalInputBytes = 0;
  let totalOutputBytes = 0;
  let lastCompressionReport: ProcessingResultPayload['compressionReport'];

  const targetSizeVal = Number(options.targetSizeValue || 0);
  const targetSizeUnit = options.targetSizeUnit === 'MB' ? 'MB' : 'KB';
  const targetSizeBytes =
    options.compressionEnabled && targetSizeVal > 0
      ? Math.round(targetSizeVal * (targetSizeUnit === 'MB' ? 1024 * 1024 : 1024))
      : undefined;

  const requestedLossless = Boolean(options.lossless);
  const isJpg = format === 'jpg';
  const effectiveLossless = requestedLossless && !isJpg && format === 'png';
  const jpgLossyCaveat =
    requestedLossless && isJpg
      ? ' Note: JPEG is inherently lossy; encoded at high 95% quality instead. Choose PNG for lossless preservation.'
      : '';

  const requestedQuality = Math.max(5, Math.min(100, Number(options.quality ?? 85)));
  const effectiveQuality = requestedLossless && isJpg ? Math.max(requestedQuality, 95) : requestedQuality;
  const preserveAspect = options.preserveAspectRatio !== false;
  const dimUnit = typeof options.dimensionUnit === 'string' ? options.dimensionUnit : 'px';
  const dpi = Number(options.dpi || 96);
  const reqW = convertUnitToPixels(options.width ? Number(options.width) : undefined, dimUnit, dpi);
  const reqH = convertUnitToPixels(options.height ? Number(options.height) : undefined, dimUnit, dpi);
  const presetSpec = resolvePresetSpec(
    typeof options.resolutionPreset === 'string' ? options.resolutionPreset : undefined,
  );
  const retentionMinutes =
    typeof options.retentionMinutes === 'number' ? options.retentionMinutes : 60;

  for (let i = 0; i < files.length; i++) {
    throwIfAborted(signal);
    const file = files[i];
    totalInputBytes += file.size;

    onProgress?.({
      jobId,
      status: 'processing',
      percent: Math.round(((i + 0.1) / files.length) * 100),
      stageLabel: `Decoding ${file.name} on device`,
      runtime: 'browser',
    });

    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error(`Browser could not decode "${file.name}". Ensure it is a valid, uncorrupted image.`);
    }
    throwIfAborted(signal);

    const origW = bitmap.width;
    const origH = bitmap.height;

    let outW = origW;
    let outH = origH;
    let srcX = 0;
    let srcY = 0;
    let srcW = origW;
    let srcH = origH;

    if (reqW && reqH) {
      if (preserveAspect) {
        const scale = Math.min(reqW / origW, reqH / origH);
        outW = Math.max(1, Math.round(origW * scale));
        outH = Math.max(1, Math.round(origH * scale));
      } else {
        outW = Math.max(1, Math.round(reqW));
        outH = Math.max(1, Math.round(reqH));
      }
    } else if (reqW) {
      outW = Math.max(1, Math.round(reqW));
      outH = preserveAspect ? Math.max(1, Math.round((origH * outW) / origW)) : origH;
    } else if (reqH) {
      outH = Math.max(1, Math.round(reqH));
      outW = preserveAspect ? Math.max(1, Math.round((origW * outH) / origH)) : origW;
    } else if (presetSpec) {
      if (presetSpec.mode === 'ceiling' && presetSpec.height && origH > presetSpec.height) {
        outH = presetSpec.height;
        outW = Math.max(1, Math.round((origW * outH) / origH));
      } else if (presetSpec.mode === 'cover' && presetSpec.width && presetSpec.height) {
        outW = presetSpec.width;
        outH = presetSpec.height;
        const targetRatio = outW / outH;
        const srcRatio = origW / origH;
        if (srcRatio > targetRatio) {
          srcW = Math.round(origH * targetRatio);
          srcX = Math.round((origW - srcW) / 2);
        } else {
          srcH = Math.round(origW / targetRatio);
          srcY = Math.round((origH - srcH) / 2);
        }
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      throw new Error('Could not initialize 2D Canvas context in browser.');
    }

    if (format === 'jpg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, outW, outH);
    }
    ctx.drawImage(bitmap, srcX, srcY, srcW, srcH, 0, 0, outW, outH);
    bitmap.close();

    onProgress?.({
      jobId,
      status: 'processing',
      percent: Math.round(((i + 0.6) / files.length) * 100),
      stageLabel: `Encoding ${format.toUpperCase()} on device`,
      runtime: 'browser',
    });

    let outBlob: Blob;
    let qualityUsed = effectiveLossless || format === 'png' ? 100 : effectiveQuality;
    let targetAchieved = true;
    let suggestedAlternatives: string[] | undefined;
    let note =
      format === 'png' || effectiveLossless
        ? 'Encoded losslessly locally via browser Canvas.'
        : `Encoded locally at ${qualityUsed}% quality.${jpgLossyCaveat}`;

    if (targetSizeBytes && targetSizeBytes > 0) {
      if (format === 'png' || effectiveLossless) {
        outBlob = await canvasToBlob(canvas, mimeType, 1);
        targetAchieved = outBlob.size <= targetSizeBytes;
        note = targetAchieved
          ? `Browser lossless output met target ceiling (${Math.round(outBlob.size / 1024)} KB).`
          : `Lossless ${format.toUpperCase()} Canvas output is ${Math.round(outBlob.size / 1024)} KB vs ${Math.round(targetSizeBytes / 1024)} KB target.`;
        if (!targetAchieved) {
          suggestedAlternatives = buildAlternatives(format, true);
        }
      } else {
        let low = 8;
        let high = 96;
        const minBlob = await canvasToBlob(canvas, mimeType, low / 100);
        throwIfAborted(signal);

        if (minBlob.size > targetSizeBytes) {
          outBlob = minBlob;
          qualityUsed = low;
          targetAchieved = false;
          note = `Target ${Math.round(targetSizeBytes / 1024)} KB could not be reached at minimum usable browser quality (${low}%, output ${Math.round(minBlob.size / 1024)} KB).${jpgLossyCaveat}`;
          suggestedAlternatives = buildAlternatives(format, false);
        } else {
          let bestBlob = minBlob;
          let bestQ = low;
          for (let iter = 0; iter < 6; iter++) {
            throwIfAborted(signal);
            const mid = Math.round((low + high) / 2);
            const candidate = await canvasToBlob(canvas, mimeType, mid / 100);
            if (candidate.size <= targetSizeBytes) {
              bestBlob = candidate;
              bestQ = mid;
              low = mid + 1;
            } else {
              high = mid - 1;
            }
            if (low > high) break;
          }
          outBlob = bestBlob;
          qualityUsed = bestQ;
          targetAchieved = true;
          note = `Matched target ceiling locally at ${bestQ}% quality (${Math.round(outBlob.size / 1024)} KB <= ${Math.round(targetSizeBytes / 1024)} KB).${jpgLossyCaveat}`;
        }
      }
    } else {
      outBlob = await canvasToBlob(
        canvas,
        mimeType,
        format === 'png' || effectiveLossless ? undefined : qualityUsed / 100,
      );
    }

    throwIfAborted(signal);

    const outName = replaceExt(file.name, format);
    const objectUrl = URL.createObjectURL(outBlob);
    const fileId = `local_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`;

    totalOutputBytes += outBlob.size;
    artifacts.push({
      fileId,
      fileName: outName,
      format,
      mimeType,
      sizeBytes: outBlob.size,
      downloadUrl: objectUrl,
      previewUrl: objectUrl,
      expiresAtMs: Date.now() + retentionMinutes * 60 * 1000,
      runtime: 'browser',
      blob: outBlob,
    });

    const ratioPercent =
      file.size > 0 ? Number((((file.size - outBlob.size) / file.size) * 100).toFixed(1)) : 0;

    lastCompressionReport = {
      targetRequestedBytes: targetSizeBytes,
      targetAchieved,
      qualityUsed,
      originalDimensions: { width: origW, height: origH },
      outputDimensions: { width: outW, height: outH },
      ratioPercent,
      note,
      suggestedAlternatives,
    };
  }

  onProgress?.({
    jobId,
    status: 'completed',
    percent: 100,
    stageLabel: 'Completed on browser device',
    runtime: 'browser',
  });

  const primary = files[0];
  return {
    jobId,
    toolId,
    toolName,
    category: 'images',
    runtime: 'browser',
    sourceFileName: files.length > 1 ? `${files.length} images (${primary.name})` : primary.name,
    sourceFormat: primary.name.split('.').pop()?.toLowerCase() || 'image',
    outputFormat: format,
    originalSizeBytes: totalInputBytes,
    outputSizeBytes: totalOutputBytes,
    durationMs: Date.now() - startedAt,
    artifacts,
    compressionReport: lastCompressionReport,
  };
}
