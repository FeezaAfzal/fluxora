import React from 'react';
import {
  AudioLines,
  Bookmark,
  Clock,
  FileText,
  Film,
  FolderOpen,
  Grid2x2,
  HelpCircle,
  Home,
  Image as ImageIcon,
  Mic,
  Settings,
  Wand2,
  Wrench,
  X,
} from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import type { PageId } from '../shared/types.ts';
import { FluxoraLogo } from './FluxoraLogo.tsx';

interface NavItem {
  id: PageId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const WORKSPACE_NAV: NavItem[] = [
  { id: 'dashboard', label: 'Home Dashboard', icon: Home },
  { id: 'all-tools', label: 'All Tools', icon: Grid2x2 },
];

const STUDIO_NAV: NavItem[] = [
  { id: 'documents', label: 'Document Studio', icon: FileText },
  { id: 'images', label: 'Image Studio', icon: ImageIcon },
  { id: 'audio', label: 'Audio Studio', icon: AudioLines },
  { id: 'ai-voice', label: 'AI Voice Studio', icon: Mic },
  { id: 'video', label: 'Video Studio', icon: Film },
  { id: 'ai-enhancement', label: 'AI Enhancement Studio', icon: Wand2 },
  { id: 'utilities', label: 'File Utilities', icon: Wrench },
];

const LIBRARY_NAV: NavItem[] = [
  { id: 'history', label: 'Processing History', icon: Clock },
  { id: 'my-files', label: 'My Files', icon: FolderOpen },
  { id: 'favorites', label: 'Favorites', icon: Bookmark },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'help', label: 'Help and Support', icon: HelpCircle },
];

interface SidebarProps {
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({ mobileOpen, onCloseMobile }: SidebarProps) {
  const { activePage, navigateTo, savedFiles, preferences } = useWorkspace();

  const handleSelect = (id: PageId) => {
    navigateTo(id);
    onCloseMobile();
  };

  const renderGroup = (title: string, items: NavItem[]) => (
    <div className="space-y-1">
      <div className="px-3 py-1.5 text-[11px] font-medium tracking-wide text-slate-500 dark:text-slate-400">
        {title}
      </div>
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = activePage === item.id;
        const badgeCount =
          item.id === 'my-files'
            ? savedFiles.length
            : item.id === 'favorites'
              ? preferences.favoriteToolIds.length
              : null;

        return (
          <button
            key={item.id}
            type="button"
            onClick={() => handleSelect(item.id)}
            className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
              isActive
                ? 'bg-violet-600/12 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800/60'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  isActive
                    ? 'text-violet-600 dark:text-violet-400'
                    : 'text-slate-400 dark:text-slate-500'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </span>
            {badgeCount !== null && badgeCount > 0 && (
              <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500">
                {badgeCount}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white dark:bg-[#0B1120] border-r border-slate-200 dark:border-slate-800/90">
      <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800/90 shrink-0">
        <button
          type="button"
          onClick={() => handleSelect('dashboard')}
          className="flex items-center gap-2.5 text-left focus:outline-none whitespace-nowrap shrink-0"
        >
          <FluxoraLogo className="w-8 h-8 shrink-0" />
          <span className="font-display font-bold text-base tracking-tight text-slate-900 dark:text-white">
            FLUXORA
          </span>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {renderGroup('Workspace', WORKSPACE_NAV)}
        <div className="border-t border-slate-200/70 dark:border-slate-800/70 pt-3">
          {renderGroup('Processing Studios', STUDIO_NAV)}
        </div>
        <div className="border-t border-slate-200/70 dark:border-slate-800/70 pt-3">
          {renderGroup('Library & Account', LIBRARY_NAV)}
        </div>
      </nav>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 h-screen sticky top-0">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
