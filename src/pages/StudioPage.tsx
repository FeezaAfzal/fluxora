import React, { useEffect, useState } from 'react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';
import { CATEGORY_META, getToolsByCategory } from '../shared/toolRegistry.ts';
import type { ToolCategory } from '../shared/types.ts';
import { ConversionWorkspace } from '../components/ConversionWorkspace.tsx';
import { DocumentStudio } from '../components/DocumentStudio.tsx';
import { ImageStudio } from '../components/ImageStudio.tsx';
import { AudioStudio } from '../components/AudioStudio.tsx';
import { VoiceStudio } from '../components/VoiceStudio.tsx';
import { VideoStudio } from '../components/VideoStudio.tsx';
import { AiEnhancementStudio } from '../components/AiEnhancementStudio.tsx';

interface StudioPageProps {
  category: ToolCategory;
}

export function StudioPage({ category }: StudioPageProps) {
  const { selectedToolId, navigateTo } = useWorkspace();
  const meta = CATEGORY_META[category];
  const tools = getToolsByCategory(category);

  const initialTool =
    tools.find((t) => t.id === selectedToolId) ||
    tools.find((t) => t.integrationStatus === 'integrated') ||
    tools[0];

  const [activeToolId, setActiveToolId] = useState<string>(initialTool.id);

  useEffect(() => {
    const match = tools.find((t) => t.id === selectedToolId);
    if (match) {
      setActiveToolId(match.id);
    } else {
      const firstReady = tools.find((t) => t.integrationStatus === 'integrated') || tools[0];
      setActiveToolId(firstReady.id);
    }
  }, [category, selectedToolId]);

  const activeTool = tools.find((t) => t.id === activeToolId) || tools[0];

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs font-medium text-violet-600 dark:text-violet-400">
          {meta.label} Studio
        </p>
        <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
          {meta.studioName}
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
          {meta.description}
        </p>
      </div>

      {/* Studio Tool Selector */}
      <div className="flex flex-wrap gap-2">
        {tools.map((tool) => {
          const isSelected = tool.id === activeTool.id;
          return (
            <button
              key={tool.id}
              type="button"
              onClick={() => {
                setActiveToolId(tool.id);
                navigateTo(category, tool.id);
              }}
              className={`px-3.5 py-2 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap inline-flex items-center gap-2 ${
                isSelected
                  ? 'border-violet-600 bg-violet-600 text-white'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] text-slate-700 dark:text-slate-300 hover:border-violet-500/50'
              }`}
            >
              <span>{tool.name}</span>
              {tool.integrationStatus === 'planned' && (
                <span className="opacity-70 text-[11px]">(External)</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Active Studio Workspace */}
      {category === 'documents' ? (
        <DocumentStudio tool={activeTool} />
      ) : category === 'images' ? (
        <ImageStudio tool={activeTool} />
      ) : category === 'audio' ? (
        <AudioStudio tool={activeTool} />
      ) : category === 'ai-voice' ? (
        <VoiceStudio tool={activeTool} />
      ) : category === 'video' ? (
        <VideoStudio tool={activeTool} />
      ) : category === 'ai-enhancement' ? (
        <AiEnhancementStudio tool={activeTool} />
      ) : (
        <ConversionWorkspace tool={activeTool} />
      )}
    </div>
  );
}
