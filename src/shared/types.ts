import type { ExecutionRuntime, JobStatus } from './engineContracts.ts';

export type PageId =
  | 'dashboard'
  | 'all-tools'
  | 'documents'
  | 'images'
  | 'audio'
  | 'ai-voice'
  | 'video'
  | 'ai-enhancement'
  | 'utilities'
  | 'history'
  | 'my-files'
  | 'favorites'
  | 'settings'
  | 'help';

export type ToolCategory =
  | 'documents'
  | 'images'
  | 'audio'
  | 'ai-voice'
  | 'video'
  | 'ai-enhancement'
  | 'utilities';

export type IntegrationStatus = 'integrated' | 'planned';

export type InputKind = 'single-file' | 'multi-file' | 'text-input' | 'none';

export interface ToolDefinition {
  id: string;
  name: string;
  shortDescription: string;
  category: ToolCategory;
  integrationStatus: IntegrationStatus;
  engineName: string;
  inputKind: InputKind;
  acceptedExtensions: string[];
  acceptedMimeTypes: string[];
  outputFormats: string[];
  defaultOutputFormat: string;
  supportsBrowserExecution?: boolean;
  browserOutputFormats?: string[];
  supportsCompression?: boolean;
  supportsPreview?: boolean;
  requiresVoiceConsent?: boolean;
  isFeaturedAI?: boolean;
  isPopular?: boolean;
  maxFiles?: number;
  plannedReason?: string;
}

export interface CompressionSettings {
  enabled: boolean;
  targetSizeValue: string;
  targetSizeUnit: 'KB' | 'MB';
  quality: number;
  width: string;
  height: string;
  dimensionUnit?: 'px' | 'in' | 'cm' | 'mm';
  dpi?: number;
  preserveAspectRatio: boolean;
  lossless: boolean;
  resolutionPreset: 'original' | '4k' | '1080p' | '720p' | '480p' | 'square-1080' | 'story-1080' | 'og-1200';
}

export interface ProcessedFileArtifact {
  fileId: string;
  fileName: string;
  format: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  previewUrl?: string;
  expiresAtMs: number;
  runtime?: ExecutionRuntime;
  blob?: Blob;
}

export interface ProcessingResultPayload {
  jobId: string;
  toolId: string;
  toolName: string;
  category: ToolCategory;
  runtime: ExecutionRuntime;
  sourceFileName: string;
  sourceFormat: string;
  outputFormat: string;
  originalSizeBytes: number;
  outputSizeBytes: number;
  durationMs: number;
  artifacts: ProcessedFileArtifact[];
  textOutput?: string;
  metadataReport?: Record<string, unknown>;
  compressionReport?: {
    targetRequestedBytes?: number;
    targetAchieved: boolean;
    qualityUsed?: number;
    originalDimensions?: { width: number; height: number };
    outputDimensions?: { width: number; height: number };
    ratioPercent: number;
    note: string;
    suggestedAlternatives?: string[];
  };
}

export interface HistoryRecord {
  id: string;
  userId: string;
  toolId: string;
  toolName: string;
  category: ToolCategory;
  sourceFileName: string;
  sourceFormat: string;
  outputFormat: string;
  originalSizeBytes: number;
  outputSizeBytes: number;
  status: 'completed' | 'failed';
  errorMessage?: string;
  durationMs: number;
  createdAtMs: number;
}

export interface SavedFileRecord {
  id: string;
  userId: string;
  fileName: string;
  format: string;
  mimeType: string;
  sizeBytes: number;
  toolId: string;
  category: ToolCategory;
  expiresAtMs: number;
  createdAtMs: number;
  downloadUrl?: string;
  previewUrl?: string;
  runtime?: ExecutionRuntime;
}

export interface UserPreferences {
  userId: string;
  theme: 'dark' | 'light';
  defaultImageFormat: 'webp' | 'png' | 'jpg' | 'avif' | 'tiff';
  defaultImageQuality: number;
  autoDeleteAfterDownload: boolean;
  retentionMinutes: number;
  favoriteToolIds: string[];
  recentToolIds: string[];
}

export interface ActiveJobStatus {
  id: string;
  toolId: string;
  toolName: string;
  fileName: string;
  runtime: ExecutionRuntime;
  phase: JobStatus;
  progressPercent: number | null;
  stageLabel: string;
  errorMessage?: string;
  startedAtMs: number;
}
