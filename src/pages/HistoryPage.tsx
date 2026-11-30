import React, { useMemo, useState } from 'react';
import { Search, Trash2 } from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import { formatBytes, formatDurationMs, formatTimestamp } from '../utils/formatters.ts';

export function HistoryPage() {
  const { history, deleteHistoryItem, navigateTo, user } = useWorkspace();
  const [filterText, setFilterText] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'failed'>('all');

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return history.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        item.sourceFileName.toLowerCase().includes(q) ||
        item.toolName.toLowerCase().includes(q) ||
        item.outputFormat.toLowerCase().includes(q)
      );
    });
  }, [history, filterText, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Processing History
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {user
              ? 'Synced securely to your private Firestore workspace log.'
              : 'Showing local session history. Sign in with Google to persist across sessions.'}
          </p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter history by filename or tool..."
            className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-white"
          />
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 self-start">
          {(['all', 'completed', 'failed'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`px-3 py-1 rounded-md text-xs font-medium capitalize ${
                statusFilter === s
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-x-auto">
        {filtered.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900 dark:text-white">
              No matching processing records
            </p>
            <button
              type="button"
              onClick={() => navigateTo('images', 'image-convert')}
              className="px-4 py-2 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-500"
            >
              Open Image Converter
            </button>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4 font-medium">Input File</th>
                <th className="py-3 px-4 font-medium">Tool</th>
                <th className="py-3 px-4 font-medium">Conversion</th>
                <th className="py-3 px-4 font-medium text-right">Original</th>
                <th className="py-3 px-4 font-medium text-right">Output</th>
                <th className="py-3 px-4 font-medium text-right">Duration</th>
                <th className="py-3 px-4 font-medium text-right">Status</th>
                <th className="py-3 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filtered.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-medium text-slate-900 dark:text-white max-w-[220px] truncate">
                    {item.sourceFileName}
                  </td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {item.toolName}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs uppercase text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {item.sourceFormat} → {item.outputFormat}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-right text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {formatBytes(item.originalSizeBytes)}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-right text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    {item.status === 'completed' ? formatBytes(item.outputSizeBytes) : '—'}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-right text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {formatDurationMs(item.durationMs)} · {formatTimestamp(item.createdAtMs)}
                  </td>
                  <td className="py-3 px-4 text-xs text-right font-medium whitespace-nowrap">
                    <span
                      title={item.errorMessage}
                      className={
                        item.status === 'completed'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      }
                    >
                      {item.status === 'completed' ? 'Completed' : 'Failed'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      type="button"
                      aria-label="Delete history record"
                      onClick={() => void deleteHistoryItem(item.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
