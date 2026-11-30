import type { Sharp } from 'sharp';

export interface CompressionRequest {
  format: 'png' | 'jpg' | 'webp' | 'avif' | 'tiff';
  quality?: number;
  lossless?: boolean;
  targetSizeBytes?: number;
  signal?: AbortSignal;
}

export interface CompressionSolveResult {
  buffer: Buffer;
  qualityUsed: number;
  targetAchieved: boolean;
  note: string;
  suggestedAlternatives?: string[];
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Operation cancelled by user.');
  }
}

export async function encodeWithFormat(
  pipeline: Sharp,
  format: 'png' | 'jpg' | 'webp' | 'avif' | 'tiff',
  quality: number,
  lossless: boolean,
): Promise<Buffer> {
  const cloned = pipeline.clone();
  const q = Math.max(5, Math.min(100, quality));
  switch (format) {
    case 'png':
      return cloned
        .png({
          compressionLevel: 9,
          palette: !lossless && q < 95,
          quality: lossless ? 100 : Math.max(10, q),
        })
        .toBuffer();
    case 'jpg':
      // JPEG is strictly lossy DCT compression; lossless mode is never claimed for JPEG
      return cloned.jpeg({ quality: q, mozjpeg: true }).toBuffer();
    case 'webp':
      return cloned.webp({ quality: q, lossless }).toBuffer();
    case 'avif':
      return cloned.avif({ quality: Math.max(10, q), lossless }).toBuffer();
    case 'tiff':
      return cloned.tiff({ quality: q, compression: lossless ? 'lzw' : 'jpeg' }).toBuffer();
    default:
      throw new Error(`Unsupported compression format: ${format}`);
  }
}

function buildAlternatives(format: string, lossless: boolean): string[] {
  const suggestions: string[] = [];
  if (lossless) {
    suggestions.push('Disable lossless mode to allow perceptual bitrate compression');
  }
  if (format === 'png' || format === 'tiff') {
    suggestions.push('Switch output format to WebP or AVIF for smaller file sizes');
  } else if (format === 'jpg') {
    suggestions.push('Switch output format to WebP or AVIF (~25–35% smaller at equivalent clarity)');
  }
  suggestions.push('Reduce output dimensions (e.g. 1080p, 720p, or lower pixel width/height)');
  return suggestions;
}

export async function compressImagePipeline(
  pipeline: Sharp,
  req: CompressionRequest,
): Promise<CompressionSolveResult> {
  throwIfAborted(req.signal);
  // JPEG cannot encode lossless pixels; never falsely report zero quality loss for JPEG
  const requestedLossless = Boolean(req.lossless);
  const isJpg = req.format === 'jpg';
  const effectiveLossless = requestedLossless && !isJpg;
  const jpgLossyCaveat =
    requestedLossless && isJpg
      ? ' Note: JPEG is inherently lossy; encoded at high 95% mozjpeg quality instead. Switch to PNG or WebP for true lossless preservation.'
      : '';

  const requestedQ = Math.max(5, Math.min(100, req.quality ?? 85));
  const qualityUsed = requestedLossless && isJpg ? Math.max(requestedQ, 95) : requestedQ;

  if (!req.targetSizeBytes || req.targetSizeBytes <= 0) {
    const buffer = await encodeWithFormat(pipeline, req.format, qualityUsed, effectiveLossless);
    throwIfAborted(req.signal);
    return {
      buffer,
      qualityUsed: effectiveLossless ? 100 : qualityUsed,
      targetAchieved: true,
      note: effectiveLossless
        ? `Encoded using lossless ${req.format.toUpperCase()} compression.`
        : `Encoded at ${qualityUsed}% quality.${jpgLossyCaveat}`,
    };
  }

  const targetBytes = req.targetSizeBytes;

  if (effectiveLossless) {
    const buffer = await encodeWithFormat(pipeline, req.format, 100, true);
    throwIfAborted(req.signal);
    const targetAchieved = buffer.length <= targetBytes;
    return {
      buffer,
      qualityUsed: 100,
      targetAchieved,
      note: targetAchieved
        ? `Lossless output met target ceiling (${Math.round(buffer.length / 1024)} KB).`
        : `Lossless ${req.format.toUpperCase()} compression cannot discard image data further; output is ${Math.round(buffer.length / 1024)} KB vs ${Math.round(targetBytes / 1024)} KB target.`,
      suggestedAlternatives: targetAchieved ? undefined : buildAlternatives(req.format, true),
    };
  }

  const low = 8;
  let searchLow = low;
  let searchHigh = 96;

  const minBuf = await encodeWithFormat(pipeline, req.format, low, false);
  throwIfAborted(req.signal);

  if (minBuf.length > targetBytes) {
    return {
      buffer: minBuf,
      qualityUsed: low,
      targetAchieved: false,
      note: `Target ${Math.round(targetBytes / 1024)} KB could not be reached at minimum usable quality (${low}%, output ${Math.round(minBuf.length / 1024)} KB).${jpgLossyCaveat}`,
      suggestedAlternatives: buildAlternatives(req.format, false),
    };
  }

  let bestBuf = minBuf;
  let bestQ = low;

  for (let iter = 0; iter < 6; iter++) {
    throwIfAborted(req.signal);
    const mid = Math.round((searchLow + searchHigh) / 2);
    const candidate = await encodeWithFormat(pipeline, req.format, mid, false);
    if (candidate.length <= targetBytes) {
      bestBuf = candidate;
      bestQ = mid;
      searchLow = mid + 1;
    } else {
      searchHigh = mid - 1;
    }
    if (searchLow > searchHigh) break;
  }

  return {
    buffer: bestBuf,
    qualityUsed: bestQ,
    targetAchieved: true,
    note: `Matched target ceiling at ${bestQ}% quality (${Math.round(bestBuf.length / 1024)} KB <= ${Math.round(targetBytes / 1024)} KB target).${jpgLossyCaveat}`,
  };
}
