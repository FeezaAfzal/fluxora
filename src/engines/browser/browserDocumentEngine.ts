import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import JSZip from 'jszip';
import type { EngineExecutionContext } from '../../shared/engineContracts.ts';
import type { ProcessedFileArtifact, ProcessingResultPayload } from '../../shared/types.ts';
import {
  assertValidBrowserPdfBytes,
  classifyBrowserPdfError,
  extractPdfTextWithPdfJs,
  openPdfJsDocument,
  renderPdfPageToBlob,
} from './pdfjsService.ts';

const PAGE_DIMENSIONS: Record<'a4' | 'letter', [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('Operation cancelled by user.');
  }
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

async function loadBrowserPdfSafely(file: File): Promise<PDFDocument> {
  const buf = await file.arrayBuffer();
  await assertValidBrowserPdfBytes(buf, file.name);
  try {
    const doc = await PDFDocument.load(buf, { ignoreEncryption: false });
    if (doc.getPageCount() === 0) {
      throw new Error(`"${file.name}" contains 0 pages.`);
    }
    return doc;
  } catch (err) {
    throw classifyBrowserPdfError(err, file.name);
  }
}

async function fileToPngOrJpgBytes(
  file: File,
  signal: AbortSignal,
): Promise<{ type: 'jpg' | 'png'; bytes: ArrayBuffer }> {
  throwIfAborted(signal);
  if (file.size === 0) {
    throw new Error(`"${file.name}" is empty (0 bytes) and cannot be embedded.`);
  }
  if (file.type === 'image/jpeg') {
    return { type: 'jpg', bytes: await file.arrayBuffer() };
  }
  if (file.type === 'image/png') {
    return { type: 'png', bytes: await file.arrayBuffer() };
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`"${file.name}" is corrupted or not a browser-decodable image.`);
  }
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Canvas unavailable to convert image for PDF.');
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png'),
  );
  return { type: 'png', bytes: await blob.arrayBuffer() };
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
    .replace(/[^\x0A\x20-\xFF]/g, '?');
}

export async function runBrowserDocumentEngine(params: {
  toolId: string;
  toolName: string;
  files: File[];
  options: Record<string, unknown>;
  context: EngineExecutionContext;
}): Promise<ProcessingResultPayload> {
  const { toolId, toolName, files, options, context } = params;
  const { jobId, signal, onProgress } = context;
  const startedAt = Date.now();
  const retentionMinutes =
    typeof options.retentionMinutes === 'number' ? options.retentionMinutes : 60;
  const expiresAtMs = Date.now() + retentionMinutes * 60 * 1000;

  // Handle TXT to PDF (accepts uploaded .txt file or pasted text)
  if (toolId === 'txt-to-pdf') {
    throwIfAborted(signal);
    const primary = files[0];
    let rawText = typeof options.text === 'string' ? options.text : '';
    let origBytes = new Blob([rawText]).size;
    let stem = 'document_from_text';

    if (primary) {
      if (primary.size === 0) {
        throw new Error(`"${primary.name}" is empty (0 bytes).`);
      }
      rawText = await primary.text();
      origBytes = primary.size;
      stem = primary.name.replace(/\.[^.]+$/, '');
    }

    const cleaned = sanitizeWinAnsiText(rawText).trim();
    if (!cleaned) {
      throw new Error('Text content is empty. Provide text or upload a non-empty .txt file.');
    }

    onProgress?.({
      jobId,
      status: 'processing',
      percent: 35,
      stageLabel: 'Paginating text into PDF layout',
      runtime: 'browser',
    });

    const pageSize = options.pageSize === 'letter' ? 'letter' : 'a4';
    const [pageW, pageH] = PAGE_DIMENSIONS[pageSize];
    const fontSize = Math.min(20, Math.max(9, Number(options.fontSize) || 11));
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
      throwIfAborted(signal);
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
    const blob = new Blob([new Uint8Array(outBytes)], { type: 'application/pdf' });
    const objectUrl = URL.createObjectURL(blob);
    const fileId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    onProgress?.({
      jobId,
      status: 'completed',
      percent: 100,
      stageLabel: 'Completed on browser device',
      runtime: 'browser',
    });

    return {
      jobId,
      toolId,
      toolName,
      category: 'documents',
      runtime: 'browser',
      sourceFileName: primary ? primary.name : `Text (${cleaned.length} chars)`,
      sourceFormat: 'txt',
      outputFormat: 'pdf',
      originalSizeBytes: origBytes,
      outputSizeBytes: blob.size,
      durationMs: Date.now() - startedAt,
      artifacts: [
        {
          fileId,
          fileName: `${stem}.pdf`,
          format: 'pdf',
          mimeType: 'application/pdf',
          sizeBytes: blob.size,
          downloadUrl: objectUrl,
          previewUrl: objectUrl,
          expiresAtMs,
          runtime: 'browser',
          blob,
        },
      ],
    };
  }

  if (files.length === 0) {
    throw new Error('Please upload at least one file.');
  }

  const totalInputBytes = files.reduce((s, f) => s + f.size, 0);
  const primary = files[0];
  const stem = primary.name.replace(/\.[^.]+$/, '');

  // Handle PDF to PNG / JPG / WebP via PDF.js
  if (toolId === 'pdf-to-png' || toolId === 'pdf-to-jpg' || toolId === 'pdf-to-webp') {
    const outFmt = toolId === 'pdf-to-jpg' ? 'jpg' : toolId === 'pdf-to-webp' ? 'webp' : 'png';
    const mime =
      outFmt === 'jpg' ? 'image/jpeg' : outFmt === 'webp' ? 'image/webp' : 'image/png';
    const dpi = Math.min(300, Math.max(72, Number(options.dpi) || 150));
    const quality = Math.min(100, Math.max(20, Number(options.quality) || 88));
    const pageRange = typeof options.pageRange === 'string' ? options.pageRange : '';

    onProgress?.({
      jobId,
      status: 'processing',
      percent: 10,
      stageLabel: 'Opening PDF with PDF.js renderer',
      runtime: 'browser',
    });

    const doc = await openPdfJsDocument(primary);
    try {
      const indices = pageRange.trim()
        ? parsePageRange(pageRange, doc.numPages)
        : Array.from({ length: doc.numPages }, (_, i) => i);

      if (indices.length === 0) {
        throw new Error(
          `No valid pages matched "${pageRange}" (document has ${doc.numPages} pages).`,
        );
      }

      const artifacts: ProcessedFileArtifact[] = [];
      let totalOutBytes = 0;

      for (let i = 0; i < indices.length; i++) {
        throwIfAborted(signal);
        const pageNum = indices[i] + 1;
        const blob = await renderPdfPageToBlob({
          doc,
          pageNumber: pageNum,
          dpi,
          format: outFmt,
          quality,
        });
        const objectUrl = URL.createObjectURL(blob);
        totalOutBytes += blob.size;
        artifacts.push({
          fileId: `local_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
          fileName: `${stem}_p${String(pageNum).padStart(3, '0')}.${outFmt}`,
          format: outFmt,
          mimeType: mime,
          sizeBytes: blob.size,
          downloadUrl: objectUrl,
          previewUrl: objectUrl,
          expiresAtMs,
          runtime: 'browser',
          blob,
        });

        onProgress?.({
          jobId,
          status: 'processing',
          percent: Math.round(((i + 1) / indices.length) * 95),
          stageLabel: `Rendered page ${pageNum} (${i + 1} of ${indices.length}) at ${dpi} DPI`,
          runtime: 'browser',
        });
      }

      onProgress?.({
        jobId,
        status: 'completed',
        percent: 100,
        stageLabel: 'Completed on browser device',
        runtime: 'browser',
      });

      return {
        jobId,
        toolId,
        toolName,
        category: 'documents',
        runtime: 'browser',
        sourceFileName: primary.name,
        sourceFormat: 'pdf',
        outputFormat: outFmt,
        originalSizeBytes: totalInputBytes,
        outputSizeBytes: totalOutBytes,
        durationMs: Date.now() - startedAt,
        artifacts,
      };
    } finally {
      await doc.cleanup().catch(() => undefined);
      await (doc as { destroy?: () => Promise<void> }).destroy?.().catch(() => undefined);
    }
  }

  // Handle PDF to TXT via PDF.js
  if (toolId === 'pdf-to-txt') {
    const pageRange = typeof options.pageRange === 'string' ? options.pageRange : '';
    onProgress?.({
      jobId,
      status: 'processing',
      percent: 15,
      stageLabel: 'Inspecting PDF text layer',
      runtime: 'browser',
    });

    const doc = await openPdfJsDocument(primary);
    const totalPages = doc.numPages;
    await doc.cleanup().catch(() => undefined);
    await (doc as { destroy?: () => Promise<void> }).destroy?.().catch(() => undefined);

    const indices = pageRange.trim() ? parsePageRange(pageRange, totalPages) : undefined;
    if (pageRange.trim() && (!indices || indices.length === 0)) {
      throw new Error(`No valid pages matched "${pageRange}" (document has ${totalPages} pages).`);
    }

    const extractedText = await extractPdfTextWithPdfJs({
      file: primary,
      pageIndices: indices,
      signal,
      onPageDone: (done, total) => {
        onProgress?.({
          jobId,
          status: 'processing',
          percent: Math.round((done / total) * 90),
          stageLabel: `Extracted text from page ${done} of ${total}`,
          runtime: 'browser',
        });
      },
    });

    const blob = new Blob([extractedText], { type: 'text/plain; charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);

    onProgress?.({
      jobId,
      status: 'completed',
      percent: 100,
      stageLabel: 'Completed on browser device',
      runtime: 'browser',
    });

    return {
      jobId,
      toolId,
      toolName,
      category: 'documents',
      runtime: 'browser',
      sourceFileName: primary.name,
      sourceFormat: 'pdf',
      outputFormat: 'txt',
      originalSizeBytes: totalInputBytes,
      outputSizeBytes: blob.size,
      durationMs: Date.now() - startedAt,
      textOutput: extractedText,
      artifacts: [
        {
          fileId: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          fileName: `${stem}_extracted.txt`,
          format: 'txt',
          mimeType: 'text/plain; charset=utf-8',
          sizeBytes: blob.size,
          downloadUrl: objectUrl,
          previewUrl: objectUrl,
          expiresAtMs,
          runtime: 'browser',
          blob,
        },
      ],
    };
  }

  let outBytes: Uint8Array;
  let outFileName = `${stem}.pdf`;
  let outFormat = 'pdf';
  let outMime = 'application/pdf';

  onProgress?.({
    jobId,
    status: 'processing',
    percent: 25,
    stageLabel: 'Loading PDF document(s) in browser',
    runtime: 'browser',
  });

  if (toolId === 'pdf-merge') {
    if (files.length < 2) {
      throw new Error('Please upload at least 2 PDF files to merge.');
    }
    const merged = await PDFDocument.create();
    for (let i = 0; i < files.length; i++) {
      throwIfAborted(signal);
      const src = await loadBrowserPdfSafely(files[i]);
      const pages = await merged.copyPages(src, src.getPageIndices());
      pages.forEach((p) => merged.addPage(p));
      onProgress?.({
        jobId,
        status: 'processing',
        percent: Math.round(((i + 1) / files.length) * 85),
        stageLabel: `Merged ${i + 1} of ${files.length} PDFs`,
        runtime: 'browser',
      });
    }
    outBytes = await merged.save({ useObjectStreams: true });
    outFileName = `${stem}_merged.pdf`;
  } else if (toolId === 'pdf-rotate') {
    const doc = await loadBrowserPdfSafely(primary);
    const angle = Number(options.angle) === 180 ? 180 : Number(options.angle) === 270 ? 270 : 90;
    const pageRange = typeof options.pageRange === 'string' ? options.pageRange : '';
    const pages = doc.getPages();
    const targetIndices = pageRange.trim()
      ? new Set(parsePageRange(pageRange, pages.length))
      : null;

    if (targetIndices && targetIndices.size === 0) {
      throw new Error(`No valid pages matched "${pageRange}" (document has ${pages.length} pages).`);
    }

    pages.forEach((page, idx) => {
      if (!targetIndices || targetIndices.has(idx)) {
        const curr = page.getRotation().angle;
        page.setRotation(degrees((curr + angle) % 360));
      }
    });
    outBytes = await doc.save({ useObjectStreams: true });
    outFileName = `${stem}_rotated_${angle}.pdf`;
  } else if (toolId === 'pdf-compress') {
    const doc = await loadBrowserPdfSafely(primary);
    doc.setTitle('');
    doc.setAuthor('');
    doc.setSubject('');
    doc.setKeywords([]);
    doc.setCreator('FLUXORA');
    outBytes = await doc.save({ useObjectStreams: true });
    outFileName = `${stem}_optimized.pdf`;
  } else if (toolId === 'pdf-extract') {
    const srcDoc = await loadBrowserPdfSafely(primary);
    const totalPages = srcDoc.getPageCount();
    const pageRange = typeof options.pageRange === 'string' ? options.pageRange : '';
    if (!pageRange.trim()) {
      throw new Error(`Specify page numbers or ranges to extract (1–${totalPages}).`);
    }
    const indices = parseOrderedPageList(pageRange, totalPages);
    if (indices.length === 0) {
      throw new Error(`No valid pages matched "${pageRange}" (document has ${totalPages} pages).`);
    }
    const outDoc = await PDFDocument.create();
    const copied = await outDoc.copyPages(srcDoc, indices);
    copied.forEach((p) => outDoc.addPage(p));
    outBytes = await outDoc.save({ useObjectStreams: true });
    outFileName = `${stem}_extracted.pdf`;
  } else if (toolId === 'pdf-reorder') {
    const srcDoc = await loadBrowserPdfSafely(primary);
    const totalPages = srcDoc.getPageCount();
    const orderInput = options.pageOrder ?? options.pageRange;
    let indices: number[] = [];

    if (Array.isArray(orderInput)) {
      indices = orderInput
        .map((n) => Math.trunc(Number(n)) - 1)
        .filter((idx) => idx >= 0 && idx < totalPages);
    } else if (typeof orderInput === 'string' && orderInput.trim()) {
      indices = parseOrderedPageList(orderInput, totalPages);
    }

    if (indices.length === 0) {
      throw new Error(`Specify a valid page sequence out of ${totalPages} pages.`);
    }

    const outDoc = await PDFDocument.create();
    const copied = await outDoc.copyPages(srcDoc, indices);
    copied.forEach((p) => outDoc.addPage(p));
    outBytes = await outDoc.save({ useObjectStreams: true });
    outFileName = `${stem}_reordered.pdf`;
  } else if (toolId === 'pdf-split') {
    const srcDoc = await loadBrowserPdfSafely(primary);
    const totalPages = srcDoc.getPageCount();
    const outFmt = String(options.outputFormat || 'zip').toLowerCase();
    const pageRange = typeof options.pageRange === 'string' ? options.pageRange : '';

    if (outFmt === 'pdf' && pageRange.trim()) {
      const indices = parsePageRange(pageRange, totalPages);
      if (indices.length === 0) {
        throw new Error(`No valid pages matched range "${pageRange}" (total ${totalPages}).`);
      }
      const outDoc = await PDFDocument.create();
      const pages = await outDoc.copyPages(srcDoc, indices);
      pages.forEach((p) => outDoc.addPage(p));
      outBytes = await outDoc.save({ useObjectStreams: true });
      outFileName = `${stem}_extracted.pdf`;
    } else {
      const indices = pageRange.trim()
        ? parsePageRange(pageRange, totalPages)
        : Array.from({ length: totalPages }, (_, i) => i);
      if (indices.length === 0) {
        throw new Error(`No valid pages matched range "${pageRange}" (total ${totalPages}).`);
      }
      const zip = new JSZip();
      for (let i = 0; i < indices.length; i++) {
        throwIfAborted(signal);
        const pageIdx = indices[i];
        const single = await PDFDocument.create();
        const [copied] = await single.copyPages(srcDoc, [pageIdx]);
        single.addPage(copied);
        const bytes = await single.save({ useObjectStreams: true });
        zip.file(`${stem}_page_${String(pageIdx + 1).padStart(3, '0')}.pdf`, bytes);
        onProgress?.({
          jobId,
          status: 'processing',
          percent: Math.round(((i + 1) / indices.length) * 85),
          stageLabel: `Splitting page ${pageIdx + 1} (${i + 1} of ${indices.length})`,
          runtime: 'browser',
        });
      }
      outBytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      outFileName = `${stem}_split_pages.zip`;
      outFormat = 'zip';
      outMime = 'application/zip';
    }
  } else if (
    toolId === 'images-to-pdf' ||
    toolId === 'png-to-pdf' ||
    toolId === 'jpg-to-pdf'
  ) {
    const pdfDoc = await PDFDocument.create();
    const pageSize =
      options.pageSize === 'a4' ? 'a4' : options.pageSize === 'letter' ? 'letter' : 'original';

    for (let i = 0; i < files.length; i++) {
      throwIfAborted(signal);
      const prepared = await fileToPngOrJpgBytes(files[i], signal);
      const embedded =
        prepared.type === 'jpg'
          ? await pdfDoc.embedJpg(prepared.bytes)
          : await pdfDoc.embedPng(prepared.bytes);

      if (pageSize === 'original') {
        const page = pdfDoc.addPage([embedded.width, embedded.height]);
        page.drawImage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
      } else {
        const [pageW, pageH] = PAGE_DIMENSIONS[pageSize];
        const margin = 36;
        const scale = Math.min(
          (pageW - margin * 2) / embedded.width,
          (pageH - margin * 2) / embedded.height,
          1,
        );
        const drawW = embedded.width * scale;
        const drawH = embedded.height * scale;
        const page = pdfDoc.addPage([pageW, pageH]);
        page.drawImage(embedded, {
          x: (pageW - drawW) / 2,
          y: (pageH - drawH) / 2,
          width: drawW,
          height: drawH,
        });
      }

      onProgress?.({
        jobId,
        status: 'processing',
        percent: Math.round(((i + 1) / files.length) * 85),
        stageLabel: `Embedded image ${i + 1} of ${files.length}`,
        runtime: 'browser',
      });
    }
    outBytes = await pdfDoc.save({ useObjectStreams: true });
    outFileName = files.length > 1 ? `bundle_${stem}.pdf` : `${stem}.pdf`;
  } else {
    throw new Error(`Browser document engine does not support ${toolId}.`);
  }

  throwIfAborted(signal);
  const blob = new Blob([new Uint8Array(outBytes)], { type: outMime });
  const objectUrl = URL.createObjectURL(blob);
  const fileId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  onProgress?.({
    jobId,
    status: 'completed',
    percent: 100,
    stageLabel: 'Completed on browser device',
    runtime: 'browser',
  });

  return {
    jobId,
    toolId,
    toolName,
    category: 'documents',
    runtime: 'browser',
    sourceFileName: files.length > 1 ? `${files.length} files (${primary.name})` : primary.name,
    sourceFormat: primary.name.split('.').pop()?.toLowerCase() || 'pdf',
    outputFormat: outFormat,
    originalSizeBytes: totalInputBytes,
    outputSizeBytes: blob.size,
    durationMs: Date.now() - startedAt,
    compressionReport:
      toolId === 'pdf-compress'
        ? {
            targetAchieved: blob.size <= totalInputBytes,
            ratioPercent:
              totalInputBytes > 0
                ? Number((((totalInputBytes - blob.size) / totalInputBytes) * 100).toFixed(1))
                : 0,
            note: 'Structural PDF object-stream compaction completed locally on browser device. Switch to Cloud for Ghostscript image downsampling presets.',
          }
        : undefined,
    artifacts: [
      {
        fileId,
        fileName: outFileName,
        format: outFormat,
        mimeType: outMime,
        sizeBytes: blob.size,
        downloadUrl: objectUrl,
        previewUrl: outFormat === 'pdf' ? objectUrl : undefined,
        expiresAtMs,
        runtime: 'browser',
        blob,
      },
    ],
  };
}
