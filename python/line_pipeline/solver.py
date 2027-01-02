"""
Deterministic straight-line solver and non-recursive pipeline wrapper extracted
from the final active cells of OCR_FINAL.ipynb:
- Base fixed-point solver: Cell mDgJkmJ0JLG_ (execution_count 35)
- View-angle extension: Cell 31 (execution_count 63)
- Geometric bounds guard: Cell 29 (execution_count 58)
- Base pipeline wrapper: Cell 19 (execution_count 44)
- Final v2 pipeline wrapper: Cell 68 (execution_count 111)
- Result classifier: Cell 36 (execution_count 72)

Fixes included from notebook audit (documented in Phase 1 report):
- Blocked solver guard serializes `parameters` to plain dicts instead of raw
  Pydantic objects (fixing the Cell 29A AttributeError).
- Non-recursive `run_straight_line_pipeline_v2` calls the solver once instead
  of twice while preserving the exact Cell 68 (ec=111) output contract.
"""

from __future__ import annotations

import math
from typing import Any

from .extraction_normalization import (
    DRAWING_TASK_ALIASES,
    NATURAL_LANGUAGE_OUTPUT_ALIASES,
    OUTPUT_ALIASES,
)
from .schemas import CapybaraProblem

LENGTH_KEYS: dict[str, str] = {
    "true_length": "mm",
    "front_view_length": "mm",
    "top_view_length": "mm",
    "horizontal_component": "mm",
    "depth_difference": "mm",
    "vertical_component": "mm",
}

ANGLE_KEYS: dict[str, str] = {
    "inclination_hp": "degree",
    "inclination_vp": "degree",
    "front_view_angle": "degree",
    "top_view_angle": "degree",
}

ALL_SOLVER_KEYS: set[str] = set(LENGTH_KEYS) | set(ANGLE_KEYS)
TOL = 1e-4


def _num(problem: CapybaraProblem, key: str) -> float | None:
    """Return a finite numeric parameter, or None."""
    p = problem.parameters.get(key)
    if p is None or p.value is None:
        return None
    if p.status in ("unknown", "ambiguous"):
        return None
    if isinstance(p.value, bool):
        return None
    try:
        v = float(p.value)
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


def _put_calculated(
    params: dict[str, dict[str, Any]],
    key: str,
    value: float | None,
    unit: str,
    source: str,
) -> None:
    """Store a calculated value without overwriting a given value."""
    if value is None or not math.isfinite(value):
        return

    existing = params.get(key)
    if existing is not None and existing.get("value") is not None:
        if existing.get("status") in ("given", "calculated", "derived"):
            return

    params[key] = {
        "value": round(float(value), 6),
        "unit": unit,
        "status": "calculated",
        "source_text": source,
        "confidence": 1.0,
    }


def _solve_straight_line_core_base(problem: CapybaraProblem) -> dict[str, Any]:
    """
    Solve supported straight-line projection relationships.

    Convention:
      theta = inclination to HP
      phi   = inclination to VP
      dx    = horizontal component (distance between end projectors / DEP)
      dy    = depth component
      dz    = vertical component

      front_view_length^2 = dx^2 + dz^2 = L^2 - dy^2
      top_view_length^2   = dx^2 + dy^2 = L^2 - dz^2
    """
    params = {
        key: value.model_dump() for key, value in problem.parameters.items()
    }
    errors: list[str] = []
    calculation_log: list[dict[str, Any]] = []

    if problem.module != "straight_lines":
        return {
            "status": "not_supported",
            "parameters": params,
            "calculation_log": [],
            "missing_supported_parameters": sorted(ALL_SOLVER_KEYS),
            "errors": ["This solver supports only straight_lines."],
        }

    values = {key: _num(problem, key) for key in ALL_SOLVER_KEYS}

    # Reject impossible given lengths and angles.
    for key in LENGTH_KEYS:
        val = values[key]
        if val is not None and val < -TOL:
            errors.append(f"{key} cannot be negative: {val}")

    for key in ANGLE_KEYS:
        val = values[key]
        if val is not None and not 0 <= val <= 90:
            errors.append(f"{key} must be between 0 and 90 degrees: {val}")

    if errors:
        return {
            "status": "failed",
            "parameters": params,
            "calculation_log": calculation_log,
            "missing_supported_parameters": sorted(ALL_SOLVER_KEYS),
            "errors": errors,
        }

    # Work on a local copy. Given values are never silently replaced.
    v = dict(values)

    def put(key: str, value: float | None, formula: str) -> bool:
        if value is None or not math.isfinite(value):
            return False

        if key in LENGTH_KEYS and value < -TOL:
            return False

        if key in v and v[key] is not None:
            if abs(v[key] - value) > TOL:
                message = (
                    f"Inconsistent {key}: existing {v[key]:.6f}, "
                    f"formula gives {value:.6f}."
                )
                if message not in errors:
                    errors.append(message)
            return False

        v[key] = max(0.0, value) if key in LENGTH_KEYS else value
        _put_calculated(
            params,
            key,
            v[key],
            LENGTH_KEYS.get(key, ANGLE_KEYS.get(key, "")),
            formula,
        )
        calculation_log.append(
            {
                "parameter": key,
                "value": round(v[key], 6),
                "formula": formula,
            }
        )
        return True

    def sqrt_nonnegative(x: float) -> float | None:
        if x < -TOL:
            return None
        return math.sqrt(max(0.0, x))

    def sin_d(deg: float) -> float:
        return math.sin(math.radians(deg))

    def cos_d(deg: float) -> float:
        return math.cos(math.radians(deg))

    def asin_d(x: float) -> float | None:
        if x < -1 - TOL or x > 1 + TOL:
            return None
        return math.degrees(math.asin(max(-1.0, min(1.0, x))))

    # Propagate known relationships until no more values are derived.
    for _ in range(20):
        changed = False

        L = v["true_length"]
        lf = v["front_view_length"]
        lt = v["top_view_length"]
        dx = v["horizontal_component"]
        dy = v["depth_difference"]
        dz = v["vertical_component"]
        theta = v["inclination_hp"]
        phi = v["inclination_vp"]

        # Projection lengths from true length and inclinations.
        if L is not None and phi is not None:
            changed |= put(
                "front_view_length",
                L * cos_d(phi),
                "front_view_length = L*cos(inclination_vp)",
            )
        if L is not None and theta is not None:
            changed |= put(
                "top_view_length",
                L * cos_d(theta),
                "top_view_length = L*cos(inclination_hp)",
            )

        # Components from true length and inclinations.
        if L is not None and theta is not None:
            changed |= put(
                "vertical_component",
                L * sin_d(theta),
                "dz = L*sin(inclination_hp)",
            )
        if L is not None and phi is not None:
            changed |= put(
                "depth_difference",
                L * sin_d(phi),
                "dy = L*sin(inclination_vp)",
            )

        # Recover components from the true length and projections.
        if L is not None and lf is not None:
            changed |= put(
                "depth_difference",
                sqrt_nonnegative(L * L - lf * lf),
                "dy = sqrt(L^2 - front_view_length^2)",
            )
        if L is not None and lt is not None:
            changed |= put(
                "vertical_component",
                sqrt_nonnegative(L * L - lt * lt),
                "dz = sqrt(L^2 - top_view_length^2)",
            )

        # Recover true length from projection plus missing component.
        if lf is not None and dy is not None:
            changed |= put(
                "true_length",
                sqrt_nonnegative(lf * lf + dy * dy),
                "L = sqrt(front_view_length^2 + dy^2)",
            )
        if lt is not None and dz is not None:
            changed |= put(
                "true_length",
                sqrt_nonnegative(lt * lt + dz * dz),
                "L = sqrt(top_view_length^2 + dz^2)",
            )

        # Recover horizontal component from either view.
        if lf is not None and dz is not None:
            changed |= put(
                "horizontal_component",
                sqrt_nonnegative(lf * lf - dz * dz),
                "dx = sqrt(front_view_length^2 - dz^2)",
            )
        if lt is not None and dy is not None:
            changed |= put(
                "horizontal_component",
                sqrt_nonnegative(lt * lt - dy * dy),
                "dx = sqrt(top_view_length^2 - dy^2)",
            )

        # Recover projections from components.
        if dx is not None and dz is not None:
            changed |= put(
                "front_view_length",
                math.hypot(dx, dz),
                "front_view_length = sqrt(dx^2 + dz^2)",
            )
        if dx is not None and dy is not None:
            changed |= put(
                "top_view_length",
                math.hypot(dx, dy),
                "top_view_length = sqrt(dx^2 + dy^2)",
            )

        # Recover true length from all three components.
        if dx is not None and dy is not None and dz is not None:
            changed |= put(
                "true_length",
                math.sqrt(dx * dx + dy * dy + dz * dz),
                "L = sqrt(dx^2 + dy^2 + dz^2)",
            )

        # Recover inclination angles.
        L = v["true_length"]
        if L is not None and L > TOL:
            if dz is not None:
                changed |= put(
                    "inclination_hp",
                    asin_d(dz / L),
                    "inclination_hp = asin(dz/L)",
                )
            if dy is not None:
                changed |= put(
                    "inclination_vp",
                    asin_d(dy / L),
                    "inclination_vp = asin(dy/L)",
                )

        if not changed:
            break

    # Verify the key geometric constraint for line inclinations.
    theta = v["inclination_hp"]
    phi = v["inclination_vp"]

    if theta is not None and phi is not None:
        feasibility = cos_d(theta) ** 2 + cos_d(phi) ** 2
        if feasibility < 1 - TOL:
            errors.append(
                "Infeasible inclinations: cos(theta)^2 + "
                "cos(phi)^2 must be at least 1."
            )

    missing = sorted(
        key
        for key in ALL_SOLVER_KEYS
        if params.get(key, {}).get("value") is None
    )

    if errors:
        status = "failed"
    elif not missing:
        status = "completed"
    elif calculation_log:
        status = "partial"
    else:
        status = "underdetermined"

    return {
        "status": status,
        "parameters": params,
        "calculation_log": calculation_log,
        "missing_supported_parameters": missing,
        "errors": errors,
    }


def _solve_straight_line_core(problem: CapybaraProblem) -> dict[str, Any]:
    """
    Extend core solver with front-view length + front-view angle + top-view
    angle derivation (Cell 31), then delegate to the base core.
    """
    payload = problem.model_dump()
    params = payload["parameters"]

    def value(key: str) -> float | None:
        item = params.get(key, {})
        if not isinstance(item, dict):
            return None
        if item.get("status") in ("unknown", "ambiguous"):
            return None
        raw = item.get("value")
        if raw is None or isinstance(raw, bool):
            return None
        try:
            num = float(raw)
            return num if math.isfinite(num) else None
        except (TypeError, ValueError):
            return None

    lf = value("front_view_length")
    alpha = value("front_view_angle")
    beta = value("top_view_angle")

    derivation_log: list[dict[str, Any]] = []

    if lf is not None and alpha is not None and beta is not None:
        if lf <= 0 or not (0 <= alpha < 90) or not (0 <= beta < 90):
            return _solve_straight_line_core_base(problem)

        a = math.radians(alpha)
        b = math.radians(beta)

        dx = lf * math.cos(a)
        dz = lf * math.sin(a)
        dy = dx * math.tan(b)

        L = math.sqrt(dx**2 + dy**2 + dz**2)
        theta = math.degrees(math.asin(dz / L))
        phi = math.degrees(math.asin(dy / L))
        lt = math.hypot(dx, dy)

        derived = {
            "horizontal_component": (
                dx,
                "mm",
                "dx = front_view_length*cos(front_view_angle)",
            ),
            "vertical_component": (
                dz,
                "mm",
                "dz = front_view_length*sin(front_view_angle)",
            ),
            "depth_difference": (
                dy,
                "mm",
                "dy = dx*tan(top_view_angle)",
            ),
            "true_length": (
                L,
                "mm",
                "L = sqrt(dx^2 + dy^2 + dz^2)",
            ),
            "top_view_length": (
                lt,
                "mm",
                "top_view_length = sqrt(dx^2 + dy^2)",
            ),
            "inclination_hp": (
                theta,
                "°",
                "inclination_hp = asin(dz/L)",
            ),
            "inclination_vp": (
                phi,
                "°",
                "inclination_vp = asin(dy/L)",
            ),
        }

        for key, (derived_value, unit, formula) in derived.items():
            existing = value(key)
            if existing is not None:
                if abs(float(existing) - derived_value) > 1e-5:
                    return _solve_straight_line_core_base(problem)
                continue

            params[key] = {
                "value": derived_value,
                "unit": unit,
                "status": "calculated",
                "source_text": formula,
                "confidence": 1.0,
            }
            derivation_log.append(
                {
                    "parameter": key,
                    "value": round(derived_value, 6),
                    "formula": formula,
                }
            )

    augmented_problem = CapybaraProblem.model_validate(payload)
    result = _solve_straight_line_core_base(augmented_problem)
    result["calculation_log"] = derivation_log + result.get(
        "calculation_log", []
    )
    return result


def solve_straight_line(problem: CapybaraProblem) -> dict[str, Any]:
    """Validate geometric bounds before running the deterministic solver."""
    errors: list[str] = []

    L = _num(problem, "true_length")
    front = _num(problem, "front_view_length")
    top = _num(problem, "top_view_length")

    if L is not None and L < 0:
        errors.append("True length cannot be negative.")

    if L is not None:
        tolerance = 1e-6

        if front is not None and front < 0:
            errors.append("Front-view length cannot be negative.")
        elif front is not None and front > L + tolerance:
            errors.append(
                f"Impossible geometry: front-view length ({front} mm) "
                f"exceeds true length ({L} mm)."
            )

        if top is not None and top < 0:
            errors.append("Top-view length cannot be negative.")
        elif top is not None and top > L + tolerance:
            errors.append(
                f"Impossible geometry: top-view length ({top} mm) "
                f"exceeds true length ({L} mm)."
            )

    if errors:
        serialized_params = {
            k: v.model_dump() for k, v in problem.parameters.items()
        }
        return {
            "status": "blocked",
            "parameters": serialized_params,
            "calculation_log": [],
            "missing_supported_parameters": [],
            "errors": errors,
        }

    return _solve_straight_line_core(problem)


def run_straight_line_pipeline(problem: CapybaraProblem) -> dict[str, Any]:
    """Non-recursive base straight-line pipeline wrapper (Cell 19)."""
    if not isinstance(problem, CapybaraProblem):
        raise TypeError("problem must be a CapybaraProblem instance.")

    solver_result = solve_straight_line(problem)

    requested: list[str] = []
    unmapped: list[str] = []

    for output in problem.requested_outputs:
        canonical = OUTPUT_ALIASES.get(output.strip().lower())
        if canonical is None:
            unmapped.append(output)
        else:
            requested.append(canonical)

    requested = list(dict.fromkeys(requested))
    all_parameters = solver_result["parameters"]

    if requested:
        requested_results = {
            key: all_parameters.get(
                key,
                {
                    "value": None,
                    "unit": None,
                    "status": "unknown",
                    "source_text": None,
                    "confidence": None,
                },
            )
            for key in requested
        }
    else:
        requested_results = {}

    unresolved_requested = [
        key
        for key, item in requested_results.items()
        if item.get("value") is None
    ]

    return {
        "module": problem.module,
        "status": solver_result["status"],
        "requested_outputs": requested,
        "results": requested_results,
        "unresolved_requested_outputs": unresolved_requested,
        "unmapped_requested_outputs": unmapped,
        "calculation_log": solver_result["calculation_log"],
        "missing_supported_parameters": solver_result[
            "missing_supported_parameters"
        ],
        "errors": solver_result["errors"],
    }


def run_straight_line_pipeline_v2(problem: CapybaraProblem) -> dict[str, Any]:
    """
    Final non-recursive v2 pipeline adapter (Cell 68, execution_count 111).

    Distinguishes drawing tasks from numeric requested outputs, exposes full
    `calculated_parameters`, and preserves honest status semantics without
    calling the solver recursively or twice.
    """
    if not isinstance(problem, CapybaraProblem):
        raise TypeError("problem must be a CapybaraProblem instance.")

    solver_result = solve_straight_line(problem)
    all_parameters = solver_result.get("parameters", {})
    original_requests = list(problem.requested_outputs)

    drawing_tasks: list[str] = []
    numeric_requests: list[str] = []
    unmapped: list[str] = []

    for label in original_requests:
        normalized = " ".join(str(label).strip().lower().split())

        if normalized in DRAWING_TASK_ALIASES:
            drawing_tasks.append(label)
            continue

        if normalized in NATURAL_LANGUAGE_OUTPUT_ALIASES:
            numeric_requests.extend(
                NATURAL_LANGUAGE_OUTPUT_ALIASES[normalized]
            )
            continue

        canonical = OUTPUT_ALIASES.get(normalized)
        if canonical is not None:
            numeric_requests.append(canonical)
        else:
            unmapped.append(label)

    numeric_requests = list(dict.fromkeys(numeric_requests))

    resolved: dict[str, dict[str, Any]] = {}
    unresolved: list[str] = []

    for key in numeric_requests:
        item = all_parameters.get(key)
        if not isinstance(item, dict):
            item = {
                "value": None,
                "unit": None,
                "status": "unknown",
                "source_text": None,
                "confidence": None,
            }
        resolved[key] = item
        if item.get("value") is None:
            unresolved.append(key)

    base_status = str(solver_result.get("status", "unknown")).lower()
    errors = list(solver_result.get("errors", []))

    if errors or base_status in {"failed", "blocked", "error"}:
        status = "failed"
    elif (
        unresolved
        or unmapped
        or base_status in {"partial", "underdetermined", "incomplete"}
    ):
        status = "incomplete"
    elif drawing_tasks:
        status = "calculations_resolved_drawing_task_pending"
    else:
        status = "completed"

    return {
        "module": problem.module,
        "status": status,
        "solver_status": solver_result["status"],
        "requested_outputs": original_requests,
        "results": resolved,
        "calculated_parameters": all_parameters,
        "unresolved_requested_outputs": unresolved,
        "unmapped_requested_outputs": unmapped,
        "drawing_tasks": drawing_tasks,
        "calculation_log": solver_result.get("calculation_log", []),
        "missing_supported_parameters": solver_result.get(
            "missing_supported_parameters", []
        ),
        "errors": errors,
    }


def classify_capybara_result(result: dict[str, Any]) -> dict[str, str]:
    """
    Capability-aware result classifier (Cell 36).
    Never confuses absence of errors with full pipeline completion.
    """
    if not isinstance(result, dict):
        return {
            "status": "INVALID_RESULT",
            "solver_stage": "UNKNOWN",
            "output_mapping_stage": "UNKNOWN",
            "drawing_stage": "UNKNOWN",
            "reason": "Pipeline result is not a dictionary.",
        }

    raw_status = str(result.get("status", "unknown")).strip().lower()
    errors = result.get("errors") or []
    unresolved = result.get("unresolved_requested_outputs") or []
    unmapped = result.get("unmapped_requested_outputs") or []
    drawing_tasks = result.get("drawing_tasks") or []

    if errors or raw_status in {"failed", "blocked", "error"}:
        solver_stage = "FAIL"
    elif unresolved:
        solver_stage = "INCOMPLETE"
    elif raw_status in {"incomplete", "underdetermined"}:
        solver_stage = "INCOMPLETE_OR_UNVERIFIED"
    else:
        solver_stage = "NO_REPORTED_SOLVER_FAILURE"

    if unmapped:
        mapping_stage = "FAIL"
    elif unresolved:
        mapping_stage = "INCOMPLETE"
    else:
        mapping_stage = "NO_UNMAPPED_OUTPUTS_REPORTED"

    if drawing_tasks or raw_status in {
        "calculations_resolved_drawing_task_pending",
        "drawing_pending",
    }:
        drawing_stage = "PENDING"
    else:
        drawing_stage = "NO_DRAWING_TASK_REPORTED"

    if errors or raw_status in {"failed", "blocked", "error"}:
        overall = "FAILED_OR_BLOCKED"
        reason = "An error or blocked/failed status was reported."
    elif unmapped:
        overall = "INCOMPLETE_OUTPUT_MAPPING"
        reason = f"Unmapped requested outputs: {unmapped}"
    elif unresolved:
        overall = "INCOMPLETE_CALCULATIONS"
        reason = f"Unresolved requested outputs: {unresolved}"
    elif drawing_tasks or drawing_stage == "PENDING":
        overall = "CALCULATIONS_COMPLETE_DRAWING_PENDING"
        reason = (
            "Drawing work remains pending; no drawing completion is claimed."
        )
    elif raw_status in {"complete", "completed", "success", "pipeline_completed"}:
        overall = "PIPELINE_COMPLETED"
        reason = (
            "The result explicitly reports completion with no listed blockers."
        )
    else:
        overall = "INCOMPLETE_OR_UNVERIFIED"
        reason = (
            f"Status '{raw_status}' does not establish full pipeline completion."
        )

    return {
        "status": overall,
        "solver_stage": solver_stage,
        "output_mapping_stage": mapping_stage,
        "drawing_stage": drawing_stage,
        "reason": reason,
    }
