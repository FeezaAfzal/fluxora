export type ExecutionRuntime = 'browser' | 'cloud';

export type ExecutionPreference = 'auto' | 'browser' | 'cloud';

export type JobStatus =
  | 'idle'
  | 'validating'
  | 'uploading'
  | 'processing'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface ValidationResult {
  valid: boolean;
  error?: string;
  totalBytes: number;
}

export interface ProgressEvent {
  jobId: string;
  status: JobStatus;
  /** Numeric 0-100 when measurable (e.g. byte upload or multi-file batch), null when indeterminate server compute */
  percent: number | null;
  stageLabel: string;
  runtime: ExecutionRuntime;
}

export interface EngineError {
  code:
    | 'VALIDATION_FAILED'
    | 'UNSUPPORTED_FORMAT'
    | 'CANCELLED'
    | 'ENGINE_UNAVAILABLE'
    | 'PROCESSING_FAILED'
    | 'NETWORK_ERROR';
  message: string;
  recoverable: boolean;
}

export interface DownloadableArtifact {
  fileId: string;
  fileName: string;
  format: string;
  mimeType: string;
  sizeBytes: number;
  downloadUrl: string;
  previewUrl?: string;
  expiresAtMs: number;
  runtime: ExecutionRuntime;
}

export interface EngineExecutionContext {
  jobId: string;
  signal: AbortSignal;
  onProgress?: (event: ProgressEvent) => void;
}

export interface ProcessingEngineInterface<TOptions extends Record<string, unknown>, TResult> {
  readonly engineId: string;
  readonly runtime: ExecutionRuntime;
  validate(files: File[], options: TOptions): ValidationResult;
  process(files: File[], options: TOptions, context: EngineExecutionContext): Promise<TResult>;
}
