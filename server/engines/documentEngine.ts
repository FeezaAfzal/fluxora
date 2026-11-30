import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import sharp from 'sharp';
import JSZip from 'jszip';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  WORKSPACE_ROOT,
  generateSecureId,
  replaceFileExtension,
  sanitizeFileName,
} from '../config/security.ts';
import { saveOutputBuffer, type StoredArtifact } from '../services/storageService.ts';

const execFileAsync = promisify(execFile);

export type PdfCompressionPreset = 'screen' | 'ebook' | 'printer' | 'prepress' | 'structural';
export type PdfPageSizePreset = 'original' | 'a4' | 'letter';

const PAGE_DIMENSIONS: Record<'a4' | 'letter', [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Operation cancelled by user.');
  }
}

export async function checkGhostscriptAvailable(): Promise<boolean> {
  try {
    await execFileAsync('gs', ['--version'], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function assertValidPdfHeader(buffer: Buffer, fileName: string): void {
  if (!buffer || buffer.length === 0) {
    throw new Error(`"${fileName}" is empty (0 bytes) and cannot be processed.`);
  }
  const head = buffer.subarray(0, Math.min(1024, buffer.length)).toString('latin1');
  if (!head.includes('%PDF-')) {
    throw new Error(`"${fileName}" is not a valid PDF file (missing %PDF header).`);
  }
}

export function classifyPdfError(err: unknown, fileName = 'PDF'): Error {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();

  if (lower.includes('cancelled by user')) {
    return new Error('Operation cancelled by user.');
  }
  if (
    lower.includes('encrypted') ||
    lower.includes('password') ||
    (typeof err === 'object' &&
      err !== null &&
      'name' in err &&
      String((err as { name: unknown }).name) === 'PasswordException')
  ) {
    return new Error(
      `"${fileName}" is password-protected or encrypted. Unlock the PDF before processing.`,
    );
  }
  if (
    lower.includes('invalid pdf') ||
    lower.includes('failed to parse') ||
    lower.includes('no pdf header') ||
    lower.includes('missing %pdf') ||
    lower.includes('expected') ||
    lower.includes('xref') ||
    lower.includes('trailer') ||
    lower.includes('cannot read properties of undefined') ||
    lower.includes('reading \'pages\'')
  ) {
    return new Error(`"${fileName}" appears corrupted or has an invalid PDF structure.`);
  }
  return new Error(msg || `Failed to process "${fileName}".`);
}

async function loadPdfLibSafely(buffer: Buffer, fileName: string): Promise<PDFDocument> {
  assertValidPdfHeader(buffer, fileName);
  try {
    const doc = await PDFDocument.load(buffer, { ignoreEncryption: false });
    if (doc.getPageCount() === 0) {
      throw new Error(`"${fileName}" contains 0 pages.`);
    }
    return doc;
  } catch (err) {
    throw classifyPdfError(err, fileName);
  }
}

function runGhostscript(args: string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('gs', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';

    const onAbort = () => {
      proc.kill('SIGTERM');
      reject(new Error('Operation cancelled by user.'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    proc.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error(`Ghostscript failed to launch: ${err.message}`));
    });

    proc.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(stderr.trim() || `Ghostscript exited with code ${code}`));
      }
    });
  });
}

export async function mergePdfs(
  files: { buffer: Buffer; originalName: string }[],
  retentionMinutes?: number,
  signal?: AbortSignal,
): Promise<StoredArtifact> {
  if (files.length < 2) {
    throw new Error('Please upload at least 2 PDF files to merge.');
  }

  const mergedPdf = await PDFDocument.create();
  for (const file of files) {
    throwIfAborted(signal);
    const srcDoc = await loadPdfLibSafely(file.buffer, file.originalName);
    const copiedPages = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
    for (const page of copiedPages) {
      mergedPdf.addPage(page);
    }
  }

  throwIfAborted(signal);
  const outBytes = await mergedPdf.save({ useObjectStreams: true });
  const baseStem = sanitizeFileName(files[0].originalName).replace(/\.pdf$/i, '');
  return saveOutputBuffer({
    buffer: Buffer.from(outBytes),
    fileName: `${baseStem}_merged.pdf`,
    format: 'pdf',
    mimeType: 'application/pdf',
    retentionMinutes,
  });
}

export async function splitPdf(params: {
  buffer: Buffer;
  originalName: string;
  pageRange?: string;
  outputFormat: 'zip' | 'pdf';
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact> {
  throwIfAborted(params.signal);
  const srcDoc = await loadPdfLibSafely(params.buffer, params.originalName);
  const totalPages = srcDoc.getPageCount();
  const baseStem = sanitizeFileName(params.originalName).replace(/\.pdf$/i, '');

  if (params.outputFormat === 'pdf' && params.pageRange?.trim()) {
    const indices = parsePageRange(params.pageRange, totalPages);
    if (indices.length === 0) {
      throw new Error(
        `No valid pages matched range "${params.pageRange}" (document has ${totalPages} pages).`,
      );
    }
    const outDoc = await PDFDocument.create();
    const pages = await outDoc.copyPages(srcDoc, indices);
    pages.forEach((p) => outDoc.addPage(p));
    const bytes = await outDoc.save({ useObjectStreams: true });
    return saveOutputBuffer({
      buffer: Buffer.from(bytes),
      fileName: `${baseStem}_extracted.pdf`,
      format: 'pdf',
      mimeType: 'application/pdf',
      retentionMinutes: params.retentionMinutes,
    });
  }

  const indices = params.pageRange?.trim()
    ? parsePageRange(params.pageRange, totalPages)
    : Array.from({ length: totalPages }, (_, i) => i);

  if (indices.length === 0) {
    throw new Error(
      `No valid pages matched range "${params.pageRange}" (document has ${totalPages} pages).`,
    );
  }

  const zip = new JSZip();
  for (const idx of indices) {
    throwIfAborted(params.signal);
    const singleDoc = await PDFDocument.create();
    const [copied] = await singleDoc.copyPages(srcDoc, [idx]);
    singleDoc.addPage(copied);
    const bytes = await singleDoc.save({ useObjectStreams: true });
    zip.file(`${baseStem}_page_${String(idx + 1).padStart(3, '0')}.pdf`, bytes);
  }
  const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return saveOutputBuffer({
    buffer: zipBuffer,
    fileName: `${baseStem}_split_pages.zip`,
    format: 'zip',
    mimeType: 'application/zip',
    retentionMinutes: params.retentionMinutes,
  });
}

export async function extractPdfPages(params: {
  buffer: Buffer;
  originalName: string;
  pageRange?: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact> {
  throwIfAborted(params.signal);
  const srcDoc = await loadPdfLibSafely(params.buffer, params.originalName);
  const totalPages = srcDoc.getPageCount();
  const baseStem = sanitizeFileName(params.originalName).replace(/\.pdf$/i, '');

  const spec = params.pageRange?.trim();
  if (!spec) {
    throw new Error(`Please specify pages to extract (e.g. "1-3, 5" out of ${totalPages} pages).`);
  }

  const indices = parseOrderedPageList(spec, totalPages);
  if (indices.length === 0) {
    throw new Error(
      `No valid pages matched "${spec}" (document has ${totalPages} pages).`,
    );
  }

  const outDoc = await PDFDocument.create();
  const pages = await outDoc.copyPages(srcDoc, indices);
  pages.forEach((p) => outDoc.addPage(p));
  const bytes = await outDoc.save({ useObjectStreams: true });
  return saveOutputBuffer({
    buffer: Buffer.from(bytes),
    fileName: `${baseStem}_extracted.pdf`,
    format: 'pdf',
    mimeType: 'application/pdf',
    retentionMinutes: params.retentionMinutes,
  });
}

export async function reorderPdfPages(params: {
  buffer: Buffer;
  originalName: string;
  pageOrder?: string | number[];
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact> {
  throwIfAborted(params.signal);
  const srcDoc = await loadPdfLibSafely(params.buffer, params.originalName);
  const totalPages = srcDoc.getPageCount();
  const baseStem = sanitizeFileName(params.originalName).replace(/\.pdf$/i, '');

  let indices: number[] = [];
  if (Array.isArray(params.pageOrder)) {
    indices = params.pageOrder
      .map((n) => Math.trunc(Number(n)) - 1)
      .filter((idx) => idx >= 0 && idx < totalPages);
  } else if (typeof params.pageOrder === 'string' && params.pageOrder.trim()) {
    indices = parseOrderedPageList(params.pageOrder, totalPages);
  } else {
    throw new Error(
      `Specify a page sequence (e.g. "${totalPages > 1 ? '2, 1' : '1'}") to reorder pages.`,
    );
  }

  if (indices.length === 0) {
    throw new Error(`No valid page numbers matched (document has ${totalPages} pages).`);
  }

  const outDoc = await PDFDocument.create();
  const copied = await outDoc.copyPages(srcDoc, indices);
  copied.forEach((p) => outDoc.addPage(p));
  const bytes = await outDoc.save({ useObjectStreams: true });
  return saveOutputBuffer({
    buffer: Buffer.from(bytes),
    fileName: `${baseStem}_reordered.pdf`,
    format: 'pdf',
    mimeType: 'application/pdf',
    retentionMinutes: params.retentionMinutes,
  });
}

export async function rotatePdf(params: {
  buffer: Buffer;
  originalName: string;
  angle: 90 | 180 | 270;
  pageRange?: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact> {
  throwIfAborted(params.signal);
  const doc = await loadPdfLibSafely(params.buffer, params.originalName);
  const pages = doc.getPages();
  const targetIndices = params.pageRange?.trim()
    ? new Set(parsePageRange(params.pageRange, pages.length))
    : null;

  if (targetIndices && targetIndices.size === 0) {
    throw new Error(
      `No valid pages matched "${params.pageRange}" (document has ${pages.length} pages).`,
    );
  }

  pages.forEach((page, idx) => {
    if (!targetIndices || targetIndices.has(idx)) {
      const current = page.getRotation().angle;
      page.setRotation(degrees((current + params.angle) % 360));
    }
  });

  const bytes = await doc.save({ useObjectStreams: true });
  const baseStem = sanitizeFileName(params.originalName).replace(/\.pdf$/i, '');
  return saveOutputBuffer({
    buffer: Buffer.from(bytes),
    fileName: `${baseStem}_rotated_${params.angle}.pdf`,
    format: 'pdf',
    mimeType: 'application/pdf',
    retentionMinutes: params.retentionMinutes,
  });
}

export async function compressPdf(params: {
  buffer: Buffer;
  originalName: string;
  preset?: PdfCompressionPreset;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{
  artifact: StoredArtifact;
  note: string;
}> {
  throwIfAborted(params.signal);
  await loadPdfLibSafely(params.buffer, params.originalName);
  const preset = params.preset || 'ebook';
  const baseStem = sanitizeFileName(params.originalName).replace(/\.pdf$/i, '');
  const gsAvailable = preset !== 'structural' && (await checkGhostscriptAvailable());

  if (gsAvailable) {
    const jobDir = path.join(WORKSPACE_ROOT, `gs_comp_${generateSecureId()}`);
    const inPath = path.join(jobDir, 'input.pdf');
    const outPath = path.join(jobDir, 'compressed.pdf');
    await fs.mkdir(jobDir, { recursive: true });
    try {
      await fs.writeFile(inPath, params.buffer);
      await runGhostscript(
        [
          '-sDEVICE=pdfwrite',
          '-dCompatibilityLevel=1.4',
          `-dPDFSETTINGS=/${preset}`,
          '-dNOPAUSE',
          '-dQUIET',
          '-dBATCH',
          '-dSAFER',
          `-sOutputFile=${outPath}`,
          inPath,
        ],
        params.signal,
      );
      const gsOut = await fs.readFile(outPath);
      if (gsOut.length > 0 && gsOut.length < params.buffer.length) {
        const savedPct = (((params.buffer.length - gsOut.length) / params.buffer.length) * 100).toFixed(1);
        const artifact = await saveOutputBuffer({
          buffer: gsOut,
          fileName: `${baseStem}_compressed.pdf`,
          format: 'pdf',
          mimeType: 'application/pdf',
          retentionMinutes: params.retentionMinutes,
        });
        return {
          artifact,
          note: `Ghostscript (/${preset}) reduced file size by ${savedPct}%.`,
        };
      }
      // If Ghostscript didn't shrink an already compact PDF, try structural repack or return smaller
      const doc = await PDFDocument.load(params.buffer);
      doc.setCreator('FLUXORA');
      const repacked = Buffer.from(await doc.save({ useObjectStreams: true }));
      const chosen = repacked.length < gsOut.length ? repacked : gsOut;
      const smallest = chosen.length < params.buffer.length ? chosen : params.buffer;
      const savedPct = (((params.buffer.length - smallest.length) / params.buffer.length) * 100).toFixed(1);
      const artifact = await saveOutputBuffer({
        buffer: smallest,
        fileName: `${baseStem}_compressed.pdf`,
        format: 'pdf',
        mimeType: 'application/pdf',
        retentionMinutes: params.retentionMinutes,
      });
      return {
        artifact,
        note:
          smallest.length < params.buffer.length
            ? `Compressed by ${savedPct}% using stream optimization.`
            : 'PDF is already maximally compressed; original structure preserved.',
      };
    } finally {
      await fs.rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // Fallback structural compression with pdf-lib
  const doc = await PDFDocument.load(params.buffer);
  doc.setTitle('');
  doc.setAuthor('');
  doc.setSubject('');
  doc.setKeywords([]);
  doc.setCreator('FLUXORA');
  const bytes = Buffer.from(await doc.save({ useObjectStreams: true }));
  const artifact = await saveOutputBuffer({
    buffer: bytes,
    fileName: `${baseStem}_optimized.pdf`,
    format: 'pdf',
    mimeType: 'application/pdf',
    retentionMinutes: params.retentionMinutes,
  });
  return {
    artifact,
    note: 'Optimized PDF object streams and stripped redundant metadata.',
  };
}

export async function rasterizePdfToImages(params: {
  buffer: Buffer;
  originalName: string;
  format: 'png' | 'jpg' | 'webp';
  dpi?: number;
  quality?: number;
  pageRange?: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact[]> {
  throwIfAborted(params.signal);
  const srcDoc = await loadPdfLibSafely(params.buffer, params.originalName);
  const totalPages = srcDoc.getPageCount();
  const baseStem = sanitizeFileName(params.originalName).replace(/\.pdf$/i, '');

  const dpi = Math.min(300, Math.max(72, Number(params.dpi) || 150));
  const quality = Math.min(100, Math.max(20, Number(params.quality) || 88));
  const selectedIndices = params.pageRange?.trim()
    ? parsePageRange(params.pageRange, totalPages)
    : Array.from({ length: totalPages }, (_, i) => i);

  if (selectedIndices.length === 0) {
    throw new Error(
      `No valid pages matched "${params.pageRange}" (document has ${totalPages} pages).`,
    );
  }
  if (selectedIndices.length > 50) {
    throw new Error('Rasterization supports up to 50 pages per request. Use page ranges to process batches.');
  }

  const gsOk = await checkGhostscriptAvailable();
  if (!gsOk) {
    throw new Error('Ghostscript is unavailable on this server. Switch Execution Runtime to Browser (PDF.js).');
  }

  const jobDir = path.join(WORKSPACE_ROOT, `gs_img_${generateSecureId()}`);
  const inPath = path.join(jobDir, 'input.pdf');
  await fs.mkdir(jobDir, { recursive: true });

  try {
    // If subset of pages requested, extract those first so Ghostscript renders only selected pages cleanly
    if (selectedIndices.length < totalPages) {
      const subDoc = await PDFDocument.create();
      const copied = await subDoc.copyPages(srcDoc, selectedIndices);
      copied.forEach((p) => subDoc.addPage(p));
      await fs.writeFile(inPath, Buffer.from(await subDoc.save()));
    } else {
      await fs.writeFile(inPath, params.buffer);
    }

    const outPattern = path.join(jobDir, 'page_%03d.png');
    await runGhostscript(
      [
        '-sDEVICE=png16m',
        `-r${dpi}`,
        '-dTextAlphaBits=4',
        '-dGraphicsAlphaBits=4',
        '-dNOPAUSE',
        '-dQUIET',
        '-dBATCH',
        '-dSAFER',
        `-sOutputFile=${outPattern}`,
        inPath,
      ],
      params.signal,
    );

    const renderedFiles = (await fs.readdir(jobDir))
      .filter((f) => /^page_\d+\.png$/i.test(f))
      .sort();

    if (renderedFiles.length === 0) {
      throw new Error('Ghostscript rendered 0 pages from this PDF.');
    }

    const artifacts: StoredArtifact[] = [];
    for (let i = 0; i < renderedFiles.length; i++) {
      throwIfAborted(params.signal);
      const originalPageNumber = selectedIndices[i] + 1;
      const rawPng = await fs.readFile(path.join(jobDir, renderedFiles[i]));
      let outBuffer: Buffer;
      let mimeType: string;

      if (params.format === 'jpg') {
        outBuffer = await sharp(rawPng).flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer();
        mimeType = 'image/jpeg';
      } else if (params.format === 'webp') {
        outBuffer = await sharp(rawPng).webp({ quality }).toBuffer();
        mimeType = 'image/webp';
      } else {
        outBuffer = await sharp(rawPng).png({ compressionLevel: 9 }).toBuffer();
        mimeType = 'image/png';
      }

      const artifact = await saveOutputBuffer({
        buffer: outBuffer,
        fileName: `${baseStem}_p${String(originalPageNumber).padStart(3, '0')}.${params.format}`,
        format: params.format,
        mimeType,
        retentionMinutes: params.retentionMinutes,
      });
      artifacts.push(artifact);
    }

    return artifacts;
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function extractPdfText(params: {
  buffer: Buffer;
  originalName: string;
  pageRange?: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifact: StoredArtifact; transcriptText: string }> {
  throwIfAborted(params.signal);
  assertValidPdfHeader(params.buffer, params.originalName);
  const baseStem = sanitizeFileName(params.originalName).replace(/\.pdf$/i, '');

  let pdfDoc;
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(params.buffer),
      useWorkerFetch: false,
      verbosity: 0,
    });
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    throw classifyPdfError(err, params.originalName);
  }

  try {
    const totalPages = pdfDoc.numPages;
    const indices = params.pageRange?.trim()
      ? parsePageRange(params.pageRange, totalPages)
      : Array.from({ length: totalPages }, (_, i) => i);

    if (indices.length === 0) {
      throw new Error(
        `No valid pages matched "${params.pageRange}" (document has ${totalPages} pages).`,
      );
    }

    const sections: string[] = [];
    let nonEmptyCharCount = 0;

    for (const idx of indices) {
      throwIfAborted(params.signal);
      const pageNum = idx + 1;
      const page = await pdfDoc.getPage(pageNum);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = '';

      for (const item of content.items) {
        if ('str' in item) {
          currentLine += item.str;
          if (item.hasEOL) {
            lines.push(currentLine.trimEnd());
            currentLine = '';
          } else if (item.str && !item.str.endsWith(' ')) {
            currentLine += ' ';
          }
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trimEnd());
      const pageText = lines.join('\n').trim();
      nonEmptyCharCount += pageText.length;
      sections.push(`--- Page ${pageNum} ---\n${pageText}`);
      page.cleanup();
    }

    if (nonEmptyCharCount === 0) {
      throw new Error(
        'No extractable text layer was found in the selected pages. This PDF appears to contain scanned images rather than embedded text.',
      );
    }

    const fullText = sections.join('\n\n');
    const artifact = await saveOutputBuffer({
      buffer: Buffer.from(fullText, 'utf-8'),
      fileName: `${baseStem}_extracted.txt`,
      format: 'txt',
      mimeType: 'text/plain; charset=utf-8',
      retentionMinutes: params.retentionMinutes,
    });
    return { artifact, transcriptText: fullText };
  } finally {
    await pdfDoc.cleanup().catch(() => undefined);
    await (pdfDoc as { destroy?: () => Promise<void> }).destroy?.().catch(() => undefined);
  }
}

export async function imagesToPdf(
  files: { buffer: Buffer; originalName: string }[],
  retentionMinutes?: number,
  pageSize: PdfPageSizePreset = 'original',
  signal?: AbortSignal,
): Promise<StoredArtifact> {
  if (files.length === 0) {
    throw new Error('Please upload at least one image.');
  }

  const pdfDoc = await PDFDocument.create();
  for (const file of files) {
    throwIfAborted(signal);
    if (!file.buffer || file.buffer.length === 0) {
      throw new Error(`Image "${file.originalName}" is empty (0 bytes).`);
    }

    let embedded;
    try {
      const meta = await sharp(file.buffer).metadata();
      if (meta.format === 'jpeg') {
        const jpgBuf = await sharp(file.buffer).rotate().jpeg({ quality: 92 }).toBuffer();
        embedded = await pdfDoc.embedJpg(jpgBuf);
      } else {
        const pngBuf = await sharp(file.buffer).rotate().png().toBuffer();
        embedded = await pdfDoc.embedPng(pngBuf);
      }
    } catch {
      throw new Error(`"${file.originalName}" could not be decoded as a valid image.`);
    }

    if (pageSize === 'original') {
      const page = pdfDoc.addPage([embedded.width, embedded.height]);
      page.drawImage(embedded, {
        x: 0,
        y: 0,
        width: embedded.width,
        height: embedded.height,
      });
    } else {
      const [pageW, pageH] = PAGE_DIMENSIONS[pageSize];
      const margin = 36;
      const availW = pageW - margin * 2;
      const availH = pageH - margin * 2;
      const scale = Math.min(availW / embedded.width, availH / embedded.height, 1);
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;
      const x = (pageW - drawW) / 2;
      const y = (pageH - drawH) / 2;
      const page = pdfDoc.addPage([pageW, pageH]);
      page.drawImage(embedded, { x, y, width: drawW, height: drawH });
    }
  }

  const bytes = await pdfDoc.save({ useObjectStreams: true });
  const firstOut = replaceFileExtension(files[0].originalName, 'pdf');
  return saveOutputBuffer({
    buffer: Buffer.from(bytes),
    fileName: files.length > 1 ? `bundle_${firstOut}` : firstOut,
    format: 'pdf',
    mimeType: 'application/pdf',
    retentionMinutes,
  });
}

function sanitizeWinAnsiText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '*')
    // Strip control chars and non-WinAnsi chars cleanly so StandardFonts never crash
    .replace(/[^\x0A\x20-\xFF]/g, '?');
}

export async function textToPdf(params: {
  buffer?: Buffer;
  originalName?: string;
  text?: string;
  pageSize?: 'a4' | 'letter';
  fontSize?: number;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact> {
  throwIfAborted(params.signal);
  let rawText = params.text ?? '';
  if (params.buffer) {
    if (params.buffer.length === 0) {
      throw new Error(`"${params.originalName || 'text.txt'}" is empty (0 bytes).`);
    }
    rawText = params.buffer.toString('utf-8');
  }

  const cleaned = sanitizeWinAnsiText(rawText).trim();
  if (!cleaned) {
    throw new Error('Text content is empty. Provide text or a non-empty .txt file.');
  }

  const pageSize = params.pageSize === 'letter' ? 'letter' : 'a4';
  const [pageW, pageH] = PAGE_DIMENSIONS[pageSize];
  const fontSize = Math.min(20, Math.max(9, Number(params.fontSize) || 11));
  const margin = 52;
  const maxWidth = pageW - margin * 2;
  const lineHeight = fontSize * 1.45;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setCreator('FLUXORA');
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const wrappedLines: string[] = [];
  for (const paragraph of cleaned.split('\n')) {
    if (!paragraph.trim()) {
      wrappedLines.push('');
      continue;
    }
    const words = paragraph.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current) wrappedLines.push(current);
        current = word;
      }
    }
    if (current) wrappedLines.push(current);
  }

  let page = pdfDoc.addPage([pageW, pageH]);
  let cursorY = pageH - margin;

  for (const line of wrappedLines) {
    throwIfAborted(params.signal);
    if (cursorY < margin + lineHeight) {
      page = pdfDoc.addPage([pageW, pageH]);
      cursorY = pageH - margin;
    }
    if (line.length > 0) {
      page.drawText(line, {
        x: margin,
        y: cursorY,
        size: fontSize,
        font,
        color: rgb(0.08, 0.1, 0.14),
      });
    }
    cursorY -= lineHeight;
  }

  const outBytes = await pdfDoc.save({ useObjectStreams: true });
  const baseName = params.originalName
    ? replaceFileExtension(params.originalName, 'pdf')
    : 'document_from_text.pdf';

  return saveOutputBuffer({
    buffer: Buffer.from(outBytes),
    fileName: baseName,
    format: 'pdf',
    mimeType: 'application/pdf',
    retentionMinutes: params.retentionMinutes,
  });
}

export function parsePageRange(spec: string, maxPages: number): number[] {
  const result = new Set<number>();
  const parts = spec.split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (part.includes('-')) {
      const [startRaw, endRaw] = part.split('-').map((n) => parseInt(n.trim(), 10));
      if (!Number.isNaN(startRaw) && !Number.isNaN(endRaw)) {
        const start = Math.max(1, Math.min(startRaw, endRaw));
        const end = Math.min(maxPages, Math.max(startRaw, endRaw));
        for (let p = start; p <= end; p++) result.add(p - 1);
      }
    } else {
      const p = parseInt(part, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= maxPages) {
        result.add(p - 1);
      }
    }
  }
  return Array.from(result).sort((a, b) => a - b);
}

export function parseOrderedPageList(spec: string, maxPages: number): number[] {
  const result: number[] = [];
  const parts = spec.split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (part.includes('-')) {
      const [startRaw, endRaw] = part.split('-').map((n) => parseInt(n.trim(), 10));
      if (!Number.isNaN(startRaw) && !Number.isNaN(endRaw)) {
        const step = startRaw <= endRaw ? 1 : -1;
        for (let p = startRaw; step > 0 ? p <= endRaw : p >= endRaw; p += step) {
          if (p >= 1 && p <= maxPages) result.push(p - 1);
        }
      }
    } else {
      const p = parseInt(part, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= maxPages) {
        result.push(p - 1);
      }
    }
  }
  return result;
}

export async function tryExtractPdfTextString(params: {
  buffer: Buffer;
  originalName: string;
  maxPages?: number;
  signal?: AbortSignal;
}): Promise<{ text: string; pageCount: number; hasTextLayer: boolean }> {
  throwIfAborted(params.signal);
  assertValidPdfHeader(params.buffer, params.originalName);

  let pdfDoc;
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(params.buffer),
      useWorkerFetch: false,
      verbosity: 0,
    });
    pdfDoc = await loadingTask.promise;
  } catch (err) {
    throw classifyPdfError(err, params.originalName);
  }

  try {
    const totalPages = pdfDoc.numPages;
    const limitPages = Math.min(totalPages, params.maxPages ?? 30);
    const sections: string[] = [];
    let nonEmptyChars = 0;

    for (let pageNum = 1; pageNum <= limitPages; pageNum++) {
      throwIfAborted(params.signal);
      const page = await pdfDoc.getPage(pageNum);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = '';

      for (const item of content.items) {
        if ('str' in item) {
          currentLine += item.str;
          if (item.hasEOL) {
            lines.push(currentLine.trimEnd());
            currentLine = '';
          } else if (item.str && !item.str.endsWith(' ')) {
            currentLine += ' ';
          }
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trimEnd());
      const pageText = lines.join('\n').trim();
      nonEmptyChars += pageText.length;
      if (pageText) {
        sections.push(`--- Page ${pageNum} ---\n${pageText}`);
      }
      page.cleanup();
    }

    return {
      text: sections.join('\n\n'),
      pageCount: totalPages,
      hasTextLayer: nonEmptyChars > 12,
    };
  } finally {
    await pdfDoc.cleanup().catch(() => undefined);
    await (pdfDoc as { destroy?: () => Promise<void> }).destroy?.().catch(() => undefined);
  }
}

export async function rasterizePdfToPageBuffers(params: {
  buffer: Buffer;
  originalName: string;
  dpi?: number;
  maxPages?: number;
  signal?: AbortSignal;
}): Promise<{
  pageCount: number;
  processedPages: number;
  pages: Array<{ pageNumber: number; pngBuffer: Buffer; width: number; height: number }>;
}> {
  throwIfAborted(params.signal);
  const srcDoc = await loadPdfLibSafely(params.buffer, params.originalName);
  const totalPages = srcDoc.getPageCount();
  const cap = Math.min(totalPages, params.maxPages ?? 12);
  const dpi = Math.min(200, Math.max(96, params.dpi ?? 150));

  const gsOk = await checkGhostscriptAvailable();
  if (!gsOk) {
    throw new Error('Ghostscript is unavailable on this server to rasterize scanned PDF pages.');
  }

  const jobDir = path.join(WORKSPACE_ROOT, `gs_ocr_${generateSecureId()}`);
  const inPath = path.join(jobDir, 'input.pdf');
  await fs.mkdir(jobDir, { recursive: true });

  try {
    if (cap < totalPages) {
      const subDoc = await PDFDocument.create();
      const indices = Array.from({ length: cap }, (_, i) => i);
      const copied = await subDoc.copyPages(srcDoc, indices);
      copied.forEach((p) => subDoc.addPage(p));
      await fs.writeFile(inPath, Buffer.from(await subDoc.save()));
    } else {
      await fs.writeFile(inPath, params.buffer);
    }

    const outPattern = path.join(jobDir, 'page_%03d.png');
    await runGhostscript(
      [
        '-sDEVICE=png16m',
        `-r${dpi}`,
        '-dTextAlphaBits=4',
        '-dGraphicsAlphaBits=4',
        '-dNOPAUSE',
        '-dQUIET',
        '-dBATCH',
        '-dSAFER',
        `-sOutputFile=${outPattern}`,
        inPath,
      ],
      params.signal,
    );

    const files = (await fs.readdir(jobDir))
      .filter((f) => /^page_\d+\.png$/i.test(f))
      .sort();

    if (files.length === 0) {
      throw new Error('Could not rasterize PDF pages for document intelligence.');
    }

    const pages: Array<{ pageNumber: number; pngBuffer: Buffer; width: number; height: number }> = [];
    for (let i = 0; i < files.length; i++) {
      throwIfAborted(params.signal);
      const raw = await fs.readFile(path.join(jobDir, files[i]));
      const meta = await sharp(raw).metadata();
      pages.push({
        pageNumber: i + 1,
        pngBuffer: raw,
        width: meta.width ?? 1240,
        height: meta.height ?? 1754,
      });
    }

    return {
      pageCount: totalPages,
      processedPages: pages.length,
      pages,
    };
  } finally {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function buildSearchablePdfFromPageImages(params: {
  pages: Array<{
    pngBuffer: Buffer;
    lines: Array<{ text: string; xPct?: number; yPct?: number }>;
  }>;
  originalName: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<StoredArtifact> {
  if (params.pages.length === 0) {
    throw new Error('Cannot build searchable PDF without rendered pages.');
  }

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setCreator('FLUXORA AI Searchable PDF Engine');
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

  for (const p of params.pages) {
    throwIfAborted(params.signal);
    const compressedJpg = await sharp(p.pngBuffer).flatten({ background: '#ffffff' }).jpeg({ quality: 88 }).toBuffer();
    const img = await pdfDoc.embedJpg(compressedJpg);
    const pageW = img.width;
    const pageH = img.height;
    const page = pdfDoc.addPage([pageW, pageH]);

    // 1. Place the original scan pixels cleanly underneath
    page.drawImage(img, {
      x: 0,
      y: 0,
      width: pageW,
      height: pageH,
    });

    // 2. Overlay invisible, selectable OCR text layer matching normalized coordinates
    const totalLines = Math.max(1, p.lines.length);
    for (let idx = 0; idx < p.lines.length; idx++) {
      const line = p.lines[idx];
      const safeText = sanitizeWinAnsiText(line.text || '').trim();
      if (!safeText) continue;

      const xRatio = Math.min(0.92, Math.max(0.03, (line.xPct ?? 6) / 100));
      const defaultY = 8 + (idx / totalLines) * 84;
      const yTopRatio = Math.min(0.95, Math.max(0.03, (line.yPct ?? defaultY) / 100));

      const targetFontSize = Math.max(9, Math.min(20, Math.round(pageH * 0.015)));
      const x = xRatio * pageW;
      const y = Math.max(10, pageH - yTopRatio * pageH - targetFontSize);

      page.drawText(safeText, {
        x,
        y,
        size: targetFontSize,
        font,
        color: rgb(0, 0, 0),
        opacity: 0,
      });
    }
  }

  const outBytes = await pdfDoc.save({ useObjectStreams: true });
  const baseStem = sanitizeFileName(params.originalName).replace(/\.[^.]+$/, '') || 'document';
  return saveOutputBuffer({
    buffer: Buffer.from(outBytes),
    fileName: `${baseStem}_searchable.pdf`,
    format: 'pdf',
    mimeType: 'application/pdf',
    retentionMinutes: params.retentionMinutes,
  });
}
