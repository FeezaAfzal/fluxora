import type { EngineExecutionContext } from '../../shared/engineContracts.ts';
import type { ProcessedFileArtifact, ProcessingResultPayload } from '../../shared/types.ts';

function resolveDimensions(aspectRatio: string, resolution: string): { width: number; height: number } {
  const h = resolution === '1080p' ? 1080 : resolution === '480p' ? 480 : 720;
  if (aspectRatio === '9:16') {
    if (resolution === '1080p') return { width: 1080, height: 1920 };
    if (resolution === '480p') return { width: 480, height: 854 };
    return { width: 720, height: 1280 };
  }
  if (aspectRatio === '1:1') return { width: h, height: h };
  if (resolution === '1080p') return { width: 1920, height: 1080 };
  if (resolution === '480p') return { width: 854, height: 480 };
  return { width: 1280, height: 720 };
}

export async function runBrowserVideoEngine(params: {
  toolId: string;
  toolName: string;
  files: File[];
  extraFiles?: Record<string, File | File[]>;
  options: Record<string, unknown>;
  context: EngineExecutionContext;
}): Promise<ProcessingResultPayload> {
  const { toolId, toolName, files, extraFiles, options, context } = params;
  const startedAt = Date.now();
  const primary = files[0];
  if (!primary) throw new Error('Select an audio track first.');

  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
    throw new Error('Browser Canvas MediaRecorder WebM capture is unavailable here; switch execution to Cloud FFmpeg.');
  }

  const aspectRatio = String(options.aspectRatio || '16:9');
  const resolution = String(options.resolution || '720p');
  const style = String(options.waveformStyle || 'cline');
  const accentColor = String(options.accentColor || '#7C3AED');
  const titleText = String(options.titleText || '').trim();
  const subtitleText = String(options.subtitleText || '').trim();
  const { width, height } = resolveDimensions(aspectRatio, resolution);

  context.onProgress?.({
    jobId: context.jobId,
    status: 'processing',
    percent: 5,
    stageLabel: 'Decoding audio & preparing Browser Canvas renderer',
    runtime: 'browser',
  });

  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  const arrayBuf = await primary.arrayBuffer();
  const decoded = await audioCtx.decodeAudioData(arrayBuf);

  if (decoded.duration > 90) {
    await audioCtx.close().catch(() => undefined);
    throw new Error('Tracks longer than 90s run faster on Cloud FFmpeg; please switch to Cloud mode.');
  }

  let bgBitmap: ImageBitmap | null = null;
  const bgCandidate = extraFiles?.background;
  if (bgCandidate instanceof File) {
    bgBitmap = await createImageBitmap(bgCandidate);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  if (!g) {
    await audioCtx.close().catch(() => undefined);
    throw new Error('Could not initialize 2D rendering context.');
  }

  const source = audioCtx.createBufferSource();
  source.buffer = decoded;
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 256;
  const dest = audioCtx.createMediaStreamDestination();
  source.connect(analyser);
  analyser.connect(dest);

  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
    ? 'video/webm;codecs=vp9,opus'
    : 'video/webm';
  const recorder = new MediaRecorder(combinedStream, { mimeType, videoBitsPerSecond: 2_500_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const waveData = new Uint8Array(analyser.fftSize);

  return new Promise<ProcessingResultPayload>((resolve, reject) => {
    let rafId = 0;
    const recStart = performance.now();

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      for (const t of combinedStream.getTracks()) t.stop();
      void audioCtx.close().catch(() => undefined);
      bgBitmap?.close();
    };

    const onAbort = () => {
      try {
        source.stop();
      } catch {
        // ignore
      }
      if (recorder.state !== 'inactive') recorder.stop();
      cleanup();
      reject(new Error('Operation cancelled by user.'));
    };

    context.signal.addEventListener('abort', onAbort, { once: true });

    const drawFrame = () => {
      if (context.signal.aborted) return;
      const elapsed = (performance.now() - recStart) / 1000;
      const pct = Math.min(98, Math.round((elapsed / Math.max(0.5, decoded.duration)) * 100));
      context.onProgress?.({
        jobId: context.jobId,
        status: 'processing',
        percent: pct,
        stageLabel: `Rendering browser WebM frames (${pct}%)`,
        runtime: 'browser',
      });

      g.clearRect(0, 0, width, height);
      if (bgBitmap) {
        const scale = Math.max(width / bgBitmap.width, height / bgBitmap.height);
        const dw = bgBitmap.width * scale;
        const dh = bgBitmap.height * scale;
        g.drawImage(bgBitmap, (width - dw) / 2, (height - dh) / 2, dw, dh);
        g.fillStyle = 'rgba(11, 17, 32, 0.42)';
        g.fillRect(0, 0, width, height);
      } else {
        const grad = g.createLinearGradient(0, 0, width, height);
        grad.addColorStop(0, '#0F172A');
        grad.addColorStop(1, '#1E1B4B');
        g.fillStyle = grad;
        g.fillRect(0, 0, width, height);
      }

      if (titleText) {
        g.fillStyle = '#FFFFFF';
        g.font = `bold ${Math.round(height * 0.05)}px sans-serif`;
        g.textAlign = 'center';
        g.fillText(titleText, width / 2, height * 0.14);
      }
      if (subtitleText) {
        g.fillStyle = accentColor;
        g.font = `${Math.round(height * 0.03)}px sans-serif`;
        g.textAlign = 'center';
        g.fillText(subtitleText, width / 2, height * 0.21);
      }

      if (toolId === 'audio-video-visualizer' || style === 'bars') {
        analyser.getByteFrequencyData(freqData);
        const barCount = 48;
        const areaW = width * 0.82;
        const startX = (width - areaW) / 2;
        const step = areaW / barCount;
        const barW = step * 0.65;
        g.fillStyle = accentColor;
        for (let i = 0; i < barCount; i++) {
          const val = freqData[i % freqData.length] / 255;
          const bh = Math.max(6, val * height * 0.34);
          g.fillRect(startX + i * step, height * 0.86 - bh, barW, bh);
        }
      } else {
        analyser.getByteTimeDomainData(waveData);
        g.strokeStyle = accentColor;
        g.lineWidth = 4;
        g.beginPath();
        const slice = (width * 0.86) / waveData.length;
        const baseX = width * 0.07;
        const midY = height * 0.72;
        for (let i = 0; i < waveData.length; i++) {
          const v = (waveData[i] - 128) / 128;
          const y = midY + v * (height * 0.16);
          if (i === 0) g.moveTo(baseX, y);
          else g.lineTo(baseX + i * slice, y);
        }
        g.stroke();
      }

      rafId = requestAnimationFrame(drawFrame);
    };

    recorder.onstop = () => {
      context.signal.removeEventListener('abort', onAbort);
      cleanup();
      if (context.signal.aborted) return;
      const blob = new Blob(chunks, { type: 'video/webm' });
      const baseName = primary.name.replace(/\.[^.]+$/, '') || 'audio_video';
      const outName = `${baseName}_browser.webm`;
      const url = URL.createObjectURL(blob);
      const art: ProcessedFileArtifact = {
        fileId: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        fileName: outName,
        format: 'webm',
        mimeType: 'video/webm',
        sizeBytes: blob.size,
        downloadUrl: url,
        previewUrl: url,
        expiresAtMs: Date.now() + 60 * 60 * 1000,
        runtime: 'browser',
        blob,
      };
      resolve({
        jobId: context.jobId,
        toolId,
        toolName,
        category: 'video',
        runtime: 'browser',
        sourceFileName: primary.name,
        sourceFormat: primary.name.split('.').pop()?.toLowerCase() || 'audio',
        outputFormat: 'webm',
        originalSizeBytes: primary.size,
        outputSizeBytes: blob.size,
        durationMs: Date.now() - startedAt,
        artifacts: [art],
      });
    };

    source.onended = () => {
      if (recorder.state !== 'inactive') recorder.stop();
    };

    recorder.start(200);
    source.start(0);
    rafId = requestAnimationFrame(drawFrame);
  });
}
