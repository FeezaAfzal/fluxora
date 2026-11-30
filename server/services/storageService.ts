import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import {
  DEFAULT_RETENTION_MINUTES,
  OUTPUT_TEMP_DIR,
  ensureWorkspaceDirs,
  generateSecureId,
  safeUnlink,
  sanitizeFileName,
} from '../config/security.ts';

export interface StoredArtifact {
  fileId: string;
  fileName: string;
  format: string;
  mimeType: string;
  sizeBytes: number;
  diskPath: string;
  expiresAtMs: number;
  createdAtMs: number;
}

const artifactIndex = new Map<string, StoredArtifact>();

export function saveOutputBuffer(params: {
  buffer: Buffer;
  fileName: string;
  format: string;
  mimeType: string;
  retentionMinutes?: number;
}): StoredArtifact {
  ensureWorkspaceDirs();
  const fileId = generateSecureId();
  const safeName = sanitizeFileName(params.fileName);
  const diskPath = path.join(OUTPUT_TEMP_DIR, `${fileId}_${safeName}`);
  fs.writeFileSync(diskPath, params.buffer, { mode: 0o600 });

  const now = Date.now();
  const ttlMinutes = Math.min(1440, Math.max(5, params.retentionMinutes ?? DEFAULT_RETENTION_MINUTES));
  const expiresAtMs = now + ttlMinutes * 60 * 1000;

  const record: StoredArtifact = {
    fileId,
    fileName: safeName,
    format: params.format.toLowerCase(),
    mimeType: params.mimeType,
    sizeBytes: params.buffer.length,
    diskPath,
    expiresAtMs,
    createdAtMs: now,
  };

  artifactIndex.set(fileId, record);
  return record;
}

export function saveOutputFromPath(params: {
  sourcePath: string;
  fileName: string;
  format: string;
  mimeType: string;
  retentionMinutes?: number;
}): StoredArtifact {
  ensureWorkspaceDirs();
  const fileId = generateSecureId();
  const safeName = sanitizeFileName(params.fileName);
  const diskPath = path.join(OUTPUT_TEMP_DIR, `${fileId}_${safeName}`);
  fs.renameSync(params.sourcePath, diskPath);

  const stat = fs.statSync(diskPath);
  const now = Date.now();
  const ttlMinutes = Math.min(1440, Math.max(5, params.retentionMinutes ?? DEFAULT_RETENTION_MINUTES));
  const expiresAtMs = now + ttlMinutes * 60 * 1000;

  const record: StoredArtifact = {
    fileId,
    fileName: safeName,
    format: params.format.toLowerCase(),
    mimeType: params.mimeType,
    sizeBytes: stat.size,
    diskPath,
    expiresAtMs,
    createdAtMs: now,
  };

  artifactIndex.set(fileId, record);
  return record;
}

export function getStoredArtifact(fileId: string): StoredArtifact | null {
  const item = artifactIndex.get(fileId);
  if (!item) return null;
  if (Date.now() > item.expiresAtMs || !fs.existsSync(item.diskPath)) {
    deleteStoredArtifact(fileId);
    return null;
  }
  return item;
}

export function deleteStoredArtifact(fileId: string): boolean {
  const item = artifactIndex.get(fileId);
  if (!item) return false;
  safeUnlink(item.diskPath);
  artifactIndex.delete(fileId);
  return true;
}

export async function buildBatchZipBuffer(fileIds: string[]): Promise<Buffer> {
  const zip = new JSZip();
  let added = 0;
  for (const id of fileIds) {
    const item = getStoredArtifact(id);
    if (item && fs.existsSync(item.diskPath)) {
      const data = fs.readFileSync(item.diskPath);
      zip.file(item.fileName, data);
      added++;
    }
  }
  if (added === 0) {
    throw new Error('No active non-expired files found for batch download.');
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export function startRetentionSweeper(): void {
  ensureWorkspaceDirs();
  setInterval(() => {
    const now = Date.now();
    for (const [id, item] of artifactIndex.entries()) {
      if (now > item.expiresAtMs || !fs.existsSync(item.diskPath)) {
        safeUnlink(item.diskPath);
        artifactIndex.delete(id);
      }
    }
  }, 60 * 1000).unref();
}
