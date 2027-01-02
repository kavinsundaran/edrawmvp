import type { LineProblemInput, ComputedLine } from '../types/lines.ts';
import { computeLineProjection } from './linesMath.ts';

export type PythonPoint = {
  x: number;
  y: number;
  z: number;
};

export type PythonAdapterPayload = {
  geometry: {
    point_A: PythonPoint;
    point_B: PythonPoint;
    displacements: { dx: number; dy: number; dz: number };
    drawing_ready: boolean;
  };
  traces: {
    horizontal_trace: { status: string; point: PythonPoint | null };
    vertical_trace: { status: string; point: PythonPoint | null };
  };
};

const closeEnough = (a: number, b: number, tolerance = 0.02) =>
  Math.abs(a - b) <= tolerance;

/**
 * Converts validated Python straight-line geometry into the app's
 * canonical ComputedLine using the existing deterministic geometry engine.
 *
 * This adapter does not replace the frontend solver or renderer.
 */
export function pythonGeometryToComputedLine(
  payload: PythonAdapterPayload,
): ComputedLine {
  const { geometry, traces } = payload;

  if (!geometry.drawing_ready) {
    throw new Error('Python geometry is not ready for drawing.');
  }

  const { point_A: A, point_B: B, displacements } = geometry;

  // Reject malformed coordinates before invoking the frontend solver.
  const coordinates = [
    A.x, A.y, A.z, B.x, B.y, B.z,
    displacements.dx, displacements.dy, displacements.dz,
  ];

  if (!coordinates.every(Number.isFinite)) {
    throw new Error('Python geometry contains non-finite coordinates.');
  }

  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const dz = B.z - A.z;

  if (
    !closeEnough(dx, displacements.dx) ||
    !closeEnough(dy, displacements.dy) ||
    !closeEnough(dz, displacements.dz)
  ) {
    throw new Error('Python endpoints and displacements disagree.');
  }

  const trueLength = Math.hypot(dx, dy, dz);
  if (trueLength <= 0) {
    throw new Error('A line must have positive length.');
  }

  const thetaDeg =
    Math.asin(Math.min(1, Math.abs(dz) / trueLength)) * 180 / Math.PI;
  const phiDeg =
    Math.asin(Math.min(1, Math.abs(dy) / trueLength)) * 180 / Math.PI;

  const endBQuadrant: LineProblemInput['endBQuadrant'] =
    dz >= 0
      ? dy >= 0 ? 'ABOVE_FRONT' : 'ABOVE_BEHIND'
      : dy >= 0 ? 'BELOW_FRONT' : 'BELOW_BEHIND';

  const input: LineProblemInput = {
    mode: 'TRUE_LENGTH_ANGLES',
    nameA: 'A',
    nameB: 'B',
    color: '#2563eb',

    endA: {
      name: 'A',
      hpRelation: A.z > 0 ? 'ABOVE' : A.z < 0 ? 'BELOW' : 'ON',
      distanceHp: Math.abs(A.z),
      vpRelation: A.y > 0 ? 'IN_FRONT' : A.y < 0 ? 'BEHIND' : 'ON',
      distanceVp: Math.abs(A.y),
    },

    // Required by the current input type; unused in TRUE_LENGTH_ANGLES mode.
    endB: {
      name: 'B',
      hpRelation: B.z > 0 ? 'ABOVE' : B.z < 0 ? 'BELOW' : 'ON',
      distanceHp: Math.abs(B.z),
      vpRelation: B.y > 0 ? 'IN_FRONT' : B.y < 0 ? 'BEHIND' : 'ON',
      distanceVp: Math.abs(B.y),
    },

    dep: Math.abs(dx),
    trueLength,
    thetaDeg,
    phiDeg,
    endBQuadrant,
  };

  const computed = computeLineProjection(input);

  // Guard against accidental convention or mapping changes.
  const expected = [
    [computed.xA, A.x],
    [computed.yA, A.y],
    [computed.zA, A.z],
    [computed.xB, B.x],
    [computed.yB, B.y],
    [computed.zB, B.z],
  ];

  if (expected.some(([actual, wanted]) =>
    !closeEnough(actual!, wanted!)
  )) {
    throw new Error(
      'Frontend geometry differs from Python geometry. Check coordinate conventions.',
    );
  }

  // Python trace status is authoritative for existence.
  // Do not allow the frontend's zero-coordinate placeholder to become a real trace.
  if (
    traces.horizontal_trace.status === 'parallel_to_hp_no_finite_trace' &&
    computed.ht.exists
  ) {
    throw new Error('Trace mismatch: Python reports no finite HT.');
  }

  if (
    traces.vertical_trace.status === 'parallel_to_vp_no_finite_trace' &&
    computed.vt.exists
  ) {
    throw new Error('Trace mismatch: Python reports no finite VT.');
  }

  return computed;
}
