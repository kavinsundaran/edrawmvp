/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { type CropRegion } from '../../types/batchOcr.ts';
import { sha256HexFromBuffer } from './imagePreprocessing.ts';

export const MAX_PDF_SIZE_MB = 50;
export const MAX_PDF_PAGES = 50;

export type PdfSplitMode = 'auto' | 'per_page';

export interface PdfQuestionSegment {
  id: string;
  label: string;
  pageNumber: number;
  region: CropRegion;
  detectionMethod: 'full_page' | 'text_anchor' | 'whitespace_gap' | 'manual';
  previewDataUrl?: string;
}

export interface PdfPagePreview {
  pageNumber: number;
  width: number;
  height: number;
  dataUrl: string;
  hasTextLayer: boolean;
  textSample: string;
  detectedSegments: PdfQuestionSegment[];
}

export interface PdfInspectResult {
  valid: boolean;
  error?: string;
  filename: string;
  sizeBytes: number;
  totalPages: number;
  renderScale: number;
  pages: PdfPagePreview[];
}

export interface PdfTextAnchorItem {
  text: string;
  yTopNormalized: number; // 0 = top of page, 1 = bottom of page
  xLeftNormalized: number;
}

const QUESTION_START_RE =
  /^\s*(?:(?:Q(?:uestion)?|Prob(?:lem)?|Ex(?:ample)?)\.?\s*\d{1,3}[a-z]?(?:[).:\-]\s*|\s+)|\d{1,3}[).]\s+[A-Z]|Section\s+[A-Z]\b)/;

/**
 * Pure deterministic detector: groups vertical question-start markers found
 * in a PDF's digital text layer into non-overlapping normalized crop bands.
 */
export function detectQuestionStartsFromTextItems(
  items: PdfTextAnchorItem[],
  minBandHeight = 0.08
): CropRegion[] {
  const anchors = items
    .filter((it) => it.xLeftNormalized < 0.35 && QUESTION_START_RE.test(it.text))
    .map((it) => it.yTopNormalized)
    .filter((y) => Number.isFinite(y) && y >= 0 && y <= 0.96)
    .sort((a, b) => a - b);

  // Deduplicate anchors that sit on nearly the same baseline
  const merged: number[] = [];
  for (const y of anchors) {
    if (merged.length === 0 || y - merged[merged.length - 1] >= minBandHeight) {
      merged.push(y);
    }
  }

  // Require at least 2 distinct question starts on the page to split
  if (merged.length < 2) {
    return [{ x: 0, y: 0, width: 1, height: 1 }];
  }

  const paddingTop = 0.015;
  const paddingBottom = 0.015;
  const bands: CropRegion[] = [];

  for (let i = 0; i < merged.length; i++) {
    const startY = i === 0 ? Math.max(0, merged[i] - paddingTop) : Math.max(0, merged[i] - paddingTop);
    const nextStart = i < merged.length - 1 ? merged[i + 1] - 0.008 : 1.0;
    const endY = Math.min(1.0, Math.max(startY + minBandHeight, nextStart + (i === merged.length - 1 ? 0 : paddingBottom)));
    bands.push({
      x: 0,
      y: Number(startY.toFixed(4)),
      width: 1,
      height: Number(Math.max(0.05, endY - startY).toFixed(4)),
    });
  }

  return bands;
}

/**
 * Pure deterministic detector for scanned PDF pages without selectable text.
 * Uses horizontal ink-density projection to locate substantial blank gaps
 * between distinct questions without splitting inside small line spacing.
 */
export function detectQuestionBandsFromRowInk(
  rowInkRatio: number[],
  options?: {
    blankThreshold?: number;
    minGapFraction?: number;
    minBandFraction?: number;
  }
): CropRegion[] {
  const n = rowInkRatio.length;
  if (n < 40) return [{ x: 0, y: 0, width: 1, height: 1 }];

  const blankThreshold = options?.blankThreshold ?? 0.004;
  const minGapRows = Math.max(8, Math.floor(n * (options?.minGapFraction ?? 0.045)));
  const minBandRows = Math.max(12, Math.floor(n * (options?.minBandFraction ?? 0.12)));

  // Find ink bounds (ignore pure top/bottom margins)
  let firstInk = -1;
  let lastInk = -1;
  for (let y = 0; y < n; y++) {
    if (rowInkRatio[y] > blankThreshold) {
      if (firstInk === -1) firstInk = y;
      lastInk = y;
    }
  }
  if (firstInk === -1 || lastInk <= firstInk) {
    return [{ x: 0, y: 0, width: 1, height: 1 }];
  }

  // Locate blank gaps strictly inside [firstInk, lastInk]
  const splitRows: number[] = [];
  let gapStart = -1;
  for (let y = firstInk; y <= lastInk; y++) {
    if (rowInkRatio[y] <= blankThreshold) {
      if (gapStart === -1) gapStart = y;
    } else if (gapStart !== -1) {
      const gapLen = y - gapStart;
      if (gapLen >= minGapRows) {
        splitRows.push(Math.floor((gapStart + y) / 2));
      }
      gapStart = -1;
    }
  }

  if (splitRows.length === 0) {
    return [{ x: 0, y: 0, width: 1, height: 1 }];
  }

  // Build candidate bands and discard tiny slivers
  const edges = [Math.max(0, firstInk - Math.floor(n * 0.015)), ...splitRows, Math.min(n, lastInk + Math.floor(n * 0.015))];
  const bands: CropRegion[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const start = edges[i];
    const end = edges[i + 1];
    if (end - start >= minBandRows) {
      bands.push({
        x: 0,
        y: Number((start / n).toFixed(4)),
        width: 1,
        height: Number(((end - start) / n).toFixed(4)),
      });
    } else if (bands.length > 0) {
      // Merge tiny trailing/header sliver into previous band so no content is lost
      const prev = bands[bands.length - 1];
      const newEnd = end / n;
      prev.height = Number(Math.min(1 - prev.y, newEnd - prev.y).toFixed(4));
    }
  }

  if (bands.length < 2) {
    return [{ x: 0, y: 0, width: 1, height: 1 }];
  }
  return bands;
}

function computeRowInkRatioFromCanvas(canvas: HTMLCanvasElement): number[] {
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];
  // Downsample width for fast projection analysis while preserving vertical resolution
  const sampleW = Math.min(240, canvas.width);
  const sampleH = Math.min(600, canvas.height);
  const off = document.createElement('canvas');
  off.width = sampleW;
  off.height = sampleH;
  const octx = off.getContext('2d');
  if (!octx) return [];
  octx.fillStyle = '#ffffff';
  octx.fillRect(0, 0, sampleW, sampleH);
  octx.drawImage(canvas, 0, 0, sampleW, sampleH);
  const data = octx.getImageData(0, 0, sampleW, sampleH).data;
  const ratios: number[] = new Array(sampleH);
  for (let y = 0; y < sampleH; y++) {
    let dark = 0;
    for (let x = 0; x < sampleW; x++) {
      const idx = (y * sampleW + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      if (lum < 215) dark++;
    }
    ratios[y] = dark / sampleW;
  }
  return ratios;
}

function hasPdfMagicHeader(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer.slice(0, 8));
  // %PDF-
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

let workerInitialized = false;
async function loadPdfJs() {
  const pdfjs = await import('pdfjs-dist');
  if (!workerInitialized) {
    const workerModule = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
    workerInitialized = true;
  }
  return pdfjs;
}

/**
 * Renders a PDF file into high-resolution PNG pages (default 2.5x scale ≈ 180–225+ DPI)
 * and detects distinct question regions per page without external servers or CDNs.
 */
export async function extractPdfDocument(
  file: File,
  options?: {
    renderScale?: number;
    maxPages?: number;
    splitMode?: PdfSplitMode;
    onProgress?: (pageNum: number, totalPages: number) => void;
  }
): Promise<PdfInspectResult> {
  const renderScale = Math.max(1.5, Math.min(3.5, options?.renderScale ?? 2.5));
  const maxPages = Math.max(1, Math.min(MAX_PDF_PAGES, options?.maxPages ?? MAX_PDF_PAGES));
  const splitMode: PdfSplitMode = options?.splitMode ?? 'auto';

  if (file.size <= 0) {
    return {
      valid: false,
      error: 'PDF file is empty (0 bytes).',
      filename: file.name,
      sizeBytes: 0,
      totalPages: 0,
      renderScale,
      pages: [],
    };
  }
  if (file.size > MAX_PDF_SIZE_MB * 1024 * 1024) {
    return {
      valid: false,
      error: `PDF exceeds maximum allowed size of ${MAX_PDF_SIZE_MB} MB.`,
      filename: file.name,
      sizeBytes: file.size,
      totalPages: 0,
      renderScale,
      pages: [],
    };
  }

  let arrayBuffer: ArrayBuffer;
  try {
    arrayBuffer = await file.arrayBuffer();
  } catch {
    return {
      valid: false,
      error: 'Failed to read PDF file bytes.',
      filename: file.name,
      sizeBytes: file.size,
      totalPages: 0,
      renderScale,
      pages: [],
    };
  }

  if (!hasPdfMagicHeader(arrayBuffer)) {
    return {
      valid: false,
      error: 'File is not a valid PDF document (missing %PDF- header).',
      filename: file.name,
      sizeBytes: file.size,
      totalPages: 0,
      renderScale,
      pages: [],
    };
  }

  try {
    const pdfjs = await loadPdfJs();
    const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
    const pdfDoc = await loadingTask.promise;
    const totalPages = pdfDoc.numPages;

    if (totalPages > maxPages) {
      await loadingTask.destroy();
      return {
        valid: false,
        error: `PDF has ${totalPages} pages, exceeding the limit of ${maxPages} pages per batch.`,
        filename: file.name,
        sizeBytes: file.size,
        totalPages,
        renderScale,
        pages: [],
      };
    }

    const pages: PdfPagePreview[] = [];

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      options?.onProgress?.(pageNum, totalPages);
      const page = await pdfDoc.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const maxDimPx = 3200;
      const safeScale = Math.min(
        renderScale,
        maxDimPx / Math.max(1, baseViewport.width, baseViewport.height)
      );
      const viewport = page.getViewport({ scale: safeScale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Could not acquire 2D canvas context to render PDF page.');
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      const dataUrl = canvas.toDataURL('image/png');

      // Extract optional digital text layer for anchor-based question boundary detection
      let textItems: PdfTextAnchorItem[] = [];
      let textSample = '';
      try {
        const textContent = await page.getTextContent();
        const lines: string[] = [];
        const rawItems: Array<{ str?: string; transform?: number[] }> = textContent.items as any[];
        for (const item of rawItems) {
          const str = typeof item?.str === 'string' ? item.str.trim() : '';
          if (!str) continue;
          lines.push(str);
          if (Array.isArray(item.transform) && item.transform.length >= 6) {
            const xPt = item.transform[4];
            const yPt = item.transform[5];
            const yTopNorm = 1 - yPt / Math.max(1, baseViewport.height);
            const xLeftNorm = xPt / Math.max(1, baseViewport.width);
            textItems.push({
              text: str,
              yTopNormalized: Math.max(0, Math.min(1, yTopNorm)),
              xLeftNormalized: Math.max(0, Math.min(1, xLeftNorm)),
            });
          }
        }
        textSample = lines.join(' ').slice(0, 400);
      } catch {
        // Non-fatal: scanned PDFs have no text layer
      }

      let detectedSegments: PdfQuestionSegment[] = [];
      if (splitMode === 'per_page') {
        detectedSegments = [
          {
            id: `p${pageNum}_s1`,
            label: `Page ${pageNum}`,
            pageNumber: pageNum,
            region: { x: 0, y: 0, width: 1, height: 1 },
            detectionMethod: 'full_page',
          },
        ];
      } else {
        // Try digital text anchors first; if only 1 full page found, check scanned whitespace gaps
        let bands = textItems.length > 0 ? detectQuestionStartsFromTextItems(textItems) : [];
        let method: PdfQuestionSegment['detectionMethod'] = 'text_anchor';
        if (bands.length <= 1) {
          const rowInk = computeRowInkRatioFromCanvas(canvas);
          bands = detectQuestionBandsFromRowInk(rowInk);
          method = bands.length > 1 ? 'whitespace_gap' : 'full_page';
        }
        detectedSegments = bands.map((region, idx) => ({
          id: `p${pageNum}_s${idx + 1}`,
          label: bands.length > 1 ? `Page ${pageNum} · Part ${idx + 1}` : `Page ${pageNum}`,
          pageNumber: pageNum,
          region,
          detectionMethod: method,
        }));
      }

      pages.push({
        pageNumber: pageNum,
        width: canvas.width,
        height: canvas.height,
        dataUrl,
        hasTextLayer: textItems.length > 0,
        textSample,
        detectedSegments,
      });
    }

    await loadingTask.destroy();

    return {
      valid: true,
      filename: file.name,
      sizeBytes: file.size,
      totalPages,
      renderScale,
      pages,
    };
  } catch (err: any) {
    return {
      valid: false,
      error: err?.message || 'Failed to parse or render PDF document.',
      filename: file.name,
      sizeBytes: file.size,
      totalPages: 0,
      renderScale,
      pages: [],
    };
  }
}

/**
 * Crops a normalized region out of a rendered PDF page at full native pixel resolution
 * and returns lossless PNG dataUrl + byte size + SHA-256 hash.
 */
export async function cropPdfRegionToImage(
  pageDataUrl: string,
  region: CropRegion
): Promise<{ dataUrl: string; width: number; height: number; sizeBytes: number; hash: string }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to load rendered PDF page image.'));
    el.src = pageDataUrl;
  });

  const isFullPage =
    region.x <= 0.001 && region.y <= 0.001 && region.width >= 0.999 && region.height >= 0.999;

  let finalDataUrl = pageDataUrl;
  let width = img.naturalWidth;
  let height = img.naturalHeight;

  if (!isFullPage) {
    const sx = Math.max(0, Math.floor(region.x * img.naturalWidth));
    const sy = Math.max(0, Math.floor(region.y * img.naturalHeight));
    const sw = Math.max(20, Math.min(img.naturalWidth - sx, Math.floor(region.width * img.naturalWidth)));
    const sh = Math.max(20, Math.min(img.naturalHeight - sy, Math.floor(region.height * img.naturalHeight)));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, sw, sh);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      finalDataUrl = canvas.toDataURL('image/png');
      width = sw;
      height = sh;
    }
  }

  // Convert base64 PNG to exact ArrayBuffer for accurate SHA-256 & byte size
  const base64 = finalDataUrl.split(',')[1] || '';
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
  const hash = await sha256HexFromBuffer(bytes.buffer);

  return {
    dataUrl: finalDataUrl,
    width,
    height,
    sizeBytes: bytes.byteLength,
    hash,
  };
}
