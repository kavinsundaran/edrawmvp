/**
 * server/straightLineDomain.ts
 *
 * Canonical domain contract for the Engineering Drawing — Straight Lines module.
 * Step 1 (refined 1.2): notation, invariants, geometric conventions, validity
 * conditions, and consistency checks.
 *
 * This module is DECLARATIVE ONLY. It performs no OCR, no parameter extraction,
 * no equation solving, no trace generation, and no rendering.
 *
 * Notation mapping from legacy formula sheets:
 *   Δx  -> dx   (non-negative magnitude along XY)
 *   Δy  -> DEP  (non-negative magnitude of distance difference from VP)
 *   Δz  -> dz   (non-negative magnitude of height difference relative to HP)
 *
 * Angle convention: theta, phi, alpha, and beta are acute angles in [0°, 90°]
 * (including boundary values where geometrically valid).
 *
 * Validity: a straight-line segment requires L > 0. L = 0 is degenerate and
 * does not define inclination angles. Other length and component magnitudes
 * (lf, lt, dx, DEP, dz) remain non-negative.
 */

export const STRAIGHT_LINE_DOMAIN_VERSION = "1.2.0" as const;

/* -------------------------------------------------------------------------- */
/* Units                                                                      */
/* -------------------------------------------------------------------------- */

export type LengthUnit = "mm";
export type AngleUnit = "deg";

export const LENGTH_UNIT: LengthUnit = "mm";
export const ANGLE_UNIT: AngleUnit = "deg";

/* -------------------------------------------------------------------------- */
/* Variable symbol unions                                                     */
/* -------------------------------------------------------------------------- */

export type StraightLineLengthSymbol = "L" | "lf" | "lt" | "dx" | "DEP" | "dz";
export type StraightLineAngleSymbol = "theta" | "phi" | "alpha" | "beta";

export type StraightLineVariableSymbol =
  | StraightLineLengthSymbol
  | StraightLineAngleSymbol;

/* -------------------------------------------------------------------------- */
/* Variable metadata                                                          */
/* -------------------------------------------------------------------------- */

export interface LengthVariable {
  readonly kind: "length";
  readonly symbol: StraightLineLengthSymbol;
  readonly name: string;
  readonly unit: LengthUnit;
  readonly description: string;
  /** Length magnitudes are non-negative by definition. */
  readonly nonNegative: true;
  /**
   * When true, this length must be strictly greater than zero for a valid
   * straight-line segment. Only `L` carries this constraint; L = 0 is
   * degenerate and does not define inclination angles.
   */
  readonly mustBePositive?: true;
}

export interface AngleVariable {
  readonly kind: "angle";
  readonly symbol: StraightLineAngleSymbol;
  readonly name: string;
  readonly unit: AngleUnit;
  readonly description: string;
  /** Angles use the acute-angle convention. */
  readonly convention: "acute";
  /** Inclusive lower bound in degrees. */
  readonly minDeg: 0;
  /** Inclusive upper bound in degrees. */
  readonly maxDeg: 90;
}

export type StraightLineVariable = LengthVariable | AngleVariable;

export const STRAIGHT_LINE_VARIABLES = {
  L: {
    kind: "length",
    symbol: "L",
    name: "True length",
    unit: "mm",
    description:
      "True length of the line segment. Must be strictly positive (L > 0); " +
      "L = 0 is degenerate and does not define inclination angles.",
    nonNegative: true,
    mustBePositive: true,
  },
  lf: {
    kind: "length",
    symbol: "lf",
    name: "Front-view length",
    unit: "mm",
    description: "Front-view (elevation) length of the line.",
    nonNegative: true,
  },
  lt: {
    kind: "length",
    symbol: "lt",
    name: "Top-view length",
    unit: "mm",
    description: "Top-view (plan) length of the line.",
    nonNegative: true,
  },
  dx: {
    kind: "length",
    symbol: "dx",
    name: "XY component magnitude",
    unit: "mm",
    description:
      "Non-negative magnitude of the line's component parallel to the XY reference line. " +
      "Distinct from DEP; do not conflate the two.",
    nonNegative: true,
  },
  DEP: {
    kind: "length",
    symbol: "DEP",
    name: "VP distance difference magnitude",
    unit: "mm",
    description:
      "Non-negative magnitude of the difference between the endpoints' distances from VP: |Δy|. " +
      "Distinct from dx; do not conflate the two.",
    nonNegative: true,
  },
  dz: {
    kind: "length",
    symbol: "dz",
    name: "Height difference magnitude",
    unit: "mm",
    description:
      "Non-negative magnitude of the difference between the endpoints' heights relative to HP: |Δz|.",
    nonNegative: true,
  },
  theta: {
    kind: "angle",
    symbol: "theta",
    name: "True inclination with HP",
    unit: "deg",
    description:
      "True inclination of the line with HP. Acute-angle convention; valid range [0°, 90°] " +
      "including boundary values where geometrically valid. Undefined when L = 0.",
    convention: "acute",
    minDeg: 0,
    maxDeg: 90,
  },
  phi: {
    kind: "angle",
    symbol: "phi",
    name: "True inclination with VP",
    unit: "deg",
    description:
      "True inclination of the line with VP. Acute-angle convention; valid range [0°, 90°] " +
      "including boundary values where geometrically valid. Undefined when L = 0.",
    convention: "acute",
    minDeg: 0,
    maxDeg: 90,
  },
  alpha: {
    kind: "angle",
    symbol: "alpha",
    name: "Front-view angle with XY",
    unit: "deg",
    description:
      "Apparent angle of the front view with XY. Acute-angle convention; valid range [0°, 90°] " +
      "including boundary values where geometrically valid.",
    convention: "acute",
    minDeg: 0,
    maxDeg: 90,
  },
  beta: {
    kind: "angle",
    symbol: "beta",
    name: "Top-view angle with XY",
    unit: "deg",
    description:
      "Apparent angle of the top view with XY. Acute-angle convention; valid range [0°, 90°] " +
      "including boundary values where geometrically valid.",
    convention: "acute",
    minDeg: 0,
    maxDeg: 90,
  },
} as const satisfies Record<StraightLineVariableSymbol, StraightLineVariable>;

/* -------------------------------------------------------------------------- */
/* Equation metadata schema                                                   */
/* -------------------------------------------------------------------------- */

export type StraightLineEquationId =
  | "EQ_LF_FROM_DX_DZ"
  | "EQ_LT_FROM_DX_DEP"
  | "EQ_L_FROM_COMPONENTS"
  | "EQ_DX_FROM_LF_ALPHA"
  | "EQ_DX_FROM_LT_BETA"
  | "EQ_DZ_FROM_L_THETA"
  | "EQ_DEP_FROM_L_PHI"
  | "EQ_CONSIST_FRONT_VIEW"
  | "EQ_CONSIST_TOP_VIEW"
  | "EQ_CONSIST_L2_LF2_DEP2"
  | "EQ_CONSIST_L2_LT2_DZ2"
  | "EQ_CONSIST_COMMON_COMPONENT"
  | "EQ_FEASIBILITY_SIN"
  | "EQ_FEASIBILITY_COS";

export type StraightLineEquationKind = "formula" | "equality" | "inequality";

export type InequalityOperator = ">=" | "<=" | ">" | "<";

/**
 * Role of an equation within the domain contract.
 *
 * - "active": canonical equation used for validation and consistency checks.
 * - "equivalentReference": retained in the contract only to document an
 *   algebraic equivalence to an active equation. It must not be evaluated as
 *   an independent active check.
 */
export type StraightLineEquationRole = "active" | "equivalentReference";

/**
 * A formula defines one target variable in terms of a single expression.
 * `expression` is a symbolic string for validation/documentation only and
 * MUST NOT be passed to eval() or any dynamic execution mechanism.
 *
 * Formula equations describe valid derivation relationships. They do not
 * authorize overwriting explicit input givens; conflicting givens must be
 * reported as contradictions rather than silently replaced.
 */
export interface FormulaEquation {
  readonly kind: "formula";
  readonly id: StraightLineEquationId;
  readonly description: string;
  readonly target: StraightLineVariableSymbol;
  readonly expression: string;
  readonly dependencies: readonly StraightLineVariableSymbol[];
  readonly role: StraightLineEquationRole;
}

/**
 * An equality asserts that two expressions are equal.
 * Each side is a single expression (never a chain of equalities).
 */
export interface EqualityEquation {
  readonly kind: "equality";
  readonly id: StraightLineEquationId;
  readonly description: string;
  readonly left: string;
  readonly right: string;
  readonly dependencies: readonly StraightLineVariableSymbol[];
  readonly role: StraightLineEquationRole;
}

/**
 * An inequality asserts a single relational constraint between two expressions.
 * Feasibility constraints between two angles are represented here, never as
 * `lhs = <single angle>`.
 */
export interface InequalityEquation {
  readonly kind: "inequality";
  readonly id: StraightLineEquationId;
  readonly description: string;
  readonly left: string;
  readonly operator: InequalityOperator;
  readonly right: string;
  readonly dependencies: readonly StraightLineVariableSymbol[];
  readonly role: StraightLineEquationRole;
  /**
   * When present, another equation that is algebraically equivalent to this
   * one. Used to document equivalence between alternate feasibility forms.
   */
  readonly equivalentTo?: StraightLineEquationId;
}

export type StraightLineEquation =
  | FormulaEquation
  | EqualityEquation
  | InequalityEquation;

export const STRAIGHT_LINE_EQUATIONS = {
  /* ---- Formulas: single target variable in terms of one expression ---- */

  EQ_LF_FROM_DX_DZ: {
    kind: "formula",
    id: "EQ_LF_FROM_DX_DZ",
    description: "Front-view length from the XY and height components.",
    target: "lf",
    expression: "sqrt(dx^2 + dz^2)",
    dependencies: ["dx", "dz"],
    role: "active",
  },
  EQ_LT_FROM_DX_DEP: {
    kind: "formula",
    id: "EQ_LT_FROM_DX_DEP",
    description: "Top-view length from the XY and VP-distance components.",
    target: "lt",
    expression: "sqrt(dx^2 + DEP^2)",
    dependencies: ["dx", "DEP"],
    role: "active",
  },
  EQ_L_FROM_COMPONENTS: {
    kind: "formula",
    id: "EQ_L_FROM_COMPONENTS",
    description: "True length from all three orthogonal components.",
    target: "L",
    expression: "sqrt(dx^2 + DEP^2 + dz^2)",
    dependencies: ["dx", "DEP", "dz"],
    role: "active",
  },
  EQ_DX_FROM_LF_ALPHA: {
    kind: "formula",
    id: "EQ_DX_FROM_LF_ALPHA",
    description: "XY component from front-view length and front-view angle.",
    target: "dx",
    expression: "lf * cos(alpha)",
    dependencies: ["lf", "alpha"],
    role: "active",
  },
  EQ_DX_FROM_LT_BETA: {
    kind: "formula",
    id: "EQ_DX_FROM_LT_BETA",
    description: "XY component from top-view length and top-view angle.",
    target: "dx",
    expression: "lt * cos(beta)",
    dependencies: ["lt", "beta"],
    role: "active",
  },
  EQ_DZ_FROM_L_THETA: {
    kind: "formula",
    id: "EQ_DZ_FROM_L_THETA",
    description: "Height difference from true length and inclination with HP.",
    target: "dz",
    expression: "L * sin(theta)",
    dependencies: ["L", "theta"],
    role: "active",
  },
  EQ_DEP_FROM_L_PHI: {
    kind: "formula",
    id: "EQ_DEP_FROM_L_PHI",
    description: "VP distance difference from true length and inclination with VP.",
    target: "DEP",
    expression: "L * sin(phi)",
    dependencies: ["L", "phi"],
    role: "active",
  },

  /* ---- Equalities: two-sided relationships (consistency checks) ---- */

  EQ_CONSIST_FRONT_VIEW: {
    kind: "equality",
    id: "EQ_CONSIST_FRONT_VIEW",
    description:
      "Front-view consistency: squared front-view length equals squared XY plus squared height component.",
    left: "lf^2",
    right: "dx^2 + dz^2",
    dependencies: ["lf", "dx", "dz"],
    role: "active",
  },
  EQ_CONSIST_TOP_VIEW: {
    kind: "equality",
    id: "EQ_CONSIST_TOP_VIEW",
    description:
      "Top-view consistency: squared top-view length equals squared XY plus squared VP-distance difference.",
    left: "lt^2",
    right: "dx^2 + DEP^2",
    dependencies: ["lt", "dx", "DEP"],
    role: "active",
  },
  EQ_CONSIST_L2_LF2_DEP2: {
    kind: "equality",
    id: "EQ_CONSIST_L2_LF2_DEP2",
    description:
      "True-length consistency (front form): squared true length equals squared front-view length plus squared VP-distance difference.",
    left: "L^2",
    right: "lf^2 + DEP^2",
    dependencies: ["L", "lf", "DEP"],
    role: "active",
  },
  EQ_CONSIST_L2_LT2_DZ2: {
    kind: "equality",
    id: "EQ_CONSIST_L2_LT2_DZ2",
    description:
      "True-length consistency (top form): squared true length equals squared top-view length plus squared height difference.",
    left: "L^2",
    right: "lt^2 + dz^2",
    dependencies: ["L", "lt", "dz"],
    role: "active",
  },
  EQ_CONSIST_COMMON_COMPONENT: {
    kind: "equality",
    id: "EQ_CONSIST_COMMON_COMPONENT",
    description:
      "Common XY component: lf*cos(alpha) and lt*cos(beta) both identify the same dx. " +
      "Combined with EQ_DX_FROM_LF_ALPHA and EQ_DX_FROM_LT_BETA this expresses " +
      "dx = lf*cos(alpha) = lt*cos(beta).",
    left: "lf * cos(alpha)",
    right: "lt * cos(beta)",
    dependencies: ["lf", "alpha", "lt", "beta", "dx"],
    role: "active",
  },

  /* ---- Inequalities: feasibility constraints between two angles ---- */

  EQ_FEASIBILITY_SIN: {
    kind: "inequality",
    id: "EQ_FEASIBILITY_SIN",
    description:
      "Canonical active inclination feasibility constraint on theta and phi (sine form).",
    left: "sin^2(theta) + sin^2(phi)",
    operator: "<=",
    right: "1",
    dependencies: ["theta", "phi"],
    role: "active",
  },
  EQ_FEASIBILITY_COS: {
    kind: "inequality",
    id: "EQ_FEASIBILITY_COS",
    description:
      "Algebraically equivalent representation of EQ_FEASIBILITY_SIN (cosine form). " +
      "Using cos^2(x) = 1 - sin^2(x), cos^2(theta) + cos^2(phi) >= 1  <=>  " +
      "sin^2(theta) + sin^2(phi) <= 1. Retained as a reference representation " +
      "only; EQ_FEASIBILITY_SIN is the canonical active check.",
    left: "cos^2(theta) + cos^2(phi)",
    operator: ">=",
    right: "1",
    dependencies: ["theta", "phi"],
    role: "equivalentReference",
    equivalentTo: "EQ_FEASIBILITY_SIN",
  },
} as const satisfies Record<StraightLineEquationId, StraightLineEquation>;

/* -------------------------------------------------------------------------- */
/* Active consistency-check equation identifiers                              */
/* -------------------------------------------------------------------------- */

/**
 * Active consistency-check equations. Equivalent reference representations
 * (for example EQ_FEASIBILITY_COS) are intentionally excluded so they are
 * not treated as independent active validation checks.
 */
export const STRAIGHT_LINE_CONSISTENCY_EQUATION_IDS = [
  "EQ_CONSIST_FRONT_VIEW",
  "EQ_CONSIST_TOP_VIEW",
  "EQ_CONSIST_L2_LF2_DEP2",
  "EQ_CONSIST_L2_LT2_DZ2",
  "EQ_CONSIST_COMMON_COMPONENT",
  "EQ_FEASIBILITY_SIN",
] as const satisfies readonly StraightLineEquationId[];

export type StraightLineConsistencyEquationId =
  (typeof STRAIGHT_LINE_CONSISTENCY_EQUATION_IDS)[number];

/* -------------------------------------------------------------------------- */
/* Validity conditions                                                        */
/* -------------------------------------------------------------------------- */

export interface StraightLineValidityCondition {
  readonly id: string;
  readonly description: string;
  readonly expression: string;
}

export const STRAIGHT_LINE_VALIDITY_CONDITIONS = [
  {
    id: "VALID_L_POSITIVE",
    description:
      "A straight-line segment must have strictly positive true length. " +
      "L = 0 is degenerate and does not define inclination angles theta or phi. " +
      "Other length and component magnitudes (lf, lt, dx, DEP, dz) remain non-negative.",
    expression: "L > 0",
  },
] as const satisfies readonly StraightLineValidityCondition[];

/* -------------------------------------------------------------------------- */
/* Geometric conventions and assumptions                                      */
/* -------------------------------------------------------------------------- */

export const STRAIGHT_LINE_ASSUMPTIONS = [
  "Lengths are measured in millimetres (mm).",
  "Angles are measured in degrees (deg) at the application boundary.",
  "Trigonometric implementations may require radians internally; conversion is the responsibility of the calculation layer and must not be silently assumed here.",
  "dx, dz, and DEP are non-negative magnitudes. Endpoint signs and direction are separate from these magnitudes; never infer whether an endpoint lies above/below HP or in front of/behind VP from magnitudes alone.",
  "A valid straight-line segment requires L > 0. L = 0 is degenerate and does not define inclination angles. The other length and component magnitudes remain non-negative.",
  "theta, phi, alpha, and beta use the acute-angle convention and are valid in the inclusive range [0°, 90°] where geometrically valid.",
  "theta is the true inclination of the line with HP; phi is the true inclination with VP.",
  "alpha is the apparent angle of the front view with XY; beta is the apparent angle of the top view with XY.",
  "When only magnitudes are known, preserve unresolved sign/orientation ambiguity.",
  "A question's explicitly stated values are givens; a calculated value must never silently replace a conflicting given.",
  "Formula equations describe valid derivation relationships only. They do not authorize overwriting explicit input givens; conflicting givens must be reported as contradictions rather than silently replaced.",
  "This module defines geometry and notation only. It must not perform OCR, extract parameters from natural language, solve equations, generate traces, or render drawings.",
  "DEP and dx are distinct geometric components and must never be conflated.",
  "Inclination feasibility is canonically represented by sin^2(theta) + sin^2(phi) <= 1 (EQ_FEASIBILITY_SIN). The cosine form cos^2(theta) + cos^2(phi) >= 1 (EQ_FEASIBILITY_COS) is retained only as an algebraically equivalent reference representation, not as an independent active check.",
  "No equation expression in this module is executable code; symbolic strings are metadata for validation and documentation only.",
] as const;

export type StraightLineAssumption = (typeof STRAIGHT_LINE_ASSUMPTIONS)[number];

/* -------------------------------------------------------------------------- */
/* Convenience aggregate                                                      */
/* -------------------------------------------------------------------------- */

export const STRAIGHT_LINE_DOMAIN = {
  version: STRAIGHT_LINE_DOMAIN_VERSION,
  variables: STRAIGHT_LINE_VARIABLES,
  equations: STRAIGHT_LINE_EQUATIONS,
  consistencyEquationIds: STRAIGHT_LINE_CONSISTENCY_EQUATION_IDS,
  validityConditions: STRAIGHT_LINE_VALIDITY_CONDITIONS,
  assumptions: STRAIGHT_LINE_ASSUMPTIONS,
  units: {
    length: LENGTH_UNIT,
    angle: ANGLE_UNIT,
  },
} as const;

export type StraightLineDomain = typeof STRAIGHT_LINE_DOMAIN;