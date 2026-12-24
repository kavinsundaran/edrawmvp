/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  BATCH_OCR_SCHEMA_VERSION,
  type BatchCounts,
  type BatchExtractionPayload,
  type BatchOcrRecord,
  type BatchReviewThresholds,
  type BatchValidationStatus,
  type CanonicalUnit,
  type EngineeringCheck,
  type FieldDisagreement,
  type FieldExtractionStatus,
  type ObservationOrigin,
} from '../../types/batchOcr.ts';

const VALID_UNITS = new Set<CanonicalUnit>(['mm', 'cm', 'm', 'in', 'deg', 'rad', 'unknown']);
const VALID_FIELD_STATUSES = new Set<FieldExtractionStatus>([
  'extracted',
  'not_extracted',
  'missing',
  'unreadable',
  'ambiguous',
  'not_applicable',
  'user_confirmed',
]);
const VALID_ORIGINS = new Set<ObservationOrigin>([
  'visual_observation',
  'inferred_notation',
  'engineering_rule',
  'user_confirmed',
]);
const VALID_PROCESSING_STATUSES = new Set([
  'queued',
  'processing',
  'completed',
  'failed',
  'cancelled',
]);
const VALID_VALIDATION_STATUSES = new Set<BatchValidationStatus>([
  'queued',
  'processing',
  'validated',
  'needs_review',
  'failed',
]);
const VALID_REVIEW_STATUSES = new Set(['pending', 'confirmed', 'corrected', 'rejected']);
const VALID_OBJECT_TYPES = new Set(['LINE', 'PLANE', 'POINT', 'SOLID', 'UNKNOWN']);

export function createEmptyExtractionPayload(): BatchExtractionPayload {
  return {
    question_number: {
      value: null,
      raw_text: null,
      evidence_regions: [],
      status: 'not_extracted',
      origin: 'visual_observation',
    },
    question_text: {
      value: null,
      raw_text: null,
      evidence_regions: [],
      status: 'not_extracted',
      origin: 'visual_observation',
    },
    object_type: 'UNKNOWN',
    object_name: {
      value: null,
      raw_text: null,
      evidence_regions: [],
      status: 'not_extracted',
      origin: 'visual_observation',
    },
    dimensions: [],
    angles: [],
    symbols: [],
    projection_information: [],
    geometric_constraints: [],
    required_task: {
      value: null,
      raw_text: null,
      evidence_regions: [],
      status: 'not_extracted',
      origin: 'visual_observation',
    },
    missing_information: [],
  };
}

export function normalizeUnit(raw: string | null | undefined): CanonicalUnit {
  if (!raw) return 'unknown';
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === 'mm' || cleaned.includes('millimet')) return 'mm';
  if (cleaned === 'cm' || cleaned.includes('centimet')) return 'cm';
  if (cleaned === 'm' || cleaned === 'meter' || cleaned === 'metre' || cleaned === 'meters') return 'm';
  if (cleaned === 'in' || cleaned === 'inch' || cleaned === 'inches' || cleaned === '"') return 'in';
  if (cleaned === 'deg' || cleaned === '°' || cleaned.includes('degree')) return 'deg';
  if (cleaned === 'rad' || cleaned.includes('radian')) return 'rad';
  return 'unknown';
}

export function formatQuestionId(indexOneBased: number): string {
  return `Q${String(Math.max(1, Math.floor(indexOneBased))).padStart(4, '0')}`;
}

export function validateBatchRecordSchema(
  record: BatchOcrRecord
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (record.schema_version !== BATCH_OCR_SCHEMA_VERSION) {
    errors.push(`Unsupported schema_version: ${String(record.schema_version)}`);
  }
  if (!/^Q\d{4,}$/.test(record.question_id || '')) {
    errors.push(`Invalid question_id format: ${String(record.question_id)}`);
  }
  if (!record.batch_id || typeof record.batch_id !== 'string') {
    errors.push('Missing batch_id');
  }
  if (!record.source?.filename) {
    errors.push('Missing source.filename');
  }
  if (!record.source?.image_hash) {
    errors.push('Missing source.image_hash');
  }
  if (record.source?.is_duplicate && !record.source.duplicate_of_question_id) {
    errors.push('source.is_duplicate is true without duplicate_of_question_id');
  }
  if (!VALID_OBJECT_TYPES.has(record.extraction?.object_type)) {
    errors.push(`Invalid object_type: ${String(record.extraction?.object_type)}`);
  }
  if (!VALID_PROCESSING_STATUSES.has(record.processing?.status)) {
    errors.push(`Invalid processing.status: ${String(record.processing?.status)}`);
  }
  if (!VALID_VALIDATION_STATUSES.has(record.validation?.overall_status)) {
    errors.push(`Invalid validation.overall_status: ${String(record.validation?.overall_status)}`);
  }
  if (!VALID_REVIEW_STATUSES.has(record.review?.review_status)) {
    errors.push(`Invalid review.review_status: ${String(record.review?.review_status)}`);
  }

  for (const fieldName of ['question_number', 'question_text', 'object_name', 'required_task'] as const) {
    const field = record.extraction?.[fieldName];
    if (!field) {
      errors.push(`Missing extraction.${fieldName}`);
      continue;
    }
    if (!VALID_FIELD_STATUSES.has(field.status)) {
      errors.push(`Invalid status on extraction.${fieldName}: ${String(field.status)}`);
    }
    if (!VALID_ORIGINS.has(field.origin)) {
      errors.push(`Invalid origin on extraction.${fieldName}: ${String(field.origin)}`);
    }
  }

  for (const dim of record.extraction?.dimensions || []) {
    if (!dim.id || !dim.label) {
      errors.push('Dimension item missing id or label');
    }
    if (dim.value !== null && (typeof dim.value !== 'number' || !Number.isFinite(dim.value))) {
      errors.push(`Dimension "${dim.label}" has non-numeric value`);
    }
    if (!VALID_UNITS.has(dim.unit)) {
      errors.push(`Dimension "${dim.label}" has invalid unit: ${String(dim.unit)}`);
    }
    if (!VALID_FIELD_STATUSES.has(dim.status)) {
      errors.push(`Dimension "${dim.label}" has invalid status`);
    }
  }

  for (const ang of record.extraction?.angles || []) {
    if (!ang.id || !ang.label) {
      errors.push('Angle item missing id or label');
    }
    if (
      ang.value_deg !== null &&
      (typeof ang.value_deg !== 'number' || !Number.isFinite(ang.value_deg))
    ) {
      errors.push(`Angle "${ang.label}" has non-numeric value_deg`);
    }
    if (!VALID_FIELD_STATUSES.has(ang.status)) {
      errors.push(`Angle "${ang.label}" has invalid status`);
    }
  }

  if (record.review?.corrected_by_user && !record.review.original_model_snapshot) {
    errors.push('corrected_by_user is true without preserved original_model_snapshot');
  }

  return { valid: errors.length === 0, errors };
}

export function validateBatchIdUniqueness(records: BatchOcrRecord[]): {
  valid: boolean;
  duplicateIds: string[];
} {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const r of records) {
    if (seen.has(r.question_id)) {
      duplicates.add(r.question_id);
    }
    seen.add(r.question_id);
  }
  return { valid: duplicates.size === 0, duplicateIds: Array.from(duplicates) };
}

/**
 * Deterministic engineering-drawing validation engine.
 * Detects contradictions and missing data WITHOUT silently rewriting observations.
 */
export function runEngineeringChecks(extraction: BatchExtractionPayload): {
  checks: EngineeringCheck[];
  warnings: string[];
} {
  const checks: EngineeringCheck[] = [];
  const warnings: string[] = [];

  const qText = (extraction.question_text.value || '').trim();
  const qLower = qText.toLowerCase();

  // 1. Question text legibility check
  if (!qText || qText.length < 10) {
    checks.push({
      code: 'MISSING_QUESTION_TEXT',
      severity: 'error',
      message: 'Problem statement text is missing or too short to verify.',
      rule: 'A readable problem statement is required for reliable extraction.',
      field_refs: ['extraction.question_text'],
    });
  } else {
    checks.push({
      code: 'QUESTION_TEXT_PRESENT',
      severity: 'pass',
      message: 'Problem statement extracted.',
      rule: 'Non-empty question text.',
      field_refs: ['extraction.question_text'],
    });
  }

  // 2. Unit consistency check across dimensions
  const linearUnits = new Set(
    extraction.dimensions
      .filter((d) => d.value !== null && d.unit !== 'unknown')
      .map((d) => d.unit)
  );
  if (linearUnits.size > 1) {
    const msg = `Mixed dimension units detected (${Array.from(linearUnits).join(', ')}). Confirm unit conversion before solving.`;
    checks.push({
      code: 'MIXED_UNITS',
      severity: 'warning',
      message: msg,
      rule: 'Dimensions in a single problem typically share one unit.',
      field_refs: ['extraction.dimensions'],
    });
    warnings.push(msg);
  }

  const missingUnitDims = extraction.dimensions.filter(
    (d) => d.value !== null && d.unit === 'unknown'
  );
  if (missingUnitDims.length > 0) {
    const msg = `${missingUnitDims.length} numeric dimension(s) have unspecified unit (${missingUnitDims
      .map((d) => d.label)
      .join(', ')}).`;
    checks.push({
      code: 'MISSING_UNITS',
      severity: 'warning',
      message: msg,
      rule: 'Do not assume mm without visual confirmation.',
      field_refs: missingUnitDims.map((d) => `dimensions.${d.id}`),
    });
    warnings.push(msg);
  }

  // 3. Negative or non-positive lengths check
  for (const dim of extraction.dimensions) {
    if (dim.value !== null) {
      const isSignedOffset = /above|below|front|behind|offset|coord|x=|y=|z=/i.test(dim.label);
      if (!isSignedOffset && dim.value < 0) {
        const msg = `Dimension "${dim.label}" has negative value (${dim.value}).`;
        checks.push({
          code: 'NEGATIVE_LENGTH',
          severity: 'error',
          message: msg,
          rule: 'Physical lengths, sides, and diameters cannot be negative.',
          field_refs: [`dimensions.${dim.id}`],
        });
        warnings.push(msg);
      }
      if (dim.status === 'ambiguous' || dim.status === 'unreadable') {
        const msg = `Dimension "${dim.label}" marked ${dim.status}.`;
        checks.push({
          code: 'UNCERTAIN_DIMENSION',
          severity: 'warning',
          message: msg,
          rule: 'Ambiguous or unreadable values require human verification.',
          field_refs: [`dimensions.${dim.id}`],
        });
        warnings.push(msg);
      }
    }
  }

  // 4. Angle range checks
  for (const ang of extraction.angles) {
    if (ang.value_deg !== null) {
      if (ang.value_deg < 0 || ang.value_deg > 180) {
        const msg = `Angle "${ang.label}" (${ang.value_deg}°) is outside standard 0°–180° range.`;
        checks.push({
          code: 'ANGLE_OUT_OF_RANGE',
          severity: 'error',
          message: msg,
          rule: 'Reference-plane inclinations should lie within [0°, 180°].',
          field_refs: [`angles.${ang.id}`],
        });
        warnings.push(msg);
      } else if (
        extraction.object_type === 'LINE' &&
        ang.angle_type === 'true' &&
        ang.value_deg > 90
      ) {
        const msg = `True inclination "${ang.label}" (${ang.value_deg}°) exceeds 90°; confirm acute vs obtuse notation.`;
        checks.push({
          code: 'LINE_TRUE_ANGLE_OVER_90',
          severity: 'warning',
          message: msg,
          rule: 'Standard BIS true inclination angles θ and φ are measured as acute angles (0°–90°).',
          field_refs: [`angles.${ang.id}`],
        });
        warnings.push(msg);
      }
    }
    if (ang.status === 'ambiguous' || ang.status === 'unreadable') {
      const msg = `Angle "${ang.label}" marked ${ang.status}.`;
      checks.push({
        code: 'UNCERTAIN_ANGLE',
        severity: 'warning',
        message: msg,
        rule: 'Ambiguous angle readings require review.',
        field_refs: [`angles.${ang.id}`],
      });
      warnings.push(msg);
    }
  }

  // 5. Straight line specific geometric consistency checks
  if (extraction.object_type === 'LINE') {
    const findDimVal = (re: RegExp) =>
      extraction.dimensions.find((d) => re.test(d.label) && d.value !== null)?.value ?? null;

    const tl = findDimVal(/true\s*length|\btl\b|^length$/i);
    const fv = findDimVal(/front\s*view|elevation|\bel\b/i);
    const tv = findDimVal(/top\s*view|plan|\bpl\b/i);
    const dep = findDimVal(/dep|projector/i);

    if (tl !== null && fv !== null && fv > tl + 0.01) {
      const msg = `Contradiction: Front view length (${fv}) exceeds true length (${tl}).`;
      checks.push({
        code: 'FV_EXCEEDS_TL',
        severity: 'error',
        message: msg,
        rule: 'Orthographic projection length cannot exceed true 3D length.',
        field_refs: ['extraction.dimensions'],
      });
      warnings.push(msg);
    }
    if (tl !== null && tv !== null && tv > tl + 0.01) {
      const msg = `Contradiction: Top view length (${tv}) exceeds true length (${tl}).`;
      checks.push({
        code: 'TV_EXCEEDS_TL',
        severity: 'error',
        message: msg,
        rule: 'Orthographic projection length cannot exceed true 3D length.',
        field_refs: ['extraction.dimensions'],
      });
      warnings.push(msg);
    }
    if (tl !== null && dep !== null && dep > tl + 0.01) {
      const msg = `Contradiction: Distance between end projectors (${dep}) exceeds true length (${tl}).`;
      checks.push({
        code: 'DEP_EXCEEDS_TL',
        severity: 'error',
        message: msg,
        rule: 'DEP cannot exceed true 3D line length.',
        field_refs: ['extraction.dimensions'],
      });
      warnings.push(msg);
    }

    const theta =
      extraction.angles.find(
        (a) => a.reference_plane === 'HP' && a.angle_type === 'true' && a.value_deg !== null
      )?.value_deg ?? null;
    const phi =
      extraction.angles.find(
        (a) => a.reference_plane === 'VP' && a.angle_type === 'true' && a.value_deg !== null
      )?.value_deg ?? null;

    if (theta !== null && phi !== null && theta + phi > 90.01) {
      const msg = `Contradiction: Sum of true inclinations θ (${theta}°) + φ (${phi}°) = ${
        theta + phi
      }° > 90°.`;
      checks.push({
        code: 'THETA_PLUS_PHI_OVER_90',
        severity: 'error',
        message: msg,
        rule: 'For a straight line in 3D Euclidean space, sin²θ + sin²φ ≤ 1 ⇒ θ + φ ≤ 90°.',
        field_refs: ['extraction.angles'],
      });
      warnings.push(msg);
    }

    if (theta !== null && theta > 0 && /parallel\s+to\s+(?:the\s+)?hp\b/.test(qLower)) {
      const msg = `Statement vs angle conflict: Text says "parallel to HP" while θ=${theta}° (> 0°).`;
      checks.push({
        code: 'PARALLEL_HP_CONFLICT',
        severity: 'error',
        message: msg,
        rule: 'A line parallel to HP must have θ = 0°.',
        field_refs: ['extraction.question_text', 'extraction.angles'],
      });
      warnings.push(msg);
    }
    if (phi !== null && phi > 0 && /parallel\s+to\s+(?:the\s+)?vp\b/.test(qLower)) {
      const msg = `Statement vs angle conflict: Text says "parallel to VP" while φ=${phi}° (> 0°).`;
      checks.push({
        code: 'PARALLEL_VP_CONFLICT',
        severity: 'error',
        message: msg,
        rule: 'A line parallel to VP must have φ = 0°.',
        field_refs: ['extraction.question_text', 'extraction.angles'],
      });
      warnings.push(msg);
    }

    if (extraction.dimensions.length === 0) {
      checks.push({
        code: 'NO_DIMENSIONS_FOUND',
        severity: 'warning',
        message: 'No numeric dimensions extracted for straight line problem.',
        rule: 'Line problems usually specify at least true length or view lengths.',
        field_refs: ['extraction.dimensions'],
      });
      warnings.push('No numeric dimensions extracted for straight line problem.');
    }
  }

  // 6. Plane / lamina specific checks
  if (extraction.object_type === 'PLANE') {
    if (extraction.dimensions.length === 0) {
      checks.push({
        code: 'PLANE_NO_DIMENSIONS',
        severity: 'warning',
        message: 'No dimensions (side length, length/breadth, diameter, radius) extracted for lamina.',
        rule: 'Plane lamina problems normally specify true shape dimensions.',
        field_refs: ['extraction.dimensions'],
      });
      warnings.push('No dimensions extracted for plane lamina.');
    }
  }

  // 7. Missing information check
  if (extraction.missing_information.length > 0) {
    checks.push({
      code: 'MISSING_INFORMATION_LISTED',
      severity: 'warning',
      message: `Missing or ambiguous info noted: ${extraction.missing_information.join('; ')}`,
      rule: 'Unresolved missing parameters prevent automatic validation.',
      field_refs: ['extraction.missing_information'],
    });
  }

  // 8. Check inferred symbols not yet user-confirmed
  const ambiguousSymbols = extraction.symbols.filter(
    (s) => s.status === 'ambiguous' || s.status === 'unreadable'
  );
  if (ambiguousSymbols.length > 0) {
    const msg = `Ambiguous/unreadable symbol(s): ${ambiguousSymbols
      .map((s) => s.raw_symbol)
      .join(', ')}`;
    checks.push({
      code: 'AMBIGUOUS_SYMBOLS',
      severity: 'warning',
      message: msg,
      rule: 'Do not silently convert ambiguous symbols into preferred interpretations.',
      field_refs: ['extraction.symbols'],
    });
    warnings.push(msg);
  }

  return { checks, warnings };
}

/**
 * Computes field-level disagreements between primary and secondary extractions
 * without overwriting either prediction.
 */
export function compareExtractions(
  primaryProvider: BatchOcrRecord['processing']['provider'],
  primary: BatchExtractionPayload,
  secondaryProvider: BatchOcrRecord['processing']['provider'],
  secondary: BatchExtractionPayload
): FieldDisagreement[] {
  if (!primaryProvider || !secondaryProvider) return [];
  const disagreements: FieldDisagreement[] = [];

  if (
    primary.object_type !== 'UNKNOWN' &&
    secondary.object_type !== 'UNKNOWN' &&
    primary.object_type !== secondary.object_type
  ) {
    disagreements.push({
      field_path: 'extraction.object_type',
      primary_provider: primaryProvider,
      primary_value: primary.object_type,
      secondary_provider: secondaryProvider,
      secondary_value: secondary.object_type,
      resolved: false,
      resolution_note: null,
    });
  }

  const pNums = Array.from(
    new Set(primary.dimensions.map((d) => d.value).filter((v): v is number => v !== null))
  ).sort((a, b) => a - b);
  const sNums = Array.from(
    new Set(secondary.dimensions.map((d) => d.value).filter((v): v is number => v !== null))
  ).sort((a, b) => a - b);

  if (pNums.join(',') !== sNums.join(',')) {
    disagreements.push({
      field_path: 'extraction.dimensions',
      primary_provider: primaryProvider,
      primary_value: pNums.length ? pNums.join(', ') : '(none)',
      secondary_provider: secondaryProvider,
      secondary_value: sNums.length ? sNums.join(', ') : '(none)',
      resolved: false,
      resolution_note: null,
    });
  }

  const pAngs = Array.from(
    new Set(primary.angles.map((a) => a.value_deg).filter((v): v is number => v !== null))
  ).sort((a, b) => a - b);
  const sAngs = Array.from(
    new Set(secondary.angles.map((a) => a.value_deg).filter((v): v is number => v !== null))
  ).sort((a, b) => a - b);

  if (pAngs.join(',') !== sAngs.join(',')) {
    disagreements.push({
      field_path: 'extraction.angles',
      primary_provider: primaryProvider,
      primary_value: pAngs.length ? pAngs.map((a) => `${a}°`).join(', ') : '(none)',
      secondary_provider: secondaryProvider,
      secondary_value: sAngs.length ? sAngs.map((a) => `${a}°`).join(', ') : '(none)',
      resolved: false,
      resolution_note: null,
    });
  }

  // Compare normalized alphanumeric text overlap for question statement
  const norm = (s: string | null) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const pText = norm(primary.question_text.value);
  const sText = norm(secondary.question_text.value);
  if (pText && sText) {
    const similarity = computeDiceSimilarity(pText, sText);
    if (similarity < 0.72) {
      disagreements.push({
        field_path: 'extraction.question_text',
        primary_provider: primaryProvider,
        primary_value: (primary.question_text.value || '').slice(0, 140),
        secondary_provider: secondaryProvider,
        secondary_value: (secondary.question_text.value || '').slice(0, 140),
        resolved: false,
        resolution_note: `Text bigram similarity ${(similarity * 100).toFixed(1)}% (< 72% threshold)`,
      });
    }
  }

  return disagreements;
}

function computeDiceSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
  }
  let matches = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) || 0;
    if (count > 0) {
      matches++;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * matches) / (a.length - 1 + (b.length - 1));
}

export function determineValidationStatus(
  record: BatchOcrRecord,
  thresholds: BatchReviewThresholds
): { overall_status: BatchValidationStatus; review_required: boolean } {
  if (record.processing.status === 'queued') {
    return { overall_status: 'queued', review_required: true };
  }
  if (record.processing.status === 'processing') {
    return { overall_status: 'processing', review_required: true };
  }
  if (record.processing.status === 'failed' || record.processing.status === 'cancelled') {
    return { overall_status: 'failed', review_required: true };
  }

  // If user explicitly rejected, route to needs_review
  if (record.review.review_status === 'rejected') {
    return { overall_status: 'needs_review', review_required: true };
  }

  // If user explicitly confirmed/corrected and schema is valid with no hard errors
  const hasSchemaErrors = !record.validation.schema_valid;
  const hasEngErrors = record.validation.engineering_checks.some((c) => c.severity === 'error');
  const hasEngWarnings = record.validation.engineering_checks.some((c) => c.severity === 'warning');
  const hasUnresolvedDisagreements = record.validation.field_disagreements.some((d) => !d.resolved);
  const hasMissingDims =
    record.extraction.dimensions.length === 0 &&
    (record.extraction.object_type === 'LINE' || record.extraction.object_type === 'PLANE');
  const hasMissingUnits = record.extraction.dimensions.some(
    (d) => d.value !== null && d.unit === 'unknown'
  );
  const hasInferredSymbols = record.extraction.symbols.some(
    (s) => s.origin === 'inferred_notation' && s.status !== 'user_confirmed'
  );
  const hasAmbiguousFields =
    record.extraction.question_text.status === 'ambiguous' ||
    record.extraction.question_text.status === 'unreadable' ||
    record.extraction.missing_information.length > 0;

  if (record.review.review_status === 'confirmed' && !hasSchemaErrors) {
    return { overall_status: 'validated', review_required: false };
  }

  if (hasSchemaErrors || hasEngErrors || hasAmbiguousFields) {
    return { overall_status: 'needs_review', review_required: true };
  }
  if (thresholds.require_review_on_disagreement && hasUnresolvedDisagreements) {
    return { overall_status: 'needs_review', review_required: true };
  }
  if (thresholds.require_review_on_missing_dimensions && hasMissingDims) {
    return { overall_status: 'needs_review', review_required: true };
  }
  if (thresholds.require_review_on_missing_units && hasMissingUnits) {
    return { overall_status: 'needs_review', review_required: true };
  }
  if (thresholds.require_review_on_inferred_symbols && hasInferredSymbols) {
    return { overall_status: 'needs_review', review_required: true };
  }
  if (thresholds.require_review_on_any_warning && hasEngWarnings) {
    return { overall_status: 'needs_review', review_required: true };
  }

  return { overall_status: 'validated', review_required: false };
}

export function shouldTriggerSelectiveVerification(record: BatchOcrRecord): {
  needed: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  if (!record.extraction.question_text.value || record.extraction.question_text.value.length < 15) {
    reasons.push('Short or missing question text');
  }
  if (record.extraction.object_type === 'UNKNOWN') {
    reasons.push('Unclassified engineering object type');
  }
  if (
    (record.extraction.object_type === 'LINE' || record.extraction.object_type === 'PLANE') &&
    record.extraction.dimensions.length === 0
  ) {
    reasons.push('Missing numeric dimensions for geometric problem');
  }
  if (record.validation.engineering_checks.some((c) => c.severity === 'error')) {
    reasons.push('Engineering constraint contradiction detected');
  }
  if (record.extraction.missing_information.length > 0) {
    reasons.push('Primary extraction noted missing/ambiguous info');
  }
  if (
    record.extraction.dimensions.some((d) => d.status === 'ambiguous' || d.status === 'unreadable') ||
    record.extraction.angles.some((a) => a.status === 'ambiguous' || a.status === 'unreadable')
  ) {
    reasons.push('Uncertain dimension or angle reading');
  }
  return { needed: reasons.length > 0, reasons };
}

/**
 * Re-validates a record in place (returns new object) preserving original predictions.
 */
export function revalidateRecord(
  record: BatchOcrRecord,
  thresholds: BatchReviewThresholds
): BatchOcrRecord {
  const { checks, warnings } = runEngineeringChecks(record.extraction);
  const schemaCheck = validateBatchRecordSchema(record);
  const updated: BatchOcrRecord = {
    ...record,
    validation: {
      ...record.validation,
      schema_valid: schemaCheck.valid,
      schema_errors: schemaCheck.errors,
      engineering_checks: checks,
      warnings: Array.from(new Set([...warnings])),
    },
  };
  const routed = determineValidationStatus(updated, thresholds);
  return {
    ...updated,
    validation: {
      ...updated.validation,
      overall_status: routed.overall_status,
    },
    review: {
      ...updated.review,
      required: routed.review_required,
    },
  };
}

/**
 * Computes canonical batch counts and verifies the invariant:
 * total === queued + processing + validated + needs_review + failed
 */
export function computeBatchCounts(records: BatchOcrRecord[]): BatchCounts {
  let queued = 0;
  let processing = 0;
  let validated = 0;
  let needs_review = 0;
  let failed = 0;

  for (const r of records) {
    switch (r.validation.overall_status) {
      case 'queued':
        queued++;
        break;
      case 'processing':
        processing++;
        break;
      case 'validated':
        validated++;
        break;
      case 'needs_review':
        needs_review++;
        break;
      case 'failed':
        failed++;
        break;
    }
  }

  const total = records.length;
  const invariant_ok = total === queued + processing + validated + needs_review + failed;
  return { total, queued, processing, validated, needs_review, failed, invariant_ok };
}
