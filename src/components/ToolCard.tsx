import React from 'react';
import { ArrowUpRight, Star } from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import { CATEGORY_META } from '../shared/toolRegistry.ts';
import type { ToolDefinition } from '../shared/types.ts';

interface ToolCardProps {
  tool: ToolDefinition;
  onSelect?: (tool: ToolDefinition) => void;
  compact?: boolean;
}

export function ToolCard({ tool, onSelect, compact = false }: ToolCardProps) {
  const { preferences, toggleFavorite, navigateTo } = useWorkspace();
  const isFav = preferences.favoriteToolIds.includes(tool.id);
  const categoryMeta = CATEGORY_META[tool.category];

  const handleOpen = () => {
    if (onSelect) {
      onSelect(tool);
    } else {
      navigateTo(tool.category, tool.id);
    }
  };

  return (
    <div
      onClick={handleOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpen();
        }
      }}
      className={`group rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A]/90 hover:border-violet-500/50 dark:hover:border-violet-500/50 transition-colors cursor-pointer flex flex-col justify-between ${
        compact ? 'p-4 gap-3' : 'p-5 gap-4'
      }`}
    >
      <div className="space-y-2">
        {/* Zero-pill metadata kicker */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 truncate">
            <span>{categoryMeta.label}</span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{tool.engineName}</span>
          </div>
          <button
            type="button"
            aria-label={isFav ? `Remove ${tool.name} from favorites` : `Save ${tool.name} to favorites`}
            onClick={(e) => {
              e.stopPropagation();
              void toggleFavorite(tool.id);
            }}
            className={`p-1 rounded-md transition-colors shrink-0 ${
              isFav
                ? 'text-amber-500 hover:bg-amber-500/10'
                : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Star className={`w-4 h-4 ${isFav ? 'fill-amber-500' : ''}`} />
          </button>
        </div>

        <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white group-hover:text-violet-600 dark:group-hover:text-violet-400 transition-colors">
          {tool.name}
        </h3>

        <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed line-clamp-2">
          {tool.shortDescription}
        </p>
      </div>

      <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2 text-xs">
        <span
          className={
            tool.integrationStatus === 'integrated'
              ? 'font-medium text-emerald-600 dark:text-emerald-400'
              : 'font-medium text-slate-500 dark:text-slate-400'
          }
        >
          {tool.integrationStatus === 'integrated' ? 'Ready to process' : 'Roadmap interface'}
        </span>

        <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300 group-hover:text-violet-600 dark:group-hover:text-violet-400 whitespace-nowrap">
          <span>{tool.integrationStatus === 'integrated' ? 'Open tool' : 'View spec'}</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </span>
      </div>
    </div>
  );
}
