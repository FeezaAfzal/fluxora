import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import {
  UPLOAD_TEMP_DIR,
  ensureWorkspaceDirs,
  generateSecureId,
  replaceFileExtension,
  safeUnlink,
} from '../config/security.ts';
import { saveOutputFromPath, type StoredArtifact } from '../services/storageService.ts';
import { inspectAudioBuffer } from './audioEngine.ts';
import { transcribeAudioWithGemini } from './aiEngine.ts';

const MIME_BY_VIDEO_FORMAT: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  gif: 'image/gif',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

const FONT_DIR = '/usr/share/fonts/truetype/dejavu';
const FONT_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const FONT_REGULAR = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';

export interface VideoInspectionReport {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
  bitrateKbps: number | null;
}

export type VideoAspectRatio = '16:9' | '9:16' | '1:1';
export type VideoResolutionTier = '480p' | '720p' | '1080p';
export type WaveformVisualStyle = 'line' | 'p2p' | 'cline' | 'bars' | 'spectrum' | 'vectorscope';

export function checkFfmpegAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', ['-version']);
    proc.on('error', () => resolve(false));
    proc.on('close', (code) => resolve(code === 0));
  });
}

function parseFrameRate(raw: string | undefined): number {
  if (!raw || !raw.includes('/')) return Number(raw) || 0;
  const [num, den] = raw.split('/').map(Number);
  if (!den || !Number.isFinite(num / den)) return 0;
  return Number((num / den).toFixed(2));
}

export async function inspectVideoBuffer(
  inputBuffer: Buffer,
  originalName: string,
): Promise<VideoInspectionReport> {
  ensureWorkspaceDirs();
  const tempId = generateSecureId();
  const ext = path.extname(originalName) || '.mp4';
  const inputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_probe${ext}`);
  fs.writeFileSync(inputPath, inputBuffer, { mode: 0o600 });

  try {
    const raw = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration,bit_rate:stream=codec_type,codec_name,width,height,r_frame_rate', '-of', 'json', inputPath],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(raw);
    const streams = (parsed.streams || []) as Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
    }>;
    const vStream = streams.find((s) => s.codec_type === 'video');
    const aStream = streams.find((s) => s.codec_type === 'audio');

    if (!vStream) {
      throw new Error('Uploaded file does not contain a readable video or animated frame stream.');
    }

    const durationSec = Number(parsed.format?.duration || 0);
    const bitRateRaw = Number(parsed.format?.bit_rate || 0);

    return {
      durationSec: Number.isFinite(durationSec) ? Number(durationSec.toFixed(2)) : 0,
      width: Number(vStream.width || 0),
      height: Number(vStream.height || 0),
      fps: parseFrameRate(vStream.r_frame_rate),
      videoCodec: vStream.codec_name || 'unknown',
      audioCodec: aStream?.codec_name || null,
      hasAudio: Boolean(aStream),
      bitrateKbps: bitRateRaw > 0 ? Math.round(bitRateRaw / 1000) : null,
    };
  } catch (err) {
    throw new Error(
      err instanceof Error
        ? `Could not read video metadata: ${err.message}`
        : 'Invalid or corrupted video file.',
    );
  } finally {
    safeUnlink(inputPath);
  }
}

function spawnFfmpegVideo(
  args: string[],
  options?: {
    signal?: AbortSignal;
    totalDurationSec?: number;
    onProgress?: (percent: number) => void;
  },
): Promise<void> {
  return new Promise((resolve, reject) => {
    const signal = options?.signal;
    if (signal?.aborted) {
      reject(new Error('Operation cancelled by user.'));
      return;
    }

    const fullArgs = ['-y', '-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1', ...args];
    const proc = spawn('ffmpeg', fullArgs);
    let stderr = '';
    let stdoutBuf = '';

    const onAbort = () => {
      proc.kill('SIGTERM');
      reject(new Error('Operation cancelled by user.'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (chunk) => {
      if (!options?.onProgress || !options?.totalDurationSec || options.totalDurationSec <= 0) {
        return;
      }
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('out_time_ms=')) {
          const us = Number(line.slice('out_time_ms='.length).trim());
          if (Number.isFinite(us) && us > 0) {
            const pct = Math.min(98, Math.max(2, Math.round((us / 1_000_000 / options.totalDurationSec) * 100)));
            options.onProgress(pct);
          }
        }
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(`FFmpeg video invocation failed: ${err.message}`));
    });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (code === 0) {
        options?.onProgress?.(100);
        resolve();
      } else {
        reject(new Error(stderr.trim() || `Video FFmpeg exited with status ${code}`));
      }
    });
  });
}

function appendVideoContainerCodecArgs(args: string[], format: string, crf: number, hasAudio: boolean): void {
  if (format === 'webm') {
    args.push('-c:v', 'libvpx-vp9', '-crf', String(crf), '-b:v', '0');
    if (hasAudio) args.push('-c:a', 'libopus', '-b:a', '128k');
  } else if (format === 'avi') {
    args.push('-c:v', 'mpeg4', '-q:v', '5');
    if (hasAudio) args.push('-c:a', 'libmp3lame', '-b:a', '192k');
  } else if (format === 'mkv') {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-pix_fmt', 'yuv420p');
    if (hasAudio) args.push('-c:a', 'aac', '-b:a', '192k');
  } else {
    // MP4 & MOV share H.264 + AAC + faststart cleanly
    args.push(
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      String(crf),
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
    );
    if (hasAudio) args.push('-c:a', 'aac', '-b:a', '192k');
  }
}

export async function processVideoFile(params: {
  toolId: string;
  inputBuffer: Buffer;
  originalName: string;
  outputFormat: string;
  bitrate?: string;
  crf?: number;
  startTime?: string;
  durationSec?: string;
  maxHeight?: number;
  targetWidth?: number;
  targetHeight?: number;
  fps?: number;
  audioMode?: 'keep' | 'remove' | 'replace';
  replacementAudioBuffer?: Buffer;
  replacementAudioName?: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<StoredArtifact> {
  ensureWorkspaceDirs();
  const format = params.outputFormat.toLowerCase();
  const mimeType = MIME_BY_VIDEO_FORMAT[format];
  if (!mimeType) {
    throw new Error(`Unsupported video output format: ${format}`);
  }

  const probe = await inspectVideoBuffer(params.inputBuffer, params.originalName);
  const tempId = generateSecureId();
  const inputExt = path.extname(params.originalName) || '.mp4';
  const inputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_in${inputExt}`);
  const outName = replaceFileExtension(params.originalName, format);
  const outputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_out.${format}`);
  let replaceAudioPath: string | null = null;

  fs.writeFileSync(inputPath, params.inputBuffer, { mode: 0o600 });

  if (params.audioMode === 'replace') {
    if (!params.replacementAudioBuffer || params.replacementAudioBuffer.length === 0) {
      safeUnlink(inputPath);
      throw new Error('Upload a replacement audio track to replace the video soundtrack.');
    }
    const rExt = path.extname(params.replacementAudioName || '.mp3') || '.mp3';
    replaceAudioPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_repaudio${rExt}`);
    fs.writeFileSync(replaceAudioPath, params.replacementAudioBuffer, { mode: 0o600 });
  }

  try {
    const args: string[] = [];

    if (params.startTime && /^[0-9:.]+$/.test(params.startTime.trim())) {
      args.push('-ss', params.startTime.trim());
    }
    args.push('-i', inputPath);

    if (replaceAudioPath) {
      args.push('-i', replaceAudioPath);
    }

    if (params.durationSec && /^[0-9.]+$/.test(params.durationSec.trim())) {
      args.push('-t', params.durationSec.trim());
    }

    const expectedDuration =
      params.durationSec && Number(params.durationSec) > 0
        ? Number(params.durationSec)
        : probe.durationSec || 5;

    if (params.toolId === 'video-to-mp3' || ['mp3', 'wav', 'aac', 'flac', 'ogg', 'm4a'].includes(format)) {
      if (!probe.hasAudio && !replaceAudioPath) {
        throw new Error('This video file does not contain an audio stream to extract.');
      }
      args.push('-vn');
      const bitrate = params.bitrate || '192k';
      if (format === 'mp3') {
        args.push('-c:a', 'libmp3lame', '-b:a', bitrate);
      } else if (format === 'aac' || format === 'm4a') {
        args.push('-c:a', 'aac', '-b:a', bitrate);
      } else if (format === 'ogg') {
        args.push('-c:a', 'libvorbis', '-b:a', bitrate);
      } else if (format === 'flac') {
        args.push('-c:a', 'flac');
      } else {
        args.push('-c:a', 'pcm_s16le');
      }
    } else if (format === 'gif') {
      const gifFps = params.fps && params.fps >= 5 && params.fps <= 24 ? params.fps : 12;
      const gifW =
        params.targetWidth && params.targetWidth >= 120 && params.targetWidth <= 960
          ? params.targetWidth
          : 480;
      args.push(
        '-vf',
        `fps=${gifFps},scale=${gifW}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
      );
    } else {
      const crf = Math.min(36, Math.max(16, params.crf ?? (params.toolId === 'video-compress' ? 28 : 23)));
      const vfParts: string[] = [];

      if (params.fps && params.fps >= 10 && params.fps <= 60) {
        vfParts.push(`fps=${params.fps}`);
      }

      if (params.targetWidth && params.targetHeight && params.targetWidth >= 120 && params.targetHeight >= 120) {
        const w = Math.floor(params.targetWidth / 2) * 2;
        const h = Math.floor(params.targetHeight / 2) * 2;
        vfParts.push(`scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`);
      } else if (params.maxHeight && params.maxHeight >= 240 && params.maxHeight <= 2160) {
        vfParts.push(`scale=-2:'min(${params.maxHeight},ih)'`);
      } else {
        // Ensure dimensions are even (required for yuv420p on GIF -> MP4 or odd inputs)
        vfParts.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
      }

      if (vfParts.length > 0) {
        args.push('-vf', vfParts.join(','));
      }

      if (replaceAudioPath) {
        args.push('-map', '0:v:0', '-map', '1:a:0', '-shortest');
        appendVideoContainerCodecArgs(args, format, crf, true);
      } else if (params.audioMode === 'remove') {
        args.push('-an');
        appendVideoContainerCodecArgs(args, format, crf, false);
      } else {
        appendVideoContainerCodecArgs(args, format, crf, probe.hasAudio);
      }
    }

    args.push(outputPath);
    await spawnFfmpegVideo(args, {
      signal: params.signal,
      totalDurationSec: expectedDuration,
      onProgress: params.onProgress,
    });

    if (!fs.existsSync(outputPath)) {
      throw new Error('Video processing completed without producing an output file.');
    }

    return saveOutputFromPath({
      sourcePath: outputPath,
      fileName: outName,
      format,
      mimeType,
      retentionMinutes: params.retentionMinutes,
    });
  } finally {
    safeUnlink(inputPath);
    if (replaceAudioPath) safeUnlink(replaceAudioPath);
    safeUnlink(outputPath);
  }
}

export async function mergeVideoFiles(params: {
  inputs: Array<{ buffer: Buffer; originalName: string }>;
  outputFormat: string;
  resolution?: VideoResolutionTier;
  fps?: number;
  crf?: number;
  retentionMinutes?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<StoredArtifact> {
  if (params.inputs.length < 2) {
    throw new Error('Video merge requires at least 2 video files.');
  }

  ensureWorkspaceDirs();
  const format = ['mp4', 'mov', 'webm'].includes(params.outputFormat.toLowerCase())
    ? params.outputFormat.toLowerCase()
    : 'mp4';
  const mimeType = MIME_BY_VIDEO_FORMAT[format];
  const tempId = generateSecureId();
  const inputPaths: string[] = [];
  const probes: VideoInspectionReport[] = [];
  const outputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_merged.${format}`);

  try {
    for (let i = 0; i < params.inputs.length; i++) {
      const inp = params.inputs[i];
      const probe = await inspectVideoBuffer(inp.buffer, inp.originalName);
      probes.push(probe);
      const ext = path.extname(inp.originalName) || '.mp4';
      const p = path.join(UPLOAD_TEMP_DIR, `${tempId}_in_${i}${ext}`);
      fs.writeFileSync(p, inp.buffer, { mode: 0o600 });
      inputPaths.push(p);
    }

    const first = probes[0];
    let targetW = first.width > 0 ? Math.floor(first.width / 2) * 2 : 1280;
    let targetH = first.height > 0 ? Math.floor(first.height / 2) * 2 : 720;
    if (params.resolution === '1080p') {
      targetW = 1920;
      targetH = 1080;
    } else if (params.resolution === '720p') {
      targetW = 1280;
      targetH = 720;
    } else if (params.resolution === '480p') {
      targetW = 854;
      targetH = 480;
    }

    const fps = params.fps && params.fps >= 15 && params.fps <= 60 ? params.fps : 30;
    const anyHasAudio = probes.some((p) => p.hasAudio);
    const totalDuration = probes.reduce((acc, p) => acc + (p.durationSec || 2), 0);

    const args: string[] = [];
    for (const p of inputPaths) {
      args.push('-i', p);
    }

    const filterChains: string[] = [];
    const concatRefs: string[] = [];
    for (let i = 0; i < probes.length; i++) {
      filterChains.push(
        `[${i}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}]`,
      );
      if (anyHasAudio) {
        if (probes[i].hasAudio) {
          filterChains.push(
            `[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`,
          );
        } else {
          const d = Math.max(0.2, probes[i].durationSec || 1);
          filterChains.push(`anullsrc=r=44100:cl=stereo:d=${d.toFixed(2)}[a${i}]`);
        }
        concatRefs.push(`[v${i}][a${i}]`);
      } else {
        concatRefs.push(`[v${i}]`);
      }
    }

    if (anyHasAudio) {
      filterChains.push(`${concatRefs.join('')}concat=n=${probes.length}:v=1:a=1[outv][outa]`);
      args.push('-filter_complex', filterChains.join(';'), '-map', '[outv]', '-map', '[outa]');
    } else {
      filterChains.push(`${concatRefs.join('')}concat=n=${probes.length}:v=1:a=0[outv]`);
      args.push('-filter_complex', filterChains.join(';'), '-map', '[outv]');
    }

    appendVideoContainerCodecArgs(args, format, params.crf ?? 23, anyHasAudio);
    args.push(outputPath);

    await spawnFfmpegVideo(args, {
      signal: params.signal,
      totalDurationSec: totalDuration,
      onProgress: params.onProgress,
    });

    return saveOutputFromPath({
      sourcePath: outputPath,
      fileName: `fluxora_merged_${probes.length}_clips.${format}`,
      format,
      mimeType,
      retentionMinutes: params.retentionMinutes,
    });
  } finally {
    for (const p of inputPaths) safeUnlink(p);
    safeUnlink(outputPath);
  }
}

function escapeFilterPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/\n/g, ' ');
}

export async function burnSubtitlesIntoVideo(params: {
  inputBuffer: Buffer;
  originalName: string;
  outputFormat: string;
  subtitleBuffer?: Buffer;
  subtitleName?: string;
  subtitleText?: string;
  autoGenerateCaptions?: boolean;
  language?: string;
  fontSize?: number;
  retentionMinutes?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<{ artifact: StoredArtifact; generatedSrt?: string }> {
  ensureWorkspaceDirs();
  const format = ['mp4', 'mov', 'webm'].includes(params.outputFormat.toLowerCase())
    ? params.outputFormat.toLowerCase()
    : 'mp4';
  const mimeType = MIME_BY_VIDEO_FORMAT[format];
  const probe = await inspectVideoBuffer(params.inputBuffer, params.originalName);

  const tempId = generateSecureId();
  const vExt = path.extname(params.originalName) || '.mp4';
  const videoPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_v${vExt}`);
  const outputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_subbed.${format}`);
  let srtContent = (params.subtitleText || '').trim();
  let subPath: string | null = null;

  try {
    if (params.subtitleBuffer && params.subtitleBuffer.length > 0) {
      const subExt = (params.subtitleName?.split('.').pop() || 'srt').toLowerCase() === 'vtt' ? 'vtt' : 'srt';
      subPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_subs.${subExt}`);
      fs.writeFileSync(subPath, params.subtitleBuffer, { mode: 0o600 });
    } else if (srtContent) {
      const isVtt = srtContent.startsWith('WEBVTT');
      subPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_subs.${isVtt ? 'vtt' : 'srt'}`);
      fs.writeFileSync(subPath, srtContent, 'utf8');
    } else if (params.autoGenerateCaptions) {
      if (!probe.hasAudio) {
        throw new Error('Cannot auto-generate captions because this video has no audio track.');
      }
      const { transcriptText } = await transcribeAudioWithGemini({
        inputBuffer: params.inputBuffer,
        mimeType: 'video/mp4',
        originalName: params.originalName,
        outputFormat: 'srt',
        language: params.language,
        retentionMinutes: params.retentionMinutes,
        signal: params.signal,
      });
      srtContent = transcriptText;
      subPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_auto.srt`);
      fs.writeFileSync(subPath, srtContent, 'utf8');
    } else {
      throw new Error('Provide an SRT/VTT subtitle file, paste captions, or enable AI Auto-Captions.');
    }

    fs.writeFileSync(videoPath, params.inputBuffer, { mode: 0o600 });
    const fontSize = Math.min(48, Math.max(12, params.fontSize ?? 22));
    const escapedSub = escapeFilterPath(subPath);
    const vf = `scale=trunc(iw/2)*2:trunc(ih/2)*2,subtitles='${escapedSub}':fontsdir='${FONT_DIR}':force_style='FontName=DejaVu Sans,FontSize=${fontSize},PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=1,MarginV=24'`;

    const args = ['-i', videoPath, '-vf', vf];
    appendVideoContainerCodecArgs(args, format, 23, probe.hasAudio);
    args.push(outputPath);

    await spawnFfmpegVideo(args, {
      signal: params.signal,
      totalDurationSec: probe.durationSec || 5,
      onProgress: params.onProgress,
    });

    const outName = replaceFileExtension(params.originalName, format).replace(`.${format}`, `_subtitled.${format}`);
    const artifact = saveOutputFromPath({
      sourcePath: outputPath,
      fileName: outName,
      format,
      mimeType,
      retentionMinutes: params.retentionMinutes,
    });
    return { artifact, generatedSrt: srtContent || undefined };
  } finally {
    safeUnlink(videoPath);
    if (subPath) safeUnlink(subPath);
    safeUnlink(outputPath);
  }
}

export function resolveCanvasDimensions(
  aspectRatio: VideoAspectRatio,
  resolution: VideoResolutionTier,
): { width: number; height: number } {
  const heightNum = resolution === '1080p' ? 1080 : resolution === '480p' ? 480 : 720;
  if (aspectRatio === '9:16') {
    const w = Math.floor((heightNum * 9) / 16 / 2) * 2;
    const h = Math.floor((heightNum * 16) / 9 / 2) * 2;
    if (resolution === '1080p') return { width: 1080, height: 1920 };
    if (resolution === '480p') return { width: 480, height: 854 };
    return { width: Math.max(720, w), height: Math.max(1280, h) };
  }
  if (aspectRatio === '1:1') {
    return { width: heightNum, height: heightNum };
  }
  if (resolution === '1080p') return { width: 1920, height: 1080 };
  if (resolution === '480p') return { width: 854, height: 480 };
  return { width: 1280, height: 720 };
}

function normalizeHexColor(input: string | undefined, fallback: string): string {
  if (!input) return fallback;
  const cleaned = input.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) return `0x${cleaned}`;
  return fallback;
}

async function prepareFittedBackgroundPng(params: {
  imageBuffer?: Buffer;
  width: number;
  height: number;
  backgroundColorHex: string;
  outPath: string;
  gradientPalette?: boolean;
}): Promise<void> {
  if (params.imageBuffer && params.imageBuffer.length > 0) {
    await sharp(params.imageBuffer)
      .rotate()
      .resize(params.width, params.height, { fit: 'cover', position: 'center' })
      .png()
      .toFile(params.outPath);
    return;
  }

  // Create clean studio dark gradient SVG canvas via Sharp so FFmpeg never stalls on raw pixel generators
  const c1 = params.gradientPalette ? '#1E1B4B' : params.backgroundColorHex;
  const c2 = params.gradientPalette ? '#0F172A' : '#090D16';
  const c3 = params.gradientPalette ? '#312E81' : '#1E293B';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${params.width}" height="${params.height}">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="${c1}" />
        <stop offset="55%" stop-color="${c2}" />
        <stop offset="100%" stop-color="${c3}" />
      </linearGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#bg)" />
  </svg>`;

  await sharp(Buffer.from(svg)).png().toFile(params.outPath);
}

export async function generateAudioToVideo(params: {
  toolId:
    | 'audio-video-waveform'
    | 'audio-video-visualizer'
    | 'audio-video-slideshow'
    | 'audio-video-animated'
    | 'audio-video-podcast';
  audioBuffer: Buffer;
  audioName: string;
  outputFormat: string;
  aspectRatio: VideoAspectRatio;
  resolution: VideoResolutionTier;
  waveformStyle: WaveformVisualStyle;
  accentColor?: string;
  backgroundColor?: string;
  titleText?: string;
  subtitleText?: string;
  backgroundImageBuffer?: Buffer;
  slideshowImageBuffers?: Buffer[];
  captionText?: string;
  autoGenerateCaptions?: boolean;
  language?: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<{ artifact: StoredArtifact; generatedSrt?: string }> {
  ensureWorkspaceDirs();
  const format = ['mp4', 'webm', 'mov'].includes(params.outputFormat.toLowerCase())
    ? params.outputFormat.toLowerCase()
    : 'mp4';
  const mimeType = MIME_BY_VIDEO_FORMAT[format];
  const audioInfo = await inspectAudioBuffer(params.audioBuffer, params.audioName);
  const durationSec = Math.max(0.5, audioInfo.durationSec || 5);
  const { width, height } = resolveCanvasDimensions(params.aspectRatio, params.resolution);
  const accentHex = normalizeHexColor(params.accentColor, '0x7C3AED');
  const accentCss = params.accentColor && /^#[0-9a-fA-F]{6}$/.test(params.accentColor) ? params.accentColor : '#7C3AED';
  const bgCss = params.backgroundColor && /^#[0-9a-fA-F]{6}$/.test(params.backgroundColor) ? params.backgroundColor : '#0B1120';

  const tempId = generateSecureId();
  const aExt = path.extname(params.audioName) || '.mp3';
  const audioPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_aud${aExt}`);
  const outputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_av.${format}`);
  const extraTempPaths: string[] = [];
  let generatedSrt: string | undefined;

  fs.writeFileSync(audioPath, params.audioBuffer, { mode: 0o600 });

  try {
    // Prepare optional SRT captions for Podcast to Subtitled Video
    let subPath: string | null = null;
    if (params.toolId === 'audio-video-podcast') {
      let rawSubs = (params.captionText || '').trim();
      if (!rawSubs && params.autoGenerateCaptions) {
        const res = await transcribeAudioWithGemini({
          inputBuffer: params.audioBuffer,
          mimeType: 'audio/mp3',
          originalName: params.audioName,
          outputFormat: 'srt',
          language: params.language,
          retentionMinutes: params.retentionMinutes,
          signal: params.signal,
        });
        rawSubs = res.transcriptText;
        generatedSrt = rawSubs;
      }
      if (rawSubs) {
        const isVtt = rawSubs.startsWith('WEBVTT');
        subPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_pod.${isVtt ? 'vtt' : 'srt'}`);
        fs.writeFileSync(subPath, rawSubs, 'utf8');
        extraTempPaths.push(subPath);
      }
    }

    const args: string[] = [];

    if (params.toolId === 'audio-video-slideshow') {
      const slideInputs =
        params.slideshowImageBuffers && params.slideshowImageBuffers.length > 0
          ? params.slideshowImageBuffers
          : params.backgroundImageBuffer
            ? [params.backgroundImageBuffer]
            : [];

      if (slideInputs.length === 0) {
        throw new Error('Upload at least one photo for Audio Image Slideshow.');
      }

      const slideDuration = Math.max(0.5, durationSec / slideInputs.length);
      const slideConcatParts: string[] = [];

      for (let i = 0; i < slideInputs.length; i++) {
        const slidePng = path.join(UPLOAD_TEMP_DIR, `${tempId}_slide_${i}.png`);
        extraTempPaths.push(slidePng);
        await sharp(slideInputs[i])
          .rotate()
          .resize(width, height, {
            fit: 'contain',
            background: bgCss,
          })
          .png()
          .toFile(slidePng);
        args.push('-loop', '1', '-t', slideDuration.toFixed(3), '-i', slidePng);
        slideConcatParts.push(`[${i}:v]setsar=1,fps=30[s${i}]`);
      }

      args.push('-i', audioPath);
      const audioIdx = slideInputs.length;
      const concatChain = `${slideConcatParts.join(';')};${slideInputs
        .map((_, i) => `[s${i}]`)
        .join('')}concat=n=${slideInputs.length}:v=1:a=0[base]`;

      let finalVideoLabel = '[base]';
      const overlaySteps: string[] = [concatChain];

      if (params.titleText?.trim()) {
        const titleSize = Math.round(height * 0.042);
        overlaySteps.push(
          `${finalVideoLabel}drawtext=fontfile='${FONT_BOLD}':text='${escapeDrawtext(
            params.titleText.trim(),
          )}':fontcolor=white:fontsize=${titleSize}:box=1:boxcolor=black@0.45:boxborderw=14:x=(w-text_w)/2:y=h*0.08[t1]`,
        );
        finalVideoLabel = '[t1]';
      }

      overlaySteps.push(`${finalVideoLabel}format=yuv420p[vout]`);
      args.push(
        '-filter_complex',
        overlaySteps.join(';'),
        '-map',
        '[vout]',
        '-map',
        `${audioIdx}:a:0`,
        '-shortest',
      );
      appendVideoContainerCodecArgs(args, format, 23, true);
      args.push(outputPath);
    } else {
      // Waveform, Music Visualizer, Animated Background, or Podcast Subtitled Video
      const bgPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_bg.png`);
      extraTempPaths.push(bgPath);
      await prepareFittedBackgroundPng({
        imageBuffer: params.backgroundImageBuffer,
        width,
        height,
        backgroundColorHex: bgCss,
        outPath: bgPath,
        gradientPalette: params.toolId === 'audio-video-animated' || !params.backgroundImageBuffer,
      });

      args.push('-loop', '1', '-t', durationSec.toFixed(3), '-i', bgPath, '-i', audioPath);

      const waveW = Math.floor((width * 0.86) / 2) * 2;
      const waveH = Math.floor((height * (params.aspectRatio === '9:16' ? 0.22 : 0.28)) / 2) * 2;
      const filters: string[] = [];

      // Background chain: animated mode smoothly cycles hue/drift across time
      if (params.toolId === 'audio-video-animated') {
        filters.push(
          `[0:v]scale=${Math.floor((width * 1.08) / 2) * 2}:${Math.floor((height * 1.08) / 2) * 2},hue=h='t*24':s=1.15,crop=${width}:${height}:'floor((iw-ow)/2*(1+sin(t*0.6)))':'floor((ih-oh)/2*(1+cos(t*0.5)))',fps=24[bg]`,
        );
      } else {
        filters.push(`[0:v]fps=24[bg]`);
      }

      // Reactive audio layer
      if (params.toolId === 'audio-video-visualizer') {
        if (params.waveformStyle === 'spectrum') {
          filters.push(
            `[1:a]showspectrum=s=${waveW}x${waveH}:mode=combined:color=fiery:scale=sqrt[wave]`,
          );
        } else if (params.waveformStyle === 'vectorscope') {
          const vSize = Math.floor((Math.min(width, height) * 0.48) / 2) * 2;
          filters.push(
            `[1:a]avectorscope=s=${vSize}x${vSize}:mode=lissajous:draw=line:rc=160:gc=90:bc=250[wave]`,
          );
        } else {
          filters.push(
            `[1:a]showfreqs=s=${waveW}x${waveH}:mode=bar:fscale=log:ascale=sqrt:colors=${accentHex}|0x3B82F6[wave]`,
          );
        }
      } else {
        const swMode =
          params.waveformStyle === 'line'
            ? 'line'
            : params.waveformStyle === 'p2p'
              ? 'p2p'
              : 'cline';
        filters.push(
          `[1:a]showwaves=s=${waveW}x${waveH}:mode=${swMode}:colors=${accentHex}:rate=24[wave]`,
        );
      }

      const waveYExpr =
        params.toolId === 'audio-video-podcast'
          ? `H-h-${Math.round(height * 0.24)}`
          : params.waveformStyle === 'vectorscope'
            ? `(H-h)/2`
            : `H-h-${Math.round(height * 0.12)}`;
      filters.push(`[bg][wave]overlay=(W-w)/2:${waveYExpr}[v1]`);
      let curLabel = '[v1]';

      if (params.titleText?.trim()) {
        const titleSize = Math.round(height * 0.048);
        filters.push(
          `${curLabel}drawtext=fontfile='${FONT_BOLD}':text='${escapeDrawtext(
            params.titleText.trim(),
          )}':fontcolor=white:fontsize=${titleSize}:box=1:boxcolor=black@0.38:boxborderw=14:x=(w-text_w)/2:y=h*0.12[v2]`,
        );
        curLabel = '[v2]';
      }

      if (params.subtitleText?.trim()) {
        const subSize = Math.round(height * 0.028);
        filters.push(
          `${curLabel}drawtext=fontfile='${FONT_REGULAR}':text='${escapeDrawtext(
            params.subtitleText.trim(),
          )}':fontcolor=${accentCss}@0.95:fontsize=${subSize}:x=(w-text_w)/2:y=h*0.21[v3]`,
        );
        curLabel = '[v3]';
      }

      if (subPath) {
        const escapedSub = escapeFilterPath(subPath);
        const capSize = Math.max(16, Math.round(height * 0.032));
        filters.push(
          `${curLabel}subtitles='${escapedSub}':fontsdir='${FONT_DIR}':force_style='FontName=DejaVu Sans,FontSize=${capSize},PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,MarginV=${Math.round(height * 0.06)}'[v4]`,
        );
        curLabel = '[v4]';
      }

      filters.push(`${curLabel}format=yuv420p[vout]`);
      args.push(
        '-filter_complex',
        filters.join(';'),
        '-map',
        '[vout]',
        '-map',
        '1:a:0',
        '-shortest',
      );
      appendVideoContainerCodecArgs(args, format, 23, true);
      args.push(outputPath);
    }

    await spawnFfmpegVideo(args, {
      signal: params.signal,
      totalDurationSec: durationSec,
      onProgress: params.onProgress,
    });

    if (!fs.existsSync(outputPath)) {
      throw new Error('Audio-to-Video export completed without writing an output video.');
    }

    const outName = replaceFileExtension(params.audioName, format).replace(
      `.${format}`,
      `_${params.toolId.replace('audio-video-', '')}.${format}`,
    );

    const artifact = saveOutputFromPath({
      sourcePath: outputPath,
      fileName: outName,
      format,
      mimeType,
      retentionMinutes: params.retentionMinutes,
    });

    return { artifact, generatedSrt };
  } finally {
    safeUnlink(audioPath);
    safeUnlink(outputPath);
    for (const p of extraTempPaths) safeUnlink(p);
  }
}
