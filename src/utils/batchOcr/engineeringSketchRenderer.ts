/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { type jsPDF } from 'jspdf';
import { type BatchOcrRecord } from '../../types/batchOcr.ts';
import { type ComputedLine } from '../../types/lines.ts';
import { type ComputedPlane, type Point2D } from '../../types/planes.ts';
import { type ComputedPoint, type HpRelation, type VpRelation } from '../../types/projection.ts';
import { type NormalizedConstraintModel } from '../../types/masterLines.ts';
import { detectEngineeringTopic, parsePlaneQuestion } from '../planeQuestionParser.ts';
import { computePlaneProjection } from '../planesGeometryEngine.ts';
import {
  normalizeMasterOcrText,
  parseTextToNormalizedModel,
  solveNormalizedModel,
} from '../straightLineMasterSolver.ts';
import { computePointCoordinates, POINT_COLORS } from '../projectionMath.ts';

export type SketchKind = 'LINE' | 'PLANE' | 'POINT' | 'UNAVAILABLE';

export interface BatchSketchSolution {
  kind: SketchKind;
  topicLabel: string;
  statusLabel: string;
  ready: boolean;
  scaleHint?: string;
  summaryPairs: Array<{ label: string; value: string }>;
  reason?: string;
  missingDetails?: string[];
  warningNote?: string;
  line?: ComputedLine;
  lineModel?: NormalizedConstraintModel;
  plane?: ComputedPlane;
  points?: ComputedPoint[];
}

export interface SketchBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Clean ASCII normalization for PDF labels (keeps subscripts/primes/Greek crisp
 * inside standard PDF WinAnsi Helvetica without '?' glyphs).
 */
export function sanitizeSketchText(input: string | null | undefined): string {
  if (!input) return '';
  return String(input)
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201c\u201d\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '*')
    .replace(/₀/g, '0')
    .replace(/₁/g, '1')
    .replace(/₂/g, '2')
    .replace(/₃/g, '3')
    .replace(/₄/g, '4')
    .replace(/₅/g, '5')
    .replace(/₆/g, '6')
    .replace(/₇/g, '7')
    .replace(/₈/g, '8')
    .replace(/₉/g, '9')
    .replace(/θ/g, 'theta')
    .replace(/Θ/g, 'Theta')
    .replace(/φ|ϕ/g, 'phi')
    .replace(/Φ/g, 'Phi')
    .replace(/α/g, 'alpha')
    .replace(/β/g, 'beta')
    .replace(/γ/g, 'gamma')
    .replace(/Δ|δ/g, 'delta')
    .replace(/Ø|∅/g, 'Dia.')
    .replace(/ø/g, 'dia.')
    .replace(/°/g, ' deg')
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/≠/g, '!=')
    .replace(/±/g, '+/-')
    .replace(/→/g, '->')
    .replace(/×/g, 'x')
    .replace(/÷/g, '/')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, '');
}

function fmtNum(v: number | null | undefined, suffix = ''): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  const rounded = Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1);
  return `${rounded}${suffix}`;
}

/**
 * Deterministic parser for one or multiple Point projection statements.
 * Only succeeds when explicit HP/VP relations are found — never invents values.
 */
export function parsePointsFromText(rawText: string): ComputedPoint[] {
  const cleaned = normalizeMasterOcrText(rawText || '');
  const lower = cleaned.toLowerCase();
  if (!/\bpoint\b/i.test(lower)) return [];

  // Split around "Point X" occurrences to support single or multi-point questions
  const pointHeaderRe = /\bpoint\s+([A-Za-z])\b/gi;
  const matches: Array<{ name: string; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = pointHeaderRe.exec(cleaned)) !== null) {
    matches.push({ name: m[1].toUpperCase(), index: m.index });
  }
  if (matches.length === 0) return [];

  const out: ComputedPoint[] = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index;
    const end = i + 1 < matches.length ? matches[i + 1].index : cleaned.length;
    const seg = cleaned.slice(start, end);
    const segLower = seg.toLowerCase();

    let hpRelation: HpRelation | null = null;
    let distanceHp = 0;
    const aboveMatch = segLower.match(/(\d+(?:\.\d+)?)\s*mm\s+above\s+(?:the\s+)?hp\b/);
    const belowMatch = segLower.match(/(\d+(?:\.\d+)?)\s*mm\s+below\s+(?:the\s+)?hp\b/);
    const onHpMatch = /\b(?:on|in)\s+(?:the\s+)?hp\b/.test(segLower);
    if (aboveMatch) {
      hpRelation = 'ABOVE';
      distanceHp = parseFloat(aboveMatch[1]);
    } else if (belowMatch) {
      hpRelation = 'BELOW';
      distanceHp = parseFloat(belowMatch[1]);
    } else if (onHpMatch) {
      hpRelation = 'ON';
      distanceHp = 0;
    }

    let vpRelation: VpRelation | null = null;
    let distanceVp = 0;
    const frontMatch = segLower.match(/(\d+(?:\.\d+)?)\s*mm\s+in\s*front\s+of\s+(?:the\s+)?vp\b/);
    const behindMatch = segLower.match(/(\d+(?:\.\d+)?)\s*mm\s+behind\s+(?:the\s+)?vp\b/);
    const onVpMatch = /\b(?:on|in)\s+(?:the\s+)?vp\b/.test(segLower);
    if (frontMatch) {
      vpRelation = 'IN_FRONT';
      distanceVp = parseFloat(frontMatch[1]);
    } else if (behindMatch) {
      vpRelation = 'BEHIND';
      distanceVp = parseFloat(behindMatch[1]);
    } else if (onVpMatch) {
      vpRelation = 'ON';
      distanceVp = 0;
    }

    if (hpRelation !== null && vpRelation !== null) {
      const lateralOffset = (out.length - (matches.length - 1) / 2) * 35;
      out.push(
        computePointCoordinates({
          id: `pt_${i + 1}`,
          name: matches[i].name,
          color: POINT_COLORS[i % POINT_COLORS.length],
          hpRelation,
          distanceHp,
          vpRelation,
          distanceVp,
          x: matches.length === 1 ? 0 : lateralOffset,
          showOptionalX: matches.length > 1,
        })
      );
    }
  }

  return out;
}

/**
 * Resolves a BatchOcrRecord into a solvable Engineering Drawing sketch using
 * the app's existing read-only geometry engines (Points, Straight Lines, Planes).
 * Never fabricates a sketch when required geometry is missing or contradictory.
 */
export function solveBatchRecordForSketch(record: BatchOcrRecord): BatchSketchSolution {
  if (record.processing.status === 'failed') {
    return {
      kind: 'UNAVAILABLE',
      topicLabel: 'Processing Failed',
      statusLabel: 'FAILED',
      ready: false,
      summaryPairs: [],
      reason: record.processing.error_message || 'OCR extraction failed for this question.',
      missingDetails: ['Retry OCR or enter the corrected question text in Manual Review.'],
    };
  }

  const text = (record.extraction.question_text.value || '').trim();
  if (!text) {
    return {
      kind: 'UNAVAILABLE',
      topicLabel: record.extraction.object_type,
      statusLabel: 'NO TEXT',
      ready: false,
      summaryPairs: [],
      reason: 'No question statement was extracted from this image/PDF segment.',
      missingDetails: ['Run OCR again with higher resolution or type the question text in Review.'],
    };
  }

  if (record.extraction.object_type === 'SOLID') {
    return {
      kind: 'UNAVAILABLE',
      topicLabel: 'SOLID',
      statusLabel: 'UNSUPPORTED TOPIC',
      ready: false,
      summaryPairs: [],
      reason:
        'Automatic vector orthographic sketching currently supports Points, Straight Lines, and Planes.',
      missingDetails: ['Structured extracted dimensions and source image remain preserved on this sheet.'],
    };
  }

  // 0. If the exact single-question OCR engine (/api/scan-question) already solved a LINE
  //    and the user hasn't modified the extracted text, reuse its exact ComputedLine directly
  //    for bit-for-bit parity with single-question OCR accuracy.
  const singleSol = record.extraction.single_ocr_solution;
  if (
    singleSol?.computed_line &&
    singleSol.topic === 'LINE' &&
    !record.review.corrected_by_user &&
    (!singleSol.raw_text || singleSol.raw_text.trim() === text)
  ) {
    const candidate = singleSol.computed_line as ComputedLine;
    if (
      candidate.aFront &&
      candidate.bFront &&
      candidate.aTop &&
      candidate.bTop &&
      candidate.b1Front &&
      candidate.b2Top &&
      candidate.ht &&
      candidate.vt &&
      Number.isFinite(candidate.trueLength) &&
      singleSol.validation_status !== 'INCONSISTENT_CONSTRAINTS' &&
      singleSol.validation_status !== 'UNDERDETERMINED'
    ) {
      return {
        kind: 'LINE',
        topicLabel: `LINE ${candidate.nameA}${candidate.nameB}`,
        statusLabel:
          singleSol.validation_status === 'MULTIPLE_SOLUTIONS'
            ? 'MULTI-SOL (1ST)'
            : singleSol.validation_status === 'UNCERTAIN_OCR'
            ? 'REVIEW SKETCH'
            : 'SOLVED (OCR PARITY)',
        ready: true,
        summaryPairs: [
          { label: 'True Length (TL)', value: fmtNum(candidate.trueLength, ' mm') },
          { label: 'Front View (EL)', value: fmtNum(candidate.frontViewLength, ' mm') },
          { label: 'Top View (PL)', value: fmtNum(candidate.topViewLength, ' mm') },
          { label: 'End Projectors (DEP)', value: fmtNum(candidate.dep, ' mm') },
          { label: 'theta (HP)', value: fmtNum(candidate.thetaDeg, ' deg') },
          { label: 'phi (VP)', value: fmtNum(candidate.phiDeg, ' deg') },
          { label: 'alpha (FV)', value: fmtNum(candidate.alphaDeg, ' deg') },
          { label: 'beta (TV)', value: fmtNum(candidate.betaDeg, ' deg') },
          {
            label: 'End A',
            value: `Z=${fmtNum(candidate.zA)} mm, Y=${fmtNum(candidate.yA)} mm`,
          },
          {
            label: 'End B',
            value: `Z=${fmtNum(candidate.zB)} mm, Y=${fmtNum(candidate.yB)} mm`,
          },
        ],
        line: candidate,
      };
    }
  }

  // Decide topic from explicit object_type first if unambiguous, otherwise detector
  let detected = detectEngineeringTopic(text);
  if (
    record.extraction.object_type === 'PLANE' ||
    record.extraction.object_type === 'LINE' ||
    record.extraction.object_type === 'POINT'
  ) {
    // Trust text detector for strong plane/point keywords, else honor explicit type
    if (detected === 'LINE' && record.extraction.object_type === 'POINT') {
      detected = 'POINT';
    } else if (detected === 'LINE' && record.extraction.object_type === 'PLANE') {
      detected = 'PLANE';
    }
  }

  // 1. PLANE projection (3-Stage Change of Position)
  if (detected === 'PLANE') {
    try {
      const parsed = parsePlaneQuestion(text);
      if (parsed.missingFields.length > 0) {
        return {
          kind: 'UNAVAILABLE',
          topicLabel: 'PLANE',
          statusLabel: 'INCOMPLETE',
          ready: false,
          summaryPairs: [],
          reason: 'Plane question is missing essential dimensions required for an accurate sketch.',
          missingDetails: parsed.missingFields,
        };
      }
      const computed = computePlaneProjection(parsed.input);
      if (!computed.isValid || computed.stages.length === 0) {
        return {
          kind: 'UNAVAILABLE',
          topicLabel: 'PLANE',
          statusLabel: computed.validationStatus,
          ready: false,
          summaryPairs: [],
          reason: computed.validationMessages[0] || 'Plane constraints could not be solved.',
          missingDetails:
            computed.clarificationQuestions.length > 0
              ? computed.clarificationQuestions
              : computed.validationMessages,
        };
      }
      const warningNote =
        parsed.warnings.length > 0 ? parsed.warnings.join(' ') : undefined;
      return {
        kind: 'PLANE',
        topicLabel: `PLANE - ${computed.summary.shapeName}`,
        statusLabel: '3-STAGE SOLVED',
        ready: true,
        summaryPairs: [
          { label: 'Shape', value: computed.summary.shapeName },
          { label: 'Method', value: 'Change of Position' },
          { label: 'Area', value: fmtNum(computed.summary.trueAreaMm2, ' mm^2') },
          { label: 'Perimeter', value: fmtNum(computed.summary.truePerimeterMm, ' mm') },
          { label: 'theta (HP)', value: fmtNum(computed.summary.effectiveThetaDeg, ' deg') },
          { label: 'phi (VP)', value: fmtNum(computed.summary.effectivePhiDeg, ' deg') },
          ...(computed.summary.apparentAngleDeg !== null
            ? [{ label: 'Apparent Angle', value: fmtNum(computed.summary.apparentAngleDeg, ' deg') }]
            : []),
          { label: 'Resting On', value: `${computed.input.restingOn} (${computed.input.restingFeature})` },
        ],
        warningNote,
        plane: computed,
      };
    } catch (err: any) {
      return {
        kind: 'UNAVAILABLE',
        topicLabel: 'PLANE',
        statusLabel: 'SOLVER ERROR',
        ready: false,
        summaryPairs: [],
        reason: err?.message || 'Unexpected error computing plane projection.',
      };
    }
  }

  // 2. POINT projection
  if (detected === 'POINT') {
    const pts = parsePointsFromText(text);
    if (pts.length > 0) {
      return {
        kind: 'POINT',
        topicLabel: pts.length > 1 ? `POINTS (${pts.length})` : `POINT ${pts[0].name}`,
        statusLabel: 'SOLVED',
        ready: true,
        summaryPairs: pts.slice(0, 6).map((p) => ({
          label: `Point ${p.name}`,
          value: `FV: ${p.frontViewDesc} | TV: ${p.topViewDesc}`,
        })),
        points: pts,
      };
    }
    return {
      kind: 'UNAVAILABLE',
      topicLabel: 'POINT',
      statusLabel: 'INCOMPLETE',
      ready: false,
      summaryPairs: [],
      reason: 'Could not extract explicit HP and VP distances for the point(s).',
      missingDetails: [
        'Expected wording such as "Point A is 30 mm above HP and 40 mm in front of VP".',
      ],
    };
  }

  // 3. STRAIGHT LINE projection (Rotating Line Method)
  try {
    const cleaned = normalizeMasterOcrText(text);
    const model = parseTextToNormalizedModel(cleaned, 'OCR');
    const solved = solveNormalizedModel(model);
    const candidate = solved.candidate_solutions[0];
    if (
      !candidate ||
      solved.validation_status === 'INCONSISTENT_CONSTRAINTS' ||
      solved.validation_status === 'UNDERDETERMINED'
    ) {
      return {
        kind: 'UNAVAILABLE',
        topicLabel: 'LINE',
        statusLabel: solved.validation_status,
        ready: false,
        summaryPairs: [],
        reason:
          solved.contradiction_explanation ||
          solved.missing_constraints_explanation ||
          solved.validation_messages[0] ||
          'Straight-line question needs more explicit constraints before sketching.',
        missingDetails: solved.validation_messages.slice(0, 4),
      };
    }

    return {
      kind: 'LINE',
      topicLabel: `LINE ${candidate.nameA}${candidate.nameB}`,
      statusLabel:
        solved.validation_status === 'MULTIPLE_SOLUTIONS'
          ? 'MULTI-SOL (1ST)'
          : solved.validation_status === 'UNCERTAIN_OCR'
          ? 'REVIEW SKETCH'
          : 'SOLVED',
      ready: true,
      warningNote:
        solved.validation_status !== 'VALID'
          ? solved.validation_messages[0] || undefined
          : undefined,
      summaryPairs: [
        { label: 'True Length (TL)', value: fmtNum(candidate.trueLength, ' mm') },
        { label: 'Front View (EL)', value: fmtNum(candidate.frontViewLength, ' mm') },
        { label: 'Top View (PL)', value: fmtNum(candidate.topViewLength, ' mm') },
        { label: 'End Projectors (DEP)', value: fmtNum(candidate.dep, ' mm') },
        { label: 'theta (HP)', value: fmtNum(candidate.thetaDeg, ' deg') },
        { label: 'phi (VP)', value: fmtNum(candidate.phiDeg, ' deg') },
        { label: 'alpha (FV)', value: fmtNum(candidate.alphaDeg, ' deg') },
        { label: 'beta (TV)', value: fmtNum(candidate.betaDeg, ' deg') },
        {
          label: 'End A',
          value: `Z=${fmtNum(candidate.zA)} mm, Y=${fmtNum(candidate.yA)} mm`,
        },
        {
          label: 'End B',
          value: `Z=${fmtNum(candidate.zB)} mm, Y=${fmtNum(candidate.yB)} mm`,
        },
      ],
      line: candidate,
      lineModel: solved,
    };
  } catch (err: any) {
    return {
      kind: 'UNAVAILABLE',
      topicLabel: 'LINE',
      statusLabel: 'SOLVER ERROR',
      ready: false,
      summaryPairs: [],
      reason: err?.message || 'Unexpected error computing straight-line projection.',
    };
  }
}

// ============================================================================
// Pure Vector CAD Primitives for jsPDF
// ============================================================================

function setDash(doc: jsPDF, pattern: number[]): void {
  const anyDoc = doc as unknown as {
    setLineDashPattern?: (arr: number[], phase: number) => void;
  };
  if (typeof anyDoc.setLineDashPattern === 'function') {
    anyDoc.setLineDashPattern(pattern, 0);
  }
}

function drawPolyArc(
  doc: jsPDF,
  cx: number,
  cy: number,
  r: number,
  startDegMath: number,
  endDegMath: number,
  steps = 36
): void {
  if (!Number.isFinite(r) || r <= 0.2) return;
  let diff = endDegMath - startDegMath;
  while (diff > 180) diff -= 360;
  while (diff < -180) diff += 360;
  const count = Math.max(8, Math.round((Math.abs(diff) / 360) * steps * 2));
  let prevX = cx + r * Math.cos((startDegMath * Math.PI) / 180);
  let prevY = cy - r * Math.sin((startDegMath * Math.PI) / 180);
  for (let i = 1; i <= count; i++) {
    const ang = ((startDegMath + (diff * i) / count) * Math.PI) / 180;
    const nx = cx + r * Math.cos(ang);
    const ny = cy - r * Math.sin(ang);
    doc.line(prevX, prevY, nx, ny);
    prevX = nx;
    prevY = ny;
  }
}

function drawArrowhead(
  doc: jsPDF,
  tipX: number,
  tipY: number,
  fromX: number,
  fromY: number,
  size = 1.6
): void {
  const dx = tipX - fromX;
  const dy = tipY - fromY;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const wing = size * 0.42;
  doc.triangle(
    tipX,
    tipY,
    tipX - ux * size + px * wing,
    tipY - uy * size + py * wing,
    tipX - ux * size - px * wing,
    tipY - uy * size - py * wing,
    'F'
  );
}

function drawDimensionVertical(
  doc: jsPDF,
  x: number,
  y1: number,
  y2: number,
  label: string,
  offsetX: number,
  fontSize = 6
): void {
  if (Math.abs(y2 - y1) < 2.5) return;
  const dx = x + offsetX;
  setDash(doc, []);
  doc.setDrawColor(100, 116, 139);
  doc.setFillColor(100, 116, 139);
  doc.setLineWidth(0.16);
  // Extension lines
  const dir = offsetX >= 0 ? 1 : -1;
  doc.line(x + dir * 1.2, y1, dx + dir * 1.4, y1);
  doc.line(x + dir * 1.2, y2, dx + dir * 1.4, y2);
  // Dimension line
  doc.line(dx, y1, dx, y2);
  drawArrowhead(doc, dx, y1, dx, y2, 1.4);
  drawArrowhead(doc, dx, y2, dx, y1, 1.4);
  // Label
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(fontSize);
  doc.setTextColor(71, 85, 105);
  const midY = (y1 + y2) / 2;
  doc.text(sanitizeSketchText(label), dx + (dir > 0 ? 1.4 : -1.4), midY + 1, {
    align: dir > 0 ? 'left' : 'right',
  });
}

function drawPolygonFilled(
  doc: jsPDF,
  pts: Array<{ x: number; y: number }>,
  fillRgb: [number, number, number]
): void {
  if (pts.length < 3) return;
  const anyDoc = doc as unknown as {
    lines?: (
      lines: number[][],
      x: number,
      y: number,
      scale?: number[],
      style?: string,
      closed?: boolean
    ) => void;
  };
  if (typeof anyDoc.lines === 'function') {
    const segs: number[][] = [];
    for (let i = 1; i < pts.length; i++) {
      segs.push([pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y]);
    }
    doc.setFillColor(fillRgb[0], fillRgb[1], fillRgb[2]);
    anyDoc.lines(segs, pts[0].x, pts[0].y, [1, 1], 'F', true);
  }
}

function drawXyLine(
  doc: jsPDF,
  x1: number,
  x2: number,
  y: number,
  fontSize = 8
): void {
  setDash(doc, []);
  doc.setDrawColor(20, 24, 42);
  doc.setLineWidth(0.55);
  doc.line(x1, y, x2, y);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(fontSize);
  doc.setTextColor(20, 24, 42);
  doc.text('X', x1 - 2.2, y + 1.2, { align: 'right' });
  doc.text('Y', x2 + 2.2, y + 1.2, { align: 'left' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(Math.max(5.5, fontSize - 2.2));
  doc.setTextColor(96, 53, 181);
  doc.text('VP (Front View)', x1 + 1.5, y - 2);
  doc.setTextColor(15, 118, 110);
  doc.text('HP (Top View)', x1 + 1.5, y + 4.2);
}

/**
 * Draws the standard ISO Engineering Drawing First-Angle Projection Symbol
 * (truncated cone elevation + concentric end-view circles).
 */
export function drawFirstAngleSymbol(
  doc: jsPDF,
  cx: number,
  cy: number,
  size = 5
): void {
  const rLarge = size * 0.52;
  const rSmall = size * 0.28;
  const leftX = cx - size * 1.45;
  const rightX = cx - size * 0.2;
  const circleX = cx + size * 0.85;

  // Centerlines (dash-dot style simulated)
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.15);
  setDash(doc, [2.2, 0.8, 0.4, 0.8]);
  doc.line(leftX - 1.5, cy, circleX + rLarge + 1.5, cy);
  doc.line(circleX, cy - rLarge - 1.2, circleX, cy + rLarge + 1.2);
  setDash(doc, []);

  // Trapezoid (side view of frustum)
  doc.setDrawColor(30, 32, 51);
  doc.setLineWidth(0.28);
  doc.line(leftX, cy - rSmall, rightX, cy - rLarge);
  doc.line(leftX, cy + rSmall, rightX, cy + rLarge);
  doc.line(leftX, cy - rSmall, leftX, cy + rSmall);
  doc.line(rightX, cy - rLarge, rightX, cy + rLarge);

  // Concentric circles (end view)
  doc.circle(circleX, cy, rLarge, 'S');
  doc.circle(circleX, cy, rSmall, 'S');
}

/**
 * Draws authentic A4 Engineering Sheet double border with subtle zone marks.
 */
export function drawEngineeringBorder(
  doc: jsPDF,
  pageW: number,
  pageH: number,
  margin = 8
): void {
  setDash(doc, []);
  // Outer thick border
  doc.setDrawColor(30, 32, 51);
  doc.setLineWidth(0.55);
  doc.rect(margin, margin, pageW - margin * 2, pageH - margin * 2, 'S');

  // Inner thin frame
  const inset = 1.6;
  doc.setLineWidth(0.18);
  doc.setDrawColor(95, 98, 120);
  doc.rect(
    margin + inset,
    margin + inset,
    pageW - (margin + inset) * 2,
    pageH - (margin + inset) * 2,
    'S'
  );

  // Centering tick marks & zone ticks
  const cols = 4;
  const rows = 3;
  const innerW = pageW - margin * 2;
  const innerH = pageH - margin * 2;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.2);
  doc.setTextColor(120, 122, 145);

  for (let c = 1; c < cols; c++) {
    const x = margin + (innerW * c) / cols;
    doc.line(x, margin, x, margin + inset);
    doc.line(x, pageH - margin - inset, x, pageH - margin);
  }
  for (let c = 0; c < cols; c++) {
    const x = margin + (innerW * (c + 0.5)) / cols;
    doc.text(String(c + 1), x, margin - 1.5, { align: 'center' });
    doc.text(String(c + 1), x, pageH - margin + 3.2, { align: 'center' });
  }
  const rowLetters = ['A', 'B', 'C'];
  for (let r = 1; r < rows; r++) {
    const y = margin + (innerH * r) / rows;
    doc.line(margin, y, margin + inset, y);
    doc.line(pageW - margin - inset, y, pageW - margin, y);
  }
  for (let r = 0; r < rows; r++) {
    const y = margin + (innerH * (r + 0.5)) / rows;
    doc.text(rowLetters[r], margin - 2.6, y + 0.8, { align: 'center' });
    doc.text(rowLetters[r], pageW - margin + 2.6, y + 0.8, { align: 'center' });
  }
}

/**
 * Draws the subtle engineering drafting paper grid inside a drawing canvas box.
 */
function drawDraftingGrid(doc: jsPDF, box: SketchBox, stepMm = 10): void {
  setDash(doc, []);
  doc.setFillColor(255, 255, 255);
  doc.rect(box.x, box.y, box.w, box.h, 'F');
  doc.setDrawColor(240, 241, 248);
  doc.setLineWidth(0.1);
  for (let x = box.x + stepMm; x < box.x + box.w; x += stepMm) {
    doc.line(x, box.y, x, box.y + box.h);
  }
  for (let y = box.y + stepMm; y < box.y + box.h; y += stepMm) {
    doc.line(box.x, y, box.x + box.w, y);
  }
  doc.setDrawColor(218, 220, 235);
  doc.setLineWidth(0.22);
  doc.rect(box.x, box.y, box.w, box.h, 'S');
}

// ============================================================================
// 1. STRAIGHT LINE VECTOR SKETCH (Rotating Line Method + Traces)
// ============================================================================

function drawLineSketch(
  doc: jsPDF,
  box: SketchBox,
  line: ComputedLine,
  compact: boolean
): void {
  drawDraftingGrid(doc, box, compact ? 8 : 10);

  const pts: Array<{ x: number; y: number }> = [
    { x: line.aFront.x, y: line.aFront.y },
    { x: line.bFront.x, y: line.bFront.y },
    { x: line.aTop.x, y: line.aTop.y },
    { x: line.bTop.x, y: line.bTop.y },
    { x: line.b1Front.x, y: line.b1Front.y },
    { x: line.b2Top.x, y: line.b2Top.y },
    { x: line.aFront.x, y: 0 },
    { x: line.bFront.x, y: 0 },
  ];

  // Include HT/VT only if reasonably close to the line segment so scale stays large & readable
  const spanRef = Math.max(40, line.trueLength, line.dep);
  const htInRange =
    line.ht.exists &&
    Math.abs(line.ht.groundProj.x) <= spanRef * 2.2 &&
    Math.abs(line.ht.traceProj.y) <= spanRef * 2.2;
  const vtInRange =
    line.vt.exists &&
    Math.abs(line.vt.groundProj.x) <= spanRef * 2.2 &&
    Math.abs(line.vt.traceProj.y) <= spanRef * 2.2;

  if (htInRange) {
    pts.push({ x: line.ht.groundProj.x, y: 0 });
    pts.push({ x: line.ht.traceProj.x, y: line.ht.traceProj.y });
  }
  if (vtInRange) {
    pts.push({ x: line.vt.groundProj.x, y: 0 });
    pts.push({ x: line.vt.traceProj.y === 0 ? line.vt.traceProj.x : line.vt.traceProj.x, y: line.vt.traceProj.y });
  }

  let minX = Math.min(...pts.map((p) => p.x));
  let maxX = Math.max(...pts.map((p) => p.x));
  let minY = Math.min(...pts.map((p) => p.y), -12);
  let maxY = Math.max(...pts.map((p) => p.y), 12);
  const rawW = Math.max(20, maxX - minX);
  const rawH = Math.max(20, maxY - minY);

  const padX = compact ? 14 : 24;
  const padY = compact ? 9 : 14;
  const availW = Math.max(20, box.w - padX * 2);
  const availH = Math.max(20, box.h - padY * 2);
  const scale = Math.min(availW / rawW, availH / rawH, compact ? 1.8 : 2.6);

  const drawW = rawW * scale;
  const drawH = rawH * scale;
  const offX = box.x + (box.w - drawW) / 2 - minX * scale;
  const xyY = box.y + (box.h - drawH) / 2 + maxY * scale;

  const sx = (mx: number) => offX + mx * scale;
  const sy = (my: number) => xyY - my * scale;

  // XY line
  const xyLeft = Math.max(box.x + 8, sx(minX) - (compact ? 6 : 14));
  const xyRight = Math.min(box.x + box.w - 8, sx(maxX) + (compact ? 8 : 16));
  drawXyLine(doc, xyLeft, xyRight, xyY, compact ? 7 : 8.5);

  const aFx = sx(line.aFront.x);
  const aFy = sy(line.aFront.y);
  const bFx = sx(line.bFront.x);
  const bFy = sy(line.bFront.y);
  const aTx = sx(line.aTop.x);
  const aTy = sy(line.aTop.y);
  const bTx = sx(line.bTop.x);
  const bTy = sy(line.bTop.y);
  const b1Fx = sx(line.b1Front.x);
  const b1Fy = sy(line.b1Front.y);
  const b2Tx = sx(line.b2Top.x);
  const b2Ty = sy(line.b2Top.y);

  // Thin vertical end projectors (2H gray)
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.18);
  setDash(doc, [1.5, 1]);
  doc.line(aFx, Math.min(aFy, aTy, xyY), aFx, Math.max(aFy, aTy, xyY));
  doc.line(bFx, Math.min(bFy, bTy, xyY), bFx, Math.max(bFy, bTy, xyY));

  // Horizontal locus lines through a', b', a, b
  const locLeft = xyLeft + 2;
  const locRight = xyRight - 2;
  doc.setDrawColor(124, 58, 237);
  doc.setLineWidth(0.16);
  setDash(doc, [3, 1.2, 0.5, 1.2]);
  if (Math.abs(bFy - aFy) > 1.5) {
    doc.line(locLeft, bFy, locRight, bFy);
    if (!compact) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(5.5);
      doc.setTextColor(109, 40, 217);
      doc.text(`Locus of ${sanitizeSketchText(line.bFront.label)}`, locRight - 1, bFy - 1, {
        align: 'right',
      });
    }
  }
  doc.setDrawColor(13, 148, 136);
  if (Math.abs(bTy - aTy) > 1.5) {
    doc.line(locLeft, bTy, locRight, bTy);
    if (!compact) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(5.5);
      doc.setTextColor(15, 118, 110);
      doc.text(`Locus of ${sanitizeSketchText(line.bTop.label)}`, locRight - 1, bTy + 3.2, {
        align: 'right',
      });
    }
  }
  // Short reference horizontals through a' and a for angles
  doc.setDrawColor(160, 170, 190);
  doc.setLineWidth(0.14);
  setDash(doc, [1.5, 1]);
  doc.line(aFx, aFy, Math.min(locRight, aFx + Math.max(14, line.trueLength * scale * 0.7)), aFy);
  doc.line(aTx, aTy, Math.min(locRight, aTx + Math.max(14, line.trueLength * scale * 0.7)), aTy);

  // True Length construction lines (thin blue dashed)
  if (line.trueLength > 0.5) {
    const showTlFront = Math.hypot(b1Fx - bFx, b1Fy - bFy) > 1.2 || line.thetaDeg > 0.5;
    const showTlTop = Math.hypot(b2Tx - bTx, b2Ty - bTy) > 1.2 || line.phiDeg > 0.5;
    setDash(doc, [2.2, 1]);
    doc.setLineWidth(0.32);
    if (showTlFront && Math.hypot(b1Fx - aFx, b1Fy - aFy) > 1) {
      doc.setDrawColor(37, 99, 235);
      doc.line(aFx, aFy, b1Fx, b1Fy);
      doc.setFillColor(37, 99, 235);
      doc.circle(b1Fx, b1Fy, 0.75, 'F');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(compact ? 5.5 : 6.5);
      doc.setTextColor(29, 78, 216);
      doc.text(sanitizeSketchText(line.b1Front.label), b1Fx + 1.2, b1Fy - 1.2);
      // Midpoint TL label
      if (!compact) {
        doc.text(
          `TL=${fmtNum(line.trueLength)}`,
          (aFx + b1Fx) / 2,
          (aFy + b1Fy) / 2 - 1.6,
          { align: 'center' }
        );
      }
      // Rotation arc (from b1' in FV or centered at a')
      const rFv = Math.hypot(bFx - aFx, bFy - aFy);
      if (Math.abs(line.b1Front.y - line.bFront.y) < 0.1 && Math.abs(b1Fx - bFx) > 1.5 && rFv > 3) {
        const ang1 = (Math.atan2(-(aFy - aFy), b1Fx - aFx) * 180) / Math.PI;
        const ang2 = (Math.atan2(-(bFy - aFy), bFx - aFx) * 180) / Math.PI;
        doc.setLineWidth(0.16);
        doc.setDrawColor(96, 165, 250);
        setDash(doc, [1, 1]);
        drawPolyArc(doc, aFx, aFy, Math.hypot(b1Fx - aFx, b1Fy - aFy), ang1, ang2, 24);
      }
    }
    if (showTlTop && Math.hypot(b2Tx - aTx, b2Ty - aTy) > 1) {
      setDash(doc, [2.2, 1]);
      doc.setLineWidth(0.32);
      doc.setDrawColor(5, 150, 105);
      doc.line(aTx, aTy, b2Tx, b2Ty);
      doc.setFillColor(5, 150, 105);
      doc.circle(b2Tx, b2Ty, 0.75, 'F');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(compact ? 5.5 : 6.5);
      doc.setTextColor(4, 120, 87);
      doc.text(sanitizeSketchText(line.b2Top.label), b2Tx + 1.2, b2Ty + 2.8);
      if (!compact) {
        doc.text(
          `TL=${fmtNum(line.trueLength)}`,
          (aTx + b2Tx) / 2,
          (aTy + b2Ty) / 2 + 3.2,
          { align: 'center' }
        );
      }
    }
  }

  // Angle arcs (theta, phi)
  setDash(doc, []);
  if (!compact && line.thetaDeg > 2 && line.thetaDeg < 89 && Math.hypot(b1Fx - aFx, b1Fy - aFy) > 8) {
    const rArc = Math.min(11, Math.hypot(b1Fx - aFx, b1Fy - aFy) * 0.32);
    const dirSign = b1Fy < aFy ? 1 : -1;
    doc.setDrawColor(37, 99, 235);
    doc.setLineWidth(0.2);
    drawPolyArc(doc, aFx, aFy, rArc, 0, dirSign * line.thetaDeg, 18);
    doc.setFontSize(5.8);
    doc.setTextColor(29, 78, 216);
    doc.text(
      `theta=${fmtNum(line.thetaDeg)}`,
      aFx + rArc + 1.4,
      aFy - dirSign * rArc * 0.38
    );
  }
  if (!compact && line.phiDeg > 2 && line.phiDeg < 89 && Math.hypot(b2Tx - aTx, b2Ty - aTy) > 8) {
    const rArc = Math.min(11, Math.hypot(b2Tx - aTx, b2Ty - aTy) * 0.32);
    const dirSign = b2Ty < aTy ? 1 : -1;
    doc.setDrawColor(5, 150, 105);
    doc.setLineWidth(0.2);
    drawPolyArc(doc, aTx, aTy, rArc, 0, dirSign * line.phiDeg, 18);
    doc.setFontSize(5.8);
    doc.setTextColor(4, 120, 87);
    doc.text(
      `phi=${fmtNum(line.phiDeg)}`,
      aTx + rArc + 1.4,
      aTy - dirSign * rArc * 0.38
    );
  }

  // HT / VT Traces (when in range)
  if (htInRange) {
    const hx = sx(line.ht.traceProj.x);
    const hy = sy(line.ht.traceProj.y);
    const hgx = sx(line.ht.groundProj.x);
    doc.setDrawColor(190, 18, 60);
    doc.setLineWidth(0.18);
    setDash(doc, [1.2, 0.8]);
    doc.line(hgx, xyY, hx, hy);
    setDash(doc, []);
    doc.setFillColor(190, 18, 60);
    doc.circle(hx, hy, 0.9, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.6);
    doc.setTextColor(190, 18, 60);
    doc.text('HT', hx + 1.2, hy + (hy >= xyY ? 2.6 : -1.2));
  }
  if (vtInRange) {
    const vx = sx(line.vt.traceProj.x);
    const vy = sy(line.vt.traceProj.y);
    const vgx = sx(line.vt.groundProj.x);
    doc.setDrawColor(180, 83, 9);
    doc.setLineWidth(0.18);
    setDash(doc, [1.2, 0.8]);
    doc.line(vgx, xyY, vx, vy);
    setDash(doc, []);
    doc.setFillColor(180, 83, 9);
    doc.circle(vx, vy, 0.9, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.6);
    doc.setTextColor(180, 83, 9);
    doc.text('VT', vx + 1.2, vy + (vy >= xyY ? 2.6 : -1.2));
  }

  // Final Bold Projections — HB Front View (a'b') & Top View (ab)
  setDash(doc, []);
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(compact ? 0.65 : 0.9);
  doc.line(aFx, aFy, bFx, bFy);
  doc.line(aTx, aTy, bTx, bTy);

  // Endpoint circles & crisp labels
  const labelFont = compact ? 6.5 : 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(labelFont);

  // Front view points (violet dot)
  doc.setFillColor(96, 53, 181);
  doc.circle(aFx, aFy, compact ? 0.9 : 1.15, 'F');
  doc.circle(bFx, bFy, compact ? 0.9 : 1.15, 'F');
  doc.setTextColor(78, 36, 168);
  doc.text(sanitizeSketchText(line.aFront.label), aFx - 1.8, aFy - 1.4, { align: 'right' });
  doc.text(sanitizeSketchText(line.bFront.label), bFx + 1.8, bFy - 1.4, { align: 'left' });

  // Top view points (teal dot)
  doc.setFillColor(15, 118, 110);
  doc.circle(aTx, aTy, compact ? 0.9 : 1.15, 'F');
  doc.circle(bTx, bTy, compact ? 0.9 : 1.15, 'F');
  doc.setTextColor(15, 118, 110);
  doc.text(sanitizeSketchText(line.aTop.label), aTx - 1.8, aTy + 3.0, { align: 'right' });
  doc.text(sanitizeSketchText(line.bTop.label), bTx + 1.8, bTy + 3.0, { align: 'left' });

  // Dimension ticks for End A & End B heights/depths (non-compact mode)
  if (!compact) {
    if (Math.abs(line.zA) > 0.5) {
      drawDimensionVertical(doc, aFx, xyY, aFy, `${fmtNum(Math.abs(line.zA))}`, -5.5);
    }
    if (Math.abs(line.yA) > 0.5) {
      drawDimensionVertical(doc, aTx, xyY, aTy, `${fmtNum(Math.abs(line.yA))}`, -5.5);
    }
    if (Math.abs(line.zB) > 0.5 && Math.abs(bFx - aFx) > 4) {
      drawDimensionVertical(doc, bFx, xyY, bFy, `${fmtNum(Math.abs(line.zB))}`, 5.5);
    }
    if (Math.abs(line.yB) > 0.5 && Math.abs(bTx - aTx) > 4) {
      drawDimensionVertical(doc, bTx, xyY, bTy, `${fmtNum(Math.abs(line.yB))}`, 5.5);
    }

    // Legend strip in top-right of drawing box
    const legX = box.x + box.w - 3;
    const legY = box.y + 4.8;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.4);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Solid Bold = FV/TV   |   Blue Dash = TL (FV)   |   Green Dash = TL (TV)   |   Scale: Auto-Fit (1:${(1 / Math.max(0.05, scale)).toFixed(2)})`,
      legX,
      legY,
      { align: 'right' }
    );
  }
}

// ============================================================================
// 2. PLANE VECTOR SKETCH (3-Stage Change of Position Orthographic Drawing)
// ============================================================================

function drawPlaneSketch(
  doc: jsPDF,
  box: SketchBox,
  plane: ComputedPlane,
  compact: boolean
): void {
  drawDraftingGrid(doc, box, compact ? 8 : 10);

  const allPts: Point2D[] = [];
  for (const st of plane.stages) {
    allPts.push(...st.topView, ...st.frontView);
    for (const cl of st.constructionLines) {
      allPts.push({ x: cl.x1, y: cl.y1 }, { x: cl.x2, y: cl.y2 });
    }
  }
  if (allPts.length === 0) return;

  const minX = Math.min(...allPts.map((p) => p.x));
  const maxX = Math.max(...allPts.map((p) => p.x));
  const minY = Math.min(...allPts.map((p) => p.y), -10);
  const maxY = Math.max(...allPts.map((p) => p.y), 10);
  const rawW = Math.max(20, maxX - minX);
  const rawH = Math.max(20, maxY - minY);

  const padX = compact ? 10 : 16;
  const padTop = compact ? 8 : 14;
  const padBot = compact ? 7 : 10;
  const availW = Math.max(20, box.w - padX * 2);
  const availH = Math.max(20, box.h - padTop - padBot);
  const scale = Math.min(availW / rawW, availH / rawH, compact ? 1.5 : 2.3);

  const drawW = rawW * scale;
  const drawH = rawH * scale;
  const offX = box.x + (box.w - drawW) / 2 - minX * scale;
  const xyY = box.y + padTop + (availH - drawH) / 2 + maxY * scale;

  const sx = (mx: number) => offX + mx * scale;
  const sy = (my: number) => xyY - my * scale;

  // Continuous XY reference line
  const xyLeft = Math.max(box.x + 6, sx(minX) - 6);
  const xyRight = Math.min(box.x + box.w - 6, sx(maxX) + 6);
  drawXyLine(doc, xyLeft, xyRight, xyY, compact ? 6.8 : 8.2);

  const stageFillTop: [number, number, number] = [232, 248, 245];
  const stageFillFront: [number, number, number] = [242, 236, 254];

  for (const stage of plane.stages) {
    // Stage label above its bounding column
    const stageXs = [...stage.topView, ...stage.frontView].map((p) => p.x);
    const sMinX = Math.min(...stageXs);
    const sMaxX = Math.max(...stageXs);
    const sCenterX = sx((sMinX + sMaxX) / 2);

    if (!compact) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.6);
      doc.setTextColor(78, 36, 168);
      doc.text(`STAGE ${stage.stageNumber}`, sCenterX, box.y + 5.2, { align: 'center' });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(5);
      doc.setTextColor(100, 116, 139);
      const shortSub =
        stage.stageNumber === 1
          ? 'Initial Position'
          : stage.stageNumber === 2
          ? 'Surface Inclined'
          : 'Final Projection';
      doc.text(shortSub, sCenterX, box.y + 8.1, { align: 'center' });
    }

    // 1. Construction lines (projectors, loci, dimension, trace, angle_ref)
    for (const cl of stage.constructionLines) {
      const x1 = sx(cl.x1);
      const y1 = sy(cl.y1);
      const x2 = sx(cl.x2);
      const y2 = sy(cl.y2);
      if (cl.kind === 'PROJECTOR') {
        doc.setDrawColor(170, 180, 198);
        doc.setLineWidth(0.14);
        setDash(doc, [1.2, 0.9]);
      } else if (cl.kind === 'LOCUS') {
        doc.setDrawColor(139, 92, 246);
        doc.setLineWidth(0.14);
        setDash(doc, [2.6, 1, 0.5, 1]);
      } else if (cl.kind === 'TRACE') {
        doc.setDrawColor(190, 18, 60);
        doc.setLineWidth(0.28);
        setDash(doc, [2.5, 1]);
      } else {
        doc.setDrawColor(120, 130, 155);
        doc.setLineWidth(0.16);
        setDash(doc, [1.5, 1]);
      }
      doc.line(x1, y1, x2, y2);
    }

    // 2. Construction arcs & angle arcs
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.14);
    setDash(doc, [1, 1]);
    for (const arc of stage.constructionArcs) {
      drawPolyArc(doc, sx(arc.cx), sy(arc.cy), arc.r * scale, arc.startAngleDeg, arc.endAngleDeg, 24);
    }
    setDash(doc, []);
    doc.setDrawColor(37, 99, 235);
    doc.setLineWidth(0.18);
    for (const aArc of stage.angleArcs) {
      drawPolyArc(
        doc,
        sx(aArc.cx),
        sy(aArc.cy),
        Math.max(4, Math.min(12, aArc.r * scale)),
        aArc.startDeg,
        aArc.endDeg,
        16
      );
      if (!compact && aArc.label) {
        const midRad = (((aArc.startDeg + aArc.endDeg) / 2) * Math.PI) / 180;
        const rr = Math.max(4, Math.min(12, aArc.r * scale)) + 2.4;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.4);
        doc.setTextColor(29, 78, 216);
        doc.text(
          sanitizeSketchText(aArc.label),
          sx(aArc.cx) + rr * Math.cos(midRad),
          sy(aArc.cy) - rr * Math.sin(midRad),
          { align: 'center' }
        );
      }
    }

    // 3. Draw both views (Top View & Front View)
    const drawView = (
      pts: Point2D[],
      hiddenIdx: number[],
      labels: string[],
      isEdgeView: boolean,
      fillRgb: [number, number, number],
      strokeRgb: [number, number, number],
      labelColor: [number, number, number],
      isTop: boolean
    ) => {
      if (pts.length === 0) return;
      const mapped = pts.map((p) => ({ x: sx(p.x), y: sy(p.y) }));
      const hiddenSet = new Set(hiddenIdx);

      // Fill polygon gently when it's not collapsed to an edge line
      if (!isEdgeView && mapped.length >= 3) {
        drawPolygonFilled(doc, mapped, fillRgb);
      }

      // Draw each edge (visible = bold solid, hidden = dashed)
      const n = mapped.length;
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        const isHidden = hiddenSet.has(i);
        doc.setDrawColor(strokeRgb[0], strokeRgb[1], strokeRgb[2]);
        doc.setLineWidth(isEdgeView ? (compact ? 0.55 : 0.78) : isHidden ? 0.3 : compact ? 0.45 : 0.65);
        setDash(doc, isHidden ? [1.6, 1] : []);
        doc.line(mapped[i].x, mapped[i].y, mapped[next].x, mapped[next].y);
      }
      setDash(doc, []);

      // Vertex dots & crisp labels (thin labels on dense 12-pt circles to avoid overlap)
      const step = n >= 10 ? 2 : 1;
      const cx = mapped.reduce((s, p) => s + p.x, 0) / n;
      const cy = mapped.reduce((s, p) => s + p.y, 0) / n;
      doc.setFillColor(strokeRgb[0], strokeRgb[1], strokeRgb[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(compact ? 4.4 : 5.6);
      doc.setTextColor(labelColor[0], labelColor[1], labelColor[2]);

      for (let i = 0; i < n; i++) {
        if (i % step === 0 || n <= 8) {
          doc.circle(mapped[i].x, mapped[i].y, compact ? 0.45 : 0.62, 'F');
        }
        if (i % step !== 0) continue;
        const dx = mapped[i].x - cx;
        const dy = mapped[i].y - cy;
        const len = Math.hypot(dx, dy);
        const push = compact ? 2.0 : 2.6;
        const lx =
          len > 1
            ? mapped[i].x + (dx / len) * push
            : mapped[i].x;
        const ly =
          len > 1
            ? mapped[i].y + (dy / len) * push + (dy >= 0 ? 1.1 : 0.2)
            : mapped[i].y + (isTop ? 2.5 : -1.5);
        doc.text(sanitizeSketchText(labels[i] || ''), lx, ly, { align: 'center' });
      }
    };

    drawView(
      stage.topView,
      stage.hiddenEdgeIndicesTop,
      stage.labelsTop,
      stage.isEdgeViewInTop,
      stageFillTop,
      [15, 118, 110],
      [13, 100, 92],
      true
    );
    drawView(
      stage.frontView,
      stage.hiddenEdgeIndicesFront,
      stage.labelsFront,
      stage.isEdgeViewInFront,
      stageFillFront,
      [78, 36, 168],
      [78, 36, 168],
      false
    );
  }

  if (!compact) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.4);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Purple = Front View (VP)   |   Teal = Top View (HP)   |   Dashed = Hidden / Projector   |   Scale: Auto-Fit`,
      box.x + box.w - 3,
      box.y + box.h - 2.2,
      { align: 'right' }
    );
  }
}

// ============================================================================
// 3. POINTS VECTOR SKETCH (Single or Multi-Point Orthographic Drawing)
// ============================================================================

function drawPointSketch(
  doc: jsPDF,
  box: SketchBox,
  points: ComputedPoint[],
  compact: boolean
): void {
  drawDraftingGrid(doc, box, compact ? 8 : 10);

  const minX = Math.min(...points.map((p) => p.x), -25);
  const maxX = Math.max(...points.map((p) => p.x), 25);
  const minY = Math.min(
    ...points.flatMap((p) => [p.frontViewY, p.topViewY]),
    -20
  );
  const maxY = Math.max(
    ...points.flatMap((p) => [p.frontViewY, p.topViewY]),
    20
  );
  const rawW = Math.max(40, maxX - minX);
  const rawH = Math.max(30, maxY - minY);

  const padX = compact ? 14 : 26;
  const padY = compact ? 10 : 16;
  const scale = Math.min(
    Math.max(20, box.w - padX * 2) / rawW,
    Math.max(20, box.h - padY * 2) / rawH,
    compact ? 1.8 : 2.5
  );

  const drawW = rawW * scale;
  const drawH = rawH * scale;
  const offX = box.x + (box.w - drawW) / 2 - minX * scale;
  const xyY = box.y + (box.h - drawH) / 2 + maxY * scale;
  const sx = (mx: number) => offX + mx * scale;
  const sy = (my: number) => xyY - my * scale;

  drawXyLine(doc, box.x + 10, box.x + box.w - 10, xyY, compact ? 7 : 8.5);

  for (const p of points) {
    const px = sx(p.x);
    const fy = sy(p.frontViewY);
    const ty = sy(p.topViewY);

    // Vertical projector
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.2);
    setDash(doc, [1.5, 1]);
    doc.line(px, Math.min(fy, ty, xyY), px, Math.max(fy, ty, xyY));
    setDash(doc, []);

    // Front View marker
    doc.setFillColor(78, 36, 168);
    doc.circle(px, fy, compact ? 1.0 : 1.35, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(compact ? 6.5 : 8);
    doc.setTextColor(78, 36, 168);
    doc.text(sanitizeSketchText(p.frontViewLabel), px + 2, fy + (fy <= xyY ? -1.4 : 2.8));

    // Top View marker
    doc.setFillColor(15, 118, 110);
    doc.circle(px, ty, compact ? 1.0 : 1.35, 'F');
    doc.setTextColor(15, 118, 110);
    doc.text(sanitizeSketchText(p.topViewLabel), px + 2, ty + (ty >= xyY ? 2.8 : -1.4));

    if (!compact) {
      if (Math.abs(p.frontViewY) > 0.5) {
        drawDimensionVertical(doc, px, xyY, fy, `${fmtNum(Math.abs(p.frontViewY))} mm`, -6, 6);
      }
      if (Math.abs(p.topViewY) > 0.5) {
        drawDimensionVertical(doc, px, xyY, ty, `${fmtNum(Math.abs(p.topViewY))} mm`, 6, 6);
      }
    }
  }
}

// ============================================================================
// 4. HONEST UNAVAILABLE PLACEHOLDER (Never invents a fake drawing!)
// ============================================================================

function drawUnavailableSketch(
  doc: jsPDF,
  box: SketchBox,
  solution: BatchSketchSolution,
  compact: boolean
): void {
  setDash(doc, [2, 1.5]);
  doc.setFillColor(250, 249, 253);
  doc.setDrawColor(200, 190, 224);
  doc.setLineWidth(0.3);
  doc.rect(box.x, box.y, box.w, box.h, 'FD');
  setDash(doc, []);

  const cx = box.x + box.w / 2;
  const cy = box.y + (compact ? box.h * 0.4 : box.h * 0.36);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(compact ? 8 : 11);
  doc.setTextColor(148, 86, 12);
  doc.text(
    sanitizeSketchText(`SKETCH UNAVAILABLE — ${solution.statusLabel}`),
    cx,
    cy,
    { align: 'center' }
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(compact ? 6.5 : 8.5);
  doc.setTextColor(75, 78, 98);
  const reasonLines = doc.splitTextToSize(
    sanitizeSketchText(solution.reason || 'Insufficient geometry to generate an accurate orthographic sketch.'),
    box.w - 20
  );
  doc.text(reasonLines.slice(0, 3), cx, cy + (compact ? 5 : 7), { align: 'center' });

  if (!compact && solution.missingDetails && solution.missingDetails.length > 0) {
    const startY = cy + 7 + reasonLines.slice(0, 3).length * 4 + 4;
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.5);
    doc.setTextColor(105, 108, 128);
    solution.missingDetails.slice(0, 3).forEach((detail, i) => {
      const wrapped = doc.splitTextToSize(sanitizeSketchText(`* ${detail}`), box.w - 28);
      doc.text(wrapped[0], cx, startY + i * 4.5, { align: 'center' });
    });
  }
}

/**
 * Dispatcher: renders the appropriate CAD vector sketch into any rectangle box.
 */
export function drawBatchSketchInBox(
  doc: jsPDF,
  box: SketchBox,
  solution: BatchSketchSolution,
  options?: { compact?: boolean }
): void {
  const compact = Boolean(options?.compact);
  if (solution.kind === 'LINE' && solution.line) {
    drawLineSketch(doc, box, solution.line, compact);
    return;
  }
  if (solution.kind === 'PLANE' && solution.plane) {
    drawPlaneSketch(doc, box, solution.plane, compact);
    return;
  }
  if (solution.kind === 'POINT' && solution.points && solution.points.length > 0) {
    drawPointSketch(doc, box, solution.points, compact);
    return;
  }
  drawUnavailableSketch(doc, box, solution, compact);
}
