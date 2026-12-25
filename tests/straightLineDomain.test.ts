/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {
  buildConservativeNormalization,
  detectSuspiciousTokens,
  interpretStraightLineDomain,
  validateStraightLineMath,
} from '../src/utils/batchOcr/straightLineDomainKnowledge.ts';

let passed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: any) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err?.message || err}`);
    process.exitCode = 1;
  }
}

console.log('Running Straight-Line Projection Domain Knowledge tests...\n');

// 1. Vocabulary variants
test('recognizes engineering vocabulary variants (H.P., V.P., X-Y, Elevation, Plan, HT, VT, TL)', () => {
  const raw = 'A straight line AB has T.L. 75 mm. Its Elevation is 60 mm and Plan is 55 mm relative to H.P., V.P., X-Y, HT and VT.';
  const res = buildConservativeNormalization(raw);
  const canon = new Set(res.vocabularyHits.map((h) => h.canonical));
  for (const key of ['TL', 'FV', 'TV', 'HP', 'VP', 'XY', 'HT', 'VT']) {
    assert.ok(canon.has(key), `Expected vocabulary hit for ${key}, got ${Array.from(canon).join(',')}`);
  }
  // Raw text untouched
  assert.ok(res.normalizedText.includes('HP'));
  assert.ok(res.normalizedText.includes('VP'));
  assert.ok(res.normalizedText.includes('XY'));
  assert.ok(res.normalizedText.includes('75mm'));
});

// 2. Ambiguous degree / symbol / digit confusions
test('flags 30O and 300 in angle context without mutating raw or normalized numbers', () => {
  const r1 = interpretStraightLineDomain('Line AB 80mm long is inclined at 30O to HP.');
  assert.equal(r1.status, 'AMBIGUOUS');
  assert.ok(r1.suspicious_tokens.some((t) => t.category === 'degree_confusion' && t.raw === '30O'));
  assert.equal(r1.raw_text, 'Line AB 80mm long is inclined at 30O to HP.');
  assert.ok(r1.normalized_text.includes('30O'), 'Must NOT silently overwrite 30O in normalized_text');
  assert.ok(r1.proposed_corrections.some((c) => c.raw === '30O' && c.proposed === '30°' && c.status === 'needs_visual_check'));

  const r2 = interpretStraightLineDomain('Line AB 80mm long is inclined at 300 to VP.');
  assert.equal(r2.status, 'AMBIGUOUS');
  assert.ok(r2.suspicious_tokens.some((t) => t.category === 'degree_confusion' && t.raw === '300'));
});

test('flags O/0, I/l/1, S/5, decimal 2.5mm, negative sign, 251 m, plane label, and endpoint A/8 confusions', () => {
  const tokens = detectSuspiciousTokens(
    'Line A8 is 251 m long, offset 2Omm, 1Imm, 5Smm, height 2.5 mm, z = -20 mm, inclined to the P.'
  );
  const cats = new Set(tokens.map((t) => t.category));
  assert.ok(cats.has('char_digit_confusion'), 'Expected char_digit_confusion');
  assert.ok(cats.has('unit_confusion'), 'Expected unit_confusion for 251 m');
  assert.ok(cats.has('decimal_confusion'), 'Expected decimal_confusion for 2.5 mm');
  assert.ok(cats.has('sign_ambiguity'), 'Expected sign_ambiguity for -20 mm');
  assert.ok(cats.has('plane_view_confusion'), 'Expected plane_view_confusion for "to the P"');
  assert.ok(cats.has('endpoint_confusion'), 'Expected endpoint_confusion for A8');
});

// 3. Exact straight-line projection math laws
test('validates 3D triangle laws TL, TV, FV, sin/cos theta/phi accurately', () => {
  // dx=60, dy=40, dz=30 => TL = sqrt(3600+1600+900) = 78.102, TV = 72.111, FV = 67.082
  const mv = validateStraightLineMath({
    dx: 60,
    dy: 40,
    dz: 30,
    tl: 78.1,
    tv: 72.11,
    fv: 67.08,
    thetaDeg: 22.59,
    phiDeg: 30.81,
  });
  assert.equal(mv.valid, true, JSON.stringify(mv.issues));
  assert.ok(mv.computed.tlFromDeltas && Math.abs(mv.computed.tlFromDeltas - 78.102) < 0.05);
  assert.ok(mv.computed.tvFromDeltas && Math.abs(mv.computed.tvFromDeltas - 72.111) < 0.05);
  assert.ok(mv.computed.fvFromDeltas && Math.abs(mv.computed.fvFromDeltas - 67.082) < 0.05);
});

test('guards against zero TL division by zero', () => {
  const mv = validateStraightLineMath({ tl: 0, dz: 10, dy: 5 });
  assert.equal(mv.valid, false);
  assert.ok(mv.issues.some((i) => i.code === 'ZERO_TL_GUARD'));
  assert.equal(mv.computed.sinTheta, null);
  assert.equal(mv.computed.cosTheta, null);
});

test('rejects TV > TL and FV > TL', () => {
  const mv = validateStraightLineMath({ tl: 50, tv: 60, fv: 55 });
  assert.equal(mv.valid, false);
  assert.ok(mv.issues.some((i) => i.code === 'TV_EXCEEDS_TL'));
  assert.ok(mv.issues.some((i) => i.code === 'FV_EXCEEDS_TL'));
});

test('does NOT assume theta + phi = 90 deg, but rejects theta + phi > 90 deg', () => {
  const ok = validateStraightLineMath({ tl: 80, thetaDeg: 30, phiDeg: 45 });
  assert.equal(ok.valid, true, 'theta=30, phi=45 (sum=75) must be valid');

  const profile = validateStraightLineMath({ tl: 80, thetaDeg: 30, phiDeg: 60 });
  assert.equal(profile.valid, true, 'theta=30, phi=60 (sum=90) is a valid profile-plane line');
  assert.ok(profile.computed.boundaryCases.some((b) => b.includes('profile_plane_line')));

  const bad = validateStraightLineMath({ tl: 80, thetaDeg: 60, phiDeg: 45 });
  assert.equal(bad.valid, false, 'theta=60, phi=45 (sum=105) is impossible');
  assert.ok(bad.issues.some((i) => i.code === 'THETA_PLUS_PHI_EXCEEDS_90'));
});

test('handles 0° and 90° boundary cases and orientation conflicts', () => {
  const par = validateStraightLineMath({ tl: 60, thetaDeg: 0, parallelToHp: true, perpendicularToVp: true, phiDeg: 90 });
  assert.equal(par.valid, true);
  assert.ok(par.computed.boundaryCases.some((b) => b.includes('parallel_to_HP')));
  assert.ok(par.computed.boundaryCases.some((b) => b.includes('perpendicular_to_VP')));

  const conflict = validateStraightLineMath({ tl: 60, perpendicularToHp: true, thetaDeg: 30 });
  assert.equal(conflict.valid, false);
  assert.ok(conflict.issues.some((i) => i.code === 'PERP_HP_ANGLE_CONFLICT'));

  const dualPerp = validateStraightLineMath({ tl: 60, perpendicularToHp: true, perpendicularToVp: true });
  assert.equal(dualPerp.valid, false);
  assert.ok(dualPerp.issues.some((i) => i.code === 'CONTRADICTORY_DUAL_PERPENDICULAR'));
});

// 4. Ambiguity, Missing Ref Plane, Endpoint vs Delta, Diagram Conflict, and 5-way statuses
test('RESOLVED: clean complete straight-line question', () => {
  const res = interpretStraightLineDomain(
    'A line AB 25mm is parallel to the VP and perpendicular to the HP. Point A is 35mm above the HP and 20mm in front of the VP. B is 10 mm above the HP. Draw its projections.'
  );
  assert.equal(res.topic_detected, 'STRAIGHT_LINE');
  assert.equal(res.status, 'RESOLVED');
  assert.equal(res.extracted_parameters.tl, 25);
  assert.equal(res.extracted_parameters.endpointA?.z, 35);
  assert.equal(res.extracted_parameters.endpointA?.y, 20);
  assert.equal(res.extracted_parameters.endpointB?.z, 10);
  assert.equal(res.math_validation.valid, true);
});

test('AMBIGUOUS: missing reference plane ("inclined at 30 degrees")', () => {
  const res = interpretStraightLineDomain('Line AB 70mm long is inclined at 30 degrees. Draw projections.');
  assert.equal(res.status, 'AMBIGUOUS');
  assert.ok(res.ambiguities.some((a) => a.toLowerCase().includes('reference plane')));
});

test('AMBIGUOUS: ambiguous length phrasing ("line measures 80 mm")', () => {
  const res = interpretStraightLineDomain('A straight line measures 80 mm and is inclined at 30° to HP.');
  assert.equal(res.status, 'AMBIGUOUS');
  assert.ok(res.ambiguities.some((a) => a.toLowerCase().includes('ambiguous length')));
});

test('UNDERDETERMINED: does not confuse single endpoint distance ("A is 20 mm above HP") with delta or orientation', () => {
  const res = interpretStraightLineDomain('Line AB 75 mm long. End A is 20 mm above HP and 15 mm in front of VP.');
  assert.equal(res.status, 'UNDERDETERMINED');
  assert.equal(res.extracted_parameters.endpointA?.z, 20);
  assert.equal(res.extracted_parameters.endpointB, undefined);
});

test('INCONSISTENT: diagram observation conflicts with question text', () => {
  const res = interpretStraightLineDomain(
    'Line AB 75mm long is inclined at 30° to HP and 45° to VP.',
    { diagramObservations: { tl: 90, thetaDeg: 30 } }
  );
  assert.equal(res.status, 'INCONSISTENT');
  assert.ok(res.math_validation.issues.some((i) => i.code === 'DIAGRAM_TEXT_TL_CONFLICT'));
});

test('NEEDS_CLARIFICATION: blank or unreadable text', () => {
  const res = interpretStraightLineDomain('   ');
  assert.equal(res.status, 'NEEDS_CLARIFICATION');
});

console.log(`\nStraight-Line Domain Tests completed: ${passed} passed.`);
