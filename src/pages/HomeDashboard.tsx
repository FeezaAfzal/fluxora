import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  AudioLines,
  FileText,
  Film,
  Image as ImageIcon,
  Mic,
  Search,
  Wand2,
  Wrench,
} from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import { CATEGORY_META, getToolById, TOOL_REGISTRY } from '../shared/toolRegistry.ts';
import type { ToolCategory } from '../shared/types.ts';
import { formatBytes, formatDurationMs, formatTimestamp } from '../utils/formatters.ts';
import { ToolCard } from '../components/ToolCard.tsx';
import { UniversalDropzone } from '../components/UniversalDropzone.tsx';

const CATEGORY_ICONS: Record<ToolCategory, React.ComponentType<{ className?: string }>> = {
  documents: FileText,
  images: ImageIcon,
  audio: AudioLines,
  'ai-voice': Mic,
  video: Film,
  'ai-enhancement': Wand2,
  utilities: Wrench,
};

function detectDestinationForFile(file: File): { page: ToolCategory; toolId: string } {
  const ext = `.${file.name.split('.').pop()?.toLowerCase() || ''}`;
  if (ext === '.pdf') return { page: 'documents', toolId: 'pdf-rotate' };
  if (['.png', '.jpg', '.jpeg', '.webp', '.avif', '.tiff', '.svg'].includes(ext)) {
    return { page: 'images', toolId: 'image-convert' };
  }
  if (['.mp3', '.wav', '.aac', '.flac', '.ogg', '.m4a'].includes(ext)) {
    return { page: 'audio', toolId: 'audio-convert' };
  }
  if (['.mp4', '.mov', '.webm', '.mkv', '.avi'].includes(ext)) {
    return { page: 'video', toolId: 'video-to-mp3' };
  }
  if (ext === '.zip') return { page: 'utilities', toolId: 'zip-extract' };
  if (['.json', '.csv', '.tsv', '.xml'].includes(ext)) {
    return { page: 'utilities', toolId: 'data-convert' };
  }
  return { page: 'utilities', toolId: 'zip-create' };
}

export function HomeDashboard() {
  const {
    preferences,
    history,
    activeJobs,
    runtimeLimits,
    navigateTo,
    searchQuery,
    setSearchQuery,
    setDroppedFileSeed,
    user,
    signInWithGoogle,
  } = useWorkspace();

  const [quickFiles, setQuickFiles] = useState<File[]>([]);
  const [dropError, setDropError] = useState<string | null>(null);

  const recentTools = useMemo(
    () =>
      preferences.recentToolIds
        .map((id) => getToolById(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t))
        .slice(0, 4),
    [preferences.recentToolIds],
  );

  const favoriteTools = useMemo(
    () =>
      preferences.favoriteToolIds
        .map((id) => getToolById(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t))
        .slice(0, 4),
    [preferences.favoriteToolIds],
  );

  const popularTools = useMemo(
    () => TOOL_REGISTRY.filter((t) => t.isPopular).slice(0, 6),
    [],
  );

  const featuredAiTools = useMemo(
    () => TOOL_REGISTRY.filter((t) => t.isFeaturedAI).slice(0, 4),
    [],
  );

  const filteredQuickTools = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return TOOL_REGISTRY.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.shortDescription.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        t.outputFormats.some((f) => f.includes(q)),
    ).slice(0, 6);
  }, [searchQuery]);

  const handleQuickRoute = (incomingFiles: File[]) => {
    setQuickFiles(incomingFiles);
    if (incomingFiles.length === 0) return;
    const dest = detectDestinationForFile(incomingFiles[0]);
    setDroppedFileSeed(incomingFiles);
    navigateTo(dest.page, dest.toolId);
  };

  return (
    <div className="space-y-10">
      {/* Hero Workspace Split: Brand Tagline + Focal Dropzone */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-gradient-to-br from-white via-slate-50/70 to-violet-50/30 dark:from-[#0D1425] dark:via-[#0B1120] dark:to-[#131736]/60 p-6 lg:p-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <div className="lg:col-span-6 space-y-5">
            <div className="space-y-2.5">
              <p className="text-xs font-medium text-violet-600 dark:text-violet-400">
                FLUXORA · Hybrid Browser & Cloud Engine
              </p>
              <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
                Every Format. One Intelligent Workspace.
              </h2>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 max-w-xl leading-relaxed">
                An intelligent platform for file conversion, compression, enhancement and media
                transformation. Lightweight tasks run directly on your device; heavy media and AI
                jobs run securely in the cloud.
              </p>
            </div>

            <div className="relative max-w-lg">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search any tool (e.g. WebP, PDF merge, transcribe, MP3)..."
                className="w-full h-11 pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-500/40"
              />
            </div>

            {!user && (
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                <span>Running in local guest mode.</span>
                <button
                  type="button"
                  onClick={() => void signInWithGoogle()}
                  className="font-medium text-violet-600 dark:text-violet-400 hover:underline"
                >
                  Sign in with Google to sync history & favorites
                </button>
              </div>
            )}
          </div>

          <div className="lg:col-span-6">
            <UniversalDropzone
              files={quickFiles}
              onFilesChange={handleQuickRoute}
              acceptedExtensions={['*']}
              multiple
              maxSizeBytes={runtimeLimits.maxUploadSizeBytes}
              allowSampleImage
              onValidationError={setDropError}
            />
            {dropError && (
              <p className="text-xs text-red-600 dark:text-red-400 mt-2">{dropError}</p>
            )}
          </div>
        </div>

        {filteredQuickTools.length > 0 && (
          <div className="mt-6 pt-6 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Search Matches
              </h3>
              <button
                type="button"
                onClick={() => navigateTo('all-tools')}
                className="text-xs font-medium text-violet-600 dark:text-violet-400 hover:underline"
              >
                View all in catalog
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredQuickTools.map((tool) => (
                <ToolCard key={tool.id} tool={tool} compact />
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Active File Processing Status */}
      {activeJobs.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            File Processing Status
          </h3>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] divide-y divide-slate-200 dark:divide-slate-800">
            {activeJobs.slice(0, 4).map((job) => (
              <div
                key={job.id}
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium text-slate-900 dark:text-white truncate">
                    {job.fileName}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {job.toolName} · {job.runtime === 'browser' ? 'Browser Device' : 'Cloud Server'}
                    {job.errorMessage ? ` · ${job.errorMessage}` : ''}
                  </p>
                </div>
                <span
                  className={`text-xs font-mono font-medium ${
                    job.phase === 'completed'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : job.phase === 'failed'
                        ? 'text-red-600 dark:text-red-400'
                        : job.phase === 'cancelled'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-blue-600 dark:text-blue-400'
                  }`}
                >
                  {job.phase === 'completed'
                    ? 'Completed'
                    : job.phase === 'failed'
                      ? 'Failed'
                      : job.phase === 'cancelled'
                        ? 'Cancelled'
                        : job.progressPercent !== null
                          ? `${job.stageLabel} (${job.progressPercent}%)`
                          : job.stageLabel}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Studio Categories Grid */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            Processing Studios
          </h3>
          <button
            type="button"
            onClick={() => navigateTo('all-tools')}
            className="text-xs font-medium text-violet-600 dark:text-violet-400 hover:underline inline-flex items-center gap-1"
          >
            <span>Browse all {TOOL_REGISTRY.length} tools</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {(Object.keys(CATEGORY_META) as ToolCategory[]).map((catId) => {
            const meta = CATEGORY_META[catId];
            const Icon = CATEGORY_ICONS[catId];
            const toolsInCat = TOOL_REGISTRY.filter((t) => t.category === catId);
            const readyCount = toolsInCat.filter((t) => t.integrationStatus === 'integrated').length;

            return (
              <button
                key={catId}
                type="button"
                onClick={() => navigateTo(catId)}
                className="text-left p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] hover:border-violet-500/60 transition-colors flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="w-9 h-9 rounded-lg bg-violet-600/10 dark:bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="font-display font-semibold text-base text-slate-900 dark:text-white">
                      {meta.studioName}
                    </h4>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                      {meta.tagline}
                    </p>
                  </div>
                </div>
                <div className="text-xs font-mono text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                  {readyCount} ready · {toolsInCat.length} total
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Popular Conversions + Featured AI Tools */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-8">
        <section className="xl:col-span-7 space-y-4">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            Popular Conversions
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {popularTools.map((tool) => (
              <ToolCard key={tool.id} tool={tool} compact />
            ))}
          </div>
        </section>

        <section className="xl:col-span-5 space-y-4">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            Featured AI Tools
          </h3>
          <div className="grid grid-cols-1 gap-4">
            {featuredAiTools.map((tool) => (
              <ToolCard key={tool.id} tool={tool} compact />
            ))}
          </div>
        </section>
      </div>

      {/* Recently Used + Favorites */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <section className="space-y-4">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            Recently Used Tools
          </h3>
          {recentTools.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Tools you run will appear here for one-click return.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {recentTools.map((tool) => (
                <ToolCard key={tool.id} tool={tool} compact />
              ))}
            </div>
          )}
        </section>

        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Quick Access Favorites
            </h3>
            <button
              type="button"
              onClick={() => navigateTo('favorites')}
              className="text-xs font-medium text-violet-600 dark:text-violet-400 hover:underline"
            >
              Manage favorites
            </button>
          </div>
          {favoriteTools.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Star any tool to pin it here.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {favoriteTools.map((tool) => (
                <ToolCard key={tool.id} tool={tool} compact />
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Recent Processing History Table */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            Recent Processing History
          </h3>
          <button
            type="button"
            onClick={() => navigateTo('history')}
            className="text-xs font-medium text-violet-600 dark:text-violet-400 hover:underline"
          >
            View full history
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-x-auto">
          {history.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900 dark:text-white">
                No processing jobs recorded yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Run any image, PDF, audio, video, or utility workflow to view original vs. converted
                metrics here.
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-medium">File</th>
                  <th className="py-3 px-4 font-medium">Tool</th>
                  <th className="py-3 px-4 font-medium">Conversion</th>
                  <th className="py-3 px-4 font-medium text-right">Original</th>
                  <th className="py-3 px-4 font-medium text-right">Output</th>
                  <th className="py-3 px-4 font-medium text-right">Time</th>
                  <th className="py-3 px-4 font-medium text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {history.slice(0, 6).map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-white max-w-[200px] truncate">
                      {item.sourceFileName}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {item.toolName}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-500 dark:text-slate-400 uppercase whitespace-nowrap">
                      {item.sourceFormat} → {item.outputFormat}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-right text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {formatBytes(item.originalSizeBytes)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-right text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {item.status === 'completed' ? formatBytes(item.outputSizeBytes) : '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-right text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDurationMs(item.durationMs)} · {formatTimestamp(item.createdAtMs)}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-right font-medium whitespace-nowrap">
                      <span
                        className={
                          item.status === 'completed'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }
                      >
                        {item.status === 'completed' ? 'Completed' : 'Failed'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
