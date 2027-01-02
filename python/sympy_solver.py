#!/usr/bin/env python3
"""
Capybara Engineering Drawing — Python + SymPy Calculation Engine
Module: Projection of Straight Lines (First-Angle Orthographic Projection, BIS SP 46:2003)

Reads a single JSON request on stdin and writes a single structured JSON response on stdout.
SECURITY:
- Never uses eval(), exec(), or sympy.sympify() on untrusted input.
- Only executes explicitly defined equations inside a supported-problem registry.
- Strictly enforces validation.ready_for_solver == True before calculating.
- Never silently replaces SymPy with non-SymPy fallback math when SymPy is unavailable.
"""

from __future__ import annotations

import json
import math
import sys
from typing import Any, Callable, Dict, List, Optional, Tuple

SUPPORTED_UNITS_LENGTH = {"mm"}
SUPPORTED_UNITS_ANGLE = {"deg"}
SUPPORTED_PROBLEM_TYPES = {"LINE"}

# Physical sanity bounds (mm and degrees) to reject malformed / adversarial inputs
MAX_LENGTH_MM = 100_000.0
MIN_POSITIVE_LENGTH_MM = 1e-6
MIN_COORD_MM = -100_000.0
MAX_COORD_MM = 100_000.0
MAX_ANGLE_DEG = 180.0

# Tight mathematical consistency tolerance vs textbook rounding tolerance
MATH_TOL = 1e-6
ROUND_DECIMALS = 4

# Optional runtime import of SymPy (honestly reported if unavailable)
try:
    import sympy as sp  # type: ignore

    SYMPY_AVAILABLE = True
    SYMPY_VERSION = getattr(sp, "__version__", "unknown")
    SYMPY_IMPORT_ERROR: Optional[str] = None
except ImportError as exc:
    sp = None  # type: ignore
    SYMPY_AVAILABLE = False
    SYMPY_VERSION = None
    SYMPY_IMPORT_ERROR = str(exc)


STATUS_TO_RESULT_STATE: Dict[str, str] = {
    "solved": "VALID",
    "inconsistent": "INCONSISTENT",
    "underdetermined": "UNDERDETERMINED",
    "unsupported": "UNSUPPORTED",
    "rejected": "INSUFFICIENT_INPUT",
    "runtime_unavailable": "UNSUPPORTED",
    "error": "ERROR",
}


def _base_response(
    status: str,
    problem_type: str = "UNKNOWN",
    input_parameters: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    return {
        "status": status,
        "result_state": STATUS_TO_RESULT_STATE.get(status, "ERROR"),
        "problem_type": problem_type,
        "engine": {
            "runtime": "python",
            "python_version": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
            "sympy_available": SYMPY_AVAILABLE,
            "sympy_version": SYMPY_VERSION,
        },
        "input_parameters": input_parameters if input_parameters is not None else {},
        "calculated_parameters": {},
        "equations_used": [],
        "consistency_checks": [],
        "unresolved_parameters": [],
        "warnings": [],
        "errors": [],
        "ready_for_geometry": False,
    }


def _add_check(
    resp: Dict[str, Any],
    code: str,
    severity: str,
    message: str,
    equation: Optional[str] = None,
    residual: Optional[float] = None,
) -> None:
    entry: Dict[str, Any] = {
        "code": code,
        "severity": severity,  # "pass" | "warning" | "error"
        "message": message,
    }
    if equation is not None:
        entry["equation"] = equation
    if residual is not None and math.isfinite(residual):
        entry["residual"] = round(residual, 8)
    resp["consistency_checks"].append(entry)


def _is_valid_finite_number(val: Any) -> bool:
    if isinstance(val, bool):
        return False
    if not isinstance(val, (int, float)):
        return False
    return math.isfinite(float(val))


def _validate_optional_number(
    schema: Dict[str, Any],
    key: str,
    *,
    min_val: float,
    max_val: float,
    strictly_positive: bool = False,
    errors: List[str],
) -> Optional[float]:
    if key not in schema or schema[key] is None:
        return None
    val = schema[key]
    if not _is_valid_finite_number(val):
        errors.append(f"Field '{key}' must be a finite number or null.")
        return None
    num = float(val)
    if strictly_positive and num <= MIN_POSITIVE_LENGTH_MM:
        errors.append(f"Field '{key}' must be strictly positive (> 0 mm); got {num}.")
        return None
    if num < min_val or num > max_val:
        errors.append(f"Field '{key}' value {num} is out of allowed bounds [{min_val}, {max_val}].")
        return None
    return num


def _validate_gate_and_schema(payload: Any) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """
    Validates outer payload, validation.ready_for_solver gate, units, problem type,
    and numeric bounds. Returns (normalized_inputs, None) on success or (None, error_response).
    """
    if not isinstance(payload, dict):
        resp = _base_response("rejected")
        resp["errors"].append("Malformed payload: expected a JSON object.")
        return None, resp

    validation = payload.get("validation")
    if not isinstance(validation, dict):
        resp = _base_response("rejected")
        resp["errors"].append("Missing 'validation' object. Solver gate requires validation.ready_for_solver == true.")
        return None, resp

    ready = validation.get("ready_for_solver")
    if ready is not True:
        raw_schema = payload.get("solver_schema")
        pt = raw_schema.get("object_type", "UNKNOWN") if isinstance(raw_schema, dict) else "UNKNOWN"
        resp = _base_response("rejected", problem_type=str(pt))
        resp["errors"].append("Solver gate blocked calculation: validation.ready_for_solver is not true.")
        schema_errors = validation.get("schema_errors")
        if isinstance(schema_errors, list):
            for e in schema_errors:
                resp["errors"].append(str(e))
        warnings = validation.get("warnings")
        if isinstance(warnings, list):
            for w in warnings:
                resp["warnings"].append(str(w))
        return None, resp

    # Check unresolved ambiguities if supplied
    ambiguities = payload.get("ambiguities")
    if isinstance(ambiguities, list):
        critical = [a for a in ambiguities if isinstance(a, dict) and a.get("severity") == "critical"]
        if critical:
            raw_schema = payload.get("solver_schema")
            pt = raw_schema.get("object_type", "UNKNOWN") if isinstance(raw_schema, dict) else "UNKNOWN"
            resp = _base_response("rejected", problem_type=str(pt))
            resp["errors"].append("Solver gate blocked calculation: unresolved critical ambiguities remain.")
            for a in critical:
                resp["errors"].append(f"Ambiguity on '{a.get('field', 'unknown')}': {a.get('reason', '')}")
            return None, resp

    schema = payload.get("solver_schema")
    if not isinstance(schema, dict):
        resp = _base_response("rejected")
        resp["errors"].append("Missing or malformed 'solver_schema' object.")
        return None, resp

    # Validate explicit unit declarations if provided
    units = payload.get("units")
    if units is not None:
        if not isinstance(units, dict):
            resp = _base_response("rejected")
            resp["errors"].append("Malformed 'units' object.")
            return None, resp
        len_unit = str(units.get("length", "mm")).strip().lower()
        ang_unit = str(units.get("angle", "deg")).strip().lower()
        if len_unit not in SUPPORTED_UNITS_LENGTH:
            resp = _base_response("rejected", problem_type=str(schema.get("object_type", "UNKNOWN")))
            resp["errors"].append(f"Invalid length unit '{len_unit}'. Expected 'mm' internally.")
            return None, resp
        if ang_unit not in SUPPORTED_UNITS_ANGLE:
            resp = _base_response("rejected", problem_type=str(schema.get("object_type", "UNKNOWN")))
            resp["errors"].append(f"Invalid angle unit '{ang_unit}'. Expected 'deg' externally.")
            return None, resp

    # Reject unknown units in extraction.dimensions if provided
    extraction = payload.get("extraction")
    if isinstance(extraction, dict):
        for dim in extraction.get("dimensions") or []:
            if isinstance(dim, dict) and dim.get("value") is not None:
                dim_unit = str(dim.get("unit", "unknown")).strip().lower()
                if dim_unit != "mm":
                    resp = _base_response("rejected", problem_type=str(schema.get("object_type", "UNKNOWN")))
                    resp["errors"].append(
                        f"Dimension '{dim.get('label', 'unknown')}' has non-normalized unit '{dim_unit}'. "
                        "Normalize lengths to 'mm' before solving."
                    )
                    return None, resp
                if dim.get("status") == "ambiguous":
                    resp = _base_response("rejected", problem_type=str(schema.get("object_type", "UNKNOWN")))
                    resp["errors"].append(f"Dimension '{dim.get('label', 'unknown')}' is marked ambiguous.")
                    return None, resp
        for ang in extraction.get("angles") or []:
            if isinstance(ang, dict) and ang.get("value_deg") is not None and ang.get("status") == "ambiguous":
                resp = _base_response("rejected", problem_type=str(schema.get("object_type", "UNKNOWN")))
                resp["errors"].append(f"Angle '{ang.get('label', 'unknown')}' is marked ambiguous.")
                return None, resp

    raw_type = schema.get("object_type")
    if not isinstance(raw_type, str) or not raw_type.strip():
        resp = _base_response("rejected")
        resp["errors"].append("Missing 'solver_schema.object_type'.")
        return None, resp
    problem_type = raw_type.strip().upper()

    if problem_type not in SUPPORTED_PROBLEM_TYPES:
        resp = _base_response("unsupported", problem_type=problem_type)
        resp["errors"].append(
            f"Problem type '{problem_type}' is not yet supported by the SymPy solver registry. "
            f"Currently supported: {sorted(SUPPORTED_PROBLEM_TYPES)}."
        )
        return None, resp

    # Validate booleans
    for bkey in ("is_parallel_to_hp", "is_parallel_to_vp", "is_perpendicular_to_hp", "is_perpendicular_to_vp"):
        if bkey in schema and schema[bkey] is not None and not isinstance(schema[bkey], bool):
            resp = _base_response("rejected", problem_type=problem_type)
            resp["errors"].append(f"Field '{bkey}' must be a boolean.")
            return None, resp

    errors: List[str] = []
    tl = _validate_optional_number(schema, "true_length_mm", min_val=0.0, max_val=MAX_LENGTH_MM, strictly_positive=True, errors=errors)
    fv = _validate_optional_number(schema, "front_view_length_mm", min_val=0.0, max_val=MAX_LENGTH_MM, strictly_positive=False, errors=errors)
    tv = _validate_optional_number(schema, "top_view_length_mm", min_val=0.0, max_val=MAX_LENGTH_MM, strictly_positive=False, errors=errors)
    dep = _validate_optional_number(schema, "dep_projector_distance_mm", min_val=0.0, max_val=MAX_LENGTH_MM, strictly_positive=False, errors=errors)

    p_hp = _validate_optional_number(schema, "p_above_hp_mm", min_val=MIN_COORD_MM, max_val=MAX_COORD_MM, errors=errors)
    p_vp = _validate_optional_number(schema, "p_in_front_of_vp_mm", min_val=MIN_COORD_MM, max_val=MAX_COORD_MM, errors=errors)
    q_hp = _validate_optional_number(schema, "q_above_hp_mm", min_val=MIN_COORD_MM, max_val=MAX_COORD_MM, errors=errors)
    q_vp = _validate_optional_number(schema, "q_in_front_of_vp_mm", min_val=MIN_COORD_MM, max_val=MAX_COORD_MM, errors=errors)

    theta = _validate_optional_number(schema, "theta_hp_deg", min_val=0.0, max_val=MAX_ANGLE_DEG, errors=errors)
    phi = _validate_optional_number(schema, "phi_vp_deg", min_val=0.0, max_val=MAX_ANGLE_DEG, errors=errors)
    alpha = _validate_optional_number(schema, "alpha_apparent_fv_deg", min_val=0.0, max_val=MAX_ANGLE_DEG, errors=errors)
    beta = _validate_optional_number(schema, "beta_apparent_tv_deg", min_val=0.0, max_val=MAX_ANGLE_DEG, errors=errors)

    if errors:
        resp = _base_response("rejected", problem_type=problem_type)
        resp["errors"].extend(errors)
        return None, resp

    normalized = {
        "problem_type": problem_type,
        "line_name": schema.get("line_name"),
        "start_point": schema.get("start_point"),
        "end_point": schema.get("end_point"),
        "true_length_mm": tl,
        "front_view_length_mm": fv,
        "top_view_length_mm": tv,
        "dep_projector_distance_mm": dep,
        "p_above_hp_mm": p_hp,
        "p_in_front_of_vp_mm": p_vp,
        "q_above_hp_mm": q_hp,
        "q_in_front_of_vp_mm": q_vp,
        "theta_hp_deg": theta,
        "phi_vp_deg": phi,
        "alpha_apparent_fv_deg": alpha,
        "beta_apparent_tv_deg": beta,
        "is_parallel_to_hp": bool(schema.get("is_parallel_to_hp", False)),
        "is_parallel_to_vp": bool(schema.get("is_parallel_to_vp", False)),
        "is_perpendicular_to_hp": bool(schema.get("is_perpendicular_to_hp", False)),
        "is_perpendicular_to_vp": bool(schema.get("is_perpendicular_to_vp", False)),
    }
    return normalized, None


def _f(expr: Any) -> float:
    return float(sp.N(expr, 30))


def _r(val: Optional[float]) -> Optional[float]:
    if val is None or not math.isfinite(val):
        return None
    if abs(val) < 1e-12:
        return 0.0
    return round(val, ROUND_DECIMALS)


def _solve_straight_line_sympy(inputs: Dict[str, Any]) -> Dict[str, Any]:
    """
    SymPy-powered solver for First-Angle Orthographic Projection of Straight Lines.
    Only applies verified formulas matching Capybara's linesMath.ts and
    straightLineDomainKnowledge.ts. Never assumes missing geometric conditions.
    """
    resp = _base_response("pending", problem_type="LINE", input_parameters=inputs)

    tl_in: Optional[float] = inputs["true_length_mm"]
    fv_in: Optional[float] = inputs["front_view_length_mm"]
    tv_in: Optional[float] = inputs["top_view_length_mm"]
    dep_in: Optional[float] = inputs["dep_projector_distance_mm"]
    p_hp: Optional[float] = inputs["p_above_hp_mm"]
    p_vp: Optional[float] = inputs["p_in_front_of_vp_mm"]
    q_hp: Optional[float] = inputs["q_above_hp_mm"]
    q_vp: Optional[float] = inputs["q_in_front_of_vp_mm"]
    theta_in: Optional[float] = inputs["theta_hp_deg"]
    phi_in: Optional[float] = inputs["phi_vp_deg"]
    alpha_in: Optional[float] = inputs["alpha_apparent_fv_deg"]
    beta_in: Optional[float] = inputs["beta_apparent_tv_deg"]

    par_hp: bool = inputs["is_parallel_to_hp"]
    par_vp: bool = inputs["is_parallel_to_vp"]
    perp_hp: bool = inputs["is_perpendicular_to_hp"]
    perp_vp: bool = inputs["is_perpendicular_to_vp"]

    # Step 1: Check explicit boolean orientation conflicts
    if par_hp and perp_hp:
        _add_check(resp, "HP_PARALLEL_PERPENDICULAR_CONFLICT", "error", "Line cannot be both parallel and perpendicular to HP.")
    if par_vp and perp_vp:
        _add_check(resp, "VP_PARALLEL_PERPENDICULAR_CONFLICT", "error", "Line cannot be both parallel and perpendicular to VP.")
    if perp_hp and perp_vp:
        _add_check(resp, "BOTH_PERPENDICULAR_CONFLICT", "error", "Line cannot be simultaneously perpendicular to both HP and VP.")

    # Derive explicit angle implications from stated boolean constraints (without inventing)
    theta_deg: Optional[float] = theta_in
    phi_deg: Optional[float] = phi_in

    if perp_hp:
        if theta_in is not None and abs(theta_in - 90.0) > MATH_TOL:
            _add_check(resp, "PERP_HP_ANGLE_CONFLICT", "error", f"Line stated perpendicular to HP conflicts with theta={theta_in}° (expected 90°).")
        if phi_in is not None and abs(phi_in - 0.0) > MATH_TOL:
            _add_check(resp, "PERP_HP_PHI_CONFLICT", "error", f"Line stated perpendicular to HP conflicts with phi={phi_in}° (expected 0°).")
        theta_deg = 90.0
        phi_deg = 0.0
        resp["equations_used"].append("perpendicular_to_HP => theta = 90°, phi = 0°")
    elif perp_vp:
        if phi_in is not None and abs(phi_in - 90.0) > MATH_TOL:
            _add_check(resp, "PERP_VP_ANGLE_CONFLICT", "error", f"Line stated perpendicular to VP conflicts with phi={phi_in}° (expected 90°).")
        if theta_in is not None and abs(theta_in - 0.0) > MATH_TOL:
            _add_check(resp, "PERP_VP_THETA_CONFLICT", "error", f"Line stated perpendicular to VP conflicts with theta={theta_in}° (expected 0°).")
        theta_deg = 0.0
        phi_deg = 90.0
        resp["equations_used"].append("perpendicular_to_VP => phi = 90°, theta = 0°")
    else:
        if par_hp:
            if theta_in is not None and abs(theta_in) > MATH_TOL:
                _add_check(resp, "PARALLEL_HP_CONFLICT", "error", f"Line stated parallel to HP conflicts with theta={theta_in}° (expected 0°).")
            theta_deg = 0.0
            resp["equations_used"].append("parallel_to_HP => theta = 0°")
        if par_vp:
            if phi_in is not None and abs(phi_in) > MATH_TOL:
                _add_check(resp, "PARALLEL_VP_CONFLICT", "error", f"Line stated parallel to VP conflicts with phi={phi_in}° (expected 0°).")
            phi_deg = 0.0
            resp["equations_used"].append("parallel_to_VP => phi = 0°")

    if any(c["severity"] == "error" for c in resp["consistency_checks"]):
        resp["status"] = "inconsistent"
        resp["errors"].append("Proven inconsistency detected in orientation constraints.")
        return resp

    # Reject obtuse acute-angle ambiguities explicitly (do not silently fold angles)
    if theta_deg is not None and theta_deg > 90.0 + MATH_TOL:
        resp["status"] = "rejected"
        resp["errors"].append(f"True inclination theta ({theta_deg}°) exceeds 90°; acute BIS inclination required.")
        return resp
    if phi_deg is not None and phi_deg > 90.0 + MATH_TOL:
        resp["status"] = "rejected"
        resp["errors"].append(f"True inclination phi ({phi_deg}°) exceeds 90°; acute BIS inclination required.")
        return resp

    # Symbolic quantities (mm, radians internally)
    tl_val: Optional[Any] = None
    dx_val: Optional[Any] = None
    abs_dy_val: Optional[Any] = None
    abs_dz_val: Optional[Any] = None
    el_val: Optional[Any] = None
    pl_val: Optional[Any] = None
    theta_rad_val: Optional[Any] = None
    phi_rad_val: Optional[Any] = None
    alpha_rad_val: Optional[Any] = None
    beta_rad_val: Optional[Any] = None

    case_used: Optional[str] = None

    # Helper to derive dx/abs_dy/abs_dz in Case 1: True Length + both true inclinations
    if tl_in is not None and theta_deg is not None and phi_deg is not None:
        case_used = "TL_AND_ANGLES"
        TL_sym = sp.Float(tl_in, 30)
        th_rad = sp.rad(sp.Float(theta_deg, 30))
        ph_rad = sp.rad(sp.Float(phi_deg, 30))

        sin_sq_sum = sp.sin(th_rad) ** 2 + sp.sin(ph_rad) ** 2
        sin_sq_sum_f = _f(sin_sq_sum)
        if sin_sq_sum_f > 1.0 + MATH_TOL:
            _add_check(
                resp,
                "EUCLIDEAN_ANGLE_CONSTRAINT_VIOLATED",
                "error",
                f"Proven inconsistency: sin²({theta_deg}°) + sin²({phi_deg}°) = {sin_sq_sum_f:.6f} > 1 (equivalently theta + phi > 90°).",
                equation="sin(theta)^2 + sin(phi)^2 <= 1",
                residual=sin_sq_sum_f - 1.0,
            )
            resp["status"] = "inconsistent"
            resp["errors"].append("Inconsistent inclinations: violates 3D Euclidean constraint sin²(theta) + sin²(phi) <= 1.")
            return resp
        _add_check(
            resp,
            "EUCLIDEAN_ANGLE_CONSTRAINT",
            "pass",
            "True inclinations satisfy sin²(theta) + sin²(phi) <= 1.",
            equation="sin(theta)^2 + sin(phi)^2 <= 1",
            residual=max(0.0, sin_sq_sum_f - 1.0),
        )

        # Solve exact projections with SymPy
        dz_expr = TL_sym * sp.sin(th_rad)
        dy_expr = TL_sym * sp.sin(ph_rad)
        dx_sq_expr = sp.Max(sp.Float(0), TL_sym ** 2 - dy_expr ** 2 - dz_expr ** 2)
        dx_expr = sp.sqrt(dx_sq_expr)
        el_expr = sp.sqrt(dx_expr ** 2 + dz_expr ** 2)
        pl_expr = sp.sqrt(dx_expr ** 2 + dy_expr ** 2)

        tl_val = TL_sym
        abs_dz_val = dz_expr
        abs_dy_val = dy_expr
        dx_val = dx_expr
        el_val = el_expr
        pl_val = pl_expr
        theta_rad_val = th_rad
        phi_rad_val = ph_rad

        resp["equations_used"].extend([
            "theta_rad = rad(theta_deg); phi_rad = rad(phi_deg)",
            "|dz| = TL * sin(theta_rad)",
            "|dy| = TL * sin(phi_rad)",
            "dx = sqrt(TL^2 - dy^2 - dz^2)  [DEP = dx]",
            "EL (Front View) = sqrt(dx^2 + dz^2)",
            "PL (Top View) = sqrt(dx^2 + dy^2)",
            "alpha = atan2(|dz|, dx); beta = atan2(|dy|, dx)",
        ])

    # Case 2: Both endpoints + DEP
    elif (
        p_hp is not None
        and p_vp is not None
        and q_hp is not None
        and q_vp is not None
        and dep_in is not None
    ):
        case_used = "END_POINTS"
        dx_expr = sp.Float(dep_in, 30)
        dy_expr = sp.Abs(sp.Float(q_vp, 30) - sp.Float(p_vp, 30))
        dz_expr = sp.Abs(sp.Float(q_hp, 30) - sp.Float(p_hp, 30))
        tl_expr = sp.sqrt(dx_expr ** 2 + dy_expr ** 2 + dz_expr ** 2)

        if _f(tl_expr) <= MIN_POSITIVE_LENGTH_MM:
            _add_check(resp, "DEGENERATE_ZERO_LENGTH_LINE", "error", "Computed line length is zero (coincident endpoints).")
            resp["status"] = "inconsistent"
            resp["errors"].append("Degenerate geometry: coincident endpoints produce zero true length.")
            return resp

        tl_val = tl_expr
        dx_val = dx_expr
        abs_dy_val = dy_expr
        abs_dz_val = dz_expr
        el_val = sp.sqrt(dx_expr ** 2 + dz_expr ** 2)
        pl_val = sp.sqrt(dx_expr ** 2 + dy_expr ** 2)
        theta_rad_val = sp.asin(sp.Min(sp.Float(1), abs_dz_val / tl_val))
        phi_rad_val = sp.asin(sp.Min(sp.Float(1), abs_dy_val / tl_val))

        resp["equations_used"].extend([
            "dx = DEP; |dy| = |yB - yA|; |dz| = |zB - zA|",
            "TL = sqrt(dx^2 + dy^2 + dz^2)",
            "EL (Front View) = sqrt(dx^2 + dz^2)",
            "PL (Top View) = sqrt(dx^2 + dy^2)",
            "theta = asin(|dz| / TL); phi = asin(|dy| / TL)",
            "alpha = atan2(|dz|, dx); beta = atan2(|dy|, dx)",
        ])

    # Case 3: Apparent Lengths (EL, PL) + DEP (or alpha/beta to determine DEP)
    elif fv_in is not None and tv_in is not None and (dep_in is not None or alpha_in is not None or beta_in is not None):
        case_used = "APPARENT_LENGTHS"
        el_expr = sp.Float(fv_in, 30)
        pl_expr = sp.Float(tv_in, 30)

        if fv_in <= MIN_POSITIVE_LENGTH_MM and tv_in <= MIN_POSITIVE_LENGTH_MM:
            resp["status"] = "inconsistent"
            resp["errors"].append("Both front view length and top view length cannot be zero.")
            return resp

        if dep_in is not None:
            dx_expr = sp.Float(dep_in, 30)
        elif alpha_in is not None and alpha_in < 90.0:
            dx_expr = el_expr * sp.cos(sp.rad(sp.Float(alpha_in, 30)))
            resp["equations_used"].append("DEP = EL * cos(rad(alpha))")
        elif beta_in is not None and beta_in < 90.0:
            dx_expr = pl_expr * sp.cos(sp.rad(sp.Float(beta_in, 30)))
            resp["equations_used"].append("DEP = PL * cos(rad(beta))")
        else:
            resp["status"] = "underdetermined"
            resp["unresolved_parameters"].append("dep_projector_distance_mm")
            resp["warnings"].append("Cannot derive unique DEP when apparent angle is 90° and DEP is not provided.")
            return resp

        dx_f = _f(dx_expr)
        if dx_f > fv_in + MATH_TOL:
            _add_check(resp, "DEP_EXCEEDS_FV", "error", f"Proven inconsistency: DEP ({dx_f:.4f} mm) exceeds Front View length ({fv_in} mm).")
        if dx_f > tv_in + MATH_TOL:
            _add_check(resp, "DEP_EXCEEDS_TV", "error", f"Proven inconsistency: DEP ({dx_f:.4f} mm) exceeds Top View length ({tv_in} mm).")
        if any(c["severity"] == "error" for c in resp["consistency_checks"]):
            resp["status"] = "inconsistent"
            resp["errors"].append("Inconsistent apparent projections: DEP cannot exceed EL or PL.")
            return resp

        dz_sq = sp.Max(sp.Float(0), el_expr ** 2 - dx_expr ** 2)
        dy_sq = sp.Max(sp.Float(0), pl_expr ** 2 - dx_expr ** 2)
        abs_dz_val = sp.sqrt(dz_sq)
        abs_dy_val = sp.sqrt(dy_sq)
        dx_val = dx_expr
        el_val = el_expr
        pl_val = pl_expr
        tl_val = sp.sqrt(dx_expr ** 2 + dy_sq + dz_sq)

        if _f(tl_val) <= MIN_POSITIVE_LENGTH_MM:
            resp["status"] = "inconsistent"
            resp["errors"].append("Computed true length from apparent views is zero.")
            return resp

        theta_rad_val = sp.asin(sp.Min(sp.Float(1), abs_dz_val / tl_val))
        phi_rad_val = sp.asin(sp.Min(sp.Float(1), abs_dy_val / tl_val))

        resp["equations_used"].extend([
            "|dz| = sqrt(EL^2 - DEP^2)",
            "|dy| = sqrt(PL^2 - DEP^2)",
            "TL = sqrt(DEP^2 + dy^2 + dz^2)",
            "theta = asin(|dz| / TL); phi = asin(|dy| / TL)",
            "alpha = atan2(|dz|, DEP); beta = atan2(|dy|, DEP)",
        ])

    else:
        # Distinctly report UNDERDETERMINED (not inconsistent!)
        missing: List[str] = []
        if tl_in is None and not (fv_in is not None and tv_in is not None):
            missing.append("true_length_mm")
        if theta_deg is None and not (p_hp is not None and q_hp is not None):
            missing.append("theta_hp_deg (or end B height relative to HP)")
        if phi_deg is None and not (p_vp is not None and q_vp is not None):
            missing.append("phi_vp_deg (or end B distance relative to VP)")
        if p_hp is None:
            missing.append("p_above_hp_mm (end A position relative to HP)")
        if p_vp is None:
            missing.append("p_in_front_of_vp_mm (end A position relative to VP)")

        resp["status"] = "underdetermined"
        resp["unresolved_parameters"] = missing or ["Sufficient independent line constraints"]
        resp["warnings"].append(
            "System is underdetermined: insufficient independent equations to compute a unique straight-line solution."
        )
        _add_check(
            resp,
            "UNDERDETERMINED_SYSTEM",
            "warning",
            "Distinguished from inconsistency: no contradiction proven, additional constraints required.",
        )
        return resp

    # Apparent angles alpha (FV) & beta (TV) computed via exact atan2 in SymPy
    dx_f = _f(dx_val)
    dz_f = _f(abs_dz_val)
    dy_f = _f(abs_dy_val)
    tl_f = _f(tl_val)
    el_f = _f(el_val)
    pl_f = _f(pl_val)
    theta_calc_deg = _f(sp.deg(theta_rad_val))
    phi_calc_deg = _f(sp.deg(phi_rad_val))

    if dx_f < MATH_TOL and dz_f > MATH_TOL:
        alpha_rad_val = sp.pi / 2
    elif el_f > MATH_TOL:
        alpha_rad_val = sp.atan2(abs_dz_val, dx_val)
    else:
        alpha_rad_val = sp.Float(0)

    if dx_f < MATH_TOL and dy_f > MATH_TOL:
        beta_rad_val = sp.pi / 2
    elif pl_f > MATH_TOL:
        beta_rad_val = sp.atan2(abs_dy_val, dx_val)
    else:
        beta_rad_val = sp.Float(0)

    alpha_calc_deg = _f(sp.deg(alpha_rad_val))
    beta_calc_deg = _f(sp.deg(beta_rad_val))

    # Residual check: TL^2 = dx^2 + dy^2 + dz^2
    tl_sq_residual = abs(tl_f ** 2 - (dx_f ** 2 + dy_f ** 2 + dz_f ** 2))
    _add_check(
        resp,
        "PYTHAGOREAN_3D_IDENTITY",
        "pass" if tl_sq_residual <= 1e-4 else "error",
        "Verified TL^2 = dx^2 + dy^2 + dz^2.",
        equation="TL^2 - (dx^2 + dy^2 + dz^2) = 0",
        residual=tl_sq_residual,
    )

    # Cross-check overdetermined / redundant user inputs against calculated values
    def _verify_supplied(code: str, label: str, supplied: Optional[float], computed: float, tol: float = 0.05) -> None:
        if supplied is None:
            return
        diff = abs(supplied - computed)
        if diff > tol:
            _add_check(
                resp,
                code,
                "error",
                f"Proven inconsistency: supplied {label} ({supplied}) conflicts with derived value ({computed:.4f}).",
                residual=diff,
            )
        else:
            _add_check(
                resp,
                f"{code}_MATCH",
                "pass",
                f"Supplied {label} ({supplied}) matches derived value ({computed:.4f}).",
                residual=diff,
            )

    _verify_supplied("TL_CONSISTENCY", "true_length_mm", tl_in, tl_f)
    _verify_supplied("FV_CONSISTENCY", "front_view_length_mm", fv_in, el_f)
    _verify_supplied("TV_CONSISTENCY", "top_view_length_mm", tv_in, pl_f)
    _verify_supplied("DEP_CONSISTENCY", "dep_projector_distance_mm", dep_in, dx_f)
    _verify_supplied("THETA_CONSISTENCY", "theta_hp_deg", theta_in, theta_calc_deg, tol=0.25)
    _verify_supplied("PHI_CONSISTENCY", "phi_vp_deg", phi_in, phi_calc_deg, tol=0.25)
    _verify_supplied("ALPHA_CONSISTENCY", "alpha_apparent_fv_deg", alpha_in, alpha_calc_deg, tol=0.25)
    _verify_supplied("BETA_CONSISTENCY", "beta_apparent_tv_deg", beta_in, beta_calc_deg, tol=0.25)

    # Check endpoint delta consistency if both endpoints supplied
    if p_hp is not None and q_hp is not None:
        _verify_supplied("DELTA_Z_CONSISTENCY", "|zB - zA|", abs(q_hp - p_hp), dz_f)
    if p_vp is not None and q_vp is not None:
        _verify_supplied("DELTA_Y_CONSISTENCY", "|yB - yA|", abs(q_vp - p_vp), dy_f)

    # Track unresolved endpoint placement if end A coordinates were omitted
    unresolved: List[str] = []
    if p_hp is None:
        unresolved.append("p_above_hp_mm (end A height relative to HP needed to plot absolute FV)")
    if p_vp is None:
        unresolved.append("p_in_front_of_vp_mm (end A distance relative to VP needed to plot absolute TV)")
    if case_used in ("TL_AND_ANGLES", "APPARENT_LENGTHS"):
        if q_hp is None and dz_f > MATH_TOL:
            unresolved.append("end_B_hp_side (ABOVE vs BELOW relative to A not explicitly constrained)")
        if q_vp is None and dy_f > MATH_TOL:
            unresolved.append("end_B_vp_side (IN_FRONT vs BEHIND relative to A not explicitly constrained)")

    if any(c["severity"] == "error" for c in resp["consistency_checks"]):
        resp["status"] = "inconsistent"
        resp["errors"].append("Calculated SymPy solution conflicts with one or more supplied constraints.")
        resp["unresolved_parameters"] = unresolved
        return resp

    if dx_f < MATH_TOL and (dy_f > MATH_TOL or dz_f > MATH_TOL):
        resp["warnings"].append("Boundary case: line lies in a profile plane (DEP = 0 mm).")

    # Presentation rounding ONLY here — all math above used 30-digit SymPy precision in rad/mm
    resp["calculated_parameters"] = {
        "solution_mode": case_used,
        "true_length_mm": _r(tl_f),
        "front_view_length_mm": _r(el_f),
        "top_view_length_mm": _r(pl_f),
        "dep_projector_distance_mm": _r(dx_f),
        "delta_x_mm": _r(dx_f),
        "abs_delta_y_mm": _r(dy_f),
        "abs_delta_z_mm": _r(dz_f),
        "theta_hp_deg": _r(theta_calc_deg),
        "phi_vp_deg": _r(phi_calc_deg),
        "alpha_apparent_fv_deg": _r(alpha_calc_deg),
        "beta_apparent_tv_deg": _r(beta_calc_deg),
    }
    resp["unresolved_parameters"] = unresolved
    resp["status"] = "solved"
    resp["ready_for_geometry"] = p_hp is not None and p_vp is not None
    if not resp["ready_for_geometry"]:
        resp["warnings"].append(
            "Intrinsic projection lengths and angles are solved, but End A HP/VP coordinates are missing for absolute XY plotting."
        )
    return resp


# Explicit registry — no dynamic dispatch or eval()
SUPPORTED_SOLVERS: Dict[str, Callable[[Dict[str, Any]], Dict[str, Any]]] = {
    "LINE": _solve_straight_line_sympy,
}


def _finalize_response(
    resp: Dict[str, Any],
    original_inputs: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    # Independent check: confirm no explicit input parameter was mutated by the solver
    if original_inputs is not None:
        current_inputs = resp.get("input_parameters") or {}
        mutated = [
            k for k, v in original_inputs.items()
            if v is not None and current_inputs.get(k) != v
        ]
        if mutated:
            _add_check(
                resp,
                "EXPLICIT_INPUT_MUTATION",
                "error",
                f"Explicit input parameter(s) unexpectedly modified during solve: {mutated}.",
            )
            resp["status"] = "error"
            resp["ready_for_geometry"] = False
            resp["errors"].append("Explicit input preservation check failed.")

    resp["result_state"] = STATUS_TO_RESULT_STATE.get(resp.get("status", "error"), "ERROR")
    if resp["result_state"] != "VALID":
        resp["ready_for_geometry"] = False
    return resp


def solve_payload(payload: Any) -> Dict[str, Any]:
    normalized, gate_error = _validate_gate_and_schema(payload)
    if gate_error is not None:
        return _finalize_response(gate_error)

    if not SYMPY_AVAILABLE:
        resp = _base_response("runtime_unavailable", problem_type=normalized["problem_type"], input_parameters=dict(normalized))
        resp["errors"].append(
            f"SymPy is not installed in Python runtime ({sys.executable}): {SYMPY_IMPORT_ERROR}. "
            "Install dependencies from python/requirements.txt (sympy>=1.12) or run via a SymPy-enabled host/Pyodide."
        )
        return _finalize_response(resp, normalized)

    solver = SUPPORTED_SOLVERS.get(normalized["problem_type"])
    if solver is None:
        resp = _base_response("unsupported", problem_type=normalized["problem_type"], input_parameters=dict(normalized))
        resp["errors"].append(f"No registered solver for problem_type '{normalized['problem_type']}'.")
        return _finalize_response(resp, normalized)

    immutable_snapshot = dict(normalized)
    try:
        result = solver(dict(normalized))
        return _finalize_response(result, immutable_snapshot)
    except Exception as exc:
        resp = _base_response("error", problem_type=normalized["problem_type"], input_parameters=immutable_snapshot)
        resp["errors"].append(f"Solver exception: {type(exc).__name__}: {str(exc)[:300]}")
        return _finalize_response(resp, immutable_snapshot)


def main() -> int:
    try:
        raw = sys.stdin.read()
        if not raw or not raw.strip():
            out = _base_response("rejected")
            out["errors"].append("Empty stdin payload.")
            sys.stdout.write(json.dumps(out))
            return 0
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        out = _base_response("rejected")
        out["errors"].append(f"Malformed JSON input: {exc.msg}")
        sys.stdout.write(json.dumps(out))
        return 0

    result = solve_payload(payload)
    sys.stdout.write(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
