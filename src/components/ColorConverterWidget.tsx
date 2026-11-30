import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { convertHexColor } from '../utils/formatters.ts';

export function ColorConverterWidget() {
  const [hex, setHex] = useState('#7C3AED');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const converted = convertHexColor(hex);

  const handleCopy = (key: string, value: string) => {
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-3">
          <input
            type="color"
            value={converted ? converted.hex : '#7C3AED'}
            onChange={(e) => setHex(e.target.value)}
            aria-label="Pick color"
            className="w-12 h-10 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer bg-transparent"
          />
          <input
            type="text"
            value={hex}
            onChange={(e) => setHex(e.target.value)}
            placeholder="#7C3AED"
            className="h-10 w-36 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/40"
          />
        </div>
        {converted && (
          <div className="text-xs font-mono text-slate-600 dark:text-slate-400 flex items-center gap-4">
            <span>Contrast vs White: {converted.contrastOnWhite}:1</span>
            <span>·</span>
            <span>Contrast vs Dark: {converted.contrastOnDark}:1</span>
          </div>
        )}
      </div>

      {!converted ? (
        <p className="text-sm text-red-600 dark:text-red-400">
          Enter a valid 6-digit hexadecimal color code (for example, #7C3AED).
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {(
            [
              { key: 'hex', label: 'HEX', value: converted.hex },
              { key: 'rgb', label: 'RGB', value: converted.rgb },
              { key: 'hsl', label: 'HSL', value: converted.hsl },
              { key: 'cmyk', label: 'CMYK (Print)', value: converted.cmyk },
            ] as const
          ).map((row) => (
            <div
              key={row.key}
              className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 flex items-center justify-between gap-2"
            >
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{row.label}</p>
                <p className="text-sm font-mono font-medium text-slate-900 dark:text-white">
                  {row.value}
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(row.key, row.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 flex items-center gap-1"
              >
                {copiedKey === row.key ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
