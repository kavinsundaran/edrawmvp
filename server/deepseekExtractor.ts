/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  type BatchExtractionPayload,
  type CanonicalUnit,
  type EngineeringCheck,
  type EngineeringObjectType,
  type ExtractedField,
  type GeometricConstraintItem,
  type ProjectionInfoItem,
  type TypedAngle,
  type TypedDimension,
} from '../src/types/batchOcr.ts';

import {
  createEmptyExtractionPayload,
  normalizeUnit,
  runEngineeringChecks,
} from '../src/utils/batchOcr/schemaValidator.ts';

import { isPlaneQuestionText } from '../src/utils/planeQuestionParser.ts';

import {
  type EngineeringResultState,
  type ProvenanceParameter,
  resolveCanonicalParameterName,
  validateParameterDomain,
  verifySourcePhraseInText,
} from '../src/utils/canonicalParameterRegistry.ts';

const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat';

const ALLOWED_DEEPSEEK_MODELS = new Set([
  'deepseek-chat',
  'deepseek-flash',
  'deepseek-v4-pro',
  'deepseek-reasoner',
]);

const VALID_PROBLEM_TYPES = new Set<EngineeringObjectType>([
  'POINT',
  'LINE',
  'PLANE',
  'SOLID',
  'UNKNOWN',
]);

type ParameterStatus = 'extracted' | 'ambiguous' | 'missing';

type LegacyLineFields = NonNullable<
  DeepSeekRawExtraction['legacy_line_fields']
>;

type ParameterCategory = 'length' | 'angle' | 'offset' | 'other';

type ReferencePlane = 'HP' | 'VP' | 'XY' | 'AIP' | 'AVP' | 'UNKNOWN';

export class DeepSeekError extends Error {
  readonly code:
    | 'PROVIDER_UNCONFIGURED'
    | 'INVALID_INPUT'
    | 'RATE_LIMIT'
    | 'TIMEOUT'
    | 'MALFORMED_RESPONSE'
    | 'UPSTREAM_ERROR';

  readonly httpStatus: number;

  constructor(
    message: string,
    code:
      | 'PROVIDER_UNCONFIGURED'
      | 'INVALID_INPUT'
      | 'RATE_LIMIT'
      | 'TIMEOUT'
      | 'MALFORMED_RESPONSE'
      | 'UPSTREAM_ERROR',
    httpStatus: number
  ) {
    super(message);
    this.name = 'DeepSeekError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface DeepSeekExtractedParameter {
  name: string;
  value: number | null;
  unit: CanonicalUnit;
  normalized_value: number | null;
  normalized_unit: 'mm' | 'deg' | 'unknown';
  source_phrase: string;
  status: ParameterStatus;
}

export interface DeepSeekAmbiguity {
  field: string;
  source_phrase: string | null;
  reason: string;
  candidates?: string[];
  severity: 'warning' | 'critical';
}

export interface DeepSeekRawExtraction {
  problem_type?: string;
  question_number?: string | null;
  question_text?: string | null;
  object_name?: string | null;
  required_task?: string | null;

  known_parameters?: Array<{
    name?: string;
    value?: number | string | null;
    unit?: string | null;
    source_phrase?: string | null;
    category?: ParameterCategory;
    reference_plane?: ReferencePlane;
    angle_type?: 'true' | 'apparent' | 'unknown';
    status?: 'extracted' | 'ambiguous';
  }>;

  unknown_parameters?: string[];

  projection_conditions?: Array<{
    category?: ProjectionInfoItem['category'];
    source_phrase?: string;
    normalized_value?: string | null;
  }>;

  geometric_constraints?: Array<{
    description?: string;
    source_phrase?: string | null;
    status?: 'extracted' | 'ambiguous';
  }>;

  ambiguities?: Array<{
    field?: string;
    source_phrase?: string | null;
    reason?: string;
    candidates?: string[];
    severity?: 'warning' | 'critical';
  }>;

  legacy_line_fields?: {
    line_name?: string | null;
    start_point?: string | null;
    end_point?: string | null;

    true_length_mm?: number | null;
    p_above_hp_mm?: number | null;
    p_in_front_of_vp_mm?: number | null;
    q_above_hp_mm?: number | null;
    q_in_front_of_vp_mm?: number | null;

    theta_hp_deg?: number | null;
    phi_vp_deg?: number | null;
    alpha_apparent_fv_deg?: number | null;
    beta_apparent_tv_deg?: number | null;

    front_view_length_mm?: number | null;
    top_view_length_mm?: number | null;
    dep_projector_distance_mm?: number | null;

    is_parallel_to_hp?: boolean | null;
    is_parallel_to_vp?: boolean | null;
    is_perpendicular_to_hp?: boolean | null;
    is_perpendicular_to_vp?: boolean | null;
  };
}

export interface DeepSeekExtractionResult {
  ok: true;
  provider: 'deepseek';
  model: string;
  latency_ms: number;
  result_state: EngineeringResultState;
  problem_type: EngineeringObjectType;
  known_parameters: DeepSeekExtractedParameter[];
  unknown_parameters: string[];
  ambiguities: DeepSeekAmbiguity[];

  parameter_classification: {
    explicit_givens: ProvenanceParameter[];
    requested_unknowns: string[];
    derived_quantities: ProvenanceParameter[];
    assumptions: ProvenanceParameter[];
    unresolved_information: string[];
  };

  extraction: BatchExtractionPayload;

  solver_schema: {
    object_type: EngineeringObjectType;
    transcribed_question: string;
    line_name: string | null;
    start_point: string | null;
    end_point: string | null;

    true_length_mm: number | null;
    p_above_hp_mm: number | null;
    p_in_front_of_vp_mm: number | null;
    q_above_hp_mm: number | null;
    q_in_front_of_vp_mm: number | null;

    theta_hp_deg: number | null;
    phi_vp_deg: number | null;
    alpha_apparent_fv_deg: number | null;
    beta_apparent_tv_deg: number | null;

    front_view_length_mm: number | null;
    top_view_length_mm: number | null;
    dep_projector_distance_mm: number | null;

    is_parallel_to_hp: boolean;
    is_parallel_to_vp: boolean;
    is_perpendicular_to_hp: boolean;
    is_perpendicular_to_vp: boolean;
  };

  validation: {
    schema_valid: boolean;
    schema_errors: string[];
    engineering_checks: EngineeringCheck[];
    warnings: string[];
    ready_for_solver: boolean;
  };
}

export interface DeepSeekExtractOptions {
  ocrText: string;
  model?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/* -------------------------------------------------------------------------- */
/* Configuration                                                              */
/* -------------------------------------------------------------------------- */

export function getDeepSeekApiKey(): string {
  return (
    process.env.DEEPSEEK_API_KEY ||
    process.env.DEEPSEEK_KEY ||
    ''
  ).trim();
}

export function isDeepSeekConfigured(): boolean {
  const key = getDeepSeekApiKey();
  return key.length > 10 && !key.includes('YOUR_');
}

function resolveDeepSeekModel(requested?: string): string {
  const candidate = (
    requested ||
    process.env.DEEPSEEK_MODEL ||
    DEFAULT_DEEPSEEK_MODEL
  ).trim();

  return ALLOWED_DEEPSEEK_MODELS.has(candidate)
    ? candidate
    : DEFAULT_DEEPSEEK_MODEL;
}

/* -------------------------------------------------------------------------- */
/* Primitive normalization                                                     */
/* -------------------------------------------------------------------------- */

function isPlainObject(value: unknown): value is Record<string, any> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  );
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function roundTo(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function normalizeProblemType(
  raw: unknown,
  ocrText: string
): EngineeringObjectType {
  if (typeof raw === 'string') {
    const value = raw.trim().toUpperCase();

    if (VALID_PROBLEM_TYPES.has(value as EngineeringObjectType)) {
      return value as EngineeringObjectType;
    }
  }

  if (isPlaneQuestionText(ocrText)) {
    return 'PLANE';
  }

  // Do not guess LINE merely because the text contains a length.
  return 'UNKNOWN';
}

/**
 * Verify evidence after conservative whitespace/punctuation normalization.
 * The registry's verifier remains the primary check.
 */
function verifyEvidencePhrase(
  phrase: string | null | undefined,
  ocrText: string
): boolean {
  if (!phrase?.trim() || !ocrText.trim()) return false;

  if (verifySourcePhraseInText(phrase, ocrText)) {
    return true;
  }

  const normalizeEvidence = (value: string): string =>
    value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[θ]/g, 'theta')
      .replace(/[φϕ]/g, 'phi')
      .replace(/[α]/g, 'alpha')
      .replace(/[β]/g, 'beta')
      .replace(/[×]/g, 'x')
      .replace(/[‐‑‒–—−]/g, '-')
      .replace(/[^\p{L}\p{N}°.+-]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const normalizedPhrase = normalizeEvidence(phrase);
  const normalizedText = normalizeEvidence(ocrText);

  return (
    normalizedPhrase.length > 0 &&
    normalizedText.includes(normalizedPhrase)
  );
}

/**
 * Infer a unit only when the source phrase itself contains an explicit unit.
 * Never infer mm just because the problem is an engineering drawing question.
 */
function inferExplicitUnit(
  rawUnit: string | null | undefined,
  sourcePhrase: string
): string | null {
  if (rawUnit?.trim()) return rawUnit.trim();

  const text = sourcePhrase.toLowerCase();

  if (
    /(?:°|\bdegrees?\b|\bdeg\b)/i.test(text)
  ) {
    return 'deg';
  }

  if (/\b(?:radians?|rad)\b/i.test(text)) {
    return 'rad';
  }

  if (/\bmillimet(?:er|re)s?\b|\bmm\b/i.test(text)) {
    return 'mm';
  }

  if (/\bcentimet(?:er|re)s?\b|\bcm\b/i.test(text)) {
    return 'cm';
  }

  if (/\bmet(?:er|re)s?\b|\bm\b/i.test(text)) {
    // A bare "m" is too ambiguous to infer from ordinary prose.
    if (/\bmet(?:er|re)s?\b/i.test(text)) return 'm';
  }

  if (/\binches?\b|\bin\b/i.test(text)) {
    if (/\binches?\b/i.test(text)) return 'in';
  }

  return null;
}

/**
 * Normalizes physical lengths to mm.
 * Missing or unrecognized units remain unknown.
 */
export function normalizeLengthToMm(
  value: number | null,
  rawUnit: string | null | undefined
): {
  valueMm: number | null;
  sourceUnit: CanonicalUnit;
  converted: boolean;
} {
  const unit = normalizeUnit(rawUnit);

  if (value === null || !Number.isFinite(value)) {
    return {
      valueMm: null,
      sourceUnit: unit,
      converted: false,
    };
  }

  switch (unit) {
    case 'mm':
      return {
        valueMm: roundTo(value),
        sourceUnit: 'mm',
        converted: false,
      };

    case 'cm':
      return {
        valueMm: roundTo(value * 10),
        sourceUnit: 'cm',
        converted: true,
      };

    case 'm':
      return {
        valueMm: roundTo(value * 1000),
        sourceUnit: 'm',
        converted: true,
      };

    case 'in':
      return {
        valueMm: roundTo(value * 25.4),
        sourceUnit: 'in',
        converted: true,
      };

    default:
      return {
        valueMm: null,
        sourceUnit: 'unknown',
        converted: false,
      };
  }
}

/**
 * Normalizes angles to degrees.
 */
export function normalizeAngleToDeg(
  value: number | null,
  rawUnit: string | null | undefined
): {
  valueDeg: number | null;
  sourceUnit: CanonicalUnit;
  converted: boolean;
} {
  const unit = normalizeUnit(rawUnit);

  if (value === null || !Number.isFinite(value)) {
    return {
      valueDeg: null,
      sourceUnit: unit,
      converted: false,
    };
  }

  switch (unit) {
    case 'deg':
      return {
        valueDeg: roundTo(value),
        sourceUnit: 'deg',
        converted: false,
      };

    case 'rad':
      return {
        valueDeg: roundTo((value * 180) / Math.PI),
        sourceUnit: 'rad',
        converted: true,
      };

    default:
      return {
        valueDeg: null,
        sourceUnit: 'unknown',
        converted: false,
      };
  }
}

function makeField(
  value: string | null,
  rawText: string | null = value,
  status?: ExtractedField<string>['status']
): ExtractedField<string> {
  return {
    value: value?.trim() || null,
    raw_text: rawText?.trim() || null,
    evidence_regions: [],
    status:
      status ||
      (value?.trim() ? 'extracted' : 'not_extracted'),
    origin: 'visual_observation',
  };
}

/* -------------------------------------------------------------------------- */
/* Canonical semantic mapping                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Normalize a model-generated name to a solver canonical field.
 *
 * The registry is authoritative where it recognizes a name.
 * The explicit aliases below handle common model naming variations.
 */
function canonicalParameterName(
  name: string,
  sourcePhrase = ''
): string {
  const registryName = resolveCanonicalParameterName(name);

  if (registryName) {
    return registryName;
  }

  const normalized = `${name} ${sourcePhrase}`
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[θ]/g, 'theta')
    .replace(/[φϕ]/g, 'phi')
    .replace(/[α]/g, 'alpha')
    .replace(/[β]/g, 'beta')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // True length is the actual 3D length, not a projected length.
  if (
    /\b(true length|actual length|real length|3d length|true length of the line)\b/i.test(
      normalized
    )
  ) {
    return 'true_length_mm';
  }

  // Do not map generic "length" here. Its meaning may be ambiguous.
  if (
    /\b(front view length|front view|front projection|front elevation|fv length|elevation length)\b/i.test(
      normalized
    ) &&
    /\b(length|measures?|measuring|projection|projected|view|elevation)\b/i.test(
      normalized
    )
  ) {
    return 'front_view_length_mm';
  }

  if (
    /\b(top view length|top view|top projection|plan length|tv length|plan view)\b/i.test(
      normalized
    ) &&
    /\b(length|measures?|measuring|projection|projected|view|plan)\b/i.test(
      normalized
    )
  ) {
    return 'top_view_length_mm';
  }

  if (
    /\b(theta hp|theta hp deg|inclination to hp|angle with hp|inclined to hp|inclination with hp)\b/i.test(
      normalized
    )
  ) {
    return 'theta_hp_deg';
  }

  if (
    /\b(phi vp|phi vp deg|inclination to vp|angle with vp|inclined to vp|inclination with vp)\b/i.test(
      normalized
    )
  ) {
    return 'phi_vp_deg';
  }

  if (
    /\b(alpha apparent fv|apparent angle of front view|front view angle with xy|fv angle with xy)\b/i.test(
      normalized
    )
  ) {
    return 'alpha_apparent_fv_deg';
  }

  if (
    /\b(beta apparent tv|apparent angle of top view|top view angle with xy|tv angle with xy)\b/i.test(
      normalized
    )
  ) {
    return 'beta_apparent_tv_deg';
  }

  if (
    /\b(projector distance|distance between projectors|horizontal distance between projectors)\b/i.test(
      normalized
    )
  ) {
    return 'dep_projector_distance_mm';
  }

  return name.trim();
}

function classifyParameterAsAngle(
  category: ParameterCategory | undefined,
  name: string,
  sourcePhrase: string,
  rawUnit: string | null
): boolean {
  if (category === 'angle') return true;

  const unit = normalizeUnit(rawUnit);

  if (unit === 'deg' || unit === 'rad') {
    return true;
  }

  const canonical = canonicalParameterName(name, sourcePhrase);

  if (canonical.endsWith('_deg')) {
    return true;
  }

  // A number next to a plane name is not automatically an angle.
  return /\b(angle|theta|phi|alpha|beta|inclination|inclined at|degrees?|radians?)\b/i.test(
    `${name} ${sourcePhrase}`
  );
}

function getReferencePlane(
  rawPlane: ReferencePlane | undefined,
  name: string,
  sourcePhrase: string
): ReferencePlane {
  if (
    rawPlane === 'HP' ||
    rawPlane === 'VP' ||
    rawPlane === 'XY' ||
    rawPlane === 'AIP' ||
    rawPlane === 'AVP'
  ) {
    return rawPlane;
  }

  const text = `${name} ${sourcePhrase}`;

  if (/\bVP\b|\bphi\b|\bbeta\b/i.test(text)) return 'VP';
  if (/\bHP\b|\btheta\b|\balpha\b/i.test(text)) return 'HP';
  if (/\bXY\b/i.test(text)) return 'XY';

  return 'UNKNOWN';
}

function getAngleType(
  rawType: 'true' | 'apparent' | 'unknown' | undefined,
  name: string,
  sourcePhrase: string
): 'true' | 'apparent' {
  if (rawType === 'true' || rawType === 'apparent') {
    return rawType;
  }

  if (
    /\b(apparent angle|apparent inclination|alpha|beta|front view angle|top view angle)\b/i.test(
      `${name} ${sourcePhrase}`
    )
  ) {
    return 'apparent';
  }

  return 'true';
}

/* -------------------------------------------------------------------------- */
/* Main deterministic validation                                               */
/* -------------------------------------------------------------------------- */

export function buildAndValidateDeepSeekResult(
  rawJson: unknown,
  ocrText: string,
  model: string,
  latencyMs: number
): DeepSeekExtractionResult {
  if (!isPlainObject(rawJson)) {
    throw new DeepSeekError(
      'DeepSeek returned a JSON value that is not an object.',
      'MALFORMED_RESPONSE',
      502
    );
  }

  const parsed = rawJson as DeepSeekRawExtraction;

  const schemaErrors: string[] = [];
  const warnings: string[] = [];
  const ambiguities: DeepSeekAmbiguity[] = [];
  const knownParameters: DeepSeekExtractedParameter[] = [];
  const dimensions: TypedDimension[] = [];
  const angles: TypedAngle[] = [];

  const problemType = normalizeProblemType(
    parsed.problem_type,
    ocrText
  );

  if (!VALID_PROBLEM_TYPES.has(problemType)) {
    schemaErrors.push(
      `Invalid problem_type: ${String(parsed.problem_type)}`
    );
  }

  /* Preserve explicit model ambiguities. */
  if (Array.isArray(parsed.ambiguities)) {
    for (const item of parsed.ambiguities) {
      if (!isPlainObject(item) || !item.field || !item.reason) {
        continue;
      }

      ambiguities.push({
        field: String(item.field).trim(),
        source_phrase:
          typeof item.source_phrase === 'string'
            ? item.source_phrase.trim()
            : null,
        reason: String(item.reason).trim(),
        candidates: Array.isArray(item.candidates)
          ? item.candidates
              .filter((candidate) => typeof candidate === 'string')
              .map((candidate) => candidate.trim())
              .filter(Boolean)
          : undefined,
        severity:
          item.severity === 'critical' ? 'critical' : 'warning',
      });
    }
  }

  const rawParams = Array.isArray(parsed.known_parameters)
    ? parsed.known_parameters
    : [];

  let dimCounter = 1;
  let angleCounter = 1;

  for (const param of rawParams) {
    if (!isPlainObject(param)) {
      schemaErrors.push(
        'Malformed item inside known_parameters (expected object).'
      );
      continue;
    }

    const name =
      typeof param.name === 'string' ? param.name.trim() : '';

    const sourcePhrase =
      typeof param.source_phrase === 'string'
        ? param.source_phrase.trim()
        : '';

    if (!name) {
      schemaErrors.push(
        'A parameter in known_parameters is missing its name.'
      );
      continue;
    }

    const numericValue = toFiniteNumber(param.value);

    const unitWithEvidence = inferExplicitUnit(
      typeof param.unit === 'string' ? param.unit : null,
      sourcePhrase
    );

    const rawUnit = unitWithEvidence;

    const isAngle = classifyParameterAsAngle(
      param.category,
      name,
      sourcePhrase,
      rawUnit
    );

    const status: ParameterStatus =
      numericValue === null
        ? 'missing'
        : param.status === 'ambiguous'
          ? 'ambiguous'
          : 'extracted';

    if (numericValue !== null && !sourcePhrase) {
      ambiguities.push({
        field: name,
        source_phrase: null,
        reason:
          'The model supplied a numeric value without a supporting source phrase.',
        severity: 'warning',
      });
    }

    if (isAngle) {
      const {
        valueDeg,
        sourceUnit,
        converted,
      } = normalizeAngleToDeg(numericValue, rawUnit);

      if (numericValue !== null && sourceUnit === 'unknown') {
        ambiguities.push({
          field: name,
          source_phrase: sourcePhrase || null,
          reason:
            `Angle "${name}" has no explicit recognized unit. ` +
            'Degrees or radians cannot be assumed.',
          severity: 'warning',
        });
      }

      if (converted && valueDeg !== null) {
        warnings.push(
          `Converted angle "${name}" from ${numericValue} ${sourceUnit} to ${valueDeg} deg.`
        );
      }

      const normalizedStatus: ParameterStatus =
        numericValue === null
          ? 'missing'
          : sourceUnit === 'unknown' || status === 'ambiguous'
            ? 'ambiguous'
            : 'extracted';

      knownParameters.push({
        name,
        value: numericValue,
        unit: sourceUnit,
        normalized_value: valueDeg,
        normalized_unit: valueDeg !== null ? 'deg' : 'unknown',
        source_phrase: sourcePhrase,
        status: normalizedStatus,
      });

      angles.push({
        id: `ang_${angleCounter++}`,
        label: name,
        reference_plane: getReferencePlane(
          param.reference_plane,
          name,
          sourcePhrase
        ),
        angle_type: getAngleType(
          param.angle_type,
          name,
          sourcePhrase
        ),
        raw_text: sourcePhrase || null,
        value_deg: valueDeg,
        evidence_regions: [],
        status: normalizedStatus,
        origin: 'visual_observation',
      });
    } else {
      const {
        valueMm,
        sourceUnit,
        converted,
      } = normalizeLengthToMm(numericValue, rawUnit);

      if (numericValue !== null && sourceUnit === 'unknown') {
        ambiguities.push({
          field: name,
          source_phrase: sourcePhrase || null,
          reason:
            `Length or distance "${name}" has no explicit recognized unit. ` +
            'The value is not normalized to mm.',
          severity: 'warning',
        });
      }

      if (converted && valueMm !== null) {
        warnings.push(
          `Converted length "${name}" from ${numericValue} ${sourceUnit} to ${valueMm} mm.`
        );
      }

      const normalizedStatus: ParameterStatus =
        numericValue === null
          ? 'missing'
          : sourceUnit === 'unknown' || status === 'ambiguous'
            ? 'ambiguous'
            : 'extracted';

      knownParameters.push({
        name,
        value: numericValue,
        unit: sourceUnit,
        normalized_value: valueMm,
        normalized_unit: valueMm !== null ? 'mm' : 'unknown',
        source_phrase: sourcePhrase,
        status: normalizedStatus,
      });

      dimensions.push({
        id: `dim_${dimCounter++}`,
        label: name,
        raw_text: sourcePhrase || null,
        value: valueMm,
        unit: valueMm !== null ? 'mm' : sourceUnit,
        evidence_regions: [],
        status: normalizedStatus,
        origin: 'visual_observation',
      });
    }
  }

  const unknownParameters = Array.isArray(parsed.unknown_parameters)
    ? parsed.unknown_parameters
        .filter(
          (item): item is string =>
            typeof item === 'string' && item.trim().length > 0
        )
        .map((item) => item.trim())
    : [];

  const projectionInfo: ProjectionInfoItem[] =
    Array.isArray(parsed.projection_conditions)
      ? parsed.projection_conditions
          .filter(
            (item) =>
              isPlainObject(item) &&
              typeof item.source_phrase === 'string' &&
              item.source_phrase.trim().length > 0
          )
          .map((item, index) => ({
            id: `proj_${index + 1}`,
            category: item.category || 'other',
            raw_text: String(item.source_phrase).trim(),
            normalized_value:
              typeof item.normalized_value === 'string'
                ? item.normalized_value.trim()
                : null,
            status: 'extracted' as const,
            origin: 'visual_observation' as const,
            evidence_regions: [],
          }))
      : [];

  const geometricConstraints: GeometricConstraintItem[] =
    Array.isArray(parsed.geometric_constraints)
      ? parsed.geometric_constraints
          .filter(
            (item) =>
              isPlainObject(item) &&
              typeof item.description === 'string' &&
              item.description.trim().length > 0
          )
          .map((item, index) => ({
            id: `con_${index + 1}`,
            description: String(item.description).trim(),
            raw_text:
              typeof item.source_phrase === 'string'
                ? item.source_phrase.trim()
                : null,
            status:
              item.status === 'ambiguous'
                ? ('ambiguous' as const)
                : ('extracted' as const),
            origin: 'visual_observation' as const,
          }))
      : [];

  /* Build the existing extraction payload. */
  const extraction = createEmptyExtractionPayload();

  extraction.question_number = makeField(
    typeof parsed.question_number === 'string'
      ? parsed.question_number
      : null
  );

  extraction.question_text = makeField(
    typeof parsed.question_text === 'string' &&
      parsed.question_text.trim()
      ? parsed.question_text
      : ocrText,
    ocrText
  );

  extraction.object_type = problemType;

  extraction.object_name = makeField(
    typeof parsed.object_name === 'string'
      ? parsed.object_name
      : null
  );

  extraction.dimensions = dimensions;
  extraction.angles = angles;
  extraction.projection_information = projectionInfo;
  extraction.geometric_constraints = geometricConstraints;

  extraction.required_task = makeField(
    typeof parsed.required_task === 'string'
      ? parsed.required_task
      : null
  );

  extraction.missing_information = unknownParameters;

  /* ------------------------------------------------------------------------ */
  /* Provenance, canonical fields, and solver mapping                         */
  /* ------------------------------------------------------------------------ */

  const legacy: Partial<LegacyLineFields> = isPlainObject(
    parsed.legacy_line_fields
  )
    ? parsed.legacy_line_fields
    : {};

  const explicitGivens: ProvenanceParameter[] = [];
  const unresolvedInfo: string[] = [];
  const domainChecks: EngineeringCheck[] = [];

  const canonicalByParameter = new Map<
    DeepSeekExtractedParameter,
    string
  >();

  for (const parameter of knownParameters) {
    const canonicalName = canonicalParameterName(
      parameter.name,
      parameter.source_phrase
    );

    canonicalByParameter.set(parameter, canonicalName);

    const phraseVerified = verifyEvidencePhrase(
      parameter.source_phrase,
      ocrText
    );

    const domainCheck =
      parameter.normalized_value !== null
        ? validateParameterDomain(
            canonicalName,
            parameter.normalized_value
          )
        : { valid: true };

    if (!domainCheck.valid && domainCheck.reason) {
      domainChecks.push({
        code: 'DOMAIN_BOUND_VIOLATION',
        severity: 'error',
        message: domainCheck.reason,
        rule: `Value must satisfy the canonical domain for ${canonicalName}.`,
        field_refs: [`known_parameters.${parameter.name}`],
      });

      warnings.push(domainCheck.reason);
    }

    if (parameter.value !== null && !phraseVerified) {
      ambiguities.push({
        field: parameter.name,
        source_phrase: parameter.source_phrase || null,
        reason:
          `The supporting phrase for "${parameter.name}" ` +
          'could not be verified in the original OCR text.',
        severity: 'warning',
      });

      unresolvedInfo.push(
        `Unverified source phrase for ${parameter.name}`
      );
    }

    const isResolved =
      parameter.status === 'extracted' &&
      parameter.normalized_unit !== 'unknown' &&
      domainCheck.valid &&
      phraseVerified;

    const entry: ProvenanceParameter = {
      canonical_name: canonicalName,
      raw_value: parameter.value,
      raw_unit: parameter.unit,
      normalized_value: parameter.normalized_value,
      normalized_unit:
        parameter.normalized_unit === 'unknown'
          ? 'none'
          : parameter.normalized_unit,
      source_phrase: parameter.source_phrase || null,
      source_phrase_verified: phraseVerified,
      classification:
        parameter.value === null
          ? 'unresolved'
          : isResolved
            ? 'explicit_given'
            : 'unresolved',
      validation_status: !domainCheck.valid
        ? 'invalid'
        : parameter.value === null
          ? 'missing'
          : parameter.status === 'ambiguous' || !phraseVerified
            ? 'ambiguous'
            : 'valid',
    };

    if (entry.classification === 'explicit_given') {
      explicitGivens.push(entry);
    } else {
      unresolvedInfo.push(
        `${parameter.name} (${entry.validation_status})`
      );
    }
  }

  for (const unknown of unknownParameters) {
    if (!unresolvedInfo.includes(unknown)) {
      unresolvedInfo.push(unknown);
    }
  }

  const hasUnverifiedSourcePhrase = knownParameters.some(
    (parameter) =>
      parameter.value !== null &&
      !verifyEvidencePhrase(parameter.source_phrase, ocrText)
  );

  /**
   * Only verified, explicit, normalized parameters may populate canonical
   * solver fields. Model-generated aliases are resolved before comparison.
   */
  const findCanonicalValue = (
    canonicalName: string,
    expectedUnit: 'mm' | 'deg'
  ): number | null => {
    const matches = knownParameters.filter((parameter) => {
      const name = canonicalByParameter.get(parameter);

      return (
        name === canonicalName &&
        parameter.status === 'extracted' &&
        parameter.normalized_unit === expectedUnit &&
        parameter.normalized_value !== null &&
        verifyEvidencePhrase(parameter.source_phrase, ocrText)
      );
    });

    if (matches.length === 0) return null;

    const values = matches
      .map((parameter) => parameter.normalized_value)
      .filter((value): value is number => value !== null);

    if (values.length > 1) {
      const first = values[0];
      const disagreement = values.some(
        (value) => Math.abs(value - first) > 0.05
      );

      if (disagreement) {
        ambiguities.push({
          field: canonicalName,
          source_phrase: null,
          reason:
            `Multiple verified values disagree for ${canonicalName}. ` +
            'The canonical solver value has been withheld.',
          candidates: values.map(String),
          severity: 'critical',
        });

        return null;
      }
    }

    return values[0] ?? null;
  };

  const findCanonicalDim = (name: string): number | null =>
    findCanonicalValue(name, 'mm');

  const findCanonicalAngle = (name: string): number | null =>
    findCanonicalValue(name, 'deg');

  /* ------------------------------------------------------------------------ */
  /* Legacy-field handling                                                     */
  /* ------------------------------------------------------------------------ */

  const checkLegacyNum = (
    key: keyof LegacyLineFields
  ): number | null => {
    const raw = legacy[key];

    if (raw === null || raw === undefined) return null;

    const value = toFiniteNumber(raw);

    if (value === null) {
      schemaErrors.push(
        `legacy_line_fields.${String(key)} must be a finite number or null.`
      );
    }

    return value;
  };

  /**
   * Legacy fields do not include individual source phrases.
   * Therefore they are only accepted as a fallback if the number occurs
   * in OCR text and the relevant semantic phrase is present.
   */
  const legacyEvidencePatterns: Partial<
    Record<keyof LegacyLineFields, RegExp>
  > = {
    true_length_mm:
      /\b(true length|actual length|real length|line of length|line .* length)\b/i,

    front_view_length_mm:
      /\b(front view|front projection|front elevation|fv)\b/i,

    top_view_length_mm:
      /\b(top view|top projection|plan view|tv)\b/i,

    theta_hp_deg:
      /\b(theta|inclination|inclined|angle)\b/i,

    phi_vp_deg:
      /\b(phi|inclination|inclined|angle)\b/i,

    alpha_apparent_fv_deg:
      /\b(alpha|apparent angle|front view angle)\b/i,

    beta_apparent_tv_deg:
      /\b(beta|apparent angle|top view angle)\b/i,

    dep_projector_distance_mm:
      /\b(projector distance|distance between projectors)\b/i,

    p_above_hp_mm:
      /\b(point\s*p|p\b).{0,50}\b(above|below)\b.{0,20}\bhp\b/i,

    p_in_front_of_vp_mm:
      /\b(point\s*p|p\b).{0,50}\b(in front of|behind|in the front of)\b.{0,20}\bvp\b/i,

    q_above_hp_mm:
      /\b(point\s*q|q\b).{0,50}\b(above|below)\b.{0,20}\bhp\b/i,

    q_in_front_of_vp_mm:
      /\b(point\s*q|q\b).{0,50}\b(in front of|behind|in the front of)\b.{0,20}\bvp\b/i,
  };

  const numericLiteralAppears = (value: number): boolean => {
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    return new RegExp(
      `(^|[^\\d.])${escaped}(?!\\d)`
    ).test(ocrText.replace(/,/g, ''));
  };

  const legacyHasEvidence = (
    key: keyof LegacyLineFields,
    value: number
  ): boolean => {
    if (!numericLiteralAppears(value)) return false;

    const pattern = legacyEvidencePatterns[key];

    // No semantic evidence rule means this legacy field cannot be trusted.
    if (!pattern) return false;

    return pattern.test(ocrText);
  };

  const getLegacyFallback = (
    key: keyof LegacyLineFields
  ): number | null => {
    const value = checkLegacyNum(key);

    if (value === null) return null;

    if (!legacyHasEvidence(key, value)) {
      warnings.push(
        `Ignored legacy_line_fields.${String(key)} because its value could not be tied to matching OCR evidence.`
      );

      return null;
    }

    return value;
  };

  const reconcileNumeric = (
    field: keyof LegacyLineFields,
    normalizedValue: number | null,
    tolerance: number
  ): number | null => {
    const legacyValue = getLegacyFallback(field);

    if (normalizedValue !== null && legacyValue !== null) {
      if (Math.abs(normalizedValue - legacyValue) > tolerance) {
        const message =
          `Conflict: verified ${String(field)} (${normalizedValue}) ` +
          `disagrees with legacy value (${legacyValue}).`;

        domainChecks.push({
          code: 'LEGACY_VS_EXTRACTED_CONFLICT',
          severity: 'error',
          message,
          rule:
            'Verified canonical parameters and evidence-backed legacy fields must agree.',
          field_refs: [
            `solver_schema.${String(field)}`,
            'known_parameters',
          ],
        });

        warnings.push(message);
      }

      // A verified canonical parameter always takes precedence.
      return normalizedValue;
    }

    return normalizedValue ?? legacyValue;
  };

  const getLegacyBoolean = (
    key:
      | 'is_parallel_to_hp'
      | 'is_parallel_to_vp'
      | 'is_perpendicular_to_hp'
      | 'is_perpendicular_to_vp'
  ): boolean => {
    const raw = legacy[key];

    if (typeof raw !== 'boolean') return false;

    const semanticPatterns: Record<typeof key, RegExp> = {
      is_parallel_to_hp: /\b(parallel to hp|parallel to horizontal plane)\b/i,
      is_parallel_to_vp: /\b(parallel to vp|parallel to vertical plane)\b/i,
      is_perpendicular_to_hp: /\b(perpendicular to hp|perpendicular to horizontal plane)\b/i,
      is_perpendicular_to_vp: /\b(perpendicular to vp|perpendicular to vertical plane)\b/i,
    };

    if (!semanticPatterns[key].test(ocrText)) {
      warnings.push(
        `Ignored legacy boolean ${key} because the corresponding condition was not found in OCR text.`
      );

      return false;
    }

    return raw;
  };

  const solverSchema = {
    object_type: problemType,

    transcribed_question:
      extraction.question_text.value || ocrText,

    line_name:
      typeof legacy.line_name === 'string' &&
      legacy.line_name.trim()
        ? legacy.line_name.trim()
        : extraction.object_name.value,

    start_point:
      typeof legacy.start_point === 'string' &&
      legacy.start_point.trim()
        ? legacy.start_point.trim()
        : null,

    end_point:
      typeof legacy.end_point === 'string' &&
      legacy.end_point.trim()
        ? legacy.end_point.trim()
        : null,

    true_length_mm: reconcileNumeric(
      'true_length_mm',
      findCanonicalDim('true_length_mm'),
      0.05
    ),

    p_above_hp_mm: getLegacyFallback('p_above_hp_mm'),

    p_in_front_of_vp_mm: getLegacyFallback(
      'p_in_front_of_vp_mm'
    ),

    q_above_hp_mm: getLegacyFallback('q_above_hp_mm'),

    q_in_front_of_vp_mm: getLegacyFallback(
      'q_in_front_of_vp_mm'
    ),

    theta_hp_deg: reconcileNumeric(
      'theta_hp_deg',
      findCanonicalAngle('theta_hp_deg'),
      0.25
    ),

    phi_vp_deg: reconcileNumeric(
      'phi_vp_deg',
      findCanonicalAngle('phi_vp_deg'),
      0.25
    ),

    alpha_apparent_fv_deg: reconcileNumeric(
      'alpha_apparent_fv_deg',
      findCanonicalAngle('alpha_apparent_fv_deg'),
      0.25
    ),

    beta_apparent_tv_deg: reconcileNumeric(
      'beta_apparent_tv_deg',
      findCanonicalAngle('beta_apparent_tv_deg'),
      0.25
    ),

    front_view_length_mm: reconcileNumeric(
      'front_view_length_mm',
      findCanonicalDim('front_view_length_mm'),
      0.05
    ),

    top_view_length_mm: reconcileNumeric(
      'top_view_length_mm',
      findCanonicalDim('top_view_length_mm'),
      0.05
    ),

    dep_projector_distance_mm: reconcileNumeric(
      'dep_projector_distance_mm',
      findCanonicalDim('dep_projector_distance_mm'),
      0.05
    ),

    is_parallel_to_hp: getLegacyBoolean('is_parallel_to_hp'),
    is_parallel_to_vp: getLegacyBoolean('is_parallel_to_vp'),
    is_perpendicular_to_hp: getLegacyBoolean('is_perpendicular_to_hp'),
    is_perpendicular_to_vp: getLegacyBoolean('is_perpendicular_to_vp'),
  };

  /* ------------------------------------------------------------------------ */
  /* Engineering consistency checks                                            */
  /* ------------------------------------------------------------------------ */

  const engineeringResult = runEngineeringChecks(extraction);

  const extraChecks: EngineeringCheck[] = [
    ...domainChecks,
    ...engineeringResult.checks,
  ];

  const addErrorCheck = (
    code: string,
    message: string,
    rule: string,
    fieldRefs: string[]
  ): void => {
    if (extraChecks.some((check) => check.code === code)) {
      return;
    }

    extraChecks.push({
      code,
      severity: 'error',
      message,
      rule,
      field_refs: fieldRefs,
    });

    warnings.push(message);
  };

  if (
    solverSchema.is_parallel_to_hp &&
    solverSchema.is_perpendicular_to_hp
  ) {
    addErrorCheck(
      'HP_PARALLEL_PERPENDICULAR_CONFLICT',
      'Contradiction: object cannot be both parallel and perpendicular to HP.',
      'An object cannot simultaneously be parallel and perpendicular to HP.',
      [
        'solver_schema.is_parallel_to_hp',
        'solver_schema.is_perpendicular_to_hp',
      ]
    );
  }

  if (
    solverSchema.is_parallel_to_vp &&
    solverSchema.is_perpendicular_to_vp
  ) {
    addErrorCheck(
      'VP_PARALLEL_PERPENDICULAR_CONFLICT',
      'Contradiction: object cannot be both parallel and perpendicular to VP.',
      'An object cannot simultaneously be parallel and perpendicular to VP.',
      [
        'solver_schema.is_parallel_to_vp',
        'solver_schema.is_perpendicular_to_vp',
      ]
    );
  }

  if (
    solverSchema.true_length_mm !== null &&
    solverSchema.front_view_length_mm !== null &&
    solverSchema.front_view_length_mm >
      solverSchema.true_length_mm + 0.01
  ) {
    addErrorCheck(
      'FV_EXCEEDS_TL',
      `Front view length (${solverSchema.front_view_length_mm} mm) exceeds true length (${solverSchema.true_length_mm} mm).`,
      'An orthographic projection length cannot exceed the true 3D length.',
      [
        'solver_schema.front_view_length_mm',
        'solver_schema.true_length_mm',
      ]
    );
  }

  if (
    solverSchema.true_length_mm !== null &&
    solverSchema.top_view_length_mm !== null &&
    solverSchema.top_view_length_mm >
      solverSchema.true_length_mm + 0.01
  ) {
    addErrorCheck(
      'TV_EXCEEDS_TL',
      `Top view length (${solverSchema.top_view_length_mm} mm) exceeds true length (${solverSchema.true_length_mm} mm).`,
      'An orthographic projection length cannot exceed the true 3D length.',
      [
        'solver_schema.top_view_length_mm',
        'solver_schema.true_length_mm',
      ]
    );
  }

  if (
    solverSchema.theta_hp_deg !== null &&
    solverSchema.phi_vp_deg !== null &&
    solverSchema.theta_hp_deg + solverSchema.phi_vp_deg > 90.01 &&
    problemType === 'LINE'
  ) {
    addErrorCheck(
      'THETA_PLUS_PHI_OVER_90',
      `Contradiction: θ (${solverSchema.theta_hp_deg}°) + φ (${solverSchema.phi_vp_deg}°) exceeds 90°.`,
      'For a straight line in 3D space, the inclinations to HP and VP must satisfy θ + φ ≤ 90° under the standard convention.',
      [
        'solver_schema.theta_hp_deg',
        'solver_schema.phi_vp_deg',
      ]
    );
  }

  const allWarnings = Array.from(
    new Set([...warnings, ...engineeringResult.warnings])
  );

  const hasErrorChecks = extraChecks.some(
    (check) => check.severity === 'error'
  );

  const hasCriticalAmbiguity = ambiguities.some(
    (ambiguity) => ambiguity.severity === 'critical'
  );

  const hasAnyAmbiguity = ambiguities.length > 0;
  const schemaValid = schemaErrors.length === 0;

  let resultState: EngineeringResultState = 'VALID';

  if (!schemaValid) {
    resultState = 'ERROR';
  } else if (hasErrorChecks) {
    resultState = 'INCONSISTENT';
  } else if (problemType === 'SOLID' || problemType === 'UNKNOWN') {
    resultState = 'UNSUPPORTED';
  } else if (
    hasCriticalAmbiguity ||
    hasUnverifiedSourcePhrase ||
    (hasAnyAmbiguity && explicitGivens.length === 0)
  ) {
    resultState = 'AMBIGUOUS';
  } else if (
    problemType === 'LINE' &&
    solverSchema.true_length_mm === null &&
    solverSchema.front_view_length_mm === null &&
    solverSchema.top_view_length_mm === null
  ) {
    resultState = 'INSUFFICIENT_INPUT';
  }

  const readyForSolver =
    resultState === 'VALID' &&
    schemaValid &&
    !hasErrorChecks &&
    !hasCriticalAmbiguity;

  return {
    ok: true,
    provider: 'deepseek',
    model,
    latency_ms: latencyMs,
    result_state: resultState,
    problem_type: problemType,
    known_parameters: knownParameters,
    unknown_parameters: unknownParameters,
    ambiguities,

    parameter_classification: {
      explicit_givens: explicitGivens,
      requested_unknowns: unknownParameters,
      derived_quantities: [],
      assumptions: [],
      unresolved_information: Array.from(
        new Set(unresolvedInfo)
      ),
    },

    extraction,
    solver_schema: solverSchema,

    validation: {
      schema_valid: schemaValid,
      schema_errors: schemaErrors,
      engineering_checks: extraChecks,
      warnings: allWarnings,
      ready_for_solver: readyForSolver,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* DeepSeek extraction instructions                                            */
/* -------------------------------------------------------------------------- */

const SYSTEM_PROMPT = `
You are Capybara's engineering-drawing parameter extraction engine.

Return exactly one valid JSON object. Do not return Markdown or a solution.

SOURCE OF TRUTH
- The supplied OCR transcription is the only source of given values.
- Do not invent values, units, conditions, or missing point coordinates.
- Never silently change a value.
- Do not solve the engineering problem.
- Every explicit numeric parameter must include a source_phrase copied from
  the supplied OCR text.
- If a phrase is ambiguous or cannot be mapped safely, mark it ambiguous.

CRITICAL PARAMETER SEMANTICS

1. TRUE LENGTH
Use canonical name "true_length_mm" for the actual 3D length of the line.
Examples:
- "The true length is 90 mm." -> true_length_mm = 90, unit = "mm".
- "The actual length of line AB is 85 mm." -> true_length_mm = 85, unit = "mm".
- "A line CD of length 70 mm..." -> true_length_mm = 70 only when the wording
  identifies 70 mm as the actual length of the line, not a view length.

2. FRONT-VIEW LENGTH
Use "front_view_length_mm" only when the text identifies a measurement as
the front view, elevation, front projection, or FV length.
Example:
- "The front view of a 100 mm line measures 80 mm."
  -> true_length_mm = 100 mm
  -> front_view_length_mm = 80 mm

3. TOP-VIEW LENGTH
Use "top_view_length_mm" only when the text identifies a measurement as
the top view, plan, top projection, or TV length.
Example:
- "The top view of a 70 mm line CD measures 32 mm."
  -> true_length_mm = 70 mm
  -> top_view_length_mm = 32 mm

4. NEVER CONFUSE THE VALUES
In the preceding top-view example:
- 70 mm is the true length.
- 32 mm is the top-view length.
- Do not reverse them.
- Do not label both as true length.
- Do not label a view length as true length merely because it is near the
  phrase "line CD".

5. ANGLES
- "theta_hp_deg": true inclination of the line to HP.
- "phi_vp_deg": true inclination of the line to VP.
- "alpha_apparent_fv_deg": apparent angle of the front view, only when
  explicitly identified and the intended convention is clear.
- "beta_apparent_tv_deg": apparent angle of the top view, only when
  explicitly identified and the intended convention is clear.
- Do not confuse a true inclination with an apparent angle.
- Use unit "deg" for explicit degree values and "rad" for explicit radians.
- A bare number without an explicit or unambiguous angle unit must be marked
  ambiguous; do not invent a unit.

6. POINT DISTANCES
Preserve the point and reference plane.
- p_above_hp_mm: distance of point P above HP.
- p_in_front_of_vp_mm: distance of point P in front of VP.
- q_above_hp_mm: distance of point Q above HP.
- q_in_front_of_vp_mm: distance of point Q in front of VP.
- Preserve below HP and behind VP as directional conditions. Do not convert
  them into positive above/in-front conditions without representing the
  direction elsewhere in the supported schema.
- Do not assign a distance for P to Q or another point.

7. UNITS
- Lengths and distances: use the source's unit, such as mm, cm, m, or in.
- Angles: use deg or rad.
- Do not assume that a unit is mm merely because this is an engineering
  drawing question.
- Keep the original value and original unit. The server performs conversion.

8. UNKNOWN PARAMETERS
- List only quantities the question asks the solver to find.
- Do not list a given value as an unknown.
- Do not mark an intermediate or derived quantity as an explicit given.
- If the required task is unclear, say so in ambiguities.

9. CANONICAL NAMES
Use these names for known_parameters whenever applicable:
- true_length_mm
- front_view_length_mm
- top_view_length_mm
- theta_hp_deg
- phi_vp_deg
- alpha_apparent_fv_deg
- beta_apparent_tv_deg
- dep_projector_distance_mm
- p_above_hp_mm
- p_in_front_of_vp_mm
- q_above_hp_mm
- q_in_front_of_vp_mm

Each known_parameters entry must contain:
- name
- value
- unit
- source_phrase
- category: "length", "angle", "offset", or "other"
- reference_plane: "HP", "VP", "XY", "AIP", "AVP", or "UNKNOWN"
- angle_type: "true", "apparent", or "unknown"
- status: "extracted" or "ambiguous"

JSON STRUCTURE
{
  "problem_type": "POINT | LINE | PLANE | SOLID | UNKNOWN",
  "question_number": null,
  "question_text": null,
  "object_name": null,
  "required_task": null,
  "known_parameters": [],
  "unknown_parameters": [],
  "projection_conditions": [],
  "geometric_constraints": [],
  "ambiguities": [],
  "legacy_line_fields": {
    "line_name": null,
    "start_point": null,
    "end_point": null,
    "true_length_mm": null,
    "p_above_hp_mm": null,
    "p_in_front_of_vp_mm": null,
    "q_above_hp_mm": null,
    "q_in_front_of_vp_mm": null,
    "theta_hp_deg": null,
    "phi_vp_deg": null,
    "alpha_apparent_fv_deg": null,
    "beta_apparent_tv_deg": null,
    "front_view_length_mm": null,
    "top_view_length_mm": null,
    "dep_projector_distance_mm": null,
    "is_parallel_to_hp": null,
    "is_parallel_to_vp": null,
    "is_perpendicular_to_hp": null,
    "is_perpendicular_to_vp": null
  }
}

For any field not supported by the OCR text, use null, an empty array,
or an empty string only where appropriate to the field. Do not fabricate
a value to fill the schema.

Before returning, check that each number is assigned to the correct semantic
parameter and that every explicit given is traceable to its source phrase.
`;

/* -------------------------------------------------------------------------- */
/* API request                                                                 */
/* -------------------------------------------------------------------------- */

export async function extractEngineeringParametersWithDeepSeek(
  options: DeepSeekExtractOptions
): Promise<DeepSeekExtractionResult> {
  const ocrText =
    typeof options.ocrText === 'string'
      ? options.ocrText.trim()
      : '';

  if (!ocrText) {
    throw new DeepSeekError(
      'Please provide non-empty OCR text.',
      'INVALID_INPUT',
      400
    );
  }

  if (ocrText.length > 20000) {
    throw new DeepSeekError(
      'OCR text exceeds maximum length of 20,000 characters.',
      'INVALID_INPUT',
      400
    );
  }

  const apiKey = getDeepSeekApiKey();

  if (!apiKey || apiKey.length <= 10 || apiKey.includes('YOUR_')) {
    throw new DeepSeekError(
      'DeepSeek API key is not configured on the server. Set DEEPSEEK_API_KEY in the environment secrets.',
      'PROVIDER_UNCONFIGURED',
      503
    );
  }

  const model = resolveDeepSeekModel(options.model);

  const timeoutMs = Math.min(
    Math.max(options.timeoutMs ?? 30000, 3000),
    90000
  );

  const fetchFn = options.fetchImpl || fetch;
  const controller = new AbortController();

  const timeoutTimer = setTimeout(
    () => controller.abort(),
    timeoutMs
  );

  const onExternalAbort = (): void => controller.abort();

  if (options.signal?.aborted) {
    controller.abort();
  } else {
    options.signal?.addEventListener(
      'abort',
      onExternalAbort,
      { once: true }
    );
  }

  const start = Date.now();

  try {
    const response = await fetchFn(DEEPSEEK_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'system',
            content: SYSTEM_PROMPT,
          },
          {
            role: 'user',
            content:
              'Extract all engineering-drawing parameters from this OCR text. ' +
              'Return strict JSON only. Preserve exact source phrases.\n\n' +
              ocrText,
          },
        ],
        response_format: {
          type: 'json_object',
        },
        temperature: 0,
        max_tokens: 4096,
      }),
      signal: controller.signal,
    });

    if (response.status === 429) {
      throw new DeepSeekError(
        'DeepSeek API rate limit exceeded. Please wait briefly and retry.',
        'RATE_LIMIT',
        429
      );
    }

    if (!response.ok) {
      throw new DeepSeekError(
        `DeepSeek API returned HTTP ${response.status}.`,
        'UPSTREAM_ERROR',
        502
      );
    }

    let body: any;

    try {
      body = await response.json();
    } catch {
      throw new DeepSeekError(
        'DeepSeek API returned a non-JSON response envelope.',
        'MALFORMED_RESPONSE',
        502
      );
    }

    const content = body?.choices?.[0]?.message?.content;

    if (typeof content !== 'string' || !content.trim()) {
      throw new DeepSeekError(
        'DeepSeek returned an empty JSON response.',
        'MALFORMED_RESPONSE',
        502
      );
    }

    let parsedJson: unknown;

    try {
      parsedJson = JSON.parse(content.trim());
    } catch {
      throw new DeepSeekError(
        'DeepSeek returned malformed JSON content that could not be parsed.',
        'MALFORMED_RESPONSE',
        502
      );
    }

    return buildAndValidateDeepSeekResult(
      parsedJson,
      ocrText,
      model,
      Date.now() - start
    );
  } catch (error: unknown) {
    if (error instanceof DeepSeekError) {
      throw error;
    }

    if (
      error instanceof Error &&
      error.name === 'AbortError'
    ) {
      throw new DeepSeekError(
        'DeepSeek API request timed out or was cancelled.',
        'TIMEOUT',
        504
      );
    }

    const message =
      error instanceof Error
        ? error.message.slice(0, 300)
        : 'Failed to reach DeepSeek API.';

    throw new DeepSeekError(
      message,
      'UPSTREAM_ERROR',
      502
    );
  } finally {
    clearTimeout(timeoutTimer);

    options.signal?.removeEventListener(
      'abort',
      onExternalAbort
    );
  }
}