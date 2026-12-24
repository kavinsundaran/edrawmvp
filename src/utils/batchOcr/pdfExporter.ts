/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { jsPDF } from 'jspdf';
import {
  BATCH_OCR_SCHEMA_VERSION,
  type BatchJob,
  type BatchOcrRecord,
} from '../../types/batchOcr.ts';
import { computeBatchCounts } from './schemaValidator.ts';
import {
  drawBatchSketchInBox,
  drawEngineeringBorder,
  drawFirstAngleSymbol,
  sanitizeSketchText,
  solveBatchRecordForSketch,
  type BatchSketchSolution,
} from './engineeringSketchRenderer.ts';

/**
 * Converts Unicode engineering/math glyphs that standard PDF WinAnsi Helvetica
 * cannot encode into clean, unambiguous ASCII equivalents so PDF output has
 * zero garbled characters while JSON/CSV retain raw Unicode untouched.
 */
export function sanitizePdfText(input: string | null | undefined): string {
  return sanitizeSketchText(input);
}

function detectJsPdfImageFormat(dataUrl: string): 'PNG' | 'JPEG' | 'WEBP' {
  const lower = dataUrl.slice(0, 40).toLowerCase();
  if (lower.includes('image/jpeg') || lower.includes('image/jpg')) return 'JPEG';
  if (lower.includes('image/webp')) return 'WEBP';
  return 'PNG';
}

function statusRgb(status: BatchOcrRecord['validation']['overall_status']): [number, number, number] {
  switch (status) {
    case 'validated':
      return [16, 145, 92]; // emerald
    case 'needs_review':
      return [198, 120, 12]; // amber
    case 'failed':
      return [195, 42, 65]; // rose
    case 'processing':
      return [113, 56, 232]; // violet
    default:
      return [90, 96, 112]; // slate
  }
}

export type BatchPdfMode = 'sketch_sheets' | 'report';

export interface PdfExportOptions {
  pdfMode?: BatchPdfMode;
  includeSummaryPage?: boolean;
  includeSourceImages?: boolean;
  singleRecordOnly?: boolean;
  onlyCompletedOrValidated?: boolean;
}

/**
 * Deterministically orders records strictly in the input batch sequence:
 * 1) job.question_ids order (exact upload / PDF page / region order)
 * 2) numeric Q-ID order fallback (Q1, Q2, ..., Q10)
 */
export function orderRecordsForBatch(
  job: Pick<BatchJob, 'question_ids'>,
  records: BatchOcrRecord[]
): BatchOcrRecord[] {
  const rankMap = new Map<string, number>();
  (job.question_ids || []).forEach((id, idx) => {
    rankMap.set(id, idx);
  });
  const parseQNum = (id: string): number => {
    const m = /^Q(\d+)$/i.exec(id || '');
    return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
  };
  return [...records].sort((a, b) => {
    const ra = rankMap.has(a.question_id) ? rankMap.get(a.question_id)! : Number.MAX_SAFE_INTEGER;
    const rb = rankMap.has(b.question_id) ? rankMap.get(b.question_id)! : Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    const na = parseQNum(a.question_id);
    const nb = parseQNum(b.question_id);
    if (na !== nb) return na - nb;
    return a.question_id.localeCompare(b.question_id);
  });
}

/**
 * Builds an A4 Landscape (297 x 210 mm) Engineering Drawing Sheet PDF:
 * - Defaults to includeSummaryPage = false so N input questions produce
 *   EXACTLY N dedicated Engineering Drawing Sheets strictly in input order (1..N).
 * - Optional Sheet 0 Drawing Index / Cover page when includeSummaryPage = true.
 * - Features double borders + zone marks, crisp vector orthographic CAD
 *   sketches (Points / Straight Lines / 3-Stage Planes), optional source image
 *   thumbnail beside the sketch, calculated key values, and an ISO Title Block
 *   with the First-Angle Projection symbol.
 */
function buildSketchSheetsPdfDocument(
  job: BatchJob,
  records: BatchOcrRecord[],
  imagesMap: Record<string, string>,
  options?: PdfExportOptions
): jsPDF {
  const orderedRecords = orderRecordsForBatch(job, records);
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageW = doc.internal.pageSize.getWidth(); // 297mm
  const pageH = doc.internal.pageSize.getHeight(); // 210mm
  const borderMargin = 7;
  const innerX = borderMargin + 3.2; // 10.2mm
  const innerW = pageW - innerX * 2; // 276.6mm
  // Default FALSE for sketch_sheets so N questions -> EXACTLY N ordered sketch pages!
  const includeSummary = options?.includeSummaryPage ?? false;
  const includeThumb = options?.includeSourceImages ?? true;
  const exportedAt = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

  const solutions: BatchSketchSolution[] = orderedRecords.map((r) => solveBatchRecordForSketch(r));
  const solvedCount = solutions.filter((s) => s.ready).length;
  const unavailableCount = solutions.length - solvedCount;

  let startedFirstPage = false;

  // --- Optional Cover / Drawing Index Sheet ---
  if (includeSummary) {
    startedFirstPage = true;
    drawEngineeringBorder(doc, pageW, pageH, borderMargin);

    // Header Band
    doc.setFillColor(113, 56, 232);
    doc.rect(innerX, 11, innerW, 24, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(17);
    doc.setTextColor(255, 255, 255);
    doc.text('Capybara Engineering Graphics - Drawing Sheet Set', innerX + 5, 21.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(235, 226, 255);
    doc.text(
      sanitizePdfText(`${job.name}   |   Batch: ${job.batch_id}   |   Exported: ${exportedAt}`),
      innerX + 5,
      29
    );

    // KPI Cards
    const kpiY = 40;
    const cards: Array<{ label: string; value: string; rgb: [number, number, number] }> = [
      { label: 'Total Questions (N)', value: String(records.length), rgb: [113, 56, 232] },
      { label: 'Drawing Sheets Generated', value: String(records.length), rgb: [30, 32, 51] },
      { label: 'Sketches Solved (CAD)', value: String(solvedCount), rgb: [16, 145, 92] },
      { label: 'Needs Input / Review', value: String(unavailableCount), rgb: [198, 120, 12] },
    ];
    const gap = 5;
    const cardW = (innerW - gap * 3) / 4;
    cards.forEach((c, i) => {
      const cx = innerX + i * (cardW + gap);
      doc.setFillColor(248, 247, 252);
      doc.setDrawColor(220, 214, 240);
      doc.setLineWidth(0.25);
      doc.roundedRect(cx, kpiY, cardW, 18, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(16);
      doc.setTextColor(c.rgb[0], c.rgb[1], c.rgb[2]);
      doc.text(c.value, cx + 5, kpiY + 9.5);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(95, 92, 118);
      doc.text(c.label, cx + 5, kpiY + 14.5);
    });

    // Drawing Sheet Index Table
    let ty = 64;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(78, 36, 168);
    doc.text(
      `DRAWING SHEET INDEX  (1:1 Traceable Set: ${records.length} Input(s) -> ${records.length} Dedicated Sheet(s))`,
      innerX,
      ty
    );
    ty += 4;

    const cols = [20, 22, 56, 48, 42, 88.6];
    const headers = ['Sheet', 'Q-ID', 'Source Image / PDF Page', 'Topic', 'Sketch Status', 'Key Dimensions / Notes'];
    const drawIndexHeader = (yPos: number) => {
      doc.setFillColor(244, 240, 253);
      doc.setDrawColor(218, 208, 242);
      doc.setLineWidth(0.2);
      doc.rect(innerX, yPos, innerW, 6.5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(78, 36, 168);
      let x = innerX + 2;
      headers.forEach((h, idx) => {
        doc.text(h, x, yPos + 4.3);
        x += cols[idx];
      });
    };
    drawIndexHeader(ty);
    ty += 6.5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    orderedRecords.forEach((rec, i) => {
      const sol = solutions[i];
      if (ty > pageH - 22) {
        doc.addPage();
        drawEngineeringBorder(doc, pageW, pageH, borderMargin);
        ty = 16;
        drawIndexHeader(ty);
        ty += 6.5;
      }
      if (i % 2 === 1) {
        doc.setFillColor(251, 250, 255);
        doc.rect(innerX, ty, innerW, 6.2, 'F');
      }
      doc.setDrawColor(235, 232, 246);
      doc.rect(innerX, ty, innerW, 6.2, 'S');
      const keyNote = sol.ready
        ? sol.summaryPairs
            .slice(0, 3)
            .map((p) => `${p.label}: ${p.value}`)
            .join(' | ')
        : sol.reason || 'Insufficient parameters';
      const cells = [
        `${i + 1} / ${orderedRecords.length}`,
        rec.question_id,
        rec.source.filename + (rec.source.page_number ? ` (p.${rec.source.page_number})` : ''),
        sol.topicLabel,
        sol.ready ? sol.statusLabel : `UNAVAILABLE (${sol.statusLabel})`,
        keyNote,
      ];
      let x = innerX + 2;
      cells.forEach((cell, idx) => {
        doc.setTextColor(
          idx === 4 ? (sol.ready ? 16 : 190) : 32,
          idx === 4 ? (sol.ready ? 135 : 95) : 32,
          idx === 4 ? (sol.ready ? 88 : 12) : 51
        );
        const clipped = sanitizePdfText(cell).slice(0, Math.floor(cols[idx] * 0.68));
        doc.text(clipped, x, ty + 4.1);
        x += cols[idx];
      });
      ty += 6.2;
    });
  }

  // --- Exactly N Dedicated Engineering Drawing Sheets (STRICTLY IN INPUT ORDER 1..N) ---
  orderedRecords.forEach((rec, idx) => {
    if (startedFirstPage || idx > 0) {
      doc.addPage();
    }
    startedFirstPage = true;

    const sol = solutions[idx];
    drawEngineeringBorder(doc, pageW, pageH, borderMargin);

    // 1. Top Question Statement Strip
    const headerY = 10.5;
    const headerH = 19;
    doc.setFillColor(248, 246, 254);
    doc.setDrawColor(200, 190, 232);
    doc.setLineWidth(0.25);
    doc.rect(innerX, headerY, innerW, headerH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(78, 36, 168);
    doc.text(
      `${rec.question_id}  -  SHEET ${idx + 1} OF ${records.length}`,
      innerX + 3.5,
      headerY + 5.8
    );

    const [sr, sg, sb] = sol.ready ? [16, 145, 92] : statusRgb(rec.validation.overall_status);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(sr, sg, sb);
    doc.text(
      sanitizePdfText(`${sol.topicLabel}   |   ${sol.statusLabel}`),
      innerX + innerW - 3.5,
      headerY + 5.8,
      { align: 'right' }
    );

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.7);
    doc.setTextColor(32, 32, 51);
    const qText = rec.extraction.question_text.value || '(No question text extracted for this input.)';
    const qLines = doc.splitTextToSize(sanitizePdfText(qText), innerW - 7);
    doc.text(qLines.slice(0, 3), innerX + 3.5, headerY + 10.5);

    // 2. Main Drafting Canvas + Optional Source Thumbnail Sidebar
    const canvasY = headerY + headerH + 2.5; // 32mm
    const footerH = 34;
    const canvasH = pageH - borderMargin - 3.2 - footerH - 2.5 - canvasY; // ~128mm!
    const imgUrl = imagesMap[rec.question_id];
    const showThumbPanel = Boolean(includeThumb && imgUrl && imgUrl.startsWith('data:image/'));
    const thumbPanelW = showThumbPanel ? 58 : 0;
    const gapCanvas = showThumbPanel ? 3 : 0;
    const sketchBox = {
      x: innerX,
      y: canvasY,
      w: innerW - thumbPanelW - gapCanvas,
      h: canvasH,
    };

    drawBatchSketchInBox(doc, sketchBox, sol, { compact: false });

    if (showThumbPanel && imgUrl) {
      const tx = innerX + sketchBox.w + gapCanvas;
      doc.setFillColor(250, 249, 253);
      doc.setDrawColor(218, 220, 235);
      doc.setLineWidth(0.22);
      doc.rect(tx, canvasY, thumbPanelW, canvasH, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.setTextColor(96, 53, 181);
      doc.text('SOURCE QUESTION', tx + thumbPanelW / 2, canvasY + 5, { align: 'center' });

      try {
        const format = detectJsPdfImageFormat(imgUrl);
        const rawW = rec.source.width_px || 800;
        const rawH = rec.source.height_px || 600;
        const maxW = thumbPanelW - 4;
        const maxH = canvasH - 18;
        const ratio = Math.min(maxW / Math.max(1, rawW), maxH / Math.max(1, rawH));
        const dw = rawW * ratio;
        const dh = rawH * ratio;
        doc.addImage(
          imgUrl,
          format,
          tx + (thumbPanelW - dw) / 2,
          canvasY + 7 + (maxH - dh) / 2,
          dw,
          dh,
          undefined,
          'NONE'
        );
      } catch {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.5);
        doc.setTextColor(150, 80, 80);
        doc.text('[Image unavailable]', tx + thumbPanelW / 2, canvasY + canvasH / 2, {
          align: 'center',
        });
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(5.5);
      doc.setTextColor(100, 104, 125);
      const srcMeta =
        rec.source.page_number
          ? `PDF p.${rec.source.page_number}${rec.source.source_pdf_total_pages ? `/${rec.source.source_pdf_total_pages}` : ''}`
          : rec.source.filename;
      doc.text(sanitizePdfText(srcMeta).slice(0, 34), tx + thumbPanelW / 2, canvasY + canvasH - 3.2, {
        align: 'center',
      });
    }

    // 3. Bottom Strip: Calculated Values Box (Left) + ISO Engineering Title Block (Right)
    const footerY = canvasY + canvasH + 2.5;
    const titleBlockW = 112;
    const valuesW = innerW - titleBlockW - 3;

    // Left: Key Solved Values / Extracted Data
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(110, 114, 136);
    doc.setLineWidth(0.25);
    doc.rect(innerX, footerY, valuesW, footerH, 'FD');
    doc.setFillColor(244, 240, 253);
    doc.rect(innerX, footerY, valuesW, 5.8, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(78, 36, 168);
    doc.text(
      sol.ready ? 'CALCULATED PROJECTION RESULTS & GEOMETRIC PARAMETERS' : 'EXTRACTED PARAMETERS & DIAGNOSTICS',
      innerX + 2.5,
      footerY + 4.0
    );

    if (sol.ready && sol.summaryPairs.length > 0) {
      const colCount = 2;
      const colW = (valuesW - 5) / colCount;
      const shown = sol.summaryPairs.slice(0, 10);
      shown.forEach((pair, pIdx) => {
        const col = Math.floor(pIdx / 5);
        const row = pIdx % 5;
        const px = innerX + 2.5 + col * colW;
        const py = footerY + 10.2 + row * 4.6;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.4);
        doc.setTextColor(71, 85, 105);
        doc.text(sanitizePdfText(`${pair.label}:`), px, py);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(20, 24, 42);
        doc.text(sanitizePdfText(pair.value).slice(0, 38), px + 29, py);
      });
      if (sol.warningNote) {
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(5.4);
        doc.setTextColor(180, 100, 10);
        doc.text(sanitizePdfText(`Note: ${sol.warningNote}`).slice(0, 105), innerX + 2.5, footerY + footerH - 1.8);
      }
    } else {
      const diagLines: string[] = [];
      if (sol.reason) diagLines.push(`Reason: ${sol.reason}`);
      if (rec.extraction.dimensions.length > 0) {
        diagLines.push(
          'Dimensions: ' +
            rec.extraction.dimensions
              .map((d) => `${d.label}=${d.value ?? '?'}${d.unit}`)
              .join(', ')
        );
      }
      if (rec.extraction.angles.length > 0) {
        diagLines.push(
          'Angles: ' +
            rec.extraction.angles.map((a) => `${a.label}=${a.value_deg ?? '?'} deg`).join(', ')
        );
      }
      if (diagLines.length === 0) {
        diagLines.push('Open this question in Manual Review to edit or complete its wording, then re-export PDF.');
      }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.6);
      doc.setTextColor(75, 78, 98);
      const wrapped = doc.splitTextToSize(sanitizePdfText(diagLines.join('\n')), valuesW - 5);
      doc.text(wrapped.slice(0, 5), innerX + 2.5, footerY + 10.5);
    }

    // Right: Standard ISO Engineering Drawing Title Block
    const tbX = innerX + valuesW + 3;
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(30, 32, 51);
    doc.setLineWidth(0.4);
    doc.rect(tbX, footerY, titleBlockW, footerH, 'FD');

    // Internal horizontal dividers
    doc.setLineWidth(0.2);
    doc.line(tbX, footerY + 8.5, tbX + titleBlockW, footerY + 8.5);
    doc.line(tbX, footerY + 17.5, tbX + titleBlockW, footerY + 17.5);
    doc.line(tbX, footerY + 25.5, tbX + titleBlockW, footerY + 25.5);
    // Vertical split inside middle/bottom rows
    doc.line(tbX + 42, footerY + 17.5, tbX + 42, footerY + footerH);
    doc.line(tbX + 78, footerY + 17.5, tbX + 78, footerY + footerH);

    // Row 1: App / Drawing Org Title
    doc.setFillColor(244, 240, 253);
    doc.rect(tbX + 0.2, footerY + 0.2, titleBlockW - 0.4, 8.1, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(78, 36, 168);
    doc.text('CAPYBARA ENGINEERING GRAPHICS', tbX + 2.5, footerY + 5.4);
    doc.setFontSize(6.2);
    doc.setTextColor(95, 92, 118);
    doc.text('ORTHOGRAPHIC SKETCH', tbX + titleBlockW - 2.5, footerY + 5.4, { align: 'right' });

    // Row 2: Drawing Title / Topic
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.0);
    doc.setTextColor(120, 122, 145);
    doc.text('DRAWING TITLE / TOPIC', tbX + 2.2, footerY + 11.4);
    doc.setFontSize(7.8);
    doc.setTextColor(20, 24, 42);
    doc.text(sanitizePdfText(sol.topicLabel).slice(0, 42), tbX + 2.2, footerY + 15.8);

    // Row 3: Projection Symbol | Source | Status
    doc.setFontSize(4.8);
    doc.setTextColor(120, 122, 145);
    doc.text('1ST ANGLE PROJ.', tbX + 2.2, footerY + 20.1);
    drawFirstAngleSymbol(doc, tbX + 22, footerY + 22.8, 4.1);

    doc.text('UNITS / SCALE', tbX + 44, footerY + 20.1);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(20, 24, 42);
    doc.text('mm  |  AUTO-FIT', tbX + 44, footerY + 23.9);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(4.8);
    doc.setTextColor(120, 122, 145);
    doc.text('STATUS', tbX + 80, footerY + 20.1);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.2);
    doc.setTextColor(sr, sg, sb);
    doc.text(sanitizePdfText(sol.statusLabel).slice(0, 14), tbX + 80, footerY + 23.9);

    // Row 4: Batch ID | Question ID | Sheet X / N
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(4.8);
    doc.setTextColor(120, 122, 145);
    doc.text('BATCH ID', tbX + 2.2, footerY + 28.2);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.0);
    doc.setTextColor(32, 32, 51);
    doc.text(sanitizePdfText(job.batch_id).slice(0, 18), tbX + 2.2, footerY + 32.0);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(4.8);
    doc.setTextColor(120, 122, 145);
    doc.text('QUESTION / REF', tbX + 44, footerY + 28.2);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.6);
    doc.setTextColor(78, 36, 168);
    doc.text(sanitizePdfText(rec.question_id), tbX + 44, footerY + 32.0);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(4.8);
    doc.setTextColor(120, 122, 145);
    doc.text('SHEET NO.', tbX + 80, footerY + 28.2);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(20, 24, 42);
    doc.text(`${idx + 1} / ${records.length}`, tbX + 80, footerY + 32.2);
  });

  return doc;
}

/**
 * Builds a high-fidelity, print-ready jsPDF document:
 * - Default mode ('sketch_sheets'): A4 Landscape Engineering Drawing Sheets (1 per question)
 * - Report mode ('report'): A4 Portrait structured OCR report + inline vector sketch preview
 */
export function buildBatchPdfDocument(
  job: BatchJob,
  records: BatchOcrRecord[],
  imagesMap: Record<string, string>,
  options?: PdfExportOptions
): jsPDF {
  if ((options?.pdfMode ?? 'sketch_sheets') === 'sketch_sheets') {
    return buildSketchSheetsPdfDocument(job, records, imagesMap, options);
  }

  const orderedRecords = orderRecordsForBatch(job, records);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageW = doc.internal.pageSize.getWidth(); // 210mm
  const pageH = doc.internal.pageSize.getHeight(); // 297mm
  const margin = 14;
  const contentW = pageW - margin * 2;
  const includeSummary = options?.includeSummaryPage ?? !options?.singleRecordOnly;
  const includeImages = options?.includeSourceImages ?? true;
  const counts = computeBatchCounts(orderedRecords);
  const exportedAt = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

  const ensureSpace = (cursorY: number, needed: number): number => {
    if (cursorY + needed > pageH - 18) {
      doc.addPage();
      return margin + 4;
    }
    return cursorY;
  };

  const drawSectionHeading = (title: string, y: number): number => {
    const nextY = ensureSpace(y, 11);
    doc.setFillColor(244, 240, 253);
    doc.rect(margin, nextY, contentW, 6.5, 'F');
    doc.setDrawColor(113, 56, 232);
    doc.setLineWidth(0.5);
    doc.line(margin, nextY, margin, nextY + 6.5);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(78, 36, 168);
    doc.text(sanitizePdfText(title), margin + 3, nextY + 4.4);
    return nextY + 9;
  };

  const drawWrappedText = (text: string, y: number, fontSize = 9.5, color: [number, number, number] = [32, 32, 51]): number => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(fontSize);
    doc.setTextColor(color[0], color[1], color[2]);
    const lines = doc.splitTextToSize(sanitizePdfText(text), contentW - 2);
    let cy = y;
    const lineH = fontSize * 0.45;
    for (const line of lines) {
      cy = ensureSpace(cy, lineH + 1);
      doc.text(line, margin + 1, cy);
      cy += lineH;
    }
    return cy + 2;
  };

  const drawSimpleTable = (
    headers: string[],
    colWidths: number[],
    rows: string[][],
    startY: number
  ): number => {
    let cy = ensureSpace(startY, 12);
    doc.setFillColor(248, 247, 252);
    doc.setDrawColor(225, 219, 242);
    doc.setLineWidth(0.2);
    doc.rect(margin, cy, contentW, 6, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(85, 80, 110);
    let x = margin + 1.5;
    headers.forEach((h, i) => {
      doc.text(sanitizePdfText(h), x, cy + 4.1);
      x += colWidths[i];
    });
    cy += 6;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(32, 32, 51);

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      const cellLines = row.map((cell, i) =>
        doc.splitTextToSize(sanitizePdfText(cell), Math.max(8, colWidths[i] - 3))
      );
      const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
      const rowH = Math.max(5.5, maxLines * 3.6 + 2);
      cy = ensureSpace(cy, rowH + 1);

      if (rIdx % 2 === 1) {
        doc.setFillColor(252, 251, 255);
        doc.rect(margin, cy, contentW, rowH, 'F');
      }
      doc.setDrawColor(238, 234, 248);
      doc.rect(margin, cy, contentW, rowH, 'S');

      let rx = margin + 1.5;
      for (let i = 0; i < row.length; i++) {
        doc.text(cellLines[i], rx, cy + 3.8);
        rx += colWidths[i];
      }
      cy += rowH;
    }

    return cy + 3;
  };

  // --- Cover / Summary Page ---
  let startedFirstPage = false;
  if (includeSummary) {
    startedFirstPage = true;
    // Brand header band
    doc.setFillColor(113, 56, 232);
    doc.rect(0, 0, pageW, 34, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.setTextColor(255, 255, 255);
    doc.text('Capybara Engineering Graphics', margin, 15);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.setTextColor(235, 226, 255);
    doc.text('Batch OCR Structured Output Report (1:1 Traceable Edition)', margin, 23);
    doc.setFontSize(8.5);
    doc.text(sanitizePdfText(`Schema v${BATCH_OCR_SCHEMA_VERSION}  |  Exported ${exportedAt}`), margin, 29);

    let y = 44;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(32, 32, 51);
    doc.text(sanitizePdfText(job.name), margin, y);
    y += 6;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(110, 106, 132);
    doc.text(
      sanitizePdfText(
        `Batch ID: ${job.batch_id}   |   Provider: ${job.settings.primary_provider}   |   Mode: ${job.settings.operating_mode}`
      ),
      margin,
      y
    );
    y += 10;

    // Count Summary Cards
    const cardData: Array<{ label: string; value: number; rgb: [number, number, number] }> = [
      { label: 'Total Outputs (N)', value: counts.total, rgb: [113, 56, 232] },
      { label: 'Validated', value: counts.validated, rgb: [16, 145, 92] },
      { label: 'Needs Review', value: counts.needs_review, rgb: [198, 120, 12] },
      { label: 'Failed', value: counts.failed, rgb: [195, 42, 65] },
    ];
    const cardGap = 4;
    const cardW = (contentW - cardGap * 3) / 4;
    cardData.forEach((c, idx) => {
      const cx = margin + idx * (cardW + cardGap);
      doc.setFillColor(248, 247, 252);
      doc.setDrawColor(225, 219, 242);
      doc.roundedRect(cx, y, cardW, 18, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(15);
      doc.setTextColor(c.rgb[0], c.rgb[1], c.rgb[2]);
      doc.text(String(c.value), cx + 4, y + 9.5);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 96, 120);
      doc.text(c.label, cx + 4, y + 14.5);
    });
    y += 24;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(counts.invariant_ok ? 16 : 195, counts.invariant_ok ? 145 : 42, counts.invariant_ok ? 92 : 65);
    doc.text(
      counts.invariant_ok
        ? `1:1 Output Guarantee Verified: ${records.length} input question(s) -> ${records.length} distinct output section(s).`
        : 'Warning: Batch count invariant mismatch detected.',
      margin,
      y
    );
    y += 8;

    // Table of Contents
    y = drawSectionHeading(`Index of ${orderedRecords.length} Distinct Question Outputs`, y);
    const tocRows = orderedRecords.map((r) => [
      r.question_id,
      r.source.filename + (r.source.page_number ? ` (p.${r.source.page_number})` : ''),
      r.extraction.object_type,
      r.validation.overall_status.toUpperCase(),
      r.review.review_status.toUpperCase(),
      r.processing.latency_ms !== null ? `${r.processing.latency_ms}ms` : '-',
    ]);
    drawSimpleTable(
      ['ID', 'Source Image / PDF Page', 'Type', 'Validation', 'Review', 'Latency'],
      [20, 74, 18, 28, 24, 18],
      tocRows,
      y
    );
  }

  // --- Exactly N Distinct Output Sections (1 fresh page minimum per question, strictly in order) ---
  orderedRecords.forEach((rec, idx) => {
    if (startedFirstPage || idx > 0) {
      doc.addPage();
    }
    startedFirstPage = true;

    const [sr, sg, sb] = statusRgb(rec.validation.overall_status);
    // Question Header Bar
    doc.setFillColor(246, 243, 253);
    doc.setDrawColor(218, 206, 246);
    doc.rect(margin, margin, contentW, 18, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(78, 36, 168);
    doc.text(`${rec.question_id}  (${idx + 1} of ${records.length})`, margin + 4, margin + 7.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(sr, sg, sb);
    const badgeText = `${rec.validation.overall_status.toUpperCase()}  |  TYPE: ${rec.extraction.object_type}`;
    doc.text(badgeText, pageW - margin - 4, margin + 7.5, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(95, 92, 118);
    const srcParts = [
      `Source: ${rec.source.filename}`,
      rec.source.page_number ? `PDF Page ${rec.source.page_number}` : null,
      rec.source.source_pdf_filename ? `from ${rec.source.source_pdf_filename}` : null,
      rec.source.width_px && rec.source.height_px ? `${rec.source.width_px}x${rec.source.height_px}px` : null,
      rec.source.image_hash ? `sha256:${rec.source.image_hash.slice(0, 10)}` : null,
    ].filter(Boolean);
    doc.text(sanitizePdfText(srcParts.join('  |  ')), margin + 4, margin + 13.5);

    let y = margin + 23;

    // Duplicate Notice if applicable
    if (rec.source.is_duplicate) {
      doc.setFillColor(255, 248, 230);
      doc.setDrawColor(235, 195, 105);
      doc.rect(margin, y, contentW, 7, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(168, 98, 8);
      doc.text(
        sanitizePdfText(
          `Duplicate Hash Detected: matches ${rec.source.duplicate_of_question_id || 'another item'} (disposition: ${rec.source.duplicate_disposition})`
        ),
        margin + 3,
        y + 4.7
      );
      y += 10;
    }

    // Embedded Full-Quality Source Image
    const imgUrl = imagesMap[rec.question_id];
    if (includeImages && imgUrl && imgUrl.startsWith('data:image/')) {
      try {
        const format = detectJsPdfImageFormat(imgUrl);
        const rawW = rec.source.width_px || 800;
        const rawH = rec.source.height_px || 600;
        const maxImgW = contentW;
        const maxImgH = 82;
        const ratio = Math.min(maxImgW / Math.max(1, rawW), maxImgH / Math.max(1, rawH));
        const drawW = rawW * ratio;
        const drawH = rawH * ratio;
        y = ensureSpace(y, drawH + 8);
        doc.setDrawColor(225, 219, 242);
        doc.rect(margin + (contentW - drawW) / 2 - 0.5, y - 0.5, drawW + 1, drawH + 1, 'S');
        doc.addImage(imgUrl, format, margin + (contentW - drawW) / 2, y, drawW, drawH, undefined, 'NONE');
        y += drawH + 5;
      } catch {
        y = drawWrappedText('[Source image could not be embedded in PDF]', y, 8, [160, 80, 80]);
      }
    }

    // Error Banner if Failed
    if (rec.processing.error_message) {
      y = drawSectionHeading('Processing Error Details', y);
      y = drawWrappedText(
        `[${rec.processing.error_code || 'ERROR'}] ${rec.processing.error_message}`,
        y,
        9,
        [185, 32, 55]
      );
    }

    // Problem Statement
    y = drawSectionHeading(
      `Problem Statement${rec.extraction.question_number.value ? ` (Q.${rec.extraction.question_number.value})` : ''}`,
      y
    );
    y = drawWrappedText(
      rec.extraction.question_text.value || '(No readable question text extracted)',
      y,
      9.5,
      [28, 28, 48]
    );

    // Required Task
    if (rec.extraction.required_task.value) {
      y = drawSectionHeading('Required Task', y);
      y = drawWrappedText(rec.extraction.required_task.value, y, 9, [32, 32, 51]);
    }

    // Embedded Crisp Vector Engineering Drawing Sketch (Portrait report mode)
    const inlineSolution = solveBatchRecordForSketch(rec);
    if (inlineSolution.ready) {
      y = drawSectionHeading(`Orthographic Engineering Sketch (${inlineSolution.topicLabel})`, y);
      const sketchH = inlineSolution.kind === 'PLANE' ? 68 : 64;
      y = ensureSpace(y, sketchH + 4);
      drawBatchSketchInBox(doc, { x: margin, y, w: contentW, h: sketchH }, inlineSolution, {
        compact: true,
      });
      y += sketchH + 4;
    }

    // Dimensions Table
    if (rec.extraction.dimensions.length > 0) {
      y = drawSectionHeading(`Dimensions (${rec.extraction.dimensions.length})`, y);
      y = drawSimpleTable(
        ['Label', 'Value', 'Unit', 'Status', 'Origin'],
        [62, 22, 22, 32, 44],
        rec.extraction.dimensions.map((d) => [
          d.label,
          d.value !== null ? String(d.value) : 'missing',
          d.unit,
          d.status,
          d.origin,
        ]),
        y
      );
    }

    // Angles Table
    if (rec.extraction.angles.length > 0) {
      y = drawSectionHeading(`Angles (${rec.extraction.angles.length})`, y);
      y = drawSimpleTable(
        ['Label', 'Degrees', 'Plane', 'Type', 'Status'],
        [68, 24, 24, 30, 36],
        rec.extraction.angles.map((a) => [
          a.label,
          a.value_deg !== null ? `${a.value_deg} deg` : 'missing',
          a.reference_plane,
          a.angle_type,
          a.status,
        ]),
        y
      );
    }

    // Symbols Table
    if (rec.extraction.symbols.length > 0) {
      y = drawSectionHeading(`Symbols (${rec.extraction.symbols.length})`, y);
      y = drawSimpleTable(
        ['Symbol', 'Literal Observation', 'Inferred Meaning', 'Status'],
        [24, 58, 66, 34],
        rec.extraction.symbols.map((s) => [
          s.raw_symbol,
          s.literal_meaning || '-',
          s.inferred_meaning || '-',
          s.status,
        ]),
        y
      );
    }

    // Projection Info & Constraints
    if (
      rec.extraction.projection_information.length > 0 ||
      rec.extraction.geometric_constraints.length > 0
    ) {
      y = drawSectionHeading('Projection Information & Constraints', y);
      const rows = [
        ...rec.extraction.projection_information.map((p) => [
          p.category,
          p.raw_text,
          p.normalized_value || '-',
        ]),
        ...rec.extraction.geometric_constraints.map((c) => [
          'constraint',
          c.description,
          c.status,
        ]),
      ];
      y = drawSimpleTable(['Category', 'Description / Raw Text', 'Normalized / Status'], [34, 102, 46], rows, y);
    }

    // Missing Information
    if (rec.extraction.missing_information.length > 0) {
      y = drawSectionHeading('Missing / Ambiguous Information', y);
      for (const item of rec.extraction.missing_information) {
        y = drawWrappedText(`* ${item}`, y, 8.5, [168, 98, 8]);
      }
    }

    // Engineering Checks & Disagreements
    const nonPassChecks = rec.validation.engineering_checks.filter((c) => c.severity !== 'pass');
    if (nonPassChecks.length > 0 || rec.validation.field_disagreements.length > 0) {
      y = drawSectionHeading('Validation Checks & Cross-Model Disagreements', y);
      const rows: string[][] = [
        ...nonPassChecks.map((c) => [c.severity.toUpperCase(), c.code, c.message]),
        ...rec.validation.field_disagreements.map((d) => [
          'DIFF',
          d.field_path,
          `${d.primary_provider}: ${d.primary_value} vs ${d.secondary_provider}: ${d.secondary_value}`,
        ]),
      ];
      y = drawSimpleTable(['Level', 'Code / Field', 'Details'], [20, 48, 114], rows, y);
    }

    // Processing & Audit Metadata Footer Block
    y = drawSectionHeading('Extraction & Audit Metadata', y);
    y = drawSimpleTable(
      ['Provider', 'Model', 'Mode', 'Attempts', 'Latency', 'Reviewed'],
      [34, 34, 24, 22, 24, 44],
      [
        [
          rec.processing.provider || '-',
          rec.processing.model || '-',
          rec.processing.operating_mode,
          `${rec.processing.attempt_count}/${rec.processing.max_attempts}`,
          rec.processing.latency_ms !== null ? `${rec.processing.latency_ms}ms` : '-',
          `${rec.review.review_status}${rec.review.corrected_by_user ? ' (edited)' : ''}`,
        ],
      ],
      y
    );

    if (rec.review.reviewer_note) {
      drawWrappedText(`Reviewer Note: ${rec.review.reviewer_note}`, y, 8, [90, 85, 115]);
    }
  });

  // --- Stamp Page Numbers Across All Pages ---
  const totalPdfPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPdfPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(232, 228, 245);
    doc.setLineWidth(0.2);
    doc.line(margin, pageH - 12, pageW - margin, pageH - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(125, 120, 145);
    doc.text(
      sanitizePdfText(`Capybara Batch OCR Output  |  ${job.batch_id}  |  ${records.length} Distinct Question(s)`),
      margin,
      pageH - 7.5
    );
    doc.text(`Page ${p} of ${totalPdfPages}`, pageW - margin, pageH - 7.5, { align: 'right' });
  }

  return doc;
}

export function generateBatchPdfArrayBuffer(
  job: BatchJob,
  records: BatchOcrRecord[],
  imagesMap: Record<string, string>,
  options?: PdfExportOptions
): ArrayBuffer {
  const doc = buildBatchPdfDocument(job, records, imagesMap, options);
  return doc.output('arraybuffer');
}

export function downloadBatchPdfReport(
  job: BatchJob,
  records: BatchOcrRecord[],
  imagesMap: Record<string, string>,
  options?: PdfExportOptions
): void {
  const mode: BatchPdfMode = options?.pdfMode ?? 'sketch_sheets';
  const doc = buildBatchPdfDocument(job, records, imagesMap, { ...options, pdfMode: mode });
  const safeId = job.batch_id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const suffix = mode === 'sketch_sheets' ? 'drawing_sheets' : 'outputs';
  const filename = options?.onlyCompletedOrValidated
    ? `${safeId}_${records.length}_${suffix}_partial.pdf`
    : `${safeId}_${records.length}_${suffix}.pdf`;
  doc.save(filename);
}

export function downloadSingleQuestionPdf(
  job: BatchJob,
  record: BatchOcrRecord,
  imageDataUrl: string | undefined,
  pdfMode: BatchPdfMode = 'sketch_sheets'
): void {
  const doc = buildBatchPdfDocument(
    job,
    [record],
    imageDataUrl ? { [record.question_id]: imageDataUrl } : {},
    {
      pdfMode,
      includeSummaryPage: false,
      includeSourceImages: true,
      singleRecordOnly: true,
    }
  );
  const safeBatch = job.batch_id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeQ = record.question_id.replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`${safeBatch}_${safeQ}_${pdfMode === 'sketch_sheets' ? 'drawing' : 'report'}.pdf`);
}
