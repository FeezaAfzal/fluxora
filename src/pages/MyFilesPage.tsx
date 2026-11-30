import React, { useState } from 'react';
import { Archive, Download, ExternalLink, Trash2 } from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import { downloadBatchArtifacts } from '../services/processingClient.ts';
import type { ProcessedFileArtifact, SavedFileRecord } from '../shared/types.ts';
import { formatBytes, formatTimeRemaining, formatTimestamp } from '../utils/formatters.ts';

export function MyFilesPage() {
  const { savedFiles, localArtifactBlobs, deleteSavedFile, preferences, navigateTo } =
    useWorkspace();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchError, setBatchError] = useState<string | null>(null);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const resolveFileState = (file: SavedFileRecord) => {
    const isBrowser = file.runtime === 'browser' || file.id.startsWith('local_');
    const localArtifact = isBrowser ? localArtifactBlobs[file.id] : undefined;
    const sessionExpired = isBrowser && !localArtifact?.blob;
    const ttlExpired = Date.now() > file.expiresAtMs;
    const expired = ttlExpired || sessionExpired;

    return {
      runtime: isBrowser ? ('browser' as const) : ('cloud' as const),
      localArtifact,
      sessionExpired,
      expired,
      downloadUrl: isBrowser ? localArtifact?.downloadUrl : file.downloadUrl,
      previewUrl: isBrowser ? localArtifact?.previewUrl : file.previewUrl,
    };
  };

  const handleBatchDownload = async () => {
    setBatchError(null);
    const targetFiles =
      selectedIds.length > 0
        ? savedFiles.filter((f) => selectedIds.includes(f.id))
        : savedFiles;

    if (targetFiles.length === 0) return;

    const downloadable: ProcessedFileArtifact[] = [];
    for (const f of targetFiles) {
      const state = resolveFileState(f);
      if (state.expired || !state.downloadUrl) continue;
      downloadable.push({
        fileId: f.id,
        fileName: f.fileName,
        format: f.format,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        downloadUrl: state.downloadUrl,
        previewUrl: state.previewUrl,
        expiresAtMs: f.expiresAtMs,
        runtime: state.runtime,
        blob: state.localArtifact?.blob,
      });
    }

    if (downloadable.length === 0) {
      setBatchError('Selected artifacts have expired or are no longer available in this session.');
      return;
    }

    try {
      await downloadBatchArtifacts(downloadable);
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : 'Batch ZIP download failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            My Files
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Processed artifacts across local browser memory and temporary cloud storage (cloud
            files purge after {preferences.retentionMinutes} minutes).
          </p>
        </div>

        {savedFiles.length > 0 && (
          <button
            type="button"
            onClick={() => void handleBatchDownload()}
            className="h-9 px-4 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Archive className="w-3.5 h-3.5" />
            <span>
              {selectedIds.length > 0
                ? `Download Selected (${selectedIds.length}) as ZIP`
                : `Download All (${savedFiles.length}) as ZIP`}
            </span>
          </button>
        )}
      </div>

      {batchError && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
          {batchError}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-x-auto">
        {savedFiles.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900 dark:text-white">
              No active temporary files
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Processed outputs appear here until their temporary retention timer expires or you
              delete them.
            </p>
            <button
              type="button"
              onClick={() => navigateTo('images', 'image-compress')}
              className="px-4 py-2 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-500"
            >
              Process a File
            </button>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4 w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all files"
                    checked={selectedIds.length === savedFiles.length && savedFiles.length > 0}
                    onChange={(e) =>
                      setSelectedIds(e.target.checked ? savedFiles.map((f) => f.id) : [])
                    }
                  />
                </th>
                <th className="py-3 px-4 font-medium">File Name</th>
                <th className="py-3 px-4 font-medium">Format</th>
                <th className="py-3 px-4 font-medium">Runtime</th>
                <th className="py-3 px-4 font-medium text-right">Size</th>
                <th className="py-3 px-4 font-medium text-right">Created</th>
                <th className="py-3 px-4 font-medium text-right">Availability</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {savedFiles.map((file) => {
                const state = resolveFileState(file);
                return (
                  <tr key={file.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(file.id)}
                        onChange={() => toggleSelect(file.id)}
                        aria-label={`Select ${file.fileName}`}
                      />
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900 dark:text-white max-w-[240px] truncate">
                      {file.fileName}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs uppercase text-slate-500 dark:text-slate-400">
                      {file.format}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      {state.runtime === 'browser' ? 'Browser' : 'Cloud'}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-right text-slate-600 dark:text-slate-300">
                      {formatBytes(file.sizeBytes)}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-right text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatTimestamp(file.createdAtMs)}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-right whitespace-nowrap">
                      <span
                        className={
                          state.expired
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-slate-600 dark:text-slate-300'
                        }
                      >
                        {state.sessionExpired
                          ? 'Session Ended'
                          : formatTimeRemaining(file.expiresAtMs)}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {!state.expired && state.previewUrl && (
                          <a
                            href={state.previewUrl}
                            target="_blank"
                            rel="noreferrer"
                            title="Preview file"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-violet-600 hover:bg-violet-500/10"
                          >
                            <ExternalLink className="w-4 h-4" />
                          </a>
                        )}
                        {!state.expired && state.downloadUrl && (
                          <a
                            href={state.downloadUrl}
                            download={file.fileName}
                            title="Download file"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-500/10"
                          >
                            <Download className="w-4 h-4" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => void deleteSavedFile(file.id)}
                          title="Delete file"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
