"""
Extraction prompt, JSON recovery parser, constraint propagation, and schema
normalizers extracted from the final active cells of OCR_FINAL.ipynb:
- Model configuration: Cell 6 (execution_count 15)
- SYSTEM_PROMPT: Cell igJ9480oIO6Z (execution_count 22)
- User prompt & parse_model_json: Cell cX4_UxA_H0hb (execution_count 19)
- normalize_constraint: Cell 5 (execution_count 13)
- apply_explicit_parallel_constraints: Cell 52 (execution_count 93)
- normalize_extraction_output: Cell 53 (execution_count 94, supersedes Cell 5)
- OUTPUT_ALIASES: Cell 19 (execution_count 44), case-normalized keys
- DRAWING_TASK_ALIASES & natural-language aliases: Cell 68 (execution_count 111)

Note: Live OpenRouter HTTP requests remain on the Node server and are not
performed in this module.
"""

from __future__ import annotations

import json
import math
import re
from copy import deepcopy
from typing import Any

from .schemas import (
    ALLOWED_MODULES,
    ALLOWED_PARAMETER_STATUSES,
    CapybaraProblem,
    SchemaValidationError,
)

GEMMA_MODEL_ID = "google/gemma-3-27b-it"
QWEN_JSON_MODEL_ID = "qwen/qwen3-32b"

SYSTEM_PROMPT = r"""
You are Capybara, an engineering-drawing problem interpreter.

Extract only information supported by the OCR text. Never invent
missing values. Return exactly one valid JSON object, with no Markdown
or text outside the JSON.

Use this schema:
{
  "schema_version": "1.0",
  "module": "straight_lines|planes|solids|isometric|orthographic|unknown",
  "raw_text": "verbatim OCR text",
  "object_type": "line|plane|solid|other|unknown",
  "parameters": {
    "canonical_parameter_name": {
      "value": null,
      "unit": null,
      "status": "given|calculated|derived|unknown|ambiguous",
      "source_text": null,
      "confidence": null
    }
  },
  "constraints": [
    {
      "description": "plain-language constraint",
      "kind": "equality|inequality|perpendicular|parallel|incidence|other"
    }
  ],
  "requested_outputs": [],
  "ambiguities": [],
  "calculation_status": "not_started"
}

For straight_lines, prefer these parameter names when applicable:
true_length, front_view_length, top_view_length, inclination_hp,
inclination_vp, front_view_angle, top_view_angle,
horizontal_component, depth_difference, vertical_component,
point_A_height, point_B_height, point_A_distance_from_vp,
point_B_distance_from_vp, horizontal_trace, vertical_trace.

Rules:
- Lengths use mm; angles use degrees.
- Distinguish front-view angle from inclination with HP.
- Distinguish top-view angle from inclination with VP.
- Do not treat a view angle as an inclination.
- Use status "given" only for explicitly stated values.
- Use "unknown" for missing information and "ambiguous" when
  multiple interpretations are plausible.
- Preserve source wording for given values.
- Record the requested outputs explicitly.
- Do not perform engineering calculations.
- Do not invent signs, directions, coordinates, or trace locations.
- Represent constraints using only the specified fields.
- Use empty lists and objects when there is no supported information.
- Keep calculation_status as "not_started".
- Return the complete object, not a JSON Schema definition.
"""

# Keys are lowercase because lookups use `.strip().lower()`.
# (Fixes the unreachable mixed-case "inclination to HP"/"inclination to VP"
# keys in Cell 19.)
OUTPUT_ALIASES: dict[str, str] = {
    "front view length": "front_view_length",
    "front-view length": "front_view_length",
    "front_view_length": "front_view_length",
    "top view length": "top_view_length",
    "top-view length": "top_view_length",
    "top_view_length": "top_view_length",
    "true length": "true_length",
    "true_length": "true_length",
    "inclination to hp": "inclination_hp",
    "inclination with hp": "inclination_hp",
    "inclination to vp": "inclination_vp",
    "inclination with vp": "inclination_vp",
    "inclination_hp": "inclination_hp",
    "inclination_vp": "inclination_vp",
    "front_view_angle": "front_view_angle",
    "top_view_angle": "top_view_angle",
    "horizontal_component": "horizontal_component",
    "depth_difference": "depth_difference",
    "vertical_component": "vertical_component",
}

NATURAL_LANGUAGE_OUTPUT_ALIASES: dict[str, list[str]] = {
    "find the inclination of the line with hp and vp": [
        "inclination_hp",
        "inclination_vp",
    ],
    "find inclination of the line with hp and vp": [
        "inclination_hp",
        "inclination_vp",
    ],
    "inclination of the line with hp and vp": [
        "inclination_hp",
        "inclination_vp",
    ],
}

DRAWING_TASK_ALIASES: frozenset[str] = frozenset(
    {
        "projection",
        "projections",
        "draw its projection",
        "draw its projections",
        "draw the projections",
        "draw projections",
        "projections of line ab",
        "draw the projections of line ab",
        "draw projections of line ab",
        "traces",
        "draw traces",
        "make its traces",
        "draw its traces",
    }
)


def build_extraction_user_prompt(
    ocr_text: str, module_hint: str = "straight_lines"
) -> str:
    """Build the exact user prompt used in OCR_FINAL.ipynb for OpenRouter."""
    if not isinstance(ocr_text, str) or not ocr_text.strip():
        raise ValueError("Cannot extract parameters from empty OCR text.")
    if module_hint not in ALLOWED_MODULES:
        raise ValueError(f"Unsupported module_hint: {module_hint!r}")

    return f"""
Preferred module hint: {module_hint}

Extract the engineering-drawing problem from the OCR text below.

Rules:
- Extract only information supported by the OCR text.
- Do not calculate or derive numerical results.
- Preserve explicitly stated values, units and source phrases.
- Use status "given" for explicitly stated values.
- Use "unknown" for missing values and "ambiguous" when multiple
  interpretations are plausible.
- Record requested outputs explicitly.
- Keep view angles distinct from inclinations with HP/VP.
- Do not invent coordinates, signs, directions or trace locations.
- Return one JSON object matching the CapybaraProblem schema.
- Use null when a value or unit is not established.
- Include an empty list/object where appropriate.

OCR TEXT:
--- START ---
{ocr_text}
--- END ---
"""


def parse_model_json(content: str) -> dict[str, Any]:
    """Parse a JSON object from plain text, fenced JSON, or surrounding prose."""
    if not isinstance(content, str) or not content.strip():
        raise ValueError("Model returned empty content.")

    text = content.strip()
    text = re.sub(r"^\s*```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```\s*$", "", text)

    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
        raise ValueError("Model JSON root must be an object.")
    except json.JSONDecodeError:
        pass

    start = text.find("{")
    if start == -1:
        raise ValueError(
            f"No JSON object found. Response preview: {text[:500]!r}"
        )

    depth = 0
    in_string = False
    escaped = False

    for i in range(start, len(text)):
        char = text[i]

        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
        else:
            if char == '"':
                in_string = True
            elif char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
                if depth == 0:
                    candidate = text[start : i + 1]
                    parsed = json.loads(candidate)
                    if not isinstance(parsed, dict):
                        raise ValueError(
                            "Recovered JSON root must be an object."
                        )
                    return parsed

    raise ValueError(
        "Could not find a complete JSON object. "
        f"Response preview: {text[:700]!r}"
    )


def normalize_constraint(item: Any, index: int = 0) -> dict[str, str]:
    """Normalize a raw constraint string or object into Constraint schema form."""
    if isinstance(item, str):
        description, kind = item.strip(), "other"

    elif isinstance(item, dict):
        raw_kind = str(
            item.get("kind", item.get("type", "other"))
        ).lower().strip()

        aliases = {
            "parallel_to": "parallel",
            "perpendicular_to": "perpendicular",
            "point_location": "incidence",
            "location": "incidence",
            "equals": "equality",
            "equal": "equality",
            "greater_than": "inequality",
            "less_than": "inequality",
        }

        kind = aliases.get(raw_kind, raw_kind)
        if kind not in {
            "equality",
            "inequality",
            "perpendicular",
            "parallel",
            "incidence",
            "other",
        }:
            kind = "other"

        description = str(
            item.get("description") or item.get("source_text") or ""
        ).strip()

        if not description:
            entity = item.get("entity") or item.get("point")
            location = item.get("location")
            relation = item.get("relation") or raw_kind

            if entity and location:
                description = f"{entity} is at {location}."
            elif entity:
                description = f"{entity} relation: {relation}."
            else:
                description = f"Constraint {index + 1} ({kind})."

    else:
        description = f"Constraint {index + 1} (unrecognized format)."
        kind = "other"

    return {
        "description": description or f"Constraint {index + 1}.",
        "kind": kind,
    }


def apply_explicit_parallel_constraints(data: dict[str, Any]) -> dict[str, Any]:
    """
    Convert explicit parallel-to-HP/VP constraints into inclination values.

    Input/output: normalized dictionary matching the Capybara schema.
    Contradictions are flagged instead of silently overwritten.
    """
    out = deepcopy(data)

    if out.get("module") != "straight_lines":
        return out

    out.setdefault("parameters", {})
    out.setdefault("constraints", [])
    out.setdefault("ambiguities", [])

    rules = [
        (
            "vp",
            "inclination_vp",
            ("parallel to vp", "parallel with vp"),
        ),
        (
            "hp",
            "inclination_hp",
            ("parallel to hp", "parallel with hp"),
        ),
    ]

    for plane, parameter_name, phrases in rules:
        explicit_constraint = any(
            isinstance(c, dict)
            and c.get("kind") == "parallel"
            and any(
                phrase in str(c.get("description", "")).lower()
                for phrase in phrases
            )
            for c in out["constraints"]
        )

        if not explicit_constraint:
            continue

        params = out["parameters"]
        current = params.get(parameter_name)

        if not isinstance(current, dict):
            current = {
                "value": None,
                "unit": "°",
                "status": "unknown",
                "source_text": None,
                "confidence": None,
            }

        current = dict(current)
        value = current.get("value")
        status = str(current.get("status", "unknown")).lower()

        if value is not None:
            try:
                consistent = (
                    not isinstance(value, bool)
                    and math.isclose(
                        float(value), 0.0, rel_tol=0.0, abs_tol=1e-6
                    )
                )
            except (TypeError, ValueError):
                consistent = False

            if not consistent:
                message = (
                    f"Constraint conflict: {out['constraints']} "
                    f"requires {parameter_name}=0°, but the extracted "
                    f"value is {value!r}. Review the extraction."
                )

                current["value"] = None
                current["status"] = "ambiguous"
                current["unit"] = current.get("unit") or "°"
                current["source_text"] = current.get("source_text") or ""
                params[parameter_name] = current

                if message not in out["ambiguities"]:
                    out["ambiguities"].append(message)
                continue

        # Preserve an explicitly given zero; otherwise mark it derived.
        if value is None or status in {"unknown", "ambiguous"}:
            current["value"] = 0.0
            current["status"] = "derived"
            current["unit"] = "°"
            current["source_text"] = (
                f"Explicit constraint: line is parallel to {plane.upper()}"
            )
            current["confidence"] = 1.0

        params[parameter_name] = current

    return out


def normalize_extraction_output(
    data: dict[str, Any], ocr_text: str
) -> dict[str, Any]:
    """Normalize raw extraction JSON and propagate explicit parallel constraints."""
    if not isinstance(data, dict):
        raise ValueError("Model JSON root must be an object.")

    out = dict(data)
    out.setdefault("schema_version", "1.0")
    out.setdefault("raw_text", ocr_text)
    out.setdefault("module", "straight_lines")
    out.setdefault("object_type", "line")
    out.setdefault("parameters", {})
    out.setdefault("constraints", [])
    out.setdefault("requested_outputs", [])
    out.setdefault("ambiguities", [])
    out.setdefault("calculation_status", "not_started")

    if not isinstance(out["parameters"], dict):
        raise ValueError("'parameters' must be a JSON object.")

    normalized_parameters: dict[str, dict[str, Any]] = {}

    for name, value in out["parameters"].items():
        if isinstance(value, (int, float, str)) or value is None:
            value = {"value": value, "status": "unknown"}
        elif not isinstance(value, dict):
            value = {
                "value": None,
                "status": "unknown",
                "source_text": str(value),
            }

        p = dict(value)
        status = str(p.get("status", "unknown")).lower()

        status_aliases = {
            "computed": "calculated",
            "derived": "derived",
            "not_given": "unknown",
            "missing": "unknown",
        }
        status = status_aliases.get(status, status)

        if status not in ALLOWED_PARAMETER_STATUSES:
            status = "unknown"

        p["status"] = status
        p.setdefault("unit", None)
        p.setdefault("source_text", None)
        p.setdefault("confidence", None)

        normalized_parameters[name] = {
            k: p.get(k)
            for k in (
                "value",
                "unit",
                "status",
                "source_text",
                "confidence",
            )
        }

    out["parameters"] = normalized_parameters

    if not isinstance(out["constraints"], list):
        out["constraints"] = [out["constraints"]]

    out["constraints"] = [
        normalize_constraint(c, i) for i, c in enumerate(out["constraints"])
    ]

    for field in ("requested_outputs", "ambiguities"):
        if not isinstance(out[field], list):
            out[field] = [str(out[field])] if out[field] else []
        out[field] = [str(x) for x in out[field]]

    if out["module"] not in ALLOWED_MODULES:
        out["module"] = "straight_lines"

    out = apply_explicit_parallel_constraints(out)
    return out


def validate_extraction_payload(
    raw_extraction: dict[str, Any] | str,
    ocr_text: str | None = None,
) -> CapybaraProblem:
    """
    Parse (if string), normalize, propagate explicit parallel constraints,
    and validate against CapybaraProblem.
    """
    if isinstance(raw_extraction, str):
        parsed = parse_model_json(raw_extraction)
    elif isinstance(raw_extraction, dict):
        parsed = raw_extraction
    else:
        raise ValueError("Extraction payload must be a JSON object or string.")

    resolved_ocr = (
        ocr_text
        if ocr_text is not None
        else str(parsed.get("raw_text", ""))
    )
    normalized = normalize_extraction_output(parsed, resolved_ocr)

    try:
        return CapybaraProblem.model_validate(normalized)
    except SchemaValidationError as exc:
        raise ValueError(
            f"Extraction schema validation failed: {exc}"
        ) from exc
