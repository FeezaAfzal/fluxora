import JSZip from 'jszip';
import type { EngineExecutionContext } from '../../shared/engineContracts.ts';
import type { ProcessedFileArtifact, ProcessingResultPayload } from '../../shared/types.ts';

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('Operation cancelled by user.');
  }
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
  return [
    keys.map(escapeCell).join(sep),
    ...rows.map((r) => keys.map((k) => escapeCell(r[k])).join(sep)),
  ].join('\n');
}

function parseSimpleXmlRows(xml: string): Record<string, unknown>[] {
  const rowMatches = Array.from(xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi));
  const matches =
    rowMatches.length > 0
      ? rowMatches
      : Array.from(xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi));
  return matches.map((m) => {
    const inner = m[1];
    const obj: Record<string, unknown> = {};
    const fields = inner.matchAll(/<([a-zA-Z0-9_-]+)>([\s\S]*?)<\/\1>/g);
    for (const f of fields) obj[f[1]] = f[2].trim();
    return obj;
  });
}

function serializeXml(rows: Record<string, unknown>[]): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const items = rows
    .map((row) => {
      const fields = Object.entries(row)
        .map(([k, v]) => {
          const tag = k.replace(/[^a-zA-Z0-9_-]/g, '_') || 'field';
          return `    <${tag}>${esc(String(v ?? ''))}</${tag}>`;
        })
        .join('\n');
      return `  <row>\n${fields}\n  </row>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<records>\n${items}\n</records>`;
}

export async function runBrowserUtilityEngine(params: {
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
  const totalInputBytes = files.reduce((s, f) => s + f.size, 0);

  if (toolId === 'zip-create') {
    if (files.length === 0) throw new Error('Select at least one file to bundle.');
    const zip = new JSZip();
    for (let i = 0; i < files.length; i++) {
      throwIfAborted(signal);
      zip.file(files[i].name, await files[i].arrayBuffer());
      onProgress?.({
        jobId,
        status: 'processing',
        percent: Math.round(((i + 1) / files.length) * 80),
        stageLabel: `Archiving ${files[i].name}`,
        runtime: 'browser',
      });
    }
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    throwIfAborted(signal);
    const rawArchive = String(options.archiveName || 'fluxora_archive').replace(/\.zip$/i, '');
    const fileName = `${rawArchive}.zip`;
    const url = URL.createObjectURL(blob);

    onProgress?.({
      jobId,
      status: 'completed',
      percent: 100,
      stageLabel: 'Archive ready',
      runtime: 'browser',
    });

    return {
      jobId,
      toolId,
      toolName,
      category: 'utilities',
      runtime: 'browser',
      sourceFileName: `${files.length} file(s)`,
      sourceFormat: 'files',
      outputFormat: 'zip',
      originalSizeBytes: totalInputBytes,
      outputSizeBytes: blob.size,
      durationMs: Date.now() - startedAt,
      artifacts: [
        {
          fileId: `local_${Date.now()}`,
          fileName,
          format: 'zip',
          mimeType: 'application/zip',
          sizeBytes: blob.size,
          downloadUrl: url,
          expiresAtMs: Date.now() + retentionMinutes * 60 * 1000,
          runtime: 'browser',
          blob,
        },
      ],
    };
  }

  if (toolId === 'zip-extract') {
    const primary = files[0];
    if (!primary) throw new Error('Please upload a .zip archive.');
    onProgress?.({
      jobId,
      status: 'processing',
      percent: 25,
      stageLabel: 'Inspecting archive contents',
      runtime: 'browser',
    });
    const zip = await JSZip.loadAsync(await primary.arrayBuffer());
    const entries = Object.values(zip.files).filter((e) => !e.dir);
    if (entries.length === 0) throw new Error('This ZIP archive contains no extractable files.');
    if (entries.length > 40) throw new Error('ZIP contains over 40 files; please unpack smaller archives.');

    const artifacts: ProcessedFileArtifact[] = [];
    let outBytes = 0;
    for (let i = 0; i < entries.length; i++) {
      throwIfAborted(signal);
      const entry = entries[i];
      const blob = await entry.async('blob');
      const cleanName = entry.name.split('/').pop() || entry.name;
      const ext = cleanName.split('.').pop()?.toLowerCase() || 'bin';
      const url = URL.createObjectURL(blob);
      outBytes += blob.size;
      artifacts.push({
        fileId: `local_${Date.now()}_${i}`,
        fileName: cleanName,
        format: ext,
        mimeType: 'application/octet-stream',
        sizeBytes: blob.size,
        downloadUrl: url,
        expiresAtMs: Date.now() + retentionMinutes * 60 * 1000,
        runtime: 'browser',
        blob,
      });
    }

    onProgress?.({
      jobId,
      status: 'completed',
      percent: 100,
      stageLabel: `Extracted ${artifacts.length} files`,
      runtime: 'browser',
    });

    return {
      jobId,
      toolId,
      toolName,
      category: 'utilities',
      runtime: 'browser',
      sourceFileName: primary.name,
      sourceFormat: 'zip',
      outputFormat: `${artifacts.length} files`,
      originalSizeBytes: primary.size,
      outputSizeBytes: outBytes,
      durationMs: Date.now() - startedAt,
      artifacts,
    };
  }

  if (toolId === 'data-convert') {
    const primary = files[0];
    if (!primary) throw new Error('Please upload a JSON, CSV, TSV, or XML file.');
    const raw = (await primary.text()).trim();
    if (!raw) throw new Error('Uploaded data file is empty.');
    throwIfAborted(signal);

    const ext = primary.name.split('.').pop()?.toLowerCase() || '';
    let records: Record<string, unknown>[] = [];
    if (ext === 'json' || raw.startsWith('[') || raw.startsWith('{')) {
      const parsed = JSON.parse(raw);
      records = Array.isArray(parsed) ? parsed : [parsed];
    } else if (ext === 'csv' || ext === 'tsv') {
      records = parseDelimited(raw, ext === 'tsv' ? '\t' : ',');
    } else if (ext === 'xml' || raw.startsWith('<')) {
      records = parseSimpleXmlRows(raw);
    } else {
      throw new Error('Unsupported structured input format. Upload .json, .csv, .tsv, or .xml.');
    }

    if (records.length === 0) throw new Error('No structured rows could be parsed.');

    const targetFmt = String(options.outputFormat || 'csv').toLowerCase();
    let outStr = '';
    let mime = 'text/plain';
    if (targetFmt === 'json') {
      outStr = JSON.stringify(records, null, 2);
      mime = 'application/json';
    } else if (targetFmt === 'csv' || targetFmt === 'tsv') {
      outStr = serializeDelimited(records, targetFmt === 'tsv' ? '\t' : ',');
      mime = targetFmt === 'tsv' ? 'text/tab-separated-values' : 'text/csv';
    } else if (targetFmt === 'xml') {
      outStr = serializeXml(records);
      mime = 'application/xml';
    } else {
      throw new Error(`Unsupported output data format: ${targetFmt}`);
    }

    const blob = new Blob([outStr], { type: mime });
    const url = URL.createObjectURL(blob);
    const outName = `${primary.name.replace(/\.[^.]+$/, '')}.${targetFmt}`;

    onProgress?.({
      jobId,
      status: 'completed',
      percent: 100,
      stageLabel: 'Converted structured dataset',
      runtime: 'browser',
    });

    return {
      jobId,
      toolId,
      toolName,
      category: 'utilities',
      runtime: 'browser',
      sourceFileName: primary.name,
      sourceFormat: ext || 'text',
      outputFormat: targetFmt,
      originalSizeBytes: primary.size,
      outputSizeBytes: blob.size,
      durationMs: Date.now() - startedAt,
      artifacts: [
        {
          fileId: `local_${Date.now()}`,
          fileName: outName,
          format: targetFmt,
          mimeType: mime,
          sizeBytes: blob.size,
          downloadUrl: url,
          expiresAtMs: Date.now() + retentionMinutes * 60 * 1000,
          runtime: 'browser',
          blob,
        },
      ],
      textOutput: outStr.slice(0, 8000),
    };
  }

  throw new Error(`Browser utility engine does not support ${toolId}.`);
}
