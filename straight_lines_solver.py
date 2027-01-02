
"""
Capybara — Straight Lines Engineering Drawing Solver
====================================================

Input:
    DeepSeek-extracted known parameters in JSON/dict form.

Output:
    Known and derived values, formula provenance, consistency
    diagnostics, unresolved variables, and geometry readiness.

Conventions:
    Lengths: millimetres (mm)
    Angles: degrees
    DEP: non-negative magnitude of the endpoint distance difference
         perpendicular to XY (usually |delta_y|).
    dx, dz: non-negative component magnitudes.
    Signs of endpoint coordinate differences are not inferred.

Install:
    pip install sympy
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from typing import Callable

import sympy as sp


# ---------------------------------------------------------
# 1. Canonical variables
# ---------------------------------------------------------

VARIABLES = {
    "L": "true_length_mm",
    "lf": "front_view_length_mm",
    "lt": "top_view_length_mm",
    "DEP": "dep_projector_distance_mm",
    "dx": "delta_x_mm",
    "dz": "delta_z_mm",
    "theta": "theta_hp_deg",
    "phi": "phi_vp_deg",
    "alpha": "alpha_apparent_fv_deg",
    "beta": "beta_apparent_tv_deg",
}

LENGTH_VARS = {"L", "lf", "lt", "DEP", "dx", "dz"}
ANGLE_VARS = {"theta", "phi", "alpha", "beta"}

# Tolerances used for candidate agreement and consistency checks.
ABS_LENGTH_TOL_MM = 0.05
REL_LENGTH_TOL = 1e-4
ANGLE_TOL_DEG = 0.05


def normalize_key(key: str) -> str:
    """Normalize labels from AI-generated JSON."""
    key = str(key).strip().lower()
    key = key.replace("θ", "theta").replace("φ", "phi")
    key = key.replace("α", "alpha").replace("β", "beta")
    key = key.replace("Δ", "delta")
    key = key.replace("ℓ", "l")
    return re.sub(r"[^a-z0-9]+", "", key)


ALIASES = {}

def add_aliases(variable: str, *names: str) -> None:
    for name in names:
        ALIASES[normalize_key(name)] = variable


add_aliases("L", "L", "true_length", "true_length_mm",
            "true length of line", "line true length")

add_aliases("lf", "lf", "front_view_length",
            "front_view_length_mm", "front view length",
            "length of front view", "elevation length",
            "length of elevation")

add_aliases("lt", "lt", "top_view_length",
            "top_view_length_mm", "top view length",
            "length of top view", "plan length")

add_aliases("DEP", "DEP", "dep_mm", "dep_projector_distance_mm",
            "projector distance", "distance between projectors",
            "distance between end projectors",
            "absolute delta y", "abs_delta_y_mm", "delta_y_magnitude_mm")

add_aliases("dx", "dx", "delta_x", "delta_x_mm",
            "difference along xy", "common xy component")

add_aliases("dz", "dz", "delta_z", "delta_z_mm",
            "height difference magnitude", "absolute delta z",
            "abs_delta_z_mm")

add_aliases("theta", "theta", "theta_hp_deg", "inclination with hp",
            "inclination to hp", "angle with hp")

add_aliases("phi", "phi", "phi_vp_deg", "inclination with vp",
            "inclination to vp", "angle with vp")

add_aliases("alpha", "alpha", "alpha_apparent_fv_deg",
            "front view angle", "apparent front view angle",
            "front view angle with xy", "elevation angle with xy")

add_aliases("beta", "beta", "beta_apparent_tv_deg",
            "top view angle", "apparent top view angle",
            "top view angle with xy", "plan angle with xy")


# ---------------------------------------------------------
# 2. Units and safe SymPy evaluation
# ---------------------------------------------------------

LENGTH_FACTORS_TO_MM = {
    "mm": 1.0,
    "millimeter": 1.0,
    "millimeters": 1.0,
    "millimetre": 1.0,
    "millimetres": 1.0,
    "cm": 10.0,
    "m": 1000.0,
    "meter": 1000.0,
    "metre": 1000.0,
    "in": 25.4,
    "inch": 25.4,
    "inches": 25.4,
}


def evaluate(expr) -> float | None:
    """Evaluate a SymPy expression only if it is real and finite."""
    try:
        result = sp.N(expr, 15)

        if result.is_real is False:
            return None

        value = float(result)

        if not math.isfinite(value):
            return None

        return value

    except (TypeError, ValueError, ZeroDivisionError, OverflowError):
        return None


def sqrt_value(value: float) -> float | None:
    """Square root with a strict negative-radicand check."""
    if value < -1e-8:
        return None
    return evaluate(sp.sqrt(sp.Float(max(0.0, value))))


def asin_degrees(value: float) -> float | None:
    if value < -1.00000001 or value > 1.00000001:
        return None

    value = max(-1.0, min(1.0, value))
    return evaluate(sp.asin(sp.Float(value)) * 180 / sp.pi)


def acos_degrees(value: float) -> float | None:
    if value < -1.00000001 or value > 1.00000001:
        return None

    value = max(-1.0, min(1.0, value))
    return evaluate(sp.acos(sp.Float(value)) * 180 / sp.pi)


def atan2_degrees(y: float, x: float) -> float | None:
    if abs(x) < 1e-12 and abs(y) < 1e-12:
        return None

    result = evaluate(sp.atan2(sp.Float(y), sp.Float(x)) * 180 / sp.pi)

    if result is None:
        return None

    # These projection-angle formulas use magnitudes,
    # so return the conventional acute/right angle.
    return abs(result)


def safe_divide(numerator: float, denominator: float) -> float | None:
    if abs(denominator) < 1e-12:
        return None
    return evaluate(sp.Float(numerator) / sp.Float(denominator))


def sin_deg(angle: float) -> float:
    return float(sp.N(sp.sin(sp.Float(angle) * sp.pi / 180)))


def cos_deg(angle: float) -> float:
    return float(sp.N(sp.cos(sp.Float(angle) * sp.pi / 180)))


# ---------------------------------------------------------
# 3. Formula registry
# ---------------------------------------------------------

@dataclass(frozen=True)
class Rule:
    target: str
    requires: tuple[str, ...]
    name: str
    calculate: Callable[[dict[str, float]], float | None]


def rule(target, requires, name, function):
    return Rule(target, tuple(requires), name, function)


RULES = [
    # A. True length L
    rule("L", ("dx", "DEP", "dz"), "L = sqrt(dx² + DEP² + dz²)",
         lambda d: sqrt_value(d["dx"]**2 + d["DEP"]**2 + d["dz"]**2)),
    rule("L", ("lf", "DEP"), "L = sqrt(lf² + DEP²)",
         lambda d: sqrt_value(d["lf"]**2 + d["DEP"]**2)),
    rule("L", ("lt", "dz"), "L = sqrt(lt² + dz²)",
         lambda d: sqrt_value(d["lt"]**2 + d["dz"]**2)),
    rule("L", ("lf", "lt", "dx"), "L = sqrt(lf² + lt² - dx²)",
         lambda d: sqrt_value(d["lf"]**2 + d["lt"]**2 - d["dx"]**2)),
    rule("L", ("lf", "phi"), "L = lf/cos(phi)",
         lambda d: safe_divide(d["lf"], cos_deg(d["phi"]))),
    rule("L", ("lt", "theta"), "L = lt/cos(theta)",
         lambda d: safe_divide(d["lt"], cos_deg(d["theta"]))),
    rule("L", ("DEP", "phi"), "L = DEP/sin(phi)",
         lambda d: safe_divide(d["DEP"], sin_deg(d["phi"]))),
    rule("L", ("dz", "theta"), "L = dz/sin(theta)",
         lambda d: safe_divide(d["dz"], sin_deg(d["theta"]))),

    # B. Front-view length lf
    rule("lf", ("dx", "dz"), "lf = sqrt(dx² + dz²)",
         lambda d: sqrt_value(d["dx"]**2 + d["dz"]**2)),
    rule("lf", ("L", "phi"), "lf = L*cos(phi)",
         lambda d: evaluate(sp.Float(d["L"]) * sp.cos(sp.Float(d["phi"]) * sp.pi / 180))),
    rule("lf", ("L", "DEP"), "lf = sqrt(L² - DEP²)",
         lambda d: sqrt_value(d["L"]**2 - d["DEP"]**2)),
    rule("lf", ("lt", "dz", "DEP"), "lf = sqrt(lt² + dz² - DEP²)",
         lambda d: sqrt_value(d["lt"]**2 + d["dz"]**2 - d["DEP"]**2)),
    rule("lf", ("lt", "alpha", "beta"), "lf = lt*cos(beta)/cos(alpha)",
         lambda d: safe_divide(
             d["lt"] * cos_deg(d["beta"]), cos_deg(d["alpha"])
         )),

    # C. Top-view length lt
    rule("lt", ("dx", "DEP"), "lt = sqrt(dx² + DEP²)",
         lambda d: sqrt_value(d["dx"]**2 + d["DEP"]**2)),
    rule("lt", ("L", "theta"), "lt = L*cos(theta)",
         lambda d: evaluate(sp.Float(d["L"]) * sp.cos(sp.Float(d["theta"]) * sp.pi / 180))),
    rule("lt", ("L", "dz"), "lt = sqrt(L² - dz²)",
         lambda d: sqrt_value(d["L"]**2 - d["dz"]**2)),
    rule("lt", ("lf", "DEP", "dz"), "lt = sqrt(lf² + DEP² - dz²)",
         lambda d: sqrt_value(d["lf"]**2 + d["DEP"]**2 - d["dz"]**2)),
    rule("lt", ("lf", "alpha", "beta"), "lt = lf*cos(alpha)/cos(beta)",
         lambda d: safe_divide(
             d["lf"] * cos_deg(d["alpha"]), cos_deg(d["beta"])
         )),

    # D. DEP
    rule("DEP", ("lt", "dx"), "DEP = sqrt(lt² - dx²)",
         lambda d: sqrt_value(d["lt"]**2 - d["dx"]**2)),
    rule("DEP", ("L", "phi"), "DEP = L*sin(phi)",
         lambda d: evaluate(sp.Float(d["L"]) * sp.sin(sp.Float(d["phi"]) * sp.pi / 180))),
    rule("DEP", ("L", "lf"), "DEP = sqrt(L² - lf²)",
         lambda d: sqrt_value(d["L"]**2 - d["lf"]**2)),
    rule("DEP", ("lt", "beta"), "DEP = lt*sin(beta)",
         lambda d: evaluate(sp.Float(d["lt"]) * sp.sin(sp.Float(d["beta"]) * sp.pi / 180))),
    rule("DEP", ("L", "dx", "dz"), "DEP = sqrt(L² - dx² - dz²)",
         lambda d: sqrt_value(d["L"]**2 - d["dx"]**2 - d["dz"]**2)),

    # E. Height difference magnitude dz
    rule("dz", ("lf", "dx"), "dz = sqrt(lf² - dx²)",
         lambda d: sqrt_value(d["lf"]**2 - d["dx"]**2)),
    rule("dz", ("L", "theta"), "dz = L*sin(theta)",
         lambda d: evaluate(sp.Float(d["L"]) * sp.sin(sp.Float(d["theta"]) * sp.pi / 180))),
    rule("dz", ("L", "lt"), "dz = sqrt(L² - lt²)",
         lambda d: sqrt_value(d["L"]**2 - d["lt"]**2)),
    rule("dz", ("lf", "alpha"), "dz = lf*sin(alpha)",
         lambda d: evaluate(sp.Float(d["lf"]) * sp.sin(sp.Float(d["alpha"]) * sp.pi / 180))),
    rule("dz", ("L", "dx", "DEP"), "dz = sqrt(L² - dx² - DEP²)",
         lambda d: sqrt_value(d["L"]**2 - d["dx"]**2 - d["DEP"]**2)),

    # F. Common XY component dx
    rule("dx", ("lf", "dz"), "dx = sqrt(lf² - dz²)",
         lambda d: sqrt_value(d["lf"]**2 - d["dz"]**2)),
    rule("dx", ("lt", "DEP"), "dx = sqrt(lt² - DEP²)",
         lambda d: sqrt_value(d["lt"]**2 - d["DEP"]**2)),
    rule("dx", ("lf", "alpha"), "dx = lf*cos(alpha)",
         lambda d: evaluate(sp.Float(d["lf"]) * sp.cos(sp.Float(d["alpha"]) * sp.pi / 180))),
    rule("dx", ("lt", "beta"), "dx = lt*cos(beta)",
         lambda d: evaluate(sp.Float(d["lt"]) * sp.cos(sp.Float(d["beta"]) * sp.pi / 180))),
    rule("dx", ("L", "DEP", "dz"), "dx = sqrt(L² - DEP² - dz²)",
         lambda d: sqrt_value(d["L"]**2 - d["DEP"]**2 - d["dz"]**2)),
    rule("dx", ("L", "theta", "beta"), "dx = L*cos(theta)*cos(beta)",
         lambda d: evaluate(
             sp.Float(d["L"])
             * sp.cos(sp.Float(d["theta"]) * sp.pi / 180)
             * sp.cos(sp.Float(d["beta"]) * sp.pi / 180)
         )),

    # G. True inclination with HP, theta
    rule("theta", ("lt", "L"), "theta = acos(lt/L)",
         lambda d: acos_degrees(safe_divide(d["lt"], d["L"]))
         if safe_divide(d["lt"], d["L"]) is not None else None),
    rule("theta", ("dz", "L"), "theta = asin(dz/L)",
         lambda d: asin_degrees(safe_divide(d["dz"], d["L"]))
         if safe_divide(d["dz"], d["L"]) is not None else None),
    rule("theta", ("dz", "lt"), "theta = atan2(dz,lt)",
         lambda d: atan2_degrees(d["dz"], d["lt"])),

    # H. True inclination with VP, phi
    rule("phi", ("lf", "L"), "phi = acos(lf/L)",
         lambda d: acos_degrees(safe_divide(d["lf"], d["L"]))
         if safe_divide(d["lf"], d["L"]) is not None else None),
    rule("phi", ("DEP", "L"), "phi = asin(DEP/L)",
         lambda d: asin_degrees(safe_divide(d["DEP"], d["L"]))
         if safe_divide(d["DEP"], d["L"]) is not None else None),
    rule("phi", ("DEP", "lf"), "phi = atan2(DEP,lf)",
         lambda d: atan2_degrees(d["DEP"], d["lf"])),

    # I. Front-view angle alpha
    rule("alpha", ("dz", "dx"), "alpha = atan2(dz,dx)",
         lambda d: atan2_degrees(d["dz"], d["dx"])),
    rule("alpha", ("dz", "lf"), "alpha = asin(dz/lf)",
         lambda d: asin_degrees(safe_divide(d["dz"], d["lf"]))
         if safe_divide(d["dz"], d["lf"]) is not None else None),
    rule("alpha", ("dx", "lf"), "alpha = acos(dx/lf)",
         lambda d: acos_degrees(safe_divide(d["dx"], d["lf"]))
         if safe_divide(d["dx"], d["lf"]) is not None else None),

    # J. Top-view angle beta
    rule("beta", ("DEP", "dx"), "beta = atan2(DEP,dx)",
         lambda d: atan2_degrees(d["DEP"], d["dx"])),
    rule("beta", ("DEP", "lt"), "beta = asin(DEP/lt)",
         lambda d: asin_degrees(safe_divide(d["DEP"], d["lt"]))
         if safe_divide(d["DEP"], d["lt"]) is not None else None),
    rule("beta", ("dx", "lt"), "beta = acos(dx/lt)",
         lambda d: acos_degrees(safe_divide(d["dx"], d["lt"]))
         if safe_divide(d["dx"], d["lt"]) is not None else None),
]


# ---------------------------------------------------------
# 4. Parse DeepSeek JSON
# ---------------------------------------------------------

def canonicalize_payload(payload: dict) -> tuple[dict, list, dict]:
    """
    Accepted input examples:

    {
      "parameters": {
        "true_length_mm": {
          "value": 100,
          "unit": "mm",
          "classification": "explicit_given",
          "source_phrase": "true length is 100 mm"
        },
        "theta_hp_deg": {"value": 30, "unit": "deg"}
      }
    }

    Also accepts simple scalar mappings:
        {"L": 100, "theta": 30}

    Returns:
        known_values, warnings, source_metadata
    """
    container = (
        payload.get("parameters")
        or payload.get("known_values")
        or payload
    )

    known = {}
    warnings = []
    metadata = {}
    seen = {}

    if not isinstance(container, dict):
        return {}, ["Input parameters must be a JSON object."], {}

    for raw_key, raw_value in container.items():
        key = normalize_key(raw_key)

        if key not in ALIASES:
            # Ignore common non-parameter metadata fields.
            if key in {"question", "questiontext", "module",
                       "objecttype", "confidence", "status"}:
                continue

            warnings.append(f"Unrecognized parameter key: {raw_key}")
            continue

        variable = ALIASES[key]

        if isinstance(raw_value, dict):
            item = raw_value
            value = item.get("value")
            unit = str(item.get("unit", "")).strip().lower()
            classification = str(
                item.get("classification", "")
            ).strip().lower()

            # Requested unknowns and AI-derived values are not treated
            # as independent, trusted givens.
            if classification in {
                "requested_unknown", "unknown", "unresolved",
                "assumption", "derived"
            }:
                continue

            metadata[variable] = {
                "source_phrase": item.get("source_phrase"),
                "classification": classification or "provided",
                "confidence": item.get("confidence"),
            }
        else:
            value = raw_value
            unit = ""

        try:
            numeric_value = float(value)
        except (TypeError, ValueError):
            warnings.append(
                f"{raw_key}: expected a numeric value, received {value!r}"
            )
            continue

        if not math.isfinite(numeric_value):
            warnings.append(f"{raw_key}: value must be finite.")
            continue

        if variable in LENGTH_VARS:
            if unit:
                factor = LENGTH_FACTORS_TO_MM.get(unit)
                if factor is None:
                    warnings.append(
                        f"{raw_key}: unsupported length unit {unit!r}."
                    )
                    continue
                numeric_value *= factor

        elif variable in ANGLE_VARS:
            if unit in {"rad", "radian", "radians"}:
                numeric_value = math.degrees(numeric_value)
            elif unit and unit not in {
                "deg", "degree", "degrees", "°"
            }:
                warnings.append(
                    f"{raw_key}: unsupported angle unit {unit!r}."
                )
                continue

        # The solver uses magnitudes for projection geometry.
        # Preserve the original signs separately for downstream use.
        if variable in {"dx", "dz", "DEP"} and numeric_value < 0:
            metadata.setdefault(variable, {})["input_sign"] = -1
            numeric_value = abs(numeric_value)

        if variable in seen:
            old = seen[variable]
            if not values_agree(variable, old, numeric_value):
                warnings.append(
                    f"Conflicting duplicate inputs for {variable}: "
                    f"{old} versus {numeric_value}."
                )
                # Retain the first value; never silently overwrite it.
                continue
            continue

        seen[variable] = numeric_value
        known[variable] = numeric_value

    return known, warnings, metadata


# ---------------------------------------------------------
# 5. Numerical comparison and domain validation
# ---------------------------------------------------------

def tolerance_for(variable: str, a: float, b: float) -> float:
    if variable in ANGLE_VARS:
        return ANGLE_TOL_DEG

    return max(
        ABS_LENGTH_TOL_MM,
        REL_LENGTH_TOL * max(abs(a), abs(b), 1.0),
    )


def values_agree(variable: str, a: float, b: float) -> bool:
    return abs(a - b) <= tolerance_for(variable, a, b)


def validate_domains(values: dict[str, float]) -> list[str]:
    errors = []

    for variable, value in values.items():
        if variable in LENGTH_VARS and value < -1e-9:
            errors.append(f"{variable} cannot be negative.")

        if variable in ANGLE_VARS and not (-1e-9 <= value <= 90 + 1e-9):
            errors.append(
                f"{variable}={value:.6g}° is outside [0°, 90°]."
            )

    if "L" in values and values["L"] <= 0:
        errors.append("True length L must be greater than zero.")

    return errors


# ---------------------------------------------------------
# 6. Iterative formula engine
# ---------------------------------------------------------

def derive_missing_values(
    values: dict[str, float],
    max_iterations: int = 20,
) -> tuple[dict, dict]:
    """
    Derive a variable only when all available formulas agree.

    Existing inputs are never overwritten.
    Conflicting candidates leave the variable unresolved.
    """
    values = dict(values)
    provenance = {}
    conflicts = {}

    for _ in range(max_iterations):
        changed = False

        for target in VARIABLES:
            if target in values or target in conflicts:
                continue

            candidates = []

            for item in RULES:
                if item.target != target:
                    continue

                if not all(k in values for k in item.requires):
                    continue

                try:
                    candidate = item.calculate(values)
                except (ArithmeticError, ValueError, TypeError):
                    candidate = None

                if candidate is None or not math.isfinite(candidate):
                    continue

                # All stored lengths are magnitudes; reject negative results.
                if target in LENGTH_VARS and candidate < -1e-9:
                    continue

                if target in ANGLE_VARS and not (
                    -1e-9 <= candidate <= 90 + 1e-9
                ):
                    continue

                candidates.append({
                    "value": float(candidate),
                    "formula": item.name,
                    "requires": list(item.requires),
                })

            if not candidates:
                continue

            first = candidates[0]["value"]

            if all(
                values_agree(target, first, c["value"])
                for c in candidates[1:]
            ):
                # Average agreeing candidates to reduce rounding noise.
                result = sum(c["value"] for c in candidates) / len(candidates)
                values[target] = result
                provenance[target] = {
                    "value": result,
                    "classification": "derived",
                    "formulas": [c["formula"] for c in candidates],
                    "input_variables": sorted({
                        name
                        for c in candidates
                        for name in c["requires"]
                    }),
                }
                changed = True
            else:
                conflicts[target] = {
                    "message": (
                        "Available formulas produce conflicting results. "
                        "Check the extracted givens and units."
                    ),
                    "candidates": candidates,
                }

        if not changed:
            break

    return values, {"provenance": provenance, "conflicts": conflicts}


# ---------------------------------------------------------
# 7. Geometric consistency checks
# ---------------------------------------------------------

def check_consistency(values: dict[str, float]) -> list[dict]:
    errors = []

    def check(name: str, lhs: float, rhs: float) -> None:
        difference = abs(lhs - rhs)
        tol = max(
            ABS_LENGTH_TOL_MM,
            REL_LENGTH_TOL * max(abs(lhs), abs(rhs), 1.0),
        )
        if difference > tol:
            errors.append({
                "check": name,
                "lhs": lhs,
                "rhs": rhs,
                "difference": difference,
                "message": (
                    f"{name} failed: {lhs:.6g} versus {rhs:.6g}."
                ),
            })

    # Projection and true-length equations.
    if {"lf", "dx", "dz"} <= values.keys():
        check(
            "front_view_consistency",
            values["lf"]**2,
            values["dx"]**2 + values["dz"]**2,
        )

    if {"lt", "dx", "DEP"} <= values.keys():
        check(
            "top_view_consistency",
            values["lt"]**2,
            values["dx"]**2 + values["DEP"]**2,
        )

    if {"L", "lf", "DEP"} <= values.keys():
        check(
            "true_length_from_front_view",
            values["L"]**2,
            values["lf"]**2 + values["DEP"]**2,
        )

    if {"L", "lt", "dz"} <= values.keys():
        check(
            "true_length_from_top_view",
            values["L"]**2,
            values["lt"]**2 + values["dz"]**2,
        )

    if {"L", "dx", "DEP", "dz"} <= values.keys():
        check(
            "true_length_from_components",
            values["L"]**2,
            values["dx"]**2 + values["DEP"]**2 + values["dz"]**2,
        )

    # Angle/component relationships.
    angle_checks = [
        ("dx_from_front_view", ("lf", "alpha", "dx"),
         lambda d: d["lf"] * cos_deg(d["alpha"]), "dx"),
        ("dx_from_top_view", ("lt", "beta", "dx"),
         lambda d: d["lt"] * cos_deg(d["beta"]), "dx"),
        ("dz_from_front_view", ("lf", "alpha", "dz"),
         lambda d: d["lf"] * sin_deg(d["alpha"]), "dz"),
        ("DEP_from_top_view", ("lt", "beta", "DEP"),
         lambda d: d["lt"] * sin_deg(d["beta"]), "DEP"),
        ("front_view_from_true_length", ("L", "phi", "lf"),
         lambda d: d["L"] * cos_deg(d["phi"]), "lf"),
        ("top_view_from_true_length", ("L", "theta", "lt"),
         lambda d: d["L"] * cos_deg(d["theta"]), "lt"),
        ("height_from_true_length", ("L", "theta", "dz"),
         lambda d: d["L"] * sin_deg(d["theta"]), "dz"),
        ("DEP_from_true_length", ("L", "phi", "DEP"),
         lambda d: d["L"] * sin_deg(d["phi"]), "DEP"),
    ]

    for name, required, formula, target in angle_checks:
        if all(k in values for k in required):
            predicted = formula(values)
            check(name, predicted, values[target])

    # Feasibility of the two true inclinations.
    if {"theta", "phi"} <= values.keys():
        feasibility = (
            sin_deg(values["theta"])**2
            + sin_deg(values["phi"])**2
        )
        if feasibility > 1.0 + 1e-6:
            errors.append({
                "check": "inclination_feasibility",
                "value": feasibility,
                "message": (
                    "Incompatible inclinations: sin²(theta) + "
                    "sin²(phi) must be <= 1."
                ),
            })

    return errors


# ---------------------------------------------------------
# 8. Public API for Capybara
# ---------------------------------------------------------

def solve_straight_line(payload: dict) -> dict:
    """
    Main function to call from a Python service.

    Returns JSON-serializable results for a TypeScript client.
    """
    known, warnings, metadata = canonicalize_payload(payload)
    domain_errors = validate_domains(known)

    if domain_errors:
        return {
            "status": "INCONSISTENT",
            "known": {
                VARIABLES[k]: v for k, v in known.items()
            },
            "derived": {},
            "unresolved": [
                VARIABLES[k] for k in VARIABLES if k not in known
            ],
            "consistency_errors": domain_errors,
            "warnings": warnings,
            "geometry_ready": False,
            "provenance": {},
            "metadata": metadata,
        }

    values, derivation = derive_missing_values(known)
    consistency_errors = check_consistency(values)

    unresolved = [
        VARIABLES[k] for k in VARIABLES if k not in values
    ]

    # Geometry uses magnitudes; signed endpoint placement needs
    # additional source information and is not inferred here.
    geometry_ready = (
        all(k in values for k in ("dx", "DEP", "dz"))
        and not consistency_errors
        and not derivation["conflicts"]
    )

    if consistency_errors:
        status = "INCONSISTENT"
    elif derivation["conflicts"]:
        status = "AMBIGUOUS"
    elif unresolved:
        status = "UNDERDETERMINED"
    else:
        status = "VALID"

    known_output = {
        VARIABLES[k]: v for k, v in known.items()
    }

    derived_output = {
        VARIABLES[k]: {
            "value": v,
            "unit": "deg" if k in ANGLE_VARS else "mm",
            **derivation["provenance"].get(k, {}),
        }
        for k, v in values.items()
        if k not in known
    }

    return {
        "status": status,
        "known": known_output,
        "derived": derived_output,
        "all_values": {
            VARIABLES[k]: {
                "value": v,
                "unit": "deg" if k in ANGLE_VARS else "mm",
                "classification": (
                    "explicit_given" if k in known else "derived"
                ),
            }
            for k, v in values.items()
        },
        "unresolved": unresolved,
        "consistency_errors": consistency_errors,
        "formula_conflicts": derivation["conflicts"],
        "warnings": warnings,
        "geometry_ready": geometry_ready,
        "geometry_components_mm": (
            {
                "dx": values["dx"],
                "DEP": values["DEP"],
                "dz": values["dz"],
            }
            if geometry_ready else None
        ),
        "provenance": derivation["provenance"],
        "metadata": metadata,
    }


# ---------------------------------------------------------
# 9. Local test
# ---------------------------------------------------------

if __name__ == "__main__":
    # Example: DeepSeek extracted true length and both
    # true inclinations. The remaining components are derived.
    sample = {
        "parameters": {
            "true_length_mm": {
                "value": 100,
                "unit": "mm",
                "classification": "explicit_given",
                "source_phrase": "true length is 100 mm",
            },
            "theta_hp_deg": {
                "value": 30,
                "unit": "deg",
                "classification": "explicit_given",
                "source_phrase": "inclined at 30 degrees to HP",
            },
            "phi_vp_deg": {
                "value": 30,
                "unit": "deg",
                "classification": "explicit_given",
                "source_phrase": "inclined at 30 degrees to VP",
            },
        }
    }

    result = solve_straight_line(sample)
    print(json.dumps(result, indent=2))
