"""
CLI entry point for the Capybara straight-line Python pipeline.

Reads structured extraction JSON from stdin, validates/normalizes it, runs the
deterministic straight-line solver, and when sufficiently determined produces
3D endpoint geometry, orthographic projections, and traces.

Stdout is strictly valid machine-readable JSON (allow_nan=False).
Diagnostics are written strictly to stderr.
No external API calls are performed.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

# Support running both as `python3 -m python.line_pipeline.cli` and directly
# as `python3 python/line_pipeline/cli.py`.
if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from line_pipeline.extraction_normalization import (  # type: ignore[import-not-found]
        validate_extraction_payload,
    )
    from line_pipeline.geometry import (  # type: ignore[import-not-found]
        calculate_straight_line_traces,
        generate_orthographic_projections,
        straight_line_endpoint_geometry,
    )
    from line_pipeline.schemas import (  # type: ignore[import-not-found]
        PYDANTIC_AVAILABLE,
        SCHEMA_BACKEND,
        SchemaValidationError,
    )
    from line_pipeline.solver import (  # type: ignore[import-not-found]
        classify_capybara_result,
        run_straight_line_pipeline_v2,
        solve_straight_line,
    )
else:
    from .extraction_normalization import validate_extraction_payload
    from .geometry import (
        calculate_straight_line_traces,
        generate_orthographic_projections,
        straight_line_endpoint_geometry,
    )
    from .schemas import (
        PYDANTIC_AVAILABLE,
        SCHEMA_BACKEND,
        SchemaValidationError,
    )
    from .solver import (
        classify_capybara_result,
        run_straight_line_pipeline_v2,
        solve_straight_line,
    )


def _log_stderr(message: str) -> None:
    print(message, file=sys.stderr)


def run_from_payload(payload: Any) -> dict[str, Any]:
    """
    Execute the complete offline pipeline for a structured extraction payload.

    Accepted input shapes:
      1. Raw/normalized CapybaraProblem JSON object directly.
      2. Envelope object: {"extraction": {... or json string}, "ocr_text": "..."}
    """
    if not isinstance(payload, dict):
        return {
            "ok": False,
            "status": "rejected",
            "schema_backend": SCHEMA_BACKEND,
            "pydantic_available": PYDANTIC_AVAILABLE,
            "problem": None,
            "pipeline_result": None,
            "classification": None,
            "geometry": None,
            "projections": None,
            "traces": None,
            "geometry_status": "not_attempted",
            "warnings": [],
            "errors": ["Input payload must be a JSON object."],
        }

    ocr_text: str | None = None
    if "extraction" in payload:
        raw_extraction = payload["extraction"]
        if isinstance(payload.get("ocr_text"), str):
            ocr_text = payload["ocr_text"]
    else:
        raw_extraction = payload
        if isinstance(payload.get("raw_text"), str):
            ocr_text = payload["raw_text"]

    try:
        problem = validate_extraction_payload(
            raw_extraction, ocr_text=ocr_text
        )
    except (ValueError, SchemaValidationError) as exc:
        return {
            "ok": False,
            "status": "rejected",
            "schema_backend": SCHEMA_BACKEND,
            "pydantic_available": PYDANTIC_AVAILABLE,
            "problem": None,
            "pipeline_result": None,
            "classification": None,
            "geometry": None,
            "projections": None,
            "traces": None,
            "geometry_status": "not_attempted",
            "warnings": [],
            "errors": [str(exc)],
        }

    pipeline_result = run_straight_line_pipeline_v2(problem)
    classification = classify_capybara_result(pipeline_result)

    warnings: list[str] = []
    if not PYDANTIC_AVAILABLE:
        warnings.append(
            "pydantic is not installed; validated with strict stdlib "
            "compatibility layer."
        )
    if problem.ambiguities:
        warnings.extend(problem.ambiguities)

    geometry: dict[str, Any] | None = None
    projections: dict[str, Any] | None = None
    traces: dict[str, Any] | None = None
    geometry_status = "not_ready"

    solver_result = solve_straight_line(problem)
    if solver_result.get("errors") or solver_result.get("status") in (
        "failed",
        "blocked",
        "not_supported",
    ):
        geometry_status = "blocked_by_solver"
    elif problem.ambiguities:
        geometry_status = "blocked_by_ambiguity"
        warnings.append(
            "Geometry skipped because extraction ambiguities must be resolved."
        )
    else:
        try:
            geometry = straight_line_endpoint_geometry(
                problem, solver_result=solver_result
            )
            projections = generate_orthographic_projections(geometry)
            traces = calculate_straight_line_traces(geometry)
            geometry["traces_generated"] = True
            geometry_status = "generated"
        except ValueError as exc:
            geometry_status = "unresolved_for_geometry"
            warnings.append(f"Geometry not generated: {exc}")

    return {
        "ok": not pipeline_result.get("errors"),
        "status": pipeline_result["status"],
        "schema_backend": SCHEMA_BACKEND,
        "pydantic_available": PYDANTIC_AVAILABLE,
        "problem": problem.model_dump(mode="json"),
        "pipeline_result": pipeline_result,
        "classification": classification,
        "geometry": geometry,
        "projections": projections,
        "traces": traces,
        "geometry_status": geometry_status,
        "warnings": warnings,
        "errors": pipeline_result.get("errors", []),
    }


def main() -> int:
    raw_input = sys.stdin.read()
    if not raw_input.strip():
        _log_stderr("line_pipeline CLI received empty stdin.")
        output = {
            "ok": False,
            "status": "rejected",
            "schema_backend": SCHEMA_BACKEND,
            "pydantic_available": PYDANTIC_AVAILABLE,
            "problem": None,
            "pipeline_result": None,
            "classification": None,
            "geometry": None,
            "projections": None,
            "traces": None,
            "geometry_status": "not_attempted",
            "warnings": [],
            "errors": ["Empty stdin: expected JSON extraction payload."],
        }
        sys.stdout.write(json.dumps(output, allow_nan=False) + "\n")
        return 0

    try:
        payload = json.loads(raw_input)
    except json.JSONDecodeError as exc:
        _log_stderr(f"line_pipeline CLI malformed JSON: {exc}")
        output = {
            "ok": False,
            "status": "rejected",
            "schema_backend": SCHEMA_BACKEND,
            "pydantic_available": PYDANTIC_AVAILABLE,
            "problem": None,
            "pipeline_result": None,
            "classification": None,
            "geometry": None,
            "projections": None,
            "traces": None,
            "geometry_status": "not_attempted",
            "warnings": [],
            "errors": [f"Malformed JSON input: {exc}"],
        }
        sys.stdout.write(json.dumps(output, allow_nan=False) + "\n")
        return 0

    if not PYDANTIC_AVAILABLE:
        _log_stderr(
            "Diagnostic: pydantic unavailable; using stdlib_compat schema validation."
        )

    output = run_from_payload(payload)
    sys.stdout.write(json.dumps(output, allow_nan=False) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
