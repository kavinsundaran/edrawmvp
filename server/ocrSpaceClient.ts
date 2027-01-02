/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const OCR_SPACE_ENDPOINT = 'https://api.ocr.space/parse/image';

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/bmp',
  'image/webp',
  'image/tiff',
]);

export class OcrSpaceError extends Error {
  readonly code: 'PROVIDER_UNCONFIGURED' | 'OCR_SPACE_ERROR' | 'TIMEOUT' | 'INVALID_IMAGE';
  readonly httpStatus: number;

  constructor(
    message: string,
    code: 'PROVIDER_UNCONFIGURED' | 'OCR_SPACE_ERROR' | 'TIMEOUT' | 'INVALID_IMAGE',
    httpStatus: number
  ) {
    super(message);
    this.name = 'OcrSpaceError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface OcrSpaceResult {
  text: string;
  engine: string;
  exitCode: number;
  processingTimeMs: number;
}

export interface OcrSpaceOptions {
  mimeType?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  ocrEngine?: '1' | '2' | '3';
  language?: string;
}

export function getOcrSpaceApiKey(): string {
  return (process.env.OCR_SPACE_API_KEY || process.env.OCRSPACE_API_KEY || '').trim();
}

export function isOcrSpaceConfigured(): boolean {
  const key = getOcrSpaceApiKey();
  return key.length > 0 && !key.includes('YOUR_');
}

function normalizeImageDataUrl(imageBase64: string, mimeType?: string): string {
  const trimmed = imageBase64.trim();
  if (!trimmed) {
    throw new OcrSpaceError('Image data is empty.', 'INVALID_IMAGE', 400);
  }

  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
    if (!match || !match[2].trim()) {
      throw new OcrSpaceError('Invalid base64 image data URL.', 'INVALID_IMAGE', 400);
    }
    const headerMime = match[1].toLowerCase().trim();
    const safeMime = ALLOWED_IMAGE_MIMES.has(headerMime) ? headerMime : 'image/jpeg';
    return `data:${safeMime};base64,${match[2].trim()}`;
  }

  const normalizedMime = (mimeType || 'image/jpeg').toLowerCase().trim();
  const safeMime = ALLOWED_IMAGE_MIMES.has(normalizedMime) ? normalizedMime : 'image/jpeg';
  return `data:${safeMime};base64,${trimmed}`;
}

/**
 * Extracts text from an image using the OCR.space REST API.
 * Strictly reads OCR_SPACE_API_KEY from server-side environment variables.
 */
export async function runOcrSpaceOcr(
  imageBase64: string,
  options: OcrSpaceOptions = {}
): Promise<OcrSpaceResult> {
  const apiKey = getOcrSpaceApiKey();
  if (!apiKey || apiKey.includes('YOUR_')) {
    throw new OcrSpaceError(
      'OCR.space API key is not configured on the server (set OCR_SPACE_API_KEY in environment secrets).',
      'PROVIDER_UNCONFIGURED',
      503
    );
  }

  const base64Image = normalizeImageDataUrl(imageBase64, options.mimeType);
  const ocrEngine = options.ocrEngine || '2';
  const language = options.language || 'eng';
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 25000, 3000), 90000);

  const formData = new FormData();
  formData.append('base64Image', base64Image);
  formData.append('language', language);
  formData.append('OCREngine', ocrEngine);
  formData.append('scale', 'true');
  formData.append('isOverlayRequired', 'false');
  formData.append('detectOrientation', 'true');

  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const start = Date.now();
  try {
    const response = await fetch(OCR_SPACE_ENDPOINT, {
      method: 'POST',
      headers: {
        apikey: apiKey,
      },
      body: formData,
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new OcrSpaceError(
        `OCR.space API returned HTTP ${response.status}.`,
        'OCR_SPACE_ERROR',
        response.status === 429 ? 429 : 502
      );
    }

    const payload: any = await response.json();
    const exitCode = Number(payload?.OCRExitCode ?? 0);

    if (payload?.IsErroredOnProcessing) {
      const errorList = Array.isArray(payload.ErrorMessage)
        ? payload.ErrorMessage.join('; ')
        : String(payload.ErrorMessage || payload.ErrorDetails || 'OCR.space failed to process image.');
      throw new OcrSpaceError(errorList.slice(0, 300), 'OCR_SPACE_ERROR', 502);
    }

    const results = Array.isArray(payload?.ParsedResults) ? payload.ParsedResults : [];
    const parsedText = results
      .map((item: any) => (typeof item?.ParsedText === 'string' ? item.ParsedText : ''))
      .join('\n')
      .trim();

    if (!parsedText && exitCode >= 3) {
      const detail = results
        .map((item: any) => item?.ErrorMessage)
        .filter(Boolean)
        .join('; ');
      throw new OcrSpaceError(
        detail || 'OCR.space could not extract text from the image.',
        'OCR_SPACE_ERROR',
        502
      );
    }

    return {
      text: parsedText,
      engine: `ocr-space-engine-${ocrEngine}`,
      exitCode,
      processingTimeMs: Number(payload?.ProcessingTimeInMilliseconds) || Date.now() - start,
    };
  } catch (err: any) {
    if (err instanceof OcrSpaceError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw new OcrSpaceError(
        'OCR.space request timed out or was cancelled.',
        'TIMEOUT',
        504
      );
    }
    throw new OcrSpaceError(
      err?.message ? String(err.message).slice(0, 300) : 'Failed to communicate with OCR.space API.',
      'OCR_SPACE_ERROR',
      502
    );
  } finally {
    clearTimeout(timeoutTimer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
