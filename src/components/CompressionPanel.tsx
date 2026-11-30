import React from 'react';
import { Info, Lock, Unlock } from 'lucide-react';
import type { CompressionSettings } from '../shared/types.ts';
import { formatBytes } from '../utils/formatters.ts';

interface CompressionPanelProps {
  settings: CompressionSettings;
  onChange: (next: CompressionSettings) => void;
  originalSizeBytes?: number;
  outputFormat: string;
}

const PRESET_OPTIONS: Array<{
  id: CompressionSettings['resolutionPreset'];
  label: string;
}> = [
  { id: 'original', label: 'Original' },
  { id: '4k', label: '4K (2160p)' },
  { id: '1080p', label: '1080p' },
  { id: '720p', label: '720p' },
  { id: '480p', label: '480p' },
  { id: 'square-1080', label: 'Square 1080×1080' },
  { id: 'story-1080', label: 'Story 1080×1920' },
  { id: 'og-1200', label: 'OpenGraph 1200×630' },
];

function previewPixels(raw: string, unit: 'px' | 'in' | 'cm' | 'mm', dpi: number): number | null {
  const v = Number(raw);
  if (!raw || !Number.isFinite(v) || v <= 0) return null;
  if (unit === 'in') return Math.round(v * dpi);
  if (unit === 'cm') return Math.round((v / 2.54) * dpi);
  if (unit === 'mm') return Math.round((v / 25.4) * dpi);
  return Math.round(v);
}

export function CompressionPanel({
  settings,
  onChange,
  originalSizeBytes = 0,
  outputFormat,
}: CompressionPanelProps) {
  const fmt = outputFormat.toLowerCase();
  const isJpg = fmt === 'jpg' || fmt === 'jpeg';
  const unit = settings.dimensionUnit ?? 'px';
  const dpi = settings.dpi ?? 96;

  const patch = (partial: Partial<CompressionSettings>) => {
    onChange({ ...settings, ...partial });
  };

  const effectiveLossless = settings.lossless && !isJpg;

  const estimatedBytes =
    originalSizeBytes > 0
      ? effectiveLossless
        ? fmt === 'png'
          ? Math.round(originalSizeBytes * 0.92)
          : Math.round(originalSizeBytes * 0.78)
        : Math.round(originalSizeBytes * (0.16 + (settings.quality / 100) * 0.68))
      : 0;

  const pxW = previewPixels(settings.width, unit, dpi);
  const pxH = previewPixels(settings.height, unit, dpi);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
            Smart Compression & Sizing Controls
          </h4>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Configure quality, exact KB/MB ceiling, physical dimensions, or lossless preservation.
          </p>
        </div>

        <label
          className={`inline-flex items-center gap-2 text-xs font-medium ${
            isJpg
              ? 'text-slate-400 dark:text-slate-500 cursor-not-allowed'
              : 'text-slate-700 dark:text-slate-200 cursor-pointer'
          }`}
        >
          <input
            type="checkbox"
            disabled={isJpg}
            checked={effectiveLossless}
            onChange={(e) => patch({ lossless: e.target.checked })}
            className="rounded border-slate-300 dark:border-slate-700 text-violet-600 focus:ring-violet-500 disabled:opacity-50"
          />
          <span>
            Lossless mode ({outputFormat.toUpperCase()}
            {isJpg ? ' — unsupported' : ''})
          </span>
        </label>
      </div>

      {isJpg && (
        <div className="flex items-start gap-2 rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
          <Info className="w-3.5 h-3.5 text-blue-500 shrink-0 mt-0.5" />
          <span>
            JPEG is always lossy DCT compression (zero quality loss is not possible in JPG). For
            true lossless pixels, switch output to <strong className="text-slate-900 dark:text-white">PNG</strong>,{' '}
            <strong className="text-slate-900 dark:text-white">WebP</strong>, or{' '}
            <strong className="text-slate-900 dark:text-white">AVIF</strong>.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Target File Size */}
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Target File Size Ceiling (optional)
          </label>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min="1"
              placeholder="e.g. 250"
              value={settings.targetSizeValue}
              onChange={(e) => patch({ targetSizeValue: e.target.value, enabled: Boolean(e.target.value) })}
              className="flex-1 h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/40"
            />
            <div className="flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800">
              {(['KB', 'MB'] as const).map((szUnit) => (
                <button
                  key={szUnit}
                  type="button"
                  onClick={() => patch({ targetSizeUnit: szUnit, enabled: true })}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    settings.targetSizeUnit === szUnit
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {szUnit}
                </button>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Runs iterative encoder search and explains alternatives if target requires resizing or format changes.
          </p>
        </div>

        {/* Quality Percentage */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
            <span>Compression Quality</span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-white">
              {effectiveLossless ? '100% (Lossless)' : `${settings.quality}%`}
            </span>
          </div>
          <input
            type="range"
            min={5}
            max={100}
            disabled={effectiveLossless}
            value={effectiveLossless ? 100 : settings.quality}
            onChange={(e) => patch({ quality: Number(e.target.value) })}
            className="w-full accent-violet-600 disabled:opacity-50"
          />
          {originalSizeBytes > 0 && (
            <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Heuristic estimate: ~{formatBytes(estimatedBytes)} (exact size depends on image detail)
            </p>
          )}
        </div>

        {/* Custom Dimensions, Measurement Units & Aspect Lock */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Custom Dimensions ({unit})
            </label>
            <button
              type="button"
              onClick={() => patch({ preserveAspectRatio: !settings.preserveAspectRatio })}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-violet-600 dark:text-violet-400 hover:underline"
            >
              {settings.preserveAspectRatio ? (
                <>
                  <Lock className="w-3 h-3" />
                  <span>Lock aspect ratio</span>
                </>
              ) : (
                <>
                  <Unlock className="w-3 h-3" />
                  <span>Unlock (stretch freely)</span>
                </>
              )}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <input
              type="number"
              min="0.1"
              step={unit === 'px' ? '1' : '0.1'}
              max="16000"
              placeholder={`Width (${unit})`}
              value={settings.width}
              onChange={(e) => patch({ width: e.target.value })}
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/40"
            />
            <input
              type="number"
              min="0.1"
              step={unit === 'px' ? '1' : '0.1'}
              max="16000"
              placeholder={`Height (${unit})`}
              value={settings.height}
              onChange={(e) => patch({ height: e.target.value })}
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/40"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center p-0.5 rounded-lg bg-slate-200/70 dark:bg-slate-800">
              {(['px', 'in', 'cm', 'mm'] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => patch({ dimensionUnit: u })}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-medium transition-colors ${
                    unit === u
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {u}
                </button>
              ))}
            </div>

            {unit !== 'px' && (
              <div className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                <span>DPI:</span>
                <select
                  value={dpi}
                  onChange={(e) => patch({ dpi: Number(e.target.value) })}
                  className="h-6 px-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-[11px]"
                >
                  <option value={72}>72</option>
                  <option value={96}>96</option>
                  <option value={150}>150</option>
                  <option value={300}>300</option>
                </select>
              </div>
            )}
          </div>

          {unit !== 'px' && (pxW || pxH) && (
            <p className="text-[11px] font-mono text-violet-600 dark:text-violet-400">
              Equivalent output target: {pxW ?? 'auto'} × {pxH ?? 'auto'} px @ {dpi} DPI
            </p>
          )}
        </div>

        {/* Dimension & Social Presets */}
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Preset Dimensions {settings.width || settings.height ? '(overridden by custom inputs)' : ''}
          </label>
          <div className="flex flex-wrap gap-1.5">
            {PRESET_OPTIONS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => patch({ resolutionPreset: preset.id, width: '', height: '' })}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                  settings.resolutionPreset === preset.id && !settings.width && !settings.height
                    ? 'border-violet-600 bg-violet-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-violet-500/50'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
