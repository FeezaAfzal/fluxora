import type { JobStatus } from '../../src/shared/engineContracts.ts';
import { generateSecureId } from '../config/security.ts';

export interface CloudJobRecord {
  jobId: string;
  toolId: string;
  status: JobStatus;
  stageLabel: string;
  percent: number | null;
  startedAtMs: number;
  updatedAtMs: number;
  errorMessage?: string;
  controller: AbortController;
}

const activeJobs = new Map<string, CloudJobRecord>();

export function createCloudJob(toolId: string, providedJobId?: string): CloudJobRecord {
  const jobId =
    providedJobId && /^[a-zA-Z0-9_-]{4,128}$/.test(providedJobId)
      ? providedJobId
      : generateSecureId();

  const now = Date.now();
  const record: CloudJobRecord = {
    jobId,
    toolId,
    status: 'processing',
    stageLabel: 'Initializing cloud engine',
    percent: null,
    startedAtMs: now,
    updatedAtMs: now,
    controller: new AbortController(),
  };

  activeJobs.set(jobId, record);

  // Clean up completed/stale records after 15 minutes
  setTimeout(() => {
    const existing = activeJobs.get(jobId);
    if (existing && existing.status !== 'processing') {
      activeJobs.delete(jobId);
    }
  }, 15 * 60 * 1000).unref();

  return record;
}

export function updateCloudJobProgress(
  jobId: string,
  stageLabel: string,
  percent: number | null = null,
): void {
  const job = activeJobs.get(jobId);
  if (!job || job.status === 'cancelled') return;
  job.stageLabel = stageLabel;
  job.percent = percent;
  job.updatedAtMs = Date.now();
}

export function completeCloudJob(jobId: string): void {
  const job = activeJobs.get(jobId);
  if (!job) return;
  job.status = 'completed';
  job.stageLabel = 'Completed';
  job.percent = 100;
  job.updatedAtMs = Date.now();
}

export function failCloudJob(jobId: string, errorMessage: string): void {
  const job = activeJobs.get(jobId);
  if (!job) return;
  if (job.controller.signal.aborted) {
    job.status = 'cancelled';
    job.stageLabel = 'Cancelled by user';
  } else {
    job.status = 'failed';
    job.stageLabel = 'Failed';
    job.errorMessage = errorMessage;
  }
  job.updatedAtMs = Date.now();
}

export function cancelCloudJob(jobId: string): boolean {
  const job = activeJobs.get(jobId);
  if (!job) return false;
  if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
    return false;
  }
  job.status = 'cancelled';
  job.stageLabel = 'Cancelled by user';
  job.updatedAtMs = Date.now();
  job.controller.abort(new Error('Operation cancelled by user.'));
  return true;
}

export function getCloudJobStatus(jobId: string) {
  const job = activeJobs.get(jobId);
  if (!job) return null;
  return {
    jobId: job.jobId,
    toolId: job.toolId,
    status: job.status,
    stageLabel: job.stageLabel,
    percent: job.percent,
    startedAtMs: job.startedAtMs,
    updatedAtMs: job.updatedAtMs,
    errorMessage: job.errorMessage,
  };
}
