import { GoogleGenAI, Type } from '@google/genai';
import sharp from 'sharp';
import { replaceFileExtension } from '../config/security.ts';
import { saveOutputBuffer, type StoredArtifact } from '../services/storageService.ts';
import { TOOL_REGISTRY, getToolById } from '../../src/shared/toolRegistry.ts';
import { processAudioFile, transcodeForAiAnalysis } from './audioEngine.ts';
import {
  buildSearchablePdfFromPageImages,
  rasterizePdfToPageBuffers,
  textToPdf,
  tryExtractPdfTextString,
} from './documentEngine.ts';
import { createSharpSource } from './imageEngine.ts';
import { inspectVideoBuffer } from './videoEngine.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured in the server environment. Configure it in Settings > Secrets to use AI tools.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

export function isExternalCloningProviderConfigured(): boolean {
  return Boolean(process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_API_KEY.trim().length > 8);
}

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:srt|vtt|webvtt|txt)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('"code":503') || msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('"code":429');
}

async function withGeminiRetry<T>(fn: () => Promise<T>, signal?: AbortSignal, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) {
      throw new Error('Operation cancelled by user.');
    }
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts || !isTransientGeminiError(err)) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 900 * attempt));
    }
  }
  throw lastErr;
}

export async function transcribeAudioWithGemini(params: {
  inputBuffer: Buffer;
  mimeType: string;
  originalName: string;
  outputFormat: 'txt' | 'srt' | 'vtt';
  language?: string;
  translateToEnglish?: boolean;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifact: StoredArtifact; transcriptText: string }> {
  const ai = getGeminiClient();

  let payloadBuffer = params.inputBuffer;
  let effectiveMime = params.mimeType || 'audio/mp3';
  const ext = (params.originalName.split('.').pop() || '').toLowerCase();

  // Normalize larger uploads or container variants (webm/m4a/flac/aac) into clean 16kHz mono MP3 for reliable transcription
  if (
    payloadBuffer.length > 6 * 1024 * 1024 ||
    ['webm', 'm4a', 'aac', 'flac', 'mp4', 'mov'].includes(ext) ||
    !['audio/mp3', 'audio/mpeg', 'audio/wav', 'audio/ogg'].includes(effectiveMime)
  ) {
    const transcoded = await transcodeForAiAnalysis(
      params.inputBuffer,
      params.originalName,
      params.signal,
    );
    payloadBuffer = transcoded.buffer;
    effectiveMime = transcoded.mimeType;
  }

  const langNote =
    params.language && params.language !== 'auto'
      ? `The spoken language is primarily ${params.language}.`
      : 'Automatically detect the spoken language(s) accurately.';

  const translationNote = params.translateToEnglish
    ? 'Translate the spoken content cleanly into natural English.'
    : 'Preserve the original spoken language(s) verbatim.';

  const promptByFormat =
    params.outputFormat === 'srt'
      ? `${langNote} ${translationNote} Transcribe this audio and format the output strictly as valid SubRip (.srt) captions with sequential numbers starting at 1 and HH:MM:SS,mmm --> HH:MM:SS,mmm timestamps. Output only valid SRT entries without commentary.`
      : params.outputFormat === 'vtt'
        ? `${langNote} ${translationNote} Transcribe this audio and format the output strictly as valid WebVTT (.vtt) captions starting with WEBVTT and HH:MM:SS.mmm --> HH:MM:SS.mmm timestamps. Output only valid WebVTT without commentary.`
        : `${langNote} ${translationNote} Transcribe this audio accurately with clean punctuation, speaker turns if multiple speakers are audible, and clear paragraph breaks.`;

  const uploadMime = effectiveMime === 'audio/mpeg' ? 'audio/mp3' : effectiveMime;

  const response = await withGeminiRetry(
    () =>
      ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: uploadMime,
                data: payloadBuffer.toString('base64'),
              },
            },
            { text: promptByFormat },
          ],
        },
      }),
    params.signal,
  );

  type TranscriptPart = {
    text?: string;
    thought?: boolean;
    audioTranscription?: {
      text?: string;
      segments?: Array<{ start?: number; end?: number; startTime?: number; endTime?: number; text?: string }>;
    };
  };

  const parts = (response.candidates?.[0]?.content?.parts ?? []) as TranscriptPart[];
  const structuredTexts = parts
    .map((p) => p.audioTranscription?.text || (typeof p.text === 'string' && !p.thought ? p.text : ''))
    .filter(Boolean);

  const rawText = (response.text || structuredTexts.join('\n') || '').trim();
  let transcriptText =
    params.outputFormat === 'srt' || params.outputFormat === 'vtt'
      ? stripMarkdownFences(rawText)
      : rawText;

  if (!transcriptText) {
    throw new Error('Gemini transcription returned an empty response for this audio file.');
  }

  // Dedicated gemini-3.5-transcribe returns verbatim audioTranscription.text without --> cue markers;
  // when SRT or WebVTT captions are requested and --> timestamps are missing, synthesize accurate cue timing via Gemini 4 Hydrogen audio alignment.
  if (
    (params.outputFormat === 'srt' || params.outputFormat === 'vtt') &&
    !transcriptText.includes('-->')
  ) {
    const firstSegments = parts.find((p) => Array.isArray(p.audioTranscription?.segments))?.audioTranscription?.segments;
    const fmtTimestamp = (sec: number, isVtt: boolean): string => {
      const clamped = Math.max(0, sec);
      const hrs = Math.floor(clamped / 3600);
      const mins = Math.floor((clamped % 3600) / 60);
      const secs = Math.floor(clamped % 60);
      const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
      const sep = isVtt ? '.' : ',';
      return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}${sep}${String(ms).padStart(3, '0')}`;
    };

    if (firstSegments && firstSegments.length > 0) {
      const isVtt = params.outputFormat === 'vtt';
      const cues = firstSegments
        .map((seg, idx) => {
          const s = seg.start ?? seg.startTime ?? idx * 3;
          const e = seg.end ?? seg.endTime ?? s + 3;
          const txt = (seg.text || '').trim();
          if (!txt) return '';
          return isVtt
            ? `${fmtTimestamp(s, true)} --> ${fmtTimestamp(e, true)}\n${txt}`
            : `${idx + 1}\n${fmtTimestamp(s, false)} --> ${fmtTimestamp(e, false)}\n${txt}`;
        })
        .filter(Boolean);
      transcriptText = isVtt ? `WEBVTT\n\n${cues.join('\n\n')}` : cues.join('\n\n');
    } else {
      const formatSpec =
        params.outputFormat === 'vtt'
          ? 'Format strictly as WebVTT starting with "WEBVTT" and timestamps HH:MM:SS.mmm --> HH:MM:SS.mmm.'
          : 'Format strictly as SubRip (.srt) starting at cue 1 with timestamps HH:MM:SS,mmm --> HH:MM:SS,mmm.';
      const alignResponse = await withGeminiRetry(
        () =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: uploadMime,
                    data: payloadBuffer.toString('base64'),
                  },
                },
                {
                  text: `Using this verified verbatim transcript:\n"${transcriptText}"\n\nListen to the audio to place accurate phrase timestamps. ${translationNote} ${formatSpec} Output only the subtitle file content with no markdown fences.`,
                },
              ],
            },
          }),
        params.signal,
      );
      const aligned = stripMarkdownFences((alignResponse.text ?? '').trim());
      if (aligned && aligned.includes('-->')) {
        transcriptText = aligned;
      }
    }
  }

  const outName = replaceFileExtension(params.originalName, params.outputFormat);
  const mime =
    params.outputFormat === 'vtt'
      ? 'text/vtt'
      : params.outputFormat === 'srt'
        ? 'application/x-subrip'
        : 'text/plain';

  const artifact = saveOutputBuffer({
    buffer: Buffer.from(transcriptText, 'utf-8'),
    fileName: outName,
    format: params.outputFormat,
    mimeType: mime,
    retentionMinutes: params.retentionMinutes,
  });

  return { artifact, transcriptText };
}

export type TtsVoiceName = 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';

export async function generateSpeechWithGemini(params: {
  text: string;
  voiceName: TtsVoiceName;
  style?: string;
  language?: string;
  useVoiceDesignModel?: boolean;
  outputFormat?: 'wav' | 'mp3';
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifact: StoredArtifact }> {
  const cleanText = params.text.trim();
  if (!cleanText) {
    throw new Error('Please enter text to synthesize into speech.');
  }
  if (cleanText.length > 4000) {
    throw new Error('Text exceeds the 4,000-character limit per synthesis request.');
  }

  const ai = getGeminiClient();
  const model = params.useVoiceDesignModel ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';

  const styleParts: string[] = [];
  if (params.language && params.language !== 'auto' && params.language !== 'English') {
    styleParts.push(`Speak naturally in ${params.language}`);
  }
  if (params.style?.trim()) {
    styleParts.push(params.style.trim());
  }
  const combinedStyle = styleParts.join('. ');

  const response = await withGeminiRetry(
    () =>
      ai.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: cleanText,
                ...(combinedStyle ? { speechMetadata: { style: combinedStyle } } : {}),
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: params.voiceName },
            },
          },
        },
      }),
    params.signal,
  );

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) {
    throw new Error('Speech synthesis did not return audio data.');
  }

  // Unary Gemini 3.8 TTS returns a complete RIFF WAV file
  const wavBuffer = Buffer.from(base64Audio, 'base64');
  const fileNameBase = `fluxora_speech_${params.voiceName.toLowerCase()}.wav`;

  if (params.outputFormat === 'mp3') {
    const mp3Artifact = await processAudioFile({
      toolId: 'audio-convert',
      inputBuffer: wavBuffer,
      originalName: fileNameBase,
      outputFormat: 'mp3',
      bitrate: '192k',
      retentionMinutes: params.retentionMinutes,
      signal: params.signal,
    });
    return { artifact: mp3Artifact };
  }

  const artifact = saveOutputBuffer({
    buffer: wavBuffer,
    fileName: fileNameBase,
    format: 'wav',
    mimeType: 'audio/wav',
    retentionMinutes: params.retentionMinutes,
  });

  return { artifact };
}

export async function generateDualSpeakerSpeechWithGemini(params: {
  speakerAName: string;
  speakerAVoice: TtsVoiceName;
  speakerAStyle?: string;
  speakerBName: string;
  speakerBVoice: TtsVoiceName;
  speakerBStyle?: string;
  dialogueLines: Array<{ speaker: 'A' | 'B'; text: string }>;
  outputFormat?: 'wav' | 'mp3';
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifact: StoredArtifact }> {
  const validLines = params.dialogueLines.filter((l) => l.text.trim().length > 0);
  if (validLines.length === 0) {
    throw new Error('Add at least one line of dialogue to synthesize.');
  }

  const nameA = params.speakerAName.trim() || 'Alex';
  const nameB = params.speakerBName.trim() || 'Sam';
  if (nameA.toLowerCase() === nameB.toLowerCase()) {
    throw new Error('Dual-speaker synthesis requires two distinct speaker names.');
  }

  const parts = validLines.map((line) => {
    const isA = line.speaker === 'A';
    const speaker = isA ? nameA : nameB;
    const style = isA ? params.speakerAStyle?.trim() : params.speakerBStyle?.trim();
    return {
      text: `${speaker}: ${line.text.trim()}`,
      speechMetadata: {
        speaker,
        ...(style ? { style } : {}),
      },
    };
  });

  const ai = getGeminiClient();
  const response = await withGeminiRetry(
    () =>
      ai.models.generateContent({
        model: 'gemini-3.8-flash-tts',
        contents: [{ role: 'user', parts }],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            multiSpeakerVoiceConfig: {
              speakerVoiceConfigs: [
                {
                  speaker: nameA,
                  voiceConfig: { prebuiltVoiceConfig: { voiceName: params.speakerAVoice } },
                },
                {
                  speaker: nameB,
                  voiceConfig: { prebuiltVoiceConfig: { voiceName: params.speakerBVoice } },
                },
              ],
            },
          },
        },
      }),
    params.signal,
  );

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) {
    throw new Error('Dual-speaker TTS did not return audio data.');
  }

  const wavBuffer = Buffer.from(base64Audio, 'base64');
  if (params.outputFormat === 'mp3') {
    const mp3Artifact = await processAudioFile({
      toolId: 'audio-convert',
      inputBuffer: wavBuffer,
      originalName: 'fluxora_dialogue.wav',
      outputFormat: 'mp3',
      bitrate: '192k',
      retentionMinutes: params.retentionMinutes,
      signal: params.signal,
    });
    return { artifact: mp3Artifact };
  }

  const artifact = saveOutputBuffer({
    buffer: wavBuffer,
    fileName: 'fluxora_dialogue.wav',
    format: 'wav',
    mimeType: 'audio/wav',
    retentionMinutes: params.retentionMinutes,
  });

  return { artifact };
}

export async function analyzeVoiceSampleForDesign(params: {
  inputBuffer: Buffer;
  originalName: string;
  signal?: AbortSignal;
}): Promise<{
  vocalSummary: string;
  recommendedStylePrompt: string;
  suggestedBaseVoice: TtsVoiceName;
} | null> {
  if (!isGeminiConfigured()) {
    return null;
  }
  try {
    const transcoded = await transcodeForAiAnalysis(
      params.inputBuffer,
      params.originalName,
      params.signal,
    );
    const uploadMime = transcoded.mimeType === 'audio/mpeg' ? 'audio/mp3' : transcoded.mimeType;
    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: uploadMime,
              data: transcoded.buffer.toString('base64'),
            },
          },
          {
            text: 'Analyze only the vocal delivery qualities (pacing, tone warmth, pitch register, clarity) for Voice Design TTS. Do not identify any person. Also pick the closest base voice from [Kore, Puck, Charon, Fenrir, Zephyr]. Reply strictly as JSON: {"vocalSummary":"1 sentence acoustic observation","recommendedStylePrompt":"10-15 word TTS style instruction","suggestedBaseVoice":"Kore"}',
          },
        ],
      },
      config: {
        responseMimeType: 'application/json',
      },
    });
    const parsed = JSON.parse((response.text ?? '{}').trim());
    const allowed: TtsVoiceName[] = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];
    const baseVoice = allowed.includes(parsed.suggestedBaseVoice)
      ? (parsed.suggestedBaseVoice as TtsVoiceName)
      : 'Kore';
    return {
      vocalSummary: String(
        parsed.vocalSummary || 'Clear studio delivery with steady tempo and balanced vocal presence.',
      ),
      recommendedStylePrompt: String(
        parsed.recommendedStylePrompt || 'Warm, clear studio narrator with balanced pacing',
      ),
      suggestedBaseVoice: baseVoice,
    };
  } catch {
    return null;
  }
}

export async function analyzeImageQualityWithGemini(params: {
  inputBuffer: Buffer;
  mimeType: string;
}): Promise<string> {
  if (!isGeminiConfigured()) {
    return '';
  }
  try {
    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: params.mimeType,
              data: params.inputBuffer.toString('base64'),
            },
          },
          {
            text: 'Provide a concise 3-bullet technical assessment of this image (exposure, sharpness/noise, and recommended target format/compression). Keep it under 80 words.',
          },
        ],
      },
    });
    return (response.text ?? '').trim();
  } catch {
    return '';
  }
}

async function prepareImagePngForVision(
  inputBuffer: Buffer,
  originalName: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const { pipeline } = await createSharpSource(inputBuffer, originalName, 150, signal);
  return pipeline
    .clone()
    .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .png({ compressionLevel: 6 })
    .toBuffer();
}

function isPdfInput(buffer: Buffer | undefined, fileName = ''): boolean {
  if (fileName.toLowerCase().endsWith('.pdf')) return true;
  if (buffer && buffer.length >= 4 && buffer.slice(0, 4).toString('latin1') === '%PDF') return true;
  return false;
}

type ResolvedDocContent =
  | { kind: 'text'; text: string; pageCount?: number }
  | { kind: 'pages'; pages: Array<{ pageNumber: number; pngBuffer: Buffer }>; pageCount: number };

async function resolveDocumentContent(params: {
  inputBuffer?: Buffer;
  originalName?: string;
  textInput?: string;
  maxPages?: number;
  signal?: AbortSignal;
}): Promise<ResolvedDocContent> {
  if (params.textInput && params.textInput.trim()) {
    return { kind: 'text', text: params.textInput.trim() };
  }
  const buf = params.inputBuffer;
  const name = params.originalName || 'document.txt';
  if (!buf || buf.length === 0) {
    throw new Error('Please upload a document file or paste text to analyze.');
  }

  if (isPdfInput(buf, name)) {
    const extracted = await tryExtractPdfTextString({
      buffer: buf,
      originalName: name,
      maxPages: params.maxPages ?? 25,
      signal: params.signal,
    });
    if (extracted.hasTextLayer && extracted.text.trim().length > 20) {
      return { kind: 'text', text: extracted.text, pageCount: extracted.pageCount };
    }
    const rasterized = await rasterizePdfToPageBuffers({
      buffer: buf,
      originalName: name,
      dpi: 150,
      maxPages: Math.min(8, params.maxPages ?? 8),
      signal: params.signal,
    });
    return { kind: 'pages', pages: rasterized.pages, pageCount: rasterized.pageCount };
  }

  const text = buf.toString('utf-8').replace(/^\uFEFF/, '').trim();
  if (!text) {
    throw new Error(`"${name}" does not contain readable UTF-8 text.`);
  }
  return { kind: 'text', text };
}

export async function extractOcrTextWithGemini(params: {
  inputBuffer: Buffer;
  originalName: string;
  mode?: 'ocr' | 'image-to-text';
  languageHint?: string;
  outputFormat?: 'txt' | 'md';
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifact: StoredArtifact; extractedText: string; pageCount: number }> {
  const ai = getGeminiClient();
  const fmt = params.outputFormat === 'md' ? 'md' : 'txt';
  const langClause =
    params.languageHint && params.languageHint !== 'auto'
      ? `The document is primarily in ${params.languageHint}.`
      : 'Detect all written or printed languages automatically.';

  const pagePngs: Array<{ pageNumber: number; pngBuffer: Buffer }> = [];
  let totalPdfPages = 1;

  if (isPdfInput(params.inputBuffer, params.originalName)) {
    const rasterized = await rasterizePdfToPageBuffers({
      buffer: params.inputBuffer,
      originalName: params.originalName,
      dpi: 150,
      maxPages: 12,
      signal: params.signal,
    });
    totalPdfPages = rasterized.pageCount;
    pagePngs.push(...rasterized.pages);
  } else {
    const png = await prepareImagePngForVision(params.inputBuffer, params.originalName, params.signal);
    pagePngs.push({ pageNumber: 1, pngBuffer: png });
  }

  const extractedSections: string[] = [];
  const formatInstruction =
    fmt === 'md'
      ? 'Preserve headings, bullet lists, and clean Markdown formatting without adding commentary.'
      : 'Output clean plain text preserving paragraphs, headings, and line breaks verbatim without adding commentary.';

  for (const page of pagePngs) {
    if (params.signal?.aborted) throw new Error('Operation cancelled by user.');
    const response = await withGeminiRetry(
      () =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: 'image/png',
                  data: page.pngBuffer.toString('base64'),
                },
              },
              {
                text: `Perform accurate OCR transcription of all visible printed or handwritten text in this ${
                  params.mode === 'image-to-text' ? 'image' : 'document page'
                }. ${langClause} ${formatInstruction} If no text is visible, reply with "(No readable text detected on this page)".`,
              },
            ],
          },
        }),
      params.signal,
    );
    const pageText = (response.text ?? '').trim();
    if (pagePngs.length > 1) {
      extractedSections.push(`--- Page ${page.pageNumber} ---\n${pageText}`);
    } else {
      extractedSections.push(pageText);
    }
  }

  let extractedText = extractedSections.join('\n\n').trim();
  if (totalPdfPages > pagePngs.length) {
    extractedText += `\n\n[Note: Processed first ${pagePngs.length} of ${totalPdfPages} PDF pages (12-page OCR cap per request).]`;
  }

  if (!extractedText) {
    throw new Error('OCR completed but did not return readable text.');
  }

  const stem = params.originalName.replace(/\.[^.]+$/, '') || 'ocr_output';
  const artifact = saveOutputBuffer({
    buffer: Buffer.from(extractedText, 'utf-8'),
    fileName: `${stem}_ocr.${fmt}`,
    format: fmt,
    mimeType: fmt === 'md' ? 'text/markdown' : 'text/plain',
    retentionMinutes: params.retentionMinutes,
  });

  return { artifact, extractedText, pageCount: pagePngs.length };
}

export async function createSearchablePdfWithGemini(params: {
  inputBuffer: Buffer;
  originalName: string;
  languageHint?: string;
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifact: StoredArtifact; extractedText: string; pageCount: number }> {
  const ai = getGeminiClient();
  const langClause =
    params.languageHint && params.languageHint !== 'auto'
      ? `Text is primarily in ${params.languageHint}.`
      : 'Detect languages automatically.';

  const sourcePages: Array<{ pageNumber: number; pngBuffer: Buffer }> = [];
  if (isPdfInput(params.inputBuffer, params.originalName)) {
    const rasterized = await rasterizePdfToPageBuffers({
      buffer: params.inputBuffer,
      originalName: params.originalName,
      dpi: 150,
      maxPages: 12,
      signal: params.signal,
    });
    sourcePages.push(...rasterized.pages);
  } else {
    const png = await prepareImagePngForVision(params.inputBuffer, params.originalName, params.signal);
    sourcePages.push({ pageNumber: 1, pngBuffer: png });
  }

  const annotatedPages: Array<{
    pngBuffer: Buffer;
    lines: Array<{ text: string; xPct?: number; yPct?: number }>;
  }> = [];
  const textSections: string[] = [];

  for (const p of sourcePages) {
    if (params.signal?.aborted) throw new Error('Operation cancelled by user.');

    const response = await withGeminiRetry(
      () =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: 'image/png',
                  data: p.pngBuffer.toString('base64'),
                },
              },
              {
                text: `Extract every readable line of text from this scanned page along with its approximate top-left normalized coordinates (xPct 0-100 from left, yPct 0-100 from top). ${langClause} Keep lines concise and accurate for embedding an invisible searchable PDF text layer.`,
              },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                lines: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      text: { type: Type.STRING },
                      xPct: { type: Type.NUMBER },
                      yPct: { type: Type.NUMBER },
                    },
                    required: ['text', 'xPct', 'yPct'],
                  },
                },
              },
              required: ['lines'],
            },
          },
        }),
      params.signal,
    );

    let lines: Array<{ text: string; xPct?: number; yPct?: number }> = [];
    try {
      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        lines?: Array<{ text?: string; xPct?: number; yPct?: number }>;
      };
      if (Array.isArray(parsed.lines)) {
        lines = parsed.lines
          .filter((l) => typeof l.text === 'string' && l.text.trim().length > 0)
          .map((l) => ({
            text: String(l.text).trim(),
            xPct: typeof l.xPct === 'number' ? l.xPct : 6,
            yPct: typeof l.yPct === 'number' ? l.yPct : 10,
          }));
      }
    } catch {
      const rawLines = (response.text ?? '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      lines = rawLines.map((txt, idx) => ({
        text: txt,
        xPct: 6,
        yPct: Math.min(92, 8 + idx * 5),
      }));
    }

    annotatedPages.push({ pngBuffer: p.pngBuffer, lines });
    const joined = lines.map((l) => l.text).join('\n');
    if (sourcePages.length > 1) {
      textSections.push(`--- Page ${p.pageNumber} ---\n${joined}`);
    } else if (joined) {
      textSections.push(joined);
    }
  }

  const artifact = await buildSearchablePdfFromPageImages({
    pages: annotatedPages,
    originalName: params.originalName,
    retentionMinutes: params.retentionMinutes,
    signal: params.signal,
  });

  return {
    artifact,
    extractedText: textSections.join('\n\n').trim() || 'Searchable PDF generated.',
    pageCount: annotatedPages.length,
  };
}

export async function summarizeDocumentWithGemini(params: {
  inputBuffer?: Buffer;
  originalName?: string;
  textInput?: string;
  summaryStyle?: 'concise' | 'executive' | 'bullets';
  outputFormat?: 'md' | 'txt';
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifact: StoredArtifact; summaryText: string }> {
  const ai = getGeminiClient();
  const fmt = params.outputFormat === 'txt' ? 'txt' : 'md';
  const style = params.summaryStyle ?? 'executive';

  const resolved = await resolveDocumentContent({
    inputBuffer: params.inputBuffer,
    originalName: params.originalName,
    textInput: params.textInput,
    maxPages: 16,
    signal: params.signal,
  });

  const stylePrompt =
    style === 'concise'
      ? 'Write a crisp, high-signal 1-to-2 paragraph summary plus 3 key takeaways.'
      : style === 'bullets'
        ? 'Organize the summary into clear thematic bullet points covering Core Purpose, Key Facts/Metrics, and Action Items.'
        : 'Create a structured Executive Summary with sections: Overview, Key Findings, Important Figures/Dates, and Recommended Next Steps.';

  const formatNote =
    fmt === 'md'
      ? 'Format cleanly in Markdown.'
      : 'Format cleanly as plain text without Markdown symbols like # or **.';

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (resolved.kind === 'text') {
    const truncated = resolved.text.slice(0, 60000);
    parts.push({
      text: `${stylePrompt} ${formatNote} Stay strictly grounded in the provided source content.\n\nDocument content:\n${truncated}`,
    });
  } else {
    for (const p of resolved.pages) {
      parts.push({
        inlineData: {
          mimeType: 'image/png',
          data: p.pngBuffer.toString('base64'),
        },
      });
    }
    parts.push({
      text: `${stylePrompt} ${formatNote} Read all attached scanned pages carefully and stay strictly grounded in their content.`,
    });
  }

  const response = await withGeminiRetry(
    () =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
      }),
    params.signal,
  );

  const summaryText = (response.text ?? '').trim();
  if (!summaryText) {
    throw new Error('Document summarization returned an empty response.');
  }

  const baseStem = (params.originalName || 'document').replace(/\.[^.]+$/, '') || 'document';
  const artifact = saveOutputBuffer({
    buffer: Buffer.from(summaryText, 'utf-8'),
    fileName: `${baseStem}_summary.${fmt}`,
    format: fmt,
    mimeType: fmt === 'md' ? 'text/markdown' : 'text/plain',
    retentionMinutes: params.retentionMinutes,
  });

  return { artifact, summaryText };
}

export async function translateDocumentWithGemini(params: {
  inputBuffer?: Buffer;
  originalName?: string;
  textInput?: string;
  targetLanguage: string;
  outputFormat?: 'txt' | 'md' | 'pdf';
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifact: StoredArtifact; translatedText: string }> {
  const ai = getGeminiClient();
  const targetLanguage = params.targetLanguage?.trim() || 'Spanish';
  const fmt = params.outputFormat === 'pdf' ? 'pdf' : params.outputFormat === 'md' ? 'md' : 'txt';

  const resolved = await resolveDocumentContent({
    inputBuffer: params.inputBuffer,
    originalName: params.originalName,
    textInput: params.textInput,
    maxPages: 12,
    signal: params.signal,
  });

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  const basePrompt = `Translate the complete document accurately and naturally into ${targetLanguage}. Preserve headings, paragraph breaks, lists, numbers, dates, and formatting structure. Output only the translated document text without extra commentary.`;

  if (resolved.kind === 'text') {
    const truncated = resolved.text.slice(0, 50000);
    parts.push({ text: `${basePrompt}\n\nSource Document:\n${truncated}` });
  } else {
    for (const p of resolved.pages) {
      parts.push({
        inlineData: {
          mimeType: 'image/png',
          data: p.pngBuffer.toString('base64'),
        },
      });
    }
    parts.push({ text: `${basePrompt} Transcribe and translate all attached pages in order.` });
  }

  const response = await withGeminiRetry(
    () =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
      }),
    params.signal,
  );

  const translatedText = (response.text ?? '').trim();
  if (!translatedText) {
    throw new Error('Document translation returned an empty response.');
  }

  const baseStem = (params.originalName || 'document').replace(/\.[^.]+$/, '') || 'document';
  const langSlug = targetLanguage.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20) || 'translated';

  if (fmt === 'pdf') {
    const artifact = await textToPdf({
      text: translatedText,
      originalName: `${baseStem}_${langSlug}.txt`,
      retentionMinutes: params.retentionMinutes,
      signal: params.signal,
    });
    return { artifact, translatedText };
  }

  const artifact = saveOutputBuffer({
    buffer: Buffer.from(translatedText, 'utf-8'),
    fileName: `${baseStem}_${langSlug}.${fmt}`,
    format: fmt,
    mimeType: fmt === 'md' ? 'text/markdown' : 'text/plain',
    retentionMinutes: params.retentionMinutes,
  });

  return { artifact, translatedText };
}

export interface ExtractedTableData {
  title: string;
  headers: string[];
  rows: string[][];
}

function escapeCsvCell(val: string): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function extractTablesWithGemini(params: {
  inputBuffer: Buffer;
  originalName: string;
  outputFormat?: 'csv' | 'json' | 'md';
  retentionMinutes?: number;
  signal?: AbortSignal;
}): Promise<{ artifact: StoredArtifact; tables: ExtractedTableData[]; previewText: string }> {
  const ai = getGeminiClient();
  const fmt = params.outputFormat === 'json' || params.outputFormat === 'md' ? params.outputFormat : 'csv';

  const pagePngs: Buffer[] = [];
  if (isPdfInput(params.inputBuffer, params.originalName)) {
    const rasterized = await rasterizePdfToPageBuffers({
      buffer: params.inputBuffer,
      originalName: params.originalName,
      dpi: 150,
      maxPages: 8,
      signal: params.signal,
    });
    for (const p of rasterized.pages) {
      pagePngs.push(p.pngBuffer);
    }
  } else {
    pagePngs.push(await prepareImagePngForVision(params.inputBuffer, params.originalName, params.signal));
  }

  const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = pagePngs.map(
    (png) => ({
      inlineData: { mimeType: 'image/png', data: png.toString('base64') },
    }),
  );
  parts.push({
    text: 'Inspect the attached document page(s) and extract every data table verbatim into structured headers and rows. Keep every cell aligned with its column header.',
  });

  const response = await withGeminiRetry(
    () =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              tables: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    headers: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    rows: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                    },
                  },
                  required: ['title', 'headers', 'rows'],
                },
              },
            },
            required: ['tables'],
          },
        },
      }),
    params.signal,
  );

  let tables: ExtractedTableData[] = [];
  try {
    const parsed = JSON.parse((response.text ?? '{}').trim()) as { tables?: ExtractedTableData[] };
    if (Array.isArray(parsed.tables)) {
      tables = parsed.tables.filter(
        (t) => Array.isArray(t.headers) && Array.isArray(t.rows) && (t.headers.length > 0 || t.rows.length > 0),
      );
    }
  } catch {
    tables = [];
  }

  if (tables.length === 0) {
    throw new Error('No structured tables were detected in this document.');
  }

  let outputText = '';
  if (fmt === 'json') {
    outputText = JSON.stringify({ tables }, null, 2);
  } else if (fmt === 'md') {
    outputText = tables
      .map((t, idx) => {
        const title = t.title?.trim() || `Table ${idx + 1}`;
        const cols = Math.max(t.headers.length, ...t.rows.map((r) => r.length), 1);
        const headers = Array.from({ length: cols }, (_, c) => t.headers[c] || `Col ${c + 1}`);
        const sep = headers.map(() => '---');
        const rowLines = t.rows.map(
          (r) => `| ${Array.from({ length: cols }, (_, c) => (r[c] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`,
        );
        return [`### ${title}`, `| ${headers.join(' | ')} |`, `| ${sep.join(' | ')} |`, ...rowLines].join('\n');
      })
      .join('\n\n');
  } else {
    outputText = tables
      .map((t, idx) => {
        const lines: string[] = [];
        if (tables.length > 1) {
          lines.push(`# ${t.title?.trim() || `Table ${idx + 1}`}`);
        }
        if (t.headers.length > 0) {
          lines.push(t.headers.map(escapeCsvCell).join(','));
        }
        for (const r of t.rows) {
          lines.push(r.map(escapeCsvCell).join(','));
        }
        return lines.join('\n');
      })
      .join('\n\n');
  }

  const baseStem = params.originalName.replace(/\.[^.]+$/, '') || 'extracted_tables';
  const mimeByFmt =
    fmt === 'json' ? 'application/json' : fmt === 'md' ? 'text/markdown' : 'text/csv';

  const artifact = saveOutputBuffer({
    buffer: Buffer.from(outputText, 'utf-8'),
    fileName: `${baseStem}_tables.${fmt}`,
    format: fmt,
    mimeType: mimeByFmt,
    retentionMinutes: params.retentionMinutes,
  });

  return { artifact, tables, previewText: outputText };
}

export interface AssistantToolSuggestion {
  toolId: string;
  toolName: string;
  category: string;
  reason: string;
}

export async function askSmartFileAssistant(params: {
  question: string;
  messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
  attachmentBuffer?: Buffer;
  attachmentName?: string;
  attachmentMimeType?: string;
  lastErrorMessage?: string;
  recentHistory?: Array<{
    toolId: string;
    toolName: string;
    sourceFormat: string;
    outputFormat: string;
    status: string;
    errorMessage?: string;
  }>;
  signal?: AbortSignal;
}): Promise<{
  reply: string;
  suggestedSettings: string[];
  recommendedTools: AssistantToolSuggestion[];
}> {
  const cleanQuestion = params.question.trim();
  if (!cleanQuestion && !params.attachmentBuffer) {
    throw new Error('Please enter a question or attach a file for the assistant to inspect.');
  }

  const ai = getGeminiClient();

  const toolCatalogSummary = TOOL_REGISTRY.map(
    (t) =>
      `- ${t.id} ("${t.name}", category=${t.category}, status=${t.integrationStatus}, inputs=[${t.acceptedExtensions.join(',')}], outputs=[${t.outputFormats.join(',')}]): ${t.shortDescription}`,
  ).join('\n');

  const historySummary =
    params.recentHistory && params.recentHistory.length > 0
      ? params.recentHistory
          .slice(0, 6)
          .map(
            (h) =>
              `• ${h.toolName} (${h.toolId}): ${h.sourceFormat} -> ${h.outputFormat} [${h.status}]${
                h.errorMessage ? ` Error: ${h.errorMessage}` : ''
              }`,
          )
          .join('\n')
      : 'None recorded yet.';

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  let attachmentNote = 'No file attached to this turn.';

  if (params.attachmentBuffer && params.attachmentBuffer.length > 0) {
    const fileName = params.attachmentName || 'uploaded_file';
    const ext = (fileName.split('.').pop() || '').toLowerCase();
    const mime = params.attachmentMimeType || '';

    if (isPdfInput(params.attachmentBuffer, fileName)) {
      const pdfText = await tryExtractPdfTextString({
        buffer: params.attachmentBuffer,
        originalName: fileName,
        maxPages: 10,
        signal: params.signal,
      }).catch(() => ({ text: '', pageCount: 0, hasTextLayer: false }));

      if (pdfText.hasTextLayer && pdfText.text.trim()) {
        attachmentNote = `Attached PDF "${fileName}" (${pdfText.pageCount} pages, ${params.attachmentBuffer.length} bytes). Extracted text snippet:\n${pdfText.text.slice(0, 22000)}`;
      } else {
        const raster = await rasterizePdfToPageBuffers({
          buffer: params.attachmentBuffer,
          originalName: fileName,
          dpi: 120,
          maxPages: 3,
          signal: params.signal,
        }).catch(() => null);
        if (raster && raster.pages.length > 0) {
          attachmentNote = `Attached scanned PDF "${fileName}" (${raster.pageCount} pages, ${params.attachmentBuffer.length} bytes). First ${raster.pages.length} page image(s) attached visually.`;
          for (const p of raster.pages) {
            parts.push({ inlineData: { mimeType: 'image/png', data: p.pngBuffer.toString('base64') } });
          }
        } else {
          attachmentNote = `Attached PDF "${fileName}" (${params.attachmentBuffer.length} bytes). Could not decode pages.`;
        }
      }
    } else if (
      mime.startsWith('image/') ||
      ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tiff', 'tif', 'gif', 'svg'].includes(ext)
    ) {
      const png = await prepareImagePngForVision(params.attachmentBuffer, fileName, params.signal).catch(
        () => null,
      );
      if (png) {
        parts.push({ inlineData: { mimeType: 'image/png', data: png.toString('base64') } });
        attachmentNote = `Attached image "${fileName}" (${params.attachmentBuffer.length} bytes) for visual inspection.`;
      }
    } else if (
      mime.startsWith('audio/') ||
      ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'].includes(ext)
    ) {
      const transcoded = await transcodeForAiAnalysis(params.attachmentBuffer, fileName, params.signal).catch(
        () => null,
      );
      if (transcoded) {
        const uploadMime = transcoded.mimeType === 'audio/mpeg' ? 'audio/mp3' : transcoded.mimeType;
        parts.push({ inlineData: { mimeType: uploadMime, data: transcoded.buffer.toString('base64') } });
        attachmentNote = `Attached audio "${fileName}" (${params.attachmentBuffer.length} bytes).`;
      }
    } else if (
      mime.startsWith('video/') ||
      ['mp4', 'mov', 'mkv', 'avi', 'webm'].includes(ext)
    ) {
      const info = await inspectVideoBuffer(params.attachmentBuffer, fileName).catch(() => null);
      attachmentNote = info
        ? `Attached video "${fileName}" (${params.attachmentBuffer.length} bytes): ${info.width}x${info.height}, ${info.durationSec}s, ${info.fps}fps, videoCodec=${info.videoCodec}, hasAudio=${info.hasAudio}.`
        : `Attached video "${fileName}" (${params.attachmentBuffer.length} bytes).`;
    } else {
      const rawText = params.attachmentBuffer.toString('utf-8').replace(/^\uFEFF/, '');
      attachmentNote = `Attached text/data file "${fileName}" (${params.attachmentBuffer.length} bytes):\n${rawText.slice(0, 22000)}`;
    }
  }

  const convoContext =
    params.messages && params.messages.length > 0
      ? params.messages
          .slice(-6)
          .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
          .join('\n')
      : '';

  const promptText = `You are the FLUXORA Smart File Assistant inside an all-in-one hybrid file conversion, compression, and AI enhancement workspace.

Rules:
- Be concise, accurate, and grounded strictly in FLUXORA's actual tool registry and runtime capabilities below.
- Max file upload is 50 MB; PDF OCR / Searchable PDF processes up to 12 pages per request; Browser mode handles lightweight operations <= 8 MB locally; Cloud handles FFmpeg/Sharp/ImageMagick/Ghostscript/Gemini.
- Never invent tool IDs. Only recommend toolId values that exist verbatim in the catalog below.
- Notice: Office conversions (DOCX/XLSX/PPTX) require LibreOffice soffice; generative object removal requires CLIPDROP_API_KEY; biometric voice cloning requires ELEVENLABS_API_KEY. Report these limitations honestly if asked.

FLUXORA Tool Catalog:
${toolCatalogSummary}

Recent Workspace History:
${historySummary}
${params.lastErrorMessage ? `\nMost Recent Processing Error:\n${params.lastErrorMessage}` : ''}

Attachment Context:
${attachmentNote}
${convoContext ? `\nPrior Conversation:\n${convoContext}` : ''}

User Question:
${cleanQuestion || 'Inspect this uploaded file, tell me what it contains, and recommend the best conversion or enhancement settings.'}`;

  parts.push({ text: promptText });

  const response = await withGeminiRetry(
    () =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              reply: { type: Type.STRING },
              suggestedSettings: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              recommendedTools: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    toolId: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['toolId', 'reason'],
                },
              },
            },
            required: ['reply', 'suggestedSettings', 'recommendedTools'],
          },
        },
      }),
    params.signal,
  );

  let reply = '';
  let suggestedSettings: string[] = [];
  let recommendedTools: AssistantToolSuggestion[] = [];

  try {
    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      reply?: string;
      suggestedSettings?: string[];
      recommendedTools?: Array<{ toolId?: string; reason?: string }>;
    };
    reply = (parsed.reply || '').trim();
    suggestedSettings = Array.isArray(parsed.suggestedSettings)
      ? parsed.suggestedSettings.map((s) => String(s).trim()).filter(Boolean).slice(0, 6)
      : [];
    if (Array.isArray(parsed.recommendedTools)) {
      const seen = new Set<string>();
      for (const item of parsed.recommendedTools) {
        const tid = String(item.toolId || '').trim();
        const tool = getToolById(tid);
        if (tool && !seen.has(tool.id)) {
          seen.add(tool.id);
          recommendedTools.push({
            toolId: tool.id,
            toolName: tool.name,
            category: tool.category,
            reason: String(item.reason || tool.shortDescription).trim(),
          });
        }
      }
    }
  } catch {
    reply = (response.text ?? '').trim();
  }

  if (!reply) {
    throw new Error('Smart File Assistant returned an empty reply.');
  }

  return {
    reply,
    suggestedSettings,
    recommendedTools: recommendedTools.slice(0, 4),
  };
}

