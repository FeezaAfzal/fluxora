import { execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import {
  UPLOAD_TEMP_DIR,
  ensureWorkspaceDirs,
  generateSecureId,
  replaceFileExtension,
  safeUnlink,
} from '../config/security.ts';
import { saveOutputFromPath, type StoredArtifact } from '../services/storageService.ts';

const execFileAsync = promisify(execFile);

const MIME_BY_AUDIO_FORMAT: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

export interface AudioMetadataReport {
  durationSec: number;
  sampleRate: number;
  channels: number;
  codec: string;
  bitrateKbps: number | null;
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
}

function buildAtempoFilters(speed: number): string[] {
  const clamped = Math.max(0.25, Math.min(4.0, speed));
  if (Math.abs(clamped - 1.0) < 0.01) return [];
  const filters: string[] = [];
  let remaining = clamped;
  while (remaining > 2.0) {
    filters.push('atempo=2.0');
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5');
    remaining /= 0.5;
  }
  filters.push(`atempo=${remaining.toFixed(3)}`);
  return filters;
}

function appendAudioCodecArgs(args: string[], format: string, bitrate: string): void {
  if (format === 'mp3') {
    args.push('-c:a', 'libmp3lame', '-b:a', bitrate);
  } else if (format === 'aac') {
    args.push('-c:a', 'aac', '-b:a', bitrate);
  } else if (format === 'm4a') {
    args.push('-c:a', 'aac', '-b:a', bitrate, '-movflags', '+faststart');
  } else if (format === 'ogg') {
    args.push('-c:a', 'libvorbis', '-b:a', bitrate);
  } else if (format === 'flac') {
    args.push('-c:a', 'flac');
  } else if (format === 'wav') {
    args.push('-c:a', 'pcm_s16le');
  }
}

function spawnFfmpegAudio(args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Operation cancelled by user.'));
      return;
    }

    const proc = spawn('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args]);
    let stderr = '';
    const onAbort = () => {
      proc.kill('SIGTERM');
      reject(new Error('Operation cancelled by user.'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(`FFmpeg audio invocation failed: ${err.message}`));
    });
    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (code === 0) resolve(stderr);
      else reject(new Error(stderr.trim() || `Audio FFmpeg exited with status ${code}`));
    });
  });
}

export async function inspectAudioBuffer(
  inputBuffer: Buffer,
  originalName: string,
): Promise<AudioMetadataReport> {
  if (!inputBuffer || inputBuffer.length === 0) {
    throw new Error(`"${originalName}" is empty (0 bytes).`);
  }
  ensureWorkspaceDirs();
  const tempId = generateSecureId();
  const ext = path.extname(originalName) || '.bin';
  const inputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_probe${ext}`);
  fs.writeFileSync(inputPath, inputBuffer, { mode: 0o600 });

  try {
    let stdout: string;
    try {
      const res = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'a:0',
          '-show_entries',
          'stream=codec_name,sample_rate,channels,bit_rate,duration:format=duration,bit_rate',
          '-of',
          'json',
          inputPath,
        ],
        { timeout: 10000 },
      );
      stdout = res.stdout;
    } catch {
      throw new Error(`Could not inspect audio stream in "${originalName}". Ensure the file is valid audio.`);
    }

    const parsed = JSON.parse(stdout || '{}');
    const stream = parsed.streams?.[0];
    if (!stream) {
      throw new Error(`"${originalName}" does not contain a decodable audio stream.`);
    }

    const durationSec = Number(stream.duration ?? parsed.format?.duration ?? 0);
    const sampleRate = Number(stream.sample_rate ?? 0);
    const channels = Number(stream.channels ?? 0);
    const rawBitrate = Number(stream.bit_rate ?? parsed.format?.bit_rate ?? 0);
    const bitrateKbps = rawBitrate > 0 ? Math.round(rawBitrate / 1000) : null;

    let meanVolumeDb: number | null = null;
    let maxVolumeDb: number | null = null;
    try {
      const volOut = await new Promise<string>((resolve) => {
        const proc = spawn('ffmpeg', [
          '-hide_banner',
          '-nostats',
          '-i',
          inputPath,
          '-af',
          'volumedetect',
          '-f',
          'null',
          '-',
        ]);
        let log = '';
        proc.stderr.on('data', (c) => {
          log += c.toString();
        });
        proc.on('close', () => resolve(log));
        proc.on('error', () => resolve(''));
      });
      const meanMatch = volOut.match(/mean_volume:\s*(-?[0-9.]+)\s*dB/);
      const maxMatch = volOut.match(/max_volume:\s*(-?[0-9.]+)\s*dB/);
      if (meanMatch) meanVolumeDb = Number(meanMatch[1]);
      if (maxMatch) maxVolumeDb = Number(maxMatch[1]);
    } catch {
      // Optional volumedetect telemetry
    }

    return {
      durationSec: Number.isFinite(durationSec) ? Number(durationSec.toFixed(2)) : 0,
      sampleRate,
      channels,
      codec: String(stream.codec_name || 'unknown'),
      bitrateKbps,
      meanVolumeDb,
      maxVolumeDb,
    };
  } finally {
    safeUnlink(inputPath);
  }
}

export async function processAudioFile(params: {
  toolId: string;
  inputBuffer: Buffer;
  originalName: string;
  outputFormat: string;
  bitrate?: string;
  startTime?: string;
  durationSec?: string;
  speed?: number;
  volumeDb?: number;
  normalizeLoudness?: boolean;
  noiseFloorDb?: number;
  highpassHz?: number;
  mono?: boolean;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact> {
  ensureWorkspaceDirs();
  const format = params.outputFormat.toLowerCase();
  const mimeType = MIME_BY_AUDIO_FORMAT[format];
  if (!mimeType) {
    throw new Error(`Unsupported audio output format: ${format}`);
  }

  const tempId = generateSecureId();
  const inputExt = path.extname(params.originalName) || '.bin';
  const inputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_in${inputExt}`);
  const outName = replaceFileExtension(params.originalName, format);
  const outputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_out.${format}`);

  fs.writeFileSync(inputPath, params.inputBuffer, { mode: 0o600 });

  try {
    const args: string[] = [];

    if (params.startTime && /^[0-9:.]+$/.test(params.startTime.trim())) {
      args.push('-ss', params.startTime.trim());
    }
    args.push('-i', inputPath);

    if (params.durationSec && /^[0-9.]+$/.test(params.durationSec.trim())) {
      args.push('-t', params.durationSec.trim());
    }

    args.push('-vn');

    const filters: string[] = [];

    if (params.toolId === 'audio-noise-reduce') {
      const hp = params.highpassHz && params.highpassHz >= 20 ? Math.min(400, params.highpassHz) : 80;
      const nf =
        typeof params.noiseFloorDb === 'number'
          ? Math.max(-60, Math.min(-15, params.noiseFloorDb))
          : -25;
      filters.push(`highpass=f=${hp}`, `afftdn=nf=${nf}:nt=w`);
    }

    if (typeof params.speed === 'number' && Math.abs(params.speed - 1.0) >= 0.01) {
      filters.push(...buildAtempoFilters(params.speed));
    }

    if (typeof params.volumeDb === 'number' && Math.abs(params.volumeDb) >= 0.1) {
      const db = Math.max(-30, Math.min(24, params.volumeDb));
      filters.push(`volume=${db.toFixed(1)}dB`);
    }

    if (params.normalizeLoudness) {
      filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    }

    if (filters.length > 0) {
      args.push('-af', filters.join(','));
    }

    if (params.mono) {
      args.push('-ac', '1');
    }

    const bitrate = params.bitrate || (params.toolId === 'audio-compress' ? '96k' : '192k');
    appendAudioCodecArgs(args, format, bitrate);

    args.push(outputPath);
    await spawnFfmpegAudio(args, params.signal);

    if (!fs.existsSync(outputPath)) {
      throw new Error('Audio processing completed without producing an output file.');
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
    safeUnlink(outputPath);
  }
}

export async function mergeAudioFiles(params: {
  inputs: Array<{ buffer: Buffer; originalName: string }>;
  outputFormat: string;
  bitrate?: string;
  normalizeLoudness?: boolean;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact> {
  if (params.inputs.length < 2) {
    throw new Error('Merging requires at least 2 audio files.');
  }
  ensureWorkspaceDirs();
  const format = params.outputFormat.toLowerCase();
  const mimeType = MIME_BY_AUDIO_FORMAT[format];
  if (!mimeType) {
    throw new Error(`Unsupported merge output format: ${format}`);
  }

  const tempId = generateSecureId();
  const inputPaths: string[] = [];
  const outputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_merged.${format}`);

  try {
    const args: string[] = [];
    const chainParts: string[] = [];
    const concatInputs: string[] = [];

    for (let i = 0; i < params.inputs.length; i++) {
      const ext = path.extname(params.inputs[i].originalName) || '.bin';
      const p = path.join(UPLOAD_TEMP_DIR, `${tempId}_part_${i}${ext}`);
      fs.writeFileSync(p, params.inputs[i].buffer, { mode: 0o600 });
      inputPaths.push(p);
      args.push('-i', p);
      chainParts.push(`[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
      concatInputs.push(`[a${i}]`);
    }

    const tailFilter = params.normalizeLoudness ? ',loudnorm=I=-16:TP=-1.5:LRA=11' : '';
    const filterComplex = `${chainParts.join(';')};${concatInputs.join('')}concat=n=${params.inputs.length}:v=0:a=1${tailFilter}[outa]`;
    args.push('-filter_complex', filterComplex, '-map', '[outa]');

    appendAudioCodecArgs(args, format, params.bitrate || '192k');
    args.push(outputPath);

    await spawnFfmpegAudio(args, params.signal);

    if (!fs.existsSync(outputPath)) {
      throw new Error('Audio merge failed to produce an output file.');
    }

    const stem = path.basename(
      params.inputs[0].originalName,
      path.extname(params.inputs[0].originalName),
    );
    return saveOutputFromPath({
      sourcePath: outputPath,
      fileName: `${stem}_merged.${format}`,
      format,
      mimeType,
      retentionMinutes: params.retentionMinutes,
    });
  } finally {
    for (const p of inputPaths) safeUnlink(p);
    safeUnlink(outputPath);
  }
}

export async function splitAudioFile(params: {
  inputBuffer: Buffer;
  originalName: string;
  outputFormat: string;
  mode: 'interval' | 'ranges';
  chunkSeconds?: number;
  rangesSpec?: string;
  bitrate?: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifacts: StoredArtifact[]; totalDurationSec: number }> {
  ensureWorkspaceDirs();
  const format = params.outputFormat.toLowerCase();
  const mimeType = MIME_BY_AUDIO_FORMAT[format];
  if (!mimeType) {
    throw new Error(`Unsupported split output format: ${format}`);
  }

  const probe = await inspectAudioBuffer(params.inputBuffer, params.originalName);
  const totalSec = probe.durationSec;
  if (totalSec <= 0) {
    throw new Error(`Could not determine audio duration for "${params.originalName}".`);
  }

  const segments: Array<{ start: number; duration: number }> = [];
  if (params.mode === 'ranges' && params.rangesSpec?.trim()) {
    for (const token of params.rangesSpec.split(',')) {
      const part = token.trim();
      if (!part) continue;
      const [rawStart, rawEnd] = part.split('-').map((s) => Number(s.trim()));
      if (
        !Number.isFinite(rawStart) ||
        !Number.isFinite(rawEnd) ||
        rawStart < 0 ||
        rawEnd <= rawStart
      ) {
        throw new Error(`Invalid split range "${part}". Use second ranges like 0-10, 10-25.`);
      }
      const clampedEnd = Math.min(totalSec, rawEnd);
      if (clampedEnd > rawStart) {
        segments.push({ start: rawStart, duration: clampedEnd - rawStart });
      }
    }
    if (segments.length === 0) {
      throw new Error('No valid ranges matched the audio duration.');
    }
  } else {
    const chunk = Math.max(1, Math.min(3600, Number(params.chunkSeconds || 15)));
    let cursor = 0;
    while (cursor < totalSec - 0.05 && segments.length < 40) {
      const dur = Math.min(chunk, totalSec - cursor);
      if (dur > 0.05) {
        segments.push({ start: cursor, duration: dur });
      }
      cursor += chunk;
    }
  }

  const tempId = generateSecureId();
  const ext = path.extname(params.originalName) || '.bin';
  const inputPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_split_in${ext}`);
  const stem = path.basename(params.originalName, ext) || 'track';
  fs.writeFileSync(inputPath, params.inputBuffer, { mode: 0o600 });

  const artifacts: StoredArtifact[] = [];
  const tempOuts: string[] = [];

  try {
    for (let i = 0; i < segments.length; i++) {
      if (params.signal?.aborted) {
        throw new Error('Operation cancelled by user.');
      }
      const seg = segments[i];
      const outPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_part_${i}.${format}`);
      tempOuts.push(outPath);

      const args: string[] = [
        '-ss',
        seg.start.toFixed(2),
        '-t',
        seg.duration.toFixed(2),
        '-i',
        inputPath,
        '-vn',
      ];
      appendAudioCodecArgs(args, format, params.bitrate || '192k');
      args.push(outPath);
      await spawnFfmpegAudio(args, params.signal);

      const padded = String(i + 1).padStart(2, '0');
      artifacts.push(
        saveOutputFromPath({
          sourcePath: outPath,
          fileName: `${stem}_part_${padded}.${format}`,
          format,
          mimeType,
          retentionMinutes: params.retentionMinutes,
        }),
      );
    }

    return { artifacts, totalDurationSec: totalSec };
  } finally {
    safeUnlink(inputPath);
    for (const p of tempOuts) safeUnlink(p);
  }
}

export async function transcodeForAiAnalysis(
  inputBuffer: Buffer,
  originalName: string,
  signal?: AbortSignal,
): Promise<{ buffer: Buffer; mimeType: string }> {
  ensureWorkspaceDirs();
  const tempId = generateSecureId();
  const ext = path.extname(originalName) || '.bin';
  const inPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_ai_in${ext}`);
  const outPath = path.join(UPLOAD_TEMP_DIR, `${tempId}_ai_out.mp3`);
  fs.writeFileSync(inPath, inputBuffer, { mode: 0o600 });

  try {
    await spawnFfmpegAudio(
      ['-i', inPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '96k', outPath],
      signal,
    );
    return {
      buffer: fs.readFileSync(outPath),
      mimeType: 'audio/mp3',
    };
  } finally {
    safeUnlink(inPath);
    safeUnlink(outPath);
  }
}
