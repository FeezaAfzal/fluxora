import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const configuredMb = Number(process.env.MAX_UPLOAD_SIZE_MB);
export const MAX_UPLOAD_SIZE_MB =
  Number.isFinite(configuredMb) && configuredMb >= 5 && configuredMb <= 500 ? configuredMb : 50;
export const MAX_UPLOAD_SIZE_BYTES = MAX_UPLOAD_SIZE_MB * 1024 * 1024;
export const MAX_FILES_PER_REQUEST = 30;
export const DEFAULT_RETENTION_MINUTES = 60;

export const WORKSPACE_ROOT = path.resolve('/tmp/fluxora-workspace');
export const UPLOAD_TEMP_DIR = path.join(WORKSPACE_ROOT, 'uploads');
export const OUTPUT_TEMP_DIR = path.join(WORKSPACE_ROOT, 'outputs');

export function ensureWorkspaceDirs(): void {
  for (const dir of [WORKSPACE_ROOT, UPLOAD_TEMP_DIR, OUTPUT_TEMP_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }
}

export function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName || 'file');
  const cleaned = base.replace(/[^a-zA-Z0-9._\-() ]/g, '_').trim();
  return cleaned.slice(0, 180) || 'file';
}

export function replaceFileExtension(fileName: string, newExt: string): string {
  const cleanExt = newExt.replace(/^\./, '').toLowerCase();
  const base = sanitizeFileName(fileName);
  const dotIdx = base.lastIndexOf('.');
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  return `${stem}.${cleanExt}`;
}

export function generateSecureId(): string {
  return crypto.randomUUID().replace(/-/g, '_');
}

export function isDangerousExtension(fileName: string): boolean {
  const ext = path.extname(fileName).toLowerCase();
  return ['.exe', '.bat', '.cmd', '.sh', '.msi', '.dll', '.ps1', '.vbs'].includes(ext);
}

export function safeUnlink(filePath: string): void {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup race errors
  }
}
