/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {
  normalizeMasterOcrText,
  parseTextToNormalizedModel,
  solveNormalizedModel,
} from '../src/utils/straightLineMasterSolver.ts';
import { buildLineParameterPreview } from '../src/utils/straightLineParameterPreview.ts';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  FAIL  ${name}: ${err?.message || err}`);
  }
}

console.log('Running Straight-Line Parameter Preview & Apply/Plot Gating Tests...');

// 1. Fully specified valid OCR scan shows both Given and Calculated sections, enables Apply
test('1. valid OCR scan populates both Given and Calculated sections and enables Apply', () => {
  const raw =
    'A line AB 80 mm long is inclined at 30° to the HP and 45° to the VP. Its end A is 20 mm above HP and 30 mm in front of VP.';
  const model = parseTextToNormalizedModel(normalizeMasterOcrText(raw), 'OCR');
  const solved = solveNormalizedModel(model);
  assert.equal(solved.validation_status, 'VALID');
  assert.equal(solved.candidate_solutions.length, 1);

  const preview = buildLineParameterPreview(solved, solved.candidate_solutions[0]);
  assert.equal(preview.canApply, true);
  assert.equal(preview.blockReason, null);
  assert.equal(preview.ocrCandidates.length, 0);

  const givenKeys = preview.given.map((r) => r.key);
  assert.ok(givenKeys.includes('true_length_mm'), 'Expected TL in Given');
  assert.ok(givenKeys.includes('inclination_hp_deg'), 'Expected theta in Given');
  assert.ok(givenKeys.includes('inclination_vp_deg'), 'Expected phi in Given');
  assert.ok(givenKeys.includes('endpoint_A.z'), 'Expected End A z in Given');
  assert.ok(givenKeys.includes('endpoint_A.y'), 'Expected End A y in Given');
  assert.ok(!givenKeys.includes('front_view_length_mm'), 'Derived FV must NOT be in Given');
  assert.ok(!givenKeys.includes('top_view_length_mm'), 'Derived TV must NOT be in Given');
  assert.ok(!givenKeys.includes('dep_projector_distance_mm'), 'Derived DEP must NOT be in Given');

  const fvRow = preview.calculated.find((r) => r.key === 'front_view_length_mm');
  const tvRow = preview.calculated.find((r) => r.key === 'top_view_length_mm');
  const depRow = preview.calculated.find((r) => r.key === 'dep_projector_distance_mm');
  assert.ok(fvRow && fvRow.isDetermined && fvRow.status === 'Derived' && fvRow.unit === 'mm');
  assert.ok(tvRow && tvRow.isDetermined && tvRow.status === 'Derived' && tvRow.unit === 'mm');
  assert.ok(depRow && depRow.isDetermined && depRow.status === 'Derived' && depRow.unit === 'mm');
  assert.ok(preview.given.every((r) => r.source === 'OCR'), 'All explicit entries should preserve OCR source');
});

// 2. Derived angle from orientation wording is NOT listed as Given
test('2. orientation-derived angle appears under Calculated, never Given', () => {
  const raw =
    'A line AB 25mm is parallel to the VP and perpendicular to the HP. Point A is 35mm above the HP and 20mm in front of the VP. B is 10 mm above the HP.';
  const solved = solveNormalizedModel(parseTextToNormalizedModel(normalizeMasterOcrText(raw), 'OCR'));
  const preview = buildLineParameterPreview(solved, solved.candidate_solutions[0] || null);
  assert.equal(preview.canApply, true);
  assert.ok(!preview.given.some((r) => r.key === 'inclination_hp_deg'), 'Derived theta=90 must not be in Given');
  const thetaRow = preview.calculated.find((r) => r.key === 'inclination_hp_deg');
  assert.ok(thetaRow && thetaRow.isDetermined && thetaRow.value === '90');
});

// 3. Incomplete question shows available Given parameters, "Not determined" calculated values, and blocks Apply
test('3. underdetermined question keeps preview visible with Not determined values and blocks Apply', () => {
  const raw = 'A line AB 70 mm long is inclined at 30° to the HP.';
  const solved = solveNormalizedModel(parseTextToNormalizedModel(normalizeMasterOcrText(raw), 'OCR'));
  assert.equal(solved.validation_status, 'UNDERDETERMINED');
  assert.equal(solved.candidate_solutions.length, 0);

  const preview = buildLineParameterPreview(solved, null);
  assert.equal(preview.canApply, false);
  assert.ok(preview.blockReason && preview.blockReason.length > 0);
  assert.ok(preview.given.some((r) => r.key === 'true_length_mm' && r.value === '70'));
  assert.ok(preview.given.some((r) => r.key === 'inclination_hp_deg' && r.value === '30'));

  const depRow = preview.calculated.find((r) => r.key === 'dep_projector_distance_mm');
  const phiRow = preview.calculated.find((r) => r.key === 'inclination_vp_deg');
  assert.equal(depRow?.value, 'Not determined');
  assert.equal(depRow?.isDetermined, false);
  assert.equal(phiRow?.value, 'Not determined');
  assert.equal(phiRow?.isDetermined, false);
});

// 4. Contradictory constraints block Apply and do not emit calculated geometry
test('4. contradictory constraints show Given parameters, Not determined calculated values, and block Apply', () => {
  const raw = 'A line AB 50 mm long has top view length 70 mm.';
  const solved = solveNormalizedModel(parseTextToNormalizedModel(normalizeMasterOcrText(raw), 'OCR'));
  assert.equal(solved.validation_status, 'INCONSISTENT_CONSTRAINTS');

  const preview = buildLineParameterPreview(solved, null);
  assert.equal(preview.canApply, false);
  assert.ok(preview.blockReason && preview.blockReason.length > 0);
  assert.ok(preview.given.some((r) => r.key === 'true_length_mm' && r.value === '50'));
  assert.ok(preview.given.some((r) => r.key === 'top_view_length_mm' && r.value === '70'));
  assert.ok(preview.calculated.every((r) => !r.isDetermined));
});

// 5. Ambiguous OCR surfaces unresolved candidates and blocks Apply
test('5. uncertain OCR surfaces unresolved candidate group and blocks Apply', () => {
  const raw = 'A line AB 70 or 78 mm long is inclined at 30° to HP.';
  const solved = solveNormalizedModel(parseTextToNormalizedModel(normalizeMasterOcrText(raw), 'OCR'));
  assert.equal(solved.validation_status, 'UNCERTAIN_OCR');

  const preview = buildLineParameterPreview(solved, null);
  assert.equal(preview.canApply, false);
  assert.ok(preview.ocrCandidates.length >= 1, 'Expected unresolved OCR candidates');
  assert.ok(preview.ocrCandidates[0].candidates.includes('70'));
  assert.ok(preview.ocrCandidates[0].candidates.includes('78'));
});

// 6. Unplaced intrinsic solution exposes derived magnitudes while still blocking Apply
test('6. unplaced TL=100, TV=60, FV=80 shows derived DEP=0 under Calculated and blocks Apply', () => {
  const raw = 'A 100 mm line has a top-view length of 60 mm and a front-view length of 80 mm.';
  const solved = solveNormalizedModel(parseTextToNormalizedModel(normalizeMasterOcrText(raw), 'OCR'));
  assert.equal(solved.validation_status, 'MULTIPLE_SOLUTIONS');
  assert.equal(solved.candidate_solutions.length, 0);

  const preview = buildLineParameterPreview(solved, null);
  assert.equal(preview.canApply, false);
  const depRow = preview.calculated.find((r) => r.key === 'dep_projector_distance_mm');
  assert.ok(depRow && depRow.isDetermined && depRow.value === '0' && depRow.status === 'Derived');
});

// 7. Verified multi-branch solution allows selecting and applying each verified candidate
test('7. multi-branch solution with explicit A enables Apply for each branch', () => {
  const raw =
    'A line AB has front view 50 mm, top view 40 mm, distance between end projectors 30 mm. End A is 20 mm above HP and 15 mm in front of VP.';
  const solved = solveNormalizedModel(parseTextToNormalizedModel(normalizeMasterOcrText(raw), 'OCR'));
  assert.equal(solved.validation_status, 'MULTIPLE_SOLUTIONS');
  assert.ok(solved.candidate_solutions.length > 1);

  for (const cand of solved.candidate_solutions) {
    const preview = buildLineParameterPreview(solved, cand);
    assert.equal(preview.canApply, true);
    assert.ok(preview.calculated.find((r) => r.key === 'true_length_mm')?.isDetermined);
  }
});

// 8. Rescan/edit transition updates preview from invalid -> valid
test('8. correcting text from inconsistent to valid updates preview cleanly', () => {
  const bad = solveNormalizedModel(
    parseTextToNormalizedModel(normalizeMasterOcrText('A line AB 50 mm long has front view 80 mm.'), 'CLIPBOARD')
  );
  assert.equal(buildLineParameterPreview(bad, null).canApply, false);

  const fixed = solveNormalizedModel(
    parseTextToNormalizedModel(
      normalizeMasterOcrText(
        'A line AB 80 mm long is inclined at 30° to HP and parallel to VP. End A is 20 mm above HP and 15 mm in front of VP.'
      ),
      'CLIPBOARD'
    )
  );
  assert.equal(fixed.validation_status, 'VALID');
  const preview = buildLineParameterPreview(fixed, fixed.candidate_solutions[0]);
  assert.equal(preview.canApply, true);
  assert.ok(preview.given.some((r) => r.source === 'Text'));
});

// 9. Exact screenshot OCR problem: plural "distances between end projectors of the line is 50mm" + line breaks
test('9. screenshot problem extracts DEP=50 (not TL=50), solves all unknowns, and enables Apply/Plot', () => {
  const raw =
    '1. End A of a line AB is 15mm above HP & 20mm in front of VP while its end B is 50mm\nabove HP and 75mm in front of VP. The distances between end projectors of the line is\n50mm. Draw projections of the line and find its true length and true inclination with the\nprincipal planes. Also mark its traces.';
  const solved = solveNormalizedModel(parseTextToNormalizedModel(normalizeMasterOcrText(raw), 'OCR'));
  assert.equal(solved.validation_status, 'VALID');
  assert.equal(solved.solution_count, 1);
  assert.equal(solved.true_length_mm, null, 'TL must NOT be stolen from DEP phrase');
  assert.equal(solved.dep_projector_distance_mm, 50, 'DEP must be parsed from plural distances phrase');
  assert.equal(solved.endpoint_A.z, 15);
  assert.equal(solved.endpoint_A.y, 20);
  assert.equal(solved.endpoint_B.z, 50);
  assert.equal(solved.endpoint_B.y, 75);

  const preview = buildLineParameterPreview(solved, solved.candidate_solutions[0]);
  assert.equal(preview.canApply, true);
  assert.ok(!preview.given.some((r) => r.key === 'true_length_mm'), 'TL is asked for, not given');
  assert.ok(preview.given.some((r) => r.key === 'dep_projector_distance_mm' && r.value === '50'));
  assert.ok(preview.given.some((r) => r.key === 'endpoint_B.y' && r.value.startsWith('75')));

  const tl = preview.calculated.find((r) => r.key === 'true_length_mm');
  const fv = preview.calculated.find((r) => r.key === 'front_view_length_mm');
  const tv = preview.calculated.find((r) => r.key === 'top_view_length_mm');
  const theta = preview.calculated.find((r) => r.key === 'inclination_hp_deg');
  const phi = preview.calculated.find((r) => r.key === 'inclination_vp_deg');
  const ht = preview.calculated.find((r) => r.key === 'trace.ht');
  const vt = preview.calculated.find((r) => r.key === 'trace.vt');

  assert.equal(tl?.value, '82.16');
  assert.equal(tl?.status, 'Derived');
  assert.equal(fv?.value, '61.03');
  assert.equal(tv?.value, '74.33');
  assert.equal(theta?.value, '25.21');
  assert.equal(phi?.value, '42.02');
  assert.ok(ht?.isDetermined && vt?.isDetermined);

  const lineInput = solved.candidate_solutions[0].input;
  assert.equal(lineInput.mode, 'END_POINTS');
  assert.equal(lineInput.dep, 50);
  assert.equal(lineInput.endA.distanceHp, 15);
  assert.equal(lineInput.endA.distanceVp, 20);
  assert.equal(lineInput.endB.distanceHp, 50);
  assert.equal(lineInput.endB.distanceVp, 75);
});

console.log(`${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
