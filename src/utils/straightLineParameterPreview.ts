/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ComputedLine } from '../types/lines.ts';
import type {
  ConstraintSourceMeta,
  NormalizedConstraintModel,
} from '../types/masterLines.ts';

export interface ParameterPreviewRow {
  key: string;
  label: string;
  value: string;
  unit?: string;
  source?: string;
  status: 'Given' | 'Derived' | 'Verified' | 'Not determined' | 'None';
  note?: string;
  isDetermined: boolean;
}

export interface OcrCandidateGroup {
  key: string;
  label: string;
  unit?: string;
  candidates: string[];
}

export interface LineParameterPreview {
  given: ParameterPreviewRow[];
  calculated: ParameterPreviewRow[];
  ocrCandidates: OcrCandidateGroup[];
  canApply: boolean;
  blockReason: string | null;
}

const FIELD_LABELS: Record<string, { label: string; unit?: string }> = {
  line_name: { label: 'Line Name' },
  true_length_mm: { label: 'True Length (TL)', unit: 'mm' },
  front_view_length_mm: { label: 'Front View Length (EL)', unit: 'mm' },
  top_view_length_mm: { label: 'Top View Length (PL)', unit: 'mm' },
  dep_projector_distance_mm: { label: 'End Projector Dist. (DEP)', unit: 'mm' },
  inclination_hp_deg: { label: 'Inclination to HP (θ)', unit: '°' },
  inclination_vp_deg: { label: 'Inclination to VP (φ)', unit: '°' },
  front_view_angle_deg: { label: 'Apparent FV Angle (α)', unit: '°' },
  top_view_angle_deg: { label: 'Apparent TV Angle (β)', unit: '°' },
  parallel_to: { label: 'Parallel To' },
  perpendicular_to: { label: 'Perpendicular To' },
  'endpoint_A.z': { label: 'End A vs HP (z)', unit: 'mm' },
  'endpoint_A.y': { label: 'End A vs VP (y)', unit: 'mm' },
  'endpoint_B.z': { label: 'End B vs HP (z)', unit: 'mm' },
  'endpoint_B.y': { label: 'End B vs VP (y)', unit: 'mm' },
  quadrant_A: { label: 'End A Quadrant' },
  quadrant_B: { label: 'End B Quadrant' },
  'known_traces.ht': { label: 'Horizontal Trace (HT)' },
  'known_traces.vt': { label: 'Vertical Trace (VT)' },
};

const GIVEN_ORDER = [
  'line_name',
  'true_length_mm',
  'inclination_hp_deg',
  'inclination_vp_deg',
  'front_view_length_mm',
  'top_view_length_mm',
  'front_view_angle_deg',
  'top_view_angle_deg',
  'dep_projector_distance_mm',
  'parallel_to',
  'perpendicular_to',
  'endpoint_A.z',
  'endpoint_A.y',
  'quadrant_A',
  'endpoint_B.z',
  'endpoint_B.y',
  'quadrant_B',
  'known_traces.ht',
  'known_traces.vt',
];

function formatNumber(val: number): string {
  if (!Number.isFinite(val)) return 'Not determined';
  const rounded = Math.round(val * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, '');
}

function formatMetaValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return 'Not determined';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'Not determined';
    if (key === 'endpoint_A.z' || key === 'endpoint_B.z') {
      if (Math.abs(value) < 1e-6) return '0 (on HP)';
      return `${formatNumber(Math.abs(value))} (${value > 0 ? 'above HP' : 'below HP'})`;
    }
    if (key === 'endpoint_A.y' || key === 'endpoint_B.y') {
      if (Math.abs(value) < 1e-6) return '0 (on VP)';
      return `${formatNumber(Math.abs(value))} (${value > 0 ? 'in front of VP' : 'behind VP'})`;
    }
    return formatNumber(value);
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function normalizeUnit(unit?: string): string | undefined {
  if (!unit) return undefined;
  const trimmed = unit.trim();
  if (trimmed === 'deg' || trimmed === 'degrees' || trimmed === 'degree') return '°';
  return trimmed;
}

function isExplicitGiven(key: string, meta: ConstraintSourceMeta | undefined): meta is ConstraintSourceMeta {
  if (!meta) return false;
  if (key.startsWith('derived:') || key.startsWith('conflict_')) return false;
  return meta.explicit === true && meta.source !== 'DERIVED' && meta.source !== 'DEFAULT';
}

function formatSourceLabel(source: ConstraintSourceMeta['source']): string {
  switch (source) {
    case 'OCR':
      return 'OCR';
    case 'CLIPBOARD':
      return 'Text';
    case 'MANUAL':
      return 'Manual';
    case 'SAMPLE':
      return 'Sample';
    case 'TEST_SUITE':
      return 'Test';
    case 'DERIVED':
      return 'Derived';
    default:
      return 'Default';
  }
}

function formatEndpointHp(ep: ComputedLine['input']['endA'] | undefined): string {
  if (!ep) return 'Not determined';
  if (ep.hpRelation === 'ON' || Math.abs(ep.distanceHp) < 1e-6) return '0 (on HP)';
  const rel = ep.hpRelation === 'BELOW' ? 'below HP' : 'above HP';
  return `${formatNumber(ep.distanceHp)} (${rel})`;
}

function formatEndpointVp(ep: ComputedLine['input']['endA'] | undefined): string {
  if (!ep) return 'Not determined';
  if (ep.vpRelation === 'ON' || Math.abs(ep.distanceVp) < 1e-6) return '0 (on VP)';
  const rel = ep.vpRelation === 'BEHIND' ? 'behind VP' : 'in front of VP';
  return `${formatNumber(ep.distanceVp)} (${rel})`;
}

/**
 * Separates a normalized straight-line constraint model into strictly distinct
 * Given parameters, unresolved OCR candidates, and Calculated parameters.
 * Never classifies derived/assumed values as given and never replaces missing
 * values with fabricated defaults.
 */
export function buildLineParameterPreview(
  model: NormalizedConstraintModel,
  selectedCandidate?: ComputedLine | null
): LineParameterPreview {
  const provenance = model.source_of_each_constraint || {};
  const hasVerifiedCandidate =
    Boolean(selectedCandidate) &&
    (model.validation_status === 'VALID' || model.validation_status === 'MULTIPLE_SOLUTIONS') &&
    model.candidate_solutions.length > 0;

  // 1. Given Parameters — strictly explicit entries
  const givenKeys = new Set<string>();
  for (const key of GIVEN_ORDER) {
    if (isExplicitGiven(key, provenance[key])) {
      givenKeys.add(key);
    }
  }
  for (const key of Object.keys(provenance)) {
    if (isExplicitGiven(key, provenance[key])) {
      givenKeys.add(key);
    }
  }

  const given: ParameterPreviewRow[] = Array.from(givenKeys).map((key) => {
    const meta = provenance[key];
    const spec = FIELD_LABELS[key] || { label: key };
    const unit = normalizeUnit(meta.unit || spec.unit);
    const valStr = formatMetaValue(key, meta.value);
    const isDet = valStr !== 'Not determined';
    return {
      key,
      label: spec.label,
      value: valStr,
      unit: isDet ? unit : undefined,
      source: formatSourceLabel(meta.source),
      status: 'Given',
      note: meta.notes,
      isDetermined: isDet,
    };
  });

  // 2. Unresolved OCR candidates
  const ocrCandidates: OcrCandidateGroup[] = [];
  if (model.ocr_candidates && typeof model.ocr_candidates === 'object') {
    for (const [key, list] of Object.entries(model.ocr_candidates)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      // Only show as unresolved when not explicitly manually resolved and >= 2 candidates
      if (provenance[key]?.source === 'MANUAL' && provenance[key]?.explicit) continue;
      if (list.length < 2) continue;
      const spec = FIELD_LABELS[key] || { label: key };
      ocrCandidates.push({
        key,
        label: spec.label,
        unit: normalizeUnit(spec.unit),
        candidates: list.map((item) =>
          typeof item === 'number' ? formatNumber(item) : String(item)
        ),
      });
    }
  }

  // 3. Calculated Parameters — strictly derived/verified quantities, or "Not determined"
  const getDerivedNumeric = (
    baseKey: string,
    candidateVal: number | undefined
  ): ParameterPreviewRow => {
    const spec = FIELD_LABELS[baseKey] || { label: baseKey };
    const derivedMeta = provenance[`derived:${baseKey}`];
    const baseMeta = provenance[baseKey];

    // If explicitly given, still report whether verified or derived separately when appropriate
    if (hasVerifiedCandidate && typeof candidateVal === 'number' && Number.isFinite(candidateVal)) {
      const wasGiven = isExplicitGiven(baseKey, baseMeta);
      return {
        key: baseKey,
        label: spec.label,
        value: formatNumber(candidateVal),
        unit: normalizeUnit(spec.unit),
        source: wasGiven ? formatSourceLabel(baseMeta.source) : 'Solver',
        status: wasGiven ? 'Verified' : 'Derived',
        note: derivedMeta?.notes || (wasGiven ? 'Matches verified geometry' : undefined),
        isDetermined: true,
      };
    }

    // Even when unplaced (e.g., MULTIPLE_SOLUTIONS with 0 placed candidates or UNDERDETERMINED),
    // show intrinsic magnitudes honestly derived by the solver.
    if (
      derivedMeta &&
      typeof derivedMeta.value === 'number' &&
      Number.isFinite(derivedMeta.value) &&
      model.validation_status !== 'INCONSISTENT_CONSTRAINTS' &&
      model.validation_status !== 'UNCERTAIN_OCR'
    ) {
      return {
        key: baseKey,
        label: spec.label,
        value: formatNumber(derivedMeta.value),
        unit: normalizeUnit(derivedMeta.unit || spec.unit),
        source: 'Solver',
        status: 'Derived',
        note: derivedMeta.notes,
        isDetermined: true,
      };
    }

    // Orientation-implied derived angle (e.g., parallel to HP => θ = 0°)
    if (
      baseMeta &&
      baseMeta.source === 'DERIVED' &&
      typeof baseMeta.value === 'number' &&
      Number.isFinite(baseMeta.value) &&
      model.validation_status !== 'INCONSISTENT_CONSTRAINTS' &&
      model.validation_status !== 'UNCERTAIN_OCR'
    ) {
      return {
        key: baseKey,
        label: spec.label,
        value: formatNumber(baseMeta.value),
        unit: normalizeUnit(baseMeta.unit || spec.unit),
        source: 'Solver',
        status: 'Derived',
        note: baseMeta.notes,
        isDetermined: true,
      };
    }

    return {
      key: baseKey,
      label: spec.label,
      value: 'Not determined',
      status: 'Not determined',
      isDetermined: false,
    };
  };

  const calculated: ParameterPreviewRow[] = [
    getDerivedNumeric('true_length_mm', selectedCandidate?.trueLength),
    getDerivedNumeric('front_view_length_mm', selectedCandidate?.frontViewLength),
    getDerivedNumeric('top_view_length_mm', selectedCandidate?.topViewLength),
    getDerivedNumeric('dep_projector_distance_mm', selectedCandidate?.dep),
    getDerivedNumeric('inclination_hp_deg', selectedCandidate?.thetaDeg),
    getDerivedNumeric('inclination_vp_deg', selectedCandidate?.phiDeg),
    getDerivedNumeric('front_view_angle_deg', selectedCandidate?.alphaDeg),
    getDerivedNumeric('top_view_angle_deg', selectedCandidate?.betaDeg),
  ];

  // Derived endpoint B position when verified candidate exists and B wasn't fully explicitly given
  if (hasVerifiedCandidate && selectedCandidate) {
    if (!isExplicitGiven('endpoint_B.z', provenance['endpoint_B.z'])) {
      calculated.push({
        key: 'endpoint_B.z',
        label: `End ${selectedCandidate.nameB} vs HP (z)`,
        value: formatEndpointHp(selectedCandidate.input.endB),
        unit: 'mm',
        source: 'Solver',
        status: 'Derived',
        isDetermined: true,
      });
    }
    if (!isExplicitGiven('endpoint_B.y', provenance['endpoint_B.y'])) {
      calculated.push({
        key: 'endpoint_B.y',
        label: `End ${selectedCandidate.nameB} vs VP (y)`,
        value: formatEndpointVp(selectedCandidate.input.endB),
        unit: 'mm',
        source: 'Solver',
        status: 'Derived',
        isDetermined: true,
      });
    }
  }

  // Traces (HT & VT)
  const buildTraceRow = (type: 'ht' | 'vt', label: string): ParameterPreviewRow => {
    const traceInfo = model.known_traces?.[type];
    const derivedTraceMeta = provenance[`derived:known_traces.${type}`];
    if (
      model.validation_status === 'INCONSISTENT_CONSTRAINTS' ||
      model.validation_status === 'UNCERTAIN_OCR'
    ) {
      return {
        key: `trace.${type}`,
        label,
        value: 'Not determined',
        status: 'Not determined',
        isDetermined: false,
      };
    }
    if (traceInfo) {
      if (!traceInfo.exists) {
        return {
          key: `trace.${type}`,
          label,
          value: traceInfo.description || `No ${type.toUpperCase()} piercing point`,
          source: 'Solver',
          status: 'None',
          isDetermined: true,
        };
      }
      return {
        key: `trace.${type}`,
        label,
        value: traceInfo.isFiniteSegment
          ? `On segment (x=${formatNumber(traceInfo.x)}, y=${formatNumber(traceInfo.y)}, z=${formatNumber(traceInfo.z)})`
          : `On extension (x=${formatNumber(traceInfo.x)}, y=${formatNumber(traceInfo.y)}, z=${formatNumber(traceInfo.z)})`,
        unit: 'mm',
        source: 'Solver',
        status: 'Derived',
        note: traceInfo.description,
        isDetermined: true,
      };
    }
    if (derivedTraceMeta?.value === 'extension') {
      return {
        key: `trace.${type}`,
        label,
        value: 'Not on finite segment (extension only)',
        source: 'Solver',
        status: 'Derived',
        note: derivedTraceMeta.notes,
        isDetermined: true,
      };
    }
    return {
      key: `trace.${type}`,
      label,
      value: 'Not determined',
      status: 'Not determined',
      isDetermined: false,
    };
  };

  calculated.push(buildTraceRow('ht', 'Horizontal Trace (HT)'));
  calculated.push(buildTraceRow('vt', 'Vertical Trace (VT)'));

  // 4. Apply/Plot eligibility — never allow plotting invalid or underdetermined geometry
  const canApply = hasVerifiedCandidate;
  let blockReason: string | null = null;
  if (!canApply) {
    switch (model.validation_status) {
      case 'INCONSISTENT_CONSTRAINTS':
        blockReason =
          model.contradiction_explanation ||
          model.validation_messages[0] ||
          'Contradictory constraints prevent plotting a valid solution.';
        break;
      case 'UNCERTAIN_OCR':
        blockReason =
          model.validation_messages[0] ||
          'Ambiguous OCR values detected. Edit the question text to resolve them before applying.';
        break;
      case 'UNDERDETERMINED':
        blockReason =
          model.missing_constraints_explanation ||
          model.validation_messages[0] ||
          'More constraints are required to determine a unique plottable line.';
        break;
      case 'MULTIPLE_SOLUTIONS':
        blockReason =
          model.validation_messages[0] ||
          'Multiple valid placements exist because endpoint coordinates or quadrant were not specified.';
        break;
      default:
        blockReason = 'No verified geometry is available to apply.';
    }
  }

  return {
    given,
    calculated,
    ocrCandidates,
    canApply,
    blockReason,
  };
}
