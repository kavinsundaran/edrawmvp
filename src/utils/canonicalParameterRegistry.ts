
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  CanonicalUnit,
  EngineeringObjectType,
} from '../types/batchOcr.ts';

/**
 * Engineering result states.
 *
 * A valid extraction is not automatically a solved problem.
 */
export type EngineeringResultState =
  | 'VALID'
  | 'INCONSISTENT'
  | 'AMBIGUOUS'
  | 'UNDERDETERMINED'
  | 'INSUFFICIENT_INPUT'
  | 'UNSUPPORTED'
  | 'ERROR';

export type ParameterClassification =
  | 'explicit_given'
  | 'requested_unknown'
  | 'derived'
  | 'assumption'
  | 'unresolved';

export type ParameterRole = 'input' | 'unknown' | 'derived' | 'conditional';

export type PhysicalDimension =
  | 'length'
  | 'angle'
  | 'signed_displacement'
  | 'label'
  | 'boolean';

export interface CanonicalParameterSpec {
  canonicalName: string;
  problemTypes: EngineeringObjectType[];
  definition: string;
  aliases: string[];
  dimension: PhysicalDimension;
  canonicalUnit: CanonicalUnit | 'none';
  acceptedUnits: Array<CanonicalUnit | 'none'>;
  normalizationRule: string;
  domain: {
    min?: number;
    max?: number;
    strictlyPositive?: boolean;
  };
  role: ParameterRole;
  dependencies: string[];
  geometricRelationships: string[];
  applicability: string;
}

const LENGTH_UNITS: Array<CanonicalUnit | 'none'> = [
  'mm',
  'cm',
  'm',
  'in',
];

const ANGLE_UNITS: Array<CanonicalUnit | 'none'> = [
  'deg',
  'rad',
];

const LENGTH_NORMALIZATION =
  'Normalize to mm: mm × 1, cm × 10, m × 1000, in × 25.4. Never infer a missing unit.';

const ANGLE_NORMALIZATION =
  'Normalize to degrees: deg × 1, rad × 180/π. Never infer a missing unit.';

/**
 * Canonical registry for the supported straight-line, point and plane
 * parameters used by Capybara.
 *
 * Important:
 * - A registry entry identifies a quantity; it does not prove that a model
 *   extracted the quantity correctly.
 * - Signed coordinates retain their direction.
 * - Explicit givens must remain separate from requested unknowns and
 *   mathematically derived quantities.
 * - Apparent projection angles are not true inclinations.
 */
export const CANONICAL_PARAMETER_REGISTRY: Record<
  string,
  CanonicalParameterSpec
> = {
  // -----------------------------------------------------------------------
  // STRAIGHT-LINE LENGTHS
  // -----------------------------------------------------------------------

  true_length_mm: {
    canonicalName: 'true_length_mm',
    problemTypes: ['LINE'],
    definition:
      'Actual three-dimensional Euclidean length of the line segment in space.',
    aliases: [
      'true length',
      'tl',
      'actual length',
      'true length of the line',
      'actual length of the line',
      'length of line in space',
      'spatial length',
    ],
    dimension: 'length',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule: LENGTH_NORMALIZATION,
    domain: { min: 0, max: 100000, strictlyPositive: true },
    role: 'input',
    dependencies: [],
    geometricRelationships: [
      'TL² = dx² + dy² + dz²',
      'TL >= front_view_length_mm',
      'TL >= top_view_length_mm',
      'TL >= dep_projector_distance_mm',
    ],
    applicability: 'Finite straight-line segments.',
  },

  front_view_length_mm: {
    canonicalName: 'front_view_length_mm',
    problemTypes: ['LINE'],
    definition:
      'Length of the front-view projection (elevation) of the line on VP.',
    aliases: [
      'front view length',
      'length of front view',
      'front view projected length',
      'front view projection length',
      'front view projection',
      'elevation length',
      'fv length',
      'el',
    ],
    dimension: 'length',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule: LENGTH_NORMALIZATION,
    domain: { min: 0, max: 100000 },
    role: 'conditional',
    dependencies: [
      'dep_projector_distance_mm',
      'abs_delta_z_mm',
    ],
    geometricRelationships: [
      'FV² = dx² + dz²',
      'FV <= TL',
      'FV >= DEP',
    ],
    applicability:
      'Projected length on VP. A statement about a front view alone does not establish its length.',
  },

  top_view_length_mm: {
    canonicalName: 'top_view_length_mm',
    problemTypes: ['LINE'],
    definition:
      'Length of the top-view projection (plan) of the line on HP.',
    aliases: [
      'top view length',
      'length of top view',
      'top view projected length',
      'top view projection length',
      'top view projection',
      'plan length',
      'tv length',
      'pl',
    ],
    dimension: 'length',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule: LENGTH_NORMALIZATION,
    domain: { min: 0, max: 100000 },
    role: 'conditional',
    dependencies: [
      'dep_projector_distance_mm',
      'abs_delta_y_mm',
    ],
    geometricRelationships: [
      'TV² = dx² + dy²',
      'TV <= TL',
      'TV >= DEP',
    ],
    applicability:
      'Projected length on HP. A statement about a top view alone does not establish its length.',
  },

  dep_projector_distance_mm: {
    canonicalName: 'dep_projector_distance_mm',
    problemTypes: ['LINE'],
    definition:
      'Absolute horizontal separation between the two endpoints projected onto the XY reference line.',
    aliases: [
      'dep',
      'ed',
      'distance between end projectors',
      'distance between the end projectors',
      'projector distance',
      'distance between projectors',
      'horizontal separation of projectors',
    ],
    dimension: 'length',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule: LENGTH_NORMALIZATION,
    domain: { min: 0, max: 100000 },
    role: 'conditional',
    dependencies: [],
    geometricRelationships: [
      'DEP = |dx|',
      'DEP <= TL',
      'DEP <= front_view_length_mm',
      'DEP <= top_view_length_mm',
    ],
    applicability:
      'Straight-line problems using orthographic projection and an XY reference line.',
  },

  // -----------------------------------------------------------------------
  // TRUE INCLINATIONS
  // -----------------------------------------------------------------------

  theta_hp_deg: {
    canonicalName: 'theta_hp_deg',
    problemTypes: ['LINE', 'PLANE'],
    definition:
      'True inclination of a line, or inclination of a plane surface, with HP.',
    aliases: [
      'theta',
      'theta hp',
      'theta hp deg',
      'inclination to hp',
      'inclination with hp',
      'inclined to hp',
      'angle with hp',
      'angle to hp',
      'true inclination to hp',
      'true angle with hp',
    ],
    dimension: 'angle',
    canonicalUnit: 'deg',
    acceptedUnits: ANGLE_UNITS,
    normalizationRule: ANGLE_NORMALIZATION,
    domain: { min: 0, max: 90 },
    role: 'input',
    dependencies: [],
    geometricRelationships: [
      'For a line, sin(theta) = |dz| / TL.',
      'For a line parallel to HP, theta = 0°.',
      'For a line perpendicular to HP, theta = 90°.',
      'For a line, sin²(theta) + sin²(phi) <= 1.',
    ],
    applicability:
      'Use only when the statement identifies true inclination with HP. Do not substitute an apparent view angle.',
  },

  phi_vp_deg: {
    canonicalName: 'phi_vp_deg',
    problemTypes: ['LINE', 'PLANE'],
    definition:
      'True inclination of a line, or inclination of a plane surface, with VP.',
    aliases: [
      'phi',
      'phi vp',
      'phi vp deg',
      'inclination to vp',
      'inclination with vp',
      'inclined to vp',
      'angle with vp',
      'angle to vp',
      'true inclination to vp',
      'true angle with vp',
    ],
    dimension: 'angle',
    canonicalUnit: 'deg',
    acceptedUnits: ANGLE_UNITS,
    normalizationRule: ANGLE_NORMALIZATION,
    domain: { min: 0, max: 90 },
    role: 'input',
    dependencies: [],
    geometricRelationships: [
      'For a line, sin(phi) = |dy| / TL.',
      'For a line parallel to VP, phi = 0°.',
      'For a line perpendicular to VP, phi = 90°.',
      'For a line, sin²(theta) + sin²(phi) <= 1.',
    ],
    applicability:
      'Use only when the statement identifies true inclination with VP. Do not substitute an apparent view angle.',
  },

  // -----------------------------------------------------------------------
  // APPARENT PROJECTION ANGLES
  // -----------------------------------------------------------------------

  alpha_apparent_fv_deg: {
    canonicalName: 'alpha_apparent_fv_deg',
    problemTypes: ['LINE'],
    definition:
      'Angle made by the front-view projection with the XY reference line.',
    aliases: [
      'alpha',
      'alpha fv',
      'apparent fv angle',
      'apparent front view angle',
      'front view angle with xy',
      'front view inclination with xy',
      'elevation angle with xy',
      'angle made by front view with xy',
    ],
    dimension: 'angle',
    canonicalUnit: 'deg',
    acceptedUnits: ANGLE_UNITS,
    normalizationRule: ANGLE_NORMALIZATION,
    domain: { min: 0, max: 90 },
    role: 'conditional',
    dependencies: [
      'abs_delta_z_mm',
      'dep_projector_distance_mm',
    ],
    geometricRelationships: [
      'For a non-degenerate front view, tan(alpha) = |dz| / DEP.',
      'Front-view inclination is not generally equal to true inclination theta.',
    ],
    applicability:
      'Angle of the front-view projection with XY. A generic angle to HP is not sufficient evidence for this parameter.',
  },

  beta_apparent_tv_deg: {
    canonicalName: 'beta_apparent_tv_deg',
    problemTypes: ['LINE'],
    definition:
      'Angle made by the top-view projection with the XY reference line.',
    aliases: [
      'beta',
      'beta tv',
      'apparent tv angle',
      'apparent top view angle',
      'top view angle with xy',
      'top view inclination with xy',
      'plan angle with xy',
      'angle made by top view with xy',
    ],
    dimension: 'angle',
    canonicalUnit: 'deg',
    acceptedUnits: ANGLE_UNITS,
    normalizationRule: ANGLE_NORMALIZATION,
    domain: { min: 0, max: 90 },
    role: 'conditional',
    dependencies: [
      'abs_delta_y_mm',
      'dep_projector_distance_mm',
    ],
    geometricRelationships: [
      'For a non-degenerate top view, tan(beta) = |dy| / DEP.',
      'Top-view inclination is not generally equal to true inclination phi.',
    ],
    applicability:
      'Angle of the top-view projection with XY. A generic angle to VP is not sufficient evidence for this parameter.',
  },

  // -----------------------------------------------------------------------
  // ENDPOINT COORDINATES
  // -----------------------------------------------------------------------

  p_above_hp_mm: {
    canonicalName: 'p_above_hp_mm',
    problemTypes: ['LINE', 'POINT'],
    definition:
      'Signed vertical coordinate of endpoint P/A relative to HP: above is positive, below is negative, on HP is zero.',
    aliases: [
      'end a above hp',
      'end a below hp',
      'end a on hp',
      'point a above hp',
      'point a below hp',
      'point a on hp',
      'point p above hp',
      'point p below hp',
      'p above hp',
      'p below hp',
      'z a',
      'z_a',
      'z p',
      'z_p',
    ],
    dimension: 'signed_displacement',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule:
      'Normalize magnitude to mm, then apply the stated direction: above HP positive, below HP negative, on HP zero.',
    domain: { min: -100000, max: 100000 },
    role: 'input',
    dependencies: [],
    geometricRelationships: [
      'Signed vertical coordinate of endpoint A/P.',
      'For a line, dz = q_above_hp_mm - p_above_hp_mm.',
    ],
    applicability:
      'Requires a clearly identified endpoint and explicit direction relative to HP.',
  },

  p_in_front_of_vp_mm: {
    canonicalName: 'p_in_front_of_vp_mm',
    problemTypes: ['LINE', 'POINT'],
    definition:
      'Signed depth coordinate of endpoint P/A relative to VP: in front is positive, behind is negative, on VP is zero.',
    aliases: [
      'end a in front of vp',
      'end a behind vp',
      'end a on vp',
      'point a in front of vp',
      'point a behind vp',
      'point a on vp',
      'point p in front of vp',
      'point p behind vp',
      'p in front of vp',
      'p behind vp',
      'y a',
      'y_a',
      'y p',
      'y_p',
    ],
    dimension: 'signed_displacement',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule:
      'Normalize magnitude to mm, then apply the stated direction: in front of VP positive, behind VP negative, on VP zero.',
    domain: { min: -100000, max: 100000 },
    role: 'input',
    dependencies: [],
    geometricRelationships: [
      'Signed depth coordinate of endpoint A/P.',
      'In first-angle projection, front-view ordinate and top-view ordinate use different drawing conventions.',
    ],
    applicability:
      'Requires a clearly identified endpoint and explicit direction relative to VP.',
  },

  q_above_hp_mm: {
    canonicalName: 'q_above_hp_mm',
    problemTypes: ['LINE'],
    definition:
      'Signed vertical coordinate of endpoint Q/B relative to HP: above is positive, below is negative, on HP is zero.',
    aliases: [
      'end b above hp',
      'end b below hp',
      'end b on hp',
      'point b above hp',
      'point b below hp',
      'point b on hp',
      'point q above hp',
      'point q below hp',
      'q above hp',
      'q below hp',
      'z b',
      'z_b',
      'z q',
      'z_q',
    ],
    dimension: 'signed_displacement',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule:
      'Normalize magnitude to mm, then apply the stated direction: above HP positive, below HP negative, on HP zero.',
    domain: { min: -100000, max: 100000 },
    role: 'conditional',
    dependencies: ['p_above_hp_mm'],
    geometricRelationships: [
      'Signed vertical coordinate of endpoint B/Q.',
      'For a line, dz = q_above_hp_mm - p_above_hp_mm.',
    ],
    applicability:
      'Requires a clearly identified endpoint and explicit direction relative to HP.',
  },

  q_in_front_of_vp_mm: {
    canonicalName: 'q_in_front_of_vp_mm',
    problemTypes: ['LINE'],
    definition:
      'Signed depth coordinate of endpoint Q/B relative to VP: in front is positive, behind is negative, on VP is zero.',
    aliases: [
      'end b in front of vp',
      'end b behind vp',
      'end b on vp',
      'point b in front of vp',
      'point b behind vp',
      'point b on vp',
      'point q in front of vp',
      'point q behind vp',
      'q in front of vp',
      'q behind vp',
      'y b',
      'y_b',
      'y q',
      'y_q',
    ],
    dimension: 'signed_displacement',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule:
      'Normalize magnitude to mm, then apply the stated direction: in front of VP positive, behind VP negative, on VP zero.',
    domain: { min: -100000, max: 100000 },
    role: 'conditional',
    dependencies: ['p_in_front_of_vp_mm'],
    geometricRelationships: [
      'Signed depth coordinate of endpoint B/Q.',
      'For a line, dy = q_in_front_of_vp_mm - p_in_front_of_vp_mm.',
    ],
    applicability:
      'Requires a clearly identified endpoint and explicit direction relative to VP.',
  },

  // -----------------------------------------------------------------------
  // PLANE / LAMINA DIMENSIONS
  // -----------------------------------------------------------------------

  plane_side_length_mm: {
    canonicalName: 'plane_side_length_mm',
    problemTypes: ['PLANE'],
    definition: 'Explicit side or edge length of a polygonal lamina.',
    aliases: [
      'plane side length',
      'side length',
      'edge length',
      'length of side',
      'length of edge',
      'side of the lamina',
      'base length',
    ],
    dimension: 'length',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule: LENGTH_NORMALIZATION,
    domain: { min: 0, max: 100000, strictlyPositive: true },
    role: 'input',
    dependencies: [],
    geometricRelationships: [
      'Defines a side of the true shape of a polygonal lamina.',
    ],
    applicability:
      'Polygonal lamina problems when the stated dimension is a side or edge.',
  },

  plane_diameter_mm: {
    canonicalName: 'plane_diameter_mm',
    problemTypes: ['PLANE'],
    definition: 'Diameter of a circular or semicircular lamina.',
    aliases: [
      'plane diameter',
      'diameter',
      'circle diameter',
      'circular lamina diameter',
      'dia',
    ],
    dimension: 'length',
    canonicalUnit: 'mm',
    acceptedUnits: LENGTH_UNITS,
    normalizationRule:
      'Normalize to mm. Convert radius to diameter only when the source explicitly identifies the value as a radius and the transformation is performed separately.',
    domain: { min: 0, max: 100000, strictlyPositive: true },
    role: 'input',
    dependencies: [],
    geometricRelationships: [
      'Diameter = 2 × radius when radius is explicitly given.',
    ],
    applicability:
      'Circular or semicircular lamina problems. Do not interpret an arbitrary dimension as a diameter.',
  },
};

/**
 * Parameter provenance carried through extraction and validation.
 */
export interface ProvenanceParameter {
  canonical_name: string;
  raw_value: number | string | null;
  raw_unit: string | null;
  normalized_value: number | string | null;
  normalized_unit: CanonicalUnit | 'none';
  source_phrase: string | null;
  source_phrase_verified: boolean;
  classification: ParameterClassification;
  derived_from?: string[];
  equation?: string;
  confidence?: 'high' | 'medium' | 'low';
  validation_status: 'valid' | 'invalid' | 'ambiguous' | 'missing';
}

function normalizeLabel(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/θ/g, 'theta')
    .replace(/φ/g, 'phi')
    .replace(/α/g, 'alpha')
    .replace(/β/g, 'beta')
    .replace(/[′’']/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/[()[\]{}:;,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolve a label to exactly one registered parameter.
 *
 * This function does not infer sign, unit, or semantic intent from a value.
 * Unknown or ambiguous labels return null.
 */
export function resolveCanonicalParameterName(
  label: string
): string | null {
  if (typeof label !== 'string' || !label.trim()) return null;

  const cleaned = normalizeLabel(label);
  if (!cleaned) return null;

  // Exact canonical-name match.
  for (const [canonicalName, spec] of Object.entries(
    CANONICAL_PARAMETER_REGISTRY
  )) {
    if (
      normalizeLabel(canonicalName) === cleaned ||
      normalizeLabel(spec.canonicalName) === cleaned
    ) {
      return canonicalName;
    }
  }

  // Exact alias match. Multiple matches are rejected.
  const aliasMatches = Object.entries(CANONICAL_PARAMETER_REGISTRY)
    .filter(([, spec]) =>
      spec.aliases.some((alias) => normalizeLabel(alias) === cleaned)
    )
    .map(([canonicalName]) => canonicalName);

  if (aliasMatches.length === 1) return aliasMatches[0];
  if (aliasMatches.length > 1) return null;

  // Narrow notation support. Do not infer from generic words like
  // "angle", "length", "front view", or "top view".
  const exactNotation: Record<string, string> = {
    tl: 'true_length_mm',
    el: 'front_view_length_mm',
    pl: 'top_view_length_mm',
    dep: 'dep_projector_distance_mm',

    theta: 'theta_hp_deg',
    phi: 'phi_vp_deg',
    alpha: 'alpha_apparent_fv_deg',
    beta: 'beta_apparent_tv_deg',

    'theta hp': 'theta_hp_deg',
    'phi vp': 'phi_vp_deg',
    'alpha fv': 'alpha_apparent_fv_deg',
    'beta tv': 'beta_apparent_tv_deg',

    'z a': 'p_above_hp_mm',
    'z p': 'p_above_hp_mm',
    'z b': 'q_above_hp_mm',
    'z q': 'q_above_hp_mm',

    'y a': 'p_in_front_of_vp_mm',
    'y p': 'p_in_front_of_vp_mm',
    'y b': 'q_in_front_of_vp_mm',
    'y q': 'q_in_front_of_vp_mm',
  };

  return exactNotation[cleaned] ?? null;
}

/**
 * Normalize OCR text for provenance comparison.
 *
 * Punctuation and whitespace variations are normalized, but token order
 * and locality are preserved. Individual words scattered across a document
 * are not sufficient to verify a source phrase.
 */
function normalizeSourceText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/θ/g, 'theta')
    .replace(/φ/g, 'phi')
    .replace(/α/g, 'alpha')
    .replace(/β/g, 'beta')
    .replace(/[°º]/g, ' deg ')
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/[“”‘’]/g, '"')
    .replace(/(\d)\s+(\.\d)/g, '$1$2')
    .replace(/(\d)(mm|cm|in)\b/g, '$1 $2')
    .replace(/(\d)(deg|rad)\b/g, '$1 $2')
    .replace(/[^a-z0-9.+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Verify that the supplied source phrase appears as a contiguous normalized
 * phrase in the OCR text.
 *
 * This checks textual provenance only. It does not establish that the model
 * assigned the correct physical meaning to the number.
 */
export function verifySourcePhraseInText(
  sourcePhrase: string | null | undefined,
  originalText: string
): boolean {
  if (
    typeof sourcePhrase !== 'string' ||
    typeof originalText !== 'string' ||
    !sourcePhrase.trim() ||
    !originalText.trim()
  ) {
    return false;
  }

  const phrase = normalizeSourceText(sourcePhrase);
  const text = normalizeSourceText(originalText);

  if (!phrase || !text) return false;

  return ` ${text} `.includes(` ${phrase} `);
}

/**
 * Validate a numeric value against its registered canonical domain.
 *
 * The caller must normalize the value into the canonical unit first.
 * Signed coordinates must retain their signs.
 */
export function validateParameterDomain(
  canonicalName: string,
  value: number | null
): { valid: boolean; reason?: string } {
  if (value === null) return { valid: true };

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return {
      valid: false,
      reason: `Non-finite value for ${canonicalName}.`,
    };
  }

  const spec = CANONICAL_PARAMETER_REGISTRY[canonicalName];

  // Unknown parameters must be rejected by the caller as unresolved.
  // Do not pretend an unregistered parameter has a verified domain.
  if (!spec) {
    return {
      valid: false,
      reason: `Unregistered canonical parameter: ${canonicalName}.`,
    };
  }

  if (spec.domain.strictlyPositive && value <= 0) {
    return {
      valid: false,
      reason:
        `${canonicalName} must be strictly positive ` +
        `(> 0 ${spec.canonicalUnit}); got ${value}.`,
    };
  }

  if (
    spec.domain.min !== undefined &&
    value < spec.domain.min
  ) {
    return {
      valid: false,
      reason:
        `${canonicalName} (${value}) is below its minimum ` +
        `domain bound (${spec.domain.min}).`,
    };
  }

  if (
    spec.domain.max !== undefined &&
    value > spec.domain.max
  ) {
    return {
      valid: false,
      reason:
        `${canonicalName} (${value}) exceeds its maximum ` +
        `domain bound (${spec.domain.max}).`,
    };
  }

  return { valid: true };
}
