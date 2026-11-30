import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import { CATEGORY_META, TOOL_REGISTRY } from '../shared/toolRegistry.ts';
import type { ToolCategory } from '../shared/types.ts';
import { ToolCard } from '../components/ToolCard.tsx';

export function AllToolsPage() {
  const { searchQuery, setSearchQuery } = useWorkspace();
  const [categoryFilter, setCategoryFilter] = useState<'all' | ToolCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'integrated' | 'planned'>('all');

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return TOOL_REGISTRY.filter((tool) => {
      if (categoryFilter !== 'all' && tool.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && tool.integrationStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.shortDescription.toLowerCase().includes(q) ||
        tool.engineName.toLowerCase().includes(q) ||
        tool.outputFormats.some((f) => f.includes(q)) ||
        tool.acceptedExtensions.some((e) => e.includes(q))
      );
    });
  }, [searchQuery, categoryFilter, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
          All Conversion & Processing Tools
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Browse every active processing engine and upcoming modular adapter across all 7 studios.
        </p>
      </div>

      {/* Filter Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by name, format, or engine..."
            className="w-full h-10 pl-10 pr-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-violet-500/40"
          />
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 self-start">
          {(
            [
              { id: 'all', label: 'All Tools' },
              { id: 'integrated', label: 'Ready Now' },
              { id: 'planned', label: 'Roadmap' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                statusFilter === tab.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setCategoryFilter('all')}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
            categoryFilter === 'all'
              ? 'border-violet-600 bg-violet-600 text-white'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] text-slate-700 dark:text-slate-300'
          }`}
        >
          All Categories ({TOOL_REGISTRY.length})
        </button>
        {(Object.keys(CATEGORY_META) as ToolCategory[]).map((catId) => {
          const count = TOOL_REGISTRY.filter((t) => t.category === catId).length;
          return (
            <button
              key={catId}
              type="button"
              onClick={() => setCategoryFilter(catId)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                categoryFilter === catId
                  ? 'border-violet-600 bg-violet-600 text-white'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] text-slate-700 dark:text-slate-300'
              }`}
            >
              {CATEGORY_META[catId].label} ({count})
            </button>
          );
        })}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-10 text-center space-y-2">
          <p className="text-sm font-medium text-slate-900 dark:text-white">
            No matching tools found
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Try clearing your search query or switching category filters.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((tool) => (
            <ToolCard key={tool.id} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}
