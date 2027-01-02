/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import {
  pythonGeometryToComputedLine,
  type PythonAdapterPayload,
} from '../src/utils/linesMathPythonAdapter.ts';

let passed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: unknown) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

function assertClose(actual: number, expected: number, tol: number, label: string) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected} ± ${tol}, got ${actual}`,
  );
}

console.log('Running linesMathPythonAdapter tests...\n');

const samplePayload: PythonAdapterPayload = {
  geometry: {
    point_A: { x: 0, y: 25, z: 30 },
    point_B: { x: 38.302222, y: 25, z: 62.13938 },
    displacements: { dx: 38.302222, dy: 0, dz: 32.13938 },
    drawing_ready: true,
  },
  traces: {
    horizontal_trace: {
      status: 'finite',
      point: { x: -35.75261, y: 25, z: 0 },
    },
    vertical_trace: {
      status: 'parallel_to_vp_no_finite_trace',
      point: null,
    },
  },
};

test('converts sample Python straight-line output into a valid ComputedLine', () => {
  const computed = pythonGeometryToComputedLine(samplePayload);

  // Endpoints
  assertClose(computed.xA, 0, 1e-4, 'xA');
  assertClose(computed.yA, 25, 1e-4, 'yA');
  assertClose(computed.zA, 30, 1e-4, 'zA');
  assertClose(computed.xB, 38.302222, 1e-4, 'xB');
  assertClose(computed.yB, 25, 1e-4, 'yB');
  assertClose(computed.zB, 62.13938, 1e-4, 'zB');

  // Lengths & inclinations
  assertClose(computed.trueLength, 50, 1e-3, 'trueLength');
  assertClose(computed.frontViewLength, 50, 1e-3, 'frontViewLength');
  assertClose(computed.topViewLength, 38.302222, 1e-3, 'topViewLength');
  assertClose(computed.dep, 38.302222, 1e-3, 'dep');
  assertClose(computed.thetaDeg, 40, 1e-2, 'thetaDeg');
  assertClose(computed.phiDeg, 0, 1e-3, 'phiDeg');
  assert.equal(computed.orientation, 'INCLINED_HP_PARALLEL_VP');
  assert.equal(computed.calculations.validAngleSum, true);

  // Traces
  assert.equal(computed.ht.exists, true, 'Expected a finite horizontal trace');
  assert.ok(Number.isFinite(computed.ht.x), 'Expected finite HT x');
  assert.ok(Number.isFinite(computed.ht.y), 'Expected finite HT y');
  assert.ok(Number.isFinite(computed.ht.z), 'Expected finite HT z');
  assertClose(computed.ht.x, -35.75261, 1e-3, 'ht.x');
  assertClose(computed.ht.y, 25, 1e-3, 'ht.y');
  assertClose(computed.ht.z, 0, 1e-6, 'ht.z');

  assert.equal(computed.vt.exists, false, 'Expected no finite vertical trace');

  // Renderer contract fields consumed by LineThreeDView
  assert.equal(computed.nameA, 'A');
  assert.equal(computed.nameB, 'B');
  assert.ok(computed.aFront.label.length > 0);
  assert.ok(computed.bFront.label.length > 0);
  assert.ok(computed.aTop.label.length > 0);
  assert.ok(computed.bTop.label.length > 0);
});

test('rejects geometry when drawing_ready is false', () => {
  assert.throws(
    () =>
      pythonGeometryToComputedLine({
        ...samplePayload,
        geometry: { ...samplePayload.geometry, drawing_ready: false },
      }),
    /not ready for drawing/i,
  );
});

test('rejects mismatched endpoints and displacements', () => {
  assert.throws(
    () =>
      pythonGeometryToComputedLine({
        ...samplePayload,
        geometry: {
          ...samplePayload.geometry,
          displacements: { dx: 99, dy: 0, dz: 32.13938 },
        },
      }),
    /disagree/i,
  );
});

test('rejects non-finite coordinates and zero-length lines', () => {
  assert.throws(
    () =>
      pythonGeometryToComputedLine({
        ...samplePayload,
        geometry: {
          ...samplePayload.geometry,
          point_B: { x: Number.NaN, y: 25, z: 62.13938 },
        },
      }),
    /non-finite/i,
  );

  assert.throws(
    () =>
      pythonGeometryToComputedLine({
        geometry: {
          point_A: { x: 0, y: 25, z: 30 },
          point_B: { x: 0, y: 25, z: 30 },
          displacements: { dx: 0, dy: 0, dz: 0 },
          drawing_ready: true,
        },
        traces: {
          horizontal_trace: { status: 'parallel_to_hp_no_finite_trace', point: null },
          vertical_trace: { status: 'parallel_to_vp_no_finite_trace', point: null },
        },
      }),
    /positive length/i,
  );
});

test('rejects trace status mismatch when Python reports no finite HT', () => {
  assert.throws(
    () =>
      pythonGeometryToComputedLine({
        ...samplePayload,
        traces: {
          horizontal_trace: { status: 'parallel_to_hp_no_finite_trace', point: null },
          vertical_trace: { status: 'parallel_to_vp_no_finite_trace', point: null },
        },
      }),
    /no finite HT/i,
  );
});

console.log(`\nDone: ${passed} passed.`);
