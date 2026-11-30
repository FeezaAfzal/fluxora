import React, { useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { WorkspaceProvider, useWorkspace } from './contexts/WorkspaceContext.tsx';
import { AllToolsPage } from './pages/AllToolsPage.tsx';
import { FavoritesPage } from './pages/FavoritesPage.tsx';
import { HelpSupportPage } from './pages/HelpSupportPage.tsx';
import { HistoryPage } from './pages/HistoryPage.tsx';
import { HomeDashboard } from './pages/HomeDashboard.tsx';
import { MyFilesPage } from './pages/MyFilesPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { StudioPage } from './pages/StudioPage.tsx';

function WorkspaceShell() {
  const { activePage } = useWorkspace();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const renderPage = () => {
    switch (activePage) {
      case 'dashboard':
        return <HomeDashboard />;
      case 'all-tools':
        return <AllToolsPage />;
      case 'documents':
        return <StudioPage category="documents" />;
      case 'images':
        return <StudioPage category="images" />;
      case 'audio':
        return <StudioPage category="audio" />;
      case 'ai-voice':
        return <StudioPage category="ai-voice" />;
      case 'video':
        return <StudioPage category="video" />;
      case 'ai-enhancement':
        return <StudioPage category="ai-enhancement" />;
      case 'utilities':
        return <StudioPage category="utilities" />;
      case 'history':
        return <HistoryPage />;
      case 'my-files':
        return <MyFilesPage />;
      case 'favorites':
        return <FavoritesPage />;
      case 'settings':
        return <SettingsPage />;
      case 'help':
        return <HelpSupportPage />;
      default:
        return <HomeDashboard />;
    }
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900 dark:bg-[#070B14] dark:text-slate-100">
      <Sidebar
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopBar onOpenMobileMenu={() => setMobileMenuOpen(true)} />
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1400px] w-full mx-auto">
          {renderPage()}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <WorkspaceProvider>
        <WorkspaceShell />
      </WorkspaceProvider>
    </ErrorBoundary>
  );
}
