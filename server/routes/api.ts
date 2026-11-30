import express from 'express';
import multer from 'multer';
import fs from 'fs';
import {
  MAX_FILES_PER_REQUEST,
  MAX_UPLOAD_SIZE_BYTES,
  MAX_UPLOAD_SIZE_MB,
  isDangerousExtension,
} from '../config/security.ts';
import { getToolById } from '../../src/shared/toolRegistry.ts';
import {
  checkImageMagickAvailable,
  extractGifFrames,
  inspectImageMetadata,
  isClipdropConfigured,
  isRemoveBgConfigured,
  processImageBuffer,
  removeImageBackground,
  restoreOldPhotoBuffer,
  upscaleImageBuffer,
  type DimensionUnit,
  type ImagePresetId,
} from '../engines/imageEngine.ts';
import {
  checkGhostscriptAvailable,
  compressPdf,
  extractPdfPages,
  extractPdfText,
  imagesToPdf,
  mergePdfs,
  rasterizePdfToImages,
  reorderPdfPages,
  rotatePdf,
  splitPdf,
  textToPdf,
  type PdfCompressionPreset,
  type PdfPageSizePreset,
} from '../engines/documentEngine.ts';
import { convertWithOfficeEngine, detectOfficeCapability } from '../engines/officeEngine.ts';
import {
  inspectAudioBuffer,
  mergeAudioFiles,
  processAudioFile,
  splitAudioFile,
} from '../engines/audioEngine.ts';
import {
  burnSubtitlesIntoVideo,
  checkFfmpegAvailable,
  generateAudioToVideo,
  inspectVideoBuffer,
  mergeVideoFiles,
  processVideoFile,
  type VideoAspectRatio,
  type VideoResolutionTier,
  type WaveformVisualStyle,
} from '../engines/videoEngine.ts';
import {
  analyzeImageQualityWithGemini,
  analyzeVoiceSampleForDesign,
  askSmartFileAssistant,
  createSearchablePdfWithGemini,
  extractOcrTextWithGemini,
  extractTablesWithGemini,
  generateDualSpeakerSpeechWithGemini,
  generateSpeechWithGemini,
  isExternalCloningProviderConfigured,
  isGeminiConfigured,
  summarizeDocumentWithGemini,
  transcribeAudioWithGemini,
  translateDocumentWithGemini,
  type TtsVoiceName,
} from '../engines/aiEngine.ts';
import {
  convertStructuredData,
  createZipArchive,
  extractZipArchive,
  generateQrCodeArtifact,
} from '../engines/utilityEngine.ts';
import {
  cancelCloudJob,
  completeCloudJob,
  createCloudJob,
  failCloudJob,
  getCloudJobStatus,
  updateCloudJobProgress,
} from '../services/jobManager.ts';
import {
  buildBatchZipBuffer,
  deleteStoredArtifact,
  getStoredArtifact,
  type StoredArtifact,
} from '../services/storageService.ts';

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_SIZE_BYTES,
    files: MAX_FILES_PER_REQUEST,
  },
});

function toArtifactDto(artifact: StoredArtifact) {
  return {
    fileId: artifact.fileId,
    fileName: artifact.fileName,
    format: artifact.format,
    mimeType: artifact.mimeType,
    sizeBytes: artifact.sizeBytes,
    downloadUrl: `/api/files/${artifact.fileId}/download`,
    previewUrl: `/api/files/${artifact.fileId}/preview`,
    expiresAtMs: artifact.expiresAtMs,
    runtime: 'cloud' as const,
  };
}

router.get('/health', async (_req, res) => {
  const [ffmpegAvailable, ghostscriptAvailable, imagemagickAvailable, officeCap] = await Promise.all([
    checkFfmpegAvailable(),
    checkGhostscriptAvailable(),
    checkImageMagickAvailable(),
    detectOfficeCapability(),
  ]);
  res.json({
    status: 'ok',
    brand: 'FLUXORA',
    limits: {
      maxUploadSizeMb: MAX_UPLOAD_SIZE_MB,
      maxUploadSizeBytes: MAX_UPLOAD_SIZE_BYTES,
      maxFilesPerRequest: MAX_FILES_PER_REQUEST,
    },
    engines: {
      sharp: true,
      imagemagick: imagemagickAvailable,
      compressionEngine: true,
      pdfLib: true,
      pdfJs: true,
      ghostscript: ghostscriptAvailable,
      libreoffice: officeCap.libreoffice,
      jszip: true,
      qrcode: true,
      ffmpeg: ffmpegAvailable,
      gemini: isGeminiConfigured(),
      voiceCloningProvider: isExternalCloningProviderConfigured(),
      removeBgApi: isRemoveBgConfigured(),
      clipdropApi: isClipdropConfigured(),
    },
  });
});

router.post('/assistant/chat', upload.single('file'), async (req, res) => {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const file = req.file;
    if (file) {
      if (isDangerousExtension(file.originalname)) {
        res.status(400).json({ error: `Executable or script file blocked by security policy: ${file.originalname}` });
        return;
      }
      if (file.size === 0) {
        res.status(400).json({ error: `"${file.originalname}" is empty (0 bytes) and cannot be inspected.` });
        return;
      }
    }

    const question = String(req.body?.question || '');
    const lastErrorMessage =
      typeof req.body?.lastErrorMessage === 'string' ? req.body.lastErrorMessage : undefined;

    let messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    if (typeof req.body?.messagesJson === 'string' && req.body.messagesJson.trim()) {
      try {
        const parsed = JSON.parse(req.body.messagesJson);
        if (Array.isArray(parsed)) messages = parsed;
      } catch {
        // ignore invalid messages JSON
      }
    }

    let recentHistory: Array<{
      toolId: string;
      toolName: string;
      sourceFormat: string;
      outputFormat: string;
      status: string;
      errorMessage?: string;
    }> = [];
    if (typeof req.body?.recentHistoryJson === 'string' && req.body.recentHistoryJson.trim()) {
      try {
        const parsed = JSON.parse(req.body.recentHistoryJson);
        if (Array.isArray(parsed)) recentHistory = parsed;
      } catch {
        // ignore invalid history JSON
      }
    }

    const result = await askSmartFileAssistant({
      question,
      messages,
      attachmentBuffer: file?.buffer,
      attachmentName: file?.originalname,
      attachmentMimeType: file?.mimetype,
      lastErrorMessage,
      recentHistory,
      signal: controller.signal,
    });

    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Smart File Assistant request failed.';
    res.status(controller.signal.aborted ? 499 : 400).json({ error: msg });
  }
});

router.post('/audio/inspect', upload.single('file'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please provide an audio file to inspect.' });
      return;
    }
    const report = await inspectAudioBuffer(file.buffer, file.originalname);
    res.json({ report });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Audio inspection failed.' });
  }
});

router.post('/video/inspect', upload.single('file'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please provide a video file to inspect.' });
      return;
    }
    const report = await inspectVideoBuffer(file.buffer, file.originalname);
    res.json({ report });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Video inspection failed.' });
  }
});

router.post('/voice/validate-sample', upload.single('file'), async (req, res) => {
  try {
    const consentAttested = String(req.body?.consentAttested) === 'true';
    const speakerName = String(req.body?.speakerName || '').trim();
    if (!consentAttested) {
      res.status(403).json({
        error: 'Explicit voice ownership or written speaker authorization must be confirmed before validating a sample.',
      });
      return;
    }
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please upload or record a voice sample file.' });
      return;
    }
    if (file.size === 0) {
      res.status(400).json({ error: 'Uploaded voice sample is empty (0 bytes).' });
      return;
    }

    const metrics = await inspectAudioBuffer(file.buffer, file.originalname);
    const warnings: string[] = [];
    if (metrics.durationSec < 3) {
      warnings.push('Recording is under 3 seconds; 10–30 seconds of clean speech works best.');
    }
    if (metrics.sampleRate > 0 && metrics.sampleRate < 16000) {
      warnings.push(`Sample rate is low (${metrics.sampleRate} Hz); 24 kHz+ is recommended.`);
    }
    if (metrics.maxVolumeDb !== null && metrics.maxVolumeDb > -0.3) {
      warnings.push('Peak amplitude is close to 0 dBFS clipping; re-record slightly quieter for cleaner tone.');
    }
    if (metrics.meanVolumeDb !== null && metrics.meanVolumeDb < -42) {
      warnings.push(`Mean speech level is quiet (${metrics.meanVolumeDb} dB); normalize volume or move closer to the mic.`);
    }

    const designSuggestion = await analyzeVoiceSampleForDesign({
      inputBuffer: file.buffer,
      originalName: file.originalname,
    });

    res.json({
      validated: true,
      speakerLabel: speakerName || 'Authorized Speaker',
      metrics,
      warnings,
      designSuggestion,
      externalCloningAvailable: isExternalCloningProviderConfigured(),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Sample validation failed.' });
  }
});

router.get('/jobs/:jobId', (req, res) => {
  const status = getCloudJobStatus(req.params.jobId);
  if (!status) {
    res.status(404).json({ error: 'Job not found or already cleaned up.' });
    return;
  }
  res.json(status);
});

router.post('/jobs/:jobId/cancel', (req, res) => {
  const cancelled = cancelCloudJob(req.params.jobId);
  res.json({ cancelled });
});

const processUpload = upload.fields([
  { name: 'files', maxCount: MAX_FILES_PER_REQUEST },
  { name: 'background', maxCount: 1 },
  { name: 'replacementAudio', maxCount: 1 },
  { name: 'subtitleFile', maxCount: 1 },
  { name: 'slides', maxCount: 20 },
]);

router.post('/process/:toolId', processUpload, async (req, res) => {
  const startedAt = Date.now();
  const toolId = req.params.toolId;
  const tool = getToolById(toolId);

  const fileFields = (req.files && !Array.isArray(req.files)
    ? req.files
    : { files: (req.files as Express.Multer.File[]) || [] }) as Record<
    string,
    Express.Multer.File[] | undefined
  >;
  const uploadedFiles = fileFields.files || [];

  if (!tool) {
    res.status(404).json({ error: `Unknown tool identifier: ${toolId}` });
    return;
  }

  if (tool.integrationStatus !== 'integrated') {
    const officeTargetMap: Record<string, 'docx' | 'xlsx' | 'pptx' | 'pdf'> = {
      'pdf-to-word': 'docx',
      'pdf-to-excel': 'xlsx',
      'pdf-to-ppt': 'pptx',
      'word-to-pdf': 'pdf',
      'excel-to-pdf': 'pdf',
      'ppt-to-pdf': 'pdf',
    };
    const officeTarget = officeTargetMap[toolId];
    if (officeTarget) {
      const cap = await detectOfficeCapability();
      if (!cap.libreoffice) {
        res.status(501).json({
          error: `${tool.name} requires an external LibreOffice headless worker (soffice) or document conversion service, which is not installed in this runtime.`,
          plannedReason: tool.plannedReason,
        });
        return;
      }
      const uploadedOffice = uploadedFiles[0];
      if (!uploadedOffice) {
        res.status(400).json({ error: 'Please upload a document file.' });
        return;
      }
      try {
        const artifact = await convertWithOfficeEngine({
          toolId,
          inputBuffer: uploadedOffice.buffer,
          originalName: uploadedOffice.originalname,
          targetFormat: officeTarget,
        });
        res.json({
          jobId: `office_${Date.now()}`,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName: uploadedOffice.originalname,
          sourceFormat: uploadedOffice.originalname.split('.').pop()?.toLowerCase() || 'file',
          outputFormat: artifact.format,
          originalSizeBytes: uploadedOffice.size,
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
        });
        return;
      } catch (err) {
        res.status(501).json({
          error: err instanceof Error ? err.message : 'Office conversion failed.',
        });
        return;
      }
    }

    res.status(501).json({
      error: `${tool.name} is registered as an upcoming engine interface and is not yet integrated.`,
      plannedReason: tool.plannedReason,
    });
    return;
  }

  const allFieldFiles = Object.values(fileFields).flat().filter(Boolean) as Express.Multer.File[];
  for (const f of allFieldFiles) {
    if (isDangerousExtension(f.originalname)) {
      res.status(400).json({ error: `Executable or script file blocked by security policy: ${f.originalname}` });
      return;
    }
    if (f.size === 0) {
      res.status(400).json({ error: `"${f.originalname}" is empty (0 bytes) and cannot be processed.` });
      return;
    }
  }

  let options: Record<string, unknown> = {};
  if (typeof req.body?.options === 'string') {
    try {
      options = JSON.parse(req.body.options);
    } catch {
      res.status(400).json({ error: 'Invalid JSON in options payload.' });
      return;
    }
  } else if (req.body && typeof req.body === 'object') {
    options = req.body;
  }

  const requestedJobId = typeof options.jobId === 'string' ? options.jobId : undefined;
  const job = createCloudJob(toolId, requestedJobId);
  const { jobId, controller } = job;

  // Cancel processing automatically if client closes response stream before completion
  res.on('close', () => {
    if (!res.writableEnded) {
      cancelCloudJob(jobId);
    }
  });

  const retentionMinutes =
    typeof options.retentionMinutes === 'number' ? options.retentionMinutes : undefined;
  const outputFormat = String(options.outputFormat || tool.defaultOutputFormat).toLowerCase();

  try {
    const totalInputBytes = uploadedFiles.reduce((acc, f) => acc + f.size, 0);
    const primaryFile = uploadedFiles[0];
    const sourceFileName = primaryFile?.originalname || String(options.sourceLabel || tool.name);
    const sourceFormat =
      primaryFile?.originalname.split('.').pop()?.toLowerCase() || 'text';

    // 1. IMAGE & COMPRESSION & AI ENHANCEMENT
    if (
      [
        'image-convert',
        'image-compress',
        'image-resize',
        'image-heic-bmp',
        'gif-extract-frames',
        'ai-image-enhance',
        'metadata-inspect',
      ].includes(toolId)
    ) {
      if (uploadedFiles.length === 0) {
        failCloudJob(jobId, 'No image files uploaded.');
        res.status(400).json({ error: 'Please upload at least one image file.' });
        return;
      }

      if (toolId === 'gif-extract-frames') {
        const gifFmt = (outputFormat === 'jpg' || outputFormat === 'webp' ? outputFormat : 'png') as
          | 'png'
          | 'jpg'
          | 'webp';
        updateCloudJobProgress(jobId, 'Unpacking animated GIF frames via Sharp Engine', null);
        const extracted = await extractGifFrames({
          inputBuffer: primaryFile.buffer,
          originalFileName: primaryFile.originalname,
          outputFormat: gifFmt,
          quality: typeof options.quality === 'number' ? options.quality : 90,
          frameRange: typeof options.frameRange === 'string' ? options.frameRange : undefined,
          retentionMinutes,
          signal: controller.signal,
        });
        const totalOut = extracted.artifacts.reduce((acc, a) => acc + a.sizeBytes, 0);
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat: 'gif',
          outputFormat: gifFmt,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: totalOut,
          durationMs: Date.now() - startedAt,
          artifacts: extracted.artifacts.map(toArtifactDto),
          metadataReport: {
            totalFrames: extracted.totalFrames,
            extractedCount: extracted.extractedCount,
            width: extracted.width,
            height: extracted.height,
          },
        });
        return;
      }

      if (toolId === 'metadata-inspect') {
        updateCloudJobProgress(jobId, 'Inspecting EXIF & stripping metadata', null);
        const metaReport = await inspectImageMetadata(primaryFile.buffer, primaryFile.originalname);
        const stripped = await processImageBuffer({
          inputBuffer: primaryFile.buffer,
          originalFileName: primaryFile.originalname,
          options: {
            outputFormat: outputFormat as 'png' | 'jpg' | 'webp',
            quality: 92,
            stripMetadata: true,
            retentionMinutes,
            signal: controller.signal,
          },
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: stripped.artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(stripped.artifact)],
          metadataReport: metaReport,
        });
        return;
      }

      const artifacts = [];
      let lastReport;
      let totalOutputBytes = 0;

      const targetSizeVal = Number(options.targetSizeValue || 0);
      const targetSizeUnit = options.targetSizeUnit === 'MB' ? 'MB' : 'KB';
      const targetSizeBytes =
        options.compressionEnabled && targetSizeVal > 0
          ? Math.round(targetSizeVal * (targetSizeUnit === 'MB' ? 1024 * 1024 : 1024))
          : undefined;

      const dimensionUnit = (['px', 'in', 'cm', 'mm'].includes(String(options.dimensionUnit))
        ? String(options.dimensionUnit)
        : 'px') as DimensionUnit;

      const allowedPresets = [
        'original',
        '4k',
        '1080p',
        '720p',
        '480p',
        'square-1080',
        'story-1080',
        'og-1200',
      ];
      const resolutionPreset = (allowedPresets.includes(String(options.resolutionPreset))
        ? String(options.resolutionPreset)
        : 'original') as ImagePresetId;

      for (let i = 0; i < uploadedFiles.length; i++) {
        const file = uploadedFiles[i];
        updateCloudJobProgress(
          jobId,
          `Processing image ${i + 1} of ${uploadedFiles.length}`,
          Math.round((i / uploadedFiles.length) * 100),
        );
        const result = await processImageBuffer({
          inputBuffer: file.buffer,
          originalFileName: file.originalname,
          isEnhancement: toolId === 'ai-image-enhance',
          options: {
            outputFormat: outputFormat as 'png' | 'jpg' | 'webp' | 'avif' | 'tiff',
            quality: typeof options.quality === 'number' ? options.quality : 85,
            width: options.width ? Number(options.width) : undefined,
            height: options.height ? Number(options.height) : undefined,
            dimensionUnit,
            dpi: options.dpi ? Number(options.dpi) : undefined,
            preserveAspectRatio: options.preserveAspectRatio !== false,
            lossless: Boolean(options.lossless),
            targetSizeBytes,
            resolutionPreset,
            enhanceMode: (options.enhanceMode as 'balanced' | 'sharpen' | 'denoise' | 'color' | 'vivid') || 'balanced',
            retentionMinutes,
            signal: controller.signal,
          },
        });
        artifacts.push(toArtifactDto(result.artifact));
        totalOutputBytes += result.artifact.sizeBytes;
        lastReport = result.compressionReport;
      }

      let aiInspection = '';
      if (toolId === 'ai-image-enhance' && options.includeAiInspection && !controller.signal.aborted) {
        updateCloudJobProgress(jobId, 'Running Gemini Vision inspection', null);
        aiInspection = await analyzeImageQualityWithGemini({
          inputBuffer: primaryFile.buffer,
          mimeType: primaryFile.mimetype || 'image/jpeg',
        });
      }

      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName:
          uploadedFiles.length > 1 ? `${uploadedFiles.length} images (${sourceFileName})` : sourceFileName,
        sourceFormat,
        outputFormat,
        originalSizeBytes: totalInputBytes,
        outputSizeBytes: totalOutputBytes,
        durationMs: Date.now() - startedAt,
        artifacts,
        compressionReport: lastReport,
        textOutput: aiInspection || undefined,
      });
      return;
    }

    // 1b. AI IMAGE INTELLIGENCE (UPSCALE, PHOTO RESTORATION, BACKGROUND REMOVAL)
    if (['ai-image-upscale', 'ai-photo-restore', 'image-bg-remove'].includes(toolId)) {
      if (!primaryFile) {
        failCloudJob(jobId, 'No image file uploaded.');
        res.status(400).json({ error: 'Please upload an image file.' });
        return;
      }

      if (toolId === 'ai-image-upscale') {
        const scale = Number(options.scaleFactor) === 4 ? 4 : Number(options.scaleFactor) === 3 ? 3 : 2;
        const outFmt = (outputFormat === 'jpg' || outputFormat === 'webp' ? outputFormat : 'png') as
          | 'png'
          | 'jpg'
          | 'webp';
        updateCloudJobProgress(jobId, `Upscaling image ${scale}x via Lanczos3 + Deconvolution`, 25);
        const upscaled = await upscaleImageBuffer({
          inputBuffer: primaryFile.buffer,
          originalFileName: primaryFile.originalname,
          scaleFactor: scale,
          outputFormat: outFmt,
          quality: typeof options.quality === 'number' ? options.quality : 92,
          sharpenStrength:
            options.sharpenStrength === 'strong' || options.sharpenStrength === 'subtle'
              ? options.sharpenStrength
              : 'crisp',
          denoise: options.denoise !== false,
          retentionMinutes,
          signal: controller.signal,
        });

        let aiInspection = '';
        if (options.includeAiInspection && !controller.signal.aborted) {
          updateCloudJobProgress(jobId, 'Running Gemini Vision quality review', 80);
          aiInspection = await analyzeImageQualityWithGemini({
            inputBuffer: primaryFile.buffer,
            mimeType: primaryFile.mimetype || 'image/png',
          });
        }

        const ratioPercent =
          primaryFile.size > 0
            ? Number((((primaryFile.size - upscaled.artifact.sizeBytes) / primaryFile.size) * 100).toFixed(1))
            : 0;
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: upscaled.artifact.format,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: upscaled.artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(upscaled.artifact)],
          compressionReport: {
            targetAchieved: true,
            originalDimensions: upscaled.originalDimensions,
            outputDimensions: upscaled.outputDimensions,
            ratioPercent,
            note: `Upscaled ${scale}x from ${upscaled.originalDimensions.width}x${upscaled.originalDimensions.height} to ${upscaled.outputDimensions.width}x${upscaled.outputDimensions.height} via Sharp Lanczos3 + deconvolution sharpening.`,
          },
          textOutput: aiInspection || undefined,
        });
        return;
      }

      if (toolId === 'ai-photo-restore') {
        const outFmt = (outputFormat === 'jpg' || outputFormat === 'webp' ? outputFormat : 'png') as
          | 'png'
          | 'jpg'
          | 'webp';
        updateCloudJobProgress(jobId, 'Despeckling & restoring archival contrast', 30);
        const restored = await restoreOldPhotoBuffer({
          inputBuffer: primaryFile.buffer,
          originalFileName: primaryFile.originalname,
          outputFormat: outFmt,
          quality: typeof options.quality === 'number' ? options.quality : 92,
          reduceSpeckle: options.reduceSpeckle !== false,
          fixFade: options.fixFade !== false,
          neutralizeSepia: options.neutralizeSepia !== false,
          sharpenDetail: options.sharpenDetail !== false,
          retentionMinutes,
          signal: controller.signal,
        });

        let aiInspection = '';
        if (options.includeAiInspection && !controller.signal.aborted) {
          updateCloudJobProgress(jobId, 'Running Gemini Vision restoration review', 80);
          aiInspection = await analyzeImageQualityWithGemini({
            inputBuffer: primaryFile.buffer,
            mimeType: primaryFile.mimetype || 'image/png',
          });
        }

        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: restored.artifact.format,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: restored.artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(restored.artifact)],
          compressionReport: {
            targetAchieved: true,
            originalDimensions: restored.originalDimensions,
            outputDimensions: restored.outputDimensions,
            ratioPercent: 0,
            note: 'Applied ImageMagick despeckle, faded contrast normalization, sepia tint correction, and edge recovery.',
          },
          textOutput: aiInspection || undefined,
        });
        return;
      }

      if (toolId === 'image-bg-remove') {
        const outFmt = outputFormat === 'webp' ? 'webp' : 'png';
        const mode = options.bgMode === 'removebg-api' ? 'removebg-api' : 'backdrop-cutout';
        updateCloudJobProgress(
          jobId,
          mode === 'removebg-api'
            ? 'Segmenting subject via Remove.bg API'
            : 'Removing uniform backdrop via ImageMagick Alpha Floodfill',
          35,
        );
        const cutout = await removeImageBackground({
          inputBuffer: primaryFile.buffer,
          originalFileName: primaryFile.originalname,
          outputFormat: outFmt,
          mode,
          fuzzPercent: typeof options.fuzzPercent === 'number' ? options.fuzzPercent : 14,
          retentionMinutes,
          signal: controller.signal,
        });

        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: cutout.artifact.format,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: cutout.artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(cutout.artifact)],
          compressionReport: {
            targetAchieved: true,
            originalDimensions: cutout.originalDimensions,
            outputDimensions: cutout.outputDimensions,
            ratioPercent: 0,
            note:
              cutout.modeUsed === 'removebg-api'
                ? 'Foreground segmented cleanly via Remove.bg neural cutout API with alpha channel.'
                : 'Uniform studio backdrop removed from outer edges via ImageMagick alpha floodfill.',
          },
          metadataReport: { modeUsed: cutout.modeUsed },
        });
        return;
      }
    }

    // 2. DOCUMENT ENGINE
    if (
      [
        'pdf-to-png',
        'pdf-to-jpg',
        'pdf-to-webp',
        'pdf-to-txt',
        'png-to-pdf',
        'jpg-to-pdf',
        'images-to-pdf',
        'txt-to-pdf',
        'pdf-merge',
        'pdf-split',
        'pdf-extract',
        'pdf-rotate',
        'pdf-compress',
        'pdf-reorder',
      ].includes(toolId)
    ) {
      if (toolId === 'txt-to-pdf') {
        const textPayload = typeof options.text === 'string' ? options.text : undefined;
        if (!primaryFile && !textPayload?.trim()) {
          failCloudJob(jobId, 'No text file or text input provided.');
          res.status(400).json({ error: 'Upload a .txt file or enter text to convert to PDF.' });
          return;
        }
        updateCloudJobProgress(jobId, 'Formatting text into paginated PDF', null);
        const pageSize = options.pageSize === 'letter' ? 'letter' : 'a4';
        const artifact = await textToPdf({
          buffer: primaryFile?.buffer,
          originalName: primaryFile?.originalname,
          text: textPayload,
          pageSize,
          fontSize: options.fontSize ? Number(options.fontSize) : 11,
          retentionMinutes,
          signal: controller.signal,
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName: primaryFile?.originalname || `Text (${textPayload?.trim().length || 0} chars)`,
          sourceFormat: 'txt',
          outputFormat: 'pdf',
          originalSizeBytes: primaryFile?.size || Buffer.byteLength(textPayload || '', 'utf-8'),
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
        });
        return;
      }

      if (uploadedFiles.length === 0) {
        failCloudJob(jobId, 'No document files uploaded.');
        res.status(400).json({ error: 'Please upload file(s) to process.' });
        return;
      }

      if (toolId === 'pdf-to-png' || toolId === 'pdf-to-jpg' || toolId === 'pdf-to-webp') {
        const fmt = toolId === 'pdf-to-jpg' ? 'jpg' : toolId === 'pdf-to-webp' ? 'webp' : 'png';
        updateCloudJobProgress(jobId, `Rendering PDF pages to ${fmt.toUpperCase()} via Ghostscript`, null);
        const rendered = await rasterizePdfToImages({
          buffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          format: fmt,
          dpi: options.dpi ? Number(options.dpi) : 150,
          quality: options.quality ? Number(options.quality) : 88,
          pageRange: typeof options.pageRange === 'string' ? options.pageRange : undefined,
          retentionMinutes,
          signal: controller.signal,
        });
        const totalOut = rendered.reduce((sum, a) => sum + a.sizeBytes, 0);
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: fmt,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: totalOut,
          durationMs: Date.now() - startedAt,
          artifacts: rendered.map(toArtifactDto),
        });
        return;
      }

      if (toolId === 'pdf-to-txt') {
        updateCloudJobProgress(jobId, 'Extracting text layer via PDF.js', null);
        const { artifact, transcriptText } = await extractPdfText({
          buffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          pageRange: typeof options.pageRange === 'string' ? options.pageRange : undefined,
          retentionMinutes,
          signal: controller.signal,
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: 'txt',
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
          textOutput: transcriptText,
        });
        return;
      }

      if (toolId === 'pdf-compress') {
        const preset = (['screen', 'ebook', 'printer', 'prepress', 'structural'].includes(
          String(options.pdfPreset),
        )
          ? String(options.pdfPreset)
          : 'ebook') as PdfCompressionPreset;
        updateCloudJobProgress(jobId, `Compressing PDF (${preset} preset)`, null);
        const { artifact, note } = await compressPdf({
          buffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          preset,
          retentionMinutes,
          signal: controller.signal,
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: 'pdf',
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
          compressionReport: {
            targetAchieved: artifact.sizeBytes <= primaryFile.size,
            ratioPercent:
              primaryFile.size > 0
                ? Number((((primaryFile.size - artifact.sizeBytes) / primaryFile.size) * 100).toFixed(1))
                : 0,
            note,
          },
        });
        return;
      }

      updateCloudJobProgress(jobId, `Running ${tool.name} on Cloud Document Engine`, null);
      let artifact: StoredArtifact;
      if (toolId === 'pdf-merge') {
        artifact = await mergePdfs(
          uploadedFiles.map((f) => ({ buffer: f.buffer, originalName: f.originalname })),
          retentionMinutes,
          controller.signal,
        );
      } else if (toolId === 'pdf-split') {
        artifact = await splitPdf({
          buffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          pageRange: typeof options.pageRange === 'string' ? options.pageRange : undefined,
          outputFormat: outputFormat === 'pdf' ? 'pdf' : 'zip',
          retentionMinutes,
          signal: controller.signal,
        });
      } else if (toolId === 'pdf-extract') {
        artifact = await extractPdfPages({
          buffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          pageRange: typeof options.pageRange === 'string' ? options.pageRange : undefined,
          retentionMinutes,
          signal: controller.signal,
        });
      } else if (toolId === 'pdf-reorder') {
        artifact = await reorderPdfPages({
          buffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          pageOrder: Array.isArray(options.pageOrder)
            ? (options.pageOrder as number[])
            : typeof options.pageOrder === 'string'
              ? options.pageOrder
              : typeof options.pageRange === 'string'
                ? options.pageRange
                : undefined,
          retentionMinutes,
          signal: controller.signal,
        });
      } else if (toolId === 'pdf-rotate') {
        const angle = Number(options.angle) === 180 ? 180 : Number(options.angle) === 270 ? 270 : 90;
        artifact = await rotatePdf({
          buffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          angle,
          pageRange: typeof options.pageRange === 'string' ? options.pageRange : undefined,
          retentionMinutes,
          signal: controller.signal,
        });
      } else {
        const pageSize = (['original', 'a4', 'letter'].includes(String(options.pageSize))
          ? String(options.pageSize)
          : 'original') as PdfPageSizePreset;
        artifact = await imagesToPdf(
          uploadedFiles.map((f) => ({ buffer: f.buffer, originalName: f.originalname })),
          retentionMinutes,
          pageSize,
          controller.signal,
        );
      }

      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName:
          uploadedFiles.length > 1 ? `${uploadedFiles.length} files (${sourceFileName})` : sourceFileName,
        sourceFormat,
        outputFormat: artifact.format,
        originalSizeBytes: totalInputBytes,
        outputSizeBytes: artifact.sizeBytes,
        durationMs: Date.now() - startedAt,
        artifacts: [toArtifactDto(artifact)],
      });
      return;
    }

    // 3. AUDIO ENGINE
    if (
      [
        'audio-convert',
        'audio-compress',
        'audio-trim',
        'audio-merge',
        'audio-split',
        'audio-speed',
        'audio-volume',
        'audio-noise-reduce',
      ].includes(toolId)
    ) {
      if (uploadedFiles.length === 0) {
        failCloudJob(jobId, 'No audio file uploaded.');
        res.status(400).json({ error: 'Please upload an audio file.' });
        return;
      }

      if (toolId === 'audio-merge') {
        if (uploadedFiles.length < 2) {
          failCloudJob(jobId, 'Audio Merge requires at least 2 tracks.');
          res.status(400).json({ error: 'Please upload at least 2 audio files to merge.' });
          return;
        }
        updateCloudJobProgress(jobId, 'Resampling & merging audio tracks via FFmpeg', null);
        const merged = await mergeAudioFiles({
          inputs: uploadedFiles.map((f) => ({ buffer: f.buffer, originalName: f.originalname })),
          outputFormat,
          bitrate: typeof options.bitrate === 'string' ? options.bitrate : '192k',
          normalizeLoudness: Boolean(options.normalizeLoudness),
          retentionMinutes,
          signal: controller.signal,
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName: `${uploadedFiles.length} tracks (${sourceFileName})`,
          sourceFormat,
          outputFormat: merged.format,
          originalSizeBytes: totalInputBytes,
          outputSizeBytes: merged.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(merged)],
        });
        return;
      }

      if (toolId === 'audio-split') {
        updateCloudJobProgress(jobId, 'Splitting audio track into segments via FFmpeg', null);
        const splitMode = options.splitMode === 'ranges' ? 'ranges' : 'interval';
        const { artifacts: splitArtifacts, totalDurationSec } = await splitAudioFile({
          inputBuffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          outputFormat,
          mode: splitMode,
          chunkSeconds: options.chunkSeconds ? Number(options.chunkSeconds) : 15,
          rangesSpec: typeof options.rangesSpec === 'string' ? options.rangesSpec : undefined,
          bitrate: typeof options.bitrate === 'string' ? options.bitrate : '192k',
          retentionMinutes,
          signal: controller.signal,
        });
        const totalOut = splitArtifacts.reduce((acc, a) => acc + a.sizeBytes, 0);
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: totalOut,
          durationMs: Date.now() - startedAt,
          artifacts: splitArtifacts.map(toArtifactDto),
          metadataReport: {
            totalDurationSec,
            segmentCount: splitArtifacts.length,
          },
        });
        return;
      }

      updateCloudJobProgress(jobId, `Processing audio via FFmpeg Audio Engine`, null);
      const artifact = await processAudioFile({
        toolId,
        inputBuffer: primaryFile.buffer,
        originalName: primaryFile.originalname,
        outputFormat,
        bitrate: typeof options.bitrate === 'string' ? options.bitrate : undefined,
        startTime: typeof options.startTime === 'string' ? options.startTime : undefined,
        durationSec: typeof options.durationSec === 'string' ? options.durationSec : undefined,
        speed: typeof options.speed === 'number' ? options.speed : undefined,
        volumeDb: typeof options.volumeDb === 'number' ? options.volumeDb : undefined,
        normalizeLoudness: Boolean(options.normalizeLoudness),
        noiseFloorDb: typeof options.noiseFloorDb === 'number' ? options.noiseFloorDb : undefined,
        highpassHz: typeof options.highpassHz === 'number' ? options.highpassHz : undefined,
        mono: Boolean(options.mono),
        retentionMinutes,
        signal: controller.signal,
      });

      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName,
        sourceFormat,
        outputFormat: artifact.format,
        originalSizeBytes: primaryFile.size,
        outputSizeBytes: artifact.sizeBytes,
        durationMs: Date.now() - startedAt,
        artifacts: [toArtifactDto(artifact)],
      });
      return;
    }

    // 4. VIDEO & AUDIO-TO-VIDEO ENGINE
    if (
      [
        'video-to-mp3',
        'video-convert',
        'video-compress',
        'video-trim',
        'video-merge',
        'video-edit',
        'video-to-gif',
        'video-subtitles',
        'audio-video-waveform',
        'audio-video-visualizer',
        'audio-video-slideshow',
        'audio-video-animated',
        'audio-video-podcast',
      ].includes(toolId)
    ) {
      if (toolId === 'video-merge') {
        if (uploadedFiles.length < 2) {
          failCloudJob(jobId, 'Video Merge requires at least 2 clips.');
          res.status(400).json({ error: 'Please upload at least 2 video files to merge.' });
          return;
        }
        updateCloudJobProgress(jobId, 'Normalizing & merging videos via FFmpeg', 5);
        const merged = await mergeVideoFiles({
          inputs: uploadedFiles.map((f) => ({ buffer: f.buffer, originalName: f.originalname })),
          outputFormat,
          resolution: (['480p', '720p', '1080p'].includes(String(options.resolution))
            ? String(options.resolution)
            : undefined) as VideoResolutionTier | undefined,
          fps: options.fps ? Number(options.fps) : undefined,
          crf: typeof options.crf === 'number' ? options.crf : undefined,
          retentionMinutes,
          signal: controller.signal,
          onProgress: (pct) => updateCloudJobProgress(jobId, `Merging video streams (${pct}%)`, pct),
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName: `${uploadedFiles.length} clips (${sourceFileName})`,
          sourceFormat,
          outputFormat: merged.format,
          originalSizeBytes: totalInputBytes,
          outputSizeBytes: merged.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(merged)],
        });
        return;
      }

      if (toolId === 'video-subtitles') {
        if (!primaryFile) {
          failCloudJob(jobId, 'No video file uploaded.');
          res.status(400).json({ error: 'Please upload a video file.' });
          return;
        }
        const subFile = fileFields.subtitleFile?.[0];
        updateCloudJobProgress(jobId, 'Preparing captions & burning subtitles onto frames', 10);
        const { artifact, generatedSrt } = await burnSubtitlesIntoVideo({
          inputBuffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          outputFormat,
          subtitleBuffer: subFile?.buffer,
          subtitleName: subFile?.originalname,
          subtitleText: typeof options.subtitleText === 'string' ? options.subtitleText : undefined,
          autoGenerateCaptions: Boolean(options.autoGenerateCaptions),
          language: typeof options.language === 'string' ? options.language : undefined,
          fontSize: options.fontSize ? Number(options.fontSize) : undefined,
          retentionMinutes,
          signal: controller.signal,
          onProgress: (pct) => updateCloudJobProgress(jobId, `Rendering subtitled frames (${pct}%)`, pct),
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: artifact.format,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
          textOutput: generatedSrt,
        });
        return;
      }

      if (toolId.startsWith('audio-video-')) {
        if (!primaryFile) {
          failCloudJob(jobId, 'No audio file uploaded.');
          res.status(400).json({ error: 'Please upload an audio track for Audio-to-Video.' });
          return;
        }
        const bgFile = fileFields.background?.[0];
        const slideFiles = fileFields.slides || [];
        const subFile = fileFields.subtitleFile?.[0];
        const captionFromFile = subFile ? subFile.buffer.toString('utf8') : undefined;
        const aspect = (['16:9', '9:16', '1:1'].includes(String(options.aspectRatio))
          ? String(options.aspectRatio)
          : '16:9') as VideoAspectRatio;
        const resolution = (['480p', '720p', '1080p'].includes(String(options.resolution))
          ? String(options.resolution)
          : '720p') as VideoResolutionTier;
        const waveformStyle = (['line', 'p2p', 'cline', 'bars', 'spectrum', 'vectorscope'].includes(
          String(options.waveformStyle),
        )
          ? String(options.waveformStyle)
          : 'cline') as WaveformVisualStyle;

        updateCloudJobProgress(jobId, `Rendering ${aspect} ${resolution} Audio-to-Video`, 5);
        const { artifact, generatedSrt } = await generateAudioToVideo({
          toolId: toolId as
            | 'audio-video-waveform'
            | 'audio-video-visualizer'
            | 'audio-video-slideshow'
            | 'audio-video-animated'
            | 'audio-video-podcast',
          audioBuffer: primaryFile.buffer,
          audioName: primaryFile.originalname,
          outputFormat,
          aspectRatio: aspect,
          resolution,
          waveformStyle,
          accentColor: typeof options.accentColor === 'string' ? options.accentColor : undefined,
          backgroundColor: typeof options.backgroundColor === 'string' ? options.backgroundColor : undefined,
          titleText: typeof options.titleText === 'string' ? options.titleText : undefined,
          subtitleText: typeof options.subtitleText === 'string' ? options.subtitleText : undefined,
          backgroundImageBuffer: bgFile?.buffer,
          slideshowImageBuffers: slideFiles.map((f) => f.buffer),
          captionText:
            captionFromFile || (typeof options.captionText === 'string' ? options.captionText : undefined),
          autoGenerateCaptions: Boolean(options.autoGenerateCaptions),
          language: typeof options.language === 'string' ? options.language : undefined,
          retentionMinutes,
          signal: controller.signal,
          onProgress: (pct) => updateCloudJobProgress(jobId, `Encoding video frames (${pct}%)`, pct),
        });

        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: artifact.format,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
          textOutput: generatedSrt,
        });
        return;
      }

      if (!primaryFile) {
        failCloudJob(jobId, 'No video file uploaded.');
        res.status(400).json({ error: 'Please upload a video file.' });
        return;
      }
      const repAudio = fileFields.replacementAudio?.[0];
      updateCloudJobProgress(jobId, `Processing video stream via FFmpeg Video Engine`, 5);
      const artifact = await processVideoFile({
        toolId,
        inputBuffer: primaryFile.buffer,
        originalName: primaryFile.originalname,
        outputFormat,
        bitrate: typeof options.bitrate === 'string' ? options.bitrate : undefined,
        crf: typeof options.crf === 'number' ? options.crf : undefined,
        startTime: typeof options.startTime === 'string' ? options.startTime : undefined,
        durationSec: typeof options.durationSec === 'string' ? options.durationSec : undefined,
        maxHeight: options.maxHeight ? Number(options.maxHeight) : undefined,
        targetWidth: options.targetWidth ? Number(options.targetWidth) : undefined,
        targetHeight: options.targetHeight ? Number(options.targetHeight) : undefined,
        fps: options.fps ? Number(options.fps) : undefined,
        audioMode:
          options.audioMode === 'remove' || options.audioMode === 'replace'
            ? options.audioMode
            : 'keep',
        replacementAudioBuffer: repAudio?.buffer,
        replacementAudioName: repAudio?.originalname,
        retentionMinutes,
        signal: controller.signal,
        onProgress: (pct) => updateCloudJobProgress(jobId, `Encoding media (${pct}%)`, pct),
      });

      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName,
        sourceFormat,
        outputFormat: artifact.format,
        originalSizeBytes: primaryFile.size,
        outputSizeBytes: artifact.sizeBytes,
        durationMs: Date.now() - startedAt,
        artifacts: [toArtifactDto(artifact)],
      });
      return;
    }

    // 5. AI ENGINE (TRANSCRIPTION & SUBTITLES)
    if (toolId === 'audio-transcribe' || toolId === 'audio-subtitles') {
      if (!primaryFile) {
        failCloudJob(jobId, 'No audio file uploaded.');
        res.status(400).json({ error: 'Please upload an audio file for transcription.' });
        return;
      }
      updateCloudJobProgress(jobId, 'Transcribing speech with Gemini 3.5 Transcribe', null);
      const fmt = (outputFormat === 'srt' || outputFormat === 'vtt' ? outputFormat : 'txt') as
        | 'txt'
        | 'srt'
        | 'vtt';
      const { artifact, transcriptText } = await transcribeAudioWithGemini({
        inputBuffer: primaryFile.buffer,
        mimeType: primaryFile.mimetype || 'audio/mp3',
        originalName: primaryFile.originalname,
        outputFormat: fmt,
        language: typeof options.language === 'string' ? options.language : undefined,
        translateToEnglish: Boolean(options.translateToEnglish),
        retentionMinutes,
        signal: controller.signal,
      });

      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName,
        sourceFormat,
        outputFormat: artifact.format,
        originalSizeBytes: primaryFile.size,
        outputSizeBytes: artifact.sizeBytes,
        durationMs: Date.now() - startedAt,
        artifacts: [toArtifactDto(artifact)],
        textOutput: transcriptText,
      });
      return;
    }

    // 6. AI ENGINE (TEXT-TO-SPEECH, MULTILINGUAL, DIALOGUE, AUTHORIZED CUSTOM VOICE)
    if (['ai-voice-tts', 'ai-voice-multilingual', 'ai-voice-design', 'ai-voice-custom'].includes(toolId)) {
      const allowedVoices: TtsVoiceName[] = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];
      const pickVoice = (v: unknown, fallback: TtsVoiceName = 'Kore'): TtsVoiceName =>
        allowedVoices.includes(v as TtsVoiceName) ? (v as TtsVoiceName) : fallback;
      const outFmt = outputFormat === 'mp3' ? 'mp3' : 'wav';

      if (toolId === 'ai-voice-design') {
        updateCloudJobProgress(jobId, 'Directing dual-speaker dialogue with Gemini 3.8 Flash TTS', null);
        const dialogueLines = Array.isArray(options.dialogueLines)
          ? (options.dialogueLines as Array<{ speaker: 'A' | 'B'; text: string }>)
          : [];
        const { artifact } = await generateDualSpeakerSpeechWithGemini({
          speakerAName: String(options.speakerAName || 'Alex'),
          speakerAVoice: pickVoice(options.speakerAVoice, 'Puck'),
          speakerAStyle: typeof options.speakerAStyle === 'string' ? options.speakerAStyle : undefined,
          speakerBName: String(options.speakerBName || 'Sam'),
          speakerBVoice: pickVoice(options.speakerBVoice, 'Kore'),
          speakerBStyle: typeof options.speakerBStyle === 'string' ? options.speakerBStyle : undefined,
          dialogueLines,
          outputFormat: outFmt,
          retentionMinutes,
          signal: controller.signal,
        });
        const totalChars = dialogueLines.reduce((acc, l) => acc + (l.text?.length || 0), 0);
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName: `Dialogue (${dialogueLines.length} lines)`,
          sourceFormat: 'script',
          outputFormat: artifact.format,
          originalSizeBytes: totalChars,
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
        });
        return;
      }

      if (toolId === 'ai-voice-custom') {
        const consentAttested = Boolean(options.consentAttested);
        if (!consentAttested) {
          failCloudJob(jobId, 'Voice ownership / authorization confirmation is required.');
          res.status(403).json({
            error: 'You must explicitly confirm voice ownership or written speaker permission before generating custom voice audio.',
          });
          return;
        }
        if (!primaryFile) {
          failCloudJob(jobId, 'Voice sample recording is required.');
          res.status(400).json({ error: 'Upload or record a voice sample first.' });
          return;
        }

        const provider = options.provider === 'external-cloning' ? 'external-cloning' : 'gemini-voice-design';
        if (provider === 'external-cloning') {
          if (!isExternalCloningProviderConfigured()) {
            failCloudJob(jobId, 'External voice cloning provider credentials missing.');
            res.status(501).json({
              error:
                'External biometric voice cloning requires third-party credentials (e.g. ELEVENLABS_API_KEY) configured on the server. FLUXORA never simulates voice cloning—switch provider to "Gemini 3.8 Voice Design" to synthesize using an authorized vocal persona brief instead.',
            });
            return;
          }
        }

        // Validate recording stream cleanly before generation
        await inspectAudioBuffer(primaryFile.buffer, primaryFile.originalname);
      }

      updateCloudJobProgress(jobId, 'Synthesizing studio audio with Gemini 3.8 TTS', null);
      const text = String(options.text || '');
      const voiceName = pickVoice(options.voiceName, 'Kore');

      const { artifact } = await generateSpeechWithGemini({
        text,
        voiceName,
        style: typeof options.style === 'string' ? options.style : undefined,
        language: typeof options.language === 'string' ? options.language : undefined,
        useVoiceDesignModel: toolId === 'ai-voice-custom',
        outputFormat: outFmt,
        retentionMinutes,
        signal: controller.signal,
      });

      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName: `Script (${text.trim().length} chars)`,
        sourceFormat: 'text',
        outputFormat: artifact.format,
        originalSizeBytes: Buffer.byteLength(text, 'utf-8'),
        outputSizeBytes: artifact.sizeBytes,
        durationMs: Date.now() - startedAt,
        artifacts: [toArtifactDto(artifact)],
      });
      return;
    }

    // 6b. AI DOCUMENT INTELLIGENCE (OCR, SEARCHABLE PDF, IMAGE TO TEXT, SUMMARIZE, TRANSLATE, TABLES)
    if (
      [
        'ai-doc-ocr',
        'ai-image-to-text',
        'ai-pdf-searchable',
        'ai-doc-summarize',
        'ai-doc-translate',
        'ai-doc-tables',
      ].includes(toolId)
    ) {
      if (toolId === 'ai-doc-ocr' || toolId === 'ai-image-to-text') {
        if (!primaryFile) {
          failCloudJob(jobId, 'No document or image uploaded.');
          res.status(400).json({ error: 'Please upload a PDF or image file.' });
          return;
        }
        const fmt = outputFormat === 'md' ? 'md' : 'txt';
        updateCloudJobProgress(jobId, 'Reading visual text via Gemini Vision OCR', 30);
        const { artifact, extractedText, pageCount } = await extractOcrTextWithGemini({
          inputBuffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          mode: toolId === 'ai-image-to-text' ? 'image-to-text' : 'ocr',
          languageHint: typeof options.languageHint === 'string' ? options.languageHint : undefined,
          outputFormat: fmt,
          retentionMinutes,
          signal: controller.signal,
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: artifact.format,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
          textOutput: extractedText,
          metadataReport: { pageCount },
        });
        return;
      }

      if (toolId === 'ai-pdf-searchable') {
        if (!primaryFile) {
          failCloudJob(jobId, 'No scanned PDF or image uploaded.');
          res.status(400).json({ error: 'Please upload a scanned PDF or document image.' });
          return;
        }
        updateCloudJobProgress(jobId, 'Rasterizing pages & embedding searchable OCR text layer', 25);
        const { artifact, extractedText, pageCount } = await createSearchablePdfWithGemini({
          inputBuffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          languageHint: typeof options.languageHint === 'string' ? options.languageHint : undefined,
          retentionMinutes,
          signal: controller.signal,
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: 'pdf',
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
          textOutput: extractedText,
          metadataReport: { pageCount },
        });
        return;
      }

      if (toolId === 'ai-doc-summarize') {
        const textPayload = typeof options.text === 'string' ? options.text : undefined;
        if (!primaryFile && !textPayload?.trim()) {
          failCloudJob(jobId, 'No document file or text provided.');
          res.status(400).json({ error: 'Upload a PDF/text document or paste text to summarize.' });
          return;
        }
        const fmt = outputFormat === 'txt' ? 'txt' : 'md';
        const style =
          options.summaryStyle === 'concise' || options.summaryStyle === 'bullets'
            ? options.summaryStyle
            : 'executive';
        updateCloudJobProgress(jobId, 'Summarizing document with Gemini 4 Hydrogen', 35);
        const { artifact, summaryText } = await summarizeDocumentWithGemini({
          inputBuffer: primaryFile?.buffer,
          originalName: primaryFile?.originalname,
          textInput: textPayload,
          summaryStyle: style,
          outputFormat: fmt,
          retentionMinutes,
          signal: controller.signal,
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName: primaryFile?.originalname || `Text (${textPayload?.trim().length || 0} chars)`,
          sourceFormat: primaryFile ? sourceFormat : 'txt',
          outputFormat: artifact.format,
          originalSizeBytes: primaryFile?.size || Buffer.byteLength(textPayload || '', 'utf-8'),
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
          textOutput: summaryText,
        });
        return;
      }

      if (toolId === 'ai-doc-translate') {
        const textPayload = typeof options.text === 'string' ? options.text : undefined;
        if (!primaryFile && !textPayload?.trim()) {
          failCloudJob(jobId, 'No document file or text provided.');
          res.status(400).json({ error: 'Upload a PDF/text document or paste text to translate.' });
          return;
        }
        const fmt = outputFormat === 'pdf' ? 'pdf' : outputFormat === 'md' ? 'md' : 'txt';
        const targetLanguage =
          typeof options.targetLanguage === 'string' && options.targetLanguage.trim()
            ? options.targetLanguage.trim()
            : 'Spanish';
        updateCloudJobProgress(jobId, `Translating document into ${targetLanguage}`, 35);
        const { artifact, translatedText } = await translateDocumentWithGemini({
          inputBuffer: primaryFile?.buffer,
          originalName: primaryFile?.originalname,
          textInput: textPayload,
          targetLanguage,
          outputFormat: fmt,
          retentionMinutes,
          signal: controller.signal,
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName: primaryFile?.originalname || `Text (${textPayload?.trim().length || 0} chars)`,
          sourceFormat: primaryFile ? sourceFormat : 'txt',
          outputFormat: artifact.format,
          originalSizeBytes: primaryFile?.size || Buffer.byteLength(textPayload || '', 'utf-8'),
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
          textOutput: translatedText,
        });
        return;
      }

      if (toolId === 'ai-doc-tables') {
        if (!primaryFile) {
          failCloudJob(jobId, 'No PDF or image uploaded.');
          res.status(400).json({ error: 'Please upload a PDF or image containing tables.' });
          return;
        }
        const fmt = outputFormat === 'json' || outputFormat === 'md' ? outputFormat : 'csv';
        updateCloudJobProgress(jobId, 'Extracting structured tables via Gemini Vision Schema', 35);
        const { artifact, tables, previewText } = await extractTablesWithGemini({
          inputBuffer: primaryFile.buffer,
          originalName: primaryFile.originalname,
          outputFormat: fmt,
          retentionMinutes,
          signal: controller.signal,
        });
        completeCloudJob(jobId);
        res.json({
          jobId,
          toolId,
          toolName: tool.name,
          category: tool.category,
          runtime: 'cloud',
          sourceFileName,
          sourceFormat,
          outputFormat: artifact.format,
          originalSizeBytes: primaryFile.size,
          outputSizeBytes: artifact.sizeBytes,
          durationMs: Date.now() - startedAt,
          artifacts: [toArtifactDto(artifact)],
          textOutput: previewText,
          metadataReport: { tables },
        });
        return;
      }
    }

    // 7. UTILITIES
    if (toolId === 'zip-create') {
      updateCloudJobProgress(jobId, 'Bundling files into ZIP archive', null);
      const artifact = await createZipArchive(
        uploadedFiles.map((f) => ({ buffer: f.buffer, originalName: f.originalname })),
        typeof options.archiveName === 'string' ? options.archiveName : undefined,
        retentionMinutes,
      );
      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName: `${uploadedFiles.length} file(s)`,
        sourceFormat: 'files',
        outputFormat: 'zip',
        originalSizeBytes: totalInputBytes,
        outputSizeBytes: artifact.sizeBytes,
        durationMs: Date.now() - startedAt,
        artifacts: [toArtifactDto(artifact)],
      });
      return;
    }

    if (toolId === 'zip-extract') {
      if (!primaryFile) {
        failCloudJob(jobId, 'No ZIP archive uploaded.');
        res.status(400).json({ error: 'Please upload a .zip archive.' });
        return;
      }
      updateCloudJobProgress(jobId, 'Extracting ZIP entries', null);
      const extracted = await extractZipArchive({
        buffer: primaryFile.buffer,
        retentionMinutes,
      });
      const outBytes = extracted.reduce((acc, a) => acc + a.sizeBytes, 0);
      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName,
        sourceFormat: 'zip',
        outputFormat: `${extracted.length} files`,
        originalSizeBytes: primaryFile.size,
        outputSizeBytes: outBytes,
        durationMs: Date.now() - startedAt,
        artifacts: extracted.map(toArtifactDto),
      });
      return;
    }

    if (toolId === 'qr-generate') {
      updateCloudJobProgress(jobId, 'Rendering QR matrix', null);
      const qrText = String(options.text || '');
      const fmt = outputFormat === 'svg' ? 'svg' : 'png';
      const { artifact, svgMarkup } = await generateQrCodeArtifact({
        content: qrText,
        format: fmt,
        size: options.size ? Number(options.size) : 512,
        darkColor: typeof options.darkColor === 'string' ? options.darkColor : undefined,
        lightColor: typeof options.lightColor === 'string' ? options.lightColor : undefined,
        retentionMinutes,
      });
      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName: qrText.slice(0, 48),
        sourceFormat: 'text',
        outputFormat: fmt,
        originalSizeBytes: Buffer.byteLength(qrText, 'utf-8'),
        outputSizeBytes: artifact.sizeBytes,
        durationMs: Date.now() - startedAt,
        artifacts: [toArtifactDto(artifact)],
        textOutput: svgMarkup,
      });
      return;
    }

    if (toolId === 'data-convert') {
      if (!primaryFile) {
        failCloudJob(jobId, 'No structured data file uploaded.');
        res.status(400).json({ error: 'Please upload a JSON, CSV, TSV, or XML file.' });
        return;
      }
      updateCloudJobProgress(jobId, 'Converting structured data format', null);
      const fmt = (['json', 'csv', 'tsv', 'xml'].includes(outputFormat) ? outputFormat : 'csv') as
        | 'json'
        | 'csv'
        | 'tsv'
        | 'xml';
      const { artifact, previewText } = await convertStructuredData({
        buffer: primaryFile.buffer,
        originalName: primaryFile.originalname,
        outputFormat: fmt,
        retentionMinutes,
      });
      completeCloudJob(jobId);
      res.json({
        jobId,
        toolId,
        toolName: tool.name,
        category: tool.category,
        runtime: 'cloud',
        sourceFileName,
        sourceFormat,
        outputFormat: fmt,
        originalSizeBytes: primaryFile.size,
        outputSizeBytes: artifact.sizeBytes,
        durationMs: Date.now() - startedAt,
        artifacts: [toArtifactDto(artifact)],
        textOutput: previewText,
      });
      return;
    }

    failCloudJob(jobId, `Tool handler not found for ${toolId}`);
    res.status(400).json({ error: `Tool handler not found for ${toolId}` });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Unexpected processing failure.';
    const isNotImplemented = rawMsg.startsWith('[HTTP_501]');
    const message = rawMsg.replace(/^\[HTTP_501\]\s*/i, '');
    failCloudJob(jobId, message);
    if (!res.headersSent) {
      const status = controller.signal.aborted ? 499 : isNotImplemented ? 501 : 400;
      res.status(status).json({ error: message });
    }
  }
});

router.get('/files/:fileId/download', (req, res) => {
  const item = getStoredArtifact(req.params.fileId);
  if (!item) {
    res.status(404).json({ error: 'File expired or not found.' });
    return;
  }
  const autoDelete = req.query.autoDelete === 'true';
  res.setHeader('Content-Type', item.mimeType);
  res.setHeader('Content-Disposition', `attachment; filename="${item.fileName}"`);
  res.setHeader('Content-Length', String(item.sizeBytes));
  const stream = fs.createReadStream(item.diskPath);
  stream.on('close', () => {
    if (autoDelete) {
      deleteStoredArtifact(item.fileId);
    }
  });
  stream.pipe(res);
});

router.get('/files/:fileId/preview', (req, res) => {
  const item = getStoredArtifact(req.params.fileId);
  if (!item) {
    res.status(404).json({ error: 'Preview expired or not found.' });
    return;
  }
  res.setHeader('Content-Type', item.mimeType);
  res.setHeader('Content-Disposition', `inline; filename="${item.fileName}"`);
  res.setHeader('Content-Length', String(item.sizeBytes));
  fs.createReadStream(item.diskPath).pipe(res);
});

router.post('/files/batch-download', express.json(), async (req, res) => {
  try {
    const fileIds = Array.isArray(req.body?.fileIds) ? (req.body.fileIds as string[]) : [];
    const zipBuffer = await buildBatchZipBuffer(fileIds.slice(0, 40));
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="fluxora_batch_export.zip"');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.send(zipBuffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Batch ZIP failed.' });
  }
});

router.delete('/files/:fileId', (req, res) => {
  const deleted = deleteStoredArtifact(req.params.fileId);
  res.json({ deleted });
});

router.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({
        error: `Uploaded file exceeds the ${MAX_UPLOAD_SIZE_MB} MB maximum size limit.`,
      });
      return;
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      res.status(400).json({
        error: `Too many files uploaded (max ${MAX_FILES_PER_REQUEST} files per request).`,
      });
      return;
    }
    res.status(400).json({ error: `Upload error: ${err.message}` });
    return;
  }
  next(err);
});

export default router;
