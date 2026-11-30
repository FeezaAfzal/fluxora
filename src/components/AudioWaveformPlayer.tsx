import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2 } from 'lucide-react';

interface AudioWaveformPlayerProps {
  src: string;
  title?: string;
  subtitle?: string;
  trimStartSec?: number;
  trimDurationSec?: number;
  onDurationDetected?: (durationSec: number) => void;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const mins = Math.floor(sec / 60);
  const secs = Math.floor(sec % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function AudioWaveformPlayer({
  src,
  title,
  subtitle,
  trimStartSec,
  trimDurationSec,
  onDurationDetected,
}: AudioWaveformPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [decodeFailed, setDecodeFailed] = useState(false);

  // Decode actual PCM samples with Web Audio API to extract accurate amplitude bars
  useEffect(() => {
    let cancelled = false;
    setPeaks(null);
    setDecodeFailed(false);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);

    if (!src) return;

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      setDecodeFailed(true);
      return;
    }

    const ctx = new AudioCtx();
    fetch(src)
      .then((res) => res.arrayBuffer())
      .then((buf) => ctx.decodeAudioData(buf))
      .then((audioBuffer) => {
        if (cancelled) return;
        const chanData = audioBuffer.getChannelData(0);
        const bars = 96;
        const blockSize = Math.max(1, Math.floor(chanData.length / bars));
        const computed: number[] = [];
        let maxPeak = 0.01;
        for (let i = 0; i < bars; i++) {
          const start = i * blockSize;
          let sum = 0;
          for (let j = 0; j < blockSize && start + j < chanData.length; j++) {
            const v = Math.abs(chanData[start + j]);
            if (v > sum) sum = v;
          }
          if (sum > maxPeak) maxPeak = sum;
          computed.push(sum);
        }
        setPeaks(computed.map((p) => Math.max(0.08, p / maxPeak)));
        setDuration(audioBuffer.duration);
        onDurationDetected?.(audioBuffer.duration);
      })
      .catch(() => {
        if (!cancelled) setDecodeFailed(true);
      })
      .finally(() => {
        void ctx.close().catch(() => undefined);
      });

    return () => {
      cancelled = true;
    };
  }, [src]);

  // Draw crisp responsive waveform canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !peaks) return;
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 560;
    const height = canvas.clientHeight || 72;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const g = canvas.getContext('2d');
    if (!g) return;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, width, height);

    const progressRatio = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;

    // Highlight trim window if active
    if (
      duration > 0 &&
      typeof trimStartSec === 'number' &&
      typeof trimDurationSec === 'number' &&
      trimDurationSec > 0
    ) {
      const startX = Math.max(0, (trimStartSec / duration) * width);
      const endX = Math.min(width, ((trimStartSec + trimDurationSec) / duration) * width);
      if (endX > startX) {
        g.fillStyle = 'rgba(124, 58, 237, 0.14)';
        g.fillRect(startX, 0, endX - startX, height);
      }
    }

    const count = peaks.length;
    const step = width / count;
    const barW = Math.max(2, step * 0.62);

    for (let i = 0; i < count; i++) {
      const x = i * step + (step - barW) / 2;
      const barH = Math.max(4, peaks[i] * (height - 12));
      const y = (height - barH) / 2;
      const barProgress = i / count;
      g.fillStyle = barProgress <= progressRatio ? '#7C3AED' : 'rgba(148, 163, 184, 0.45)';
      g.beginPath();
      g.roundRect(x, y, barW, barH, 2);
      g.fill();
    }
  }, [peaks, currentTime, duration, trimStartSec, trimDurationSec]);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (isPlaying) {
      el.pause();
    } else {
      void el.play();
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const el = audioRef.current;
    if (!canvas || !el || duration <= 0) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    el.currentTime = ratio * duration;
    setCurrentTime(el.currentTime);
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 p-3.5 space-y-2.5">
      <audio
        ref={audioRef}
        src={src}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0 && duration === 0) {
            setDuration(d);
            onDurationDetected?.(d);
          }
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        className="hidden"
      />

      {(title || subtitle) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200 truncate">
            <Volume2 className="w-3.5 h-3.5 text-violet-500 shrink-0" />
            <span className="truncate">{title}</span>
          </div>
          {subtitle && (
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {subtitle}
            </span>
          )}
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={togglePlay}
          className="w-9 h-9 rounded-full bg-violet-600 hover:bg-violet-500 text-white flex items-center justify-center shrink-0 transition-colors"
          title={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>

        <div className="flex-1 min-w-0">
          {peaks ? (
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              className="w-full h-16 cursor-pointer block"
              title="Click anywhere on waveform to seek"
            />
          ) : decodeFailed ? (
            <input
              type="range"
              min={0}
              max={duration || 100}
              step={0.1}
              value={currentTime}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (audioRef.current) audioRef.current.currentTime = v;
                setCurrentTime(v);
              }}
              className="w-full accent-violet-600"
            />
          ) : (
            <div className="h-16 flex items-center text-[11px] font-mono text-slate-400">
              Decoding waveform...
            </div>
          )}
        </div>

        <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>
      </div>
    </div>
  );
}
