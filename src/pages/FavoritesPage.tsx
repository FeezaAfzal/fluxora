import React, { useMemo } from 'react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import { getToolById } from '../shared/toolRegistry.ts';
import { ToolCard } from '../components/ToolCard.tsx';

export function FavoritesPage() {
  const { preferences, navigateTo } = useWorkspace();

  const favoriteTools = useMemo(
    () =>
      preferences.favoriteToolIds
        .map((id) => getToolById(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t)),
    [preferences.favoriteToolIds],
  );

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
          Favorite Tools
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Pin frequently used converters and AI studios for rapid access across your workspace.
        </p>
      </div>

      {favoriteTools.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-10 text-center space-y-3">
          <p className="text-sm font-medium text-slate-900 dark:text-white">
            No favorite tools pinned yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Click the star icon on any tool card to add it to your Favorites list.
          </p>
          <button
            type="button"
            onClick={() => navigateTo('all-tools')}
            className="px-4 py-2 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-500"
          >
            Browse All Tools
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {favoriteTools.map((tool) => (
            <ToolCard key={tool.id} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}
