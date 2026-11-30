import React from 'react';
import { useWorkspace } from '../contexts/WorkspaceContext.tsx';

export function HelpSupportPage() {
  const { capabilities, runtimeLimits } = useWorkspace();

  const engineRows = [
    {
      name: 'documentEngine (PDF-Lib + PDF.js + Ghostscript · Hybrid)',
      available: (capabilities?.pdfLib ?? true) && (capabilities?.pdfJs ?? true),
      coverage:
        'PDF to PNG/JPG/WebP/TXT, PNG/JPG/TXT to PDF, merge, split, extract, rotate, reorder, and Ghostscript PDF compression',
    },
    {
      name: 'officeEngine (LibreOffice Headless Adapter)',
      available: capabilities?.libreoffice ?? false,
      coverage:
        'DOCX/XLSX/PPTX <-> PDF conversion adapter (requires external LibreOffice soffice worker when not installed on host)',
    },
    {
      name: 'imageEngine (Sharp / ImageMagick / Canvas · Hybrid Browser & Cloud)',
      available: capabilities?.sharp ?? true,
      coverage:
        'PNG, JPG, WebP, SVG, TIFF, AVIF conversion, physical-unit resizing (px/in/cm/mm), GIF frame extraction, sharpening, and EXIF inspection',
    },
    {
      name: 'HEIC / BMP Codec Adapter (ImageMagick Cloud)',
      available: capabilities?.imagemagick ?? false,
      coverage:
        'Decodes Apple HEIC/HEIF photos and Windows BMP bitmaps before handing clean pixels to Sharp',
    },
    {
      name: 'compressionEngine (Iterative Target-Size Solver)',
      available: capabilities?.compressionEngine ?? capabilities?.sharp ?? true,
      coverage: 'Binary-search KB/MB target compression, lossless/lossy encoding, aspect-preserved scaling',
    },
    {
      name: 'audioEngine (FFmpeg + FFprobe Cloud)',
      available: capabilities?.ffmpeg ?? false,
      coverage: 'MP3, WAV, M4A, AAC, FLAC, OGG conversions, trim, multi-track merge, interval/range split, tempo scaling, volume/EBU R128 loudness, and FFT noise reduction',
    },
    {
      name: 'videoEngine (FFmpeg Cloud + Browser Canvas WebM)',
      available: capabilities?.ffmpeg ?? false,
      coverage: 'MP4, MOV, MKV, AVI, WebM, GIF conversions, trim, multi-clip merge, resize/FPS/audio replace, libass subtitles, and 5 Audio-to-Video generators (waveform, visualizer, slideshow, animated, podcast)',
    },
    {
      name: 'aiEngine (Gemini 4 Hydrogen Vision + Document Intelligence + Assistant)',
      available: capabilities?.gemini ?? false,
      coverage:
        'OCR text extraction, Searchable PDFs (Ghostscript + PDF-Lib), Image-to-Text, Document Summarization, Translation, Table Extraction, Image review, and Smart File Assistant',
    },
    {
      name: 'aiEngine Media (Gemini 3.5 Transcribe + Gemini 3.8 TTS)',
      available: capabilities?.gemini ?? false,
      coverage:
        'Multilingual audio transcription, SRT/VTT subtitles, Text-to-Speech WAV/MP3 synthesis, dual-speaker dialogue, and Voice Design trait analysis',
    },
    {
      name: 'AI Photo & Background Engines (Sharp Lanczos3 + ImageMagick Alpha)',
      available: (capabilities?.sharp ?? true) && (capabilities?.imagemagick ?? false),
      coverage:
        '2x–4x Lanczos3 upscaling, old photo despeckle/contrast restoration, color/denoise/sharpen enhancement, and local studio backdrop alpha cutout',
    },
    {
      name: 'External Subject Cutout & Inpainting Adapters (Remove.bg / Clipdrop)',
      available: Boolean(capabilities?.removeBgApi || capabilities?.clipdropApi),
      coverage:
        'Optional neural subject segmentation (REMOVE_BG_API_KEY) and generative object removal (CLIPDROP_API_KEY); returns honest 501 status when keys are not provisioned',
    },
    {
      name: 'External Biometric Voice Cloning Adapter',
      available: capabilities?.voiceCloningProvider ?? false,
      coverage: 'Instant biometric voice cloning via external third-party speech API (requires ELEVENLABS_API_KEY; never simulated locally)',
    },
    {
      name: 'storageService & jobManager (Orchestration & Retention)',
      available: true,
      coverage: 'Ephemeral isolated cloud storage, real-time AbortSignal job cancellation, and automatic purge timers',
    },
    {
      name: 'JSZip & QRCode Utilities (Hybrid)',
      available: (capabilities?.jszip ?? true) && (capabilities?.qrcode ?? true),
      coverage: 'ZIP bundling & extraction, PNG/SVG QR generation, JSON/CSV/TSV/XML conversion',
    },
  ];

  return (
    <div className="max-w-4xl space-y-8">
      <div className="space-y-1">
        <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
          Help and Support
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          FLUXORA hybrid processing architecture, modular engine availability, security boundaries,
          and usage guidance.
        </p>
      </div>

      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
            Modular Service & Engine Availability
          </h3>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
          {engineRows.map((row) => (
            <div
              key={row.name}
              className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
            >
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">{row.name}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">{row.coverage}</p>
              </div>
              <span
                className={`text-xs font-mono font-medium whitespace-nowrap ${
                  row.available
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {row.available ? 'Active' : 'Unavailable / Key Not Set'}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 space-y-4">
        <h3 className="font-display font-semibold text-base text-slate-900 dark:text-white">
          Hybrid Architecture, Privacy & Governance
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
          <div className="space-y-1.5">
            <h4 className="font-semibold text-slate-900 dark:text-white">
              Hybrid Browser & Cloud Routing
            </h4>
            <p className="text-xs">
              Compatible lightweight operations (PNG/JPG/WebP conversion, resizing, basic PDF edits,
              ZIP, and structured data transforms) execute locally on your device without uploading
              files. Demanding FFmpeg, AI, AVIF/TIFF, or large-file jobs route cleanly to FLUXORA
              Cloud engines.
            </p>
          </div>
          <div className="space-y-1.5">
            <h4 className="font-semibold text-slate-900 dark:text-white">
              Server-Side File Isolation & Cancellation
            </h4>
            <p className="text-xs">
              Cloud uploads are validated by extension, size ({runtimeLimits.maxUploadSizeMb} MB
              max), and executable blocking. Temporary artifacts live in private storage with
              automatic purge timers, and cancelling an active job aborts uploads and terminates
              server compute.
            </p>
          </div>
          <div className="space-y-1.5">
            <h4 className="font-semibold text-slate-900 dark:text-white">
              Target Compression Honesty
            </h4>
            <p className="text-xs">
              FLUXORA runs a real iterative quality solver to match your requested KB/MB ceiling. If
              a target cannot be met without resizing or disabling lossless mode, the studio reports
              the exact floor rather than fabricating progress or results.
            </p>
          </div>
          <div className="space-y-1.5">
            <h4 className="font-semibold text-slate-900 dark:text-white">
              Voice Governance & Firestore Isolation
            </h4>
            <p className="text-xs">
              Custom voice replication workflows require explicit speaker authorization, and AI keys
              stay strictly server-side. Preferences, favorites, and history are isolated per
              authenticated user ID via Firestore Security Rules.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
