"""Reusable straight-line pipeline extracted from OCR_FINAL.ipynb."""

from .extraction_normalization import (
    DRAWING_TASK_ALIASES,
    GEMMA_MODEL_ID,
    NATURAL_LANGUAGE_OUTPUT_ALIASES,
    OUTPUT_ALIASES,
    QWEN_JSON_MODEL_ID,
    SYSTEM_PROMPT,
    apply_explicit_parallel_constraints,
    build_extraction_user_prompt,
    normalize_constraint,
    normalize_extraction_output,
    parse_model_json,
    validate_extraction_payload,
)
from .geometry import (
    calculate_straight_line_traces,
    generate_orthographic_projections,
    straight_line_endpoint_geometry,
)
from .schemas import (
    PYDANTIC_AVAILABLE,
    SCHEMA_BACKEND,
    CapybaraProblem,
    Constraint,
    Parameter,
    SchemaValidationError,
)
from .solver import (
    ALL_SOLVER_KEYS,
    ANGLE_KEYS,
    LENGTH_KEYS,
    classify_capybara_result,
    run_straight_line_pipeline,
    run_straight_line_pipeline_v2,
    solve_straight_line,
)

__all__ = [
    "ALL_SOLVER_KEYS",
    "ANGLE_KEYS",
    "DRAWING_TASK_ALIASES",
    "GEMMA_MODEL_ID",
    "LENGTH_KEYS",
    "NATURAL_LANGUAGE_OUTPUT_ALIASES",
    "OUTPUT_ALIASES",
    "PYDANTIC_AVAILABLE",
    "QWEN_JSON_MODEL_ID",
    "SCHEMA_BACKEND",
    "SYSTEM_PROMPT",
    "CapybaraProblem",
    "Constraint",
    "Parameter",
    "SchemaValidationError",
    "apply_explicit_parallel_constraints",
    "build_extraction_user_prompt",
    "calculate_straight_line_traces",
    "classify_capybara_result",
    "generate_orthographic_projections",
    "normalize_constraint",
    "normalize_extraction_output",
    "parse_model_json",
    "run_straight_line_pipeline",
    "run_straight_line_pipeline_v2",
    "solve_straight_line",
    "straight_line_endpoint_geometry",
    "validate_extraction_payload",
]
