import JSZip from 'jszip';
import QRCode from 'qrcode';
import { replaceFileExtension, sanitizeFileName } from '../config/security.ts';
import { saveOutputBuffer, type StoredArtifact } from '../services/storageService.ts';

export async function createZipArchive(
  files: { buffer: Buffer; originalName: string }[],
  archiveName?: string,
  retentionMinutes?: number,
): Promise<StoredArtifact> {
  if (files.length === 0) {
    throw new Error('Please upload at least one file to bundle into a ZIP archive.');
  }
  const zip = new JSZip();
  const seen = new Map<string, number>();

  for (const file of files) {
    let name = sanitizeFileName(file.originalName);
    const count = seen.get(name) ?? 0;
    if (count > 0) {
      const extIdx = name.lastIndexOf('.');
      name =
        extIdx > 0
          ? `${name.slice(0, extIdx)}_${count}${name.slice(extIdx)}`
          : `${name}_${count}`;
    }
    seen.set(sanitizeFileName(file.originalName), count + 1);
    zip.file(name, file.buffer);
  }

  const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const finalName = archiveName?.trim()
    ? `${sanitizeFileName(archiveName.replace(/\.zip$/i, ''))}.zip`
    : 'fluxora_archive.zip';

  return saveOutputBuffer({
    buffer: zipBuffer,
    fileName: finalName,
    format: 'zip',
    mimeType: 'application/zip',
    retentionMinutes,
  });
}

export async function extractZipArchive(params: {
  buffer: Buffer;
  retentionMinutes?: number;
}): Promise<StoredArtifact[]> {
  const zip = await JSZip.loadAsync(params.buffer);
  const artifacts: StoredArtifact[] = [];

  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  if (entries.length === 0) {
    throw new Error('This ZIP archive contains no extractable files.');
  }
  if (entries.length > 40) {
    throw new Error('ZIP archive contains more than 40 files; please unpack smaller bundles.');
  }

  for (const entry of entries) {
    const buf = await entry.async('nodebuffer');
    const cleanName = sanitizeFileName(entry.name);
    const ext = cleanName.split('.').pop()?.toLowerCase() || 'bin';
    artifacts.push(
      saveOutputBuffer({
        buffer: buf,
        fileName: cleanName,
        format: ext,
        mimeType: 'application/octet-stream',
        retentionMinutes: params.retentionMinutes,
      }),
    );
  }

  return artifacts;
}

export async function generateQrCodeArtifact(params: {
  content: string;
  format: 'png' | 'svg';
  size?: number;
  darkColor?: string;
  lightColor?: string;
  retentionMinutes?: number;
}): Promise<{ artifact: StoredArtifact; svgMarkup?: string }> {
  const payload = params.content.trim();
  if (!payload) {
    throw new Error('Please enter a URL or text string for the QR code.');
  }
  const width = Math.min(2048, Math.max(128, params.size ?? 512));
  const dark = /^#[0-9A-Fa-f]{6}$/.test(params.darkColor || '') ? params.darkColor! : '#0F172A';
  const light = /^#[0-9A-Fa-f]{6}$/.test(params.lightColor || '') ? params.lightColor! : '#FFFFFF';

  if (params.format === 'svg') {
    const svg = await QRCode.toString(payload, {
      type: 'svg',
      width,
      margin: 2,
      color: { dark, light },
    });
    const artifact = saveOutputBuffer({
      buffer: Buffer.from(svg, 'utf-8'),
      fileName: 'fluxora_qrcode.svg',
      format: 'svg',
      mimeType: 'image/svg+xml',
      retentionMinutes: params.retentionMinutes,
    });
    return { artifact, svgMarkup: svg };
  }

  const pngBuffer = await QRCode.toBuffer(payload, {
    type: 'png',
    width,
    margin: 2,
    color: { dark, light },
  });
  const artifact = saveOutputBuffer({
    buffer: pngBuffer,
    fileName: 'fluxora_qrcode.png',
    format: 'png',
    mimeType: 'image/png',
    retentionMinutes: params.retentionMinutes,
  });
  return { artifact };
}

export async function convertStructuredData(params: {
  buffer: Buffer;
  originalName: string;
  outputFormat: 'json' | 'csv' | 'tsv' | 'xml';
  retentionMinutes?: number;
}): Promise<{ artifact: StoredArtifact; previewText: string }> {
  const raw = params.buffer.toString('utf-8').trim();
  if (!raw) {
    throw new Error('Uploaded data file is empty.');
  }

  const ext = params.originalName.split('.').pop()?.toLowerCase() || '';
  let records: Record<string, unknown>[] = [];

  if (ext === 'json' || raw.startsWith('[') || raw.startsWith('{')) {
    const parsed = JSON.parse(raw);
    records = Array.isArray(parsed) ? parsed : [parsed];
  } else if (ext === 'csv' || ext === 'tsv') {
    const delimiter = ext === 'tsv' ? '\t' : ',';
    records = parseDelimited(raw, delimiter);
  } else if (ext === 'xml' || raw.startsWith('<')) {
    records = parseSimpleXmlRows(raw);
  } else {
    throw new Error('Unsupported structured input format. Upload .json, .csv, .tsv, or .xml.');
  }

  if (records.length === 0) {
    throw new Error('No structured rows could be parsed from the input file.');
  }

  let outString = '';
  let mime = 'text/plain';
  if (params.outputFormat === 'json') {
    outString = JSON.stringify(records, null, 2);
    mime = 'application/json';
  } else if (params.outputFormat === 'csv' || params.outputFormat === 'tsv') {
    const sep = params.outputFormat === 'tsv' ? '\t' : ',';
    outString = serializeDelimited(records, sep);
    mime = params.outputFormat === 'tsv' ? 'text/tab-separated-values' : 'text/csv';
  } else if (params.outputFormat === 'xml') {
    outString = serializeXml(records);
    mime = 'application/xml';
  }

  const outName = replaceFileExtension(params.originalName, params.outputFormat);
  const artifact = saveOutputBuffer({
    buffer: Buffer.from(outString, 'utf-8'),
    fileName: outName,
    format: params.outputFormat,
    mimeType: mime,
    retentionMinutes: params.retentionMinutes,
  });

  return {
    artifact,
    previewText: outString.slice(0, 8000),
  };
}

function parseDelimited(text: string, delimiter: string): Record<string, unknown>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        out.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    out.push(current.trim());
    return out;
  };

  const headers = splitLine(lines[0]);
  return lines.slice(1).map((line) => {
    const values = splitLine(line);
    const row: Record<string, unknown> = {};
    headers.forEach((h, idx) => {
      row[h || `col_${idx + 1}`] = values[idx] ?? '';
    });
    return row;
  });
}

function serializeDelimited(rows: Record<string, unknown>[], sep: string): string {
  const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  const escapeCell = (val: unknown): string => {
    const str = val === null || val === undefined ? '' : String(val);
    if (str.includes(sep) || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const headerLine = keys.map(escapeCell).join(sep);
  const bodyLines = rows.map((r) => keys.map((k) => escapeCell(r[k])).join(sep));
  return [headerLine, ...bodyLines].join('\n');
}

function parseSimpleXmlRows(xml: string): Record<string, unknown>[] {
  const rowMatches = Array.from(xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi));
  const matches = rowMatches.length > 0 ? rowMatches : Array.from(xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi));
  return matches.map((m) => {
    const inner = m[1];
    const obj: Record<string, unknown> = {};
    const fields = inner.matchAll(/<([a-zA-Z0-9_-]+)>([\s\S]*?)<\/\1>/g);
    for (const f of fields) {
      obj[f[1]] = f[2].trim();
    }
    return obj;
  });
}

function serializeXml(rows: Record<string, unknown>[]): string {
  const escapeXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const items = rows
    .map((row) => {
      const fields = Object.entries(row)
        .map(([k, v]) => {
          const tag = k.replace(/[^a-zA-Z0-9_-]/g, '_') || 'field';
          return `    <${tag}>${escapeXml(String(v ?? ''))}</${tag}>`;
        })
        .join('\n');
      return `  <row>\n${fields}\n  </row>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<records>\n${items}\n</records>`;
}
