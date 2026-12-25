/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Responsibility B — Pure Deterministic Engineering Drawing Domain Interpretation
 * (PROJECTION OF STRAIGHT LINES)
 *
 * Strictly downstream of OCR pixel -> text recognition.
 * - Never modifies raw OCR output in place.
 * - Records every proposed normalization or correction with its reason & safety class.
 * - Never silently alters numbers to force projection formulas to pass.
 * - Applies exact 3D orthographic projection laws without assuming theta + phi = 90 deg.
 * - Classifies every interpretation strictly into:
 *   RESOLVED | AMBIGUOUS | INCONSISTENT | UNDERDETERMINED | NEEDS_CLARIFICATION
 */

export type DomainOutcomeStatus =
  | 'RESOLVED'
  | 'AMBIGUOUS'
  | 'INCONSISTENT'
  | 'UNDERDETERMINED'
  | 'NEEDS_CLARIFICATION';

export interface VocabularyEntry {
  canonical: string;
  meaning: string;
  variants: string[];
}

export const ENGINEERING_VOCABULARY: Record<string, VocabularyEntry> = {
  HP: {
    canonical: 'HP',
    meaning: 'Horizontal Plane',
    variants: ['hp', 'h.p.', 'h.p', 'horizontal plane', 'horiz plane'],
  },
  VP: {
    canonical: 'VP',
    meaning: 'Vertical Plane',
    variants: ['vp', 'v.p.', 'v.p', 'vertical plane', 'vert plane'],
  },
  XY: {
    canonical: 'XY',
    meaning: 'Reference Line (intersection of HP and VP)',
    variants: ['xy', 'x-y', 'x y', 'reference line', 'ground line'],
  },
  FV: {
    canonical: 'FV',
    meaning: 'Front View (Elevation)',
    variants: ['fv', 'f.v.', 'front view', 'elevation', 'front projection'],
  },
  TV: {
    canonical: 'TV',
    meaning: 'Top View (Plan)',
    variants: ['tv', 't.v.', 'top view', 'plan', 'top projection'],
  },
  TL: {
    canonical: 'TL',
    meaning: 'True Length',
    variants: ['tl', 't.l.', 'true length', 'actual length'],
  },
  ED: {
    canonical: 'ED',
    meaning: 'Distance Between End Projectors',
    variants: ['ed', 'e.d.', 'end projectors', 'distance between end projectors', 'between projectors'],
  },
  HT: {
    canonical: 'HT',
    meaning: 'Horizontal Trace',
    variants: ['ht', 'h.t.', 'horizontal trace'],
  },
  VT: {
    canonical: 'VT',
    meaning: 'Vertical Trace',
    variants: ['vt', 'v.t.', 'vertical trace'],
  },
};

export interface SuspiciousToken {
  raw: string;
  category:
    | 'degree_confusion'
    | 'char_digit_confusion'
    | 'decimal_confusion'
    | 'sign_ambiguity'
    | 'plane_view_confusion'
    | 'endpoint_confusion'
    | 'unit_confusion';
  message: string;
  candidates: string[];
  severity: 'warning' | 'critical';
}

export interface ProposedCorrection {
  raw: string;
  proposed: string;
  reason: string;
  status: 'applied_safe' | 'needs_visual_check';
}

export interface StraightLineParameters {
  tl?: number | null;
  tv?: number | null;
  fv?: number | null;
  dx?: number | null;
  dy?: number | null;
  dz?: number | null;
  thetaDeg?: number | null; // True inclination with HP
  phiDeg?: number | null;   // True inclination with VP
  alphaDeg?: number | null; // Apparent FV inclination with XY
  betaDeg?: number | null;  // Apparent TV inclination with XY
  unit?: string | null;
  endpointA?: {
    z?: number | null; // + above HP, - below HP
    y?: number | null; // + in front of VP, - behind VP
    rawZ?: string | null;
    rawY?: string | null;
  };
  endpointB?: {
    z?: number | null;
    y?: number | null;
    rawZ?: string | null;
    rawY?: string | null;
  };
  parallelToHp?: boolean;
  parallelToVp?: boolean;
  perpendicularToHp?: boolean;
  perpendicularToVp?: boolean;
  lineName?: string | null;
}

export interface DiagramObservation {
  tl?: number | null;
  tv?: number | null;
  fv?: number | null;
  thetaDeg?: number | null;
  phiDeg?: number | null;
  source?: string;
}

export interface MathCheckIssue {
  code: string;
  severity: 'pass' | 'warning' | 'error';
  message: string;
  formula?: string;
}

export interface StraightLineMathValidation {
  valid: boolean;
  issues: MathCheckIssue[];
  computed: {
    tlFromDeltas: number | null;
    tvFromDeltas: number | null;
    fvFromDeltas: number | null;
    sinTheta: number | null;
    cosTheta: number | null;
    sinPhi: number | null;
    cosPhi: number | null;
    impliedThetaDeg: number | null;
    impliedPhiDeg: number | null;
    boundaryCases: string[];
  };
}

export interface StraightLineDomainResult {
  topic_detected: 'STRAIGHT_LINE' | 'PLANE' | 'POINT' | 'UNKNOWN';
  status: DomainOutcomeStatus;
  raw_text: string;
  normalized_text: string;
  vocabulary_hits: Array<{ canonical: string; matched: string }>;
  suspicious_tokens: SuspiciousToken[];
  proposed_corrections: ProposedCorrection[];
  extracted_parameters: StraightLineParameters;
  math_validation: StraightLineMathValidation;
  ambiguities: string[];
  clarification_prompts: string[];
  summary: string;
}

const EPS_LEN = 0.75; // mm tolerance for rounded textbook values
const EPS_DEG = 1.0;  // degree tolerance

function degToRad(d: number): number {
  return (d * Math.PI) / 180;
}

function radToDeg(r: number): number {
  return (r * 180) / Math.PI;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Step 1: Detect OCR symbol & numeric confusions WITHOUT mutating raw text.
 */
export function detectSuspiciousTokens(rawText: string): SuspiciousToken[] {
  const text = rawText || '';
  const tokens: SuspiciousToken[] = [];
  const seen = new Set<string>();

  const push = (t: SuspiciousToken) => {
    const key = `${t.category}:${t.raw}`;
    if (!seen.has(key)) {
      seen.add(key);
      tokens.push(t);
    }
  };

  // Degree symbol OCR corruptions: 30O, 30o, 30Q, 300 in inclination/angle context
  for (const m of text.matchAll(/\b(\d{1,3})([OoQ])\b/g)) {
    const num = Number(m[1]);
    if (num >= 0 && num <= 90) {
      const ctxStart = Math.max(0, (m.index || 0) - 24);
      const ctxEnd = Math.min(text.length, (m.index || 0) + m[0].length + 24);
      const ctx = text.slice(ctxStart, ctxEnd).toLowerCase();
      if (/inclin|angle|theta|phi|hp|vp|xy|°|deg|makes?/.test(ctx)) {
        push({
          raw: m[0],
          category: 'degree_confusion',
          message: `"${m[0]}" in angle context may be "${m[1]}°" with degree symbol misread as "${m[2]}".`,
          candidates: [`${m[1]}°`, m[0]],
          severity: 'critical',
        });
      }
    }
  }

  for (const m of text.matchAll(/(?:inclined\s+(?:at\s+)?(?:an\s+angle\s+of\s+)?|makes?\s+(?:an\s+)?angle\s+(?:of\s+)?|angle\s+of\s+)(\d{3})\b(?!\s*(?:mm|cm|m)\b)/gi)) {
    const val = Number(m[1]);
    if (val >= 100 && val % 10 === 0 && val / 10 <= 90) {
      push({
        raw: m[1],
        category: 'degree_confusion',
        message: `Angle value "${m[1]}" exceeds typical 0–90° range and may be "${val / 10}°" (degree symbol misread as trailing 0).`,
        candidates: [`${val / 10}°`, `${val}°`],
        severity: 'critical',
      });
    }
  }

  // O/0, I/l/1, S/5 confusions inside numeric+unit or dimension contexts
  for (const m of text.matchAll(/\b([0-9]+[OoIlS]|[OoIlS][0-9]+|[0-9]+[OoIlS][0-9]+)\s*(?:mm|cm|m|deg|°)?\b/g)) {
    const raw = m[0].trim();
    // Skip ordinary identifiers like AB or 1st
    if (/^[0-9]+(?:st|nd|rd|th)$/i.test(raw)) continue;
    // Skip single-word tokens like 10mm unless confusable letter present
    if (!/[OoIlS]/.test(raw)) continue;
    const repaired = raw
      .replace(/[Oo]/g, '0')
      .replace(/[Il]/g, '1')
      .replace(/S/g, '5');
    push({
      raw,
      category: 'char_digit_confusion',
      message: `Mixed character/digit token "${raw}" could be a misread number (e.g., "${repaired}"). Verify against image.`,
      candidates: [repaired, raw],
      severity: 'critical',
    });
  }

  // Suspicious decimal/unit drops like "251 m" instead of "25mm" (seen in real benchmark qn_a2af4d00!)
  for (const m of text.matchAll(/\b(\d{2,4})\s+m\b(?!\s*(?:above|below|in\s+front|behind|from))/gi)) {
    const ctx = text.slice(Math.max(0, (m.index || 0) - 20), Math.min(text.length, (m.index || 0) + 25)).toLowerCase();
    if (/line|point|length|ab|long|above|below|front|behind/.test(ctx)) {
      push({
        raw: m[0],
        category: 'unit_confusion',
        message: `"${m[0]}" uses "m" in an engineering-drawing line context where "mm" (or a split "mm") is typical. Verify visually.`,
        candidates: [`${m[1]} mm`, m[0]],
        severity: 'warning',
      });
    }
  }

  // Decimal ambiguity: 2.5 mm vs 25 mm (check tiny values or suspicious dot placement)
  for (const m of text.matchAll(/\b(\d+\.\d+)\s*(mm|cm)\b/gi)) {
    const val = Number(m[1]);
    if (m[2].toLowerCase() === 'mm' && val > 0 && val < 10) {
      push({
        raw: m[0],
        category: 'decimal_confusion',
        message: `Unusually small millimeter value "${m[0]}" — verify decimal point wasn't noise (e.g., "${m[1].replace('.', '')} mm").`,
        candidates: [m[0], `${m[1].replace('.', '')} mm`],
        severity: 'warning',
      });
    }
  }

  // Sign ambiguity: leading dash/minus/hyphen before dimension or coordinate
  for (const m of text.matchAll(/(?:[-−–]\s*\d+(?:\.\d+)?\s*(?:mm|cm|°|deg)?)/gi)) {
    const cleaned = m[0].trim();
    const pos = Math.max(0, (m.index || 0) - 10);
    const prefix = text.slice(pos, m.index || 0);
    // Avoid flagging word hyphens like "AB-75mm" as negative numbers without noting it
    const label = /[A-Za-z0-9]$/.test(prefix.trim())
      ? `Hyphen/minus before number in "${prefix.trim()}${cleaned}" — verify whether it is a separator or negative sign.`
      : `Negative sign detected in "${cleaned}" — verify against original image that it is not a smudge/dash.`;
    push({
      raw: cleaned,
      category: 'sign_ambiguity',
      message: label,
      candidates: [cleaned, cleaned.replace(/^[-−–]\s*/, '')],
      severity: 'warning',
    });
  }

  // Possible HP/VP or FV/TV or endpoint A/B corruption in phrases
  for (const m of text.matchAll(/\b(?:to|with|above|below|front\s+of|behind)\s+(?:the\s+)?([HN]P|[VW]P|P|H|V)\b/g)) {
    const tok = m[1];
    if (tok === 'HP' || tok === 'VP') continue;
    push({
      raw: m[0],
      category: 'plane_view_confusion',
      message: `Incomplete/ambiguous plane label "${tok}" in "${m[0]}" — could be HP or VP.`,
      candidates: ['HP', 'VP'],
      severity: 'critical',
    });
  }

  if (/\b(?:FV|TV)\b/.test(text) && /\b(?:FV\s+and\s+FV|TV\s+and\s+TV)\b/i.test(text)) {
    push({
      raw: 'FV/TV duplicate',
      category: 'plane_view_confusion',
      message: 'Repeated view label detected (FV/TV) — verify whether one should be TV or FV.',
      candidates: ['FV', 'TV'],
      severity: 'warning',
    });
  }

  if (/\bend\s+[A8]\b|\bline\s+[A8]B\b|\bline\s+A[8B]\b/i.test(text)) {
    const match = text.match(/\b(?:end\s+[A8]|line\s+[A8]B|line\s+A[8B])\b/i)?.[0] || 'A/8';
    if (/8/.test(match)) {
      push({
        raw: match,
        category: 'endpoint_confusion',
        message: `Possible endpoint letter/digit confusion in "${match}" (e.g., B vs 8).`,
        candidates: [match.replace(/8/g, 'B'), match],
        severity: 'warning',
      });
    }
  }

  return tokens;
}

/**
 * Step 2: Conservative normalization ledger.
 * Raw OCR is NEVER overwritten. Safe whitespace/phrase canonicalizations are applied in
 * `normalized_text`; numeric/symbol guesses are ONLY proposed as `needs_visual_check`.
 */
export function buildConservativeNormalization(rawText: string): {
  normalizedText: string;
  proposedCorrections: ProposedCorrection[];
  vocabularyHits: Array<{ canonical: string; matched: string }>;
} {
  let normalized = (rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’`]/g, "'")
    .trim();

  const proposedCorrections: ProposedCorrection[] = [];
  const vocabularyHits: Array<{ canonical: string; matched: string }> = [];

  // Safe typography-only canonicalizations (never change numeric values or plane identity)
  const safeReplacements: Array<{ re: RegExp; to: string; reason: string }> = [
    { re: /\bH\.?\s*P\.?\b/g, to: 'HP', reason: 'Canonicalize dotted Horizontal Plane abbreviation' },
    { re: /\bV\.?\s*P\.?\b/g, to: 'VP', reason: 'Canonicalize dotted Vertical Plane abbreviation' },
    { re: /\bF\.?\s*V\.?\b/g, to: 'FV', reason: 'Canonicalize dotted Front View abbreviation' },
    { re: /\bT\.?\s*V\.?\b/g, to: 'TV', reason: 'Canonicalize dotted Top View abbreviation' },
    { re: /\bT\.?\s*L\.?\b/g, to: 'TL', reason: 'Canonicalize dotted True Length abbreviation' },
    { re: /\bE\.?\s*D\.?\b/g, to: 'ED', reason: 'Canonicalize dotted End Projector Distance abbreviation' },
    { re: /\bH\.?\s*T\.?\b/g, to: 'HT', reason: 'Canonicalize dotted Horizontal Trace abbreviation' },
    { re: /\bV\.?\s*T\.?\b/g, to: 'VT', reason: 'Canonicalize dotted Vertical Trace abbreviation' },
    { re: /\bX\s*-\s*Y\b/gi, to: 'XY', reason: 'Canonicalize hyphenated reference line label' },
    { re: /\bdeg(?:rees?)?\b/gi, to: '°', reason: 'Canonicalize degree word to symbol for downstream parsing' },
    { re: /(\d+(?:\.\d+)?)\s+mm\b/gi, to: '$1mm', reason: 'Normalize spacing between value and mm unit' },
  ];

  for (const rule of safeReplacements) {
    normalized = normalized.replace(rule.re, (match, ...args) => {
      const replacement = rule.to.replace(/\$1/g, String(args[0] ?? ''));
      if (match !== replacement) {
        proposedCorrections.push({
          raw: match,
          proposed: replacement,
          reason: rule.reason,
          status: 'applied_safe',
        });
      }
      return replacement;
    });
  }

  // Vocabulary hits (from raw/normalized)
  const lowerNorm = normalized.toLowerCase();
  for (const [key, entry] of Object.entries(ENGINEERING_VOCABULARY)) {
    for (const v of entry.variants) {
      const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`\\b${esc}\\b`, 'i');
      const m = lowerNorm.match(re);
      if (m) {
        vocabularyHits.push({ canonical: key, matched: m[0] });
        break;
      }
    }
  }

  // Record risky OCR ambiguities as proposals ONLY — DO NOT mutate normalizedText
  const suspicious = detectSuspiciousTokens(rawText);
  for (const s of suspicious) {
    if (s.candidates.length > 0 && s.candidates[0] !== s.raw) {
      proposedCorrections.push({
        raw: s.raw,
        proposed: s.candidates[0],
        reason: s.message,
        status: 'needs_visual_check',
      });
    }
  }

  return { normalizedText: normalized, proposedCorrections, vocabularyHits };
}

/**
 * Step 3: Pure straight-line projection mathematical validation.
 * Laws enforced:
 * - TL = sqrt(dx^2 + dy^2 + dz^2)
 * - TV = sqrt(dx^2 + dy^2)
 * - FV = sqrt(dx^2 + dz^2)
 * - sin(theta) = |dz| / TL, cos(theta) = TV / TL
 * - sin(phi)   = |dy| / TL, cos(phi)   = FV / TL
 * - Zero-TL guard (no division by zero)
 * - TL >= TV and TL >= FV
 * - Boundary cases: theta=0°/90°, phi=0°/90°
 * - NEVER assumes theta + phi = 90° (only invalid when theta + phi > 90°)
 * - NEVER infers unknown coordinates or signs from lengths alone
 */
export function validateStraightLineMath(params: StraightLineParameters): StraightLineMathValidation {
  const issues: MathCheckIssue[] = [];
  const boundaryCases: string[] = [];

  // Derive dz / dy from explicit deltas or from BOTH endpoints if both signs/values are known
  const dz =
    params.dz !== undefined && params.dz !== null
      ? params.dz
      : params.endpointA?.z != null && params.endpointB?.z != null
        ? params.endpointB.z - params.endpointA.z
        : null;
  const dy =
    params.dy !== undefined && params.dy !== null
      ? params.dy
      : params.endpointA?.y != null && params.endpointB?.y != null
        ? params.endpointB.y - params.endpointA.y
        : null;
  const dx = params.dx ?? null;

  const tlFromDeltas =
    dx != null && dy != null && dz != null ? round3(Math.sqrt(dx * dx + dy * dy + dz * dz)) : null;
  const tvFromDeltas =
    dx != null && dy != null ? round3(Math.sqrt(dx * dx + dy * dy)) : null;
  const fvFromDeltas =
    dx != null && dz != null ? round3(Math.sqrt(dx * dx + dz * dz)) : null;

  const tl = params.tl ?? tlFromDeltas ?? null;

  // Negative/zero length checks
  if (params.tl != null && params.tl <= 0) {
    issues.push({
      code: 'NON_POSITIVE_TL',
      severity: 'error',
      message: `True length TL (${params.tl}) must be strictly positive.`,
      formula: 'TL > 0',
    });
  }
  if (params.tv != null && params.tv < 0) {
    issues.push({
      code: 'NEGATIVE_TV',
      severity: 'error',
      message: `Top view length TV (${params.tv}) cannot be negative.`,
      formula: 'TV >= 0',
    });
  }
  if (params.fv != null && params.fv < 0) {
    issues.push({
      code: 'NEGATIVE_FV',
      severity: 'error',
      message: `Front view length FV (${params.fv}) cannot be negative.`,
      formula: 'FV >= 0',
    });
  }

  // Zero-TL guard for trig formulas
  let sinTheta: number | null = null;
  let cosTheta: number | null = null;
  let sinPhi: number | null = null;
  let cosPhi: number | null = null;
  let impliedThetaDeg: number | null = null;
  let impliedPhiDeg: number | null = null;

  if (tl != null && tl === 0) {
    issues.push({
      code: 'ZERO_TL_GUARD',
      severity: 'error',
      message: 'True length TL is 0 — division by zero prevented for sin(θ), cos(θ), sin(φ), cos(φ).',
      formula: 'TL != 0',
    });
  } else if (tl != null && tl > 0) {
    if (dz != null) {
      sinTheta = round3(Math.abs(dz) / tl);
      if (sinTheta > 1 + 0.01) {
        issues.push({
          code: 'DZ_EXCEEDS_TL',
          severity: 'error',
          message: `|Δz| (${Math.abs(dz)}) exceeds True Length TL (${tl}), impossible in Euclidean 3D space.`,
          formula: 'sin(θ) = |Δz| / TL <= 1',
        });
      } else {
        impliedThetaDeg = round3(radToDeg(Math.asin(Math.min(1, sinTheta))));
      }
    }
    if (dy != null) {
      sinPhi = round3(Math.abs(dy) / tl);
      if (sinPhi > 1 + 0.01) {
        issues.push({
          code: 'DY_EXCEEDS_TL',
          severity: 'error',
          message: `|Δy| (${Math.abs(dy)}) exceeds True Length TL (${tl}), impossible in Euclidean 3D space.`,
          formula: 'sin(φ) = |Δy| / TL <= 1',
        });
      } else {
        impliedPhiDeg = round3(radToDeg(Math.asin(Math.min(1, sinPhi))));
      }
    }

    if (params.tv != null) {
      if (params.tv > tl + EPS_LEN) {
        issues.push({
          code: 'TV_EXCEEDS_TL',
          severity: 'error',
          message: `Top view length TV (${params.tv}) cannot exceed True Length TL (${tl}).`,
          formula: 'TL >= TV',
        });
      } else {
        cosTheta = round3(Math.min(1, params.tv / tl));
      }
    } else if (tvFromDeltas != null) {
      cosTheta = round3(Math.min(1, tvFromDeltas / tl));
    }

    if (params.fv != null) {
      if (params.fv > tl + EPS_LEN) {
        issues.push({
          code: 'FV_EXCEEDS_TL',
          severity: 'error',
          message: `Front view length FV (${params.fv}) cannot exceed True Length TL (${tl}).`,
          formula: 'TL >= FV',
        });
      } else {
        cosPhi = round3(Math.min(1, params.fv / tl));
      }
    } else if (fvFromDeltas != null) {
      cosPhi = round3(Math.min(1, fvFromDeltas / tl));
    }

    // Consistency between stated TL and delta-derived TL
    if (params.tl != null && tlFromDeltas != null && Math.abs(params.tl - tlFromDeltas) > EPS_LEN) {
      issues.push({
        code: 'TL_DELTA_MISMATCH',
        severity: 'error',
        message: `Stated TL (${params.tl}) disagrees with √(Δx²+Δy²+Δz²) = ${tlFromDeltas}.`,
        formula: 'TL = sqrt(dx² + dy² + dz²)',
      });
    }

    // Check stated theta vs implied theta from dz/TL
    if (params.thetaDeg != null && impliedThetaDeg != null && Math.abs(Math.abs(params.thetaDeg) - impliedThetaDeg) > EPS_DEG) {
      issues.push({
        code: 'THETA_DZ_MISMATCH',
        severity: 'error',
        message: `Stated θ (${params.thetaDeg}°) disagrees with asin(|Δz|/TL) = ${impliedThetaDeg}°.`,
        formula: 'sin(θ) = |Δz| / TL',
      });
    }
    // Check stated phi vs implied phi from dy/TL
    if (params.phiDeg != null && impliedPhiDeg != null && Math.abs(Math.abs(params.phiDeg) - impliedPhiDeg) > EPS_DEG) {
      issues.push({
        code: 'PHI_DY_MISMATCH',
        severity: 'error',
        message: `Stated φ (${params.phiDeg}°) disagrees with asin(|Δy|/TL) = ${impliedPhiDeg}°.`,
        formula: 'sin(φ) = |Δy| / TL',
      });
    }

    // Check stated TV vs TL*cos(theta)
    if (params.tv != null && params.thetaDeg != null) {
      const expectedTv = tl * Math.cos(degToRad(Math.abs(params.thetaDeg)));
      if (Math.abs(params.tv - expectedTv) > EPS_LEN) {
        issues.push({
          code: 'TV_THETA_MISMATCH',
          severity: 'error',
          message: `Stated TV (${params.tv}) disagrees with TL·cos(θ) = ${round3(expectedTv)}.`,
          formula: 'cos(θ) = TV / TL',
        });
      }
    }
    // Check stated FV vs TL*cos(phi)
    if (params.fv != null && params.phiDeg != null) {
      const expectedFv = tl * Math.cos(degToRad(Math.abs(params.phiDeg)));
      if (Math.abs(params.fv - expectedFv) > EPS_LEN) {
        issues.push({
          code: 'FV_PHI_MISMATCH',
          severity: 'error',
          message: `Stated FV (${params.fv}) disagrees with TL·cos(φ) = ${round3(expectedFv)}.`,
          formula: 'cos(φ) = FV / TL',
        });
      }
    }
  }

  // Angle bounds & 3D sum law (theta + phi <= 90° — strictly DO NOT require theta + phi == 90°!)
  if (params.thetaDeg != null && (params.thetaDeg < 0 || params.thetaDeg > 90)) {
    issues.push({
      code: 'THETA_OUT_OF_RANGE',
      severity: 'error',
      message: `Inclination θ (${params.thetaDeg}°) must lie within [0°, 90°].`,
    });
  }
  if (params.phiDeg != null && (params.phiDeg < 0 || params.phiDeg > 90)) {
    issues.push({
      code: 'PHI_OUT_OF_RANGE',
      severity: 'error',
      message: `Inclination φ (${params.phiDeg}°) must lie within [0°, 90°].`,
    });
  }
  if (params.thetaDeg != null && params.phiDeg != null) {
    const sum = params.thetaDeg + params.phiDeg;
    if (sum > 90 + EPS_DEG) {
      issues.push({
        code: 'THETA_PLUS_PHI_EXCEEDS_90',
        severity: 'error',
        message: `Impossible 3D line: θ + φ = ${round3(sum)}° exceeds 90°.`,
        formula: 'θ + φ <= 90°',
      });
    } else if (Math.abs(sum - 90) <= EPS_DEG) {
      boundaryCases.push('profile_plane_line (θ + φ = 90°)');
    }
  }

  // Parallel/perpendicular orientation consistency
  if (params.parallelToHp && params.perpendicularToHp) {
    issues.push({
      code: 'CONTRADICTORY_HP_ORIENTATION',
      severity: 'error',
      message: 'Line cannot be both parallel to HP and perpendicular to HP.',
    });
  }
  if (params.parallelToVp && params.perpendicularToVp) {
    issues.push({
      code: 'CONTRADICTORY_VP_ORIENTATION',
      severity: 'error',
      message: 'Line cannot be both parallel to VP and perpendicular to VP.',
    });
  }
  if (params.perpendicularToHp && params.perpendicularToVp) {
    issues.push({
      code: 'CONTRADICTORY_DUAL_PERPENDICULAR',
      severity: 'error',
      message: 'A straight line cannot be simultaneously perpendicular to both HP and VP.',
    });
  }

  // Boundary cases
  if (params.thetaDeg === 0 || params.parallelToHp) {
    boundaryCases.push('parallel_to_HP (θ = 0°, TV = TL)');
  }
  if (params.thetaDeg === 90 || params.perpendicularToHp) {
    boundaryCases.push('perpendicular_to_HP (θ = 90°, TV = 0 point, FV = TL)');
  }
  if (params.phiDeg === 0 || params.parallelToVp) {
    boundaryCases.push('parallel_to_VP (φ = 0°, FV = TL)');
  }
  if (params.phiDeg === 90 || params.perpendicularToVp) {
    boundaryCases.push('perpendicular_to_VP (φ = 90°, FV = 0 point, TV = TL)');
  }

  // Cross-check perpendicularity vs stated angles/lengths
  if (params.perpendicularToHp && params.thetaDeg != null && Math.abs(params.thetaDeg - 90) > EPS_DEG) {
    issues.push({
      code: 'PERP_HP_ANGLE_CONFLICT',
      severity: 'error',
      message: `Line stated perpendicular to HP contradicts θ = ${params.thetaDeg}° (expected 90°).`,
    });
  }
  if (params.perpendicularToVp && params.phiDeg != null && Math.abs(params.phiDeg - 90) > EPS_DEG) {
    issues.push({
      code: 'PERP_VP_ANGLE_CONFLICT',
      severity: 'error',
      message: `Line stated perpendicular to VP contradicts φ = ${params.phiDeg}° (expected 90°).`,
    });
  }
  if (params.parallelToHp && params.thetaDeg != null && Math.abs(params.thetaDeg) > EPS_DEG) {
    issues.push({
      code: 'PAR_HP_ANGLE_CONFLICT',
      severity: 'error',
      message: `Line stated parallel to HP contradicts θ = ${params.thetaDeg}° (expected 0°).`,
    });
  }
  if (params.parallelToVp && params.phiDeg != null && Math.abs(params.phiDeg) > EPS_DEG) {
    issues.push({
      code: 'PAR_VP_ANGLE_CONFLICT',
      severity: 'error',
      message: `Line stated parallel to VP contradicts φ = ${params.phiDeg}° (expected 0°).`,
    });
  }

  const hasError = issues.some((i) => i.severity === 'error');
  if (!hasError && issues.length === 0) {
    issues.push({
      code: 'STRAIGHT_LINE_MATH_OK',
      severity: 'pass',
      message: 'No mathematical contradictions found in the provided straight-line parameters.',
    });
  }

  return {
    valid: !hasError,
    issues,
    computed: {
      tlFromDeltas,
      tvFromDeltas,
      fvFromDeltas,
      sinTheta,
      cosTheta,
      sinPhi,
      cosPhi,
      impliedThetaDeg,
      impliedPhiDeg,
      boundaryCases,
    },
  };
}

/**
 * Extract structured straight-line parameters conservatively from normalized text.
 * Does NOT invent missing signs, units, or reference planes.
 */
function extractStraightLineParameters(normalizedText: string): {
  params: StraightLineParameters;
  ambiguities: string[];
  clarificationPrompts: string[];
} {
  const params: StraightLineParameters = {};
  const ambiguities: string[] = [];
  const clarificationPrompts: string[] = [];

  const lower = normalizedText.toLowerCase();

  // Line name (e.g., line AB, line PQ)
  const nameMatch = normalizedText.match(/\bline\s+([A-Z]{2})\b/);
  if (nameMatch) params.lineName = nameMatch[1];

  // Explicit True Length / TL / "line AB 75mm long"
  const tlPatterns = [
    /\b(?:true\s+length|TL)\s*(?:of\s+line\s+[A-Z]{2}\s*)?(?:is|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m)?\b/i,
    /\bline\s+[A-Z]{2}\s+(?:is\s+)?(-?\d+(?:\.\d+)?)\s*(mm|cm|m)\s*(?:long)?/i,
    /\b(-?\d+(?:\.\d+)?)\s*(mm|cm|m)\s+long\s+(?:straight\s+)?line\b/i,
  ];
  for (const re of tlPatterns) {
    const m = normalizedText.match(re);
    if (m) {
      params.tl = Number(m[1]);
      if (m[2]) params.unit = m[2].toLowerCase();
      break;
    }
  }

  // Ambiguous length phrasing: "line measures 80 mm" (TL vs TV vs FV unspecified!)
  const measuresMatch = normalizedText.match(/\b(?:line|segment)?\s*measures\s+(-?\d+(?:\.\d+)?)\s*(mm|cm|m)?\b/i);
  if (measuresMatch && params.tl == null) {
    ambiguities.push(
      `Ambiguous length phrasing: "${measuresMatch[0]}" does not specify whether this is True Length (TL), Front View (FV), or Top View (TV).`
    );
    clarificationPrompts.push(
      `Please confirm whether ${measuresMatch[1]}${measuresMatch[2] || ''} is True Length (TL), Front View (FV), or Top View (TV).`
    );
  }

  // Explicit TV / Plan length
  const tvMatch = normalizedText.match(/\b(?:TV|top\s+view|plan)(?:\s+length)?\s*(?:is|=|:|measures)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m)?\b/i);
  if (tvMatch) {
    params.tv = Number(tvMatch[1]);
    if (!params.unit && tvMatch[2]) params.unit = tvMatch[2].toLowerCase();
  }

  // Explicit FV / Elevation length
  const fvMatch = normalizedText.match(/\b(?:FV|front\s+view|elevation)(?:\s+length)?\s*(?:is|=|:|measures)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m)?\b/i);
  if (fvMatch) {
    params.fv = Number(fvMatch[1]);
    if (!params.unit && fvMatch[2]) params.unit = fvMatch[2].toLowerCase();
  }

  // Distance between end projectors (dx / ED)
  const edMatch = normalizedText.match(/\b(?:distance\s+between\s+(?:the\s+)?end\s+projectors|ED|Δx|dx)\s*(?:is|=|:)?\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m)?\b/i);
  if (edMatch) params.dx = Number(edMatch[1]);

  // Angles with explicit reference plane (strictly using = or : for φ/θ to avoid the old regex typo)
  const thetaHp = normalizedText.match(/\b(?:inclined\s+(?:at\s+)?(?:an\s+angle\s+of\s+)?|θ\s*[:=]\s*|theta\s*[:=]\s*)(-?\d+(?:\.\d+)?)\s*°\s*(?:to|with)\s*(?:the\s+)?HP\b/i);
  const thetaExplicit = normalizedText.match(/\b(?:θ|theta)\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*°?/i);
  if (thetaHp) params.thetaDeg = Number(thetaHp[1]);
  else if (thetaExplicit) params.thetaDeg = Number(thetaExplicit[1]);

  const phiVp = normalizedText.match(/\b(?:inclined\s+(?:at\s+)?(?:an\s+angle\s+of\s+)?|φ\s*[:=]\s*|phi\s*[:=]\s*)(-?\d+(?:\.\d+)?)\s*°\s*(?:to|with)\s*(?:the\s+)?VP\b/i);
  const phiExplicit = normalizedText.match(/\b(?:φ|phi)\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*°?/i);
  if (phiVp) params.phiDeg = Number(phiVp[1]);
  else if (phiExplicit) params.phiDeg = Number(phiExplicit[1]);

  // Apparent angles
  const alphaMatch = normalizedText.match(/\b(?:α|alpha)\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*°?/i);
  if (alphaMatch) params.alphaDeg = Number(alphaMatch[1]);
  const betaMatch = normalizedText.match(/\b(?:β|beta)\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*°?/i);
  if (betaMatch) params.betaDeg = Number(betaMatch[1]);

  // Missing reference plane check: "inclined at 30°" with no HP/VP/XY following
  for (const m of normalizedText.matchAll(/\binclined\s+(?:at\s+)?(?:an\s+angle\s+of\s+)?(-?\d+(?:\.\d+)?)\s*°(?!\s*(?:to|with)\s*(?:the\s+)?(?:HP|VP|XY)\b)/gi)) {
    const after = normalizedText.slice((m.index || 0) + m[0].length, (m.index || 0) + m[0].length + 28);
    if (!/\b(?:to|with)\s+(?:the\s+)?(?:HP|VP|XY)\b/i.test(after)) {
      ambiguities.push(`Missing reference plane: "${m[0]}" does not state whether the inclination is to HP or VP.`);
      clarificationPrompts.push(`Is ${m[1]}° measured with respect to HP (θ) or VP (φ)?`);
    }
  }

  // Orientation clauses
  params.parallelToHp = /\bparallel\s+to\s+(?:the\s+)?HP\b/i.test(normalizedText);
  params.parallelToVp = /\bparallel\s+to\s+(?:the\s+)?VP\b/i.test(normalizedText);
  params.perpendicularToHp = /\bperpendicular\s+to\s+(?:the\s+)?HP\b/i.test(normalizedText);
  params.perpendicularToVp = /\bperpendicular\s+to\s+(?:the\s+)?VP\b/i.test(normalizedText);

  // Endpoint A/B coordinates (above/below HP => z, in front/behind VP => y)
  // NOTE: Never confuse single endpoint distance ("A is 20mm above HP") with delta dz!
  const parseEndpoint = (label: string): StraightLineParameters['endpointA'] | undefined => {
    const ep: NonNullable<StraightLineParameters['endpointA']> = {};
    const zAbove = normalizedText.match(new RegExp(`\\b(?:point\\s+|end\\s+)?${label}\\b[^.;]{0,36}?(-?\\d+(?:\\.\\d+)?)\\s*(?:mm|cm|m)?\\s+above\\s+(?:the\\s+)?HP\\b`, 'i'));
    const zBelow = normalizedText.match(new RegExp(`\\b(?:point\\s+|end\\s+)?${label}\\b[^.;]{0,36}?(-?\\d+(?:\\.\\d+)?)\\s*(?:mm|cm|m)?\\s+below\\s+(?:the\\s+)?HP\\b`, 'i'));
    const yFront = normalizedText.match(new RegExp(`\\b(?:point\\s+|end\\s+)?${label}\\b[^.;]{0,55}?(-?\\d+(?:\\.\\d+)?)\\s*(?:mm|cm|m)?\\s+in\\s+front\\s+of\\s+(?:the\\s+)?VP\\b`, 'i'));
    const yBehind = normalizedText.match(new RegExp(`\\b(?:point\\s+|end\\s+)?${label}\\b[^.;]{0,55}?(-?\\d+(?:\\.\\d+)?)\\s*(?:mm|cm|m)?\\s+behind\\s+(?:the\\s+)?VP\\b`, 'i'));
    if (zAbove) { ep.z = Number(zAbove[1]); ep.rawZ = zAbove[0]; }
    else if (zBelow) { ep.z = -Math.abs(Number(zBelow[1])); ep.rawZ = zBelow[0]; }
    if (yFront) { ep.y = Number(yFront[1]); ep.rawY = yFront[0]; }
    else if (yBehind) { ep.y = -Math.abs(Number(yBehind[1])); ep.rawY = yBehind[0]; }
    return ep.z != null || ep.y != null ? ep : undefined;
  };

  params.endpointA = parseEndpoint('A');
  params.endpointB = parseEndpoint('B');

  // If unit never appeared anywhere alongside numeric values, note it
  if (!params.unit && /\d/.test(lower) && !/\b(?:mm|cm|m|in)\b/i.test(lower)) {
    ambiguities.push('No length unit (mm, cm, m) detected in text.');
    clarificationPrompts.push('Please confirm the length unit (typically mm).');
  }

  return { params, ambiguities, clarificationPrompts };
}

/**
 * Main entry point: pure downstream interpretation + 5-way classification.
 */
export function interpretStraightLineDomain(
  rawText: string,
  options?: { diagramObservations?: DiagramObservation | null }
): StraightLineDomainResult {
  const safeRaw = rawText || '';
  const { normalizedText, proposedCorrections, vocabularyHits } =
    buildConservativeNormalization(safeRaw);
  const suspiciousTokens = detectSuspiciousTokens(safeRaw);

  const lower = normalizedText.toLowerCase();
  const isPlane = /\b(?:lamina|pentagon|hexagon|triangle|square|rectangle|circle|plane\s+surface|diagonal|plate)\b/.test(lower);
  const isLine = /\b(?:line|straight\s+line|end\s+projectors|true\s+length|TL|theta|phi|HT|VT)\b/i.test(normalizedText) && !isPlane;
  const isPoint = /\bpoint\s+[A-Z]\b/.test(normalizedText) && !isLine && !isPlane;

  const topicDetected: StraightLineDomainResult['topic_detected'] = isLine
    ? 'STRAIGHT_LINE'
    : isPlane
      ? 'PLANE'
      : isPoint
        ? 'POINT'
        : 'UNKNOWN';

  const { params, ambiguities, clarificationPrompts } =
    extractStraightLineParameters(normalizedText);

  const mathValidation = validateStraightLineMath(params);

  // Diagram vs text conflict detection (only when explicit diagram observations are supplied)
  const diag = options?.diagramObservations;
  if (diag) {
    if (diag.tl != null && params.tl != null && Math.abs(diag.tl - params.tl) > EPS_LEN) {
      mathValidation.valid = false;
      mathValidation.issues.push({
        code: 'DIAGRAM_TEXT_TL_CONFLICT',
        severity: 'error',
        message: `Diagram TL (${diag.tl}) conflicts with text TL (${params.tl}).`,
      });
    }
    if (diag.tv != null && params.tv != null && Math.abs(diag.tv - params.tv) > EPS_LEN) {
      mathValidation.valid = false;
      mathValidation.issues.push({
        code: 'DIAGRAM_TEXT_TV_CONFLICT',
        severity: 'error',
        message: `Diagram TV (${diag.tv}) conflicts with text TV (${params.tv}).`,
      });
    }
    if (diag.fv != null && params.fv != null && Math.abs(diag.fv - params.fv) > EPS_LEN) {
      mathValidation.valid = false;
      mathValidation.issues.push({
        code: 'DIAGRAM_TEXT_FV_CONFLICT',
        severity: 'error',
        message: `Diagram FV (${diag.fv}) conflicts with text FV (${params.fv}).`,
      });
    }
    if (diag.thetaDeg != null && params.thetaDeg != null && Math.abs(diag.thetaDeg - params.thetaDeg) > EPS_DEG) {
      mathValidation.valid = false;
      mathValidation.issues.push({
        code: 'DIAGRAM_TEXT_THETA_CONFLICT',
        severity: 'error',
        message: `Diagram θ (${diag.thetaDeg}°) conflicts with text θ (${params.thetaDeg}°).`,
      });
    }
    if (diag.phiDeg != null && params.phiDeg != null && Math.abs(diag.phiDeg - params.phiDeg) > EPS_DEG) {
      mathValidation.valid = false;
      mathValidation.issues.push({
        code: 'DIAGRAM_TEXT_PHI_CONFLICT',
        severity: 'error',
        message: `Diagram φ (${diag.phiDeg}°) conflicts with text φ (${params.phiDeg}°).`,
      });
    }
  }

  // Classify strictly into one of the 5 mandated statuses
  const hasCriticalSuspicious = suspiciousTokens.some((t) => t.severity === 'critical');
  const hasMathError = !mathValidation.valid;

  const hasLength = params.tl != null || params.tv != null || params.fv != null;
  const hasOrientation =
    params.thetaDeg != null ||
    params.phiDeg != null ||
    Boolean(params.parallelToHp || params.parallelToVp || params.perpendicularToHp || params.perpendicularToVp) ||
    (params.endpointA?.z != null && params.endpointB?.z != null) ||
    (params.endpointA?.y != null && params.endpointB?.y != null);
  const hasAnchor = Boolean(params.endpointA || params.endpointB);

  let status: DomainOutcomeStatus;
  let summary: string;

  if (hasMathError) {
    status = 'INCONSISTENT';
    const firstErr = mathValidation.issues.find((i) => i.severity === 'error');
    summary = firstErr?.message || 'Extracted straight-line parameters violate projection geometry laws.';
  } else if (hasCriticalSuspicious || ambiguities.length > 0) {
    status = 'AMBIGUOUS';
    summary =
      ambiguities[0] ||
      suspiciousTokens.find((t) => t.severity === 'critical')?.message ||
      'Ambiguous symbols or phrasing require visual verification.';
  } else if (!safeRaw.trim() || (!hasLength && !hasOrientation && !hasAnchor)) {
    status = 'NEEDS_CLARIFICATION';
    summary = 'Insufficient readable engineering text to interpret straight-line geometry.';
    if (clarificationPrompts.length === 0) {
      clarificationPrompts.push('Please provide a clearer image or enter the question text manually.');
    }
  } else if (topicDetected === 'STRAIGHT_LINE' && (!hasLength || !hasOrientation)) {
    status = 'UNDERDETERMINED';
    summary = !hasLength
      ? 'Missing line length (TL, TV, or FV) to uniquely determine projections.'
      : 'Missing inclination or orientation (θ, φ, parallel/perpendicular, or both endpoint coordinates).';
    if (!hasLength) {
      clarificationPrompts.push('Specify True Length (TL) or projection length (TV/FV).');
    }
    if (!hasOrientation) {
      clarificationPrompts.push('Specify inclination to HP (θ) / VP (φ) or both endpoint distances.');
    }
  } else {
    status = 'RESOLVED';
    summary = 'Straight-line parameters parsed cleanly with no mathematical contradictions or critical OCR ambiguities.';
  }

  return {
    topic_detected: topicDetected,
    status,
    raw_text: safeRaw,
    normalized_text: normalizedText,
    vocabulary_hits: vocabularyHits,
    suspicious_tokens: suspiciousTokens,
    proposed_corrections: proposedCorrections,
    extracted_parameters: params,
    math_validation: mathValidation,
    ambiguities,
    clarification_prompts: clarificationPrompts,
    summary,
  };
}
