/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import { probeSymPyRuntime, runSymPySolver } from '../server/sympyBridge.ts';

async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  console.log(`PASS: ${name}`);
}

await test('bridge rejects malformed payload without spawning python', async () => {
  const { httpStatus, result } = await runSymPySolver(null);
  assert.equal(httpStatus, 400);
  assert.equal(result.status, 'rejected');
  assert.equal(result.ready_for_geometry, false);
});

await test('bridge rejects payload when validation.ready_for_solver is false', async () => {
  const { httpStatus, result } = await runSymPySolver({
    solver_schema: { object_type: 'LINE', true_length_mm: 80 },
    validation: { ready_for_solver: false, warnings: ['Unresolved ambiguity'] },
  });
  assert.equal(httpStatus, 422);
  assert.equal(result.status, 'rejected');
  assert.equal(result.ready_for_geometry, false);
});

await test('bridge rejects unsupported problem types cleanly', async () => {
  const { httpStatus, result } = await runSymPySolver({
    solver_schema: { object_type: 'SOLID' },
    validation: { ready_for_solver: true },
  });
  assert.equal(httpStatus, 422);
  assert.equal(result.status, 'unsupported');
  assert.equal(result.problem_type, 'SOLID');
});

await test('bridge rejects invalid length unit and zero length via python gate', async () => {
  const badUnit = await runSymPySolver({
    solver_schema: { object_type: 'LINE', true_length_mm: 80 },
    validation: { ready_for_solver: true },
    units: { length: 'cm', angle: 'deg' },
  });
  assert.equal(badUnit.httpStatus, 422);
  assert.equal(badUnit.result.status, 'rejected');

  const zeroLen = await runSymPySolver({
    solver_schema: { object_type: 'LINE', true_length_mm: 0 },
    validation: { ready_for_solver: true },
  });
  assert.equal(zeroLen.httpStatus, 422);
  assert.equal(zeroLen.result.status, 'rejected');
});

await test('bridge honestly reports runtime_unavailable or solves with SymPy', async () => {
  const probe = await probeSymPyRuntime();
  const { httpStatus, result } = await runSymPySolver({
    solver_schema: {
      object_type: 'LINE',
      true_length_mm: 80,
      theta_hp_deg: 30,
      phi_vp_deg: 45,
      p_above_hp_mm: 15,
      p_in_front_of_vp_mm: 10,
    },
    validation: { ready_for_solver: true },
  });

  if (probe.sympy_available) {
    assert.equal(httpStatus, 200);
    assert.equal(result.status, 'solved');
    assert.equal(result.ready_for_geometry, true);
    assert.equal(result.calculated_parameters.dep_projector_distance_mm, 40);
  } else {
    assert.equal(httpStatus, 503);
    assert.equal(result.status, 'runtime_unavailable');
    assert.equal(result.ready_for_geometry, false);
    assert.ok(Array.isArray(result.hosting_options) && result.hosting_options.length > 0);
  }
});

console.log('ALL 5 SYMPY BRIDGE TESTS PASSED.');
