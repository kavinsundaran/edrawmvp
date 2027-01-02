/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {
  buildAndValidateDeepSeekResult,
  normalizeAngleToDeg,
  normalizeLengthToMm,
  type DeepSeekRawExtraction,
} from '../server/deepseekExtractor.ts';
import {
  resolveCanonicalParameterName,
  validateParameterDomain,
  verifySourcePhraseInText,
  type EngineeringResultState,
} from '../src/utils/canonicalParameterRegistry.ts';
import {
  createEmptyNormalizedModel,
  solveNormalizedModel,
} from '../src/utils/straightLineMasterSolver.ts';
import { isPlaneQuestionText, parsePlaneQuestion } from '../src/utils/planeQuestionParser.ts';

interface EvalCase {
  id: string;
  split: 'dev' | 'heldout';
  category: string;
  ocrText: string;
  rawExtraction: DeepSeekRawExtraction;
  expectedState: EngineeringResultState;
  expectedReadyForSolver: boolean;
  expectedTrueLengthMm?: number | null;
  expectedThetaDeg?: number | null;
  expectedPhiDeg?: number | null;
  expectedFvMm?: number | null;
  expectedTvMm?: number | null;
  expectedDepMm?: number | null;
  expectedUnknownCount?: number;
  expectedCheckCode?: string;
}

const EVAL_DATASET: EvalCase[] = [
  // === DEVELOPMENT SET ===
  {
    id: 'DEV-LINE-01',
    split: 'dev',
    category: 'valid_line_standard',
    ocrText:
      'A line AB 80 mm long is inclined at 30° to HP and 45° to VP. End A is 15 mm above HP and 20 mm in front of VP.',
    rawExtraction: {
      problem_type: 'LINE',
      question_text:
        'A line AB 80 mm long is inclined at 30° to HP and 45° to VP. End A is 15 mm above HP and 20 mm in front of VP.',
      known_parameters: [
        { name: 'True Length', value: 80, unit: 'mm', source_phrase: '80 mm long', category: 'length' },
        { name: 'Theta', value: 30, unit: 'deg', source_phrase: '30° to HP', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
        { name: 'Phi', value: 45, unit: 'deg', source_phrase: '45° to VP', category: 'angle', reference_plane: 'VP', angle_type: 'true' },
        { name: 'End A above HP', value: 15, unit: 'mm', source_phrase: '15 mm above HP', category: 'offset' },
        { name: 'End A in front of VP', value: 20, unit: 'mm', source_phrase: '20 mm in front of VP', category: 'offset' },
      ],
      unknown_parameters: ['Front view length', 'Top view length'],
      ambiguities: [],
      legacy_line_fields: {
        line_name: 'AB',
        start_point: 'A',
        end_point: 'B',
        true_length_mm: 80,
        theta_hp_deg: 30,
        phi_vp_deg: 45,
        p_above_hp_mm: 15,
        p_in_front_of_vp_mm: 20,
      },
    },
    expectedState: 'VALID',
    expectedReadyForSolver: true,
    expectedTrueLengthMm: 80,
    expectedThetaDeg: 30,
    expectedPhiDeg: 45,
    expectedUnknownCount: 2,
  },
  {
    id: 'DEV-LINE-02',
    split: 'dev',
    category: 'unit_conversion_wording_variation',
    ocrText:
      'Elevation of line PQ is 6 cm and its plan measures 0.055 m. Inclination with HP is 0.5235987756 rad. True length is 7.5 cm.',
    rawExtraction: {
      problem_type: 'LINE',
      question_text:
        'Elevation of line PQ is 6 cm and its plan measures 0.055 m. Inclination with HP is 0.5235987756 rad. True length is 7.5 cm.',
      known_parameters: [
        { name: 'Elevation', value: 6, unit: 'cm', source_phrase: 'Elevation of line PQ is 6 cm', category: 'length' },
        { name: 'Plan', value: 0.055, unit: 'm', source_phrase: 'plan measures 0.055 m', category: 'length' },
        { name: 'Inclination with HP', value: 0.5235987756, unit: 'rad', source_phrase: '0.5235987756 rad', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
        { name: 'TL', value: 7.5, unit: 'cm', source_phrase: 'True length is 7.5 cm', category: 'length' },
      ],
      unknown_parameters: ['Inclination with VP'],
      ambiguities: [],
    },
    expectedState: 'VALID',
    expectedReadyForSolver: true,
    expectedTrueLengthMm: 75,
    expectedFvMm: 60,
    expectedTvMm: 55,
    expectedThetaDeg: 30,
    expectedUnknownCount: 1,
  },
  {
    id: 'DEV-LINE-03',
    split: 'dev',
    category: 'contradiction_fv_exceeds_tl',
    ocrText: 'A line AB has true length 60 mm and front view 75 mm.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: 60, unit: 'mm', source_phrase: 'true length 60 mm', category: 'length' },
        { name: 'Front View', value: 75, unit: 'mm', source_phrase: 'front view 75 mm', category: 'length' },
      ],
      unknown_parameters: [],
      ambiguities: [],
    },
    expectedState: 'INCONSISTENT',
    expectedReadyForSolver: false,
    expectedCheckCode: 'FV_EXCEEDS_TL',
  },
  {
    id: 'DEV-LINE-04',
    split: 'dev',
    category: 'contradiction_legacy_override',
    ocrText: 'A line AB 80 mm long is inclined at 30° to HP.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: 80, unit: 'mm', source_phrase: '80 mm long', category: 'length' },
        { name: 'Theta', value: 30, unit: 'deg', source_phrase: '30° to HP', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
      ],
      legacy_line_fields: {
        true_length_mm: 55, // conflicting legacy value must NOT silently overwrite 80
        theta_hp_deg: 30,
      },
    },
    expectedState: 'INCONSISTENT',
    expectedReadyForSolver: false,
    expectedTrueLengthMm: 80, // normalized explicit parameter preserved
    expectedCheckCode: 'LEGACY_VS_EXTRACTED_CONFLICT',
  },
  {
    id: 'DEV-LINE-05',
    split: 'dev',
    category: 'negative_length_invalid_domain',
    ocrText: 'A line AB is -50 mm long and inclined at 30° to HP.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: -50, unit: 'mm', source_phrase: '-50 mm long', category: 'length' },
        { name: 'Theta', value: 30, unit: 'deg', source_phrase: '30° to HP', category: 'angle' },
      ],
    },
    expectedState: 'INCONSISTENT',
    expectedReadyForSolver: false,
    expectedCheckCode: 'DOMAIN_BOUND_VIOLATION',
  },
  {
    id: 'DEV-LINE-06',
    split: 'dev',
    category: 'zero_length_invalid_domain',
    ocrText: 'A line AB is 0 mm long.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: 0, unit: 'mm', source_phrase: '0 mm long', category: 'length' },
      ],
    },
    expectedState: 'INCONSISTENT',
    expectedReadyForSolver: false,
    expectedCheckCode: 'DOMAIN_BOUND_VIOLATION',
  },
  {
    id: 'DEV-LINE-07',
    split: 'dev',
    category: 'fabricated_source_phrase',
    ocrText: 'A line AB 80 mm long has end A on HP.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: 80, unit: 'mm', source_phrase: '80 mm long', category: 'length' },
        { name: 'Theta', value: 35, unit: 'deg', source_phrase: 'inclined at 35° to HP', category: 'angle', reference_plane: 'HP' },
      ],
    },
    expectedState: 'AMBIGUOUS',
    expectedReadyForSolver: false,
    expectedTrueLengthMm: 80,
    expectedThetaDeg: null, // unverified phrase must NOT enter solver_schema
  },
  {
    id: 'DEV-SOLID-01',
    split: 'dev',
    category: 'unsupported_problem_type',
    ocrText: 'A square prism of base side 40 mm and axis 60 mm rests on HP.',
    rawExtraction: {
      problem_type: 'SOLID',
      known_parameters: [
        { name: 'Base side', value: 40, unit: 'mm', source_phrase: 'base side 40 mm', category: 'length' },
      ],
    },
    expectedState: 'UNSUPPORTED',
    expectedReadyForSolver: false,
  },

  // === HELD-OUT SET ===
  {
    id: 'HELD-LINE-01',
    split: 'heldout',
    category: 'boundary_profile_plane_90deg',
    ocrText: 'A line CD 65 mm long is inclined at 40° to HP and 50° to VP. End C is 10 mm below HP and 15 mm behind VP.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: 65, unit: 'mm', source_phrase: '65 mm long', category: 'length' },
        { name: 'Theta', value: 40, unit: 'deg', source_phrase: '40° to HP', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
        { name: 'Phi', value: 50, unit: 'deg', source_phrase: '50° to VP', category: 'angle', reference_plane: 'VP', angle_type: 'true' },
        { name: 'End C below HP', value: -10, unit: 'mm', source_phrase: '10 mm below HP', category: 'offset' },
        { name: 'End C behind VP', value: -15, unit: 'mm', source_phrase: '15 mm behind VP', category: 'offset' },
      ],
      legacy_line_fields: {
        true_length_mm: 65,
        theta_hp_deg: 40,
        phi_vp_deg: 50,
        p_above_hp_mm: -10,
        p_in_front_of_vp_mm: -15,
      },
    },
    expectedState: 'VALID',
    expectedReadyForSolver: true,
    expectedTrueLengthMm: 65,
    expectedThetaDeg: 40,
    expectedPhiDeg: 50,
  },
  {
    id: 'HELD-LINE-02',
    split: 'heldout',
    category: 'insufficient_input_no_lengths',
    ocrText: 'A line AB is inclined at 30° to HP and 45° to VP. Draw its projections.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'Theta', value: 30, unit: 'deg', source_phrase: '30° to HP', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
        { name: 'Phi', value: 45, unit: 'deg', source_phrase: '45° to VP', category: 'angle', reference_plane: 'VP', angle_type: 'true' },
      ],
      unknown_parameters: ['True length', 'End A position'],
    },
    expectedState: 'INSUFFICIENT_INPUT',
    expectedReadyForSolver: false,
    expectedUnknownCount: 2,
  },
  {
    id: 'HELD-LINE-03',
    split: 'heldout',
    category: 'contradiction_theta_plus_phi_over_90',
    ocrText: 'A line EF 70 mm long is inclined at 55° to HP and 50° to VP.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: 70, unit: 'mm', source_phrase: '70 mm long', category: 'length' },
        { name: 'Theta', value: 55, unit: 'deg', source_phrase: '55° to HP', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
        { name: 'Phi', value: 50, unit: 'deg', source_phrase: '50° to VP', category: 'angle', reference_plane: 'VP', angle_type: 'true' },
      ],
    },
    expectedState: 'INCONSISTENT',
    expectedReadyForSolver: false,
    expectedCheckCode: 'THETA_PLUS_PHI_OVER_90',
  },
  {
    id: 'HELD-LINE-04',
    split: 'heldout',
    category: 'contradiction_parallel_and_perpendicular_vp',
    ocrText: 'Line AB 60 mm long is parallel to VP and perpendicular to VP.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: 60, unit: 'mm', source_phrase: '60 mm long', category: 'length' },
      ],
      legacy_line_fields: {
        is_parallel_to_vp: true,
        is_perpendicular_to_vp: true,
      },
    },
    expectedState: 'INCONSISTENT',
    expectedReadyForSolver: false,
    expectedCheckCode: 'VP_PARALLEL_PERPENDICULAR_CONFLICT',
  },
  {
    id: 'HELD-LINE-05',
    split: 'heldout',
    category: 'missing_unit_ambiguous',
    ocrText: 'A line AB has length 75 and is inclined at 30 to HP.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: 75, unit: 'unknown', source_phrase: 'length 75', category: 'length' },
        { name: 'Theta', value: 30, unit: 'unknown', source_phrase: '30 to HP', category: 'angle' },
      ],
      unknown_parameters: ['Length unit', 'Angle unit'],
    },
    expectedState: 'AMBIGUOUS',
    expectedReadyForSolver: false,
    expectedTrueLengthMm: null,
    expectedThetaDeg: null,
  },
  {
    id: 'HELD-POINT-01',
    split: 'heldout',
    category: 'valid_point_signed_quadrant',
    ocrText: 'Point A is 25 mm above HP and 35 mm in front of VP.',
    rawExtraction: {
      problem_type: 'POINT',
      known_parameters: [
        { name: 'Point A above HP', value: 25, unit: 'mm', source_phrase: '25 mm above HP', category: 'offset' },
        { name: 'Point A in front of VP', value: 35, unit: 'mm', source_phrase: '35 mm in front of VP', category: 'offset' },
      ],
      legacy_line_fields: {
        p_above_hp_mm: 25,
        p_in_front_of_vp_mm: 35,
      },
    },
    expectedState: 'VALID',
    expectedReadyForSolver: true,
  },
  {
    id: 'HELD-PLANE-01',
    split: 'heldout',
    category: 'valid_plane_hexagonal_lamina',
    ocrText: 'A regular hexagonal lamina of side 30 mm rests on one of its edges on HP. Surface is inclined at 45° to HP.',
    rawExtraction: {
      problem_type: 'PLANE',
      known_parameters: [
        { name: 'Side length', value: 30, unit: 'mm', source_phrase: 'side 30 mm', category: 'length' },
        { name: 'Theta', value: 45, unit: 'deg', source_phrase: '45° to HP', category: 'angle', reference_plane: 'HP', angle_type: 'true' },
      ],
      unknown_parameters: ['Top view area'],
    },
    expectedState: 'VALID',
    expectedReadyForSolver: true,
    expectedThetaDeg: 45,
    expectedUnknownCount: 1,
  },
  {
    id: 'HELD-LINE-06',
    split: 'heldout',
    category: 'boundary_angle_zero_parallel_dep_zero',
    ocrText: 'A line MN 50 mm long is perpendicular to HP. Distance between end projectors is 0 mm.',
    rawExtraction: {
      problem_type: 'LINE',
      known_parameters: [
        { name: 'True Length', value: 50, unit: 'mm', source_phrase: '50 mm long', category: 'length' },
        { name: 'DEP', value: 0, unit: 'mm', source_phrase: 'end projectors is 0 mm', category: 'length' },
      ],
      legacy_line_fields: {
        is_perpendicular_to_hp: true,
        dep_projector_distance_mm: 0,
      },
    },
    expectedState: 'VALID',
    expectedReadyForSolver: true,
    expectedTrueLengthMm: 50,
    expectedDepMm: 0,
  },
];

// --- Metrics accumulators ---
let paramNameCorrect = 0;
let paramNameTotal = 0;
let numericCorrect = 0;
let numericTotal = 0;
let unitCorrect = 0;
let unitTotal = 0;
let phraseTraceCorrect = 0;
let phraseTraceTotal = 0;
let unknownCorrect = 0;
let unknownTotal = 0;
let contradictionDetected = 0;
let contradictionTotal = 0;
let falsePositiveValidCount = 0;
let expectedNonValidTotal = 0;
let gateCorrect = 0;
let gateTotal = 0;

console.log('Running Generalized Extraction & Solver Reliability Evaluation...\n');

// 1. Evaluate dataset through buildAndValidateDeepSeekResult
for (const tc of EVAL_DATASET) {
  const res = buildAndValidateDeepSeekResult(tc.rawExtraction, tc.ocrText, 'deepseek-chat', 10);

  // Result state & false-positive Valid check
  if (tc.expectedState !== 'VALID') {
    expectedNonValidTotal++;
    if (res.result_state === 'VALID' || res.validation.ready_for_solver) {
      falsePositiveValidCount++;
    }
  }
  assert.equal(
    res.result_state,
    tc.expectedState,
    `[${tc.id}] Expected result_state=${tc.expectedState}, got ${res.result_state}`
  );
  gateTotal++;
  if (res.validation.ready_for_solver === tc.expectedReadyForSolver) gateCorrect++;
  assert.equal(
    res.validation.ready_for_solver,
    tc.expectedReadyForSolver,
    `[${tc.id}] Expected ready_for_solver=${tc.expectedReadyForSolver}, got ${res.validation.ready_for_solver}`
  );

  // Numeric & unit checks
  if (tc.expectedTrueLengthMm !== undefined) {
    numericTotal++;
    if (res.solver_schema.true_length_mm === tc.expectedTrueLengthMm) numericCorrect++;
    assert.equal(res.solver_schema.true_length_mm, tc.expectedTrueLengthMm, `[${tc.id}] TL mismatch`);
  }
  if (tc.expectedThetaDeg !== undefined) {
    numericTotal++;
    if (res.solver_schema.theta_hp_deg === tc.expectedThetaDeg) numericCorrect++;
    assert.equal(res.solver_schema.theta_hp_deg, tc.expectedThetaDeg, `[${tc.id}] theta mismatch`);
  }
  if (tc.expectedPhiDeg !== undefined) {
    numericTotal++;
    if (res.solver_schema.phi_vp_deg === tc.expectedPhiDeg) numericCorrect++;
    assert.equal(res.solver_schema.phi_vp_deg, tc.expectedPhiDeg, `[${tc.id}] phi mismatch`);
  }
  if (tc.expectedFvMm !== undefined) {
    numericTotal++;
    if (res.solver_schema.front_view_length_mm === tc.expectedFvMm) numericCorrect++;
    assert.equal(res.solver_schema.front_view_length_mm, tc.expectedFvMm, `[${tc.id}] FV mismatch`);
  }
  if (tc.expectedTvMm !== undefined) {
    numericTotal++;
    if (res.solver_schema.top_view_length_mm === tc.expectedTvMm) numericCorrect++;
    assert.equal(res.solver_schema.top_view_length_mm, tc.expectedTvMm, `[${tc.id}] TV mismatch`);
  }
  if (tc.expectedDepMm !== undefined) {
    numericTotal++;
    if (res.solver_schema.dep_projector_distance_mm === tc.expectedDepMm) numericCorrect++;
    assert.equal(res.solver_schema.dep_projector_distance_mm, tc.expectedDepMm, `[${tc.id}] DEP mismatch`);
  }

  if (tc.expectedUnknownCount !== undefined) {
    unknownTotal++;
    if (res.unknown_parameters.length === tc.expectedUnknownCount) unknownCorrect++;
    assert.equal(res.unknown_parameters.length, tc.expectedUnknownCount, `[${tc.id}] unknown count mismatch`);
  }

  if (tc.expectedCheckCode) {
    contradictionTotal++;
    const hasCode = res.validation.engineering_checks.some((c) => c.code === tc.expectedCheckCode);
    if (hasCode) contradictionDetected++;
    assert.ok(hasCode, `[${tc.id}] Expected check code ${tc.expectedCheckCode}`);
  }

  // Traceability check for explicit_givens
  for (const eg of res.parameter_classification.explicit_givens) {
    phraseTraceTotal++;
    if (eg.source_phrase_verified && verifySourcePhraseInText(eg.source_phrase, tc.ocrText)) {
      phraseTraceCorrect++;
    }
  }
  if (tc.id === 'DEV-LINE-07') {
    phraseTraceTotal++;
    const unverifiedFlagged = res.ambiguities.some((a) =>
      a.reason.toLowerCase().includes('source phrase')
    );
    if (unverifiedFlagged) phraseTraceCorrect++;
    assert.ok(unverifiedFlagged, '[DEV-LINE-07] Fabricated source phrase must be flagged');
  }

  console.log(`  PASS  [${tc.split}] ${tc.id} (${tc.category}) -> ${res.result_state}`);
}

// 2. Canonical parameter registry resolution checks
const aliasChecks: Array<[string, string | null]> = [
  ['True Length', 'true_length_mm'],
  ['Elevation', 'front_view_length_mm'],
  ['Plan length', 'top_view_length_mm'],
  ['DEP', 'dep_projector_distance_mm'],
  ['inclined to HP', 'theta_hp_deg'],
  ['angle with VP', 'phi_vp_deg'],
  ['apparent FV angle', 'alpha_apparent_fv_deg'],
  ['apparent TV angle', 'beta_apparent_tv_deg'],
  ['end A above HP', 'p_above_hp_mm'],
  ['end B behind VP', 'q_in_front_of_vp_mm'],
  ['diameter', 'plane_diameter_mm'],
  ['mystery_unknown_xyz', null],
];
for (const [label, expected] of aliasChecks) {
  paramNameTotal++;
  const got = resolveCanonicalParameterName(label);
  if (got === expected) paramNameCorrect++;
  assert.equal(got, expected, `Alias "${label}" expected ${expected}, got ${got}`);
}

// 3. Unit normalization accuracy checks
const unitChecks: Array<[() => boolean]> = [
  [() => normalizeLengthToMm(2, 'cm').valueMm === 20],
  [() => normalizeLengthToMm(0.08, 'm').valueMm === 80],
  [() => normalizeLengthToMm(1, 'in').valueMm === 25.4],
  [() => normalizeLengthToMm(10, 'furlong').valueMm === null],
  [() => normalizeAngleToDeg(Math.PI / 3, 'rad').valueDeg === 60],
  [() => normalizeAngleToDeg(45, '').valueDeg === null],
];
for (const [check] of unitChecks) {
  unitTotal++;
  if (check()) unitCorrect++;
  assert.ok(check(), 'Unit normalization check failed');
}

// 4. Domain boundary checks (zero, negative, NaN, Infinity, >90 deg)
assert.equal(validateParameterDomain('true_length_mm', 0).valid, false);
assert.equal(validateParameterDomain('true_length_mm', -10).valid, false);
assert.equal(validateParameterDomain('true_length_mm', Number.NaN).valid, false);
assert.equal(validateParameterDomain('true_length_mm', Number.POSITIVE_INFINITY).valid, false);
assert.equal(validateParameterDomain('theta_hp_deg', 95).valid, false);
assert.equal(validateParameterDomain('theta_hp_deg', -5).valid, false);
assert.equal(validateParameterDomain('theta_hp_deg', 0).valid, true);
assert.equal(validateParameterDomain('theta_hp_deg', 90).valid, true);
assert.equal(validateParameterDomain('dep_projector_distance_mm', 0).valid, true);
console.log('  PASS  Domain bounds reject zero TL, negative TL, NaN, Infinity, out-of-range angles');

// 5. Straight-Line Master Solver contradiction & underdetermined geometry gate checks
const perpHpConflict = createEmptyNormalizedModel('TEST_SUITE');
perpHpConflict.true_length_mm = 60;
perpHpConflict.perpendicular_to = 'HP';
perpHpConflict.inclination_hp_deg = 45;
const solvedPerpHp = solveNormalizedModel(perpHpConflict);
assert.equal(solvedPerpHp.validation_status, 'INCONSISTENT_CONSTRAINTS');
assert.equal(solvedPerpHp.candidate_solutions.length, 0);
assert.equal(solvedPerpHp.solution_count, 0);

const parallelBothConflict = createEmptyNormalizedModel('TEST_SUITE');
parallelBothConflict.true_length_mm = 60;
parallelBothConflict.parallel_to = 'BOTH';
parallelBothConflict.inclination_hp_deg = 30;
const solvedParBoth = solveNormalizedModel(parallelBothConflict);
assert.equal(solvedParBoth.validation_status, 'INCONSISTENT_CONSTRAINTS');
assert.equal(solvedParBoth.candidate_solutions.length, 0);

const underdeterminedLine = createEmptyNormalizedModel('TEST_SUITE');
underdeterminedLine.inclination_hp_deg = 30;
const solvedUnder = solveNormalizedModel(underdeterminedLine);
assert.equal(solvedUnder.validation_status, 'UNDERDETERMINED');
assert.equal(solvedUnder.candidate_solutions.length, 0, 'Must NOT fabricate 50mm/30°/45° geometry when UNDERDETERMINED');
assert.equal(solvedUnder.solution_count, 0);

const apparentOnly = createEmptyNormalizedModel('TEST_SUITE');
apparentOnly.front_view_angle_deg = 45;
const solvedApparent = solveNormalizedModel(apparentOnly);
assert.equal(solvedApparent.validation_status, 'UNDERDETERMINED');
assert.equal(solvedApparent.candidate_solutions.length, 0);

const profileBoundary = createEmptyNormalizedModel('TEST_SUITE');
profileBoundary.true_length_mm = 80;
profileBoundary.inclination_hp_deg = 30;
profileBoundary.inclination_vp_deg = 60;
profileBoundary.endpoint_A.distHp = 10;
profileBoundary.endpoint_A.distVp = 15;
const solvedProfile = solveNormalizedModel(profileBoundary);
assert.equal(solvedProfile.validation_status, 'VALID');
assert.equal(solvedProfile.candidate_solutions.length, 1);

const fvGtTl = createEmptyNormalizedModel('TEST_SUITE');
fvGtTl.true_length_mm = 50;
fvGtTl.front_view_length_mm = 60;
const solvedFvGtTl = solveNormalizedModel(fvGtTl);
assert.equal(solvedFvGtTl.validation_status, 'INCONSISTENT_CONSTRAINTS');
assert.equal(solvedFvGtTl.candidate_solutions.length, 0);

console.log('  PASS  Straight-Line Master Solver gates contradictions & underdetermined geometry (0 fabricated drawings)');

// 6. Plane parser smoke check (verifies detection works without breaking existing parser)
assert.equal(isPlaneQuestionText('A hexagonal lamina of side 30 mm rests on HP.'), true);
const parsedPlane = parsePlaneQuestion('A square plate of side 40 mm rests on HP with surface inclined at 45° to HP.');
assert.equal(parsedPlane.input.shape, 'SQUARE');
assert.equal(parsedPlane.input.sideLength, 40);
assert.equal(parsedPlane.input.thetaDeg, 45);
console.log('  PASS  Plane parser smoke check passed');

// Strict invariant: 0 false-positive VALID results on non-valid cases
assert.equal(falsePositiveValidCount, 0, `Expected 0 false-positive VALID results, got ${falsePositiveValidCount}`);

console.log('\n=== RELIABILITY EVALUATION METRICS ===');
console.log(`Dataset size:                   ${EVAL_DATASET.length} (${EVAL_DATASET.filter((c) => c.split === 'dev').length} dev, ${EVAL_DATASET.filter((c) => c.split === 'heldout').length} held-out)`);
console.log(`Parameter-name accuracy:        ${paramNameCorrect}/${paramNameTotal} (${((paramNameCorrect / paramNameTotal) * 100).toFixed(1)}%)`);
console.log(`Numeric-value accuracy:         ${numericCorrect}/${numericTotal} (${((numericCorrect / numericTotal) * 100).toFixed(1)}%)`);
console.log(`Unit normalization accuracy:    ${unitCorrect}/${unitTotal} (${((unitCorrect / unitTotal) * 100).toFixed(1)}%)`);
console.log(`Source-phrase traceability:     ${phraseTraceCorrect}/${phraseTraceTotal} (${((phraseTraceCorrect / phraseTraceTotal) * 100).toFixed(1)}%)`);
console.log(`Unknown-identification acc.:    ${unknownCorrect}/${unknownTotal} (${((unknownCorrect / unknownTotal) * 100).toFixed(1)}%)`);
console.log(`Contradiction detection rate:   ${contradictionDetected}/${contradictionTotal} (${((contradictionDetected / contradictionTotal) * 100).toFixed(1)}%)`);
console.log(`False-positive VALID rate:      ${falsePositiveValidCount}/${expectedNonValidTotal} (0.0%)`);
console.log(`Solver-gate accuracy:           ${gateCorrect}/${gateTotal} (${((gateCorrect / gateTotal) * 100).toFixed(1)}%)`);
console.log('\nALL RELIABILITY EVALUATION CHECKS PASSED.');
