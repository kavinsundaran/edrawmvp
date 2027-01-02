/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  MasterLineCategory,
  MasterValidationStatus,
  NormalizedConstraintModel,
  NormalizedEndpoint,
  TraceIntersection,
  AuxiliaryPlaneGeometry,
  MasterConstructionStep,
  ConstructionMethodType,
} from '../types/masterLines.ts';
import type { ComputedLine, LineProblemInput, TargetQuadrantB } from '../types/lines.ts';
import type { HpRelation, VpRelation } from '../types/projection.ts';
import { computeLineProjection } from './linesMath.ts';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

// Scale-aware numerical tolerances for Euclidean straight-line verification
const GEOM_ABS_MM_TOL = 1e-3; // 0.001 mm baseline absolute tolerance
const GEOM_REL_TOL = 1e-6; // scale-relative length tolerance
const RADICAND_ABS_TOL = 1e-5; // mm^2 baseline tolerance for float noise
const RADICAND_REL_TOL = 1e-5; // relative to scale^2
const ANGLE_DEG_TOL = 0.05; // 0.05 deg tolerance for angle consistency

function lengthTol(scaleMm = 1): number {
  return Math.max(GEOM_ABS_MM_TOL, Math.abs(scaleMm) * GEOM_REL_TOL);
}

function radicandTol(scaleSq = 1): number {
  return Math.max(RADICAND_ABS_TOL, Math.abs(scaleSq) * RADICAND_REL_TOL);
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function approxEqual(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol;
}

function safeSqrt(
  radicand: number,
  scaleSq = 1
): { ok: true; value: number } | { ok: false; radicand: number } {
  if (!Number.isFinite(radicand)) return { ok: false, radicand };
  if (radicand < -radicandTol(scaleSq)) return { ok: false, radicand };
  return { ok: true, value: Math.sqrt(radicand < 0 ? 0 : radicand) };
}

function safeAsinDeg(
  ratio: number
): { ok: true; value: number } | { ok: false; ratio: number } {
  if (!Number.isFinite(ratio)) return { ok: false, ratio };
  if (Math.abs(ratio) > 1 + 1e-5) return { ok: false, ratio };
  const clamped = Math.max(-1, Math.min(1, ratio));
  return { ok: true, value: Math.asin(clamped) * RAD_TO_DEG };
}

function safeAcosDeg(
  ratio: number
): { ok: true; value: number } | { ok: false; ratio: number } {
  if (!Number.isFinite(ratio)) return { ok: false, ratio };
  if (Math.abs(ratio) > 1 + 1e-5) return { ok: false, ratio };
  const clamped = Math.max(-1, Math.min(1, ratio));
  return { ok: true, value: Math.acos(clamped) * RAD_TO_DEG };
}

function signFromHpRelation(rel: HpRelation | null, dist: number | null): number | null {
  if (rel === 'ON') return 0;
  if (dist === null || !isFiniteNum(dist)) return null;
  if (rel === 'BELOW') return -Math.abs(dist);
  if (rel === 'ABOVE') return Math.abs(dist);
  return Math.abs(dist);
}

function signFromVpRelation(rel: VpRelation | null, dist: number | null): number | null {
  if (rel === 'ON') return 0;
  if (dist === null || !isFiniteNum(dist)) return null;
  if (rel === 'BEHIND') return -Math.abs(dist);
  if (rel === 'IN_FRONT') return Math.abs(dist);
  return Math.abs(dist);
}

interface SignedAxisResult {
  value: number | null;
  explicitSign: boolean;
  error?: string;
}

function resolveEndpointZ(ep: NormalizedEndpoint, label: string): SignedAxisResult {
  if (ep.distHp !== null && (!isFiniteNum(ep.distHp) || ep.distHp < 0)) {
    return { value: null, explicitSign: false, error: `Endpoint ${label} HP distance (${ep.distHp}) must be a finite non-negative number.` };
  }
  if (ep.z !== null && !isFiniteNum(ep.z)) {
    return { value: null, explicitSign: false, error: `Endpoint ${label} z-coordinate (${ep.z}) must be a finite number.` };
  }
  if (ep.hpRelation === 'ON' && ep.distHp !== null && ep.distHp > lengthTol(1)) {
    return { value: null, explicitSign: true, error: `Endpoint ${label} is declared ON HP, which conflicts with non-zero distance ${ep.distHp} mm.` };
  }
  if (ep.hpRelation === 'ON' && ep.z !== null && Math.abs(ep.z) > lengthTol(1)) {
    return { value: null, explicitSign: true, error: `Endpoint ${label} is declared ON HP, which conflicts with z = ${ep.z} mm.` };
  }
  const fromRel = ep.hpRelation !== null || ep.distHp !== null ? signFromHpRelation(ep.hpRelation, ep.distHp) : null;
  if (ep.z !== null && fromRel !== null) {
    if (ep.hpRelation !== null && !approxEqual(ep.z, fromRel, lengthTol(Math.max(1, Math.abs(ep.z), Math.abs(fromRel))))) {
      return { value: null, explicitSign: true, error: `Endpoint ${label} z-coordinate (${ep.z} mm) conflicts with relation/distance (${ep.hpRelation} ${ep.distHp ?? 0} mm).` };
    }
    if (ep.hpRelation === null && !approxEqual(Math.abs(ep.z), Math.abs(fromRel), lengthTol(Math.max(1, Math.abs(ep.z))))) {
      return { value: null, explicitSign: false, error: `Endpoint ${label} z-coordinate (${ep.z} mm) conflicts with distance ${ep.distHp} mm from HP.` };
    }
    return { value: ep.z, explicitSign: ep.hpRelation !== null || ep.z <= 0 };
  }
  if (ep.z !== null) {
    return { value: ep.z, explicitSign: ep.hpRelation !== null || ep.z <= 0 };
  }
  if (fromRel !== null) {
    return { value: fromRel, explicitSign: ep.hpRelation !== null };
  }
  return { value: null, explicitSign: false };
}

function resolveEndpointY(ep: NormalizedEndpoint, label: string): SignedAxisResult {
  if (ep.distVp !== null && (!isFiniteNum(ep.distVp) || ep.distVp < 0)) {
    return { value: null, explicitSign: false, error: `Endpoint ${label} VP distance (${ep.distVp}) must be a finite non-negative number.` };
  }
  if (ep.y !== null && !isFiniteNum(ep.y)) {
    return { value: null, explicitSign: false, error: `Endpoint ${label} y-coordinate (${ep.y}) must be a finite number.` };
  }
  if (ep.vpRelation === 'ON' && ep.distVp !== null && ep.distVp > lengthTol(1)) {
    return { value: null, explicitSign: true, error: `Endpoint ${label} is declared ON VP, which conflicts with non-zero distance ${ep.distVp} mm.` };
  }
  if (ep.vpRelation === 'ON' && ep.y !== null && Math.abs(ep.y) > lengthTol(1)) {
    return { value: null, explicitSign: true, error: `Endpoint ${label} is declared ON VP, which conflicts with y = ${ep.y} mm.` };
  }
  const fromRel = ep.vpRelation !== null || ep.distVp !== null ? signFromVpRelation(ep.vpRelation, ep.distVp) : null;
  if (ep.y !== null && fromRel !== null) {
    if (ep.vpRelation !== null && !approxEqual(ep.y, fromRel, lengthTol(Math.max(1, Math.abs(ep.y), Math.abs(fromRel))))) {
      return { value: null, explicitSign: true, error: `Endpoint ${label} y-coordinate (${ep.y} mm) conflicts with relation/distance (${ep.vpRelation} ${ep.distVp ?? 0} mm).` };
    }
    if (ep.vpRelation === null && !approxEqual(Math.abs(ep.y), Math.abs(fromRel), lengthTol(Math.max(1, Math.abs(ep.y))))) {
      return { value: null, explicitSign: false, error: `Endpoint ${label} y-coordinate (${ep.y} mm) conflicts with distance ${ep.distVp} mm from VP.` };
    }
    return { value: ep.y, explicitSign: ep.vpRelation !== null || ep.y <= 0 };
  }
  if (ep.y !== null) {
    return { value: ep.y, explicitSign: ep.vpRelation !== null || ep.y <= 0 };
  }
  if (fromRel !== null) {
    return { value: fromRel, explicitSign: ep.vpRelation !== null };
  }
  return { value: null, explicitSign: false };
}

function hpRelationFromZ(z: number): HpRelation {
  if (Math.abs(z) <= lengthTol(1)) return 'ON';
  return z > 0 ? 'ABOVE' : 'BELOW';
}

function vpRelationFromY(y: number): VpRelation {
  if (Math.abs(y) <= lengthTol(1)) return 'ON';
  return y > 0 ? 'IN_FRONT' : 'BEHIND';
}

function quadrantFromZY(z: number, y: number): TargetQuadrantB {
  if (z >= 0 && y >= 0) return 'FIRST';
  if (z >= 0 && y < 0) return 'SECOND';
  if (z < 0 && y < 0) return 'THIRD';
  return 'FOURTH';
}

function matchesQuadrant(z: number, y: number, q: TargetQuadrantB): boolean {
  const tol = lengthTol(Math.max(1, Math.abs(z), Math.abs(y)));
  if (q === 'FIRST') return z >= -tol && y >= -tol;
  if (q === 'SECOND') return z >= -tol && y <= tol;
  if (q === 'THIRD') return z <= tol && y <= tol;
  return z <= tol && y >= -tol;
}

function endBQuadrantFromZY(z: number, y: number): LineProblemInput['endBQuadrant'] {
  const above = z >= 0;
  const front = y >= 0;
  if (above && front) return 'ABOVE_FRONT';
  if (above && !front) return 'ABOVE_BEHIND';
  if (!above && !front) return 'BELOW_BEHIND';
  return 'BELOW_FRONT';
}

function recordDerived(
  model: NormalizedConstraintModel,
  key: string,
  value: number | string | boolean,
  unit?: string,
  notes?: string
): void {
  const existing = model.source_of_each_constraint[key];
  if (existing && existing.explicit && existing.source !== 'DERIVED' && existing.source !== 'DEFAULT') {
    return;
  }
  model.source_of_each_constraint[key] = {
    value,
    unit,
    source: 'DERIVED',
    explicit: false,
    confidence: 1.0,
    notes,
  };
}

/**
 * Normalizes text input into a clean string, repairing common OCR artifacts.
 */
export function normalizeMasterOcrText(raw: string): string {
  let s = raw.trim();
  s = s.replace(/\s*\r?\n\s*/g, ' ');
  s = s.replace(/\binfront\b/gi, 'in front');
  s = s.replace(/\blinc\b/gi, 'line');
  s = s.replace(/(\d+(?:\.\d+)?)\s*mm\s*lone\b/gi, '$1mm long');
  s = s.replace(/(\d+(?:\.\d+)?)\s*1\s*m\b/gi, '$1mm');
  s = s.replace(/\bpars?\s+to\s+the\b/gi, 'parallel to the');
  s = s.replace(/\bpar(?:al{1,2}el)?\b/gi, 'parallel');
  s = s.replace(/\boerpen\s*dic\s*ula[a-z]*\b/gi, 'perpendicular');
  s = s.replace(/\bperpen\s*dicular\b/gi, 'perpendicular');
  s = s.replace(/\bto\s+the\s+[Pp]\b/gi, 'to the VP');
  s = s.replace(/\b[vV][\.\s]*[pP]\b/g, 'VP');
  s = s.replace(/\b[hH][\.\s]*[pP]\b/g, 'HP');
  return s;
}

/**
 * Builds an empty normalized constraint model.
 */
export function createEmptyNormalizedModel(
  inputMode: 'MANUAL' | 'OCR' | 'CLIPBOARD' | 'SAMPLE' | 'TEST_SUITE' = 'CLIPBOARD'
): NormalizedConstraintModel {
  return {
    input_mode: inputMode,
    category: 'SL_06_INCLINED_BOTH',
    categoryTitle: 'Line Inclined to Both Planes',
    categoryDescription: 'General 3D oblique line',
    task_type: 'PROJECTION',
    true_length_mm: null,
    endpoint_A: {
      name: 'A',
      x: 0,
      y: null,
      z: null,
      hpRelation: null,
      distHp: null,
      vpRelation: null,
      distVp: null,
      quadrant: null,
    },
    endpoint_B: {
      name: 'B',
      x: null,
      y: null,
      z: null,
      hpRelation: null,
      distHp: null,
      vpRelation: null,
      distVp: null,
      quadrant: null,
    },
    inclination_hp_deg: null,
    inclination_vp_deg: null,
    front_view_length_mm: null,
    top_view_length_mm: null,
    front_view_angle_deg: null,
    top_view_angle_deg: null,
    dep_projector_distance_mm: null,
    parallel_to: null,
    perpendicular_to: null,
    quadrant_A: null,
    quadrant_B: null,
    known_traces: { ht: null, vt: null },
    construction_method: 'ROTATING_LINE',
    ocr_candidates: {},
    source_of_each_constraint: {},
    validation_status: 'UNDERDETERMINED',
    validation_messages: [],
    degrees_of_freedom: 6,
    solution_count: 0,
    candidate_solutions: [],
    construction_steps: [],
  };
}

/**
 * Parses free text or clipboard into a NormalizedConstraintModel.
 */
export function parseTextToNormalizedModel(
  rawText: string,
  inputMode: 'MANUAL' | 'OCR' | 'CLIPBOARD' | 'SAMPLE' | 'TEST_SUITE' = 'CLIPBOARD'
): NormalizedConstraintModel {
  const model = createEmptyNormalizedModel(inputMode);
  const normalized = normalizeMasterOcrText(rawText);
  const lower = normalized.toLowerCase();

  // Strip out numbered solution steps if present
  const problemStatement = normalized
    .replace(/(?:^|\n)\s*\d+[\.\)]\s*[^.\n]*(?:draw|mark|join|project|extend|measure|with|taking|from|cut|locate)[^\n]*/gi, '')
    .trim();
  const probLower = problemStatement.toLowerCase();

  // Stop words to prevent matching English words as endpoint names
  const STOP_WORDS = new Set(['is', 'to', 'at', 'in', 'on', 'by', 'so', 'it', 'if', 'as', 'an', 'or', 'and', 'the', 'of', 'for']);

  // 1. Line endpoints & names
  let startName = 'A';
  let endName = 'B';
  const explicit2Letter = problemStatement.match(/(?:line|linc|lone|straight\s*line)\s+([A-Z])([A-Z])\b/);
  const explicitLineAnd = problemStatement.match(/(?:line|linc|lone)\s+([A-Z])\s*(?:and|to|-)\s*([A-Z])\b/i);

  if (explicit2Letter) {
    startName = explicit2Letter[1];
    endName = explicit2Letter[2];
    model.source_of_each_constraint['line_name'] = {
      value: `${startName}${endName}`,
      source: inputMode,
      explicit: true,
      confidence: 0.98,
    };
  } else if (
    explicitLineAnd &&
    !STOP_WORDS.has(explicitLineAnd[1].toLowerCase()) &&
    !STOP_WORDS.has(explicitLineAnd[2].toLowerCase())
  ) {
    startName = explicitLineAnd[1].toUpperCase();
    endName = explicitLineAnd[2].toUpperCase();
    model.source_of_each_constraint['line_name'] = {
      value: `${startName}${endName}`,
      source: inputMode,
      explicit: true,
      confidence: 0.98,
    };
  }
  model.endpoint_A.name = startName;
  model.endpoint_B.name = endName;

  // Helper to record distinct OCR candidates when conflicting values appear for one constraint
  const addOcrCandidate = (field: string, value: number) => {
    if (!Number.isFinite(value)) return;
    if (!model.ocr_candidates[field]) {
      model.ocr_candidates[field] = [];
    }
    const tol = field.endsWith('_deg') ? ANGLE_DEG_TOL : lengthTol(Math.max(1, Math.abs(value)));
    if (!model.ocr_candidates[field].some((c) => typeof c === 'number' && approxEqual(c, value, tol))) {
      model.ocr_candidates[field].push(value);
    }
  };

  // Detect explicit OCR numeric ambiguities like "70 or 78 mm", "70/78 mm", "30° or 36°", "30°/36°"
  const tlAmbig = probLower.match(
    /(?:true\s*length|tl)?[^.;]*?(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:or|\/)\s*(\d+(?:\.\d+)?)\s*mm\s*(?:long|lone|line|straight\s*line|in\s*length)/i
  ) || probLower.match(
    /(?:true\s*length|tl)\s*(?:is|=|of)?\s*(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:or|\/)\s*(\d+(?:\.\d+)?)\s*mm/i
  );
  if (tlAmbig) {
    addOcrCandidate('true_length_mm', parseFloat(tlAmbig[1]));
    addOcrCandidate('true_length_mm', parseFloat(tlAmbig[2]));
  }
  const thetaAmbig = probLower.match(
    /(?:inclined\s*(?:at)?|θ\s*=?\s*)(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:or|\/)\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?hp/i
  ) || probLower.match(/θ\s*=?\s*(\d+(?:\.\d+)?)\s*(?:°|deg)?\s*(?:or|\/)\s*(\d+(?:\.\d+)?)\s*(?:°|deg)?/i);
  if (thetaAmbig) {
    addOcrCandidate('inclination_hp_deg', parseFloat(thetaAmbig[1]));
    addOcrCandidate('inclination_hp_deg', parseFloat(thetaAmbig[2]));
  }
  const phiAmbig = probLower.match(
    /(?:inclined\s*(?:at)?|φ\s*=?\s*)(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:or|\/)\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:to|with)\s*(?:the\s*)?vp/i
  ) || probLower.match(/φ\s*=?\s*(\d+(?:\.\d+)?)\s*(?:°|deg)?\s*(?:or|\/)\s*(\d+(?:\.\d+)?)\s*(?:°|deg)?/i);
  if (phiAmbig) {
    addOcrCandidate('inclination_vp_deg', parseFloat(phiAmbig[1]));
    addOcrCandidate('inclination_vp_deg', parseFloat(phiAmbig[2]));
  }
  const fvAmbig = probLower.match(
    /(?:front[\s-]*view|elevation|el)\s*(?:length\s*)?(?:is|=|of|measures?)?\s*(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:or|\/)\s*(\d+(?:\.\d+)?)\s*mm/i
  );
  if (fvAmbig) {
    addOcrCandidate('front_view_length_mm', parseFloat(fvAmbig[1]));
    addOcrCandidate('front_view_length_mm', parseFloat(fvAmbig[2]));
  }
  const tvAmbig = probLower.match(
    /(?:top[\s-]*view|plan|pl)\s*(?:length\s*)?(?:is|=|of|measures?)?\s*(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:or|\/)\s*(\d+(?:\.\d+)?)\s*mm/i
  );
  if (tvAmbig) {
    addOcrCandidate('top_view_length_mm', parseFloat(tvAmbig[1]));
    addOcrCandidate('top_view_length_mm', parseFloat(tvAmbig[2]));
  }
  const depAmbig = probLower.match(
    /(?:distances?\s*between\s*(?:the\s*|its\s*)?(?:two\s+)?(?:end\s*)?projectors(?:\s+of\s+(?:the\s+|a\s+)?(?:straight\s+)?line(?:\s+[a-z]{1,2})?)?|dep)\s*(?:is|are|=|of|measures?)?\s*(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:or|\/)\s*(\d+(?:\.\d+)?)\s*mm/i
  );
  if (depAmbig) {
    addOcrCandidate('dep_projector_distance_mm', parseFloat(depAmbig[1]));
    addOcrCandidate('dep_projector_distance_mm', parseFloat(depAmbig[2]));
  }

  // 2. True Length (TL) — exclude endpoint HP/VP distances, FV/TV lengths, and DEP phrases
  const tlCandidateText = probLower
    .replace(
      /(?:the\s+)?(?:front|top)[\s-]*view(?:\s+of\s+(?:the\s+|a\s+)?(?:straight\s+)?line(?:\s+[a-z]{1,2})?)?\s*(?:length\s*)?(?:is|=|of|measures?)?\s*\d+(?:\.\d+)?\s*mm(?:\s*long)?/gi,
      ''
    )
    .replace(
      /(?:the\s+)?distances?\s*between\s*(?:the\s*|its\s*)?(?:two\s+)?(?:end\s*)?projectors(?:\s+of\s+(?:the\s+|a\s+)?(?:straight\s+)?line(?:\s+[a-z]{1,2})?)?\s*(?:is|are|=|of|measures?)?\s*\d+(?:\.\d+)?\s*mm/gi,
      ''
    )
    .replace(/(?:measure|measures|are)\s*\d+(?:\.\d+)?\s*mm\s*and\s*\d+(?:\.\d+)?\s*mm/gi, '')
    .replace(/\d+(?:\.\d+)?\s*mm\s*(?:above|below|in\s*front|behind)/gi, '');
  const tlMatch =
    tlCandidateText.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:line|linc|lone|straight\s*line)/i) ||
    tlCandidateText.match(/(?:true\s*length|tl)\s*(?:is|=|of)?\s*(\d+(?:\.\d+)?)\s*mm/i) ||
    tlCandidateText.match(
      /(?:line|linc|lone)\s+(?!(?:is|of|to|in|at|on|by|or|if|as|an|it|are|was)\b)[a-z]{1,2}[,\s]+(\d+(?:\.\d+)?)\s*mm/i
    ) ||
    tlCandidateText.match(/(\d+(?:\.\d+)?)\s*mm\s*(?:long|lone|in\s*length)/i) ||
    tlCandidateText.match(/(?:length\s*(?:of)?\s*(?:the\s*line\s*)?|line\s*length\s*(?:is)?\s*)(\d+(?:\.\d+)?)\s*mm/i) ||
    tlCandidateText.match(/tl\s*=?\s*(\d+(?:\.\d+)?)/i) ||
    tlCandidateText.match(/^a\s+(\d+(?:\.\d+)?)\s*mm\s+line/i);

  if (tlMatch && !tlAmbig) {
    model.true_length_mm = parseFloat(tlMatch[1]);
    model.source_of_each_constraint['true_length_mm'] = {
      value: model.true_length_mm,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
    };
  }

  // Detect multiple conflicting explicit TL statements in the same text
  const allExplicitTl = Array.from(
    tlCandidateText.matchAll(/(?:true\s*length|tl)\s*(?:is|=|of)?\s*(\d+(?:\.\d+)?)\s*mm/gi)
  ).map((m) => parseFloat(m[1]));
  if (allExplicitTl.length >= 2) {
    for (const val of allExplicitTl) addOcrCandidate('true_length_mm', val);
  }

  // 3. Parallel & Perpendicular Constraints (preserve explicit contradictions for solver check!)
  const isPerpHP =
    probLower.includes('perpendicular to the hp') ||
    probLower.includes('perpendicular to hp') ||
    probLower.includes('perp to hp') ||
    probLower.includes('perp. to hp') ||
    probLower.includes('normal to hp');

  const isPerpVP =
    probLower.includes('perpendicular to the vp') ||
    probLower.includes('perpendicular to vp') ||
    probLower.includes('perp to vp') ||
    probLower.includes('perp. to vp') ||
    probLower.includes('normal to vp');

  const isParBoth =
    probLower.includes('parallel to both') ||
    probLower.includes('parallel to hp and vp') ||
    probLower.includes('parallel to vp and hp') ||
    probLower.includes('parallel to the hp and vp') ||
    probLower.includes('parallel to the vp and hp') ||
    probLower.includes('parallel to the hp and the vp') ||
    probLower.includes('parallel to the vp and the hp');

  const isParHP =
    isParBoth ||
    isPerpVP ||
    probLower.includes('parallel to the hp') ||
    probLower.includes('parallel to hp');

  const isParVP =
    isParBoth ||
    isPerpHP ||
    probLower.includes('parallel to the vp') ||
    probLower.includes('parallel to vp');

  if (isParHP && isParVP) {
    model.parallel_to = 'BOTH';
    model.perpendicular_to = 'NONE';
    model.source_of_each_constraint['parallel_to'] = {
      value: 'BOTH',
      source: inputMode,
      explicit: isParBoth,
      confidence: 0.96,
    };
  } else if (isPerpHP) {
    model.perpendicular_to = 'HP';
    model.parallel_to = 'VP';
    model.source_of_each_constraint['perpendicular_to'] = {
      value: 'HP',
      source: inputMode,
      explicit: true,
      confidence: 0.97,
    };
  } else if (isPerpVP) {
    model.perpendicular_to = 'VP';
    model.parallel_to = 'HP';
    model.source_of_each_constraint['perpendicular_to'] = {
      value: 'VP',
      source: inputMode,
      explicit: true,
      confidence: 0.97,
    };
  } else if (isParHP) {
    model.parallel_to = 'HP';
    model.source_of_each_constraint['parallel_to'] = {
      value: 'HP',
      source: inputMode,
      explicit: true,
      confidence: 0.96,
    };
  } else if (isParVP) {
    model.parallel_to = 'VP';
    model.source_of_each_constraint['parallel_to'] = {
      value: 'VP',
      source: inputMode,
      explicit: true,
      confidence: 0.96,
    };
  }

  // Flag explicit self-contradicting parallel + perpendicular wording on the same plane
  if (
    isPerpHP &&
    (probLower.includes('parallel to the hp') || probLower.includes('parallel to hp') || isParBoth)
  ) {
    model.source_of_each_constraint['conflict_parallel_perp_hp'] = {
      value: true,
      source: inputMode,
      explicit: true,
      notes: 'Statement declares line both parallel to HP and perpendicular to HP.',
    };
  }
  if (
    isPerpVP &&
    (probLower.includes('parallel to the vp') || probLower.includes('parallel to vp') || isParBoth)
  ) {
    model.source_of_each_constraint['conflict_parallel_perp_vp'] = {
      value: true,
      source: inputMode,
      explicit: true,
      notes: 'Statement declares line both parallel to VP and perpendicular to VP.',
    };
  }
  if (isPerpHP && isPerpVP) {
    model.source_of_each_constraint['conflict_perp_both'] = {
      value: true,
      source: inputMode,
      explicit: true,
      notes: 'Statement declares line perpendicular to both HP and VP simultaneously.',
    };
  }

  // 4. True Angles (theta with HP, phi with VP)
  const bothHpVpMatch = probLower.match(
    /inclined\s*(?:at|to)?\s*(?:the\s*)?hp\s*and\s*(?:the\s*)?vp\s*(?:by|at)?\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*and\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?/i
  );
  const bothVpHpMatch = probLower.match(
    /inclined\s*(?:at|to)?\s*(?:the\s*)?vp\s*and\s*(?:the\s*)?hp\s*(?:by|at)?\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*and\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?/i
  );

  const thetaMatch =
    probLower.match(/(?:inclined\s*(?:at)?\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*to\s*(?:the\s*)?hp)/i) ||
    probLower.match(/(?:(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:with|to)\s*(?:the\s*)?hp)/i) ||
    probLower.match(/θ\s*=?\s*(\d+(?:\.\d+)?)/i);

  if (thetaAmbig) {
    // Keep null so solver reports UNCERTAIN_OCR
  } else if (thetaMatch) {
    model.inclination_hp_deg = parseFloat(thetaMatch[1]);
    model.source_of_each_constraint['inclination_hp_deg'] = {
      value: model.inclination_hp_deg,
      unit: 'deg',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
    };
  } else if (bothHpVpMatch) {
    model.inclination_hp_deg = parseFloat(bothHpVpMatch[1]);
    model.source_of_each_constraint['inclination_hp_deg'] = {
      value: model.inclination_hp_deg,
      unit: 'deg',
      source: inputMode,
      explicit: true,
      confidence: 0.93,
    };
  } else if (bothVpHpMatch) {
    model.inclination_hp_deg = parseFloat(bothVpHpMatch[2]);
    model.source_of_each_constraint['inclination_hp_deg'] = {
      value: model.inclination_hp_deg,
      unit: 'deg',
      source: inputMode,
      explicit: true,
      confidence: 0.93,
    };
  } else if (isPerpHP) {
    model.inclination_hp_deg = 90;
    model.source_of_each_constraint['inclination_hp_deg'] = {
      value: 90,
      unit: 'deg',
      source: 'DERIVED',
      explicit: false,
      confidence: 1.0,
      notes: 'Line perpendicular to HP has θ = 90°',
    };
  } else if (isParHP) {
    model.inclination_hp_deg = 0;
    model.source_of_each_constraint['inclination_hp_deg'] = {
      value: 0,
      unit: 'deg',
      source: 'DERIVED',
      explicit: false,
      confidence: 1.0,
      notes: 'Line parallel to HP has θ = 0°',
    };
  }

  const phiMatch =
    probLower.match(/(?:inclined\s*(?:at)?\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*to\s*(?:the\s*)?vp)/i) ||
    probLower.match(/(?:(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:with|to)\s*(?:the\s*)?vp)/i) ||
    probLower.match(/φ\s*=?\s*(\d+(?:\.\d+)?)/i);

  if (phiAmbig) {
    // Keep null so solver reports UNCERTAIN_OCR
  } else if (phiMatch) {
    model.inclination_vp_deg = parseFloat(phiMatch[1]);
    model.source_of_each_constraint['inclination_vp_deg'] = {
      value: model.inclination_vp_deg,
      unit: 'deg',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
    };
  } else if (bothHpVpMatch) {
    model.inclination_vp_deg = parseFloat(bothHpVpMatch[2]);
    model.source_of_each_constraint['inclination_vp_deg'] = {
      value: model.inclination_vp_deg,
      unit: 'deg',
      source: inputMode,
      explicit: true,
      confidence: 0.93,
    };
  } else if (bothVpHpMatch) {
    model.inclination_vp_deg = parseFloat(bothVpHpMatch[1]);
    model.source_of_each_constraint['inclination_vp_deg'] = {
      value: model.inclination_vp_deg,
      unit: 'deg',
      source: inputMode,
      explicit: true,
      confidence: 0.93,
    };
  } else if (isPerpVP) {
    model.inclination_vp_deg = 90;
    model.source_of_each_constraint['inclination_vp_deg'] = {
      value: 90,
      unit: 'deg',
      source: 'DERIVED',
      explicit: false,
      confidence: 1.0,
      notes: 'Line perpendicular to VP has φ = 90°',
    };
  } else if (isParVP) {
    model.inclination_vp_deg = 0;
    model.source_of_each_constraint['inclination_vp_deg'] = {
      value: 0,
      unit: 'deg',
      source: 'DERIVED',
      explicit: false,
      confidence: 1.0,
      notes: 'Line parallel to VP has φ = 0°',
    };
  }

  // 5. Projected Lengths (Elevation / Front View length, Plan / Top View length)
  const tvAndFvMeasure = probLower.match(
    /(?:top[\s-]*view|plan)\s*and\s*(?:the\s*)?(?:front[\s-]*view|elevation)[^.]*?(?:measure|are|of)\s*(\d+(?:\.\d+)?)\s*mm\s*and\s*(\d+(?:\.\d+)?)\s*mm/i
  );
  const fvAndTvMeasure = probLower.match(
    /(?:front[\s-]*view|elevation)\s*and\s*(?:the\s*)?(?:top[\s-]*view|plan)[^.]*?(?:measure|are|of)\s*(\d+(?:\.\d+)?)\s*mm\s*and\s*(\d+(?:\.\d+)?)\s*mm/i
  );

  const elMatch =
    probLower.match(
      /(?:front[\s-]*view|elevation)(?:\s+of\s+(?:the\s+|a\s+)?(?:straight\s+)?line(?:\s+[a-z]{1,2})?)?\s*(?:length\s*)?(?:is|=|of)?\s*(\d+(?:\.\d+)?)\s*mm/i
    ) ||
    probLower.match(/el\s*(?:is|=|of)?\s*(\d+(?:\.\d+)?)\s*mm/i) ||
    probLower.match(/(?:front[\s-]*view\s*is)\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (fvAmbig) {
    // Keep null so solver reports UNCERTAIN_OCR
  } else if (elMatch) {
    model.front_view_length_mm = parseFloat(elMatch[1]);
    model.source_of_each_constraint['front_view_length_mm'] = {
      value: model.front_view_length_mm,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.92,
    };
  } else if (tvAndFvMeasure) {
    model.front_view_length_mm = parseFloat(tvAndFvMeasure[2]);
    model.source_of_each_constraint['front_view_length_mm'] = {
      value: model.front_view_length_mm,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.92,
    };
  } else if (fvAndTvMeasure) {
    model.front_view_length_mm = parseFloat(fvAndTvMeasure[1]);
    model.source_of_each_constraint['front_view_length_mm'] = {
      value: model.front_view_length_mm,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.92,
    };
  }

  const plMatch =
    probLower.match(
      /(?:top[\s-]*view|plan)(?:\s+of\s+(?:the\s+|a\s+)?(?:straight\s+)?line(?:\s+[a-z]{1,2})?)?\s*(?:length\s*)?(?:is|=|of)?\s*(\d+(?:\.\d+)?)\s*mm/i
    ) ||
    probLower.match(/pl\s*(?:is|=|of)?\s*(\d+(?:\.\d+)?)\s*mm/i) ||
    probLower.match(/(?:top[\s-]*view\s*is)\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (tvAmbig) {
    // Keep null so solver reports UNCERTAIN_OCR
  } else if (plMatch) {
    model.top_view_length_mm = parseFloat(plMatch[1]);
    model.source_of_each_constraint['top_view_length_mm'] = {
      value: model.top_view_length_mm,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.92,
    };
  } else if (tvAndFvMeasure) {
    model.top_view_length_mm = parseFloat(tvAndFvMeasure[1]);
    model.source_of_each_constraint['top_view_length_mm'] = {
      value: model.top_view_length_mm,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.92,
    };
  } else if (fvAndTvMeasure) {
    model.top_view_length_mm = parseFloat(fvAndTvMeasure[2]);
    model.source_of_each_constraint['top_view_length_mm'] = {
      value: model.top_view_length_mm,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.92,
    };
  }

  // 6. Apparent Angles (alpha in FV with XY, beta in TV with XY)
  const alphaMatch =
    probLower.match(/(?:front[\s-]*view|elevation)[^.]*?(?:makes\s*(?:an\s*angle\s*of)?|inclined\s*(?:at)?)\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:with|to)\s*(?:the\s*)?xy/i) ||
    probLower.match(/α\s*=?\s*(\d+(?:\.\d+)?)/i);
  if (alphaMatch) {
    model.front_view_angle_deg = parseFloat(alphaMatch[1]);
    model.source_of_each_constraint['front_view_angle_deg'] = {
      value: model.front_view_angle_deg,
      unit: 'deg',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
    };
  }

  const betaMatch =
    probLower.match(/(?:top[\s-]*view|plan)[^.]*?(?:makes\s*(?:an\s*angle\s*of)?|inclined\s*(?:at)?)\s*(\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*(?:with|to)\s*(?:the\s*)?xy/i) ||
    probLower.match(/β\s*=?\s*(\d+(?:\.\d+)?)/i);
  if (betaMatch) {
    model.top_view_angle_deg = parseFloat(betaMatch[1]);
    model.source_of_each_constraint['top_view_angle_deg'] = {
      value: model.top_view_angle_deg,
      unit: 'deg',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
    };
  }

  // 7. Distance Between End Projectors (DEP)
  const depMatch = probLower.match(
    /(?:distances?\s*between\s*(?:the\s*|its\s*)?(?:two\s+)?(?:end\s*)?projectors(?:\s+of\s+(?:the\s+|a\s+)?(?:straight\s+)?line(?:\s+[a-z]{1,2})?)?|dep)\s*(?:is|are|=|of|measures?)?\s*(\d+(?:\.\d+)?)\s*mm/i
  );
  if (depAmbig) {
    // Keep null so solver reports UNCERTAIN_OCR
  } else if (depMatch) {
    model.dep_projector_distance_mm = parseFloat(depMatch[1]);
    model.source_of_each_constraint['dep_projector_distance_mm'] = {
      value: model.dep_projector_distance_mm,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.94,
    };
  } else if (isPerpHP || isPerpVP) {
    model.dep_projector_distance_mm = 0;
    model.source_of_each_constraint['dep_projector_distance_mm'] = {
      value: 0,
      unit: 'mm',
      source: 'DERIVED',
      explicit: false,
      confidence: 1.0,
      notes: 'Line perpendicular to HP or VP has zero distance between end projectors.',
    };
  }

  // 8. Endpoint A & B Positions — prevent English article "A line..." from matching endpoint A,
  // and never steal endpoint B's distance for endpoint A.
  const pName = startName.toLowerCase();
  const qName = endName.toLowerCase();

  const endpointPrefix = (name: string) =>
    `(?:(?:point|end(?:point)?)\\s*${name}|(?:^|[.,;]\\s*|\\band\\s+|\\bhas\\s+|\\bwith\\s+)${name}(?=\\s+(?:is|lies?|at|\\d+\\s*mm)))`;

  const matchEndpointCoord = (
    name: string,
    dirPattern: string
  ): RegExpMatchArray | null => {
    const strict = probLower.match(
      new RegExp(`${endpointPrefix(name)}[^.;]{0,80}?(\\d+(?:\\.\\d+)?)\\s*mm\\s*${dirPattern}`, 'i')
    );
    return strict;
  };

  const matchEndpointOn = (name: string, planePattern: string): boolean => {
    return new RegExp(
      `(?:(?:point|end(?:point)?)\\s*${name}|(?:^|[.,;]\\s*|\\band\\s+)${name}(?=\\s+(?:is|lies?)))\\s+(?:is|lies?)\\s*(?:in|on)\\s*(?:the\\s*)?${planePattern}\\b`,
      'i'
    ).test(probLower);
  };

  const aHpAbove = matchEndpointCoord(pName, 'above\\s*(?:the\\s*)?hp');
  const aHpBelow = matchEndpointCoord(pName, 'below\\s*(?:the\\s*)?hp');
  const aHpOn = matchEndpointOn(pName, 'hp');

  if (aHpOn) {
    model.endpoint_A.z = 0;
    model.endpoint_A.hpRelation = 'ON';
    model.endpoint_A.distHp = 0;
    model.source_of_each_constraint['endpoint_A.z'] = {
      value: 0,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.96,
      notes: `Endpoint ${startName} lies on HP`,
    };
  } else if (aHpAbove) {
    const val = parseFloat(aHpAbove[1]);
    model.endpoint_A.z = val;
    model.endpoint_A.hpRelation = 'ABOVE';
    model.endpoint_A.distHp = val;
    model.source_of_each_constraint['endpoint_A.z'] = {
      value: val,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
      notes: `${val} mm above HP`,
    };
  } else if (aHpBelow) {
    const val = parseFloat(aHpBelow[1]);
    model.endpoint_A.z = -val;
    model.endpoint_A.hpRelation = 'BELOW';
    model.endpoint_A.distHp = val;
    model.source_of_each_constraint['endpoint_A.z'] = {
      value: -val,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
      notes: `${val} mm below HP`,
    };
  }

  const aVpFront = matchEndpointCoord(pName, 'in\\s*front\\s*of\\s*(?:the\\s*)?vp');
  const aVpBehind = matchEndpointCoord(pName, 'behind\\s*(?:the\\s*)?vp');
  const aVpOn = matchEndpointOn(pName, 'vp');

  if (aVpOn) {
    model.endpoint_A.y = 0;
    model.endpoint_A.vpRelation = 'ON';
    model.endpoint_A.distVp = 0;
    model.source_of_each_constraint['endpoint_A.y'] = {
      value: 0,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.96,
      notes: `Endpoint ${startName} lies on VP`,
    };
  } else if (aVpFront) {
    const val = parseFloat(aVpFront[1]);
    model.endpoint_A.y = val;
    model.endpoint_A.vpRelation = 'IN_FRONT';
    model.endpoint_A.distVp = val;
    model.source_of_each_constraint['endpoint_A.y'] = {
      value: val,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
      notes: `${val} mm in front of VP`,
    };
  } else if (aVpBehind) {
    const val = parseFloat(aVpBehind[1]);
    model.endpoint_A.y = -val;
    model.endpoint_A.vpRelation = 'BEHIND';
    model.endpoint_A.distVp = val;
    model.source_of_each_constraint['endpoint_A.y'] = {
      value: -val,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
      notes: `${val} mm behind VP`,
    };
  }

  // Fallback ONLY for unambiguous single-endpoint "20 mm above HP and 30 mm in front of VP" phrasing
  // when NO endpoint B distance is stated anywhere in the sentence.
  const bHpAbove = matchEndpointCoord(qName, 'above\\s*(?:the\\s*)?hp');
  const bHpBelow = matchEndpointCoord(qName, 'below\\s*(?:the\\s*)?hp');
  const bHpOn = matchEndpointOn(qName, 'hp');
  const bVpFront = matchEndpointCoord(qName, 'in\\s*front\\s*of\\s*(?:the\\s*)?vp');
  const bVpBehind = matchEndpointCoord(qName, 'behind\\s*(?:the\\s*)?vp');
  const bVpOn = matchEndpointOn(qName, 'vp');

  if (bHpOn) {
    model.endpoint_B.z = 0;
    model.endpoint_B.hpRelation = 'ON';
    model.endpoint_B.distHp = 0;
    model.source_of_each_constraint['endpoint_B.z'] = {
      value: 0,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.96,
      notes: `Endpoint ${endName} lies on HP`,
    };
  } else if (bHpAbove) {
    const val = parseFloat(bHpAbove[1]);
    model.endpoint_B.z = val;
    model.endpoint_B.hpRelation = 'ABOVE';
    model.endpoint_B.distHp = val;
    model.source_of_each_constraint['endpoint_B.z'] = {
      value: val,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
      notes: `${val} mm above HP`,
    };
  } else if (bHpBelow) {
    const val = parseFloat(bHpBelow[1]);
    model.endpoint_B.z = -val;
    model.endpoint_B.hpRelation = 'BELOW';
    model.endpoint_B.distHp = val;
    model.source_of_each_constraint['endpoint_B.z'] = {
      value: -val,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
      notes: `${val} mm below HP`,
    };
  }

  if (bVpOn) {
    model.endpoint_B.y = 0;
    model.endpoint_B.vpRelation = 'ON';
    model.endpoint_B.distVp = 0;
    model.source_of_each_constraint['endpoint_B.y'] = {
      value: 0,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.96,
      notes: `Endpoint ${endName} lies on VP`,
    };
  } else if (bVpFront) {
    const val = parseFloat(bVpFront[1]);
    model.endpoint_B.y = val;
    model.endpoint_B.vpRelation = 'IN_FRONT';
    model.endpoint_B.distVp = val;
    model.source_of_each_constraint['endpoint_B.y'] = {
      value: val,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
      notes: `${val} mm in front of VP`,
    };
  } else if (bVpBehind) {
    const val = parseFloat(bVpBehind[1]);
    model.endpoint_B.y = -val;
    model.endpoint_B.vpRelation = 'BEHIND';
    model.endpoint_B.distVp = val;
    model.source_of_each_constraint['endpoint_B.y'] = {
      value: -val,
      unit: 'mm',
      source: inputMode,
      explicit: true,
      confidence: 0.95,
      notes: `${val} mm behind VP`,
    };
  }

  // Handle unlabelled "parallel to HP and VP, 20 mm above HP and 30 mm in front of VP" (no endpoint B stated)
  if (model.endpoint_A.z === null && model.endpoint_B.z === null) {
    const allAboveHp = Array.from(probLower.matchAll(/(\d+(?:\.\d+)?)\s*mm\s*above\s*(?:the\s*)?hp/gi));
    const allBelowHp = Array.from(probLower.matchAll(/(\d+(?:\.\d+)?)\s*mm\s*below\s*(?:the\s*)?hp/gi));
    const mentionB = new RegExp(`(?:point|end(?:point)?)\\s*${qName}\\b`, 'i').test(probLower);
    if (!mentionB && allAboveHp.length === 1 && allBelowHp.length === 0) {
      const val = parseFloat(allAboveHp[0][1]);
      model.endpoint_A.z = val;
      model.endpoint_A.hpRelation = 'ABOVE';
      model.endpoint_A.distHp = val;
      model.source_of_each_constraint['endpoint_A.z'] = {
        value: val,
        unit: 'mm',
        source: inputMode,
        explicit: true,
        confidence: 0.85,
        notes: `${val} mm above HP (single HP offset in statement)`,
      };
    } else if (!mentionB && allBelowHp.length === 1 && allAboveHp.length === 0) {
      const val = parseFloat(allBelowHp[0][1]);
      model.endpoint_A.z = -val;
      model.endpoint_A.hpRelation = 'BELOW';
      model.endpoint_A.distHp = val;
      model.source_of_each_constraint['endpoint_A.z'] = {
        value: -val,
        unit: 'mm',
        source: inputMode,
        explicit: true,
        confidence: 0.85,
        notes: `${val} mm below HP (single HP offset in statement)`,
      };
    }
  }
  if (model.endpoint_A.y === null && model.endpoint_B.y === null) {
    const allFrontVp = Array.from(probLower.matchAll(/(\d+(?:\.\d+)?)\s*mm\s*in\s*front\s*of\s*(?:the\s*)?vp/gi));
    const allBehindVp = Array.from(probLower.matchAll(/(\d+(?:\.\d+)?)\s*mm\s*behind\s*(?:the\s*)?vp/gi));
    const mentionB = new RegExp(`(?:point|end(?:point)?)\\s*${qName}\\b`, 'i').test(probLower);
    if (!mentionB && allFrontVp.length === 1 && allBehindVp.length === 0) {
      const val = parseFloat(allFrontVp[0][1]);
      model.endpoint_A.y = val;
      model.endpoint_A.vpRelation = 'IN_FRONT';
      model.endpoint_A.distVp = val;
      model.source_of_each_constraint['endpoint_A.y'] = {
        value: val,
        unit: 'mm',
        source: inputMode,
        explicit: true,
        confidence: 0.85,
        notes: `${val} mm in front of VP (single VP offset in statement)`,
      };
    } else if (!mentionB && allBehindVp.length === 1 && allFrontVp.length === 0) {
      const val = parseFloat(allBehindVp[0][1]);
      model.endpoint_A.y = -val;
      model.endpoint_A.vpRelation = 'BEHIND';
      model.endpoint_A.distVp = val;
      model.source_of_each_constraint['endpoint_A.y'] = {
        value: -val,
        unit: 'mm',
        source: inputMode,
        explicit: true,
        confidence: 0.85,
        notes: `${val} mm behind VP (single VP offset in statement)`,
      };
    }
  }

  // Parse explicit quadrant mentions when present
  const parseQuadrantToken = (token: string): TargetQuadrantB | null => {
    const t = token.toLowerCase();
    if (t === '1st' || t === 'first' || t === 'i') return 'FIRST';
    if (t === '2nd' || t === 'second' || t === 'ii') return 'SECOND';
    if (t === '3rd' || t === 'third' || t === 'iii') return 'THIRD';
    if (t === '4th' || t === 'fourth' || t === 'iv') return 'FOURTH';
    return null;
  };
  const bQuadMatch = probLower.match(
    new RegExp(`(?:point|end(?:point)?)\\s*${qName}[^.;\\n]{0,30}?(?:in\\s+(?:the\\s+)?)?(1st|2nd|3rd|4th|first|second|third|fourth)\\s+quadrant`, 'i')
  );
  if (bQuadMatch) {
    const q = parseQuadrantToken(bQuadMatch[1]);
    if (q) {
      model.quadrant_B = q;
      model.endpoint_B.quadrant = q;
      model.source_of_each_constraint['quadrant_B'] = {
        value: q,
        source: inputMode,
        explicit: true,
        confidence: 0.94,
      };
    }
  }
  const aQuadMatch = probLower.match(
    new RegExp(`(?:point|end(?:point)?)\\s*${pName}[^.;\\n]{0,30}?(?:in\\s+(?:the\\s+)?)?(1st|2nd|3rd|4th|first|second|third|fourth)\\s+quadrant`, 'i')
  );
  if (aQuadMatch) {
    const q = parseQuadrantToken(aQuadMatch[1]);
    if (q) {
      model.quadrant_A = q;
      model.endpoint_A.quadrant = q;
      model.source_of_each_constraint['quadrant_A'] = {
        value: q,
        source: inputMode,
        explicit: true,
        confidence: 0.94,
      };
    }
  }
  if (!model.quadrant_A && !model.quadrant_B) {
    const lineQuadMatch = probLower.match(
      /(?:lies?\s+|is\s+)?in\s+(?:the\s+)?(1st|2nd|3rd|4th|first|second|third|fourth)\s+quadrant/i
    );
    if (lineQuadMatch) {
      const q = parseQuadrantToken(lineQuadMatch[1]);
      if (q) {
        model.quadrant_A = q;
        model.quadrant_B = q;
        model.endpoint_A.quadrant = q;
        model.endpoint_B.quadrant = q;
        model.source_of_each_constraint['quadrant_A'] = {
          value: q,
          source: inputMode,
          explicit: true,
          confidence: 0.9,
        };
        model.source_of_each_constraint['quadrant_B'] = {
          value: q,
          source: inputMode,
          explicit: true,
          confidence: 0.9,
        };
      }
    }
  }

  // 10. Construction method requested
  if (probLower.includes('auxiliary') || probLower.includes('auxiliary plane')) {
    model.construction_method = 'AUXILIARY_PLANE';
  } else if (probLower.includes('direct') || probLower.includes('direct projection')) {
    model.construction_method = 'DIRECT';
  } else {
    model.construction_method = 'ROTATING_LINE';
  }

  // 11. Classify Category SL-01 through SL-22
  classifyCategory(model, probLower);

  // 12. Run the deterministic solver and constraint validation
  return solveNormalizedModel(model);
}

/**
 * Classifies problem into categories SL-01 to SL-22 based on constraints
 */
function classifyCategory(model: NormalizedConstraintModel, text: string) {
  if (text.includes('trace') || text.includes('horizontal trace') || text.includes('vertical trace') || text.includes('ht') || text.includes('vt')) {
    model.category = 'SL_12_TRACES_HT_VT';
    model.categoryTitle = 'Horizontal and Vertical Traces';
    model.categoryDescription = 'Finding piercing points where line meets reference planes';
    return;
  }

  if (model.construction_method === 'AUXILIARY_PLANE') {
    model.category = 'SL_15_AUXILIARY_PLANE';
    model.categoryTitle = 'Auxiliary-Plane Method';
    model.categoryDescription = 'AIP / AVP construction for true lengths and inclinations';
    return;
  }

  if (model.perpendicular_to === 'HP') {
    model.category = 'SL_02_PERPENDICULAR_HP';
    model.categoryTitle = 'Line Perpendicular to HP';
    model.categoryDescription = 'Top view collapses to a point; front view shows true length';
    return;
  }

  if (model.perpendicular_to === 'VP') {
    model.category = 'SL_03_PERPENDICULAR_VP';
    model.categoryTitle = 'Line Perpendicular to VP';
    model.categoryDescription = 'Front view collapses to a point; top view shows true length';
    return;
  }

  if (model.parallel_to === 'BOTH') {
    model.category = 'SL_01_PARALLEL_BOTH';
    model.categoryTitle = 'Line Parallel to Both HP and VP';
    model.categoryDescription = 'Both views are parallel to XY and show true length';
    return;
  }

  if (model.parallel_to === 'VP' && model.inclination_hp_deg !== null && model.inclination_hp_deg > 0) {
    model.category = 'SL_04_INCLINED_HP_PARALLEL_VP';
    model.categoryTitle = 'Line Inclined to HP and Parallel to VP';
    model.categoryDescription = 'Front view shows true length and θ; top view parallel to XY';
    return;
  }

  if (model.parallel_to === 'HP' && model.inclination_vp_deg !== null && model.inclination_vp_deg > 0) {
    model.category = 'SL_05_INCLINED_VP_PARALLEL_HP';
    model.categoryTitle = 'Line Inclined to VP and Parallel to HP';
    model.categoryDescription = 'Top view shows true length and φ; front view parallel to XY';
    return;
  }

  if (model.front_view_length_mm !== null && model.top_view_length_mm !== null) {
    model.category = 'SL_09_FIND_TRUE_LENGTH';
    model.categoryTitle = 'Find True Length';
    model.categoryDescription = 'Calculating TL and true inclinations from apparent projections';
    return;
  }

  if (model.endpoint_A.z !== null && model.endpoint_B.z !== null && Math.sign(model.endpoint_A.z) !== Math.sign(model.endpoint_B.z)) {
    model.category = 'SL_08_DIFFERENT_QUADRANTS';
    model.categoryTitle = 'Endpoints in Different Quadrants';
    model.categoryDescription = 'Line crosses ground reference plane XY between quadrants';
    return;
  }

  if (model.endpoint_A.distHp !== null && model.endpoint_A.distVp !== null && model.endpoint_B.distHp !== null && model.endpoint_B.distVp !== null && model.dep_projector_distance_mm !== null) {
    model.category = 'SL_07_ENDPOINT_COORDINATES';
    model.categoryTitle = 'Endpoint Coordinates Given';
    model.categoryDescription = 'Deriving all lengths and angles from known endpoint positions';
    return;
  }

  if (model.front_view_angle_deg !== null && model.inclination_hp_deg === null) {
    model.category = 'SL_11_FIND_APPARENT_ANGLES';
    model.categoryTitle = 'Find Apparent Angles';
    model.categoryDescription = 'Distinguishing apparent view angles α and β from true θ and φ';
    return;
  }

  model.category = 'SL_06_INCLINED_BOTH';
  model.categoryTitle = 'Line Inclined to Both HP and VP';
  model.categoryDescription = 'General oblique line with θ and φ';
}

interface IntrinsicLineSolution {
  tl: number;
  dep: number;
  absDz: number;
  absDy: number;
  signedDz: number | null;
  signedDy: number | null;
  fv: number;
  tv: number;
  thetaDeg: number;
  phiDeg: number;
  branch:
    | 'PERP_HP'
    | 'PERP_VP'
    | 'PAR_BOTH'
    | 'PAR_VP'
    | 'PAR_HP'
    | 'FV_ALPHA_PHI'
    | 'TV_BETA_THETA'
    | 'TL_FV_TV'
    | 'FV_TV_DEP'
    | 'TL_THETA_PHI'
    | 'ENDPOINTS_DEP'
    | 'TL_ENDPOINTS'
    | 'TL_THETA_DY'
    | 'TL_PHI_DZ'
    | 'TL_THETA_DEP'
    | 'TL_PHI_DEP'
    | 'TL_THETA_FV'
    | 'TL_PHI_TV'
    | 'TL_DZ_DEP'
    | 'TL_DY_DEP'
    | 'TL_FV_DZ'
    | 'TL_TV_DY'
    | 'FV_DZ_THETA'
    | 'TV_DY_PHI'
    | 'FV_DEP_DY'
    | 'TV_DEP_DZ';
  hint: LineProblemInput['constructionHint'];
  mode: LineProblemInput['mode'];
}

function getDistinctOcrCandidates(field: string, rawList: unknown[]): unknown[] {
  const unique: unknown[] = [];
  for (const item of rawList) {
    if (item === null || item === undefined || item === '') continue;
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) continue;
      const tol = field.endsWith('_deg') ? ANGLE_DEG_TOL : lengthTol(Math.max(1, Math.abs(item)));
      if (!unique.some((u) => typeof u === 'number' && approxEqual(u, item, tol))) {
        unique.push(item);
      }
    } else if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (!unique.some((u) => typeof u === 'string' && u.toLowerCase() === trimmed.toLowerCase())) {
        unique.push(trimmed);
      }
    } else if (typeof item === 'boolean') {
      if (!unique.some((u) => typeof u === 'boolean' && u === item)) {
        unique.push(item);
      }
    }
  }
  return unique;
}

function hasManualResolution(model: NormalizedConstraintModel, field: string): boolean {
  const meta = model.source_of_each_constraint[field];
  return Boolean(meta && meta.source === 'MANUAL' && meta.explicit === true);
}

function clearDerivedState(model: NormalizedConstraintModel): void {
  model.validation_messages = [];
  model.contradiction_explanation = undefined;
  model.missing_constraints_explanation = undefined;
  model.auxiliary_view_geometry = undefined;
  model.construction_steps = [];
  model.candidate_solutions = [];
  model.solution_count = 0;

  for (const key of Object.keys(model.source_of_each_constraint)) {
    if (key.startsWith('derived:')) {
      delete model.source_of_each_constraint[key];
    }
  }

  if (!model.source_of_each_constraint['known_traces.ht']?.explicit) {
    model.known_traces.ht = null;
  }
  if (!model.source_of_each_constraint['known_traces.vt']?.explicit) {
    model.known_traces.vt = null;
  }
}

function recordSolverDerived(
  model: NormalizedConstraintModel,
  key: string,
  value: number | string | boolean,
  unit?: string,
  notes?: string
): void {
  recordDerived(model, `derived:${key}`, value, unit, notes);
}

function failInconsistent(
  model: NormalizedConstraintModel,
  messages: string[]
): NormalizedConstraintModel {
  model.validation_status = 'INCONSISTENT_CONSTRAINTS';
  model.category = 'SL_19_INCONSISTENT_CONSTRAINTS';
  model.validation_messages = messages;
  model.contradiction_explanation = messages[0];
  model.solution_count = 0;
  model.candidate_solutions = [];
  return model;
}

function failUnderdetermined(
  model: NormalizedConstraintModel,
  message: string,
  dof: number
): NormalizedConstraintModel {
  model.validation_status = 'UNDERDETERMINED';
  model.category = 'SL_20_UNDERDETERMINED';
  model.missing_constraints_explanation = message;
  model.validation_messages = [message];
  model.degrees_of_freedom = dof;
  model.solution_count = 0;
  model.candidate_solutions = [];
  return model;
}

/**
 * Validates constraints, checks OCR ambiguity, solves without fabricated defaults,
 * and independently verifies every generated ComputedLine before returning.
 */
export function solveNormalizedModel(model: NormalizedConstraintModel): NormalizedConstraintModel {
  clearDerivedState(model);

  // -------------------------------------------------------------------------
  // STAGE 1: Unresolved OCR candidate conflict gate -> UNCERTAIN_OCR
  // -------------------------------------------------------------------------
  const ocrConflictMessages: string[] = [];
  if (model.ocr_candidates && typeof model.ocr_candidates === 'object') {
    for (const [field, rawList] of Object.entries(model.ocr_candidates)) {
      if (!Array.isArray(rawList) || rawList.length < 2) continue;
      if (hasManualResolution(model, field)) continue;
      const distinct = getDistinctOcrCandidates(field, rawList);
      if (distinct.length >= 2) {
        ocrConflictMessages.push(
          `OCR ambiguity for ${field}: conflicting candidate values (${distinct.join(', ')}) cannot be resolved reliably from the available evidence.`
        );
      }
    }
  }
  if (ocrConflictMessages.length > 0) {
    model.validation_status = 'UNCERTAIN_OCR';
    model.category = 'SL_21_ERROR_DIAGNOSIS';
    model.validation_messages = ocrConflictMessages;
    model.missing_constraints_explanation = ocrConflictMessages[0];
    model.solution_count = 0;
    model.candidate_solutions = [];
    return model;
  }

  // -------------------------------------------------------------------------
  // STAGE 2: Pre-solve domain, radicand, & geometric consistency validation
  // -------------------------------------------------------------------------
  const errors: string[] = [];
  const pushErr = (msg: string) => {
    if (!errors.includes(msg)) errors.push(msg);
  };

  // Explicit wording conflicts detected by parser
  if (model.source_of_each_constraint['conflict_parallel_perp_hp']?.value === true) {
    pushErr('Contradictory constraints: Line cannot be simultaneously parallel to HP and perpendicular to HP.');
  }
  if (model.source_of_each_constraint['conflict_parallel_perp_vp']?.value === true) {
    pushErr('Contradictory constraints: Line cannot be simultaneously parallel to VP and perpendicular to VP.');
  }
  if (model.source_of_each_constraint['conflict_perp_both']?.value === true) {
    pushErr('Contradictory constraints: A straight line in 3D cannot be simultaneously perpendicular to both HP and VP.');
  }

  // Finite & domain bounds
  const tlIn = model.true_length_mm;
  const fvIn = model.front_view_length_mm;
  const tvIn = model.top_view_length_mm;
  const depIn = model.dep_projector_distance_mm;
  const thetaIn = model.inclination_hp_deg;
  const phiIn = model.inclination_vp_deg;
  const alphaIn = model.front_view_angle_deg;
  const betaIn = model.top_view_angle_deg;

  if (tlIn !== null && (!isFiniteNum(tlIn) || tlIn <= 0)) {
    pushErr(`Invalid true length (${tlIn}): True length must be a finite strictly positive number.`);
  }
  if (fvIn !== null && (!isFiniteNum(fvIn) || fvIn < 0)) {
    pushErr(`Invalid front-view length (${fvIn}): Projected length must be finite and non-negative.`);
  }
  if (tvIn !== null && (!isFiniteNum(tvIn) || tvIn < 0)) {
    pushErr(`Invalid top-view length (${tvIn}): Projected length must be finite and non-negative.`);
  }
  if (depIn !== null && (!isFiniteNum(depIn) || depIn < 0)) {
    pushErr(`Invalid projector separation DEP (${depIn}): DEP must be finite and non-negative.`);
  }
  if (thetaIn !== null && (!isFiniteNum(thetaIn) || thetaIn < 0 || thetaIn > 90)) {
    pushErr(`Invalid HP inclination θ (${thetaIn}°): Angle must be within [0°, 90°].`);
  }
  if (phiIn !== null && (!isFiniteNum(phiIn) || phiIn < 0 || phiIn > 90)) {
    pushErr(`Invalid VP inclination φ (${phiIn}°): Angle must be within [0°, 90°].`);
  }
  if (alphaIn !== null && (!isFiniteNum(alphaIn) || alphaIn < 0 || alphaIn > 90)) {
    pushErr(`Invalid front-view apparent angle α (${alphaIn}°): Angle must be within [0°, 90°].`);
  }
  if (betaIn !== null && (!isFiniteNum(betaIn) || betaIn < 0 || betaIn > 90)) {
    pushErr(`Invalid top-view apparent angle β (${betaIn}°): Angle must be within [0°, 90°].`);
  }

  // Endpoint signed coordinates
  const resZA = resolveEndpointZ(model.endpoint_A, model.endpoint_A.name);
  const resYA = resolveEndpointY(model.endpoint_A, model.endpoint_A.name);
  const resZB = resolveEndpointZ(model.endpoint_B, model.endpoint_B.name);
  const resYB = resolveEndpointY(model.endpoint_B, model.endpoint_B.name);
  if (resZA.error) pushErr(resZA.error);
  if (resYA.error) pushErr(resYA.error);
  if (resZB.error) pushErr(resZB.error);
  if (resYB.error) pushErr(resYB.error);

  const zA = resZA.value;
  const yA = resYA.value;
  const zB = resZB.value;
  const yB = resYB.value;
  const dzKnown = zA !== null && zB !== null ? zB - zA : null;
  const dyKnown = yA !== null && yB !== null ? yB - yA : null;

  // Quadrant consistency checks
  const quadA = model.quadrant_A ?? model.endpoint_A.quadrant;
  const quadB = model.quadrant_B ?? model.endpoint_B.quadrant;
  if (model.quadrant_A && model.endpoint_A.quadrant && model.quadrant_A !== model.endpoint_A.quadrant) {
    pushErr(`Conflicting quadrant constraints for endpoint ${model.endpoint_A.name}: ${model.quadrant_A} vs ${model.endpoint_A.quadrant}.`);
  }
  if (model.quadrant_B && model.endpoint_B.quadrant && model.quadrant_B !== model.endpoint_B.quadrant) {
    pushErr(`Conflicting quadrant constraints for endpoint ${model.endpoint_B.name}: ${model.quadrant_B} vs ${model.endpoint_B.quadrant}.`);
  }
  if (quadA && zA !== null && yA !== null && resZA.explicitSign && resYA.explicitSign && !matchesQuadrant(zA, yA, quadA)) {
    pushErr(`Endpoint ${model.endpoint_A.name} (${zA} mm HP, ${yA} mm VP) contradicts quadrant ${quadA}.`);
  }
  if (quadB && zB !== null && yB !== null && resZB.explicitSign && resYB.explicitSign && !matchesQuadrant(zB, yB, quadB)) {
    pushErr(`Endpoint ${model.endpoint_B.name} (${zB} mm HP, ${yB} mm VP) contradicts quadrant ${quadB}.`);
  }

  // Bail early if basic numeric / endpoint domain constraints are already invalid
  if (errors.length > 0) {
    return failInconsistent(model, errors);
  }

  const scaleLen = Math.max(
    1,
    tlIn ?? 0,
    fvIn ?? 0,
    tvIn ?? 0,
    depIn ?? 0,
    dzKnown !== null ? Math.abs(dzKnown) : 0,
    dyKnown !== null ? Math.abs(dyKnown) : 0
  );
  const tolLen = lengthTol(scaleLen);
  const tolSq = radicandTol(scaleLen * scaleLen);

  // Parallel / Perpendicular mutual exclusivity
  if (model.perpendicular_to === 'HP' && (model.parallel_to === 'HP' || model.parallel_to === 'BOTH')) {
    pushErr('Contradictory constraints: Line cannot be perpendicular to HP and parallel to HP.');
  }
  if (model.perpendicular_to === 'VP' && (model.parallel_to === 'VP' || model.parallel_to === 'BOTH')) {
    pushErr('Contradictory constraints: Line cannot be perpendicular to VP and parallel to VP.');
  }

  const isPerpHP = model.perpendicular_to === 'HP' || (thetaIn !== null && approxEqual(thetaIn, 90, ANGLE_DEG_TOL));
  const isPerpVP = model.perpendicular_to === 'VP' || (phiIn !== null && approxEqual(phiIn, 90, ANGLE_DEG_TOL));
  const isParHP =
    model.parallel_to === 'HP' ||
    model.parallel_to === 'BOTH' ||
    isPerpVP ||
    (thetaIn !== null && approxEqual(thetaIn, 0, ANGLE_DEG_TOL));
  const isParVP =
    model.parallel_to === 'VP' ||
    model.parallel_to === 'BOTH' ||
    isPerpHP ||
    (phiIn !== null && approxEqual(phiIn, 0, ANGLE_DEG_TOL));

  // Parallel / Perpendicular vs angle constraints
  if (model.parallel_to === 'HP' && thetaIn !== null && thetaIn > ANGLE_DEG_TOL) {
    pushErr(`Contradictory constraints: Line is declared parallel to HP (which requires θ = 0°), but is also specified with θ = ${thetaIn}°.`);
  }
  if (model.parallel_to === 'VP' && phiIn !== null && phiIn > ANGLE_DEG_TOL) {
    pushErr(`Contradictory constraints: Line is declared parallel to VP (which requires φ = 0°), but is also specified with φ = ${phiIn}°.`);
  }
  if (model.parallel_to === 'BOTH') {
    if (thetaIn !== null && thetaIn > ANGLE_DEG_TOL) {
      pushErr(`Contradictory constraints: Line is declared parallel to both HP and VP (requires θ = 0°), but θ = ${thetaIn}°.`);
    }
    if (phiIn !== null && phiIn > ANGLE_DEG_TOL) {
      pushErr(`Contradictory constraints: Line is declared parallel to both HP and VP (requires φ = 0°), but φ = ${phiIn}°.`);
    }
  }
  if (model.perpendicular_to === 'HP') {
    if (thetaIn !== null && Math.abs(thetaIn - 90) > ANGLE_DEG_TOL) {
      pushErr(`Contradictory constraints: Line is perpendicular to HP (requires θ = 90°), but θ = ${thetaIn}°.`);
    }
    if (phiIn !== null && phiIn > ANGLE_DEG_TOL) {
      pushErr(`Contradictory constraints: Line is perpendicular to HP (requires φ = 0°), but φ = ${phiIn}°.`);
    }
  }
  if (model.perpendicular_to === 'VP') {
    if (phiIn !== null && Math.abs(phiIn - 90) > ANGLE_DEG_TOL) {
      pushErr(`Contradictory constraints: Line is perpendicular to VP (requires φ = 90°), but φ = ${phiIn}°.`);
    }
    if (thetaIn !== null && thetaIn > ANGLE_DEG_TOL) {
      pushErr(`Contradictory constraints: Line is perpendicular to VP (requires θ = 0°), but θ = ${thetaIn}°.`);
    }
  }

  // Parallel / Perpendicular vs lengths & coordinate differences
  if (isParHP && dzKnown !== null && Math.abs(dzKnown) > tolLen) {
    pushErr(`Contradictory constraints: Line is parallel to HP (requires Δz = 0), but endpoint heights differ by ${Math.abs(dzKnown).toFixed(3)} mm.`);
  }
  if (isParVP && dyKnown !== null && Math.abs(dyKnown) > tolLen) {
    pushErr(`Contradictory constraints: Line is parallel to VP (requires Δy = 0), but endpoint VP distances differ by ${Math.abs(dyKnown).toFixed(3)} mm.`);
  }
  if (isPerpHP) {
    if (depIn !== null && depIn > tolLen) {
      pushErr(`Contradictory constraints: Line perpendicular to HP requires DEP = 0 mm, but DEP = ${depIn} mm.`);
    }
    if (tvIn !== null && tvIn > tolLen) {
      pushErr(`Contradictory constraints: Line perpendicular to HP requires Top View length = 0 mm, but TV = ${tvIn} mm.`);
    }
    if (tlIn !== null && fvIn !== null && !approxEqual(fvIn, tlIn, tolLen)) {
      pushErr(`Contradictory constraints: Line perpendicular to HP requires Front View length = True Length (${tlIn} mm), but FV = ${fvIn} mm.`);
    }
  }
  if (isPerpVP) {
    if (depIn !== null && depIn > tolLen) {
      pushErr(`Contradictory constraints: Line perpendicular to VP requires DEP = 0 mm, but DEP = ${depIn} mm.`);
    }
    if (fvIn !== null && fvIn > tolLen) {
      pushErr(`Contradictory constraints: Line perpendicular to VP requires Front View length = 0 mm, but FV = ${fvIn} mm.`);
    }
    if (tlIn !== null && tvIn !== null && !approxEqual(tvIn, tlIn, tolLen)) {
      pushErr(`Contradictory constraints: Line perpendicular to VP requires Top View length = True Length (${tlIn} mm), but TV = ${tvIn} mm.`);
    }
  }
  if (isParHP && isParVP && !isPerpHP && !isPerpVP) {
    if (tlIn !== null && fvIn !== null && !approxEqual(fvIn, tlIn, tolLen)) {
      pushErr(`Contradictory constraints: Line parallel to both HP and VP requires FV = TL (${tlIn} mm), but FV = ${fvIn} mm.`);
    }
    if (tlIn !== null && tvIn !== null && !approxEqual(tvIn, tlIn, tolLen)) {
      pushErr(`Contradictory constraints: Line parallel to both HP and VP requires TV = TL (${tlIn} mm), but TV = ${tvIn} mm.`);
    }
    if (tlIn !== null && depIn !== null && !approxEqual(depIn, tlIn, tolLen)) {
      pushErr(`Contradictory constraints: Line parallel to both HP and VP requires DEP = TL (${tlIn} mm), but DEP = ${depIn} mm.`);
    }
  }

  // Orthographic length inequalities (use scale-aware tolerance)
  if (tlIn !== null) {
    const tlTol = lengthTol(tlIn);
    if (tvIn !== null && tvIn > tlIn + tlTol) {
      pushErr(`Impossible geometry: Top-view length (${tvIn} mm) cannot exceed True Length (${tlIn} mm) in orthographic projection.`);
    }
    if (fvIn !== null && fvIn > tlIn + tlTol) {
      pushErr(`Impossible geometry: Front-view length (${fvIn} mm) cannot exceed True Length (${tlIn} mm) in orthographic projection.`);
    }
    if (depIn !== null && depIn > tlIn + tlTol) {
      pushErr(`Impossible geometry: Distance between end projectors (${depIn} mm) cannot exceed True Length (${tlIn} mm).`);
    }
    if (dzKnown !== null && Math.abs(dzKnown) > tlIn + tlTol) {
      pushErr(`Impossible geometry: Height difference |Δz| (${Math.abs(dzKnown).toFixed(3)} mm) cannot exceed True Length (${tlIn} mm).`);
    }
    if (dyKnown !== null && Math.abs(dyKnown) > tlIn + tlTol) {
      pushErr(`Impossible geometry: VP-distance difference |Δy| (${Math.abs(dyKnown).toFixed(3)} mm) cannot exceed True Length (${tlIn} mm).`);
    }
  }

  if (depIn !== null) {
    if (fvIn !== null && depIn > fvIn + lengthTol(Math.max(1, fvIn, depIn))) {
      pushErr(`Geometric violation: Distance between end projectors (${depIn} mm) cannot exceed Front View length (${fvIn} mm).`);
    }
    if (tvIn !== null && depIn > tvIn + lengthTol(Math.max(1, tvIn, depIn))) {
      pushErr(`Geometric violation: Distance between end projectors (${depIn} mm) cannot exceed Top View length (${tvIn} mm).`);
    }
  }
  if (fvIn !== null && dzKnown !== null && Math.abs(dzKnown) > fvIn + lengthTol(Math.max(1, fvIn, Math.abs(dzKnown)))) {
    pushErr(`Geometric violation: Height difference |Δz| (${Math.abs(dzKnown).toFixed(3)} mm) cannot exceed Front View length (${fvIn} mm).`);
  }
  if (tvIn !== null && dyKnown !== null && Math.abs(dyKnown) > tvIn + lengthTol(Math.max(1, tvIn, Math.abs(dyKnown)))) {
    pushErr(`Geometric violation: VP-distance difference |Δy| (${Math.abs(dyKnown).toFixed(3)} mm) cannot exceed Top View length (${tvIn} mm).`);
  }

  // True inclination Euclidean constraint: sin^2(theta) + sin^2(phi) <= 1
  if (thetaIn !== null && phiIn !== null) {
    const sTheta = Math.sin(thetaIn * DEG_TO_RAD);
    const sPhi = Math.sin(phiIn * DEG_TO_RAD);
    const angleSum = sTheta * sTheta + sPhi * sPhi;
    if (angleSum > 1 + 1e-4) {
      pushErr(
        `Impossible geometry: Because HP and VP are perpendicular reference planes (90° apart), θ = ${thetaIn}° and φ = ${phiIn}° violate sin²θ + sin²φ ≤ 1 (sum = ${angleSum.toFixed(4)}).`
      );
    }
  }

  // Apparent vs true inclination inequalities
  if (alphaIn !== null && thetaIn !== null && (fvIn === null || fvIn > tolLen)) {
    if (alphaIn < thetaIn - ANGLE_DEG_TOL) {
      pushErr(`Impossible geometry: Apparent front-view angle α (${alphaIn}°) cannot be smaller than true HP inclination θ (${thetaIn}°).`);
    }
  }
  if (betaIn !== null && phiIn !== null && (tvIn === null || tvIn > tolLen)) {
    if (betaIn < phiIn - ANGLE_DEG_TOL) {
      pushErr(`Impossible geometry: Apparent top-view angle β (${betaIn}°) cannot be smaller than true VP inclination φ (${phiIn}°).`);
    }
  }

  // Radicand & cross-equation consistency checks before solving
  if (tlIn !== null && fvIn !== null && tvIn !== null) {
    const dxSq = fvIn * fvIn + tvIn * tvIn - tlIn * tlIn;
    if (dxSq < -radicandTol(tlIn * tlIn)) {
      pushErr(
        `Impossible geometry: FV² + TV² (${(fvIn * fvIn + tvIn * tvIn).toFixed(2)}) < TL² (${(tlIn * tlIn).toFixed(2)}), yielding negative DEP² (${dxSq.toFixed(2)}).`
      );
    } else if (depIn !== null && Math.abs(depIn * depIn - Math.max(0, dxSq)) > Math.max(tolSq, 2 * tolLen * scaleLen)) {
      pushErr(
        `Contradictory constraints: DEP (${depIn} mm) conflicts with sqrt(FV² + TV² - TL²) = ${Math.sqrt(Math.max(0, dxSq)).toFixed(3)} mm.`
      );
    }
  }
  if (tlIn !== null && dzKnown !== null && dyKnown !== null) {
    const dxSq = tlIn * tlIn - dzKnown * dzKnown - dyKnown * dyKnown;
    if (dxSq < -radicandTol(tlIn * tlIn)) {
      pushErr(
        `Impossible geometry: Δz² + Δy² (${(dzKnown * dzKnown + dyKnown * dyKnown).toFixed(2)}) exceeds TL² (${(tlIn * tlIn).toFixed(2)}), yielding negative DEP².`
      );
    } else if (depIn !== null && Math.abs(depIn * depIn + dzKnown * dzKnown + dyKnown * dyKnown - tlIn * tlIn) > Math.max(tolSq, 2 * tolLen * scaleLen)) {
      pushErr(
        `Contradictory constraints: DEP² + Δy² + Δz² does not equal TL² (${(tlIn * tlIn).toFixed(2)}).`
      );
    }
  }
  if (tlIn !== null && dzKnown !== null && depIn !== null) {
    const dySq = tlIn * tlIn - dzKnown * dzKnown - depIn * depIn;
    if (dySq < -radicandTol(tlIn * tlIn)) {
      pushErr(`Impossible geometry: Δz² + DEP² exceeds TL², yielding negative Δy².`);
    }
  }
  if (tlIn !== null && dyKnown !== null && depIn !== null) {
    const dzSq = tlIn * tlIn - dyKnown * dyKnown - depIn * depIn;
    if (dzSq < -radicandTol(tlIn * tlIn)) {
      pushErr(`Impossible geometry: Δy² + DEP² exceeds TL², yielding negative Δz².`);
    }
  }
  if (fvIn !== null && depIn !== null && dzKnown !== null) {
    if (Math.abs(depIn * depIn + dzKnown * dzKnown - fvIn * fvIn) > Math.max(radicandTol(fvIn * fvIn), 2 * tolLen * scaleLen)) {
      pushErr(`Contradictory constraints: DEP² + Δz² does not equal FV² (${(fvIn * fvIn).toFixed(2)}).`);
    }
  }
  if (tvIn !== null && depIn !== null && dyKnown !== null) {
    if (Math.abs(depIn * depIn + dyKnown * dyKnown - tvIn * tvIn) > Math.max(radicandTol(tvIn * tvIn), 2 * tolLen * scaleLen)) {
      pushErr(`Contradictory constraints: DEP² + Δy² does not equal TV² (${(tvIn * tvIn).toFixed(2)}).`);
    }
  }
  if (tlIn !== null && thetaIn !== null) {
    const expectedTv = tlIn * Math.cos(thetaIn * DEG_TO_RAD);
    const expectedDz = tlIn * Math.sin(thetaIn * DEG_TO_RAD);
    if (tvIn !== null && !approxEqual(tvIn, expectedTv, Math.max(tolLen, 0.05))) {
      pushErr(`Contradictory constraints: TV (${tvIn} mm) conflicts with TL·cos(θ) = ${expectedTv.toFixed(3)} mm.`);
    }
    if (dzKnown !== null && !approxEqual(Math.abs(dzKnown), expectedDz, Math.max(tolLen, 0.05))) {
      pushErr(`Contradictory constraints: |Δz| (${Math.abs(dzKnown).toFixed(3)} mm) conflicts with TL·sin(θ) = ${expectedDz.toFixed(3)} mm.`);
    }
  }
  if (tlIn !== null && phiIn !== null) {
    const expectedFv = tlIn * Math.cos(phiIn * DEG_TO_RAD);
    const expectedDy = tlIn * Math.sin(phiIn * DEG_TO_RAD);
    if (fvIn !== null && !approxEqual(fvIn, expectedFv, Math.max(tolLen, 0.05))) {
      pushErr(`Contradictory constraints: FV (${fvIn} mm) conflicts with TL·cos(φ) = ${expectedFv.toFixed(3)} mm.`);
    }
    if (dyKnown !== null && !approxEqual(Math.abs(dyKnown), expectedDy, Math.max(tolLen, 0.05))) {
      pushErr(`Contradictory constraints: |Δy| (${Math.abs(dyKnown).toFixed(3)} mm) conflicts with TL·sin(φ) = ${expectedDy.toFixed(3)} mm.`);
    }
  }
  if (fvIn !== null && alphaIn !== null) {
    const expectedDep = fvIn * Math.cos(alphaIn * DEG_TO_RAD);
    const expectedDz = fvIn * Math.sin(alphaIn * DEG_TO_RAD);
    if (depIn !== null && !approxEqual(depIn, expectedDep, Math.max(tolLen, 0.05))) {
      pushErr(`Contradictory constraints: DEP (${depIn} mm) conflicts with FV·cos(α) = ${expectedDep.toFixed(3)} mm.`);
    }
    if (dzKnown !== null && !approxEqual(Math.abs(dzKnown), expectedDz, Math.max(tolLen, 0.05))) {
      pushErr(`Contradictory constraints: |Δz| (${Math.abs(dzKnown).toFixed(3)} mm) conflicts with FV·sin(α) = ${expectedDz.toFixed(3)} mm.`);
    }
  }
  if (tvIn !== null && betaIn !== null) {
    const expectedDep = tvIn * Math.cos(betaIn * DEG_TO_RAD);
    const expectedDy = tvIn * Math.sin(betaIn * DEG_TO_RAD);
    if (depIn !== null && !approxEqual(depIn, expectedDep, Math.max(tolLen, 0.05))) {
      pushErr(`Contradictory constraints: DEP (${depIn} mm) conflicts with TV·cos(β) = ${expectedDep.toFixed(3)} mm.`);
    }
    if (dyKnown !== null && !approxEqual(Math.abs(dyKnown), expectedDy, Math.max(tolLen, 0.05))) {
      pushErr(`Contradictory constraints: |Δy| (${Math.abs(dyKnown).toFixed(3)} mm) conflicts with TV·sin(β) = ${expectedDy.toFixed(3)} mm.`);
    }
  }
  if (depIn !== null && dzKnown !== null && dyKnown !== null && approxEqual(depIn, 0, tolLen) && approxEqual(dzKnown, 0, tolLen) && approxEqual(dyKnown, 0, tolLen)) {
    pushErr('Degenerate line: Endpoints coincide with DEP = 0 mm (True Length = 0 mm).');
  }
  if (fvIn !== null && tvIn !== null && depIn !== null && approxEqual(fvIn, 0, tolLen) && approxEqual(tvIn, 0, tolLen) && approxEqual(depIn, 0, tolLen)) {
    pushErr('Degenerate line: FV = 0, TV = 0, and DEP = 0 imply True Length = 0 mm.');
  }

  // Explicit trace consistency checks
  const explicitHt = model.source_of_each_constraint['known_traces.ht']?.explicit ? model.known_traces.ht : null;
  const explicitVt = model.source_of_each_constraint['known_traces.vt']?.explicit ? model.known_traces.vt : null;
  if (explicitHt?.exists && isParHP && zA !== null && Math.abs(zA) > tolLen) {
    pushErr('Contradictory trace constraint: Line is parallel to HP above/below HP, so no Horizontal Trace (HT) exists.');
  }
  if (explicitVt?.exists && isParVP && yA !== null && Math.abs(yA) > tolLen) {
    pushErr('Contradictory trace constraint: Line is parallel to VP in front/behind VP, so no Vertical Trace (VT) exists.');
  }

  if (errors.length > 0) {
    return failInconsistent(model, errors);
  }

  // -------------------------------------------------------------------------
  // STAGE 3: Closed-form intrinsic magnitude solver (NO fabricated defaults)
  // -------------------------------------------------------------------------
  const solvedOrErr = solveIntrinsicGeometry(model, {
    tlIn,
    fvIn,
    tvIn,
    depIn,
    thetaIn,
    phiIn,
    alphaIn,
    betaIn,
    dzKnown,
    dyKnown,
    isPerpHP,
    isPerpVP,
    isParHP,
    isParVP,
  });

  if (solvedOrErr.kind === 'inconsistent') {
    return failInconsistent(model, [solvedOrErr.message]);
  }

  if (solvedOrErr.kind === 'underdetermined') {
    // Still report deterministic trace non-finiteness when both endpoint heights/depths are known
    if (dzKnown !== null && zA !== null && zB !== null && Math.abs(dzKnown) > tolLen) {
      const tHT = -zA / dzKnown;
      const isFinite = tHT >= -1e-4 && tHT <= 1.0001;
      if (!explicitHt) {
        model.known_traces.ht = {
          exists: true,
          type: 'HT',
          x: 0,
          y: 0,
          z: 0,
          isFiniteSegment: isFinite,
          description: isFinite
            ? `Endpoint heights cross HP (t = ${tHT.toFixed(3)}), so HT lies within the finite segment, but exact (x, y) coordinates remain undetermined.`
            : `Both endpoints lie on the same side of HP (zA = ${zA} mm, zB = ${zB} mm), so the finite segment does not cross HP; the infinite extension intersects HP (exact x, y undetermined).`,
        };
        recordSolverDerived(model, 'known_traces.ht', isFinite ? 'finite' : 'extension', undefined, 'Determined from endpoint heights alone');
      }
    }
    return failUnderdetermined(model, solvedOrErr.message, solvedOrErr.dof);
  }

  const intrinsic = solvedOrErr.solution;

  // Reject degenerate zero-length line
  if (!Number.isFinite(intrinsic.tl) || intrinsic.tl <= lengthTol(1)) {
    return failInconsistent(model, ['Degenerate line: Calculated True Length is zero or invalid.']);
  }

  // Record derived intrinsic quantities honestly without mutating explicit input slots
  recordSolverDerived(model, 'true_length_mm', intrinsic.tl, 'mm', `Derived via ${intrinsic.branch}`);
  recordSolverDerived(model, 'front_view_length_mm', intrinsic.fv, 'mm', `Derived via ${intrinsic.branch}`);
  recordSolverDerived(model, 'top_view_length_mm', intrinsic.tv, 'mm', `Derived via ${intrinsic.branch}`);
  recordSolverDerived(model, 'dep_projector_distance_mm', intrinsic.dep, 'mm', `Derived via ${intrinsic.branch}`);
  recordSolverDerived(model, 'inclination_hp_deg', intrinsic.thetaDeg, 'deg', `Derived via ${intrinsic.branch}`);
  recordSolverDerived(model, 'inclination_vp_deg', intrinsic.phiDeg, 'deg', `Derived via ${intrinsic.branch}`);

  // -------------------------------------------------------------------------
  // STAGE 4: Endpoint placement & branch enumeration (NO arbitrary endpoints)
  // -------------------------------------------------------------------------
  const hasA = zA !== null && yA !== null;
  const hasB = zB !== null && yB !== null;

  if (!hasA && !hasB) {
    // Intrinsic shape & orientation are feasible and derived, but spatial placement is unspecified.
    // Do NOT fabricate endpoint A = (25, 20) to push incomplete geometry to the renderer!
    model.validation_status = 'MULTIPLE_SOLUTIONS';
    model.category = 'SL_18_MULTIPLE_SOLUTIONS';
    const msg = `Intrinsic geometry is feasible (TL = ${intrinsic.tl.toFixed(2)} mm, θ = ${intrinsic.thetaDeg.toFixed(2)}°, φ = ${intrinsic.phiDeg.toFixed(2)}°, FV = ${intrinsic.fv.toFixed(2)} mm, TV = ${intrinsic.tv.toFixed(2)} mm, DEP = ${intrinsic.dep.toFixed(2)} mm), but endpoint placement relative to HP and VP is unspecified (multiple valid spatial positions exist).`;
    model.missing_constraints_explanation = msg;
    model.validation_messages = [msg];
    model.degrees_of_freedom = zA !== null || zB !== null || yA !== null || yB !== null ? 3 : 4;
    model.solution_count = 0;
    model.candidate_solutions = [];
    return model;
  }

  const candidateTuples: Array<{ zA: number; yA: number; zB: number; yB: number; dep: number }> = [];
  const intrinsicTol = lengthTol(intrinsic.tl);

  const zSignsFor = (
    knownSign: number | null,
    targetRel: HpRelation | null,
    anchorIsOnZero: boolean,
    allowSymmetricBranch: boolean
  ): number[] => {
    if (intrinsic.absDz <= intrinsicTol) return [0];
    if (knownSign !== null) return [knownSign];
    if (targetRel === 'ABOVE') return [1];
    if (targetRel === 'BELOW') return [-1];
    if (targetRel === 'ON') return [];
    if (allowSymmetricBranch || anchorIsOnZero) return [1, -1];
    return [1];
  };

  const ySignsFor = (
    knownSign: number | null,
    targetRel: VpRelation | null,
    anchorIsOnZero: boolean,
    allowSymmetricBranch: boolean
  ): number[] => {
    if (intrinsic.absDy <= intrinsicTol) return [0];
    if (knownSign !== null) return [knownSign];
    if (targetRel === 'IN_FRONT') return [1];
    if (targetRel === 'BEHIND') return [-1];
    if (targetRel === 'ON') return [];
    if (allowSymmetricBranch || anchorIsOnZero) return [1, -1];
    return [1];
  };

  if (hasA && hasB) {
    candidateTuples.push({ zA: zA!, yA: yA!, zB: zB!, yB: yB!, dep: intrinsic.dep });
  } else if (hasA) {
    const aOnHp = model.endpoint_A.hpRelation === 'ON' && Math.abs(zA!) <= intrinsicTol;
    const aOnVp = model.endpoint_A.vpRelation === 'ON' && Math.abs(yA!) <= intrinsicTol;
    const isApparentMulti = intrinsic.branch === 'FV_TV_DEP' && model.endpoint_B.hpRelation === null && model.endpoint_B.vpRelation === null && !quadB;
    const allowSymZ = isApparentMulti || (quadB !== null && model.endpoint_B.hpRelation === null && zB === null);
    const allowSymY = isApparentMulti || (quadB !== null && model.endpoint_B.vpRelation === null && yB === null);

    if (zB !== null && yB === null) {
      const ySignOpts = ySignsFor(
        intrinsic.signedDy !== null ? Math.sign(intrinsic.signedDy) : null,
        model.endpoint_B.vpRelation,
        aOnVp,
        true
      );
      for (const sy of ySignOpts) {
        const yBCand = yA! + sy * intrinsic.absDy;
        if (quadB && !matchesQuadrant(zB, yBCand, quadB)) continue;
        candidateTuples.push({ zA: zA!, yA: yA!, zB, yB: yBCand, dep: intrinsic.dep });
      }
    } else if (yB !== null && zB === null) {
      const zSignOpts = zSignsFor(
        intrinsic.signedDz !== null ? Math.sign(intrinsic.signedDz) : null,
        model.endpoint_B.hpRelation,
        aOnHp,
        true
      );
      for (const sz of zSignOpts) {
        const zBCand = zA! + sz * intrinsic.absDz;
        if (quadB && !matchesQuadrant(zBCand, yB, quadB)) continue;
        candidateTuples.push({ zA: zA!, yA: yA!, zB: zBCand, yB, dep: intrinsic.dep });
      }
    } else {
      const zSignOpts = zSignsFor(
        intrinsic.signedDz !== null ? Math.sign(intrinsic.signedDz) : null,
        model.endpoint_B.hpRelation,
        aOnHp,
        allowSymZ
      );
      const ySignOpts = ySignsFor(
        intrinsic.signedDy !== null ? Math.sign(intrinsic.signedDy) : null,
        model.endpoint_B.vpRelation,
        aOnVp,
        allowSymY
      );
      for (const sz of zSignOpts) {
        for (const sy of ySignOpts) {
          const zBCand = zA! + sz * intrinsic.absDz;
          const yBCand = yA! + sy * intrinsic.absDy;
          if (quadB && !matchesQuadrant(zBCand, yBCand, quadB)) continue;
          if (model.endpoint_B.distHp !== null && !approxEqual(Math.abs(zBCand), model.endpoint_B.distHp, intrinsicTol)) continue;
          if (model.endpoint_B.distVp !== null && !approxEqual(Math.abs(yBCand), model.endpoint_B.distVp, intrinsicTol)) continue;
          candidateTuples.push({ zA: zA!, yA: yA!, zB: zBCand, yB: yBCand, dep: intrinsic.dep });
        }
      }
    }
  } else if (hasB) {
    // Endpoint B fully known, endpoint A unknown — solve symmetrically backward from B
    const bOnHp = model.endpoint_B.hpRelation === 'ON' && Math.abs(zB!) <= intrinsicTol;
    const bOnVp = model.endpoint_B.vpRelation === 'ON' && Math.abs(yB!) <= intrinsicTol;
    const zSignOpts = zSignsFor(null, model.endpoint_A.hpRelation, bOnHp, true);
    const ySignOpts = ySignsFor(null, model.endpoint_A.vpRelation, bOnVp, true);
    for (const sz of zSignOpts) {
      for (const sy of ySignOpts) {
        const zACand = zB! + sz * intrinsic.absDz;
        const yACand = yB! + sy * intrinsic.absDy;
        if (quadA && !matchesQuadrant(zACand, yACand, quadA)) continue;
        if (model.endpoint_A.distHp !== null && !approxEqual(Math.abs(zACand), model.endpoint_A.distHp, intrinsicTol)) continue;
        if (model.endpoint_A.distVp !== null && !approxEqual(Math.abs(yACand), model.endpoint_A.distVp, intrinsicTol)) continue;
        candidateTuples.push({ zA: zACand, yA: yACand, zB: zB!, yB: yB!, dep: intrinsic.dep });
      }
    }
  }

  // Deduplicate identical endpoint tuples
  const uniqueTuples: typeof candidateTuples = [];
  for (const t of candidateTuples) {
    const dup = uniqueTuples.some(
      (u) =>
        approxEqual(u.zA, t.zA, intrinsicTol) &&
        approxEqual(u.yA, t.yA, intrinsicTol) &&
        approxEqual(u.zB, t.zB, intrinsicTol) &&
        approxEqual(u.yB, t.yB, intrinsicTol) &&
        approxEqual(u.dep, t.dep, intrinsicTol)
    );
    if (!dup) uniqueTuples.push(t);
  }

  if (uniqueTuples.length === 0) {
    return failInconsistent(model, [
      'No valid endpoint placement satisfies all specified HP/VP distance and quadrant constraints simultaneously.',
    ]);
  }

  // -------------------------------------------------------------------------
  // STAGE 5: Build ComputedLine candidates & independently verify each one
  // -------------------------------------------------------------------------
  const verifiedCandidates: ComputedLine[] = [];
  const verificationErrors: string[] = [];

  for (const cand of uniqueTuples) {
    const relZA = hpRelationFromZ(cand.zA);
    const relYA = vpRelationFromY(cand.yA);
    const relZB = hpRelationFromZ(cand.zB);
    const relYB = vpRelationFromY(cand.yB);

    const inputForm: LineProblemInput = {
      mode: 'END_POINTS',
      constructionHint: intrinsic.hint,
      nameA: model.endpoint_A.name,
      nameB: model.endpoint_B.name,
      color: '#2563eb',
      endA: {
        name: model.endpoint_A.name,
        hpRelation: relZA,
        distanceHp: relZA === 'ON' ? 0 : Math.abs(cand.zA),
        vpRelation: relYA,
        distanceVp: relYA === 'ON' ? 0 : Math.abs(cand.yA),
      },
      endB: {
        name: model.endpoint_B.name,
        hpRelation: relZB,
        distanceHp: relZB === 'ON' ? 0 : Math.abs(cand.zB),
        vpRelation: relYB,
        distanceVp: relYB === 'ON' ? 0 : Math.abs(cand.yB),
      },
      dep: cand.dep,
      trueLength: intrinsic.tl,
      thetaDeg: intrinsic.thetaDeg,
      phiDeg: intrinsic.phiDeg,
      frontViewLength: intrinsic.fv,
      topViewLength: intrinsic.tv,
      alphaDeg: alphaIn ?? undefined,
      betaDeg: betaIn ?? undefined,
      endBQuadrant: endBQuadrantFromZY(cand.zB, cand.yB),
      targetQuadrantB: quadrantFromZY(cand.zB, cand.yB),
    };

    const line = computeLineProjection(inputForm);
    const verify = verifyComputedSolution(model, line);
    if (!verify.ok) {
      verificationErrors.push(...verify.errors);
      continue;
    }
    verifiedCandidates.push(line);
  }

  if (verifiedCandidates.length === 0) {
    return failInconsistent(
      model,
      verificationErrors.length > 0
        ? verificationErrors
        : ['Calculated geometry failed independent post-solve verification against the input constraints.']
    );
  }

  const primary = verifiedCandidates[0];
  model.candidate_solutions = verifiedCandidates;
  model.solution_count = verifiedCandidates.length;

  if (verifiedCandidates.length > 1) {
    model.validation_status = 'MULTIPLE_SOLUTIONS';
    model.category = 'SL_18_MULTIPLE_SOLUTIONS';
    const msg = `${verifiedCandidates.length} valid distinct solutions satisfy all known constraints (e.g., multiple endpoint quadrant branches). Specify endpoint HP/VP relations or quadrant to isolate a unique solution.`;
    model.missing_constraints_explanation = msg;
    model.validation_messages = [msg];
    model.degrees_of_freedom = 1;
  } else {
    model.validation_status = 'VALID';
    model.degrees_of_freedom = 0;
  }

  // Traces calculation with finite segment vs extension distinction (SL-12 / TEST 8)
  computeTracesAnalysis(model, primary);

  // Auxiliary plane calculations (SL-15)
  computeAuxiliaryPlaneGeometry(model, primary);

  // Step-by-step engineering drafting procedure
  generateConstructionSteps(model, primary);

  return model;
}

/**
 * Solves intrinsic magnitudes (TL, DEP, |dz|, |dy|, FV, TV, theta, phi) strictly from
 * mathematically sufficient constraint combinations. Never invents default values.
 */
function solveIntrinsicGeometry(
  model: NormalizedConstraintModel,
  c: {
    tlIn: number | null;
    fvIn: number | null;
    tvIn: number | null;
    depIn: number | null;
    thetaIn: number | null;
    phiIn: number | null;
    alphaIn: number | null;
    betaIn: number | null;
    dzKnown: number | null;
    dyKnown: number | null;
    isPerpHP: boolean;
    isPerpVP: boolean;
    isParHP: boolean;
    isParVP: boolean;
  }
):
  | { kind: 'ok'; solution: IntrinsicLineSolution }
  | { kind: 'inconsistent'; message: string }
  | { kind: 'underdetermined'; message: string; dof: number } {
  const { tlIn, fvIn, tvIn, depIn, thetaIn, phiIn, alphaIn, betaIn, dzKnown, dyKnown, isPerpHP, isPerpVP, isParHP, isParVP } = c;
  const absDzKnown = dzKnown !== null ? Math.abs(dzKnown) : null;
  const absDyKnown = dyKnown !== null ? Math.abs(dyKnown) : null;

  const makeSol = (
    branch: IntrinsicLineSolution['branch'],
    tl: number,
    dep: number,
    absDz: number,
    absDy: number,
    hint: LineProblemInput['constructionHint'] = 'rotating',
    mode: LineProblemInput['mode'] = 'END_POINTS'
  ): { kind: 'ok'; solution: IntrinsicLineSolution } | { kind: 'inconsistent'; message: string } => {
    if (!isFiniteNum(tl) || tl <= lengthTol(1)) {
      return { kind: 'inconsistent', message: `Degenerate or invalid True Length (${tl}).` };
    }
    if (!isFiniteNum(dep) || dep < 0 || !isFiniteNum(absDz) || absDz < 0 || !isFiniteNum(absDy) || absDy < 0) {
      return { kind: 'inconsistent', message: 'Derived line components must be finite and non-negative.' };
    }
    const fv = Math.sqrt(dep * dep + absDz * absDz);
    const tv = Math.sqrt(dep * dep + absDy * absDy);
    const thetaRes = safeAsinDeg(absDz / tl);
    const phiRes = safeAsinDeg(absDy / tl);
    if (!thetaRes.ok || !phiRes.ok) {
      return { kind: 'inconsistent', message: 'Derived component ratio exceeds 1, violating Euclidean projection.' };
    }
    return {
      kind: 'ok',
      solution: {
        tl,
        dep,
        absDz,
        absDy,
        signedDz: dzKnown,
        signedDy: dyKnown,
        fv,
        tv,
        thetaDeg: thetaRes.value,
        phiDeg: phiRes.value,
        branch,
        hint,
        mode,
      },
    };
  };

  // 1. Perpendicular to HP (θ = 90°, φ = 0°, DEP = 0, TV = 0, FV = TL = |dz|)
  if (isPerpHP) {
    const tl = tlIn ?? fvIn ?? absDzKnown;
    if (tl === null) {
      return {
        kind: 'underdetermined',
        dof: 1,
        message: 'Line is perpendicular to HP, but no length constraint (True Length, Front View length, or endpoint height difference) is specified.',
      };
    }
    return makeSol('PERP_HP', tl, 0, tl, 0, 'rotating');
  }

  // 2. Perpendicular to VP (φ = 90°, θ = 0°, DEP = 0, FV = 0, TV = TL = |dy|)
  if (isPerpVP) {
    const tl = tlIn ?? tvIn ?? absDyKnown;
    if (tl === null) {
      return {
        kind: 'underdetermined',
        dof: 1,
        message: 'Line is perpendicular to VP, but no length constraint (True Length, Top View length, or endpoint VP-distance difference) is specified.',
      };
    }
    return makeSol('PERP_VP', tl, 0, 0, tl, 'rotating');
  }

  // 3. Parallel to BOTH HP and VP (θ = 0°, φ = 0°, dz = 0, dy = 0, FV = TV = DEP = TL)
  if (isParHP && isParVP) {
    const tl = tlIn ?? fvIn ?? tvIn ?? depIn;
    if (tl === null) {
      return {
        kind: 'underdetermined',
        dof: 1,
        message: 'Line is parallel to both HP and VP, but no length constraint (TL, FV, TV, or DEP) is specified.',
      };
    }
    return makeSol('PAR_BOTH', tl, tl, 0, 0, 'rotating');
  }

  // 4. Parallel to VP (φ = 0°, dy = 0, FV = TL, TV = DEP, |dz| = TL sin θ)
  if (isParVP) {
    const tlKnown = tlIn ?? fvIn;
    const depKnown = depIn ?? tvIn;
    const thetaEff = thetaIn ?? alphaIn;
    if (tlKnown !== null && thetaEff !== null) {
      const absDz = tlKnown * Math.sin(thetaEff * DEG_TO_RAD);
      const dep = tlKnown * Math.cos(thetaEff * DEG_TO_RAD);
      return makeSol('PAR_VP', tlKnown, dep, absDz, 0, 'rotating');
    }
    if (tlKnown !== null && depKnown !== null) {
      const dzRes = safeSqrt(tlKnown * tlKnown - depKnown * depKnown, tlKnown * tlKnown);
      if (!dzRes.ok) return { kind: 'inconsistent', message: 'DEP/TV exceeds True Length for a line parallel to VP.' };
      return makeSol('PAR_VP', tlKnown, depKnown, dzRes.value, 0, 'rotating');
    }
    if (tlKnown !== null && absDzKnown !== null) {
      const depRes = safeSqrt(tlKnown * tlKnown - absDzKnown * absDzKnown, tlKnown * tlKnown);
      if (!depRes.ok) return { kind: 'inconsistent', message: '|Δz| exceeds True Length for a line parallel to VP.' };
      return makeSol('PAR_VP', tlKnown, depRes.value, absDzKnown, 0, 'rotating');
    }
    if (depKnown !== null && absDzKnown !== null) {
      const tl = Math.sqrt(depKnown * depKnown + absDzKnown * absDzKnown);
      return makeSol('PAR_VP', tl, depKnown, absDzKnown, 0, 'rotating');
    }
    if (depKnown !== null && thetaEff !== null && thetaEff < 90 - 1e-4) {
      const cosT = Math.cos(thetaEff * DEG_TO_RAD);
      const tl = depKnown / cosT;
      return makeSol('PAR_VP', tl, depKnown, tl * Math.sin(thetaEff * DEG_TO_RAD), 0, 'rotating');
    }
    if (absDzKnown !== null && thetaEff !== null && thetaEff > 1e-4) {
      const sinT = Math.sin(thetaEff * DEG_TO_RAD);
      const tl = absDzKnown / sinT;
      return makeSol('PAR_VP', tl, tl * Math.cos(thetaEff * DEG_TO_RAD), absDzKnown, 0, 'rotating');
    }
    return {
      kind: 'underdetermined',
      dof: 2,
      message: 'Line is parallel to VP, but insufficient length/inclination constraints are given to determine θ and projected length (never assuming a default angle).',
    };
  }

  // 5. Parallel to HP (θ = 0°, dz = 0, TV = TL, FV = DEP, |dy| = TL sin φ)
  if (isParHP) {
    const tlKnown = tlIn ?? tvIn;
    const depKnown = depIn ?? fvIn;
    const phiEff = phiIn ?? betaIn;
    if (tlKnown !== null && phiEff !== null) {
      const absDy = tlKnown * Math.sin(phiEff * DEG_TO_RAD);
      const dep = tlKnown * Math.cos(phiEff * DEG_TO_RAD);
      return makeSol('PAR_HP', tlKnown, dep, 0, absDy, 'rotating');
    }
    if (tlKnown !== null && depKnown !== null) {
      const dyRes = safeSqrt(tlKnown * tlKnown - depKnown * depKnown, tlKnown * tlKnown);
      if (!dyRes.ok) return { kind: 'inconsistent', message: 'DEP/FV exceeds True Length for a line parallel to HP.' };
      return makeSol('PAR_HP', tlKnown, depKnown, 0, dyRes.value, 'rotating');
    }
    if (tlKnown !== null && absDyKnown !== null) {
      const depRes = safeSqrt(tlKnown * tlKnown - absDyKnown * absDyKnown, tlKnown * tlKnown);
      if (!depRes.ok) return { kind: 'inconsistent', message: '|Δy| exceeds True Length for a line parallel to HP.' };
      return makeSol('PAR_HP', tlKnown, depRes.value, 0, absDyKnown, 'rotating');
    }
    if (depKnown !== null && absDyKnown !== null) {
      const tl = Math.sqrt(depKnown * depKnown + absDyKnown * absDyKnown);
      return makeSol('PAR_HP', tl, depKnown, 0, absDyKnown, 'rotating');
    }
    if (depKnown !== null && phiEff !== null && phiEff < 90 - 1e-4) {
      const cosP = Math.cos(phiEff * DEG_TO_RAD);
      const tl = depKnown / cosP;
      return makeSol('PAR_HP', tl, depKnown, 0, tl * Math.sin(phiEff * DEG_TO_RAD), 'rotating');
    }
    if (absDyKnown !== null && phiEff !== null && phiEff > 1e-4) {
      const sinP = Math.sin(phiEff * DEG_TO_RAD);
      const tl = absDyKnown / sinP;
      return makeSol('PAR_HP', tl, tl * Math.cos(phiEff * DEG_TO_RAD), 0, absDyKnown, 'rotating');
    }
    return {
      kind: 'underdetermined',
      dof: 2,
      message: 'Line is parallel to HP, but insufficient length/inclination constraints are given to determine φ and projected length (never assuming a default angle).',
    };
  }

  // 6. FV + α + φ (PQ case)
  if (tlIn === null && fvIn !== null && alphaIn !== null && phiIn !== null) {
    const cosPhi = Math.cos(phiIn * DEG_TO_RAD);
    if (cosPhi <= 1e-6) {
      return {
        kind: 'inconsistent',
        message: 'Cannot compute True Length from Front View length when φ = 90° (cos φ = 0).',
      };
    }
    const solvedTL = fvIn / cosPhi;
    const dep = fvIn * Math.cos(alphaIn * DEG_TO_RAD);
    const absDz = fvIn * Math.sin(alphaIn * DEG_TO_RAD);
    const absDy = solvedTL * Math.sin(phiIn * DEG_TO_RAD);
    return makeSol('FV_ALPHA_PHI', solvedTL, dep, absDz, absDy, 'fv-alpha-phi');
  }

  // 7. TV + β + θ (RS case)
  if (tlIn === null && tvIn !== null && betaIn !== null && thetaIn !== null) {
    const cosTheta = Math.cos(thetaIn * DEG_TO_RAD);
    if (cosTheta <= 1e-6) {
      return {
        kind: 'inconsistent',
        message: 'Cannot compute True Length from Top View length when θ = 90° (cos θ = 0).',
      };
    }
    const solvedTL = tvIn / cosTheta;
    const dep = tvIn * Math.cos(betaIn * DEG_TO_RAD);
    const absDy = tvIn * Math.sin(betaIn * DEG_TO_RAD);
    const absDz = solvedTL * Math.sin(thetaIn * DEG_TO_RAD);
    return makeSol('TV_BETA_THETA', solvedTL, dep, absDz, absDy, 'tv-beta-theta');
  }

  // 8. TL + FV + TV (EF case) — uniquely determines θ, φ, DEP
  if (tlIn !== null && fvIn !== null && tvIn !== null) {
    const dxRes = safeSqrt(fvIn * fvIn + tvIn * tvIn - tlIn * tlIn, tlIn * tlIn);
    if (!dxRes.ok) {
      return {
        kind: 'inconsistent',
        message: `Impossible geometry: FV² + TV² < TL² (radicand = ${dxRes.radicand.toFixed(3)} mm²).`,
      };
    }
    const dzRes = safeSqrt(tlIn * tlIn - tvIn * tvIn, tlIn * tlIn);
    const dyRes = safeSqrt(tlIn * tlIn - fvIn * fvIn, tlIn * tlIn);
    if (!dzRes.ok || !dyRes.ok) {
      return {
        kind: 'inconsistent',
        message: 'Impossible geometry: Projected view length exceeds True Length.',
      };
    }
    return makeSol('TL_FV_TV', tlIn, dxRes.value, dzRes.value, dyRes.value, 'tl-views');
  }

  // 9. Apparent lengths FV + TV + (DEP or α or β), TL unknown
  if (tlIn === null && fvIn !== null && tvIn !== null) {
    let effDep: number | null = depIn;
    if (effDep === null && alphaIn !== null) {
      effDep = fvIn * Math.cos(alphaIn * DEG_TO_RAD);
    } else if (effDep === null && betaIn !== null) {
      effDep = tvIn * Math.cos(betaIn * DEG_TO_RAD);
    }
    if (effDep === null) {
      return {
        kind: 'underdetermined',
        dof: 1,
        message: 'Front-view and top-view lengths alone do not uniquely determine True Length without DEP, True Length, or an apparent angle (α or β).',
      };
    }
    const dzRes = safeSqrt(fvIn * fvIn - effDep * effDep, Math.max(1, fvIn * fvIn));
    const dyRes = safeSqrt(tvIn * tvIn - effDep * effDep, Math.max(1, tvIn * tvIn));
    if (!dzRes.ok) {
      return { kind: 'inconsistent', message: `DEP (${effDep.toFixed(3)} mm) exceeds Front View length (${fvIn} mm).` };
    }
    if (!dyRes.ok) {
      return { kind: 'inconsistent', message: `DEP (${effDep.toFixed(3)} mm) exceeds Top View length (${tvIn} mm).` };
    }
    const solvedTL = Math.sqrt(effDep * effDep + dyRes.value * dyRes.value + dzRes.value * dzRes.value);
    return makeSol('FV_TV_DEP', solvedTL, effDep, dzRes.value, dyRes.value, 'apparent-views', 'APPARENT_VALUES');
  }

  // 10. TL + θ + φ
  if (tlIn !== null && thetaIn !== null && phiIn !== null) {
    const absDz = tlIn * Math.sin(thetaIn * DEG_TO_RAD);
    const absDy = tlIn * Math.sin(phiIn * DEG_TO_RAD);
    const dxRes = safeSqrt(tlIn * tlIn - absDy * absDy - absDz * absDz, tlIn * tlIn);
    if (!dxRes.ok) {
      return {
        kind: 'inconsistent',
        message: `Impossible geometry: θ = ${thetaIn}° and φ = ${phiIn}° yield negative DEP² (${dxRes.radicand.toFixed(3)} mm²).`,
      };
    }
    return makeSol('TL_THETA_PHI', tlIn, dxRes.value, absDz, absDy, 'rotating');
  }

  // 11. Both endpoint differences + DEP -> Right-Angled Triangle Method
  if (absDzKnown !== null && absDyKnown !== null && depIn !== null) {
    const solvedTL = Math.sqrt(depIn * depIn + absDyKnown * absDyKnown + absDzKnown * absDzKnown);
    return makeSol('ENDPOINTS_DEP', solvedTL, depIn, absDzKnown, absDyKnown, 'triangle');
  }

  // 12. TL + both endpoint differences -> TL locus
  if (tlIn !== null && absDzKnown !== null && absDyKnown !== null) {
    const dxRes = safeSqrt(tlIn * tlIn - absDyKnown * absDyKnown - absDzKnown * absDzKnown, tlIn * tlIn);
    if (!dxRes.ok) {
      return {
        kind: 'inconsistent',
        message: `Impossible geometry: Δz² + Δy² exceeds TL² (radicand = ${dxRes.radicand.toFixed(3)} mm²).`,
      };
    }
    return makeSol('TL_ENDPOINTS', tlIn, dxRes.value, absDzKnown, absDyKnown, 'tl-locus');
  }

  // 13. Mixed closed-form pairs involving TL
  if (tlIn !== null && thetaIn !== null && absDyKnown !== null) {
    const absDz = tlIn * Math.sin(thetaIn * DEG_TO_RAD);
    const dxRes = safeSqrt(tlIn * tlIn - absDz * absDz - absDyKnown * absDyKnown, tlIn * tlIn);
    if (!dxRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry: (TL·sin θ)² + Δy² exceeds TL².' };
    return makeSol('TL_THETA_DY', tlIn, dxRes.value, absDz, absDyKnown, 'rotating');
  }
  if (tlIn !== null && phiIn !== null && absDzKnown !== null) {
    const absDy = tlIn * Math.sin(phiIn * DEG_TO_RAD);
    const dxRes = safeSqrt(tlIn * tlIn - absDy * absDy - absDzKnown * absDzKnown, tlIn * tlIn);
    if (!dxRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry: (TL·sin φ)² + Δz² exceeds TL².' };
    return makeSol('TL_PHI_DZ', tlIn, dxRes.value, absDzKnown, absDy, 'rotating');
  }
  if (tlIn !== null && thetaIn !== null && depIn !== null) {
    const absDz = tlIn * Math.sin(thetaIn * DEG_TO_RAD);
    const dyRes = safeSqrt(tlIn * tlIn - absDz * absDz - depIn * depIn, tlIn * tlIn);
    if (!dyRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry: (TL·sin θ)² + DEP² exceeds TL².' };
    return makeSol('TL_THETA_DEP', tlIn, depIn, absDz, dyRes.value, 'rotating');
  }
  if (tlIn !== null && phiIn !== null && depIn !== null) {
    const absDy = tlIn * Math.sin(phiIn * DEG_TO_RAD);
    const dzRes = safeSqrt(tlIn * tlIn - absDy * absDy - depIn * depIn, tlIn * tlIn);
    if (!dzRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry: (TL·sin φ)² + DEP² exceeds TL².' };
    return makeSol('TL_PHI_DEP', tlIn, depIn, dzRes.value, absDy, 'rotating');
  }
  if (tlIn !== null && thetaIn !== null && fvIn !== null) {
    const absDz = tlIn * Math.sin(thetaIn * DEG_TO_RAD);
    const dxRes = safeSqrt(fvIn * fvIn - absDz * absDz, Math.max(1, fvIn * fvIn));
    const dyRes = safeSqrt(tlIn * tlIn - fvIn * fvIn, tlIn * tlIn);
    if (!dxRes.ok || !dyRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry combining TL, θ, and FV.' };
    return makeSol('TL_THETA_FV', tlIn, dxRes.value, absDz, dyRes.value, 'tl-views');
  }
  if (tlIn !== null && phiIn !== null && tvIn !== null) {
    const absDy = tlIn * Math.sin(phiIn * DEG_TO_RAD);
    const dxRes = safeSqrt(tvIn * tvIn - absDy * absDy, Math.max(1, tvIn * tvIn));
    const dzRes = safeSqrt(tlIn * tlIn - tvIn * tvIn, tlIn * tlIn);
    if (!dxRes.ok || !dzRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry combining TL, φ, and TV.' };
    return makeSol('TL_PHI_TV', tlIn, dxRes.value, dzRes.value, absDy, 'tl-views');
  }
  if (tlIn !== null && absDzKnown !== null && depIn !== null) {
    const dyRes = safeSqrt(tlIn * tlIn - absDzKnown * absDzKnown - depIn * depIn, tlIn * tlIn);
    if (!dyRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry: Δz² + DEP² exceeds TL².' };
    return makeSol('TL_DZ_DEP', tlIn, depIn, absDzKnown, dyRes.value, 'tl-locus');
  }
  if (tlIn !== null && absDyKnown !== null && depIn !== null) {
    const dzRes = safeSqrt(tlIn * tlIn - absDyKnown * absDyKnown - depIn * depIn, tlIn * tlIn);
    if (!dzRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry: Δy² + DEP² exceeds TL².' };
    return makeSol('TL_DY_DEP', tlIn, depIn, dzRes.value, absDyKnown, 'tl-locus');
  }
  if (tlIn !== null && fvIn !== null && absDzKnown !== null) {
    const dxRes = safeSqrt(fvIn * fvIn - absDzKnown * absDzKnown, Math.max(1, fvIn * fvIn));
    const dyRes = safeSqrt(tlIn * tlIn - fvIn * fvIn, tlIn * tlIn);
    if (!dxRes.ok || !dyRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry combining TL, FV, and Δz.' };
    return makeSol('TL_FV_DZ', tlIn, dxRes.value, absDzKnown, dyRes.value, 'tl-views');
  }
  if (tlIn !== null && tvIn !== null && absDyKnown !== null) {
    const dxRes = safeSqrt(tvIn * tvIn - absDyKnown * absDyKnown, Math.max(1, tvIn * tvIn));
    const dzRes = safeSqrt(tlIn * tlIn - tvIn * tvIn, tlIn * tlIn);
    if (!dxRes.ok || !dzRes.ok) return { kind: 'inconsistent', message: 'Impossible geometry combining TL, TV, and Δy.' };
    return makeSol('TL_TV_DY', tlIn, dxRes.value, dzRes.value, absDyKnown, 'tl-views');
  }

  // 14. Projection view + one component + corresponding true angle
  if (fvIn !== null && absDzKnown !== null && thetaIn !== null && thetaIn > 1e-4) {
    const dxRes = safeSqrt(fvIn * fvIn - absDzKnown * absDzKnown, Math.max(1, fvIn * fvIn));
    if (!dxRes.ok) return { kind: 'inconsistent', message: 'Height difference |Δz| exceeds Front View length.' };
    const tl = absDzKnown / Math.sin(thetaIn * DEG_TO_RAD);
    const dyRes = safeSqrt(tl * tl - fvIn * fvIn, tl * tl);
    if (!dyRes.ok) return { kind: 'inconsistent', message: 'Front View length exceeds derived True Length.' };
    return makeSol('FV_DZ_THETA', tl, dxRes.value, absDzKnown, dyRes.value, 'rotating');
  }
  if (tvIn !== null && absDyKnown !== null && phiIn !== null && phiIn > 1e-4) {
    const dxRes = safeSqrt(tvIn * tvIn - absDyKnown * absDyKnown, Math.max(1, tvIn * tvIn));
    if (!dxRes.ok) return { kind: 'inconsistent', message: 'VP-distance difference |Δy| exceeds Top View length.' };
    const tl = absDyKnown / Math.sin(phiIn * DEG_TO_RAD);
    const dzRes = safeSqrt(tl * tl - tvIn * tvIn, tl * tl);
    if (!dzRes.ok) return { kind: 'inconsistent', message: 'Top View length exceeds derived True Length.' };
    return makeSol('TV_DY_PHI', tl, dxRes.value, dzRes.value, absDyKnown, 'rotating');
  }
  if (fvIn !== null && depIn !== null && absDyKnown !== null) {
    const dzRes = safeSqrt(fvIn * fvIn - depIn * depIn, Math.max(1, fvIn * fvIn));
    if (!dzRes.ok) return { kind: 'inconsistent', message: 'DEP exceeds Front View length.' };
    const tl = Math.sqrt(fvIn * fvIn + absDyKnown * absDyKnown);
    return makeSol('FV_DEP_DY', tl, depIn, dzRes.value, absDyKnown, 'rotating');
  }
  if (tvIn !== null && depIn !== null && absDzKnown !== null) {
    const dyRes = safeSqrt(tvIn * tvIn - depIn * depIn, Math.max(1, tvIn * tvIn));
    if (!dyRes.ok) return { kind: 'inconsistent', message: 'DEP exceeds Top View length.' };
    const tl = Math.sqrt(tvIn * tvIn + absDzKnown * absDzKnown);
    return makeSol('TV_DEP_DZ', tl, depIn, absDzKnown, dyRes.value, 'rotating');
  }

  // Otherwise: genuinely UNDERDETERMINED — explain specifically what is missing!
  if (alphaIn !== null && thetaIn === null && !isParVP) {
    return {
      kind: 'underdetermined',
      dof: 3,
      message: `Front-view angle with XY (α = ${alphaIn}°) is an apparent angle, which cannot be equated to true inclination θ without knowing the line's orientation to VP, true length, or top-view projection.`,
    };
  }
  if (betaIn !== null && phiIn === null && !isParHP) {
    return {
      kind: 'underdetermined',
      dof: 3,
      message: `Top-view angle with XY (β = ${betaIn}°) is an apparent angle, which cannot be equated to true inclination φ without knowing the line's orientation to HP, true length, or front-view projection.`,
    };
  }
  if (tlIn === null && fvIn === null && tvIn === null) {
    return {
      kind: 'underdetermined',
      dof: 5,
      message: 'Insufficient dimension constraints: Neither True Length nor projected view lengths are defined. Specify at least one length constraint.',
    };
  }
  const missing: string[] = [];
  if (phiIn === null && fvIn === null && depIn === null && absDyKnown === null) {
    missing.push('VP inclination (φ), Front View length (FV), DEP, or both endpoint VP distances');
  }
  if (thetaIn === null && tvIn === null && depIn === null && absDzKnown === null) {
    missing.push('HP inclination (θ), Top View length (TV), DEP, or both endpoint HP heights');
  }
  return {
    kind: 'underdetermined',
    dof: Math.max(1, missing.length),
    message:
      missing.length > 0
        ? `Underdetermined straight-line problem: Missing ${missing.join(' and ')}. No default values are assumed.`
        : 'Insufficient independent constraints to uniquely determine the line geometry. Provide an additional length, angle, DEP, or endpoint constraint.',
  };
}

/**
 * Independently recomputes and verifies all Euclidean, angle, endpoint, quadrant,
 * and trace relationships of a completed ComputedLine against the input model.
 */
function verifyComputedSolution(
  model: NormalizedConstraintModel,
  line: ComputedLine
): { ok: boolean; errors: string[] } {
  const errs: string[] = [];
  const { xA, yA, zA, xB, yB, zB } = line;
  if (![xA, yA, zA, xB, yB, zB].every(isFiniteNum)) {
    return { ok: false, errors: ['Computed endpoint coordinates contain non-finite values.'] };
  }

  const dx = Math.abs(xB - xA);
  const dy = yB - yA;
  const dz = zB - zA;
  const tlCalc = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const fvCalc = Math.sqrt(dx * dx + dz * dz);
  const tvCalc = Math.sqrt(dx * dx + dy * dy);
  const tol = lengthTol(Math.max(1, tlCalc));
  const sqTol = radicandTol(Math.max(1, tlCalc * tlCalc));

  if (tlCalc <= lengthTol(1)) {
    errs.push('Computed line has zero true length (degenerate segment).');
    return { ok: false, errors: errs };
  }

  // Pythagorean identities
  if (Math.abs(line.trueLength * line.trueLength - (dx * dx + dy * dy + dz * dz)) > sqTol) {
    errs.push(`Post-solve check failed: TL² (${(line.trueLength * line.trueLength).toFixed(4)}) != dep² + dy² + dz² (${(dx * dx + dy * dy + dz * dz).toFixed(4)}).`);
  }
  if (Math.abs(line.frontViewLength * line.frontViewLength - (dx * dx + dz * dz)) > sqTol) {
    errs.push(`Post-solve check failed: FV² (${(line.frontViewLength * line.frontViewLength).toFixed(4)}) != dep² + dz² (${(dx * dx + dz * dz).toFixed(4)}).`);
  }
  if (Math.abs(line.topViewLength * line.topViewLength - (dx * dx + dy * dy)) > sqTol) {
    errs.push(`Post-solve check failed: TV² (${(line.topViewLength * line.topViewLength).toFixed(4)}) != dep² + dy² (${(dx * dx + dy * dy).toFixed(4)}).`);
  }
  if (!approxEqual(line.dep, dx, tol)) {
    errs.push(`Post-solve check failed: Reported DEP (${line.dep}) != |xB - xA| (${dx}).`);
  }

  // Check against input constraints
  if (model.true_length_mm !== null && !approxEqual(tlCalc, model.true_length_mm, Math.max(tol, 0.05))) {
    errs.push(`Post-solve check failed: Computed TL (${tlCalc.toFixed(3)} mm) != given TL (${model.true_length_mm} mm).`);
  }
  if (model.front_view_length_mm !== null && !approxEqual(fvCalc, model.front_view_length_mm, Math.max(tol, 0.05))) {
    errs.push(`Post-solve check failed: Computed FV (${fvCalc.toFixed(3)} mm) != given FV (${model.front_view_length_mm} mm).`);
  }
  if (model.top_view_length_mm !== null && !approxEqual(tvCalc, model.top_view_length_mm, Math.max(tol, 0.05))) {
    errs.push(`Post-solve check failed: Computed TV (${tvCalc.toFixed(3)} mm) != given TV (${model.top_view_length_mm} mm).`);
  }
  if (model.dep_projector_distance_mm !== null && !approxEqual(dx, model.dep_projector_distance_mm, Math.max(tol, 0.05))) {
    errs.push(`Post-solve check failed: Computed DEP (${dx.toFixed(3)} mm) != given DEP (${model.dep_projector_distance_mm} mm).`);
  }

  // True and apparent angles
  const thetaRes = safeAsinDeg(Math.abs(dz) / tlCalc);
  const phiRes = safeAsinDeg(Math.abs(dy) / tlCalc);
  if (!thetaRes.ok || !phiRes.ok) {
    errs.push('Post-solve check failed: True inclination sine ratio exceeds 1.');
  } else {
    if (!approxEqual(line.thetaDeg, thetaRes.value, ANGLE_DEG_TOL)) {
      errs.push(`Post-solve check failed: Reported θ (${line.thetaDeg.toFixed(3)}°) != recomputed θ (${thetaRes.value.toFixed(3)}°).`);
    }
    if (!approxEqual(line.phiDeg, phiRes.value, ANGLE_DEG_TOL)) {
      errs.push(`Post-solve check failed: Reported φ (${line.phiDeg.toFixed(3)}°) != recomputed φ (${phiRes.value.toFixed(3)}°).`);
    }
    if (model.inclination_hp_deg !== null && !approxEqual(thetaRes.value, model.inclination_hp_deg, ANGLE_DEG_TOL)) {
      errs.push(`Post-solve check failed: Recomputed θ (${thetaRes.value.toFixed(3)}°) != given θ (${model.inclination_hp_deg}°).`);
    }
    if (model.inclination_vp_deg !== null && !approxEqual(phiRes.value, model.inclination_vp_deg, ANGLE_DEG_TOL)) {
      errs.push(`Post-solve check failed: Recomputed φ (${phiRes.value.toFixed(3)}°) != given φ (${model.inclination_vp_deg}°).`);
    }
  }
  if (model.front_view_angle_deg !== null && fvCalc > tol) {
    const alphaCalc = Math.atan2(Math.abs(dz), dx) * RAD_TO_DEG;
    if (!approxEqual(alphaCalc, model.front_view_angle_deg, ANGLE_DEG_TOL)) {
      errs.push(`Post-solve check failed: Recomputed α (${alphaCalc.toFixed(3)}°) != given α (${model.front_view_angle_deg}°).`);
    }
  }
  if (model.top_view_angle_deg !== null && tvCalc > tol) {
    const betaCalc = Math.atan2(Math.abs(dy), dx) * RAD_TO_DEG;
    if (!approxEqual(betaCalc, model.top_view_angle_deg, ANGLE_DEG_TOL)) {
      errs.push(`Post-solve check failed: Recomputed β (${betaCalc.toFixed(3)}°) != given β (${model.top_view_angle_deg}°).`);
    }
  }

  // Endpoint HP/VP distances & quadrant constraints
  const resZA = resolveEndpointZ(model.endpoint_A, model.endpoint_A.name);
  const resYA = resolveEndpointY(model.endpoint_A, model.endpoint_A.name);
  const resZB = resolveEndpointZ(model.endpoint_B, model.endpoint_B.name);
  const resYB = resolveEndpointY(model.endpoint_B, model.endpoint_B.name);
  if (resZA.value !== null && !approxEqual(zA, resZA.value, tol)) {
    errs.push(`Post-solve check failed: zA (${zA}) != required (${resZA.value}).`);
  }
  if (resYA.value !== null && !approxEqual(yA, resYA.value, tol)) {
    errs.push(`Post-solve check failed: yA (${yA}) != required (${resYA.value}).`);
  }
  if (resZB.value !== null && !approxEqual(zB, resZB.value, tol)) {
    errs.push(`Post-solve check failed: zB (${zB}) != required (${resZB.value}).`);
  }
  if (resYB.value !== null && !approxEqual(yB, resYB.value, tol)) {
    errs.push(`Post-solve check failed: yB (${yB}) != required (${resYB.value}).`);
  }
  const quadA = model.quadrant_A ?? model.endpoint_A.quadrant;
  const quadB = model.quadrant_B ?? model.endpoint_B.quadrant;
  if (quadA && !matchesQuadrant(zA, yA, quadA)) {
    errs.push(`Post-solve check failed: Endpoint ${model.endpoint_A.name} does not lie in quadrant ${quadA}.`);
  }
  if (quadB && !matchesQuadrant(zB, yB, quadB)) {
    errs.push(`Post-solve check failed: Endpoint ${model.endpoint_B.name} does not lie in quadrant ${quadB}.`);
  }

  // Trace checks (computed line's HT/VT must satisfy HP z=0 / VP y=0)
  if (line.ht.exists) {
    if (Math.abs(line.ht.z) > tol) {
      errs.push(`Post-solve check failed: HT z-coordinate (${line.ht.z}) is not on HP (z = 0).`);
    }
    if (Math.abs(dz) > tol) {
      const tHT = -zA / dz;
      const expectedY = yA + tHT * dy;
      if (!approxEqual(line.ht.y, expectedY, Math.max(tol, lengthTol(Math.abs(expectedY))))) {
        errs.push(`Post-solve check failed: HT y-coordinate (${line.ht.y.toFixed(3)}) does not match line intersection (${expectedY.toFixed(3)}).`);
      }
    }
  } else if (Math.abs(dz) > tol) {
    errs.push('Post-solve check failed: HT marked non-existent even though Δz ≠ 0.');
  }

  if (line.vt.exists) {
    if (Math.abs(line.vt.y) > tol) {
      errs.push(`Post-solve check failed: VT y-coordinate (${line.vt.y}) is not on VP (y = 0).`);
    }
    if (Math.abs(dy) > tol) {
      const tVT = -yA / dy;
      const expectedZ = zA + tVT * dz;
      if (!approxEqual(line.vt.z, expectedZ, Math.max(tol, lengthTol(Math.abs(expectedZ))))) {
        errs.push(`Post-solve check failed: VT z-coordinate (${line.vt.z.toFixed(3)}) does not match line intersection (${expectedZ.toFixed(3)}).`);
      }
    }
  } else if (Math.abs(dy) > tol) {
    errs.push('Post-solve check failed: VT marked non-existent even though Δy ≠ 0.');
  }

  // Verify against any explicitly supplied known_traces
  const explicitHt = model.source_of_each_constraint['known_traces.ht']?.explicit ? model.known_traces.ht : null;
  if (explicitHt) {
    if (explicitHt.exists !== line.ht.exists) {
      errs.push('Post-solve check failed: HT existence conflicts with explicitly provided HT constraint.');
    } else if (explicitHt.exists && !approxEqual(line.ht.y, explicitHt.y, Math.max(tol, lengthTol(Math.abs(explicitHt.y))))) {
      errs.push(`Post-solve check failed: HT y (${line.ht.y.toFixed(3)}) conflicts with explicitly provided HT y (${explicitHt.y}).`);
    }
  }
  const explicitVt = model.source_of_each_constraint['known_traces.vt']?.explicit ? model.known_traces.vt : null;
  if (explicitVt) {
    if (explicitVt.exists !== line.vt.exists) {
      errs.push('Post-solve check failed: VT existence conflicts with explicitly provided VT constraint.');
    } else if (explicitVt.exists && !approxEqual(line.vt.z, explicitVt.z, Math.max(tol, lengthTol(Math.abs(explicitVt.z))))) {
      errs.push(`Post-solve check failed: VT z (${line.vt.z.toFixed(3)}) conflicts with explicitly provided VT z (${explicitVt.z}).`);
    }
  }

  return { ok: errs.length === 0, errors: errs };
}

/**
 * Traces analysis per HEAD 1 & HEAD 4 (SL-12 & TEST 8)
 * Explicitly distinguishes finite segment intersection, endpoint-on-plane,
 * line lying in HP/VP, parallel non-intersecting, and infinite extension intersection.
 */
function computeTracesAnalysis(model: NormalizedConstraintModel, line: ComputedLine) {
  const { zA, zB, yA, yB, xA, xB } = line;
  const dZ = zB - zA;
  const dY = yB - yA;
  const dX = xB - xA;
  const tol = lengthTol(Math.max(1, line.trueLength));

  // Horizontal Trace (HT) - intersection with HP (Z = 0)
  if (Math.abs(dZ) <= tol) {
    const liesInHp = Math.abs(zA) <= tol;
    model.known_traces.ht = {
      exists: false,
      type: 'HT',
      x: 0,
      y: 0,
      z: 0,
      isFiniteSegment: liesInHp,
      description: liesInHp
        ? 'Line lies entirely in HP (zA = zB = 0), so every point lies on HP and there is no unique piercing point HT.'
        : 'Line is parallel to HP (constant distance from HP), so it never meets HP. HT does not exist.',
    };
  } else {
    const tHT = -zA / dZ;
    const xHT = xA + tHT * dX;
    const yHT = yA + tHT * dY;
    const tTol = tol / Math.abs(dZ);
    const isFinite = tHT >= -tTol && tHT <= 1 + tTol;

    let desc = '';
    if (isFinite) {
      if (Math.abs(tHT) <= tTol) {
        desc = `HT coincides with endpoint ${line.nameA} on HP at (${xHT.toFixed(1)}, ${yHT.toFixed(1)}, 0).`;
      } else if (Math.abs(tHT - 1) <= tTol) {
        desc = `HT coincides with endpoint ${line.nameB} on HP at (${xHT.toFixed(1)}, ${yHT.toFixed(1)}, 0).`;
      } else {
        desc = `HT intersects HP directly within the finite line segment at (${xHT.toFixed(1)}, ${yHT.toFixed(1)}, 0).`;
      }
    } else {
      desc = `The finite line segment does not cross HP (both endpoints are on the same side of HP). The infinite extension of the line crosses HP at HT (${xHT.toFixed(1)}, ${yHT.toFixed(1)}, 0).`;
    }

    model.known_traces.ht = {
      exists: true,
      type: 'HT',
      x: xHT,
      y: yHT,
      z: 0,
      isFiniteSegment: isFinite,
      description: desc,
    };
  }
  recordSolverDerived(model, 'known_traces.ht', model.known_traces.ht.exists ? (model.known_traces.ht.isFiniteSegment ? 'finite' : 'extension') : 'none');

  // Vertical Trace (VT) - intersection with VP (Y = 0)
  if (Math.abs(dY) <= tol) {
    const liesInVp = Math.abs(yA) <= tol;
    model.known_traces.vt = {
      exists: false,
      type: 'VT',
      x: 0,
      y: 0,
      z: 0,
      isFiniteSegment: liesInVp,
      description: liesInVp
        ? 'Line lies entirely in VP (yA = yB = 0), so every point lies on VP and there is no unique piercing point VT.'
        : 'Line is parallel to VP (constant distance from VP), so it never meets VP. VT does not exist.',
    };
  } else {
    const tVT = -yA / dY;
    const xVT = xA + tVT * dX;
    const zVT = zA + tVT * dZ;
    const tTol = tol / Math.abs(dY);
    const isFinite = tVT >= -tTol && tVT <= 1 + tTol;

    let desc = '';
    if (isFinite) {
      if (Math.abs(tVT) <= tTol) {
        desc = `VT coincides with endpoint ${line.nameA} on VP at (${xVT.toFixed(1)}, 0, ${zVT.toFixed(1)}).`;
      } else if (Math.abs(tVT - 1) <= tTol) {
        desc = `VT coincides with endpoint ${line.nameB} on VP at (${xVT.toFixed(1)}, 0, ${zVT.toFixed(1)}).`;
      } else {
        desc = `VT intersects VP directly within the finite line segment at (${xVT.toFixed(1)}, 0, ${zVT.toFixed(1)}).`;
      }
    } else {
      desc = `The finite line segment does not cross VP. The infinite extension of the line crosses VP at VT (${xVT.toFixed(1)}, 0, ${zVT.toFixed(1)}).`;
    }

    model.known_traces.vt = {
      exists: true,
      type: 'VT',
      x: xVT,
      y: 0,
      z: zVT,
      isFiniteSegment: isFinite,
      description: desc,
    };
  }
  recordSolverDerived(model, 'known_traces.vt', model.known_traces.vt.exists ? (model.known_traces.vt.isFiniteSegment ? 'finite' : 'extension') : 'none');
}

/**
 * Auxiliary plane geometry calculations per HEAD 1 & HEAD 3 (SL-15)
 */
function computeAuxiliaryPlaneGeometry(model: NormalizedConstraintModel, line: ComputedLine) {
  // Auxiliary Inclined Plane (AIP): inclined to HP at θ, perpendicular to VP.
  // Auxiliary reference ground line X1Y1 is set up parallel to the top view (ab).
  // Projection on AIP shows True Length and true inclination θ.
  const aipAngle = line.betaDeg; // parallel to top view
  const avpAngle = line.alphaDeg; // parallel to front view

  model.auxiliary_view_geometry = {
    aipX1Y1AngleDeg: Math.round(aipAngle * 10) / 10,
    avpX2Y2AngleDeg: Math.round(avpAngle * 10) / 10,
    aipElevationLength: Math.round(line.trueLength * 10) / 10,
    avpPlanLength: Math.round(line.trueLength * 10) / 10,
    auxiliaryTrueLength: Math.round(line.trueLength * 10) / 10,
    explanation: `Auxiliary ground line X₁Y₁ is drawn parallel to top view ${line.nameA.toLowerCase()}${line.nameB.toLowerCase()} (at apparent angle β = ${aipAngle.toFixed(1)}°). Projectors drawn perpendicular to X₁Y₁ transfer the heights of ${line.nameA.toLowerCase()}′ (${Math.abs(line.zA).toFixed(1)} mm) and ${line.nameB.toLowerCase()}′ (${Math.abs(line.zB).toFixed(1)} mm) from XY to reveal True Length (${line.trueLength.toFixed(1)} mm) and true inclination θ = ${line.thetaDeg.toFixed(1)}°.`,
  };
}

/**
 * Step-by-step purely geometrical construction procedure per BIS SP 46:2003
 */
function generateConstructionSteps(model: NormalizedConstraintModel, line: ComputedLine) {
  const lblA = line.nameA.toLowerCase();
  const lblB = line.nameB.toLowerCase();
  const zAAbs = Math.abs(line.zA).toFixed(1);
  const yAAbs = Math.abs(line.yA).toFixed(1);
  const zBAbs = Math.abs(line.zB).toFixed(1);
  const yBAbs = Math.abs(line.yB).toFixed(1);
  const zPosA = line.zA >= 0 ? 'above' : 'below';
  const yPosA = line.yA >= 0 ? 'below' : 'above';
  const zPosB = line.zB >= 0 ? 'above' : 'below';
  const yPosB = line.yB >= 0 ? 'below' : 'above';
  const tlStr = line.trueLength.toFixed(1);
  const fvStr = line.frontViewLength.toFixed(1);
  const tvStr = line.topViewLength.toFixed(1);
  const depStr = line.dep.toFixed(1);
  const diffZ = Math.abs(line.zB - line.zA).toFixed(1);
  const diffY = Math.abs(line.yB - line.yA).toFixed(1);

  const steps: MasterConstructionStep[] = [
    {
      step: 1,
      title: 'Initial Reference Construction (XY Line)',
      description: 'Draw a horizontal reference line XY representing the intersection of HP and VP.',
      tool: 'T-Square / Drafter',
      pencilGrade: '2H (Construction)',
    },
    {
      step: 2,
      title: `Locate Endpoint ${line.nameA} (${lblA}′ and ${lblA})`,
      description: `Draw a perpendicular projector across XY for ${line.nameA}. Mark Front View ${lblA}′ at ${zAAbs} mm ${zPosA} XY and Top View ${lblA} at ${yAAbs} mm ${yPosA} XY, keeping ${lblA}′ and ${lblA} vertically aligned.`,
      tool: 'Set-Square & Divider',
      pencilGrade: '2H (Construction)',
    },
  ];

  const pushTracesIfApplicable = () => {
    const traceParts: string[] = [];
    if (model.known_traces.ht?.exists) {
      traceParts.push(
        `Horizontal Trace (HT): Extend Front View ${lblA}′${lblB}′ to meet XY at h′, draw a perpendicular projector through h′, and extend Top View ${lblA}${lblB} to intersect this projector at h (HT).`
      );
    } else {
      traceParts.push(`Horizontal Trace (HT): Front View ${lblA}′${lblB}′ is parallel to XY, so HT does not exist.`);
    }
    if (model.known_traces.vt?.exists) {
      traceParts.push(
        `Vertical Trace (VT): Extend Top View ${lblA}${lblB} to meet XY at v, draw a perpendicular projector through v, and extend Front View ${lblA}′${lblB}′ to intersect this projector at v′ (VT).`
      );
    } else {
      traceParts.push(`Vertical Trace (VT): Top View ${lblA}${lblB} is parallel to XY, so VT does not exist.`);
    }
    steps.push({
      step: steps.length + 1,
      title: 'Locate Horizontal & Vertical Traces (HT & VT)',
      description: traceParts.join(' '),
      tool: 'Ruler & Set-Square',
      pencilGrade: '2H (Construction)',
    });
  };

  if (model.category === 'SL_01_PARALLEL_BOTH' || model.parallel_to === 'BOTH') {
    steps.push(
      {
        step: 3,
        title: `Draw Horizontal Projections Parallel to XY`,
        description: `Since ${line.nameA}${line.nameB} is parallel to both HP and VP, both projections show True Length (${tlStr} mm) parallel to XY. From ${lblA}′, draw ${lblA}′${lblB}′ = ${tlStr} mm parallel to XY. Drop a perpendicular projector from ${lblB}′ to meet a horizontal line drawn through ${lblA} at ${lblB}.`,
        tool: 'T-Square & Divider',
        pencilGrade: 'HB (Final Line)',
      },
      {
        step: 4,
        title: 'Darken Final Views',
        description: `Darken Front View ${lblA}′${lblB}′ and Top View ${lblA}${lblB}. Neither view meets XY, so HT and VT do not exist.`,
        tool: 'HB Pencil',
        pencilGrade: 'HB (Final Line)',
      }
    );
  } else if (model.category === 'SL_02_PERPENDICULAR_HP' || model.perpendicular_to === 'HP') {
    steps.push(
      {
        step: 3,
        title: `Draw Vertical Front View (${lblA}′${lblB}′) & Point Top View`,
        description: `Since ${line.nameA}${line.nameB} is perpendicular to HP, its Top View is a single point (${lblA}, ${lblB}) coinciding at ${yAAbs} mm ${yPosA} XY, and its Front View shows True Length (${tlStr} mm) perpendicular to XY. Mark ${lblB}′ vertically ${tlStr} mm from ${lblA}′ along the projector and darken ${lblA}′${lblB}′.`,
        tool: 'Set-Square & Divider',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  } else if (model.category === 'SL_03_PERPENDICULAR_VP' || model.perpendicular_to === 'VP') {
    steps.push(
      {
        step: 3,
        title: `Draw Vertical Top View (${lblA}${lblB}) & Point Front View`,
        description: `Since ${line.nameA}${line.nameB} is perpendicular to VP, its Front View is a single point (${lblA}′, ${lblB}′) coinciding at ${zAAbs} mm ${zPosA} XY, and its Top View shows True Length (${tlStr} mm) perpendicular to XY. Mark ${lblB} vertically ${tlStr} mm from ${lblA} along the projector and darken ${lblA}${lblB}.`,
        tool: 'Set-Square & Divider',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  } else if (model.category === 'SL_04_INCLINED_HP_PARALLEL_VP' || model.parallel_to === 'VP') {
    steps.push(
      {
        step: 3,
        title: `Draw True-Length Front View (${lblA}′${lblB}′) at θ = ${line.thetaDeg.toFixed(1)}°`,
        description: `Since ${line.nameA}${line.nameB} is parallel to VP, its Front View shows True Length (${tlStr} mm) at true inclination θ = ${line.thetaDeg.toFixed(1)}° to XY. Draw ${lblA}′${lblB}′ = ${tlStr} mm from ${lblA}′ at ${line.thetaDeg.toFixed(1)}° to XY.`,
        tool: 'Protractor & Ruler',
        pencilGrade: 'HB (Final Line)',
      },
      {
        step: 4,
        title: `Project Perpendicularly for Top View (${lblA}${lblB})`,
        description: `From ${lblB}′, draw a perpendicular projector towards the top view. Through ${lblA}, draw a horizontal locus parallel to XY. Their intersection gives ${lblB}. Darken Top View ${lblA}${lblB} (${tvStr} mm).`,
        tool: 'Set-Square & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  } else if (model.category === 'SL_05_INCLINED_VP_PARALLEL_HP' || model.parallel_to === 'HP') {
    steps.push(
      {
        step: 3,
        title: `Draw True-Length Top View (${lblA}${lblB}) at φ = ${line.phiDeg.toFixed(1)}°`,
        description: `Since ${line.nameA}${line.nameB} is parallel to HP, its Top View shows True Length (${tlStr} mm) at true inclination φ = ${line.phiDeg.toFixed(1)}° to XY. Draw ${lblA}${lblB} = ${tlStr} mm from ${lblA} at ${line.phiDeg.toFixed(1)}° to XY.`,
        tool: 'Protractor & Ruler',
        pencilGrade: 'HB (Final Line)',
      },
      {
        step: 4,
        title: `Project Perpendicularly for Front View (${lblA}′${lblB}′)`,
        description: `From ${lblB}, draw a perpendicular projector towards the front view. Through ${lblA}′, draw a horizontal locus parallel to XY. Their intersection gives ${lblB}′. Darken Front View ${lblA}′${lblB}′ (${fvStr} mm).`,
        tool: 'Set-Square & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  } else if (model.construction_method === 'AUXILIARY_PLANE') {
    steps.push(
      {
        step: 3,
        title: 'Draw Auxiliary Ground Line X₁Y₁',
        description: `Draw auxiliary reference line X₁Y₁ parallel to Top View ${lblA}${lblB} at a convenient distance.`,
        tool: 'Parallel Ruler / Drafter',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 4,
        title: 'Project Perpendicularly from Top View to X₁Y₁',
        description: `Draw projectors from points ${lblA} and ${lblB} perpendicular to X₁Y₁.`,
        tool: 'Set-Square',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 5,
        title: 'Transfer Heights to Obtain True Length & Inclination',
        description: `Measure heights of ${lblA}′ (${zAAbs} mm) and ${lblB}′ (${zBAbs} mm) from XY and transfer them along the auxiliary projectors from X₁Y₁. Join ${lblA}₁′-${lblB}₁′ to obtain True Length (${tlStr} mm) and inclination θ = ${line.thetaDeg.toFixed(1)}°.`,
        tool: 'Divider & Ruler',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  } else if (
    model.dep_projector_distance_mm !== null &&
    model.true_length_mm === null &&
    model.front_view_length_mm === null &&
    model.top_view_length_mm === null
  ) {
    // End Points + DEP -> Right-Angled Triangle Method
    steps.push(
      {
        step: 3,
        title: `Plot Second End Projector at DEP = ${depStr} mm & Endpoint ${line.nameB}`,
        description: `Draw a second perpendicular projector ${depStr} mm horizontally away from the projector of ${line.nameA}. Mark ${lblB}′ at ${zBAbs} mm ${zPosB} XY and ${lblB} at ${yBAbs} mm ${yPosB} XY.`,
        tool: 'Divider & Set-Square',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 4,
        title: `Join Projections (${lblA}′${lblB}′ and ${lblA}${lblB})`,
        description: `Join ${lblA}′ to ${lblB}′ for the Front View (${fvStr} mm) and ${lblA} to ${lblB} for the Top View (${tvStr} mm), darkening both projections.`,
        tool: 'Ruler & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      },
      {
        step: 5,
        title: 'Find True Length via Right-Angled Triangle Construction',
        description: `Take Front View ${lblA}′${lblB}′ as base, construct a perpendicular at ${lblB}′ equal to the VP-distance difference (${diffY} mm), and join its tip back to ${lblA}′: the hypotenuse equals True Length (${tlStr} mm). Equally, erecting a perpendicular of the HP-height difference (${diffZ} mm) on Top View ${lblA}${lblB} confirms True Length (${tlStr} mm).`,
        tool: 'Set-Square & Divider',
        pencilGrade: '2H (Construction)',
      }
    );
    pushTracesIfApplicable();
  } else if (
    model.true_length_mm !== null &&
    model.front_view_length_mm !== null &&
    model.top_view_length_mm !== null
  ) {
    // TL + FV + TV (EF case) — start from given FV, TV, and TL!
    steps.push(
      {
        step: 3,
        title: `Locate Locus of ${lblB}′ & True Angle θ from Given TV (${tvStr} mm) and TL (${tlStr} mm)`,
        description: `Through ${lblA}, draw a horizontal line parallel to XY and mark ${lblA}${lblB}₁ = ${tvStr} mm (given Top View length). Erect a vertical projector upward from ${lblB}₁. With ${lblA}′ as centre and compass radius equal to True Length (${tlStr} mm), strike an arc cutting this projector at ${lblB}₁′. Draw ${lblA}′${lblB}₁′ (its angle with XY is true inclination θ = ${line.thetaDeg.toFixed(1)}°) and draw a horizontal Locus of ${lblB}′ through ${lblB}₁′.`,
        tool: 'Bow Compass & Set-Square',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 4,
        title: `Locate Locus of ${lblB} & True Angle φ from Given FV (${fvStr} mm) and TL (${tlStr} mm)`,
        description: `Through ${lblA}′, draw a horizontal line parallel to XY and mark ${lblA}′${lblB}₂′ = ${fvStr} mm (given Front View length). Drop a vertical projector downward from ${lblB}₂′. With ${lblA} as centre and compass radius equal to True Length (${tlStr} mm), strike an arc cutting this projector at ${lblB}₂. Draw ${lblA}${lblB}₂ (its angle with XY is true inclination φ = ${line.phiDeg.toFixed(1)}°) and draw a horizontal Locus of ${lblB} through ${lblB}₂.`,
        tool: 'Bow Compass & Set-Square',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 5,
        title: `Rotate Plan & Elevation Radii to Obtain Final Views (${lblA}${lblB} and ${lblA}′${lblB}′)`,
        description: `Keep ${lblA} fixed and swing compass radius ${lblA}${lblB}₁ (${tvStr} mm) to intersect the Locus of ${lblB} at ${lblB}; join ${lblA}${lblB} darkly. From ${lblB}, project vertically up to the Locus of ${lblB}′ (confirmed by compass arc centered at ${lblA}′ of radius ${lblA}′${lblB}₂′ = ${fvStr} mm) to locate ${lblB}′; join ${lblA}′${lblB}′ darkly.`,
        tool: 'Bow Compass & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  } else if (
    model.true_length_mm !== null &&
    model.endpoint_B.distHp !== null &&
    model.endpoint_B.distVp !== null &&
    model.inclination_hp_deg === null &&
    model.inclination_vp_deg === null
  ) {
    // TL + End Distances (MN case)
    steps.push(
      {
        step: 3,
        title: `Geometrically Establish Top View Length (${lblA}${lblB})`,
        description: `Construct a right-angled triangle using a vertical side equal to the endpoint height difference (${diffZ} mm) and a compass arc of radius equal to True Length (${tlStr} mm) to cut the horizontal base. The horizontal side directly gives the Top View length ${lblA}${lblB} (${tvStr} mm).`,
        tool: 'Bow Compass & Set-Square',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 4,
        title: `Locate ${line.nameB} via Depth Locus, Compass Arc & Projector`,
        description: `Draw a horizontal locus parallel to XY at ${yBAbs} mm ${yPosB} XY. With ${lblA} as centre and compass radius ${lblA}${lblB} (${tvStr} mm), strike an arc cutting this locus at ${lblB}. Draw a perpendicular projector through ${lblB} and mark ${lblB}′ at ${zBAbs} mm ${zPosB} XY. Join ${lblA}′${lblB}′ and ${lblA}${lblB}.`,
        tool: 'Bow Compass & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      },
      {
        step: 5,
        title: 'Show Inclinations θ & φ via Right-Angled Triangles',
        description: `On Top View ${lblA}${lblB}, erect a perpendicular of height difference (${diffZ} mm) at ${lblB} and join back to ${lblA}; the angle with ${lblA}${lblB} shows true inclination with HP (θ = ${line.thetaDeg.toFixed(1)}°). On Front View ${lblA}′${lblB}′, erect a perpendicular of VP-distance difference (${diffY} mm) at ${lblB}′ and join back to ${lblA}′; the angle with ${lblA}′${lblB}′ shows true inclination with VP (φ = ${line.phiDeg.toFixed(1)}°).`,
        tool: 'Set-Square & Divider',
        pencilGrade: '2H (Construction)',
      }
    );
    pushTracesIfApplicable();
  } else if (
    model.true_length_mm === null &&
    model.front_view_length_mm !== null &&
    model.top_view_length_mm !== null
  ) {
    // Apparent Values: FV + TV + (DEP or apparent angle), TL unknown
    steps.push(
      {
        step: 3,
        title: `Plot Projections (${lblA}′${lblB}′ = ${fvStr} mm, ${lblA}${lblB} = ${tvStr} mm) & Loci`,
        description: `Draw the second perpendicular projector at DEP = ${depStr} mm (or along the given apparent angle). Strike arcs from ${lblA}′ of radius ${fvStr} mm to mark ${lblB}′ and from ${lblA} of radius ${tvStr} mm to mark ${lblB} on the second projector. Join ${lblA}′${lblB}′ and ${lblA}${lblB}, and draw horizontal loci through ${lblB}′ and ${lblB}.`,
        tool: 'Bow Compass & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      },
      {
        step: 4,
        title: `Rotate Views onto Horizontals to Find True Length (${tlStr} mm), θ & φ`,
        description: `Swing ${lblA}′${lblB}′ onto the horizontal through ${lblA}′ to ${lblB}₂′ and drop vertically to the Locus of ${lblB} at ${lblB}₂; ${lblA}${lblB}₂ gives True Length (${tlStr} mm) and φ = ${line.phiDeg.toFixed(1)}°. Swing ${lblA}${lblB} onto the horizontal through ${lblA} to ${lblB}₁ and project up to the Locus of ${lblB}′ at ${lblB}₁′; ${lblA}′${lblB}₁′ confirms True Length (${tlStr} mm) and gives θ = ${line.thetaDeg.toFixed(1)}°.`,
        tool: 'Bow Compass & Set-Square',
        pencilGrade: '2H (Construction)',
      }
    );
    pushTracesIfApplicable();
  } else if (
    model.true_length_mm === null &&
    model.front_view_length_mm !== null &&
    model.front_view_angle_deg !== null &&
    model.inclination_vp_deg !== null
  ) {
    // FV + α + φ (PQ case)
    steps.push(
      {
        step: 3,
        title: `Draw Front View (${lblA}′${lblB}′) at Apparent Angle α = ${line.alphaDeg.toFixed(1)}°`,
        description: `From ${lblA}′, draw Front View ${lblA}′${lblB}′ = ${fvStr} mm inclined at ${line.alphaDeg.toFixed(1)}° to XY, locating ${lblB}′. Draw a horizontal locus through ${lblB}′ parallel to XY and a perpendicular projector from ${lblB}′ toward the top view.`,
        tool: 'Protractor & Set-Square',
        pencilGrade: 'HB (Final Line)',
      },
      {
        step: 4,
        title: `Rotate ${lblA}′${lblB}′ Horizontal & Project to φ Ray for True Length`,
        description: `With ${lblA}′ as centre and compass radius ${lblA}′${lblB}′ (${fvStr} mm), swing an arc onto the horizontal line through ${lblA}′ to obtain ${lblB}₂′. Drop a perpendicular projector from ${lblB}₂′ to meet a ray drawn from ${lblA} at φ = ${line.phiDeg.toFixed(1)}° to XY at ${lblB}₂. The segment ${lblA}${lblB}₂ gives True Length (${tlStr} mm).`,
        tool: 'Bow Compass & Protractor',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 5,
        title: `Locate Final Top View (${lblA}${lblB}) & Measure θ`,
        description: `Draw a horizontal locus parallel to XY through ${lblB}₂ to intersect the perpendicular projector dropped from ${lblB}′ at final endpoint ${lblB}. Join ${lblA}${lblB} (${tvStr} mm). Swing ${lblA}${lblB} onto the horizontal through ${lblA} to ${lblB}₁ and project up to the locus of ${lblB}′ for ${lblB}₁′; join ${lblA}′${lblB}₁′ to read true inclination θ = ${line.thetaDeg.toFixed(1)}°.`,
        tool: 'Bow Compass & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  } else if (
    model.true_length_mm === null &&
    model.top_view_length_mm !== null &&
    model.top_view_angle_deg !== null &&
    model.inclination_hp_deg !== null
  ) {
    // TV + β + θ (RS case)
    steps.push(
      {
        step: 3,
        title: `Draw Top View (${lblA}${lblB}) at Apparent Angle β = ${line.betaDeg.toFixed(1)}°`,
        description: `From ${lblA}, draw Top View ${lblA}${lblB} = ${tvStr} mm inclined at ${line.betaDeg.toFixed(1)}° to XY, locating ${lblB}. Draw a horizontal locus through ${lblB} parallel to XY and a perpendicular projector from ${lblB} toward the front view.`,
        tool: 'Protractor & Set-Square',
        pencilGrade: 'HB (Final Line)',
      },
      {
        step: 4,
        title: `Rotate ${lblA}${lblB} Horizontal & Project to θ Ray for True Length`,
        description: `With ${lblA} as centre and compass radius ${lblA}${lblB} (${tvStr} mm), swing an arc onto the horizontal line through ${lblA} to obtain ${lblB}₁. Draw a perpendicular projector up from ${lblB}₁ to meet a ray drawn from ${lblA}′ at θ = ${line.thetaDeg.toFixed(1)}° to XY at ${lblB}₁′. The segment ${lblA}′${lblB}₁′ gives True Length (${tlStr} mm).`,
        tool: 'Bow Compass & Protractor',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 5,
        title: `Locate Final Front View (${lblA}′${lblB}′) & Measure φ`,
        description: `Draw a horizontal locus parallel to XY through ${lblB}₁′ to intersect the perpendicular projector from ${lblB} at final endpoint ${lblB}′. Join ${lblA}′${lblB}′ (${fvStr} mm). Swing ${lblA}′${lblB}′ onto the horizontal through ${lblA}′ to ${lblB}₂′ and project down to the locus of ${lblB} for ${lblB}₂; join ${lblA}${lblB}₂ to read true inclination φ = ${line.phiDeg.toFixed(1)}°.`,
        tool: 'Bow Compass & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  } else if (model.construction_method === 'ROTATING_LINE') {
    steps.push(
      {
        step: 3,
        title: `First Rotation — Inclination with HP (θ = ${line.thetaDeg.toFixed(1)}°)`,
        description: `Assume ${line.nameA}${line.nameB} is parallel to VP so its Front View shows True Length. From ${lblA}′, draw ${lblA}′${lblB}₁′ = ${tlStr} mm at θ = ${line.thetaDeg.toFixed(1)}° to XY. Drop a perpendicular projector from ${lblB}₁′ to meet the horizontal line through ${lblA} at ${lblB}₁, establishing the plan radius ${lblA}${lblB}₁ (${tvStr} mm).`,
        tool: 'Protractor & Set-Square',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 4,
        title: `Second Auxiliary Position — Inclination with VP (φ = ${line.phiDeg.toFixed(1)}°) & Horizontal Loci`,
        description: `Assume ${line.nameA}${line.nameB} is parallel to HP. From ${lblA}, draw ${lblA}${lblB}₂ = ${tlStr} mm at φ = ${line.phiDeg.toFixed(1)}° to XY, and draw horizontal loci parallel to XY through ${lblB}₁′ (Locus of ${lblB}′) and ${lblB}₂ (Locus of ${lblB}).`,
        tool: 'Protractor & T-Square',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 5,
        title: `Rotate Plan Length by Compass Arc to Obtain Final Top View (${lblA}${lblB})`,
        description: `Keep ${lblA} fixed as centre. With compass radius ${lblA}${lblB}₁ (${tvStr} mm), swing an arc through ${lblB}₁ to intersect the Locus of ${lblB} at ${lblB}. The compass radius remains unchanged (${lblA}${lblB} = ${lblA}${lblB}₁). Join ${lblA} and ${lblB} darkly.`,
        tool: 'Bow Compass & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      },
      {
        step: 6,
        title: `Project Perpendicularly to Locus for Final Front View (${lblA}′${lblB}′)`,
        description: `From ${lblB}, draw a perpendicular projector to XY to intersect the horizontal Locus of ${lblB}′ at ${lblB}′ (preserving height above HP). Join ${lblA}′ and ${lblB}′ darkly for the final Front View (${fvStr} mm).`,
        tool: 'Set-Square & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  } else {
    // Direct Projection Fallback
    steps.push(
      {
        step: 3,
        title: `Draw Second Projector at DEP = ${depStr} mm & Plot ${line.nameB}`,
        description: `Draw a second perpendicular projector ${depStr} mm horizontally away from the first projector. Mark ${lblB}′ at ${zBAbs} mm ${zPosB} XY and ${lblB} at ${yBAbs} mm ${yPosB} XY.`,
        tool: 'Divider & Set-Square',
        pencilGrade: '2H (Construction)',
      },
      {
        step: 4,
        title: `Join Views & Verify True Length via Right-Angled Triangle`,
        description: `Connect ${lblA}′-${lblB}′ for Front View (${fvStr} mm) and ${lblA}-${lblB} for Top View (${tvStr} mm). Constructing a perpendicular of VP-distance difference (${diffY} mm) at ${lblB}′ to ${lblA}′${lblB}′ gives hypotenuse True Length (${tlStr} mm).`,
        tool: 'Drafter & HB Pencil',
        pencilGrade: 'HB (Final Line)',
      }
    );
    pushTracesIfApplicable();
  }

  model.construction_steps = steps;
}
