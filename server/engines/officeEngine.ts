import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { WORKSPACE_ROOT, generateSecureId, sanitizeFileName } from '../config/security.ts';
import { saveOutputBuffer, type StoredArtifact } from '../services/storageService.ts';

const execFileAsync = promisify(execFile);

export interface OfficeConversionCapability {
  libreoffice: boolean;
  binaryPath: string | null;
  externalWebhookConfigured: boolean;
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export async function detectOfficeCapability(): Promise<OfficeConversionCapability> {
  const candidates = ['soffice', 'libreoffice'];
  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync('which', [bin], { timeout: 2500 });
      const resolved = stdout.trim();
      if (resolved) {
        return {
          libreoffice: true,
          binaryPath: resolved,
          externalWebhookConfigured: Boolean(process.env.OFFICE_CONVERTER_URL),
        };
      }
    } catch {
      // try next binary
    }
  }
  return {
    libreoffice: false,
    binaryPath: null,
    externalWebhookConfigured: Boolean(process.env.OFFICE_CONVERTER_URL),
  };
}

export async function convertWithOfficeEngine(params: {
  toolId: string;
  inputBuffer: Buffer;
  originalName: string;
  targetFormat: 'pdf' | 'docx' | 'xlsx' | 'pptx';
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact> {
  if (!params.inputBuffer || params.inputBuffer.length === 0) {
    throw new Error('Uploaded office document is empty (0 bytes).');
  }

  const cap = await detectOfficeCapability();
  if (!cap.libreoffice || !cap.binaryPath) {
    throw new Error(
      `External Office conversion engine required for ${params.toolId}. LibreOffice (soffice) headless worker is not installed on this server.`,
    );
  }

  const jobTempDir = path.join(WORKSPACE_ROOT, `office_${generateSecureId()}`);
  const cleanName = sanitizeFileName(params.originalName);
  const inputPath = path.join(jobTempDir, cleanName);
  await fs.mkdir(jobTempDir, { recursive: true });

  try {
    await fs.writeFile(inputPath, params.inputBuffer);

    await new Promise<void>((resolve, reject) => {
      const proc = execFile(
        cap.binaryPath!,
        ['--headless', '--convert-to', params.targetFormat, '--outdir', jobTempDir, inputPath],
        { timeout: 60_000 },
        (err) => {
          if (err) reject(err);
          else resolve();
        },
      );

      if (params.signal) {
        const onAbort = () => {
          proc.kill('SIGTERM');
          reject(new Error('Operation cancelled by user.'));
        };
        if (params.signal.aborted) {
          onAbort();
          return;
        }
        params.signal.addEventListener('abort', onAbort, { once: true });
      }
    });

    const stem = cleanName.replace(/\.[^.]+$/, '');
    const outPath = path.join(jobTempDir, `${stem}.${params.targetFormat}`);
    const outBuffer = await fs.readFile(outPath);

    return await saveOutputBuffer({
      buffer: outBuffer,
      fileName: `${stem}.${params.targetFormat}`,
      format: params.targetFormat,
      mimeType: MIME_BY_EXT[params.targetFormat] || 'application/octet-stream',
      retentionMinutes: params.retentionMinutes,
    });
  } finally {
    await fs.rm(jobTempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
