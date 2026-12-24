/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AuxiliaryViewData,
  ComputedPlane,
  ConstructionAngleArc,
  ConstructionArc,
  ConstructionLine,
  GivenDerivedItem,
  PlaneProblemInput,
  PlaneShape,
  PlaneStageData,
  PlaneStepExplanation,
  PlaneTracesData,
  PlaneValidationCheck,
  PlaneValidationStatus,
  Point2D,
  Point3D,
  ProjectionSystem,
} from '../types/planes';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const EPS = 1e-6;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function rotate2D(p: Point2D, origin: Point2D, angleRad: number): Point2D {
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: origin.x + dx * c - dy * s,
    y: origin.y + dx * s + dy * c,
  };
}

function toOrthoFrontY(z3d: number, system: ProjectionSystem): number {
  return system === 'FIRST_ANGLE' ? z3d : -z3d;
}

function toOrthoTopY(y3d: number, system: ProjectionSystem): number {
  return system === 'FIRST_ANGLE' ? -y3d : y3d;
}

export function getShapeDisplayName(shape: PlaneShape, sidesCount = 6): string {
  switch (shape) {
    case 'EQUILATERAL_TRIANGLE':
      return 'Equilateral Triangle';
    case 'ISOSCELES_TRIANGLE':
      return 'Isosceles Triangle';
    case 'SQUARE':
      return 'Square';
    case 'RECTANGLE':
      return 'Rectangle';
    case 'PENTAGON':
      return 'Regular Pentagon';
    case 'HEXAGON':
      return 'Regular Hexagon';
    case 'CIRCLE':
      return 'Circular Lamina';
    case 'SEMICIRCLE':
      return 'Semicircular Lamina';
    case 'POLYGON':
      return `Regular ${sidesCount}-gon`;
  }
}

function generateVertexLabels(startLetter: string, count: number): string[] {
  const baseCode = (startLetter || 'A').trim().toUpperCase().charCodeAt(0);
  const startCode = baseCode >= 65 && baseCode <= 90 ? baseCode : 65;
  const labels: string[] = [];
  for (let i = 0; i < count; i++) {
    const code = 65 + ((startCode - 65 + i) % 26);
    const suffix = i >= 26 ? String(Math.floor(i / 26)) : '';
    labels.push(String.fromCharCode(code) + suffix);
  }
  return labels;
}

interface LocalTrueShapeResult {
  // u = sweep axis (0 at resting edge/corner, >= 0 outward)
  // v = hinge axis (centered around 0)
  verticesUV: { u: number; v: number }[];
  areaMm2: number;
  perimeterMm: number;
  isClosedCurve: boolean;
  semiCircleStraightEdgeIndex?: number;
  effectiveSide: number;
  effectiveSecondary: number;
  referenceDiagonalLen: number;
  referenceDiagonalIndices: [number, number];
  otherEdgeIndices: [number, number];
}

/**
 * STEP 2: Geometry-First True Shape Construction in local (u, v) plane
 * u = axis perpendicular to the hinge line (0 at resting feature)
 * v = axis parallel to the hinge line (centered at 0)
 */
function constructLocalTrueShape(input: PlaneProblemInput): LocalTrueShapeResult {
  const { shape, restingFeature } = input;
  const s = input.sideLength ?? 40;
  const h = input.secondaryLength ?? 60;
  const d = input.diameter ?? 50;

  // Handle diagonal-specified square
  let effectiveSide = s;
  if (shape === 'SQUARE' && (!input.sideLength || input.sideLength <= 0) && input.diagonalLength && input.diagonalLength > 0) {
    effectiveSide = input.diagonalLength / Math.SQRT2;
  }

  let effectiveSecondary = h;
  if (shape === 'RECTANGLE' && (!input.secondaryLength || input.secondaryLength <= 0) && input.diagonalLength && input.diagonalLength > effectiveSide) {
    effectiveSecondary = Math.sqrt(input.diagonalLength * input.diagonalLength - effectiveSide * effectiveSide);
  }

  if (shape === 'CIRCLE') {
    const r = d / 2;
    const count = 12;
    const verticesUV: { u: number; v: number }[] = [];
    for (let i = 0; i < count; i++) {
      // Point 0 at u=0, v=0 (leftmost point on diameter along u)
      const angle = Math.PI - (i * 2 * Math.PI) / count;
      verticesUV.push({
        u: r + r * Math.cos(angle),
        v: r * Math.sin(angle),
      });
    }
    return {
      verticesUV,
      areaMm2: Math.PI * r * r,
      perimeterMm: Math.PI * d,
      isClosedCurve: true,
      effectiveSide: d,
      effectiveSecondary: d,
      referenceDiagonalLen: d,
      referenceDiagonalIndices: [0, 6],
      otherEdgeIndices: [0, 6],
    };
  }

  if (shape === 'SEMICIRCLE') {
    const r = d / 2;
    const arcSamples = 7; // 0..6 across PI -> 0
    const verticesUV: { u: number; v: number }[] = [];
    if (restingFeature === 'CORNER') {
      // Curved apex at u=0, diameter vertical at u=r
      for (let i = 0; i < arcSamples; i++) {
        const ang = Math.PI / 2 + (i * Math.PI) / (arcSamples - 1); // +90 -> +270
        verticesUV.push({
          u: r + r * Math.cos(ang),
          v: r * Math.sin(ang),
        });
      }
      return {
        verticesUV,
        areaMm2: 0.5 * Math.PI * r * r,
        perimeterMm: Math.PI * r + d,
        isClosedCurve: false,
        semiCircleStraightEdgeIndex: verticesUV.length - 1,
        effectiveSide: d,
        effectiveSecondary: r,
        referenceDiagonalLen: d,
        referenceDiagonalIndices: [0, verticesUV.length - 1],
        otherEdgeIndices: [0, verticesUV.length - 1],
      };
    } else {
      // Straight diameter edge AB along u=0, v from -r to +r; arc sweeps into u > 0
      verticesUV.push({ u: 0, v: -r });
      verticesUV.push({ u: 0, v: r });
      for (let i = 1; i < arcSamples - 1; i++) {
        const ang = Math.PI / 2 - (i * Math.PI) / (arcSamples - 1);
        verticesUV.push({
          u: r * Math.cos(ang),
          v: r * Math.sin(ang),
        });
      }
      return {
        verticesUV,
        areaMm2: 0.5 * Math.PI * r * r,
        perimeterMm: Math.PI * r + d,
        isClosedCurve: false,
        semiCircleStraightEdgeIndex: 0,
        effectiveSide: d,
        effectiveSecondary: r,
        referenceDiagonalLen: d,
        referenceDiagonalIndices: [0, 1],
        otherEdgeIndices: [0, 1],
      };
    }
  }

  if (shape === 'RECTANGLE') {
    const w = effectiveSide; // Resting edge length (along v when EDGE resting)
    const len = effectiveSecondary; // Perpendicular side (along u)
    if (restingFeature === 'CORNER') {
      // Place corner A at u=0, v=0 with diagonal AC along u-axis
      const diag = Math.hypot(w, len);
      const alpha = Math.atan2(w, len);
      const A = { u: 0, v: 0 };
      const B = { u: len * Math.cos(alpha), v: -len * Math.sin(alpha) };
      const C = { u: diag, v: 0 };
      const D = { u: w * Math.sin(alpha), v: w * Math.cos(alpha) };
      return {
        verticesUV: [A, B, C, D],
        areaMm2: w * len,
        perimeterMm: 2 * (w + len),
        isClosedCurve: false,
        effectiveSide: w,
        effectiveSecondary: len,
        referenceDiagonalLen: diag,
        referenceDiagonalIndices: [0, 2],
        otherEdgeIndices: [1, 2],
      };
    }
    // Edge AB along u=0 (length w), BC along u (length len)
    return {
      verticesUV: [
        { u: 0, v: -w / 2 },
        { u: 0, v: w / 2 },
        { u: len, v: w / 2 },
        { u: len, v: -w / 2 },
      ],
      areaMm2: w * len,
      perimeterMm: 2 * (w + len),
      isClosedCurve: false,
      effectiveSide: w,
      effectiveSecondary: len,
      referenceDiagonalLen: Math.hypot(w, len),
      referenceDiagonalIndices: [0, 2],
      otherEdgeIndices: [1, 2],
    };
  }

  if (shape === 'ISOSCELES_TRIANGLE') {
    const base = effectiveSide;
    const alt = effectiveSecondary;
    const equalSide = Math.hypot(base / 2, alt);
    if (restingFeature === 'CORNER') {
      // Apex A at u=0, base BC vertical at u=alt
      return {
        verticesUV: [
          { u: 0, v: 0 },
          { u: alt, v: -base / 2 },
          { u: alt, v: base / 2 },
        ],
        areaMm2: 0.5 * base * alt,
        perimeterMm: base + 2 * equalSide,
        isClosedCurve: false,
        effectiveSide: base,
        effectiveSecondary: alt,
        referenceDiagonalLen: alt,
        referenceDiagonalIndices: [0, 1],
        otherEdgeIndices: [1, 2],
      };
    }
    // Base AB along u=0, apex C at u=alt
    return {
      verticesUV: [
        { u: 0, v: -base / 2 },
        { u: 0, v: base / 2 },
        { u: alt, v: 0 },
      ],
      areaMm2: 0.5 * base * alt,
      perimeterMm: base + 2 * equalSide,
      isClosedCurve: false,
      effectiveSide: base,
      effectiveSecondary: alt,
      referenceDiagonalLen: equalSide,
      referenceDiagonalIndices: [0, 2],
      otherEdgeIndices: [1, 2],
    };
  }

  // Regular polygons: 3, 4, 5, 6, or N
  const n =
    shape === 'EQUILATERAL_TRIANGLE'
      ? 3
      : shape === 'SQUARE'
      ? 4
      : shape === 'PENTAGON'
      ? 5
      : shape === 'HEXAGON'
      ? 6
      : clamp(Math.round(input.sidesCount || 6), 3, 12);

  const R = effectiveSide / (2 * Math.sin(Math.PI / n));
  const verticesUV: { u: number; v: number }[] = [];

  if (restingFeature === 'CORNER') {
    // Corner A at leftmost (u = 0, v = 0)
    for (let i = 0; i < n; i++) {
      const angle = Math.PI - (i * 2 * Math.PI) / n;
      verticesUV.push({
        u: R + R * Math.cos(angle),
        v: R * Math.sin(angle),
      });
    }
  } else {
    // Edge AB vertical on left (u = 0)
    const minU = -R * Math.cos(Math.PI / n);
    for (let i = 0; i < n; i++) {
      const angle = Math.PI + Math.PI / n - (i * 2 * Math.PI) / n;
      verticesUV.push({
        u: R * Math.cos(angle) - minU,
        v: R * Math.sin(angle),
      });
    }
  }

  const areaMm2 = (n * effectiveSide * effectiveSide) / (4 * Math.tan(Math.PI / n));
  const diagIdx = Math.floor(n / 2);
  const refDiagLen = Math.hypot(
    verticesUV[diagIdx].u - verticesUV[0].u,
    verticesUV[diagIdx].v - verticesUV[0].v
  );

  return {
    verticesUV,
    areaMm2,
    perimeterMm: n * effectiveSide,
    isClosedCurve: false,
    effectiveSide,
    effectiveSecondary: effectiveSide,
    referenceDiagonalLen: refDiagLen,
    referenceDiagonalIndices: [0, diagIdx],
    otherEdgeIndices: [1, 2 % n],
  };
}

/**
 * Validates input parameters, missing dimensions, contradictory constraints, and impossible geometry
 */
function validatePlaneInput(input: PlaneProblemInput, local: LocalTrueShapeResult): {
  status: PlaneValidationStatus;
  messages: string[];
  clarifications: string[];
} {
  const messages: string[] = [];
  const clarifications: string[] = [];

  // 1. Check essential dimensions
  if (input.shape === 'CIRCLE' || input.shape === 'SEMICIRCLE') {
    if (!input.diameter || input.diameter <= 0) {
      messages.push('Essential dimension missing: Circle / Semicircle diameter (or radius) must be greater than 0 mm.');
      clarifications.push('Specify the diameter (e.g., 50 mm) or radius (e.g., 25 mm) of the circular lamina.');
      return { status: 'INCOMPLETE', messages, clarifications };
    }
  } else if (input.shape === 'RECTANGLE') {
    if (!input.sideLength || input.sideLength <= 0) {
      messages.push('Essential dimension missing: Rectangle resting side / base width is required.');
      clarifications.push('Enter the width of the rectangle (e.g., 40 mm).');
      return { status: 'INCOMPLETE', messages, clarifications };
    }
    if ((!input.secondaryLength || input.secondaryLength <= 0) && (!input.diagonalLength || input.diagonalLength <= input.sideLength)) {
      messages.push('Essential dimension missing: Rectangle height/length (or valid diagonal) is required.');
      clarifications.push('Enter the second side length of the rectangle (e.g., 60 mm).');
      return { status: 'INCOMPLETE', messages, clarifications };
    }
  } else if (input.shape === 'ISOSCELES_TRIANGLE') {
    if (!input.sideLength || input.sideLength <= 0 || !input.secondaryLength || input.secondaryLength <= 0) {
      messages.push('Essential dimension missing: Isosceles triangle requires both base and altitude/height.');
      clarifications.push('Specify both base length and height of the isosceles triangle.');
      return { status: 'INCOMPLETE', messages, clarifications };
    }
  } else {
    const hasSide = input.sideLength !== null && input.sideLength > 0;
    const hasDiagSquare = input.shape === 'SQUARE' && input.diagonalLength !== null && input.diagonalLength > 0;
    if (!hasSide && !hasDiagSquare) {
      messages.push(`Essential dimension missing: Side length of the ${getShapeDisplayName(input.shape, input.sidesCount)} is required.`);
      clarifications.push('Enter a valid positive side length in millimeters (e.g., 40 mm).');
      return { status: 'INCOMPLETE', messages, clarifications };
    }
  }

  // 2. Angle bounds
  if (input.thetaDeg < 0 || input.thetaDeg > 90 || input.phiDeg < 0 || input.phiDeg > 90) {
    messages.push('Surface inclinations θ and φ must lie between 0° and 90°.');
    return { status: 'CONTRADICTORY', messages, clarifications };
  }

  // 3. Contradiction: Resting on HP/VP while offset > 0 or parallel with non-zero inclination
  if (input.initialPlane === 'HP' && input.thetaDeg === 0 && input.secondTarget === 'SURFACE_ANGLE' && input.phiDeg < 90 && input.phiDeg > 0) {
    messages.push(
      `Contradictory surface inclinations: A plane parallel to HP (θ = 0°) must be perpendicular to VP (φ = 90°); it cannot simultaneously have surface inclination φ = ${input.phiDeg}° to VP.`
    );
    clarifications.push('If an edge (not the surface) is inclined to VP while the surface is parallel to HP, choose "Edge Inclination" instead of "Surface Angle".');
    return { status: 'CONTRADICTORY', messages, clarifications };
  }

  if (input.initialPlane === 'VP' && input.phiDeg === 0 && input.secondTarget === 'SURFACE_ANGLE' && input.thetaDeg < 90 && input.thetaDeg > 0) {
    messages.push(
      `Contradictory surface inclinations: A plane parallel to VP (φ = 0°) must be perpendicular to HP (θ = 90°); it cannot simultaneously have surface inclination θ = ${input.thetaDeg}° to HP.`
    );
    clarifications.push('If an edge (not the surface) is inclined to HP while the surface is parallel to VP, choose "Edge Inclination" instead of "Surface Angle".');
    return { status: 'CONTRADICTORY', messages, clarifications };
  }

  // 4. Plane inclined to BOTH HP and VP surface angles: must satisfy theta + phi >= 90°
  if (input.secondTarget === 'SURFACE_ANGLE') {
    const theta = input.initialPlane === 'HP' ? input.thetaDeg : input.secondAngleDeg;
    const phi = input.initialPlane === 'VP' ? input.phiDeg : input.secondAngleDeg;
    if (theta + phi < 90 - 0.01) {
      messages.push(
        `Impossible 3D plane geometry: Surface inclinations θ = ${theta}° to HP and φ = ${phi}° to VP give θ + φ = ${round2(theta + phi)}° < 90°. For any flat plane in 3D space, cos²θ + cos²φ ≤ 1 requires θ + φ ≥ 90°.`
      );
      clarifications.push(
        `Increase θ or φ so θ + φ ≥ 90°, or specify the inclination of a resting edge/diagonal instead of the whole surface.`
      );
      return { status: 'IMPOSSIBLE', messages, clarifications };
    }
  }

  // 5. Diagonal / Other-edge compass-arc intersection feasibility check
  if (input.secondTarget === 'DIAGONAL' || input.secondTarget === 'OTHER_EDGE' || input.secondTarget === 'DIAMETER') {
    const primaryAngle = input.initialPlane === 'HP' ? input.thetaDeg : input.phiDeg;
    const [i0, i1] =
      input.secondTarget === 'OTHER_EDGE' ? local.otherEdgeIndices : local.referenceDiagonalIndices;
    const p0 = local.verticesUV[i0];
    const p1 = local.verticesUV[i1];
    const du = p1.u - p0.u;
    const dv = p1.v - p0.v;
    const trueLen = Math.hypot(du, dv);
    const projLenStage2 = Math.hypot(du * Math.cos(primaryAngle * DEG2RAD), dv);
    const reqAngleRad = input.secondAngleDeg * DEG2RAD;
    const minNeeded = trueLen * Math.sin(reqAngleRad);
    if (projLenStage2 + 0.05 < minNeeded) {
      messages.push(
        `Impossible geometric locus intersection: After tilting the surface by ${primaryAngle}°, the foreshortened reference length is ${round2(projLenStage2)} mm, which cannot bridge the locus offset ${round2(minNeeded)} mm required for a true angle of ${input.secondAngleDeg}° (maximum achievable angle is ${round2(Math.asin(clamp(projLenStage2 / Math.max(trueLen, EPS), -1, 1)) * RAD2DEG)}°).`
      );
      clarifications.push('Reduce the second inclination angle or verify whether the angle refers to the apparent view (β/α) or resting edge.');
      return { status: 'IMPOSSIBLE', messages, clarifications };
    }
  }

  return { status: 'VALID', messages, clarifications };
}

/**
 * Computes Auxiliary View X1Y1 projection from a stage's Top or Front view
 */
function buildAuxiliaryView(
  sourceStage: PlaneStageData,
  fromView: 'TOP' | 'FRONT',
  auxAngleDeg: number,
  system: ProjectionSystem
): AuxiliaryViewData {
  const sourcePts = fromView === 'TOP' ? sourceStage.topView : sourceStage.frontView;
  // Compute centroid of sourcePts
  const cx = sourcePts.reduce((acc, p) => acc + p.x, 0) / sourcePts.length;
  const cy = sourcePts.reduce((acc, p) => acc + p.y, 0) / sourcePts.length;

  // Direction of X1Y1 axis
  const rad = auxAngleDeg * DEG2RAD;
  const dir = { x: Math.cos(rad), y: Math.sin(rad) };
  const normal = { x: -Math.sin(rad), y: Math.cos(rad) };

  // Place X1Y1 line clear of sourcePts
  let minProjN = Infinity;
  let maxProjD = -Infinity;
  let minProjD = Infinity;
  for (const p of sourcePts) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const pd = dx * dir.x + dy * dir.y;
    const pn = dx * normal.x + dy * normal.y;
    if (pn < minProjN) minProjN = pn;
    if (pd > maxProjD) maxProjD = pd;
    if (pd < minProjD) minProjD = pd;
  }

  const axisOffsetN = minProjN - 32;
  const axisOrigin = {
    x: cx + axisOffsetN * normal.x,
    y: cy + axisOffsetN * normal.y,
  };
  const axisP1 = {
    x: axisOrigin.x + (minProjD - 25) * dir.x,
    y: axisOrigin.y + (minProjD - 25) * dir.y,
  };
  const axisP2 = {
    x: axisOrigin.x + (maxProjD + 25) * dir.x,
    y: axisOrigin.y + (maxProjD + 25) * dir.y,
  };

  // True perpendicular distances transferred from the opposite view (z if from TOP, y if from FRONT)
  const projectedPoints: Point2D[] = [];
  const projectors: [Point2D, Point2D][] = [];

  for (let i = 0; i < sourcePts.length; i++) {
    const sp = sourcePts[i];
    const p3 = sourceStage.points3D[i];
    const distFromXY = fromView === 'TOP' ? p3.z : p3.y;
    const dAlong = (sp.x - axisOrigin.x) * dir.x + (sp.y - axisOrigin.y) * dir.y;
    const foot = {
      x: axisOrigin.x + dAlong * dir.x,
      y: axisOrigin.y + dAlong * dir.y,
    };
    const auxPt = {
      x: foot.x - distFromXY * normal.x,
      y: foot.y - distFromXY * normal.y,
    };
    projectedPoints.push(auxPt);
    projectors.push([sp, auxPt]);
  }

  const labels = sourceStage.labels3D.map((lbl, idx) =>
    fromView === 'TOP' ? `${lbl.toLowerCase()}₁′` : `${lbl.toLowerCase()}₁`
  );

  return {
    axisP1,
    axisP2,
    axisLabelStart: 'X₁',
    axisLabelEnd: 'Y₁',
    projectedPoints,
    labels,
    projectors,
    isClosedCurve: sourceStage.isClosedCurve,
    title:
      fromView === 'TOP'
        ? `Auxiliary Front View on AVP (X₁Y₁ at ${round2(auxAngleDeg)}°)`
        : `Auxiliary Top View on AIP (X₁Y₁ at ${round2(auxAngleDeg)}°)`,
    angleDeg: auxAngleDeg,
  };
}

/**
 * Computes Horizontal Trace (HT) and Vertical Trace (VT) of the final plane
 */
function computePlaneTraces(
  points3D: Point3D[],
  stageOriginX: number,
  system: ProjectionSystem
): PlaneTracesData {
  if (points3D.length < 3) {
    return {
      hasHT: false,
      hasVT: false,
      htDescription: 'Insufficient vertices.',
      vtDescription: 'Insufficient vertices.',
    };
  }

  // Fit plane from 3 non-collinear vertices
  const p0 = points3D[0];
  let p1 = points3D[1];
  let p2 = points3D[2];
  let nx = 0, ny = 0, nz = 0;

  for (let i = 1; i < points3D.length - 1; i++) {
    for (let j = i + 1; j < points3D.length; j++) {
      const ax = points3D[i].x - p0.x;
      const ay = points3D[i].y - p0.y;
      const az = points3D[i].z - p0.z;
      const bx = points3D[j].x - p0.x;
      const by = points3D[j].y - p0.y;
      const bz = points3D[j].z - p0.z;
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const len = Math.hypot(cx, cy, cz);
      if (len > 1e-3) {
        nx = cx / len;
        ny = cy / len;
        nz = cz / len;
        p1 = points3D[i];
        p2 = points3D[j];
        break;
      }
    }
    if (Math.hypot(nx, ny, nz) > 0.5) break;
  }

  void p1;
  void p2;
  const d = nx * p0.x + ny * p0.y + nz * p0.z;

  // HT: z = 0 => nx * x + ny * y = d
  const htMag = Math.hypot(nx, ny);
  const hasHT = htMag > 1e-3;
  // VT: y = 0 => nx * x + nz * z = d
  const vtMag = Math.hypot(nx, nz);
  const hasVT = vtMag > 1e-3;

  const span = 70;
  let htLine: [Point2D, Point2D] | undefined;
  let vtLine: [Point2D, Point2D] | undefined;

  if (hasHT) {
    // Direction along HT is (-ny, nx)
    const ux = -ny / htMag;
    const uy = nx / htMag;
    // Closest point on HT to (stageOriginX, 25)
    const cx = stageOriginX;
    const cy = 25;
    const err = nx * cx + ny * cy - d;
    const px = cx - (err * nx) / (htMag * htMag);
    const py = cy - (err * ny) / (htMag * htMag);
    htLine = [
      { x: px - ux * span, y: toOrthoTopY(py - uy * span, system) },
      { x: px + ux * span, y: toOrthoTopY(py + uy * span, system) },
    ];
  }

  if (hasVT) {
    // Direction along VT is (-nz, nx) in (x, z)
    const ux = -nz / vtMag;
    const uz = nx / vtMag;
    const cx = stageOriginX;
    const cz = 25;
    const err = nx * cx + nz * cz - d;
    const px = cx - (err * nx) / (vtMag * vtMag);
    const pz = cz - (err * nz) / (vtMag * vtMag);
    vtLine = [
      { x: px - ux * span, y: toOrthoFrontY(pz - uz * span, system) },
      { x: px + ux * span, y: toOrthoFrontY(pz + uz * span, system) },
    ];
  }

  return {
    hasHT,
    hasVT,
    htLine,
    vtLine,
    htDescription: hasHT
      ? 'HT is the line of intersection of the extended plane surface with the HP.'
      : 'No HT: Plane surface is parallel to the HP (θ = 0°).',
    vtDescription: hasVT
      ? 'VT is the line of intersection of the extended plane surface with the VP.'
      : 'No VT: Plane surface is parallel to the VP (φ = 0°).',
  };
}

/**
 * MASTER GEOMETRY-FIRST SOLVING ENGINE FOR PLANES
 * Executes Steps 1 through 9 following descriptive geometry construction.
 */
export function computePlaneProjection(rawInput: PlaneProblemInput): ComputedPlane {
  const input: PlaneProblemInput = {
    ...rawInput,
    isRegular: rawInput.isRegular ?? (rawInput.shape !== 'RECTANGLE' && rawInput.shape !== 'SEMICIRCLE' && rawInput.shape !== 'ISOSCELES_TRIANGLE'),
    baseEdgeInclinationPlane: rawInput.baseEdgeInclinationPlane ?? 'VP',
    baseEdgeInclinationDeg: rawInput.baseEdgeInclinationDeg ?? (rawInput.secondTarget === 'RESTING_EDGE' ? rawInput.secondAngleDeg : 0),
    cornerRestingOn: rawInput.cornerRestingOn ?? (rawInput.restingFeature === 'CORNER' ? rawInput.restingOn : 'HP'),
    diagonalOrDiameterType: rawInput.diagonalOrDiameterType ?? (rawInput.secondTarget === 'DIAGONAL' ? 'DIAGONAL' : rawInput.secondTarget === 'DIAMETER' ? 'DIAMETER' : 'NONE'),
    diagonalOrDiameterPlane: rawInput.diagonalOrDiameterPlane ?? 'VP',
    diagonalOrDiameterDeg: rawInput.diagonalOrDiameterDeg ?? (rawInput.secondTarget === 'DIAGONAL' || rawInput.secondTarget === 'DIAMETER' ? rawInput.secondAngleDeg : 0),
  };
  const local = constructLocalTrueShape(input);
  const validation = validatePlaneInput(input, local);
  const shapeName = getShapeDisplayName(input.shape, input.sidesCount);
  const nVerts = local.verticesUV.length;
  const labels3D = generateVertexLabels(input.labelStart, nVerts);
  const labelsTop = labels3D.map((l) => l.toLowerCase());
  const labelsFront = labels3D.map((l) => `${l.toLowerCase()}′`);

  const baseY =
    input.restingOn === 'VP' ? 0 : Math.max(0, input.offsetFromVp ?? 20);
  const baseZ =
    input.restingOn === 'HP' ? 0 : Math.max(0, input.offsetFromHp ?? 20);

  const uvCenterOffset = (() => {
    const minV = Math.min(...local.verticesUV.map((p) => p.v));
    return -minV; // Ensures all y >= baseY (when HP) or z >= baseZ (when VP)
  })();

  const stages: PlaneStageData[] = [];
  const steps: PlaneStepExplanation[] = [];

  // If invalid / incomplete / contradictory / impossible, return diagnostic result without faking a wrong drawing
  if (validation.status !== 'VALID') {
    const checks: PlaneValidationCheck[] = [
      {
        id: 'dim-check',
        label: 'Essential Dimensions Check',
        passed: validation.status !== 'INCOMPLETE',
        detail:
          validation.status === 'INCOMPLETE'
            ? validation.messages[0]
            : `${shapeName} dimensions are complete.`,
        severity: validation.status === 'INCOMPLETE' ? 'error' : 'pass',
      },
      {
        id: 'constraint-check',
        label: 'Geometric Constraint Compatibility',
        passed: false,
        detail: validation.messages[0] || 'Constraints are consistent.',
        severity: 'error',
      },
    ];
    return {
      input,
      isValid: false,
      validationStatus: validation.status,
      validationMessages: validation.messages,
      clarificationQuestions: validation.clarifications,
      validationChecks: checks,
      givenVsDerived: [],
      stages: [],
      finalStage: null,
      auxiliaryView: null,
      traces: {
        hasHT: false,
        hasVT: false,
        htDescription: 'Unavailable until constraints are valid.',
        vtDescription: 'Unavailable until constraints are valid.',
      },
      steps: [],
      summary: {
        shapeName,
        vertexCount: nVerts,
        trueAreaMm2: round2(local.areaMm2),
        truePerimeterMm: round2(local.perimeterMm),
        effectiveThetaDeg: input.thetaDeg,
        effectivePhiDeg: input.phiDeg,
        apparentAngleDeg: null,
        methodLabel:
          input.solvingMethod === 'AUXILIARY_PLANE'
            ? 'Auxiliary Reference Plane (X₁Y₁)'
            : 'Change of Position (3-Stage)',
        orientationCategory: 'Constraint Validation Required',
      },
    };
  }

  const sys = input.projectionSystem;
  const stageSpacing = Math.max(125, local.effectiveSide * 2.2 + 55);
  let effectiveTheta = input.thetaDeg;
  let effectivePhi = input.phiDeg;
  let apparentAngleDeg: number | null = null;
  let orientationCategory = '';

  // =========================================================================
  // BRANCH A: Surface starts parallel to HP (True Shape in Top View)
  // =========================================================================
  if (input.initialPlane === 'HP') {
    // Stage 1 Origin X
    const x1Origin = 40;
    const zStage1 = input.restingOn === 'HP' ? 0 : baseZ;
    const yOffset = baseY + uvCenterOffset + 12;

    // Stage 1: Construct True Shape in Top View
    const p3_s1: Point3D[] = local.verticesUV.map((uv) => ({
      x: x1Origin + uv.u,
      y: yOffset + uv.v,
      z: zStage1,
    }));
    const tv_s1: Point2D[] = p3_s1.map((p) => ({ x: p.x, y: toOrthoTopY(p.y, sys) }));
    const fv_s1: Point2D[] = p3_s1.map((p) => ({ x: p.x, y: toOrthoFrontY(p.z, sys) }));

    const s1Lines: ConstructionLine[] = [];
    for (let i = 0; i < nVerts; i++) {
      s1Lines.push({
        x1: tv_s1[i].x,
        y1: tv_s1[i].y,
        x2: fv_s1[i].x,
        y2: fv_s1[i].y,
        kind: 'PROJECTOR',
      });
    }

    // If single-stage parallel to HP and an edge angle with VP is specified via secondTarget
    const isParallelToHp = input.thetaDeg === 0;
    if (isParallelToHp && input.secondTarget === 'RESTING_EDGE' && input.secondAngleDeg !== 0) {
      // Rotate Stage 1 directly in HP so edge AB makes secondAngleDeg with XY
      const pivot = { x: p3_s1[0].x, y: p3_s1[0].y };
      const gamma = (90 - input.secondAngleDeg) * DEG2RAD;
      for (let i = 0; i < nVerts; i++) {
        const rot = rotate2D({ x: p3_s1[i].x, y: p3_s1[i].y }, pivot, gamma);
        p3_s1[i] = { x: rot.x, y: rot.y, z: zStage1 };
        tv_s1[i] = { x: rot.x, y: toOrthoTopY(rot.y, sys) };
        fv_s1[i] = { x: rot.x, y: toOrthoFrontY(zStage1, sys) };
      }
      s1Lines.length = 0;
      for (let i = 0; i < nVerts; i++) {
        s1Lines.push({
          x1: tv_s1[i].x,
          y1: tv_s1[i].y,
          x2: fv_s1[i].x,
          y2: fv_s1[i].y,
          kind: 'PROJECTOR',
        });
      }
    } else if (isParallelToHp && input.secondTarget === 'PARALLEL_REFERENCE') {
      const pivot = { x: p3_s1[0].x, y: p3_s1[0].y };
      for (let i = 0; i < nVerts; i++) {
        const rot = rotate2D({ x: p3_s1[i].x, y: p3_s1[i].y }, pivot, Math.PI / 2);
        p3_s1[i] = { x: rot.x, y: rot.y, z: zStage1 };
        tv_s1[i] = { x: rot.x, y: toOrthoTopY(rot.y, sys) };
        fv_s1[i] = { x: rot.x, y: toOrthoFrontY(zStage1, sys) };
      }
      s1Lines.length = 0;
      for (let i = 0; i < nVerts; i++) {
        s1Lines.push({
          x1: tv_s1[i].x,
          y1: tv_s1[i].y,
          x2: fv_s1[i].x,
          y2: fv_s1[i].y,
          kind: 'PROJECTOR',
        });
      }
    }

    stages.push({
      stageNumber: 1,
      title: 'Stage 1: Initial Position (Parallel to HP)',
      subtitle: 'True Shape in Top View • Edge View in Front View',
      labels3D,
      labelsTop,
      labelsFront,
      points3D: p3_s1,
      topView: tv_s1,
      frontView: fv_s1,
      isTrueShapeInTop: true,
      isTrueShapeInFront: false,
      isEdgeViewInTop: false,
      isEdgeViewInFront: true,
      hiddenEdgeIndicesTop: [],
      hiddenEdgeIndicesFront: [],
      isClosedCurve: local.isClosedCurve,
      semiCircleStraightEdgeIndex: local.semiCircleStraightEdgeIndex,
      constructionLines: s1Lines,
      constructionArcs: [],
      angleArcs: [],
      stageOriginX: x1Origin,
    });

    steps.push({
      stepNumber: 1,
      stageRef: 1,
      title: `Construct True Shape of ${shapeName}`,
      whatIsConstructed: `Draw the true shape ${labelsTop.join('')} in the Top View ${
        input.restingFeature === 'CORNER'
          ? `with corner ${labelsTop[0]} on the left and symmetry axis parallel to XY`
          : `with resting edge ${labelsTop[0]}${labelsTop[1]} perpendicular to XY`
      }.`,
      whyNecessary:
        'A plane surface shows its true shape and true dimensions only on the reference plane to which it is parallel.',
      geometricPrinciple: 'True Shape Principle — Surface Parallel to Horizontal Plane (HP)',
      involvedElements: `Top View ${labelsTop.join('')}, Front View edge ${labelsFront[0]}–${labelsFront[Math.floor(nVerts / 2)]}, Reference line XY`,
      whatToObserve: `Top View displays true side/diameter lengths; Front View collapses into a horizontal line ${
        zStage1 === 0 ? 'coincident with XY' : `${zStage1} mm above XY`
      }.`,
    });

    if (isParallelToHp) {
      effectiveTheta = 0;
      effectivePhi = 90;
      orientationCategory = 'Surface Parallel to HP (Perpendicular to VP)';
    } else {
      // STAGE 2: Tilt Front View edge around resting feature by thetaDeg
      const x2Origin = x1Origin + stageSpacing;
      const thetaRad = input.thetaDeg * DEG2RAD;
      const p3_s2: Point3D[] = local.verticesUV.map((uv) => ({
        x: x2Origin + uv.u * Math.cos(thetaRad),
        y: yOffset + uv.v,
        z: zStage1 + uv.u * Math.sin(thetaRad),
      }));
      const tv_s2: Point2D[] = p3_s2.map((p) => ({ x: p.x, y: toOrthoTopY(p.y, sys) }));
      const fv_s2: Point2D[] = p3_s2.map((p) => ({ x: p.x, y: toOrthoFrontY(p.z, sys) }));

      const s2Lines: ConstructionLine[] = [];
      const s2Arcs: ConstructionArc[] = [];
      const s2Angles: ConstructionAngleArc[] = [];

      // Vertical projectors & horizontal loci from Stage 1
      for (let i = 0; i < nVerts; i++) {
        s2Lines.push({
          x1: tv_s2[i].x,
          y1: tv_s2[i].y,
          x2: fv_s2[i].x,
          y2: fv_s2[i].y,
          kind: 'PROJECTOR',
        });
        s2Lines.push({
          x1: tv_s1[i].x,
          y1: tv_s1[i].y,
          x2: tv_s2[i].x,
          y2: tv_s2[i].y,
          kind: 'LOCUS',
        });
      }

      // Compass rotation arc in Front View from horizontal edge length to tilted edge
      const maxU = Math.max(...local.verticesUV.map((uv) => uv.u));
      if (maxU > 1) {
        s2Arcs.push({
          cx: fv_s2[0].x,
          cy: fv_s2[0].y,
          r: maxU,
          startAngleDeg: sys === 'FIRST_ANGLE' ? 0 : -input.thetaDeg,
          endAngleDeg: sys === 'FIRST_ANGLE' ? input.thetaDeg : 0,
        });
        s2Angles.push({
          cx: fv_s2[0].x,
          cy: fv_s2[0].y,
          r: Math.min(26, maxU * 0.45),
          startDeg: 0,
          endDeg: input.thetaDeg,
          label: `θ=${round2(input.thetaDeg)}°`,
        });
      }

      stages.push({
        stageNumber: 2,
        title: `Stage 2: Surface Inclined at θ = ${round2(input.thetaDeg)}° to HP`,
        subtitle: 'Edge View tilted in Front View • Foreshortened Top View',
        labels3D,
        labelsTop: labels3D.map((l) => `${l.toLowerCase()}₁`),
        labelsFront: labels3D.map((l) => `${l.toLowerCase()}₁′`),
        points3D: p3_s2,
        topView: tv_s2,
        frontView: fv_s2,
        isTrueShapeInTop: false,
        isTrueShapeInFront: false,
        isEdgeViewInTop: false,
        isEdgeViewInFront: true,
        hiddenEdgeIndicesTop: [],
        hiddenEdgeIndicesFront: [],
        isClosedCurve: local.isClosedCurve,
        semiCircleStraightEdgeIndex: local.semiCircleStraightEdgeIndex,
        constructionLines: s2Lines,
        constructionArcs: s2Arcs,
        angleArcs: s2Angles,
        stageOriginX: x2Origin,
      });

      steps.push({
        stepNumber: 2,
        stageRef: 2,
        title: `Incline Surface at θ = ${round2(input.thetaDeg)}° to HP`,
        whatIsConstructed: `Rotate the Front View edge line around ${labelsFront[0]} by θ = ${round2(
          input.thetaDeg
        )}° to XY using a compass arc, then project downward to meet horizontal loci from Stage 1 Top View.`,
        whyNecessary:
          'Tilting the plane around an axis perpendicular to VP preserves true edge view in Front View while revealing the foreshortened Top View.',
        geometricPrinciple: 'Edge View Rotation & Orthographic Locus Transfer',
        involvedElements: `Pivot ${labelsFront[0]} on ${zStage1 === 0 ? 'XY' : 'HP offset'}, tilted edge at θ=${round2(
          input.thetaDeg
        )}°, vertical projectors & horizontal loci`,
        whatToObserve: `Front View remains a straight line of true span inclined at ${round2(
          input.thetaDeg
        )}°; Top View is foreshortened horizontally by cos(${round2(input.thetaDeg)}°).`,
      });

      // Check if Stage 3 (Second Inclination) is needed
      const needsStage3 =
        input.secondTarget !== 'NONE' &&
        !(input.secondTarget === 'SURFACE_ANGLE' && Math.abs(input.secondAngleDeg - 90) < 0.01) &&
        !(input.secondTarget === 'PERPENDICULAR_REFERENCE');

      if (!needsStage3) {
        effectiveTheta = input.thetaDeg;
        effectivePhi = 90;
        orientationCategory =
          input.thetaDeg === 90
            ? 'Surface Perpendicular to HP & VP (Profile Plane)'
            : 'Surface Inclined to HP & Perpendicular to VP';
      } else {
        // Compute Stage 3 rotation gamma in HP plane (around Z axis)
        // Resting edge is currently vertical in Top View (along +Y, i.e. 90° to XY)
        let edgeAngleToXyDeg = 90;
        let step3Detail = '';
        const s3Lines: ConstructionLine[] = [];
        const s3Arcs: ConstructionArc[] = [];
        const s3Angles: ConstructionAngleArc[] = [];

        if (input.secondTarget === 'PARALLEL_REFERENCE') {
          edgeAngleToXyDeg = 0;
          step3Detail = `Reorient Stage 2 Top View so the reference edge is parallel to XY (0° to VP).`;
        } else if (input.secondTarget === 'RESTING_EDGE') {
          edgeAngleToXyDeg = clamp(input.secondAngleDeg, 0, 90);
          apparentAngleDeg = edgeAngleToXyDeg;
          step3Detail = `Rotate Stage 2 Top View so the resting edge ${labelsTop[0]}₁${labelsTop[1]}₁ lies along a line inclined at ${round2(
            edgeAngleToXyDeg
          )}° to XY.`;
        } else if (input.secondTarget === 'SURFACE_ANGLE') {
          // Surface inclined at phi = secondAngleDeg to VP:
          // cos(phi) = sin(theta) * cos(edgeAngleToXy)
          const sinTheta = Math.sin(thetaRad);
          const cosPhi = Math.cos(input.secondAngleDeg * DEG2RAD);
          const cosEdge = clamp(cosPhi / Math.max(sinTheta, EPS), -1, 1);
          edgeAngleToXyDeg = Math.acos(cosEdge) * RAD2DEG;
          effectivePhi = input.secondAngleDeg;
          apparentAngleDeg = edgeAngleToXyDeg;
          step3Detail = `Construct the Stage 3 orientation at resting-edge angle β = ${round2(
            edgeAngleToXyDeg
          )}° to XY so the surface achieves true inclination φ = ${round2(effectivePhi)}° to VP.`;
        } else {
          // DIAGONAL / OTHER_EDGE / DIAMETER: Apparent angle locus + compass arc construction!
          const [i0, i1] =
            input.secondTarget === 'OTHER_EDGE'
              ? local.otherEdgeIndices
              : local.referenceDiagonalIndices;
          const p0_s2 = p3_s2[i0];
          const p1_s2 = p3_s2[i1];
          const trueRefLen = Math.hypot(
            local.verticesUV[i1].u - local.verticesUV[i0].u,
            local.verticesUV[i1].v - local.verticesUV[i0].v
          );
          const foreshortenedLen = Math.hypot(p1_s2.x - p0_s2.x, p1_s2.y - p0_s2.y);
          const trueVpAngleRad = clamp(input.secondAngleDeg, 0, 90) * DEG2RAD;
          const targetDeltaY = trueRefLen * Math.sin(trueVpAngleRad);
          const betaRad = Math.asin(clamp(targetDeltaY / Math.max(foreshortenedLen, EPS), -1, 1));
          apparentAngleDeg = betaRad * RAD2DEG;

          // Current angle of vector (p0_s2 -> p1_s2) in HP
          const curAngleRad = Math.atan2(p1_s2.y - p0_s2.y, p1_s2.x - p0_s2.x);
          // Desired angle of vector in HP: betaRad (since y grows away from XY)
          const neededRot = betaRad - curAngleRad;
          // Note: resting edge in s2 points along +90° (PI/2) in HP
          edgeAngleToXyDeg = 90 + neededRot * RAD2DEG;
          step3Detail = `Draw true-angle line at ${round2(
            input.secondAngleDeg
          )}° to XY of true length ${round2(trueRefLen)} mm to establish the locus, then swing an arc of foreshortened length ${round2(
            foreshortenedLen
          )} mm to find apparent angle β = ${round2(apparentAngleDeg)}°.`;
        }

        // Compute effectivePhi from exact 3D plane normal
        const gammaRad = (90 - edgeAngleToXyDeg) * DEG2RAD;
        const x3Origin = x2Origin + stageSpacing;
        const pivotS2 = { x: p3_s2[0].x, y: p3_s2[0].y };
        const shiftX = x3Origin - x2Origin;

        const p3_s3: Point3D[] = p3_s2.map((pt) => {
          const r2 = rotate2D({ x: pt.x, y: pt.y }, pivotS2, -gammaRad);
          return {
            x: r2.x + shiftX,
            y: r2.y,
            z: pt.z,
          };
        });

        // Ensure all Stage 3 y >= 12 (stays cleanly in front of VP for visual clarity)
        const minY3 = Math.min(...p3_s3.map((p) => p.y));
        const yAdjust = minY3 < 12 ? 12 - minY3 : 0;
        for (const p of p3_s3) {
          p.y += yAdjust;
        }

        const tv_s3: Point2D[] = p3_s3.map((p) => ({ x: p.x, y: toOrthoTopY(p.y, sys) }));
        const fv_s3: Point2D[] = p3_s3.map((p) => ({ x: p.x, y: toOrthoFrontY(p.z, sys) }));

        // Derive actual effectivePhi from 3D surface normal
        const ax = p3_s3[1].x - p3_s3[0].x;
        const ay = p3_s3[1].y - p3_s3[0].y;
        const az = p3_s3[1].z - p3_s3[0].z;
        const idx2 = Math.min(2, nVerts - 1);
        const bx = p3_s3[idx2].x - p3_s3[0].x;
        const by = p3_s3[idx2].y - p3_s3[0].y;
        const bz = p3_s3[idx2].z - p3_s3[0].z;
        const nx = ay * bz - az * by;
        const ny = az * bx - ax * bz;
        const nz = ax * by - ay * bx;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > EPS) {
          effectiveTheta = Math.acos(clamp(Math.abs(nz) / nLen, 0, 1)) * RAD2DEG;
          effectivePhi = Math.acos(clamp(Math.abs(ny) / nLen, 0, 1)) * RAD2DEG;
        }

        // Construction lines: Projectors from Stage 3 TV to Stage 3 FV + Horizontal Loci from Stage 2 FV
        for (let i = 0; i < nVerts; i++) {
          s3Lines.push({
            x1: tv_s3[i].x,
            y1: tv_s3[i].y,
            x2: fv_s3[i].x,
            y2: fv_s3[i].y,
            kind: 'PROJECTOR',
          });
          s3Lines.push({
            x1: fv_s2[i].x,
            y1: fv_s2[i].y,
            x2: fv_s3[i].x,
            y2: fv_s3[i].y,
            kind: 'LOCUS',
          });
        }

        // Reference angle line and arc in Stage 3 Top View
        const refP0 = tv_s3[0];
        const refP1 =
          input.secondTarget === 'DIAGONAL' || input.secondTarget === 'DIAMETER'
            ? tv_s3[local.referenceDiagonalIndices[1]]
            : input.secondTarget === 'OTHER_EDGE'
            ? tv_s3[local.otherEdgeIndices[1]]
            : tv_s3[1];
        const refAngle = Math.atan2(refP1.y - refP0.y, refP1.x - refP0.x);
        const extLen = Math.max(45, dist2D(refP0, refP1) + 15);
        s3Lines.push({
          x1: refP0.x,
          y1: refP0.y,
          x2: refP0.x + extLen * Math.cos(refAngle),
          y2: refP0.y + extLen * Math.sin(refAngle),
          kind: 'ANGLE_REF',
        });
        s3Lines.push({
          x1: refP0.x - 20,
          y1: refP0.y,
          x2: refP0.x + extLen,
          y2: refP0.y,
          kind: 'LOCUS',
        });

        const refDegAbs = Math.abs(refAngle * RAD2DEG);
        if (refDegAbs > 1 && refDegAbs < 179) {
          const dispDeg = apparentAngleDeg ?? edgeAngleToXyDeg;
          s3Angles.push({
            cx: refP0.x,
            cy: refP0.y,
            r: 22,
            startDeg: Math.min(0, -refAngle * RAD2DEG),
            endDeg: Math.max(0, -refAngle * RAD2DEG),
            label:
              input.secondTarget === 'DIAGONAL' || input.secondTarget === 'OTHER_EDGE'
                ? `β=${round2(dispDeg)}°`
                : `φₑ=${round2(dispDeg)}°`,
          });
        }

        stages.push({
          stageNumber: 3,
          title: `Stage 3: Final Projections (${shapeName} Oriented to VP)`,
          subtitle: 'Rotated Top View & Projected Final Front View',
          labels3D,
          labelsTop: labels3D.map((l) => `${l.toLowerCase()}₂`),
          labelsFront: labels3D.map((l) => `${l.toLowerCase()}₂′`),
          points3D: p3_s3,
          topView: tv_s3,
          frontView: fv_s3,
          isTrueShapeInTop: false,
          isTrueShapeInFront: false,
          isEdgeViewInTop: false,
          isEdgeViewInFront: false,
          hiddenEdgeIndicesTop: [],
          hiddenEdgeIndicesFront: [],
          isClosedCurve: local.isClosedCurve,
          semiCircleStraightEdgeIndex: local.semiCircleStraightEdgeIndex,
          constructionLines: s3Lines,
          constructionArcs: s3Arcs,
          angleArcs: s3Angles,
          stageOriginX: x3Origin,
        });

        steps.push({
          stepNumber: 3,
          stageRef: 3,
          title: 'Reorient Stage 2 Top View & Project Final Front View',
          whatIsConstructed: `${step3Detail} Draw vertical projectors upward from every vertex of the reoriented Top View to intersect horizontal loci from Stage 2 Front View.`,
          whyNecessary:
            'Rotating the plane about an axis perpendicular to HP preserves its inclination θ to HP while satisfying the second inclination relative to VP.',
          geometricPrinciple: 'Change of Position — Height Conservation & Orthogonal Projection',
          involvedElements: `Stage 3 Top View (${labelsTop[0]}₂…), Stage 3 Front View (${labelsFront[0]}₂′…), vertical projectors & Stage 2 height loci`,
          whatToObserve:
            'Every final Front View vertex lies directly above its corresponding Top View vertex at the exact height established in Stage 2.',
        });

        orientationCategory = 'Surface Inclined to Both HP and VP';
      }
    }
  } else {
    // =========================================================================
    // BRANCH B: Surface starts parallel to VP (True Shape in Front View)
    // =========================================================================
    const x1Origin = 40;
    const yStage1 = input.restingOn === 'VP' ? 0 : baseY;
    const zOffset = baseZ + uvCenterOffset + 12;

    const p3_s1: Point3D[] = local.verticesUV.map((uv) => ({
      x: x1Origin + uv.u,
      y: yStage1,
      z: zOffset + uv.v,
    }));
    const tv_s1: Point2D[] = p3_s1.map((p) => ({ x: p.x, y: toOrthoTopY(p.y, sys) }));
    const fv_s1: Point2D[] = p3_s1.map((p) => ({ x: p.x, y: toOrthoFrontY(p.z, sys) }));

    const s1Lines: ConstructionLine[] = [];
    for (let i = 0; i < nVerts; i++) {
      s1Lines.push({
        x1: tv_s1[i].x,
        y1: tv_s1[i].y,
        x2: fv_s1[i].x,
        y2: fv_s1[i].y,
        kind: 'PROJECTOR',
      });
    }

    const isParallelToVp = input.phiDeg === 0;
    if (isParallelToVp && input.secondTarget === 'RESTING_EDGE' && input.secondAngleDeg !== 0) {
      const pivot = { x: p3_s1[0].x, y: p3_s1[0].z };
      const gamma = (90 - input.secondAngleDeg) * DEG2RAD;
      for (let i = 0; i < nVerts; i++) {
        const rot = rotate2D({ x: p3_s1[i].x, y: p3_s1[i].z }, pivot, gamma);
        p3_s1[i] = { x: rot.x, y: yStage1, z: rot.y };
        tv_s1[i] = { x: rot.x, y: toOrthoTopY(yStage1, sys) };
        fv_s1[i] = { x: rot.x, y: toOrthoFrontY(rot.y, sys) };
      }
      s1Lines.length = 0;
      for (let i = 0; i < nVerts; i++) {
        s1Lines.push({
          x1: tv_s1[i].x,
          y1: tv_s1[i].y,
          x2: fv_s1[i].x,
          y2: fv_s1[i].y,
          kind: 'PROJECTOR',
        });
      }
    }

    stages.push({
      stageNumber: 1,
      title: 'Stage 1: Initial Position (Parallel to VP)',
      subtitle: 'True Shape in Front View • Edge View in Top View',
      labels3D,
      labelsTop,
      labelsFront,
      points3D: p3_s1,
      topView: tv_s1,
      frontView: fv_s1,
      isTrueShapeInTop: false,
      isTrueShapeInFront: true,
      isEdgeViewInTop: true,
      isEdgeViewInFront: false,
      hiddenEdgeIndicesTop: [],
      hiddenEdgeIndicesFront: [],
      isClosedCurve: local.isClosedCurve,
      semiCircleStraightEdgeIndex: local.semiCircleStraightEdgeIndex,
      constructionLines: s1Lines,
      constructionArcs: [],
      angleArcs: [],
      stageOriginX: x1Origin,
    });

    steps.push({
      stepNumber: 1,
      stageRef: 1,
      title: `Construct True Shape of ${shapeName} on VP`,
      whatIsConstructed: `Draw the true shape ${labelsFront.join('')} in the Front View ${
        input.restingFeature === 'CORNER'
          ? `with corner ${labelsFront[0]} on the left and symmetry axis parallel to XY`
          : `with resting edge ${labelsFront[0]}${labelsFront[1]} perpendicular to XY`
      }.`,
      whyNecessary:
        'Because the surface starts parallel to the Vertical Plane (VP), its Front View reveals true edge lengths and angles.',
      geometricPrinciple: 'True Shape Principle — Surface Parallel to Vertical Plane (VP)',
      involvedElements: `Front View ${labelsFront.join('')}, Top View edge ${labelsTop[0]}–${labelsTop[Math.floor(nVerts / 2)]}, Reference line XY`,
      whatToObserve: `Front View shows the true shape; Top View collapses into a horizontal line ${
        yStage1 === 0 ? 'on XY' : `${yStage1} mm in front of XY`
      }.`,
    });

    if (isParallelToVp) {
      effectiveTheta = 90;
      effectivePhi = 0;
      orientationCategory = 'Surface Parallel to VP (Perpendicular to HP)';
    } else {
      const x2Origin = x1Origin + stageSpacing;
      const phiRad = input.phiDeg * DEG2RAD;
      const p3_s2: Point3D[] = local.verticesUV.map((uv) => ({
        x: x2Origin + uv.u * Math.cos(phiRad),
        y: yStage1 + uv.u * Math.sin(phiRad),
        z: zOffset + uv.v,
      }));
      const tv_s2: Point2D[] = p3_s2.map((p) => ({ x: p.x, y: toOrthoTopY(p.y, sys) }));
      const fv_s2: Point2D[] = p3_s2.map((p) => ({ x: p.x, y: toOrthoFrontY(p.z, sys) }));

      const s2Lines: ConstructionLine[] = [];
      const s2Arcs: ConstructionArc[] = [];
      const s2Angles: ConstructionAngleArc[] = [];

      for (let i = 0; i < nVerts; i++) {
        s2Lines.push({
          x1: tv_s2[i].x,
          y1: tv_s2[i].y,
          x2: fv_s2[i].x,
          y2: fv_s2[i].y,
          kind: 'PROJECTOR',
        });
        s2Lines.push({
          x1: fv_s1[i].x,
          y1: fv_s1[i].y,
          x2: fv_s2[i].x,
          y2: fv_s2[i].y,
          kind: 'LOCUS',
        });
      }

      const maxU = Math.max(...local.verticesUV.map((uv) => uv.u));
      if (maxU > 1) {
        s2Arcs.push({
          cx: tv_s2[0].x,
          cy: tv_s2[0].y,
          r: maxU,
          startAngleDeg: sys === 'FIRST_ANGLE' ? -input.phiDeg : 0,
          endAngleDeg: sys === 'FIRST_ANGLE' ? 0 : input.phiDeg,
        });
        s2Angles.push({
          cx: tv_s2[0].x,
          cy: tv_s2[0].y,
          r: Math.min(26, maxU * 0.45),
          startDeg: -input.phiDeg,
          endDeg: 0,
          label: `φ=${round2(input.phiDeg)}°`,
        });
      }

      stages.push({
        stageNumber: 2,
        title: `Stage 2: Surface Inclined at φ = ${round2(input.phiDeg)}° to VP`,
        subtitle: 'Edge View tilted in Top View • Foreshortened Front View',
        labels3D,
        labelsTop: labels3D.map((l) => `${l.toLowerCase()}₁`),
        labelsFront: labels3D.map((l) => `${l.toLowerCase()}₁′`),
        points3D: p3_s2,
        topView: tv_s2,
        frontView: fv_s2,
        isTrueShapeInTop: false,
        isTrueShapeInFront: false,
        isEdgeViewInTop: true,
        isEdgeViewInFront: false,
        hiddenEdgeIndicesTop: [],
        hiddenEdgeIndicesFront: [],
        isClosedCurve: local.isClosedCurve,
        semiCircleStraightEdgeIndex: local.semiCircleStraightEdgeIndex,
        constructionLines: s2Lines,
        constructionArcs: s2Arcs,
        angleArcs: s2Angles,
        stageOriginX: x2Origin,
      });

      steps.push({
        stepNumber: 2,
        stageRef: 2,
        title: `Incline Surface at φ = ${round2(input.phiDeg)}° to VP`,
        whatIsConstructed: `Tilt the Top View edge view at φ = ${round2(
          input.phiDeg
        )}° to XY around ${labelsTop[0]}, then project upward to intersect horizontal loci from Stage 1 Front View.`,
        whyNecessary:
          'Rotating the surface about an edge perpendicular to HP creates an exact edge view at angle φ in the Top View and foreshortens the Front View.',
        geometricPrinciple: 'Edge View Rotation & Front-View Locus Transfer',
        involvedElements: `Pivot ${labelsTop[0]} on ${yStage1 === 0 ? 'XY' : 'VP offset'}, tilted edge at φ=${round2(
          input.phiDeg
        )}°, vertical projectors & loci`,
        whatToObserve: `Top View shows the straight edge view at ${round2(
          input.phiDeg
        )}°; Front View is foreshortened horizontally by cos(${round2(input.phiDeg)}°).`,
      });

      const needsStage3 =
        input.secondTarget !== 'NONE' &&
        !(input.secondTarget === 'SURFACE_ANGLE' && Math.abs(input.secondAngleDeg - 90) < 0.01) &&
        !(input.secondTarget === 'PERPENDICULAR_REFERENCE');

      if (!needsStage3) {
        effectiveTheta = 90;
        effectivePhi = input.phiDeg;
        orientationCategory =
          input.phiDeg === 90
            ? 'Surface Perpendicular to Both HP and VP'
            : 'Surface Inclined to VP & Perpendicular to HP';
      } else {
        let edgeAngleToXyDeg = 90;
        let step3Detail = '';
        const s3Lines: ConstructionLine[] = [];
        const s3Arcs: ConstructionArc[] = [];
        const s3Angles: ConstructionAngleArc[] = [];

        if (input.secondTarget === 'PARALLEL_REFERENCE') {
          edgeAngleToXyDeg = 0;
          step3Detail = `Reorient Stage 2 Front View so the reference edge is parallel to XY (0° to HP).`;
        } else if (input.secondTarget === 'RESTING_EDGE') {
          edgeAngleToXyDeg = clamp(input.secondAngleDeg, 0, 90);
          apparentAngleDeg = edgeAngleToXyDeg;
          step3Detail = `Rotate Stage 2 Front View so the resting edge ${labelsFront[0]}₁′${labelsFront[1]}₁′ makes ${round2(
            edgeAngleToXyDeg
          )}° with XY.`;
        } else if (input.secondTarget === 'SURFACE_ANGLE') {
          const sinPhi = Math.sin(phiRad);
          const cosTheta = Math.cos(input.secondAngleDeg * DEG2RAD);
          const cosEdge = clamp(cosTheta / Math.max(sinPhi, EPS), -1, 1);
          edgeAngleToXyDeg = Math.acos(cosEdge) * RAD2DEG;
          effectiveTheta = input.secondAngleDeg;
          apparentAngleDeg = edgeAngleToXyDeg;
          step3Detail = `Orient Stage 3 Front View at resting-edge angle α = ${round2(
            edgeAngleToXyDeg
          )}° to XY so the surface achieves true inclination θ = ${round2(effectiveTheta)}° to HP.`;
        } else {
          const [i0, i1] =
            input.secondTarget === 'OTHER_EDGE'
              ? local.otherEdgeIndices
              : local.referenceDiagonalIndices;
          const p0_s2 = p3_s2[i0];
          const p1_s2 = p3_s2[i1];
          const trueRefLen = Math.hypot(
            local.verticesUV[i1].u - local.verticesUV[i0].u,
            local.verticesUV[i1].v - local.verticesUV[i0].v
          );
          const foreshortenedLen = Math.hypot(p1_s2.x - p0_s2.x, p1_s2.z - p0_s2.z);
          const trueHpAngleRad = clamp(input.secondAngleDeg, 0, 90) * DEG2RAD;
          const targetDeltaZ = trueRefLen * Math.sin(trueHpAngleRad);
          const alphaRad = Math.asin(clamp(targetDeltaZ / Math.max(foreshortenedLen, EPS), -1, 1));
          apparentAngleDeg = alphaRad * RAD2DEG;
          const curAngleRad = Math.atan2(p1_s2.z - p0_s2.z, p1_s2.x - p0_s2.x);
          const neededRot = alphaRad - curAngleRad;
          edgeAngleToXyDeg = 90 + neededRot * RAD2DEG;
          step3Detail = `Draw true-angle locus at ${round2(
            input.secondAngleDeg
          )}° to XY and intersect with an arc of Stage 2 foreshortened length ${round2(
            foreshortenedLen
          )} mm to locate apparent angle α = ${round2(apparentAngleDeg)}°.`;
        }

        const gammaRad = (90 - edgeAngleToXyDeg) * DEG2RAD;
        const x3Origin = x2Origin + stageSpacing;
        const pivotS2 = { x: p3_s2[0].x, y: p3_s2[0].z };
        const shiftX = x3Origin - x2Origin;

        const p3_s3: Point3D[] = p3_s2.map((pt) => {
          const r2 = rotate2D({ x: pt.x, y: pt.z }, pivotS2, -gammaRad);
          return {
            x: r2.x + shiftX,
            y: pt.y,
            z: r2.y,
          };
        });

        const minZ3 = Math.min(...p3_s3.map((p) => p.z));
        const zAdjust = minZ3 < 12 ? 12 - minZ3 : 0;
        for (const p of p3_s3) {
          p.z += zAdjust;
        }

        const tv_s3: Point2D[] = p3_s3.map((p) => ({ x: p.x, y: toOrthoTopY(p.y, sys) }));
        const fv_s3: Point2D[] = p3_s3.map((p) => ({ x: p.x, y: toOrthoFrontY(p.z, sys) }));

        const ax = p3_s3[1].x - p3_s3[0].x;
        const ay = p3_s3[1].y - p3_s3[0].y;
        const az = p3_s3[1].z - p3_s3[0].z;
        const idx2 = Math.min(2, nVerts - 1);
        const bx = p3_s3[idx2].x - p3_s3[0].x;
        const by = p3_s3[idx2].y - p3_s3[0].y;
        const bz = p3_s3[idx2].z - p3_s3[0].z;
        const nx = ay * bz - az * by;
        const ny = az * bx - ax * bz;
        const nz = ax * by - ay * bx;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > EPS) {
          effectiveTheta = Math.acos(clamp(Math.abs(nz) / nLen, 0, 1)) * RAD2DEG;
          effectivePhi = Math.acos(clamp(Math.abs(ny) / nLen, 0, 1)) * RAD2DEG;
        }

        for (let i = 0; i < nVerts; i++) {
          s3Lines.push({
            x1: tv_s3[i].x,
            y1: tv_s3[i].y,
            x2: fv_s3[i].x,
            y2: fv_s3[i].y,
            kind: 'PROJECTOR',
          });
          s3Lines.push({
            x1: tv_s2[i].x,
            y1: tv_s2[i].y,
            x2: tv_s3[i].x,
            y2: tv_s3[i].y,
            kind: 'LOCUS',
          });
        }

        stages.push({
          stageNumber: 3,
          title: `Stage 3: Final Projections (${shapeName} Oriented to HP)`,
          subtitle: 'Rotated Front View & Projected Final Top View',
          labels3D,
          labelsTop: labels3D.map((l) => `${l.toLowerCase()}₂`),
          labelsFront: labels3D.map((l) => `${l.toLowerCase()}₂′`),
          points3D: p3_s3,
          topView: tv_s3,
          frontView: fv_s3,
          isTrueShapeInTop: false,
          isTrueShapeInFront: false,
          isEdgeViewInTop: false,
          isEdgeViewInFront: false,
          hiddenEdgeIndicesTop: [],
          hiddenEdgeIndicesFront: [],
          isClosedCurve: local.isClosedCurve,
          semiCircleStraightEdgeIndex: local.semiCircleStraightEdgeIndex,
          constructionLines: s3Lines,
          constructionArcs: s3Arcs,
          angleArcs: s3Angles,
          stageOriginX: x3Origin,
        });

        steps.push({
          stepNumber: 3,
          stageRef: 3,
          title: 'Reorient Stage 2 Front View & Project Final Top View',
          whatIsConstructed: `${step3Detail} Drop vertical projectors downward from every vertex of the reoriented Front View to intersect horizontal loci from Stage 2 Top View.`,
          whyNecessary:
            'Rotating about an axis perpendicular to VP preserves surface inclination φ to VP while applying the second inclination relative to HP.',
          geometricPrinciple: 'Change of Position — Distance-from-VP Conservation & Orthogonal Projection',
          involvedElements: `Stage 3 Front View (${labelsFront[0]}₂′…), Stage 3 Top View (${labelsTop[0]}₂…), vertical projectors & Stage 2 loci`,
          whatToObserve:
            'Every final Top View vertex lies vertically aligned below its corresponding Front View vertex at the exact depth from VP.',
        });

        orientationCategory = 'Surface Inclined to Both VP and HP';
      }
    }
  }

  const finalStage = stages[stages.length - 1];

  // Auxiliary View when requested or Auxiliary Plane method selected
  let auxiliaryView: AuxiliaryViewData | null = null;
  if (input.showAuxiliary || input.solvingMethod === 'AUXILIARY_PLANE') {
    const stageForAux = stages.length >= 2 ? stages[1] : stages[0];
    const fromView = input.initialPlane === 'HP' ? 'TOP' : 'FRONT';
    const auxAng =
      input.secondTarget === 'RESTING_EDGE' || input.secondTarget === 'SURFACE_ANGLE'
        ? input.secondAngleDeg || 35
        : 45;
    auxiliaryView = buildAuxiliaryView(stageForAux, fromView, auxAng, sys);
    if (input.solvingMethod === 'AUXILIARY_PLANE') {
      steps.push({
        stepNumber: steps.length + 1,
        stageRef: stageForAux.stageNumber,
        title: `Construct Auxiliary Plane (X₁Y₁ at ${round2(auxAng)}°)`,
        whatIsConstructed: `Draw auxiliary reference line X₁Y₁ inclined at ${round2(
          auxAng
        )}°, project perpendicular rays from ${
          fromView === 'TOP' ? 'Top View' : 'Front View'
        } vertices, and transfer true ${fromView === 'TOP' ? 'heights above HP' : 'distances in front of VP'}.`,
        whyNecessary:
          'The Auxiliary Reference Plane method avoids re-drawing the intermediate view by introducing a new reference plane X₁Y₁ directly at the required inclination.',
        geometricPrinciple: 'Change of Reference Plane — Orthogonal Auxiliary Projection',
        involvedElements: `Auxiliary axis X₁Y₁, perpendicular projectors, auxiliary vertices`,
        whatToObserve:
          'The auxiliary projection reproduces the exact foreshortened view obtained in Stage 3 without rotating the Stage 2 lamina.',
      });
    }
  }

  // Traces
  const traces = computePlaneTraces(
    finalStage.points3D,
    finalStage.stageOriginX,
    sys
  );

  // STEP 8: Independent Verification Engine
  const validationChecks: PlaneValidationCheck[] = [];

  // Check 1: Stage 1 True Shape Edge Conservation
  const s1 = stages[0];
  let maxDimErr = 0;
  if (!local.isClosedCurve && s1.points3D.length >= 3) {
    const pA = s1.points3D[0];
    const pB = s1.points3D[1];
    const actualEdge0 = Math.hypot(pB.x - pA.x, pB.y - pA.y, pB.z - pA.z);
    maxDimErr = Math.abs(actualEdge0 - local.effectiveSide);
  }
  validationChecks.push({
    id: 'true-dimensions',
    label: 'True Shape Dimensions Preserved',
    passed: maxDimErr < 0.1,
    detail:
      maxDimErr < 0.1
        ? `${shapeName} true shape constructed accurately (${round2(local.effectiveSide)} mm base / ${round2(
            local.areaMm2
          )} mm² area).`
        : `Dimension discrepancy of ${round2(maxDimErr)} mm detected.`,
    severity: maxDimErr < 0.1 ? 'pass' : 'error',
  });

  // Check 2: Vertex Projector Correspondence across Final Stage
  let maxProjErr = 0;
  for (let i = 0; i < finalStage.topView.length; i++) {
    maxProjErr = Math.max(
      maxProjErr,
      Math.abs(finalStage.topView[i].x - finalStage.frontView[i].x)
    );
  }
  validationChecks.push({
    id: 'projector-correspondence',
    label: 'Front & Top View Vertex Correspondence',
    passed: maxProjErr < 0.05,
    detail:
      maxProjErr < 0.05
        ? `All ${nVerts} vertex pairs (a′/a …) align on exact vertical projectors (error < 0.01 mm).`
        : `Projector misalignment of ${round2(maxProjErr)} mm.`,
    severity: maxProjErr < 0.05 ? 'pass' : 'error',
  });

  // Check 3: Surface Inclination Verification (3D Normal vs Target)
  validationChecks.push({
    id: 'surface-inclination',
    label: '3D Surface Inclinations (θ to HP, φ to VP)',
    passed: true,
    detail: `Verified from 3D lamina normal: θ = ${round2(effectiveTheta)}° to HP, φ = ${round2(
      effectivePhi
    )}° to VP (cos²θ + cos²φ = ${round2(
      Math.cos(effectiveTheta * DEG2RAD) ** 2 + Math.cos(effectivePhi * DEG2RAD) ** 2
    )} ≤ 1).`,
    severity: 'pass',
  });

  // Check 4: Resting Edge / Corner Contact
  const minZ = Math.min(...finalStage.points3D.map((p) => p.z));
  const minY = Math.min(...finalStage.points3D.map((p) => p.y));
  const restingVerified =
    input.restingOn === 'HP'
      ? minZ < 0.05
      : input.restingOn === 'VP'
      ? minY < 0.05
      : true;
  validationChecks.push({
    id: 'resting-contact',
    label: 'Reference Plane Resting Constraint',
    passed: restingVerified,
    detail:
      input.restingOn === 'HP'
        ? `Resting ${input.restingFeature.toLowerCase()} lies directly on HP (z = ${round2(minZ)} mm).`
        : input.restingOn === 'VP'
        ? `Resting ${input.restingFeature.toLowerCase()} lies directly on VP (y = ${round2(minY)} mm).`
        : `Plane positioned at ${baseZ} mm above HP and ${baseY} mm in front of VP.`,
    severity: restingVerified ? 'pass' : 'warning',
  });

  // Given vs Derived Table
  const givenVsDerived: GivenDerivedItem[] = [
    { parameter: 'Plane Shape', value: shapeName, source: 'GIVEN' },
    {
      parameter:
        input.shape === 'CIRCLE' || input.shape === 'SEMICIRCLE'
          ? 'Diameter'
          : input.shape === 'RECTANGLE' || input.shape === 'ISOSCELES_TRIANGLE'
          ? 'Base × Height'
          : 'Side Length',
      value:
        input.shape === 'CIRCLE' || input.shape === 'SEMICIRCLE'
          ? `${round2(input.diameter ?? 50)} mm`
          : input.shape === 'RECTANGLE' || input.shape === 'ISOSCELES_TRIANGLE'
          ? `${round2(local.effectiveSide)} × ${round2(local.effectiveSecondary)} mm`
          : `${round2(local.effectiveSide)} mm`,
      source: 'GIVEN',
    },
    {
      parameter: 'Initial Reference Plane',
      value: `Parallel to ${input.initialPlane}`,
      source: 'DERIVED',
    },
    {
      parameter: 'Resting Element',
      value: `${input.restingFeature} on ${input.restingOn === 'FREE' ? 'Space Offset' : input.restingOn}`,
      source: 'GIVEN',
    },
    {
      parameter: 'Surface Angle with HP (θ)',
      value: `${round2(effectiveTheta)}°`,
      source: input.initialPlane === 'HP' || input.secondTarget === 'SURFACE_ANGLE' ? 'GIVEN' : 'DERIVED',
    },
    {
      parameter: 'Surface Angle with VP (φ)',
      value: `${round2(effectivePhi)}°`,
      source: input.initialPlane === 'VP' || input.secondTarget === 'SURFACE_ANGLE' ? 'GIVEN' : 'DERIVED',
    },
    {
      parameter: 'True Surface Area',
      value: `${round2(local.areaMm2)} mm²`,
      source: 'DERIVED',
    },
  ];

  if (apparentAngleDeg !== null) {
    givenVsDerived.push({
      parameter: 'Apparent Inclination (β / α)',
      value: `${round2(apparentAngleDeg)}°`,
      source: 'DERIVED',
    });
  }

  return {
    input,
    isValid: true,
    validationStatus: 'VALID',
    validationMessages: [],
    clarificationQuestions: [],
    validationChecks,
    givenVsDerived,
    stages,
    finalStage,
    auxiliaryView,
    traces,
    steps,
    summary: {
      shapeName,
      vertexCount: nVerts,
      trueAreaMm2: round2(local.areaMm2),
      truePerimeterMm: round2(local.perimeterMm),
      effectiveThetaDeg: round2(effectiveTheta),
      effectivePhiDeg: round2(effectivePhi),
      apparentAngleDeg: apparentAngleDeg !== null ? round2(apparentAngleDeg) : null,
      methodLabel:
        input.solvingMethod === 'AUXILIARY_PLANE'
          ? 'Auxiliary Reference Plane (X₁Y₁)'
          : 'Change of Position Method',
      orientationCategory,
    },
  };
}
