/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import {
  type BatchOperatingMode,
  type BatchProviderId,
} from '../src/types/batchOcr.ts';
import {
  runEngineeringChecks,
  validateBatchRecordSchema,
} from '../src/utils/batchOcr/schemaValidator.ts';
import {
  createProviderRegistry,
  extractWithMode,
} from './batchOcrProviders.ts';

const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/bmp',
  'image/tiff',
]);

const VALID_PROVIDERS = new Set<BatchProviderId>([
  'gemini_interactions',
  'ocr_space',
  'existing_scan_adapter',
  'ollama_glm_ocr',
]);

const VALID_MODES = new Set<BatchOperatingMode>(['standard', 'accuracy']);
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15MB hard server cap

function stripDataUrlPrefix(raw: string): { mimeFromHeader: string | null; base64: string } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (match) {
    return { mimeFromHeader: match[1].toLowerCase(), base64: match[2].trim() };
  }
  return { mimeFromHeader: null, base64: trimmed };
}

function estimateBase64Bytes(base64: string): number {
  const len = base64.length;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((len * 3) / 4) - padding);
}

export function createBatchOcrRouter(port: number): express.Router {
  const router = express.Router();
  const registry = createProviderRegistry(port);

  // Hard server-side kill switch (never impacts original /api/scan-question)
  router.use((_req, res, next) => {
    if (process.env.ENABLE_BATCH_OCR === 'false') {
      return res.status(503).json({
        ok: false,
        error_code: 'FEATURE_DISABLED',
        error_message: 'Batch OCR generator is disabled on this server (ENABLE_BATCH_OCR=false).',
      });
    }
    next();
  });

  // GET /api/batch-ocr/providers — Capability matrix without exposing secrets
  router.get('/providers', (_req, res) => {
    const providers = Object.values(registry).map((adapter) => adapter.getCapabilities());
    return res.json({
      ok: true,
      server_enabled: process.env.ENABLE_BATCH_OCR !== 'false',
      providers,
    });
  });

  // POST /api/batch-ocr/extract — Single-image isolated extraction with optional selective verification
  router.post('/extract', async (req, res) => {
    try {
      const body = req.body || {};
      const imageBase64Raw = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
      const filename =
        typeof body.filename === 'string' && body.filename.trim()
          ? body.filename.trim().slice(0, 180)
          : 'image.png';
      const questionId =
        typeof body.questionId === 'string' && /^Q\d{4,}$/.test(body.questionId)
          ? body.questionId
          : 'Q0001';
      const normalizedProviderInput =
        body.provider === 'tesseract_local' ? 'ocr_space' : body.provider;
      const provider: BatchProviderId = VALID_PROVIDERS.has(normalizedProviderInput)
        ? normalizedProviderInput
        : 'ocr_space';
      const normalizedSecondaryInput =
        body.secondaryProvider === 'tesseract_local' ? 'ocr_space' : body.secondaryProvider;
      const secondaryProvider: BatchProviderId | null =
        normalizedSecondaryInput && VALID_PROVIDERS.has(normalizedSecondaryInput)
          ? normalizedSecondaryInput
          : null;
      const operatingMode: BatchOperatingMode = VALID_MODES.has(body.operatingMode)
        ? body.operatingMode
        : 'standard';
      const model = typeof body.model === 'string' ? body.model.trim().slice(0, 80) : undefined;
      const timeoutMs =
        typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
          ? Math.min(Math.max(body.timeoutMs, 3000), 90000)
          : 30000;

      if (!imageBase64Raw) {
        return res.status(400).json({
          ok: false,
          error_code: 'MISSING_IMAGE',
          error_message: 'imageBase64 is required.',
        });
      }

      const { mimeFromHeader, base64 } = stripDataUrlPrefix(imageBase64Raw);
      const mimeType = (typeof body.mimeType === 'string' && body.mimeType.trim()
        ? body.mimeType.trim().toLowerCase()
        : mimeFromHeader || 'image/png');

      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        return res.status(400).json({
          ok: false,
          error_code: 'UNSUPPORTED_MIME_TYPE',
          error_message: `Unsupported image MIME type: ${mimeType}`,
        });
      }

      const estimatedBytes = estimateBase64Bytes(base64);
      if (estimatedBytes <= 0 || estimatedBytes > MAX_IMAGE_BYTES) {
        return res.status(413).json({
          ok: false,
          error_code: 'IMAGE_TOO_LARGE',
          error_message: `Image size exceeds server limit of ${Math.round(
            MAX_IMAGE_BYTES / (1024 * 1024)
          )}MB.`,
        });
      }

      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      const result = await extractWithMode(registry, {
        input: {
          base64Data: base64,
          mimeType,
          filename,
          questionId,
          model,
          timeoutMs,
          signal: abortController.signal,
        },
        primaryProvider: provider,
        secondaryProvider,
        operatingMode,
      });

      if (!result.ok || !result.extraction) {
        const status =
          result.error_code === 'RATE_LIMIT'
            ? 429
            : result.error_code === 'TIMEOUT'
            ? 504
            : result.error_code === 'PROVIDER_UNCONFIGURED'
            ? 503
            : 502;
        return res.status(status).json(result);
      }

      const { checks, warnings } = runEngineeringChecks(result.extraction);
      return res.json({
        ...result,
        engineering_checks: checks,
        warnings,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error_code: 'INTERNAL_ERROR',
        error_message: err?.message ? String(err.message).slice(0, 200) : 'Batch extraction failed.',
      });
    }
  });

  // POST /api/batch-ocr/verify-field — Targeted crop re-extraction for manual review
  router.post('/verify-field', async (req, res) => {
    try {
      const body = req.body || {};
      const imageBase64Raw = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
      const fieldHint =
        typeof body.fieldHint === 'string' ? body.fieldHint.trim().slice(0, 120) : 'cropped region';
      const normalizedProviderInput =
        body.provider === 'tesseract_local' ? 'ocr_space' : body.provider;
      const provider: BatchProviderId = VALID_PROVIDERS.has(normalizedProviderInput)
        ? normalizedProviderInput
        : 'ocr_space';
      const questionId =
        typeof body.questionId === 'string' && /^Q\d{4,}$/.test(body.questionId)
          ? body.questionId
          : 'Q0001';

      if (!imageBase64Raw) {
        return res.status(400).json({
          ok: false,
          error_code: 'MISSING_IMAGE',
          error_message: 'imageBase64 crop is required.',
        });
      }

      const { mimeFromHeader, base64 } = stripDataUrlPrefix(imageBase64Raw);
      const mimeType = (typeof body.mimeType === 'string' && body.mimeType.trim()
        ? body.mimeType.trim().toLowerCase()
        : mimeFromHeader || 'image/png');

      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        return res.status(400).json({
          ok: false,
          error_code: 'UNSUPPORTED_MIME_TYPE',
          error_message: `Unsupported MIME type: ${mimeType}`,
        });
      }

      if (estimateBase64Bytes(base64) > MAX_IMAGE_BYTES) {
        return res.status(413).json({
          ok: false,
          error_code: 'IMAGE_TOO_LARGE',
          error_message: 'Cropped image exceeds size limit.',
        });
      }

      const adapter = registry[provider];
      const result = await adapter.extract({
        base64Data: base64,
        mimeType,
        filename: `${questionId}_crop.png`,
        questionId,
        cropHint: fieldHint,
        timeoutMs: 30000,
      });

      return res.status(result.ok ? 200 : 502).json(result);
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error_code: 'INTERNAL_ERROR',
        error_message: err?.message ? String(err.message).slice(0, 200) : 'Field verification failed.',
      });
    }
  });

  // POST /api/batch-ocr/validate — Deterministic schema + engineering validation endpoint
  router.post('/validate', (req, res) => {
    const body = req.body || {};
    if (body.record) {
      const schema = validateBatchRecordSchema(body.record);
      const eng = body.record.extraction
        ? runEngineeringChecks(body.record.extraction)
        : { checks: [], warnings: [] };
      return res.json({
        ok: true,
        schema_valid: schema.valid,
        schema_errors: schema.errors,
        engineering_checks: eng.checks,
        warnings: eng.warnings,
      });
    }
    if (body.extraction) {
      const eng = runEngineeringChecks(body.extraction);
      return res.json({
        ok: true,
        engineering_checks: eng.checks,
        warnings: eng.warnings,
      });
    }
    return res.status(400).json({
      ok: false,
      error_code: 'MISSING_PAYLOAD',
      error_message: 'Provide either "record" or "extraction" in request body.',
    });
  });

  return router;
}
