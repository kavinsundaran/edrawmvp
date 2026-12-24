/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { type CropRegion, type PreprocessingConfig } from '../../types/batchOcr.ts';

export const ACCEPTED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/bmp',
  'image/tiff',
]);

export interface ImageValidationResult {
  valid: boolean;
  error?: string;
  width?: number;
  height?: number;
  hash?: string;
  dataUrl?: string;
}

export async function sha256HexFromBuffer(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic FNV-1a hex hash for non-subtle contexts
  const bytes = new Uint8Array(buffer);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[bytes.length - 1 - i];
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image as data URL.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read file contents.'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image file appears corrupted or cannot be decoded.'));
    img.src = src;
  });
}

export async function validateAndInspectImage(
  file: File,
  maxSizeMb: number
): Promise<ImageValidationResult> {
  const mime = (file.type || '').toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const extAllowed = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff'].includes(ext);

  if (!ACCEPTED_IMAGE_MIME_TYPES.has(mime) && !extAllowed) {
    return {
      valid: false,
      error: `Unsupported file format (${file.type || ext || 'unknown'}). Allowed: PNG, JPG, WEBP, BMP, TIFF.`,
    };
  }

  const maxBytes = maxSizeMb * 1024 * 1024;
  if (file.size <= 0) {
    return { valid: false, error: 'Image file is empty (0 bytes).' };
  }
  if (file.size > maxBytes) {
    return {
      valid: false,
      error: `File exceeds max size of ${maxSizeMb} MB (${(file.size / (1024 * 1024)).toFixed(2)} MB).`,
    };
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const hash = await sha256HexFromBuffer(arrayBuffer);
    const dataUrl = await readFileAsDataUrl(file);
    const img = await loadImageElement(dataUrl);

    if (img.naturalWidth < 20 || img.naturalHeight < 20) {
      return {
        valid: false,
        error: `Image resolution too small (${img.naturalWidth}×${img.naturalHeight}px). Minimum is 20×20px.`,
      };
    }

    return {
      valid: true,
      width: img.naturalWidth,
      height: img.naturalHeight,
      hash,
      dataUrl,
    };
  } catch (err: any) {
    return {
      valid: false,
      error: err?.message || 'Unable to decode image file.',
    };
  }
}

export interface PreprocessOutput {
  dataUrl: string;
  operations: string[];
  width: number;
  height: number;
}

/**
 * Non-destructive Canvas preprocessing: always reads from the immutable original dataUrl
 * and returns a fresh processed PNG dataUrl without modifying the source image.
 */
export async function preprocessImageNonDestructive(
  originalDataUrl: string,
  config: PreprocessingConfig,
  overrideCrop?: CropRegion | null
): Promise<PreprocessOutput> {
  const operations: string[] = [];
  const img = await loadImageElement(originalDataUrl);
  const crop = overrideCrop !== undefined ? overrideCrop : config.crop_region;

  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;

  if (crop && crop.width > 0.01 && crop.height > 0.01) {
    sx = Math.max(0, Math.floor(crop.x * img.naturalWidth));
    sy = Math.max(0, Math.floor(crop.y * img.naturalHeight));
    sw = Math.max(10, Math.min(img.naturalWidth - sx, Math.floor(crop.width * img.naturalWidth)));
    sh = Math.max(10, Math.min(img.naturalHeight - sy, Math.floor(crop.height * img.naturalHeight)));
    operations.push(`crop(${sx},${sy},${sw}x${sh})`);
  }

  const angleRad = ((config.rotation_deg || 0) * Math.PI) / 180;
  const sinA = Math.abs(Math.sin(angleRad));
  const cosA = Math.abs(Math.cos(angleRad));
  const targetW = Math.max(1, Math.round(sw * cosA + sh * sinA));
  const targetH = Math.max(1, Math.round(sw * sinA + sh * cosA));

  // Cap extreme canvas dimensions to prevent memory exhaustion
  const maxDim = 2400;
  const scale = Math.min(1, maxDim / Math.max(targetW, targetH));
  const outW = Math.max(1, Math.round(targetW * scale));
  const outH = Math.max(1, Math.round(targetH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: originalDataUrl, operations: [], width: img.naturalWidth, height: img.naturalHeight };
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);
  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  if (config.rotation_deg) {
    ctx.rotate(angleRad);
    operations.push(`rotate(${config.rotation_deg}deg)`);
  }
  ctx.drawImage(img, sx, sy, sw, sh, (-sw * scale) / 2, (-sh * scale) / 2, sw * scale, sh * scale);
  ctx.restore();

  if (scale < 1) {
    operations.push(`scale(${scale.toFixed(2)})`);
  }

  if (config.contrast_enhance || config.noise_reduction || config.adaptive_threshold) {
    const imgData = ctx.getImageData(0, 0, outW, outH);
    const data = imgData.data;

    if (config.noise_reduction) {
      // Lightweight 3x3 luminance median-like smoothing on grayscale copy
      const copy = new Uint8ClampedArray(data);
      for (let y = 1; y < outH - 1; y++) {
        for (let x = 1; x < outW - 1; x++) {
          let r = 0, g = 0, b = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const idx = ((y + dy) * outW + (x + dx)) * 4;
              r += copy[idx];
              g += copy[idx + 1];
              b += copy[idx + 2];
            }
          }
          const outIdx = (y * outW + x) * 4;
          data[outIdx] = r / 9;
          data[outIdx + 1] = g / 9;
          data[outIdx + 2] = b / 9;
        }
      }
      operations.push('denoise(box3x3)');
    }

    if (config.contrast_enhance) {
      const factor = Math.max(1, Math.min(2.4, config.contrast_factor || 1.25));
      for (let i = 0; i < data.length; i += 4) {
        data[i] = clampByte((data[i] - 128) * factor + 128);
        data[i + 1] = clampByte((data[i + 1] - 128) * factor + 128);
        data[i + 2] = clampByte((data[i + 2] - 128) * factor + 128);
      }
      operations.push(`contrast(${factor.toFixed(2)})`);
    }

    if (config.adaptive_threshold) {
      const bias = Math.max(0, Math.min(40, config.threshold_bias || 10));
      const gray = new Uint8Array(outW * outH);
      for (let i = 0; i < outW * outH; i++) {
        const p = i * 4;
        gray[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
      }
      // Integral image for fast local mean adaptive thresholding
      const integral = new Uint32Array((outW + 1) * (outH + 1));
      for (let y = 1; y <= outH; y++) {
        let rowSum = 0;
        for (let x = 1; x <= outW; x++) {
          rowSum += gray[(y - 1) * outW + (x - 1)];
          integral[y * (outW + 1) + x] = integral[(y - 1) * (outW + 1) + x] + rowSum;
        }
      }
      const radius = 12;
      for (let y = 0; y < outH; y++) {
        const y0 = Math.max(0, y - radius);
        const y1 = Math.min(outH - 1, y + radius);
        for (let x = 0; x < outW; x++) {
          const x0 = Math.max(0, x - radius);
          const x1 = Math.min(outW - 1, x + radius);
          const count = (x1 - x0 + 1) * (y1 - y0 + 1);
          const sum =
            integral[(y1 + 1) * (outW + 1) + (x1 + 1)] -
            integral[y0 * (outW + 1) + (x1 + 1)] -
            integral[(y1 + 1) * (outW + 1) + x0] +
            integral[y0 * (outW + 1) + x0];
          const localMean = sum / count;
          const v = gray[y * outW + x] < localMean - bias ? 0 : 255;
          const p = (y * outW + x) * 4;
          data[p] = v;
          data[p + 1] = v;
          data[p + 2] = v;
        }
      }
      operations.push(`adaptive_threshold(bias=${bias})`);
    }

    ctx.putImageData(imgData, 0, 0);
  }

  return {
    dataUrl: canvas.toDataURL('image/png'),
    operations,
    width: outW,
    height: outH,
  };
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}
