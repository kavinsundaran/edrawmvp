/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type PlaneShape =
  | 'EQUILATERAL_TRIANGLE'
  | 'ISOSCELES_TRIANGLE'
  | 'SQUARE'
  | 'RECTANGLE'
  | 'PENTAGON'
  | 'HEXAGON'
  | 'CIRCLE'
  | 'SEMICIRCLE'
  | 'POLYGON';

export type InitialReferencePlane = 'HP' | 'VP';

export type RestingFeature = 'EDGE' | 'CORNER' | 'SURFACE' | 'DIAMETER';

export type SecondInclinationTarget =
  | 'NONE'
  | 'SURFACE_ANGLE'
  | 'RESTING_EDGE'
  | 'OTHER_EDGE'
  | 'DIAGONAL'
  | 'DIAMETER'
  | 'PARALLEL_REFERENCE'
  | 'PERPENDICULAR_REFERENCE';

export type SolvingMethod = 'CHANGE_OF_POSITION' | 'AUXILIARY_PLANE';

export type ProjectionSystem = 'FIRST_ANGLE' | 'THIRD_ANGLE';

export interface PlaneProblemInput {
  shape: PlaneShape;
  isRegular?: boolean;
  sidesCount: number; // Used when shape === 'POLYGON'
  sideLength: number | null; // mm (side for regular polygons, width/base for rectangle/isosceles)
  secondaryLength: number | null; // mm (height for rectangle / isosceles triangle)
  diameter: number | null; // mm (for circle / semicircle)
  diagonalLength: number | null; // Optional explicit diagonal
  labelStart: string; // Starting vertex letter e.g. 'A'

  // Orientation & Position
  initialPlane: InitialReferencePlane; // True shape initially parallel to HP or VP
  restingOn: 'HP' | 'VP' | 'FREE';
  restingFeature: RestingFeature;

  // Offsets when resting in space / parallel
  offsetFromHp: number; // mm above HP
  offsetFromVp: number; // mm in front of VP

  // Primary inclination (around resting feature in Stage 2)
  thetaDeg: number; // Inclination of surface with HP (0..90)
  phiDeg: number; // Inclination of surface with VP (0..90)

  // Structured Secondary / Base Edge / Diagonal configuration fields
  baseEdgeInclinationPlane?: 'HP' | 'VP';
  baseEdgeInclinationDeg?: number;
  cornerRestingOn?: 'HP' | 'VP' | 'FREE';
  diagonalOrDiameterType?: 'DIAGONAL' | 'DIAMETER' | 'NONE';
  diagonalOrDiameterPlane?: 'HP' | 'VP';
  diagonalOrDiameterDeg?: number;

  // Secondary inclination / reference orientation (Stage 3 resolved)
  secondTarget: SecondInclinationTarget;
  secondAngleDeg: number; // Angle of resting edge / diagonal / surface with the other plane

  // Method & display preferences
  solvingMethod: SolvingMethod;
  projectionSystem: ProjectionSystem;
  requestedViews: 'BOTH' | 'TOP_ONLY' | 'FRONT_ONLY';
  showTraces: boolean;
  showAuxiliary: boolean;
  questionText?: string;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface Point3D {
  x: number;
  y: number; // In front of VP (+Y)
  z: number; // Above HP (+Z)
}

export interface ConstructionArc {
  cx: number;
  cy: number;
  r: number;
  startAngleDeg: number;
  endAngleDeg: number;
  label?: string;
  color?: string;
}

export interface ConstructionLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: 'PROJECTOR' | 'LOCUS' | 'AUXILIARY_AXIS' | 'DIMENSION' | 'TRACE' | 'HIDDEN_EDGE' | 'ANGLE_REF';
  label?: string;
  color?: string;
}

export interface ConstructionAngleArc {
  cx: number;
  cy: number;
  r: number;
  startDeg: number;
  endDeg: number;
  label: string;
}

export interface PlaneStageData {
  stageNumber: 1 | 2 | 3;
  title: string;
  subtitle: string;
  labels3D: string[];
  labelsTop: string[];
  labelsFront: string[];
  points3D: Point3D[];
  topView: Point2D[];
  frontView: Point2D[];
  isTrueShapeInTop: boolean;
  isTrueShapeInFront: boolean;
  isEdgeViewInTop: boolean;
  isEdgeViewInFront: boolean;
  hiddenEdgeIndicesTop: number[]; // indices i meaning edge i -> (i+1)%n is hidden
  hiddenEdgeIndicesFront: number[];
  isClosedCurve: boolean; // True for circle
  semiCircleStraightEdgeIndex?: number; // For semicircle, index of diameter edge
  constructionLines: ConstructionLine[];
  constructionArcs: ConstructionArc[];
  angleArcs: ConstructionAngleArc[];
  stageOriginX: number; // Horizontal X offset along XY line for this stage
}

export interface PlaneStepExplanation {
  stepNumber: number;
  stageRef: 1 | 2 | 3;
  title: string;
  whatIsConstructed: string;
  whyNecessary: string;
  geometricPrinciple: string;
  involvedElements: string;
  whatToObserve: string;
}

export interface PlaneValidationCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
  severity: 'pass' | 'warning' | 'error';
}

export interface GivenDerivedItem {
  parameter: string;
  value: string;
  source: 'GIVEN' | 'DERIVED';
}

export interface AuxiliaryViewData {
  axisP1: Point2D;
  axisP2: Point2D;
  axisLabelStart: string;
  axisLabelEnd: string;
  projectedPoints: Point2D[];
  labels: string[];
  projectors: [Point2D, Point2D][];
  isClosedCurve: boolean;
  title: string;
  angleDeg: number;
}

export interface PlaneTracesData {
  hasHT: boolean;
  hasVT: boolean;
  htLine?: [Point2D, Point2D];
  vtLine?: [Point2D, Point2D];
  htDescription: string;
  vtDescription: string;
}

export type PlaneValidationStatus =
  | 'VALID'
  | 'INCOMPLETE'
  | 'CONTRADICTORY'
  | 'IMPOSSIBLE';

export interface ComputedPlane {
  input: PlaneProblemInput;
  isValid: boolean;
  validationStatus: PlaneValidationStatus;
  validationMessages: string[];
  clarificationQuestions: string[];
  validationChecks: PlaneValidationCheck[];
  givenVsDerived: GivenDerivedItem[];
  stages: PlaneStageData[];
  finalStage: PlaneStageData | null;
  auxiliaryView: AuxiliaryViewData | null;
  traces: PlaneTracesData;
  steps: PlaneStepExplanation[];
  summary: {
    shapeName: string;
    vertexCount: number;
    trueAreaMm2: number;
    truePerimeterMm: number;
    effectiveThetaDeg: number;
    effectivePhiDeg: number;
    apparentAngleDeg: number | null;
    methodLabel: string;
    orientationCategory: string;
  };
}

export interface PlanePresetProblem {
  id: string;
  title: string;
  category: string;
  questionText: string;
  input: PlaneProblemInput;
}
