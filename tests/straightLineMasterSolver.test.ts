/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {
  createEmptyNormalizedModel,
  normalizeMasterOcrText,
  parseTextToNormalizedModel,
  solveNormalizedModel,
} from '../src/utils/straightLineMasterSolver.ts';
import { MASTER_REGRESSION_TESTS } from '../src/utils/regressionDataset.ts';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err instanceof Error ? err.message : err);
  }
}

function assertClose(actual: number, expected: number, tol: number, label: string) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} ± ${tol}, got ${actual}`
  );
}

console.log('Running Straight-Line Master Solver Safety Regression Tests...\n');

// 1. Valid, fully specified straight-line question (+ independent Pythagorean & idempotency check)
runTest('1. valid fully specified line (TL, θ, φ, endpoint A) passes all equations', () => {
  const txt =
    'A line AB 80 mm long has end A 15 mm above HP and 20 mm in front of VP. It is inclined at 30° to HP and 45° to VP.';
  const solved = parseTextToNormalizedModel(normalizeMasterOcrText(txt), 'OCR');
  assert.equal(solved.validation_status, 'VALID');
  assert.equal(solved.candidate_solutions.length, 1);
  assert.equal(solved.solution_count, 1);

  const line = solved.candidate_solutions[0];
  const dx = line.xB - line.xA;
  const dy = line.yB - line.yA;
  const dz = line.zB - line.zA;

  assertClose(line.trueLength * line.trueLength, dx * dx + dy * dy + dz * dz, 1e-3, 'TL²');
  assertClose(line.frontViewLength * line.frontViewLength, dx * dx + dz * dz, 1e-3, 'FV²');
  assertClose(line.topViewLength * line.topViewLength, dx * dx + dy * dy, 1e-3, 'TV²');
  assertClose(line.trueLength, 80, 1e-3, 'TL');
  assertClose(line.thetaDeg, 30, 0.05, 'theta');
  assertClose(line.phiDeg, 45, 0.05, 'phi');
  assertClose(line.zA, 15, 1e-3, 'zA');
  assertClose(line.yA, 20, 1e-3, 'yA');

  // Re-solving must be idempotent and never promote derived values into explicit constraints
  const resolved = solveNormalizedModel(solved);
  assert.equal(resolved.validation_status, 'VALID');
  assert.equal(resolved.candidate_solutions.length, 1);
  assert.equal(resolved.front_view_length_mm, null);
  assert.equal(resolved.source_of_each_constraint['derived:front_view_length_mm']?.source, 'DERIVED');
  assert.equal(resolved.source_of_each_constraint['derived:front_view_length_mm']?.explicit, false);
});

runTest('1b. valid fully specified endpoints + DEP (3-4-5 triangle style)', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.endpoint_A.z = 10;
  m.endpoint_A.hpRelation = 'ABOVE';
  m.endpoint_A.distHp = 10;
  m.endpoint_A.y = 15;
  m.endpoint_A.vpRelation = 'IN_FRONT';
  m.endpoint_A.distVp = 15;
  m.endpoint_B.z = 40;
  m.endpoint_B.hpRelation = 'ABOVE';
  m.endpoint_B.distHp = 40;
  m.endpoint_B.y = 55;
  m.endpoint_B.vpRelation = 'IN_FRONT';
  m.endpoint_B.distVp = 55;
  m.dep_projector_distance_mm = 120;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'VALID');
  assert.equal(s.candidate_solutions.length, 1);
  const line = s.candidate_solutions[0];
  assertClose(line.trueLength, 130, 1e-3, 'TL'); // sqrt(120^2 + 30^2 + 40^2) = 130
  assertClose(line.frontViewLength, Math.sqrt(120 * 120 + 30 * 30), 1e-3, 'FV');
  assertClose(line.topViewLength, Math.sqrt(120 * 120 + 40 * 40), 1e-3, 'TV');
});

// 2. Missing constraints that prevent a unique solution (no fabricated 50mm / 30° / 45°)
runTest('2a. missing all dimensions returns UNDERDETERMINED with zero candidates', () => {
  const s = parseTextToNormalizedModel('A line AB is inclined at 30° to HP.', 'OCR');
  assert.equal(s.validation_status, 'UNDERDETERMINED');
  assert.equal(s.candidate_solutions.length, 0);
  assert.equal(s.solution_count, 0);
  assert.ok(s.missing_constraints_explanation && s.missing_constraints_explanation.length > 0);
});

runTest('2b. TL + theta only (no phi/FV/DEP/y) returns UNDERDETERMINED without assuming phi=45', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 75;
  m.inclination_hp_deg = 30;
  m.endpoint_A.z = 10;
  m.endpoint_A.hpRelation = 'ABOVE';
  m.endpoint_A.distHp = 10;
  m.endpoint_A.y = 20;
  m.endpoint_A.vpRelation = 'IN_FRONT';
  m.endpoint_A.distVp = 20;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'UNDERDETERMINED');
  assert.equal(s.candidate_solutions.length, 0);
  assert.equal(s.inclination_vp_deg, null);
});

runTest('2c. parallel to HP + TL only (no phi/FV/DEP) returns UNDERDETERMINED without assuming phi', () => {
  const s = parseTextToNormalizedModel('A line AB 75 mm long is parallel to the HP.', 'OCR');
  assert.equal(s.validation_status, 'UNDERDETERMINED');
  assert.equal(s.candidate_solutions.length, 0);
});

runTest('2d. FV + TV without TL/DEP/alpha/beta returns UNDERDETERMINED instead of defaulting DEP=0', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.front_view_length_mm = 60;
  m.top_view_length_mm = 50;
  m.endpoint_A.z = 15;
  m.endpoint_A.hpRelation = 'ABOVE';
  m.endpoint_A.distHp = 15;
  m.endpoint_A.y = 20;
  m.endpoint_A.vpRelation = 'IN_FRONT';
  m.endpoint_A.distVp = 20;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'UNDERDETERMINED');
  assert.equal(s.candidate_solutions.length, 0);
});

runTest('2e. endpoint A parser does not steal endpoint B distance when A is omitted', () => {
  const s = parseTextToNormalizedModel('A line AB 70 mm long has end B 50 mm above HP.', 'OCR');
  assert.equal(s.endpoint_A.z, null);
  assert.equal(s.endpoint_A.distHp, null);
  assert.equal(s.endpoint_B.z, 50);
  assert.equal(s.endpoint_B.hpRelation, 'ABOVE');
  assert.equal(s.validation_status, 'UNDERDETERMINED');
  assert.equal(s.candidate_solutions.length, 0);
});

// 3. Contradictory lengths
runTest('3a. TV > TL rejected as INCONSISTENT_CONSTRAINTS', () => {
  const s = parseTextToNormalizedModel('A line has true length 50 mm and a top-view length of 60 mm.', 'OCR');
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

runTest('3b. FV^2 + TV^2 < TL^2 (negative DEP^2 radicand) rejected instead of clamped to 0', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 100;
  m.front_view_length_mm = 60;
  m.top_view_length_mm = 60; // 3600 + 3600 = 7200 < 10000
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

runTest('3c. DEP > FV rejected as INCONSISTENT_CONSTRAINTS', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.front_view_length_mm = 50;
  m.top_view_length_mm = 60;
  m.dep_projector_distance_mm = 55;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

runTest('3d. non-positive TL and degenerate coinciding endpoints rejected', () => {
  const m0 = createEmptyNormalizedModel('TEST_SUITE');
  m0.true_length_mm = 0;
  assert.equal(solveNormalizedModel(m0).validation_status, 'INCONSISTENT_CONSTRAINTS');

  const mNeg = createEmptyNormalizedModel('TEST_SUITE');
  mNeg.true_length_mm = -40;
  assert.equal(solveNormalizedModel(mNeg).validation_status, 'INCONSISTENT_CONSTRAINTS');

  const mDeg = createEmptyNormalizedModel('TEST_SUITE');
  mDeg.endpoint_A.z = 15;
  mDeg.endpoint_A.hpRelation = 'ABOVE';
  mDeg.endpoint_A.distHp = 15;
  mDeg.endpoint_A.y = 20;
  mDeg.endpoint_A.vpRelation = 'IN_FRONT';
  mDeg.endpoint_A.distVp = 20;
  mDeg.endpoint_B.z = 15;
  mDeg.endpoint_B.hpRelation = 'ABOVE';
  mDeg.endpoint_B.distHp = 15;
  mDeg.endpoint_B.y = 20;
  mDeg.endpoint_B.vpRelation = 'IN_FRONT';
  mDeg.endpoint_B.distVp = 20;
  mDeg.dep_projector_distance_mm = 0;
  assert.equal(solveNormalizedModel(mDeg).validation_status, 'INCONSISTENT_CONSTRAINTS');
});

runTest('3e. contradictory over-constrained DEP vs TL^2 - dy^2 - dz^2 rejected', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 50;
  m.endpoint_A.z = 0; m.endpoint_A.hpRelation = 'ON'; m.endpoint_A.distHp = 0;
  m.endpoint_A.y = 0; m.endpoint_A.vpRelation = 'ON'; m.endpoint_A.distVp = 0;
  m.endpoint_B.z = 30; m.endpoint_B.hpRelation = 'ABOVE'; m.endpoint_B.distHp = 30;
  m.endpoint_B.y = 40; m.endpoint_B.vpRelation = 'IN_FRONT'; m.endpoint_B.distVp = 40;
  m.dep_projector_distance_mm = 10; // must be 0
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

// 4. Impossible true inclinations
runTest('4a. theta + phi > 90 (sin^2 + sin^2 > 1) rejected', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 80;
  m.inclination_hp_deg = 55;
  m.inclination_vp_deg = 50;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

runTest('4b. parallel to HP + theta=30 rejected', () => {
  const s = parseTextToNormalizedModel('A line is parallel to HP and inclined at 30 degrees to HP.', 'OCR');
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

runTest('4c. perpendicular to HP with non-zero DEP rejected', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 60;
  m.perpendicular_to = 'HP';
  m.dep_projector_distance_mm = 15;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

runTest('4d. apparent angle alpha < theta rejected', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 80;
  m.inclination_hp_deg = 40;
  m.front_view_angle_deg = 30;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

runTest('4e. FV + alpha + phi with phi=90 rejected (division by cos 90)', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.front_view_length_mm = 50;
  m.front_view_angle_deg = 30;
  m.inclination_vp_deg = 90;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

// 5. OCR ambiguity between two plausible numerical values -> UNCERTAIN_OCR
runTest('5a. text with "70 or 78 mm" returns UNCERTAIN_OCR with zero candidates', () => {
  const s = parseTextToNormalizedModel(
    'A line AB 70 or 78 mm long is inclined at 30° to HP and 45° to VP. End A is 15 mm above HP and 20 mm in front of VP.',
    'OCR'
  );
  assert.equal(s.validation_status, 'UNCERTAIN_OCR');
  assert.equal(s.candidate_solutions.length, 0);
  assert.equal(s.solution_count, 0);
});

runTest('5b. model.ocr_candidates with conflicting numeric values returns UNCERTAIN_OCR', () => {
  const m = createEmptyNormalizedModel('OCR');
  m.true_length_mm = 70;
  m.inclination_hp_deg = 30;
  m.inclination_vp_deg = 45;
  m.endpoint_A.z = 15; m.endpoint_A.hpRelation = 'ABOVE'; m.endpoint_A.distHp = 15;
  m.endpoint_A.y = 20; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 20;
  m.ocr_candidates['true_length_mm'] = [70, 78];
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'UNCERTAIN_OCR');
  assert.equal(s.candidate_solutions.length, 0);

  // Explicit MANUAL resolution unblocks solver
  s.source_of_each_constraint['true_length_mm'] = {
    value: 70,
    unit: 'mm',
    source: 'MANUAL',
    explicit: true,
  };
  const resolved = solveNormalizedModel(s);
  assert.equal(resolved.validation_status, 'VALID');
  assert.equal(resolved.candidate_solutions.length, 1);
});

// 6. Multiple valid quadrant solutions
runTest('6a. apparent values FV+TV+DEP with endpoint A given and B quadrant unspecified -> 4 verified branches', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.front_view_length_mm = 65;
  m.top_view_length_mm = 50;
  m.dep_projector_distance_mm = 40;
  m.endpoint_A.z = 15; m.endpoint_A.hpRelation = 'ABOVE'; m.endpoint_A.distHp = 15;
  m.endpoint_A.y = 20; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 20;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'MULTIPLE_SOLUTIONS');
  assert.equal(s.candidate_solutions.length, 4);
  assert.equal(s.solution_count, 4);
  for (const cand of s.candidate_solutions) {
    assertClose(cand.frontViewLength, 65, 1e-2, 'cand FV');
    assertClose(cand.topViewLength, 50, 1e-2, 'cand TV');
    assertClose(cand.dep, 40, 1e-2, 'cand DEP');
  }
});

runTest('6b. endpoint A strictly ON HP with dz > 0 and no B HP relation -> 2 symmetric branches', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 80;
  m.inclination_hp_deg = 30;
  m.inclination_vp_deg = 45;
  m.endpoint_A.z = 0; m.endpoint_A.hpRelation = 'ON'; m.endpoint_A.distHp = 0;
  m.endpoint_A.y = 20; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 20;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'MULTIPLE_SOLUTIONS');
  assert.equal(s.candidate_solutions.length, 2);
  const zs = s.candidate_solutions.map((c) => Math.sign(c.zB)).sort();
  assert.deepEqual(zs, [-1, 1]);
});

runTest('6c. TL + theta + phi with no endpoints -> MULTIPLE_SOLUTIONS without fabricated endpoints', () => {
  const s = parseTextToNormalizedModel('A 100 mm line is inclined at 30 degrees to HP and 45 degrees to VP.', 'OCR');
  assert.equal(s.validation_status, 'MULTIPLE_SOLUTIONS');
  assert.equal(s.candidate_solutions.length, 0);
  assert.equal(s.solution_count, 0);
  assert.equal(s.source_of_each_constraint['derived:true_length_mm']?.value, 100);
});

// 7. Valid zero projector separation (DEP = 0)
runTest('7a. valid DEP = 0 with explicit endpoints (3-4-5 triangle)', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.endpoint_A.z = 15; m.endpoint_A.hpRelation = 'ABOVE'; m.endpoint_A.distHp = 15;
  m.endpoint_A.y = 20; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 20;
  m.endpoint_B.z = 45; m.endpoint_B.hpRelation = 'ABOVE'; m.endpoint_B.distHp = 45;
  m.endpoint_B.y = 60; m.endpoint_B.vpRelation = 'IN_FRONT'; m.endpoint_B.distVp = 60;
  m.dep_projector_distance_mm = 0;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'VALID');
  assert.equal(s.candidate_solutions.length, 1);
  const line = s.candidate_solutions[0];
  assertClose(line.dep, 0, 1e-4, 'DEP');
  assertClose(line.trueLength, 50, 1e-3, 'TL');
  assertClose(line.frontViewLength, 30, 1e-3, 'FV');
  assertClose(line.topViewLength, 40, 1e-3, 'TV');
  assertClose(line.alphaDeg, 90, 0.05, 'alpha');
  assertClose(line.betaDeg, 90, 0.05, 'beta');
});

runTest('7b. valid profile-plane boundary theta + phi = 90 deg yields DEP = 0', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 100;
  m.inclination_hp_deg = 30;
  m.inclination_vp_deg = 60;
  m.endpoint_A.z = 10; m.endpoint_A.hpRelation = 'ABOVE'; m.endpoint_A.distHp = 10;
  m.endpoint_A.y = 15; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 15;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'VALID');
  assert.equal(s.candidate_solutions.length, 1);
  assertClose(s.candidate_solutions[0].dep, 0, 1e-3, 'DEP');
});

// 8. Horizontal and vertical trace edge cases
runTest('8a. finite HT and no VT when line crosses HP and is parallel to VP', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.endpoint_A.z = -15; m.endpoint_A.hpRelation = 'BELOW'; m.endpoint_A.distHp = 15;
  m.endpoint_A.y = 20; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 20;
  m.endpoint_B.z = 35; m.endpoint_B.hpRelation = 'ABOVE'; m.endpoint_B.distHp = 35;
  m.endpoint_B.y = 20; m.endpoint_B.vpRelation = 'IN_FRONT'; m.endpoint_B.distVp = 20;
  m.dep_projector_distance_mm = 40;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'VALID');
  assert.equal(s.known_traces.ht?.exists, true);
  assert.equal(s.known_traces.ht?.isFiniteSegment, true);
  assertClose(s.known_traces.ht!.x, 12, 1e-2, 'HT.x'); // t = 15/50 = 0.3 => 0.3 * 40 = 12
  assertClose(s.known_traces.ht!.y, 20, 1e-2, 'HT.y');
  assert.equal(s.known_traces.vt?.exists, false);
  assert.equal(s.known_traces.vt?.isFiniteSegment, false);
});

runTest('8b. line lying entirely IN HP reports no unique piercing point with lies-in-HP explanation', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.endpoint_A.z = 0; m.endpoint_A.hpRelation = 'ON'; m.endpoint_A.distHp = 0;
  m.endpoint_A.y = 10; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 10;
  m.endpoint_B.z = 0; m.endpoint_B.hpRelation = 'ON'; m.endpoint_B.distHp = 0;
  m.endpoint_B.y = 40; m.endpoint_B.vpRelation = 'IN_FRONT'; m.endpoint_B.distVp = 40;
  m.dep_projector_distance_mm = 40;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'VALID');
  assert.equal(s.known_traces.ht?.exists, false);
  assert.equal(s.known_traces.ht?.isFiniteSegment, true);
  assert.match(s.known_traces.ht!.description, /lies entirely in HP/i);
  assert.equal(s.known_traces.vt?.exists, true);
  assert.equal(s.known_traces.vt?.isFiniteSegment, false);
});

runTest('8c. endpoint A strictly ON HP gives HT at t=0 (finite segment)', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.endpoint_A.z = 0; m.endpoint_A.hpRelation = 'ON'; m.endpoint_A.distHp = 0;
  m.endpoint_A.y = 10; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 10;
  m.endpoint_B.z = 30; m.endpoint_B.hpRelation = 'ABOVE'; m.endpoint_B.distHp = 30;
  m.endpoint_B.y = 30; m.endpoint_B.vpRelation = 'IN_FRONT'; m.endpoint_B.distVp = 30;
  m.dep_projector_distance_mm = 40;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'VALID');
  assert.equal(s.known_traces.ht?.exists, true);
  assert.equal(s.known_traces.ht?.isFiniteSegment, true);
  assertClose(s.known_traces.ht!.x, 0, 1e-3, 'HT.x');
  assertClose(s.known_traces.ht!.y, 10, 1e-3, 'HT.y');
});

runTest('8d. contradictory explicit HT constraint when parallel to HP rejected', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 60;
  m.parallel_to = 'HP';
  m.inclination_vp_deg = 30;
  m.endpoint_A.z = 20; m.endpoint_A.hpRelation = 'ABOVE'; m.endpoint_A.distHp = 20;
  m.endpoint_A.y = 15; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 15;
  m.known_traces.ht = {
    exists: true,
    type: 'HT',
    x: 10,
    y: 10,
    z: 0,
    isFiniteSegment: true,
    description: 'Explicit HT',
  };
  m.source_of_each_constraint['known_traces.ht'] = {
    value: true,
    source: 'MANUAL',
    explicit: true,
  };
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'INCONSISTENT_CONSTRAINTS');
  assert.equal(s.candidate_solutions.length, 0);
});

// 9. Existing working sample questions & MASTER_REGRESSION_TESTS safety audit
runTest('9a. existing sample Test 1 (parallel to both with explicit A) is VALID', () => {
  const t1 = MASTER_REGRESSION_TESTS.find((t) => t.id === 'test-1')!;
  const s = parseTextToNormalizedModel(t1.question, 'TEST_SUITE');
  assert.equal(s.validation_status, 'VALID');
  assert.equal(s.candidate_solutions.length, 1);
  assertClose(s.candidate_solutions[0].trueLength, 60, 1e-3, 'TL');
  assertClose(s.candidate_solutions[0].frontViewLength, 60, 1e-3, 'FV');
  assertClose(s.candidate_solutions[0].topViewLength, 60, 1e-3, 'TV');
});

runTest('9b. existing sample Tests 4, 6, 7, 10 match expected non-valid statuses with zero candidates', () => {
  for (const id of ['test-4', 'test-6', 'test-7', 'test-10']) {
    const tc = MASTER_REGRESSION_TESTS.find((t) => t.id === id)!;
    const s = parseTextToNormalizedModel(tc.question, 'TEST_SUITE');
    assert.equal(s.validation_status, tc.expectedStatus, `${id} status`);
    assert.equal(s.candidate_solutions.length, 0, `${id} must not emit fabricated candidates`);
  }
});

runTest('9c. existing sample Test 8 (missing y/phi/DEP) returns UNDERDETERMINED with non-finite HT analysis', () => {
  const t8 = MASTER_REGRESSION_TESTS.find((t) => t.id === 'test-8')!;
  const s = parseTextToNormalizedModel(t8.question, 'TEST_SUITE');
  assert.equal(s.validation_status, 'UNDERDETERMINED');
  assert.equal(s.candidate_solutions.length, 0);
  assert.equal(s.known_traces.ht?.exists, true);
  assert.equal(s.known_traces.ht?.isFiniteSegment, false);
});

runTest('9d. existing sample Test 9 (TL=100, TV=60, FV=80, no endpoint A) derives exact DEP=0 without fabricating A', () => {
  const t9 = MASTER_REGRESSION_TESTS.find((t) => t.id === 'test-9')!;
  const s = parseTextToNormalizedModel(t9.question, 'TEST_SUITE');
  assert.equal(s.validation_status, 'MULTIPLE_SOLUTIONS');
  assert.equal(s.candidate_solutions.length, 0);
  assertClose(Number(s.source_of_each_constraint['derived:dep_projector_distance_mm']?.value), 0, 1e-3, 'derived DEP');
  assertClose(Number(s.source_of_each_constraint['derived:true_length_mm']?.value), 100, 1e-3, 'derived TL');
});

runTest('9e. existing single-question OCR parity question remains VALID with exact ComputedLine', () => {
  const txt =
    'A line AB 72 mm long has end A 15 mm above HP and 20 mm in front of VP. It is inclined at 30° to HP and 45° to VP. Draw its projections.';
  const s = parseTextToNormalizedModel(normalizeMasterOcrText(txt), 'OCR');
  assert.equal(s.validation_status, 'VALID');
  assert.equal(s.candidate_solutions.length, 1);
  assertClose(s.candidate_solutions[0].trueLength, 72, 1e-3, 'TL');
});

// 10. Scale-aware tolerance test (very small line and very large line)
runTest('10. scale-aware tolerance handles large 10000mm line accurately', () => {
  const m = createEmptyNormalizedModel('TEST_SUITE');
  m.true_length_mm = 10000;
  m.front_view_length_mm = 8000;
  m.top_view_length_mm = 6000;
  m.endpoint_A.z = 1000; m.endpoint_A.hpRelation = 'ABOVE'; m.endpoint_A.distHp = 1000;
  m.endpoint_A.y = 2000; m.endpoint_A.vpRelation = 'IN_FRONT'; m.endpoint_A.distVp = 2000;
  const s = solveNormalizedModel(m);
  assert.equal(s.validation_status, 'VALID');
  assert.equal(s.candidate_solutions.length, 1);
  assertClose(s.candidate_solutions[0].dep, 0, 0.1, 'DEP');
});

console.log(`\n${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
