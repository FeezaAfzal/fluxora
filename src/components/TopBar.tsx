import React from 'react';
import { LogIn, LogOut, Menu, Moon, Search, Sun } from 'lucide-react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import type { PageId } from '../shared/types.ts';

const PAGE_TITLES: Record<PageId, string> = {
  dashboard: 'Home Dashboard',
  'all-tools': 'All Tools',
  documents: 'Document Studio',
  images: 'Image Studio',
  audio: 'Audio Studio',
  'ai-voice': 'AI Voice Studio',
  video: 'Video Studio',
  'ai-enhancement': 'AI Enhancement Studio',
  utilities: 'File Utilities',
  history: 'Processing History',
  'my-files': 'My Files',
  favorites: 'Favorites',
  settings: 'Settings',
  help: 'Help and Support',
};

const DEFAULT_AVATAR_PATH = '/src/assets/images/avatar_studio_default_1794895971000.jpg';

interface TopBarProps {
  onOpenMobileMenu: () => void;
}

export function TopBar({ onOpenMobileMenu }: TopBarProps) {
  const {
    activePage,
    navigateTo,
    searchQuery,
    setSearchQuery,
    preferences,
    updatePreferences,
    user,
    signInWithGoogle,
    signOutUser,
  } = useWorkspace();

  const toggleTheme = () => {
    void updatePreferences({ theme: preferences.theme === 'dark' ? 'light' : 'dark' });
  };

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setSearchQuery(val);
    if (val.trim().length > 0 && activePage !== 'all-tools' && activePage !== 'dashboard') {
      navigateTo('all-tools');
    }
  };

  return (
    <header className="h-16 sticky top-0 z-30 bg-white/85 dark:bg-[#090E1A]/85 backdrop-blur-md border-b border-slate-200 dark:border-slate-800/90 px-4 lg:px-6 flex items-center justify-between gap-4 lg:gap-8">
      {/* Zone 1: Menu toggle + Breadcrumb / Current View Title */}
      <div className="flex items-center gap-3 min-w-0 shrink-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="lg:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2 text-sm whitespace-nowrap">
          <span className="hidden sm:inline text-slate-400 dark:text-slate-500">Workspace</span>
          <span className="hidden sm:inline text-slate-300 dark:text-slate-700">/</span>
          <h1 className="font-display font-semibold text-slate-900 dark:text-white truncate">
            {PAGE_TITLES[activePage]}
          </h1>
        </div>
      </div>

      {/* Zone 2: Global Tool Search */}
      <div className="flex-1 max-w-md hidden md:block">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={handleSearchChange}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && searchQuery.trim()) {
                navigateTo('all-tools');
              }
            }}
            placeholder="Search tools, formats, or studios..."
            className="w-full h-9 pl-9 pr-3 rounded-lg text-sm bg-slate-100 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-500/40"
          />
        </div>
      </div>

      {/* Zone 3: Theme Switch & Account Profile */}
      <div className="flex items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={preferences.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="h-9 w-9 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          {preferences.theme === 'dark' ? (
            <Sun className="w-4 h-4" />
          ) : (
            <Moon className="w-4 h-4" />
          )}
        </button>

        {user ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigateTo('settings')}
              className="flex items-center gap-2 h-9 pl-1.5 pr-3 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <img
                src={user.photoURL || DEFAULT_AVATAR_PATH}
                alt={user.displayName || 'User avatar'}
                referrerPolicy="no-referrer"
                className="w-6 h-6 rounded-md object-cover bg-slate-800"
              />
              <span className="text-xs font-medium text-slate-700 dark:text-slate-200 max-w-[120px] truncate hidden sm:inline">
                {user.displayName || user.email || 'Account'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void signOutUser()}
              title="Sign out"
              aria-label="Sign out"
              className="h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Sign Out</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void signInWithGoogle()}
            className="h-9 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Sign in with Google</span>
          </button>
        )}
      </div>
    </header>
  );
}
