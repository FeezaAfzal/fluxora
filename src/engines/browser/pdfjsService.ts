import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfInspectionResult {
  pageCount: number;
  title?: string;
}

export interface PdfRenderedThumbnail {
  pageNumber: number;
  dataUrl: string;
  width: number;
  height: number;
}

export function classifyBrowserPdfError(err: unknown, fileName = 'PDF'): Error {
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
    lower.includes('missing %pdf') ||
    lower.includes('xref') ||
    lower.includes('expected') ||
    lower.includes('trailer') ||
    lower.includes('cannot read properties of undefined') ||
    lower.includes('reading \'pages\'')
  ) {
    return new Error(`"${fileName}" appears corrupted or has an invalid PDF structure.`);
  }
  return new Error(msg || `Failed to read "${fileName}".`);
}

export async function assertValidBrowserPdfBytes(buffer: ArrayBuffer, fileName: string): Promise<void> {
  if (buffer.byteLength === 0) {
    throw new Error(`"${fileName}" is empty (0 bytes) and cannot be processed.`);
  }
  const headSlice = new Uint8Array(buffer.slice(0, Math.min(1024, buffer.byteLength)));
  const headText = new TextDecoder('latin1').decode(headSlice);
  if (!headText.includes('%PDF-')) {
    throw new Error(`"${fileName}" is not a valid PDF file (missing %PDF header).`);
  }
}

export async function openPdfJsDocument(file: File): Promise<pdfjsLib.PDFDocumentProxy> {
  const buffer = await file.arrayBuffer();
  await assertValidBrowserPdfBytes(buffer, file.name);
  try {
    const task = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      verbosity: 0,
    });
    return await task.promise;
  } catch (err) {
    throw classifyBrowserPdfError(err, file.name);
  }
}

export async function renderPdfThumbnails(params: {
  file: File;
  maxWidth?: number;
  maxPages?: number;
  signal?: AbortSignal;
}): Promise<{ pageCount: number; thumbnails: PdfRenderedThumbnail[] }> {
  const doc = await openPdfJsDocument(params.file);
  const maxWidth = params.maxWidth ?? 180;
  const limit = Math.min(doc.numPages, params.maxPages ?? 40);
  const thumbnails: PdfRenderedThumbnail[] = [];

  try {
    for (let pageNum = 1; pageNum <= limit; pageNum++) {
      if (params.signal?.aborted) break;
      const page = await doc.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(2, maxWidth / Math.max(1, baseViewport.width));
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;
        thumbnails.push({
          pageNumber: pageNum,
          dataUrl: canvas.toDataURL('image/jpeg', 0.8),
          width: canvas.width,
          height: canvas.height,
        });
      }
      page.cleanup();
    }
    return { pageCount: doc.numPages, thumbnails };
  } finally {
    await doc.cleanup().catch(() => undefined);
    await (doc as { destroy?: () => Promise<void> }).destroy?.().catch(() => undefined);
  }
}

export async function renderSinglePdfPagePreview(
  file: File,
  pageNumber: number,
  targetWidth = 760,
): Promise<string> {
  const doc = await openPdfJsDocument(file);
  try {
    const clampedPage = Math.max(1, Math.min(doc.numPages, pageNumber));
    const page = await doc.getPage(clampedPage);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2.5, targetWidth / Math.max(1, baseViewport.width));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    page.cleanup();
    return canvas.toDataURL('image/png');
  } finally {
    await doc.cleanup().catch(() => undefined);
    await (doc as { destroy?: () => Promise<void> }).destroy?.().catch(() => undefined);
  }
}

export async function renderPdfPageToBlob(params: {
  doc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  dpi: number;
  format: 'png' | 'jpg' | 'webp';
  quality: number;
}): Promise<Blob> {
  const page = await params.doc.getPage(params.pageNumber);
  try {
    // PDF user unit is 72 DPI
    const scale = Math.max(0.5, Math.min(4.2, params.dpi / 72));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable for PDF rasterization.');

    if (params.format !== 'png') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;

    const mime =
      params.format === 'jpg'
        ? 'image/jpeg'
        : params.format === 'webp'
          ? 'image/webp'
          : 'image/png';
    const q = Math.min(1, Math.max(0.1, params.quality / 100));

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(`Failed to encode ${params.format.toUpperCase()} image.`))),
        mime,
        params.format === 'png' ? undefined : q,
      );
    });
  } finally {
    page.cleanup();
  }
}

export async function extractPdfTextWithPdfJs(params: {
  file: File;
  pageIndices?: number[];
  signal?: AbortSignal;
  onPageDone?: (done: number, total: number) => void;
}): Promise<string> {
  const doc = await openPdfJsDocument(params.file);
  try {
    const indices =
      params.pageIndices && params.pageIndices.length > 0
        ? params.pageIndices
        : Array.from({ length: doc.numPages }, (_, i) => i);

    const sections: string[] = [];
    let nonEmptyChars = 0;

    for (let i = 0; i < indices.length; i++) {
      if (params.signal?.aborted) {
        throw new Error('Operation cancelled by user.');
      }
      const pageNum = indices[i] + 1;
      const page = await doc.getPage(pageNum);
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
      sections.push(`--- Page ${pageNum} ---\n${pageText}`);
      page.cleanup();
      params.onPageDone?.(i + 1, indices.length);
    }

    if (nonEmptyChars === 0) {
      throw new Error(
        'No extractable text layer was found in the selected pages. This PDF appears to contain scanned images rather than embedded text.',
      );
    }

    return sections.join('\n\n');
  } finally {
    await doc.cleanup().catch(() => undefined);
    await (doc as { destroy?: () => Promise<void> }).destroy?.().catch(() => undefined);
  }
}
