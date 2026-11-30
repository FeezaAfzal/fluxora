import React, { useState } from 'react';
import { Check, LogIn, LogOut } from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import type { ExecutionPreference } from '../shared/engineContracts.ts';

const DEFAULT_AVATAR_PATH = '/src/assets/images/avatar_studio_default_1794895971000.jpg';

export function SettingsPage() {
  const {
    user,
    signInWithGoogle,
    signOutUser,
    preferences,
    updatePreferences,
    executionPreference,
    setExecutionPreference,
    browserMaxFileMb,
    setBrowserMaxFileMb,
    runtimeLimits,
    authError,
  } = useWorkspace();
  const [savedNotice, setSavedNotice] = useState(false);

  const flashSaved = () => {
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const applyUpdate = async (patch: Parameters<typeof updatePreferences>[0]) => {
    await updatePreferences(patch);
    flashSaved();
  };

  const maxSliderMb = Math.max(8, Math.min(50, runtimeLimits.maxUploadSizeMb));

  return (
    <div className="max-w-3xl space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Workspace Settings
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Configure theme appearance, hybrid browser/cloud routing, default compression, and
            temporary file retention.
          </p>
        </div>
        {savedNotice && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <Check className="w-4 h-4" />
            <span>Preferences saved</span>
          </span>
        )}
      </div>

      {/* Account Card */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-4">
        <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
          Firebase Account & Sync
        </h3>

        {user ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <img
                src={user.photoURL || DEFAULT_AVATAR_PATH}
                alt={user.displayName || 'User avatar'}
                referrerPolicy="no-referrer"
                className="w-12 h-12 rounded-xl object-cover border border-slate-200 dark:border-slate-700"
              />
              <div>
                <p className="font-medium text-sm text-slate-900 dark:text-white">
                  {user.displayName || 'Authenticated User'}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">{user.email}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void signOutUser()}
              className="h-9 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md">
              Sign in with your Google account to persist preferences, favorite tools, and processing
              history to Firestore.
            </p>
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              className="h-9 px-4 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign in with Google</span>
            </button>
          </div>
        )}
        {authError && (
          <p className="text-xs text-red-600 dark:text-red-400">{authError}</p>
        )}
      </section>

      {/* Hybrid Execution Routing */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-5">
        <div className="space-y-1">
          <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
            Hybrid Execution Routing
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Lightweight image, PDF, ZIP, and structured data operations can execute locally on your
            device for zero upload latency, while demanding tasks route to FLUXORA Cloud engines.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Default Runtime Mode
            </label>
            <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-fit">
              {(
                [
                  { id: 'auto', label: 'Smart Auto' },
                  { id: 'browser', label: 'Browser' },
                  { id: 'cloud', label: 'Cloud' },
                ] as { id: ExecutionPreference; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setExecutionPreference(opt.id);
                    flashSaved();
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                    executionPreference === opt.id
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
              <span>Browser Payload Threshold</span>
              <span className="font-mono text-slate-900 dark:text-white">{browserMaxFileMb} MB</span>
            </div>
            <input
              type="range"
              min={1}
              max={maxSliderMb}
              value={Math.min(browserMaxFileMb, maxSliderMb)}
              onChange={(e) => {
                setBrowserMaxFileMb(Number(e.target.value));
                flashSaved();
              }}
              className="w-full accent-violet-600"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Files above {browserMaxFileMb} MB route to Cloud automatically. Cloud upload limit:{' '}
              {runtimeLimits.maxUploadSizeMb} MB ({runtimeLimits.maxFilesPerRequest} files max).
            </p>
          </div>
        </div>
      </section>

      {/* Appearance & Defaults */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-6">
        <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
          Interface & Conversion Defaults
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Color Theme
            </label>
            <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-fit">
              {(['dark', 'light'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => void applyUpdate({ theme: t })}
                  className={`px-3.5 py-1.5 rounded-md text-xs font-medium capitalize ${
                    preferences.theme === t
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {t} Mode
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
              Default Image Output Format
            </label>
            <select
              value={preferences.defaultImageFormat}
              onChange={(e) =>
                void applyUpdate({
                  defaultImageFormat: e.target.value as 'webp' | 'png' | 'jpg' | 'avif' | 'tiff',
                })
              }
              className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
            >
              <option value="webp">WebP</option>
              <option value="png">PNG</option>
              <option value="jpg">JPG</option>
              <option value="avif">AVIF</option>
              <option value="tiff">TIFF</option>
            </select>
          </div>

          <div className="space-y-2">
            <div className="flex justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
              <span>Default Compression Quality</span>
              <span className="font-mono text-slate-900 dark:text-white">
                {preferences.defaultImageQuality}%
              </span>
            </div>
            <input
              type="range"
              min={10}
              max={100}
              value={preferences.defaultImageQuality}
              onChange={(e) =>
                void applyUpdate({ defaultImageQuality: Number(e.target.value) })
              }
              className="w-full accent-violet-600"
            />
          </div>
        </div>
      </section>

      {/* Security & Retention Policy */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-5">
        <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
          Temporary Storage & Privacy Policy
        </h3>

        <div className="space-y-2 max-w-sm">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Automatic File Retention Window
          </label>
          <select
            value={preferences.retentionMinutes}
            onChange={(e) => void applyUpdate({ retentionMinutes: Number(e.target.value) })}
            className="h-9 w-full px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
          >
            <option value={15}>15 minutes</option>
            <option value={60}>60 minutes (1 hour)</option>
            <option value={360}>360 minutes (6 hours)</option>
            <option value={1440}>1440 minutes (24 hours)</option>
          </select>
        </div>

        <label className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={preferences.autoDeleteAfterDownload}
            onChange={(e) =>
              void applyUpdate({ autoDeleteAfterDownload: e.target.checked })
            }
            className="mt-1 rounded border-slate-300 dark:border-slate-700 text-violet-600"
          />
          <div>
            <span className="font-medium block">Delete temporary file immediately after download</span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              When enabled, cloud-processed files are purged from ephemeral storage right after your
              browser finishes downloading them.
            </span>
          </div>
        </label>
      </section>
    </div>
  );
}
