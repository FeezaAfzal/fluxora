import sharp, { type Sharp } from 'sharp';
import fs from 'fs';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import {
  UPLOAD_TEMP_DIR,
  ensureWorkspaceDirs,
  generateSecureId,
  replaceFileExtension,
} from '../config/security.ts';
import { saveOutputBuffer, type StoredArtifact } from '../services/storageService.ts';
import { compressImagePipeline } from './compressionEngine.ts';

const execFileAsync = promisify(execFile);

export type DimensionUnit = 'px' | 'in' | 'cm' | 'mm';
export type ImagePresetId =
  | 'original'
  | '4k'
  | '1080p'
  | '720p'
  | '480p'
  | 'square-1080'
  | 'story-1080'
  | 'og-1200';

export interface ImageProcessOptions {
  outputFormat: 'png' | 'jpg' | 'jpeg' | 'webp' | 'avif' | 'tiff';
  quality?: number;
  width?: number;
  height?: number;
  dimensionUnit?: DimensionUnit;
  dpi?: number;
  preserveAspectRatio?: boolean;
  lossless?: boolean;
  targetSizeBytes?: number;
  resolutionPreset?: ImagePresetId;
  enhanceMode?: 'balanced' | 'sharpen' | 'denoise' | 'color' | 'vivid';
  stripMetadata?: boolean;
  retentionMinutes?: number;
  signal?: AbortSignal;
}

export function isRemoveBgConfigured(): boolean {
  const k = process.env.REMOVE_BG_API_KEY?.trim();
  return Boolean(k && k.length > 8);
}

export function isClipdropConfigured(): boolean {
  const k = process.env.CLIPDROP_API_KEY?.trim();
  return Boolean(k && k.length > 8);
}

const MIME_BY_FORMAT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  tiff: 'image/tiff',
};

let cachedImBinary: string | null | undefined;

export async function findImageMagickBinary(): Promise<string | null> {
  if (cachedImBinary !== undefined) return cachedImBinary;
  for (const candidate of ['/usr/bin/convert', 'convert', '/usr/bin/magick', 'magick']) {
    try {
      await execFileAsync(candidate, ['-version'], { timeout: 2500 });
      cachedImBinary = candidate;
      return candidate;
    } catch {
      // try next candidate
    }
  }
  cachedImBinary = null;
  return null;
}

export async function checkImageMagickAvailable(): Promise<boolean> {
  return (await findImageMagickBinary()) !== null;
}

export function convertDimensionToPixels(
  value: number | undefined,
  unit: DimensionUnit = 'px',
  dpi = 96,
): number | undefined {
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

function resolvePresetSpec(
  preset?: string,
): { width?: number; height?: number; fit: 'inside' | 'cover'; ceilingOnly?: boolean } | null {
  switch (preset) {
    case '4k':
      return { height: 2160, fit: 'inside', ceilingOnly: true };
    case '1080p':
      return { height: 1080, fit: 'inside', ceilingOnly: true };
    case '720p':
      return { height: 720, fit: 'inside', ceilingOnly: true };
    case '480p':
      return { height: 480, fit: 'inside', ceilingOnly: true };
    case 'square-1080':
      return { width: 1080, height: 1080, fit: 'cover' };
    case 'story-1080':
      return { width: 1080, height: 1920, fit: 'cover' };
    case 'og-1200':
      return { width: 1200, height: 630, fit: 'cover' };
    default:
      return null;
  }
}

function isBmpOrHeic(buffer: Buffer, fileName: string): 'bmp' | 'heic' | 'svg' | null {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.bmp' || (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d)) {
    return 'bmp';
  }
  if (ext === '.heic' || ext === '.heif') {
    return 'heic';
  }
  if (buffer.length >= 12 && buffer.slice(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.slice(8, 12).toString('ascii').toLowerCase();
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'avif'].includes(brand) && brand !== 'avif') {
      return 'heic';
    }
  }
  if (ext === '.svg') {
    return 'svg';
  }
  const headText = buffer.slice(0, 256).toString('utf-8').trimStart();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return 'svg';
  }
  return null;
}

async function decodeWithImageMagick(
  inputBuffer: Buffer,
  originalFileName: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (signal?.aborted) {
    throw new Error('Operation cancelled by user.');
  }
  const bin = await findImageMagickBinary();
  if (!bin) {
    throw new Error(
      'HEIC/BMP decoding requires ImageMagick (convert) on the host, which is not available.',
    );
  }

  ensureWorkspaceDirs();
  const ext = path.extname(originalFileName).toLowerCase() || '.bin';
  const tempPath = path.join(UPLOAD_TEMP_DIR, `im_${generateSecureId()}${ext}`);
  fs.writeFileSync(tempPath, inputBuffer, { mode: 0o600 });

  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const child = spawn(bin, [tempPath, '-auto-orient', 'png:-'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];

      const onAbort = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        reject(new Error('Operation cancelled by user.'));
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      child.stdout.on('data', (chunk: Buffer) => outChunks.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => errChunks.push(chunk));
      child.on('error', (err) => {
        signal?.removeEventListener('abort', onAbort);
        reject(new Error(`ImageMagick failed to start: ${err.message}`));
      });
      child.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (code !== 0) {
          const stderr = Buffer.concat(errChunks).toString('utf-8').trim();
          reject(
            new Error(
              stderr
                ? `Could not decode "${originalFileName}": ${stderr.split('\n')[0]}`
                : `ImageMagick failed to decode "${originalFileName}" (exit ${code}).`,
            ),
          );
          return;
        }
        const out = Buffer.concat(outChunks);
        if (out.length === 0) {
          reject(new Error(`Decoded buffer for "${originalFileName}" is empty.`));
          return;
        }
        resolve(out);
      });
    });
  } finally {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // ignore cleanup error
    }
  }
}

export async function createSharpSource(
  inputBuffer: Buffer,
  originalFileName: string,
  dpi = 150,
  signal?: AbortSignal,
): Promise<{ pipeline: Sharp; sourceKind: string }> {
  if (!inputBuffer || inputBuffer.length === 0) {
    throw new Error(`"${originalFileName}" is empty (0 bytes).`);
  }

  const detected = isBmpOrHeic(inputBuffer, originalFileName);
  if (detected === 'bmp' || detected === 'heic') {
    const decodedPng = await decodeWithImageMagick(inputBuffer, originalFileName, signal);
    return {
      pipeline: sharp(decodedPng, { failOn: 'error' }),
      sourceKind: detected,
    };
  }

  if (detected === 'svg') {
    const density = Math.max(72, Math.min(600, Number.isFinite(dpi) ? dpi : 150));
    try {
      const pipe = sharp(inputBuffer, { density, failOn: 'error' });
      await pipe.metadata();
      return { pipeline: pipe, sourceKind: 'svg' };
    } catch {
      throw new Error(`"${originalFileName}" is not a valid SVG image.`);
    }
  }

  try {
    const pipe = sharp(inputBuffer, { failOn: 'none' }).rotate();
    const meta = await pipe.metadata();
    if (!meta.width || !meta.height) {
      throw new Error('Missing pixel dimensions');
    }
    return { pipeline: pipe, sourceKind: meta.format || 'raster' };
  } catch {
    // Fallback to ImageMagick in case format is BMP/HEIC with mismatched extension
    try {
      const decodedPng = await decodeWithImageMagick(inputBuffer, originalFileName, signal);
      return {
        pipeline: sharp(decodedPng, { failOn: 'error' }),
        sourceKind: 'imagemagick-fallback',
      };
    } catch {
      throw new Error(
        `Could not decode "${originalFileName}". The file appears corrupted, truncated, or uses an unsupported image encoding.`,
      );
    }
  }
}

export async function processImageBuffer(params: {
  inputBuffer: Buffer;
  originalFileName: string;
  options: ImageProcessOptions;
  isEnhancement?: boolean;
}) {
  const { inputBuffer, originalFileName, options, isEnhancement } = params;
  if (options.signal?.aborted) {
    throw new Error('Operation cancelled by user.');
  }

  const format = (options.outputFormat === 'jpeg' ? 'jpg' : options.outputFormat) as
    | 'png'
    | 'jpg'
    | 'webp'
    | 'avif'
    | 'tiff';
  if (!MIME_BY_FORMAT[format]) {
    throw new Error(`Unsupported image output format: ${format}`);
  }

  const effectiveDpi =
    options.dpi && Number.isFinite(options.dpi) ? Math.max(36, Math.min(1200, options.dpi)) : 96;

  const { pipeline: baseImage, sourceKind } = await createSharpSource(
    inputBuffer,
    originalFileName,
    sourceKindDpi(options.dpi, options.dimensionUnit),
    options.signal,
  );
  const meta = await baseImage.metadata();
  const origW = meta.width ?? 0;
  const origH = meta.height ?? 0;

  let pipeline = baseImage.clone();

  if (format === 'jpg' && meta.hasAlpha) {
    // Composite alpha transparency cleanly over white when exporting JPEG
    pipeline = pipeline.flatten({ background: '#ffffff' });
  }

  if (isEnhancement) {
    const mode = options.enhanceMode ?? 'balanced';
    if (mode === 'denoise') {
      pipeline = pipeline.median(3).sharpen({ sigma: 0.7 });
    } else if (mode === 'sharpen') {
      pipeline = pipeline.sharpen({ sigma: 1.5, m1: 1.2, m2: 2.5 });
    } else if (mode === 'color') {
      pipeline = pipeline
        .normalize()
        .modulate({ saturation: 1.25, brightness: 1.04 })
        .gamma(1.06)
        .sharpen({ sigma: 0.9 });
    } else if (mode === 'vivid') {
      pipeline = pipeline.normalize().modulate({ saturation: 1.15, brightness: 1.03 }).sharpen({ sigma: 1.0 });
    } else {
      pipeline = pipeline.normalize().sharpen({ sigma: 1.0 });
    }
  }

  const unit: DimensionUnit = options.dimensionUnit ?? 'px';
  const targetW = convertDimensionToPixels(options.width, unit, effectiveDpi);
  const targetH = convertDimensionToPixels(options.height, unit, effectiveDpi);

  if (targetW || targetH) {
    pipeline = pipeline.resize({
      width: targetW,
      height: targetH,
      fit: options.preserveAspectRatio === false ? 'fill' : 'inside',
      withoutEnlargement: false,
    });
  } else {
    const presetSpec = resolvePresetSpec(options.resolutionPreset);
    if (presetSpec) {
      if (presetSpec.ceilingOnly) {
        if (presetSpec.height && origH > presetSpec.height) {
          pipeline = pipeline.resize({
            height: presetSpec.height,
            fit: 'inside',
          });
        }
      } else {
        pipeline = pipeline.resize({
          width: presetSpec.width,
          height: presetSpec.height,
          fit: presetSpec.fit,
          position: 'centre',
        });
      }
    }
  }

  if (!options.stripMetadata && sourceKind !== 'svg') {
    pipeline = pipeline.keepMetadata();
  }

  const compression = await compressImagePipeline(pipeline, {
    format,
    quality: options.quality,
    lossless: options.lossless,
    targetSizeBytes: options.targetSizeBytes,
    signal: options.signal,
  });

  const outMeta = await sharp(compression.buffer).metadata();
  const outName = replaceFileExtension(originalFileName, format);
  const artifact: StoredArtifact = saveOutputBuffer({
    buffer: compression.buffer,
    fileName: outName,
    format,
    mimeType: MIME_BY_FORMAT[format],
    retentionMinutes: options.retentionMinutes,
  });

  const ratioPercent =
    inputBuffer.length > 0
      ? Number((((inputBuffer.length - compression.buffer.length) / inputBuffer.length) * 100).toFixed(1))
      : 0;

  return {
    artifact,
    outputDimensions: {
      width: outMeta.width ?? origW,
      height: outMeta.height ?? origH,
    },
    originalDimensions: {
      width: origW,
      height: origH,
    },
    compressionReport: {
      targetRequestedBytes: options.targetSizeBytes,
      targetAchieved: compression.targetAchieved,
      qualityUsed: compression.qualityUsed,
      originalDimensions: { width: origW, height: origH },
      outputDimensions: { width: outMeta.width ?? origW, height: outMeta.height ?? origH },
      ratioPercent,
      note: compression.note,
      suggestedAlternatives: compression.suggestedAlternatives,
    },
  };
}

function sourceKindDpi(dpi?: number, unit?: DimensionUnit): number {
  if (dpi && Number.isFinite(dpi) && dpi >= 72) return dpi;
  return unit === 'in' || unit === 'cm' || unit === 'mm' ? 150 : 150;
}

function parseFrameRange(rangeSpec: string | undefined, totalFrames: number): number[] {
  if (!rangeSpec || !rangeSpec.trim() || rangeSpec.trim().toLowerCase() === 'all') {
    const cap = Math.min(totalFrames, 60);
    return Array.from({ length: cap }, (_, i) => i);
  }
  const indices = new Set<number>();
  for (const part of rangeSpec.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes('-')) {
      const [rawStart, rawEnd] = token.split('-').map((s) => Number(s.trim()));
      if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawStart < 1 || rawEnd < rawStart) {
        throw new Error(`Invalid frame range segment: "${token}". Use e.g. 1-10 or 1, 3, 5.`);
      }
      for (let f = Math.max(1, rawStart); f <= Math.min(totalFrames, rawEnd); f++) {
        indices.add(f - 1);
      }
    } else {
      const single = Number(token);
      if (!Number.isFinite(single) || single < 1 || single > totalFrames) {
        throw new Error(`Frame ${token} is out of range (1–${totalFrames}).`);
      }
      indices.add(single - 1);
    }
  }
  if (indices.size === 0) {
    throw new Error('No valid GIF frames matched the specified selection.');
  }
  return Array.from(indices)
    .sort((a, b) => a - b)
    .slice(0, 60);
}

export async function extractGifFrames(params: {
  inputBuffer: Buffer;
  originalFileName: string;
  outputFormat: 'png' | 'jpg' | 'webp';
  quality?: number;
  frameRange?: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
}) {
  const { inputBuffer, originalFileName, outputFormat, quality = 90, frameRange, retentionMinutes, signal } =
    params;
  if (!inputBuffer || inputBuffer.length === 0) {
    throw new Error(`"${originalFileName}" is empty (0 bytes).`);
  }
  if (signal?.aborted) {
    throw new Error('Operation cancelled by user.');
  }

  let meta;
  try {
    meta = await sharp(inputBuffer, { animated: true, failOn: 'error' }).metadata();
  } catch {
    throw new Error(`Could not decode GIF frames from "${originalFileName}". Ensure it is a valid GIF file.`);
  }

  const totalFrames = Math.max(1, meta.pages ?? 1);
  const frameIndices = parseFrameRange(frameRange, totalFrames);
  const baseStem = path.basename(originalFileName, path.extname(originalFileName)) || 'frame';
  const fmt = outputFormat === 'jpg' || outputFormat === 'webp' ? outputFormat : 'png';
  const artifacts: StoredArtifact[] = [];

  for (const pageIdx of frameIndices) {
    if (signal?.aborted) {
      throw new Error('Operation cancelled by user.');
    }
    let framePipe = sharp(inputBuffer, { page: pageIdx, failOn: 'none' });
    if (fmt === 'jpg') {
      framePipe = framePipe.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true });
    } else if (fmt === 'webp') {
      framePipe = framePipe.webp({ quality });
    } else {
      framePipe = framePipe.png({ compressionLevel: 9 });
    }
    const frameBuf = await framePipe.toBuffer();
    const padded = String(pageIdx + 1).padStart(3, '0');
    artifacts.push(
      saveOutputBuffer({
        buffer: frameBuf,
        fileName: `${baseStem}_frame_${padded}.${fmt}`,
        format: fmt,
        mimeType: MIME_BY_FORMAT[fmt],
        retentionMinutes,
      }),
    );
  }

  return {
    totalFrames,
    extractedCount: artifacts.length,
    width: meta.width ?? 0,
    height: meta.pageHeight ?? meta.height ?? 0,
    artifacts,
  };
}

export async function inspectImageMetadata(inputBuffer: Buffer, originalFileName = 'image') {
  const { pipeline } = await createSharpSource(inputBuffer, originalFileName);
  const meta = await pipeline.metadata();
  return {
    format: meta.format ?? 'unknown',
    width: meta.width ?? null,
    height: meta.height ?? null,
    space: meta.space ?? null,
    channels: meta.channels ?? null,
    depth: meta.depth ?? null,
    density: meta.density ?? null,
    hasAlpha: Boolean(meta.hasAlpha),
    hasExif: Boolean(meta.exif),
    hasIccProfile: Boolean(meta.icc),
    hasXmp: Boolean(meta.xmp),
    orientation: meta.orientation ?? null,
  };
}

export async function upscaleImageBuffer(params: {
  inputBuffer: Buffer;
  originalFileName: string;
  scaleFactor?: 2 | 3 | 4;
  outputFormat?: 'png' | 'webp' | 'jpg';
  quality?: number;
  sharpenStrength?: 'subtle' | 'crisp' | 'strong';
  denoise?: boolean;
  retentionMinutes?: number;
  signal?: AbortSignal;
}) {
  const {
    inputBuffer,
    originalFileName,
    scaleFactor = 2,
    outputFormat = 'png',
    quality = 92,
    sharpenStrength = 'crisp',
    denoise = true,
    retentionMinutes,
    signal,
  } = params;

  if (signal?.aborted) {
    throw new Error('Operation cancelled by user.');
  }

  const fmt = outputFormat === 'jpg' || outputFormat === 'webp' ? outputFormat : 'png';
  const scale = scaleFactor === 4 ? 4 : scaleFactor === 3 ? 3 : 2;
  const { pipeline: baseImage } = await createSharpSource(inputBuffer, originalFileName, 150, signal);
  const meta = await baseImage.metadata();
  const origW = meta.width ?? 1;
  const origH = meta.height ?? 1;

  const MAX_EDGE = 8192;
  let targetW = Math.round(origW * scale);
  let targetH = Math.round(origH * scale);
  if (Math.max(targetW, targetH) > MAX_EDGE) {
    const ratio = MAX_EDGE / Math.max(targetW, targetH);
    targetW = Math.max(1, Math.round(targetW * ratio));
    targetH = Math.max(1, Math.round(targetH * ratio));
  }

  let pipe = baseImage.clone();
  if (fmt === 'jpg' && meta.hasAlpha) {
    pipe = pipe.flatten({ background: '#ffffff' });
  }
  if (denoise) {
    pipe = pipe.median(3);
  }
  pipe = pipe.resize({
    width: targetW,
    height: targetH,
    kernel: sharp.kernel.lanczos3,
    withoutEnlargement: false,
  });

  const sigma = sharpenStrength === 'strong' ? 1.8 : sharpenStrength === 'subtle' ? 0.8 : 1.3;
  pipe = pipe.sharpen({ sigma, m1: 1.2, m2: 2.6 }).normalize();

  const outBuf =
    fmt === 'jpg'
      ? await pipe.jpeg({ quality, mozjpeg: true }).toBuffer()
      : fmt === 'webp'
        ? await pipe.webp({ quality }).toBuffer()
        : await pipe.png({ compressionLevel: 8 }).toBuffer();

  const outMeta = await sharp(outBuf).metadata();
  const stem = path.basename(originalFileName, path.extname(originalFileName)) || 'upscaled';
  const artifact = saveOutputBuffer({
    buffer: outBuf,
    fileName: `${stem}_${scale}x.${fmt}`,
    format: fmt,
    mimeType: MIME_BY_FORMAT[fmt],
    retentionMinutes,
  });

  return {
    artifact,
    originalDimensions: { width: origW, height: origH },
    outputDimensions: { width: outMeta.width ?? targetW, height: outMeta.height ?? targetH },
  };
}

export async function restoreOldPhotoBuffer(params: {
  inputBuffer: Buffer;
  originalFileName: string;
  outputFormat?: 'png' | 'jpg' | 'webp';
  quality?: number;
  reduceSpeckle?: boolean;
  fixFade?: boolean;
  neutralizeSepia?: boolean;
  sharpenDetail?: boolean;
  retentionMinutes?: number;
  signal?: AbortSignal;
}) {
  const {
    inputBuffer,
    originalFileName,
    outputFormat = 'png',
    quality = 92,
    reduceSpeckle = true,
    fixFade = true,
    neutralizeSepia = true,
    sharpenDetail = true,
    retentionMinutes,
    signal,
  } = params;

  if (signal?.aborted) {
    throw new Error('Operation cancelled by user.');
  }

  const fmt = outputFormat === 'jpg' || outputFormat === 'webp' ? outputFormat : 'png';
  const { pipeline: baseImage } = await createSharpSource(inputBuffer, originalFileName, 150, signal);
  const meta = await baseImage.metadata();
  const origW = meta.width ?? 1;
  const origH = meta.height ?? 1;

  let workingPng: Buffer = await baseImage.clone().png().toBuffer();

  // Optional ImageMagick despeckle pass for physical dust & silvering specks
  if (reduceSpeckle) {
    const imBin = await findImageMagickBinary();
    if (imBin) {
      ensureWorkspaceDirs();
      const tempPath = path.join(UPLOAD_TEMP_DIR, `restore_${generateSecureId()}.png`);
      fs.writeFileSync(tempPath, workingPng, { mode: 0o600 });
      try {
        workingPng = await new Promise<Buffer>((resolve, reject) => {
          const child = spawn(imBin, [tempPath, '-despeckle', '-despeckle', 'png:-'], {
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          const out: Buffer[] = [];
          child.stdout.on('data', (c: Buffer) => out.push(c));
          child.on('error', reject);
          child.on('close', (code) => {
            const joined = Buffer.concat(out);
            if (code === 0 && joined.length > 0) resolve(joined);
            else resolve(workingPng);
          });
        });
      } catch {
        // continue gracefully with Sharp-only restoration
      } finally {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      }
    }
  }

  let pipe = sharp(workingPng);
  if (fmt === 'jpg') {
    pipe = pipe.flatten({ background: '#ffffff' });
  }
  if (reduceSpeckle) {
    pipe = pipe.median(3);
  }
  if (fixFade) {
    pipe = pipe.normalize().gamma(1.06);
  }
  if (neutralizeSepia) {
    pipe = pipe.modulate({ saturation: 0.78, brightness: 1.02 });
  }
  if (sharpenDetail) {
    pipe = pipe.sharpen({ sigma: 1.35, m1: 1.15, m2: 2.3 });
  }

  const outBuf =
    fmt === 'jpg'
      ? await pipe.jpeg({ quality, mozjpeg: true }).toBuffer()
      : fmt === 'webp'
        ? await pipe.webp({ quality }).toBuffer()
        : await pipe.png({ compressionLevel: 8 }).toBuffer();

  const outMeta = await sharp(outBuf).metadata();
  const stem = path.basename(originalFileName, path.extname(originalFileName)) || 'restored';
  const artifact = saveOutputBuffer({
    buffer: outBuf,
    fileName: `${stem}_restored.${fmt}`,
    format: fmt,
    mimeType: MIME_BY_FORMAT[fmt],
    retentionMinutes,
  });

  return {
    artifact,
    originalDimensions: { width: origW, height: origH },
    outputDimensions: { width: outMeta.width ?? origW, height: outMeta.height ?? origH },
  };
}

export async function removeImageBackground(params: {
  inputBuffer: Buffer;
  originalFileName: string;
  outputFormat?: 'png' | 'webp';
  mode?: 'backdrop-cutout' | 'removebg-api';
  fuzzPercent?: number;
  retentionMinutes?: number;
  signal?: AbortSignal;
}) {
  const {
    inputBuffer,
    originalFileName,
    outputFormat = 'png',
    mode = 'backdrop-cutout',
    fuzzPercent = 14,
    retentionMinutes,
    signal,
  } = params;

  if (signal?.aborted) {
    throw new Error('Operation cancelled by user.');
  }

  const fmt = outputFormat === 'webp' ? 'webp' : 'png';
  const { pipeline: baseImage } = await createSharpSource(inputBuffer, originalFileName, 150, signal);
  const meta = await baseImage.metadata();
  const origW = meta.width ?? 1;
  const origH = meta.height ?? 1;
  const stem = path.basename(originalFileName, path.extname(originalFileName)) || 'cutout';

  if (mode === 'removebg-api') {
    const apiKey = process.env.REMOVE_BG_API_KEY?.trim();
    if (!apiKey || apiKey.length <= 8) {
      throw new Error(
        '[HTTP_501] Remove.bg neural subject segmentation requires REMOVE_BG_API_KEY configured on the server. Switch Background Mode to "Studio Backdrop Alpha Cutout" to knock out solid or studio backgrounds locally with no external key.',
      );
    }

    const pngUpload = await baseImage.clone().png().toBuffer();
    const form = new FormData();
    form.append('image_file', new Blob([new Uint8Array(pngUpload)], { type: 'image/png' }), `${stem}.png`);
    form.append('size', 'auto');

    const resp = await fetch('https://api.remove.bg/v1.0/removebg', {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey },
      body: form,
      signal,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Remove.bg API returned HTTP ${resp.status}: ${errText.slice(0, 220)}`);
    }

    const rawCutout = Buffer.from(await resp.arrayBuffer());
    const finalBuf =
      fmt === 'webp'
        ? await sharp(rawCutout).webp({ quality: 92, alphaQuality: 100 }).toBuffer()
        : await sharp(rawCutout).png({ compressionLevel: 8 }).toBuffer();

    const outMeta = await sharp(finalBuf).metadata();
    const artifact = saveOutputBuffer({
      buffer: finalBuf,
      fileName: `${stem}_nobg.${fmt}`,
      format: fmt,
      mimeType: MIME_BY_FORMAT[fmt],
      retentionMinutes,
    });

    return {
      artifact,
      originalDimensions: { width: origW, height: origH },
      outputDimensions: { width: outMeta.width ?? origW, height: outMeta.height ?? origH },
      modeUsed: 'removebg-api' as const,
    };
  }

  // Local Studio Backdrop Alpha Cutout using ImageMagick floodfill from outer corners
  const imBin = await findImageMagickBinary();
  if (!imBin) {
    throw new Error('ImageMagick (convert) is required for local alpha floodfill background removal.');
  }

  ensureWorkspaceDirs();
  const normalizedPng = await baseImage.clone().ensureAlpha().png().toBuffer();
  const tempIn = path.join(UPLOAD_TEMP_DIR, `bg_${generateSecureId()}.png`);
  fs.writeFileSync(tempIn, normalizedPng, { mode: 0o600 });

  const clampedFuzz = Math.max(2, Math.min(45, Math.round(fuzzPercent)));
  const maxX = Math.max(0, origW - 1);
  const maxY = Math.max(0, origH - 1);

  const args = [
    tempIn,
    '-alpha',
    'set',
    '-fuzz',
    `${clampedFuzz}%`,
    '-fill',
    'none',
    '-draw',
    'color 0,0 floodfill',
  ];
  if (maxX > 0) {
    args.push('-draw', `color ${maxX},0 floodfill`);
  }
  if (maxY > 0) {
    args.push('-draw', `color 0,${maxY} floodfill`);
  }
  if (maxX > 0 && maxY > 0) {
    args.push('-draw', `color ${maxX},${maxY} floodfill`);
  }
  args.push('png:-');

  let alphaPng: Buffer;
  try {
    alphaPng = await new Promise<Buffer>((resolve, reject) => {
      const child = spawn(imBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];

      const onAbort = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        reject(new Error('Operation cancelled by user.'));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      child.stdout.on('data', (c: Buffer) => out.push(c));
      child.stderr.on('data', (c: Buffer) => err.push(c));
      child.on('error', (e) => {
        signal?.removeEventListener('abort', onAbort);
        reject(e);
      });
      child.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        const joined = Buffer.concat(out);
        if (code !== 0 || joined.length === 0) {
          const stderr = Buffer.concat(err).toString('utf-8').trim();
          reject(new Error(stderr || `ImageMagick background removal failed (exit ${code}).`));
          return;
        }
        resolve(joined);
      });
    });
  } finally {
    if (fs.existsSync(tempIn)) fs.unlinkSync(tempIn);
  }

  const finalBuf =
    fmt === 'webp'
      ? await sharp(alphaPng).ensureAlpha().webp({ quality: 92, alphaQuality: 100 }).toBuffer()
      : await sharp(alphaPng).ensureAlpha().png({ compressionLevel: 8 }).toBuffer();

  const outMeta = await sharp(finalBuf).metadata();
  const artifact = saveOutputBuffer({
    buffer: finalBuf,
    fileName: `${stem}_nobg.${fmt}`,
    format: fmt,
    mimeType: MIME_BY_FORMAT[fmt],
    retentionMinutes,
  });

  return {
    artifact,
    originalDimensions: { width: origW, height: origH },
    outputDimensions: { width: outMeta.width ?? origW, height: outMeta.height ?? origH },
    modeUsed: 'backdrop-cutout' as const,
  };
}
