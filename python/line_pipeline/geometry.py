"""
3D endpoint geometry, orthographic projections, and trace calculators extracted
from OCR_FINAL.ipynb (Cells 73, 75, 77).

Coordinate contract aligned with src/utils/linesMath.ts and
src/utils/linesMathPythonAdapter.ts:
- First-Angle projection: x = horizontal (DEP = dx), y = distance in front of VP,
  z = height above HP.
- A.x is always 0.0; B.x is always non-negative.
- True length must be positive for drawing_ready geometry.
- Exact trace status strings for adapter compatibility:
  - 'finite' (with real point)
  - 'parallel_to_hp_no_finite_trace' (with point = None)
  - 'parallel_to_vp_no_finite_trace' (with point = None)
  - 'coincident_with_hp' (with point = None)
  - 'coincident_with_vp' (with point = None)

Correction from Cell 73:
- Cell 73 computed dx = L * cos(theta) * cos(phi), which only preserves true
  length when theta = 0 or phi = 0. Here dx = sqrt(L^2 - dy^2 - dz^2), which
  matches Cell 73 identically when parallel to HP/VP and preserves ||B - A|| = L
  for doubly-inclined lines (matching solver.py).
"""

from __future__ import annotations

import math
from typing import Any

from .schemas import CapybaraProblem
from .solver import solve_straight_line

GEOMETRY_REQUIRED_PARAMETERS = (
    "true_length",
    "inclination_hp",
    "inclination_vp",
    "point_A_height",
    "point_A_distance_from_vp",
)


def straight_line_endpoint_geometry(
    problem: CapybaraProblem,
    solver_result: dict[str, Any] | None = None,
    *,
    tolerance: float = 1e-6,
) -> dict[str, Any]:
    """
    Convert solved straight-line parameters into 3D endpoint coordinates.

    Does not silently invent missing values. Orientation choices are reported
    explicitly in `orientation_assumption`.
    """
    if solver_result is None:
        solver_result = solve_straight_line(problem)

    if solver_result.get("errors") or solver_result.get("status") in (
        "failed",
        "blocked",
        "not_supported",
    ):
        raise ValueError(
            "Cannot build geometry from a failed or blocked solver result: "
            f"{solver_result.get('errors', [])}"
        )

    params = solver_result.get("parameters", {})

    def get_value(name: str) -> float:
        item = params.get(name, {})
        if not isinstance(item, dict):
            raise ValueError(f"Required parameter is unresolved: {name}")
        if item.get("status") in ("unknown", "ambiguous"):
            raise ValueError(f"Required parameter is unresolved: {name}")
        value = item.get("value")
        if value is None or isinstance(value, bool):
            raise ValueError(f"Required parameter is unresolved: {name}")
        fval = float(value)
        if not math.isfinite(fval):
            raise ValueError(f"Required parameter is non-finite: {name}")
        return fval

    length = get_value("true_length")
    if length <= 0:
        raise ValueError(
            f"A drawable line must have positive true length, got {length}."
        )

    theta_deg = get_value("inclination_hp")
    phi_deg = get_value("inclination_vp")
    a_height = get_value("point_A_height")
    a_depth = get_value("point_A_distance_from_vp")

    angle_hp = math.radians(theta_deg)
    angle_vp = math.radians(phi_deg)

    # Signed displacements reflect explicit orientation assumptions.
    dy = length * math.sin(angle_vp)
    dz = length * math.sin(angle_hp)
    dx_sq = length * length - dy * dy - dz * dz

    if dx_sq < -tolerance:
        raise ValueError(
            "Infeasible 3D geometry: inclination_hp and inclination_vp yield "
            "dx^2 < 0."
        )
    dx = math.sqrt(max(0.0, dx_sq))

    point_a = {
        "x": 0.0,
        "y": a_depth,
        "z": a_height,
    }
    point_b = {
        "x": dx,
        "y": a_depth + dy,
        "z": a_height + dz,
    }

    return {
        "coordinate_system": {
            "x": "horizontal",
            "y": "distance in front of VP",
            "z": "height above HP",
        },
        "orientation_assumption": (
            "B is higher than or level with A; B is in front of or level with A; "
            "x increases from A to B (A.x = 0, DEP = dx >= 0)"
        ),
        "point_A": point_a,
        "point_B": point_b,
        "displacements": {
            "dx": dx,
            "dy": dy,
            "dz": dz,
        },
        "drawing_ready": True,
        "traces_generated": False,
    }


def generate_orthographic_projections(
    geometry: dict[str, Any],
) -> dict[str, Any]:
    """Generate first-angle front-view (x, z) and top-view (x, y) projections."""
    point_a = geometry["point_A"]
    point_b = geometry["point_B"]

    front_view = {
        "A": {"x": point_a["x"], "y": point_a["z"]},
        "B": {"x": point_b["x"], "y": point_b["z"]},
    }
    top_view = {
        "A": {"x": point_a["x"], "y": point_a["y"]},
        "B": {"x": point_b["x"], "y": point_b["y"]},
    }

    front_view_length_mm = math.hypot(
        front_view["B"]["x"] - front_view["A"]["x"],
        front_view["B"]["y"] - front_view["A"]["y"],
    )
    top_view_length_mm = math.hypot(
        top_view["B"]["x"] - top_view["A"]["x"],
        top_view["B"]["y"] - top_view["A"]["y"],
    )

    return {
        "front_view": front_view,
        "top_view": top_view,
        "front_view_length_mm": front_view_length_mm,
        "top_view_length_mm": top_view_length_mm,
        "units": "mm",
        "status": "geometry_generated",
    }


def calculate_straight_line_traces(
    geometry: dict[str, Any],
    tolerance: float = 1e-9,
) -> dict[str, Any]:
    """
    Calculate Horizontal Trace (HP: z = 0) and Vertical Trace (VP: y = 0).

    Uses the exact status strings required by src/utils/linesMathPythonAdapter.ts:
      - 'parallel_to_hp_no_finite_trace' (point = None)
      - 'parallel_to_vp_no_finite_trace' (point = None)
    Never emits placeholder coordinates for a non-finite trace.
    """
    A = geometry["point_A"]
    B = geometry["point_B"]

    dx = B["x"] - A["x"]
    dy = B["y"] - A["y"]
    dz = B["z"] - A["z"]

    # HP is z = 0.
    if abs(dz) <= tolerance:
        horizontal_trace: dict[str, Any] = {
            "status": (
                "coincident_with_hp"
                if abs(A["z"]) <= tolerance
                else "parallel_to_hp_no_finite_trace"
            ),
            "point": None,
        }
    else:
        t_ht = -A["z"] / dz
        horizontal_trace = {
            "status": "finite",
            "parameter_t": t_ht,
            "point": {
                "x": A["x"] + t_ht * dx,
                "y": A["y"] + t_ht * dy,
                "z": 0.0,
            },
        }

    # VP is y = 0.
    if abs(dy) <= tolerance:
        vertical_trace: dict[str, Any] = {
            "status": (
                "coincident_with_vp"
                if abs(A["y"]) <= tolerance
                else "parallel_to_vp_no_finite_trace"
            ),
            "point": None,
        }
    else:
        t_vt = -A["y"] / dy
        vertical_trace = {
            "status": "finite",
            "parameter_t": t_vt,
            "point": {
                "x": A["x"] + t_vt * dx,
                "y": 0.0,
                "z": A["z"] + t_vt * dz,
            },
        }

    return {
        "horizontal_trace": horizontal_trace,
        "vertical_trace": vertical_trace,
        "units": "mm",
    }
