import JSZip from 'jszip';
import type { ProcessedFileArtifact, ProcessingResultPayload } from '../shared/types.ts';

export interface ProcessSubmissionParams {
  jobId: string;
  toolId: string;
  files: File[];
  extraFiles?: Record<string, File | File[]>;
  options: Record<string, unknown>;
  signal?: AbortSignal;
  onUploadProgress?: (percent: number) => void;
  onServerProcessing?: (percent?: number | null, stageLabel?: string) => void;
}

export function submitCloudProcessingJob(
  params: ProcessSubmissionParams,
): Promise<ProcessingResultPayload> {
  return new Promise((resolve, reject) => {
    if (params.signal?.aborted) {
      reject(new Error('Operation cancelled by user.'));
      return;
    }

    const formData = new FormData();
    for (const file of params.files) {
      formData.append('files', file);
    }
    if (params.extraFiles) {
      for (const [field, val] of Object.entries(params.extraFiles)) {
        if (Array.isArray(val)) {
          for (const item of val) formData.append(field, item);
        } else if (val) {
          formData.append(field, val);
        }
      }
    }
    formData.append(
      'options',
      JSON.stringify({
        ...params.options,
        jobId: params.jobId,
      }),
    );

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/process/${encodeURIComponent(params.toolId)}`, true);

    let pollTimer: number | null = null;
    const stopPolling = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const startPolling = () => {
      if (pollTimer !== null || !params.onServerProcessing) return;
      pollTimer = window.setInterval(() => {
        if (params.signal?.aborted) {
          stopPolling();
          return;
        }
        fetch(`/api/jobs/${encodeURIComponent(params.jobId)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((status) => {
            if (status && status.status === 'processing') {
              params.onServerProcessing?.(status.progressPercent ?? null, status.stageLabel);
            }
          })
          .catch(() => undefined);
      }, 650);
    };

    const onAbort = () => {
      stopPolling();
      xhr.abort();
      void fetch(`/api/jobs/${encodeURIComponent(params.jobId)}/cancel`, {
        method: 'POST',
      }).catch(() => undefined);
      reject(new Error('Operation cancelled by user.'));
    };

    params.signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && params.onUploadProgress) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        params.onUploadProgress(pct);
        if (pct >= 100 && params.onServerProcessing) {
          params.onServerProcessing(null);
          startPolling();
        }
      }
    };

    xhr.upload.onload = () => {
      if (params.onServerProcessing) {
        params.onServerProcessing(null);
        startPolling();
      }
    };

    xhr.onload = () => {
      stopPolling();
      params.signal?.removeEventListener('abort', onAbort);
      if (params.signal?.aborted) return;
      try {
        const parsed = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed as ProcessingResultPayload);
        } else {
          reject(new Error(parsed.error || `Server returned status ${xhr.status}`));
        }
      } catch {
        reject(new Error(`Unexpected response (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      stopPolling();
      params.signal?.removeEventListener('abort', onAbort);
      if (!params.signal?.aborted) {
        reject(new Error('Network error while uploading file to cloud processing engine.'));
      }
    };

    xhr.send(formData);
  });
}

export async function downloadBatchArtifacts(
  artifacts: ProcessedFileArtifact[],
): Promise<void> {
  if (artifacts.length === 0) return;

  // If all artifacts have local browser Blobs, bundle them right on device!
  const allLocalBlobs = artifacts.every((a) => a.blob instanceof Blob);
  if (allLocalBlobs) {
    const zip = new JSZip();
    for (const art of artifacts) {
      if (art.blob) {
        zip.file(art.fileName, art.blob);
      }
    }
    const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    const url = URL.createObjectURL(zipBlob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'fluxora_batch_export.zip';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return;
  }

  // Otherwise use Cloud server batch ZIP endpoint (supports cloud fileIds or mixed)
  const cloudIds = artifacts.filter((a) => !a.blob).map((a) => a.fileId);
  if (cloudIds.length === artifacts.length) {
    await downloadBatchZip(cloudIds);
    return;
  }

  // Mixed local + cloud fallback: fetch blobs and zip locally
  const zip = new JSZip();
  for (const art of artifacts) {
    if (art.blob) {
      zip.file(art.fileName, art.blob);
    } else if (art.downloadUrl) {
      const resp = await fetch(art.downloadUrl);
      if (resp.ok) {
        zip.file(art.fileName, await resp.blob());
      }
    }
  }
  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const url = URL.createObjectURL(zipBlob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'fluxora_batch_export.zip';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export async function downloadBatchZip(fileIds: string[]): Promise<void> {
  const response = await fetch('/api/files/batch-download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileIds }),
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to build batch ZIP archive.');
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'fluxora_batch_export.zip';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
