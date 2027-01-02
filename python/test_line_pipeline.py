"""
Unit tests for Capybara extracted Python straight-line pipeline
(python/line_pipeline/).

Covers:
1. Schema validation and normalization (incl. extra='forbid', confidence bounds,
   bool/non-finite rejection, status & constraint aliases, parse_model_json).
2. Explicit parallel-to-VP / parallel-to-HP constraint propagation.
3. Contradictory constraints and contradictory given solver parameters.
4. Impossible geometry rejection (negative lengths, view > L, angle > 90,
   infeasible cos^2(theta) + cos^2(phi) < 1).
5. Valid straight-line calculations (SL-104, doubly-inclined, view-angle
   extension, zero-length boundary, non-mutation, non-straight_lines,
   underdetermined).
6. Requested drawing tasks vs. numeric outputs and honest classification.
7. Verified SL-153 geometry/projection/trace fixture plus parallel/coincident
   trace statuses and unresolved geometry handling.
8. Offline CLI JSON stdin/stdout contract in both module and script modes.
"""

from __future__ import annotations

import copy
import json
import math
import subprocess
import sys
import unittest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
CLI_PATH = Path(__file__).resolve().parent / "line_pipeline" / "cli.py"
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from python.line_pipeline import (  # noqa: E402
    PYDANTIC_AVAILABLE,
    SCHEMA_BACKEND,
    CapybaraProblem,
    Constraint,
    Parameter,
    SchemaValidationError,
    apply_explicit_parallel_constraints,
    calculate_straight_line_traces,
    classify_capybara_result,
    generate_orthographic_projections,
    normalize_constraint,
    normalize_extraction_output,
    parse_model_json,
    run_straight_line_pipeline,
    run_straight_line_pipeline_v2,
    solve_straight_line,
    straight_line_endpoint_geometry,
    validate_extraction_payload,
)


def _param(
    value,
    *,
    unit: str | None = "mm",
    status: str = "given",
    source_text: str | None = None,
    confidence: float | None = 1.0,
) -> dict:
    return {
        "value": value,
        "unit": unit,
        "status": status,
        "source_text": source_text,
        "confidence": confidence,
    }


def _sl153_raw_extraction() -> dict:
    return {
        "schema_version": "1.0",
        "module": "straight_lines",
        "raw_text": (
            "A line AB 50 mm long is inclined at 40° to the HP and parallel "
            "to the VP. End A is 30 mm above HP and 25 mm in front of VP. "
            "Draw its projections and find its traces."
        ),
        "object_type": "line",
        "parameters": {
            "true_length": _param(50, unit="mm", source_text="50 mm long"),
            "inclination_hp": _param(40, unit="°", source_text="40° to the HP"),
            "point_A_height": _param(
                30, unit="mm", source_text="30 mm above HP"
            ),
            "point_A_distance_from_vp": _param(
                25, unit="mm", source_text="25 mm in front of VP"
            ),
        },
        "constraints": [
            {
                "description": "Line AB is parallel to VP",
                "kind": "parallel",
            }
        ],
        "requested_outputs": [
            "draw its projections",
            "traces",
            "front_view_length",
            "top_view_length",
        ],
        "ambiguities": [],
        "calculation_status": "not_started",
    }


class TestSchemaAndNormalization(unittest.TestCase):
    def test_schema_backend_reported_honestly(self):
        self.assertIn(SCHEMA_BACKEND, ("pydantic", "stdlib_compat"))
        self.assertEqual(PYDANTIC_AVAILABLE, SCHEMA_BACKEND == "pydantic")

    def test_extra_forbid_on_models(self):
        with self.assertRaises(SchemaValidationError):
            Parameter(value=50, status="given", unexpected_field="x")
        with self.assertRaises(SchemaValidationError):
            Constraint(description="Parallel to VP", extra_flag=True)
        with self.assertRaises(SchemaValidationError):
            CapybaraProblem(raw_text="line AB", bogus=123)

    def test_confidence_bounds_and_invalid_types(self):
        p_ok = Parameter(value=50, status="given", confidence=0.0)
        self.assertEqual(p_ok.confidence, 0.0)
        p_ok2 = Parameter(value=50, status="given", confidence=1.0)
        self.assertEqual(p_ok2.confidence, 1.0)
        p_int_conf = Parameter(value=50, status="given", confidence=1)
        self.assertEqual(p_int_conf.confidence, 1.0)
        p_float_val = Parameter(value=50.5, status="given", confidence=0.75)
        self.assertEqual(p_float_val.value, 50.5)
        self.assertEqual(p_float_val.confidence, 0.75)
        p_str_val = Parameter(value="parallel", status="given", confidence=None)
        self.assertEqual(p_str_val.value, "parallel")
        self.assertIsNone(p_str_val.confidence)

        for bad_conf in (
            -0.01,
            1.01,
            float("nan"),
            float("inf"),
            float("-inf"),
            True,
            False,
            "0.5",
            "abc",
        ):
            with self.subTest(confidence=bad_conf):
                with self.assertRaises(SchemaValidationError):
                    Parameter(value=50, status="given", confidence=bad_conf)

        for bad_value in (
            True,
            False,
            float("nan"),
            float("inf"),
            float("-inf"),
        ):
            with self.subTest(value=bad_value):
                with self.assertRaises(SchemaValidationError):
                    Parameter(value=bad_value, status="given")

    def test_validate_extraction_payload_raises_value_error_on_bad_schema(self):
        with self.assertRaises(ValueError) as ctx:
            validate_extraction_payload(
                {"module": "straight_lines", "raw_text": "line", "unexpected": 1}
            )
        self.assertIn("Extraction schema validation failed:", str(ctx.exception))
        self.assertIn("unexpected", str(ctx.exception))
        self.assertIsInstance(ctx.exception.__cause__, SchemaValidationError)

    def test_pydantic_and_stdlib_compat_parity(self):
        script = r"""
import json, sys
sys.path.insert(0, ".")
if sys.argv[1] == "compat":
    sys.modules["pydantic"] = None
from python.line_pipeline.schemas import Parameter, SCHEMA_BACKEND, SchemaValidationError
cases = [
    ("valid_int", {"value": 50, "status": "given", "confidence": 1}, True),
    ("valid_float", {"value": 12.5, "status": "given", "confidence": 0.5}, True),
    ("valid_none", {"value": None, "status": "unknown", "confidence": None}, True),
    ("valid_str_val", {"value": "parallel", "status": "given", "confidence": 0}, True),
    ("bool_val_true", {"value": True, "status": "given"}, False),
    ("bool_val_false", {"value": False, "status": "given"}, False),
    ("bool_conf_true", {"value": 50, "status": "given", "confidence": True}, False),
    ("bool_conf_false", {"value": 50, "status": "given", "confidence": False}, False),
    ("str_conf_num", {"value": 50, "status": "given", "confidence": "0.5"}, False),
    ("str_conf_bad", {"value": 50, "status": "given", "confidence": "high"}, False),
    ("nan_val", {"value": float("nan"), "status": "given"}, False),
    ("inf_val", {"value": float("inf"), "status": "given"}, False),
    ("ninf_val", {"value": float("-inf"), "status": "given"}, False),
    ("nan_conf", {"value": 50, "status": "given", "confidence": float("nan")}, False),
    ("inf_conf", {"value": 50, "status": "given", "confidence": float("inf")}, False),
    ("ninf_conf", {"value": 50, "status": "given", "confidence": float("-inf")}, False),
    ("conf_gt_1", {"value": 50, "status": "given", "confidence": 1.1}, False),
    ("conf_lt_0", {"value": 50, "status": "given", "confidence": -0.1}, False),
    ("extra_key", {"value": 50, "status": "given", "extra": 1}, False),
]
results = {}
for name, kwargs, _ in cases:
    try:
        Parameter(**kwargs)
        results[name] = True
    except SchemaValidationError:
        results[name] = False
print(json.dumps({"backend": SCHEMA_BACKEND, "expected": {n: e for n, _, e in cases}, "results": results}))
"""
        outputs = {}
        for mode in ("default", "compat"):
            proc = subprocess.run(
                [sys.executable, "-c", script, mode],
                capture_output=True,
                text=True,
                cwd=str(ROOT_DIR),
                check=True,
            )
            data = json.loads(proc.stdout)
            self.assertEqual(data["results"], data["expected"], msg=f"mode={mode}")
            outputs[mode] = data
        self.assertEqual(outputs["compat"]["backend"], "stdlib_compat")
        if PYDANTIC_AVAILABLE:
            self.assertEqual(outputs["default"]["backend"], "pydantic")
            self.assertEqual(
                outputs["default"]["results"], outputs["compat"]["results"]
            )

    def test_parse_model_json_variants(self):
        self.assertEqual(parse_model_json('{"a": 1}'), {"a": 1})
        self.assertEqual(
            parse_model_json('```json\n{"module": "straight_lines"}\n```'),
            {"module": "straight_lines"},
        )
        self.assertEqual(
            parse_model_json('Here is the output: {"x": "{not-a-brace}", "y": 2} done.'),
            {"x": "{not-a-brace}", "y": 2},
        )
        for bad in ("", "no json here", "[1, 2, 3]", '{"unterminated": 1'):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    parse_model_json(bad)

    def test_normalize_constraint_aliases(self):
        self.assertEqual(
            normalize_constraint("Line is parallel to HP"),
            {"description": "Line is parallel to HP", "kind": "other"},
        )
        self.assertEqual(
            normalize_constraint(
                {"kind": "parallel_to", "description": "parallel to VP"}
            ),
            {"description": "parallel to VP", "kind": "parallel"},
        )
        self.assertEqual(
            normalize_constraint(
                {"type": "point_location", "entity": "A", "location": "HP"}
            ),
            {"description": "A is at HP.", "kind": "incidence"},
        )
        self.assertEqual(
            normalize_constraint({"kind": "unknown_kind", "source_text": "foo"}),
            {"description": "foo", "kind": "other"},
        )

    def test_normalize_extraction_output_aliases_and_fallback(self):
        normalized = normalize_extraction_output(
            {
                "module": "unsupported_legacy",
                "parameters": {
                    "true_length": 50,
                    "front_view_length": {"value": 40, "status": "computed"},
                    "top_view_length": {"value": None, "status": "not_given"},
                    "inclination_hp": {"value": None, "status": "missing"},
                    "weird_status": {"value": 1, "status": "mystery"},
                },
                "constraints": [{"kind": "equals", "description": "A on HP"}],
                "requested_outputs": "front view length",
            },
            "OCR text",
        )
        self.assertEqual(normalized["module"], "straight_lines")
        self.assertEqual(normalized["raw_text"], "OCR text")
        self.assertEqual(
            normalized["parameters"]["front_view_length"]["status"],
            "calculated",
        )
        self.assertEqual(
            normalized["parameters"]["top_view_length"]["status"], "unknown"
        )
        self.assertEqual(
            normalized["parameters"]["inclination_hp"]["status"], "unknown"
        )
        self.assertEqual(
            normalized["parameters"]["weird_status"]["status"], "unknown"
        )
        self.assertEqual(normalized["constraints"][0]["kind"], "equality")
        self.assertEqual(
            normalized["requested_outputs"], ["front view length"]
        )

    def test_validate_extraction_payload_accepts_fenced_json_string(self):
        fenced = "```json\n" + json.dumps(_sl153_raw_extraction()) + "\n```"
        problem = validate_extraction_payload(fenced)
        self.assertIsInstance(problem, CapybaraProblem)
        self.assertEqual(problem.parameters["inclination_vp"].value, 0.0)
        self.assertEqual(problem.parameters["inclination_vp"].status, "derived")


class TestParallelConstraintsAndContradictions(unittest.TestCase):
    def test_explicit_parallel_to_vp_derives_zero(self):
        raw = {
            "module": "straight_lines",
            "raw_text": "line parallel to VP",
            "parameters": {"true_length": _param(50)},
            "constraints": [
                {"description": "Line is parallel to VP", "kind": "parallel"}
            ],
            "ambiguities": [],
        }
        out = apply_explicit_parallel_constraints(raw)
        vp = out["parameters"]["inclination_vp"]
        self.assertEqual(vp["value"], 0.0)
        self.assertEqual(vp["status"], "derived")
        self.assertEqual(out["ambiguities"], [])

    def test_explicit_parallel_to_hp_derives_zero(self):
        raw = {
            "module": "straight_lines",
            "raw_text": "line parallel with HP",
            "parameters": {"true_length": _param(60)},
            "constraints": [
                {"description": "Line is parallel with HP", "kind": "parallel"}
            ],
            "ambiguities": [],
        }
        out = apply_explicit_parallel_constraints(raw)
        hp = out["parameters"]["inclination_hp"]
        self.assertEqual(hp["value"], 0.0)
        self.assertEqual(hp["status"], "derived")

    def test_consistent_given_zero_is_preserved(self):
        raw = {
            "module": "straight_lines",
            "raw_text": "inclined at 0 deg to VP and parallel to VP",
            "parameters": {
                "inclination_vp": _param(0.0, unit="°", status="given")
            },
            "constraints": [
                {"description": "parallel to VP", "kind": "parallel"}
            ],
            "ambiguities": [],
        }
        out = apply_explicit_parallel_constraints(raw)
        self.assertEqual(out["parameters"]["inclination_vp"]["value"], 0.0)
        self.assertEqual(out["parameters"]["inclination_vp"]["status"], "given")
        self.assertEqual(out["ambiguities"], [])

    def test_non_straight_lines_module_ignored(self):
        raw = {
            "module": "planes",
            "raw_text": "plane parallel to VP",
            "parameters": {},
            "constraints": [
                {"description": "parallel to VP", "kind": "parallel"}
            ],
            "ambiguities": [],
        }
        out = apply_explicit_parallel_constraints(raw)
        self.assertNotIn("inclination_vp", out["parameters"])

    def test_contradictory_parallel_constraint_flagged_ambiguous(self):
        raw = {
            "module": "straight_lines",
            "raw_text": "line parallel to VP, inclined 20° to VP",
            "parameters": {
                "inclination_vp": _param(20.0, unit="°", status="given")
            },
            "constraints": [
                {"description": "line is parallel to VP", "kind": "parallel"}
            ],
            "ambiguities": [],
        }
        out = apply_explicit_parallel_constraints(raw)
        vp = out["parameters"]["inclination_vp"]
        self.assertIsNone(vp["value"])
        self.assertEqual(vp["status"], "ambiguous")
        self.assertEqual(len(out["ambiguities"]), 1)
        self.assertIn("inclination_vp=0°", out["ambiguities"][0])

    def test_contradictory_given_projection_and_angle_fails(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=100, phi=45, FV=90",
                "parameters": {
                    "true_length": _param(100),
                    "inclination_vp": _param(45, unit="°"),
                    "front_view_length": _param(90),
                },
            }
        )
        res = solve_straight_line(problem)
        self.assertEqual(res["status"], "failed")
        self.assertEqual(res["parameters"]["front_view_length"]["value"], 90.0)
        self.assertTrue(any("front_view_length" in e for e in res["errors"]))


class TestImpossibleAndValidSolver(unittest.TestCase):
    def test_rejects_negative_true_length(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=-50",
                "parameters": {"true_length": _param(-50)},
            }
        )
        res = solve_straight_line(problem)
        self.assertEqual(res["status"], "blocked")
        self.assertEqual(res["calculation_log"], [])
        self.assertIsInstance(res["parameters"]["true_length"], dict)

    def test_rejects_front_view_exceeding_true_length(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=50, FV=65",
                "parameters": {
                    "true_length": _param(50),
                    "front_view_length": _param(65),
                },
            }
        )
        res = solve_straight_line(problem)
        self.assertEqual(res["status"], "blocked")
        self.assertEqual(res["calculation_log"], [])
        self.assertIsInstance(res["parameters"]["front_view_length"], dict)
        self.assertTrue(any("front-view length" in e.lower() for e in res["errors"]))

    def test_rejects_top_view_exceeding_true_length(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=50, TV=55",
                "parameters": {
                    "true_length": _param(50),
                    "top_view_length": _param(55),
                },
            }
        )
        res = solve_straight_line(problem)
        self.assertEqual(res["status"], "blocked")
        self.assertEqual(res["calculation_log"], [])
        self.assertIsInstance(res["parameters"]["top_view_length"], dict)

    def test_rejects_angle_over_90(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=80, theta=110",
                "parameters": {
                    "true_length": _param(80),
                    "inclination_hp": _param(110, unit="°"),
                },
            }
        )
        res = solve_straight_line(problem)
        self.assertEqual(res["status"], "failed")
        self.assertTrue(any("inclination_hp" in e for e in res["errors"]))

    def test_rejects_infeasible_inclinations(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=100, theta=60, phi=45",
                "parameters": {
                    "true_length": _param(100),
                    "inclination_hp": _param(60, unit="°"),
                    "inclination_vp": _param(45, unit="°"),
                },
            }
        )
        res = solve_straight_line(problem)
        self.assertEqual(res["status"], "failed")
        self.assertTrue(any("infeasible" in e.lower() for e in res["errors"]))

    def test_sl104_valid_calculation(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "SL-104: L=80, TV=55, FV=70",
                "parameters": {
                    "true_length": _param(80),
                    "top_view_length": _param(55),
                    "front_view_length": _param(70),
                },
            }
        )
        before = copy.deepcopy(problem.model_dump())
        res = solve_straight_line(problem)
        self.assertEqual(problem.model_dump(), before)
        self.assertIn(res["status"], ("partial", "completed"))
        p = res["parameters"]
        self.assertAlmostEqual(p["vertical_component"]["value"], math.sqrt(80**2 - 55**2), places=3)
        self.assertAlmostEqual(p["depth_difference"]["value"], math.sqrt(80**2 - 70**2), places=3)
        self.assertAlmostEqual(
            p["inclination_hp"]["value"],
            math.degrees(math.asin(math.sqrt(80**2 - 55**2) / 80)),
            places=3,
        )
        self.assertAlmostEqual(
            p["inclination_vp"]["value"],
            math.degrees(math.asin(math.sqrt(80**2 - 70**2) / 80)),
            places=3,
        )

    def test_doubly_inclined_solver_and_geometry_preserve_true_length(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=100, theta=30, phi=45, A=(0, 10, 15)",
                "parameters": {
                    "true_length": _param(100),
                    "inclination_hp": _param(30, unit="°"),
                    "inclination_vp": _param(45, unit="°"),
                    "point_A_height": _param(15),
                    "point_A_distance_from_vp": _param(10),
                },
            }
        )
        res = solve_straight_line(problem)
        self.assertEqual(res["errors"], [])
        self.assertAlmostEqual(res["parameters"]["front_view_length"]["value"], 100 * math.cos(math.radians(45)), places=4)
        self.assertAlmostEqual(res["parameters"]["top_view_length"]["value"], 100 * math.cos(math.radians(30)), places=4)

        geom = straight_line_endpoint_geometry(problem, solver_result=res)
        a = geom["point_A"]
        b = geom["point_B"]
        euclid = math.sqrt((b["x"] - a["x"]) ** 2 + (b["y"] - a["y"]) ** 2 + (b["z"] - a["z"]) ** 2)
        self.assertAlmostEqual(euclid, 100.0, places=6)
        self.assertAlmostEqual(geom["displacements"]["dx"], 50.0, places=6)

    def test_view_angle_extension_cell31(self):
        # Given FV=50, alpha=36.8698976, beta=30
        alpha = math.degrees(math.atan2(30, 40))
        beta = 30.0
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "FV=50, alpha=36.87, beta=30",
                "parameters": {
                    "front_view_length": _param(50),
                    "front_view_angle": _param(alpha, unit="°"),
                    "top_view_angle": _param(beta, unit="°"),
                },
            }
        )
        res = solve_straight_line(problem)
        self.assertEqual(res["errors"], [])
        self.assertEqual(res["status"], "completed")
        self.assertAlmostEqual(res["parameters"]["horizontal_component"]["value"], 40.0, places=4)
        self.assertAlmostEqual(res["parameters"]["vertical_component"]["value"], 30.0, places=4)
        self.assertAlmostEqual(
            res["parameters"]["depth_difference"]["value"],
            40.0 * math.tan(math.radians(30)),
            places=4,
        )

    def test_zero_length_boundary_solver_vs_geometry(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=0, theta=0, phi=0, A=(0, 10, 20)",
                "parameters": {
                    "true_length": _param(0),
                    "inclination_hp": _param(0, unit="°"),
                    "inclination_vp": _param(0, unit="°"),
                    "point_A_height": _param(20),
                    "point_A_distance_from_vp": _param(10),
                },
            }
        )
        res = solve_straight_line(problem)
        self.assertNotEqual(res["status"], "failed")
        with self.assertRaises(ValueError):
            straight_line_endpoint_geometry(problem, solver_result=res)

    def test_non_straight_lines_and_underdetermined(self):
        solids = validate_extraction_payload(
            {"module": "solids", "raw_text": "A hexagonal prism"}
        )
        self.assertEqual(solve_straight_line(solids)["status"], "not_supported")

        sparse = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "A line AB 80 mm long",
                "parameters": {"true_length": _param(80)},
            }
        )
        self.assertEqual(solve_straight_line(sparse)["status"], "underdetermined")


class TestRequestedOutputsAndClassification(unittest.TestCase):
    def test_drawing_tasks_separated_from_numeric_outputs(self):
        raw = _sl153_raw_extraction()
        raw["requested_outputs"] = [
            "projections",
            "traces",
            "projections of line AB",
            "  DRAW THE PROJECTIONS OF LINE AB  ",
            "Make its traces",
            "inclination to HP",
            "inclination to VP",
            "front view length",
            "top view length",
        ]
        problem = validate_extraction_payload(raw)
        v2 = run_straight_line_pipeline_v2(problem)

        self.assertEqual(
            v2["drawing_tasks"],
            [
                "projections",
                "traces",
                "projections of line AB",
                "  DRAW THE PROJECTIONS OF LINE AB  ",
                "Make its traces",
            ],
        )
        self.assertEqual(v2["unmapped_requested_outputs"], [])
        self.assertEqual(v2["unresolved_requested_outputs"], [])
        self.assertAlmostEqual(v2["results"]["front_view_length"]["value"], 50.0, places=5)
        self.assertAlmostEqual(v2["results"]["top_view_length"]["value"], 38.302222, places=5)
        self.assertAlmostEqual(v2["results"]["inclination_hp"]["value"], 40.0, places=5)
        self.assertAlmostEqual(v2["results"]["inclination_vp"]["value"], 0.0, places=5)

        cls = classify_capybara_result(v2)
        self.assertNotEqual(cls["status"], "PIPELINE_COMPLETED")
        self.assertEqual(cls["drawing_stage"], "PENDING")

    def test_natural_language_inclination_alias(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "SL-104: L=80, TV=55, FV=70",
                "parameters": {
                    "true_length": _param(80),
                    "top_view_length": _param(55),
                    "front_view_length": _param(70),
                },
                "requested_outputs": [
                    "Find the inclination of the line with HP and VP"
                ],
            }
        )
        v2 = run_straight_line_pipeline_v2(problem)
        self.assertIn("inclination_hp", v2["results"])
        self.assertIn("inclination_vp", v2["results"])
        self.assertEqual(v2["unmapped_requested_outputs"], [])
        self.assertEqual(v2["unresolved_requested_outputs"], [])

    def test_unmapped_requested_output_blocks_completion_claim(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=50, theta=40, parallel to VP",
                "parameters": {
                    "true_length": _param(50),
                    "inclination_hp": _param(40, unit="°"),
                },
                "constraints": [
                    {"description": "parallel to VP", "kind": "parallel"}
                ],
                "requested_outputs": ["locus of point B"],
            }
        )
        v2 = run_straight_line_pipeline_v2(problem)
        self.assertEqual(v2["unmapped_requested_outputs"], ["locus of point B"])
        self.assertEqual(v2["status"], "incomplete")
        cls = classify_capybara_result(v2)
        self.assertEqual(cls["status"], "INCOMPLETE_OUTPUT_MAPPING")
        self.assertEqual(cls["output_mapping_stage"], "FAIL")

    def test_base_pipeline_wrapper_lowercased_alias(self):
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "L=50, theta=40, parallel to VP",
                "parameters": {
                    "true_length": _param(50),
                    "inclination_hp": _param(40, unit="°"),
                },
                "constraints": [
                    {"description": "parallel to VP", "kind": "parallel"}
                ],
                "requested_outputs": ["inclination to HP", "inclination to VP"],
            }
        )
        base = run_straight_line_pipeline(problem)
        self.assertEqual(base["unmapped_requested_outputs"], [])
        self.assertEqual(base["results"]["inclination_hp"]["value"], 40.0)
        self.assertEqual(base["results"]["inclination_vp"]["value"], 0.0)

    def test_classifier_completed_only_when_explicitly_clean(self):
        completed = classify_capybara_result(
            {
                "status": "completed",
                "errors": [],
                "unresolved_requested_outputs": [],
                "unmapped_requested_outputs": [],
                "drawing_tasks": [],
            }
        )
        self.assertEqual(completed["status"], "PIPELINE_COMPLETED")

        blocked = classify_capybara_result({"status": "blocked", "errors": ["bad"]})
        self.assertEqual(blocked["status"], "FAILED_OR_BLOCKED")


class TestSL153GeometryAndTraces(unittest.TestCase):
    def test_sl153_exact_geometry_projections_and_traces(self):
        problem = validate_extraction_payload(_sl153_raw_extraction())
        solver_res = solve_straight_line(problem)
        self.assertEqual(solver_res["errors"], [])

        geom = straight_line_endpoint_geometry(problem, solver_result=solver_res)
        self.assertEqual(geom["point_A"], {"x": 0.0, "y": 25.0, "z": 30.0})
        self.assertAlmostEqual(geom["point_B"]["x"], 38.302222155948904, places=6)
        self.assertAlmostEqual(geom["point_B"]["y"], 25.0, places=6)
        self.assertAlmostEqual(geom["point_B"]["z"], 62.13938048432696, places=6)
        self.assertGreaterEqual(geom["point_B"]["x"], 0.0)
        self.assertAlmostEqual(geom["displacements"]["dx"], 38.302222155948904, places=6)
        self.assertAlmostEqual(geom["displacements"]["dy"], 0.0, places=6)
        self.assertAlmostEqual(geom["displacements"]["dz"], 32.13938048432696, places=6)

        proj = generate_orthographic_projections(geom)
        self.assertAlmostEqual(proj["front_view_length_mm"], 50.0, places=6)
        self.assertAlmostEqual(proj["top_view_length_mm"], 38.302222155948904, places=6)

        traces = calculate_straight_line_traces(geom)
        ht = traces["horizontal_trace"]
        vt = traces["vertical_trace"]
        self.assertEqual(ht["status"], "finite")
        self.assertAlmostEqual(ht["point"]["x"], -35.752607777826306, places=5)
        self.assertAlmostEqual(ht["point"]["y"], 25.0, places=6)
        self.assertAlmostEqual(ht["point"]["z"], 0.0, places=6)

        self.assertEqual(vt["status"], "parallel_to_vp_no_finite_trace")
        self.assertIsNone(vt["point"])

    def test_parallel_and_coincident_trace_statuses(self):
        parallel_hp = {
            "point_A": {"x": 0.0, "y": 15.0, "z": 20.0},
            "point_B": {"x": 40.0, "y": 35.0, "z": 20.0},
        }
        t1 = calculate_straight_line_traces(parallel_hp)
        self.assertEqual(
            t1["horizontal_trace"]["status"], "parallel_to_hp_no_finite_trace"
        )
        self.assertIsNone(t1["horizontal_trace"]["point"])
        self.assertEqual(t1["vertical_trace"]["status"], "finite")
        self.assertAlmostEqual(t1["vertical_trace"]["point"]["y"], 0.0, places=6)

        coincident = {
            "point_A": {"x": 0.0, "y": 0.0, "z": 0.0},
            "point_B": {"x": 50.0, "y": 0.0, "z": 0.0},
        }
        t2 = calculate_straight_line_traces(coincident)
        self.assertEqual(t2["horizontal_trace"]["status"], "coincident_with_hp")
        self.assertIsNone(t2["horizontal_trace"]["point"])
        self.assertEqual(t2["vertical_trace"]["status"], "coincident_with_vp")
        self.assertIsNone(t2["vertical_trace"]["point"])

    def test_unresolved_geometry_without_angles(self):
        # SL-119 style: endpoint heights/depths without inclinations
        problem = validate_extraction_payload(
            {
                "module": "straight_lines",
                "raw_text": "Line AB 80 mm long, A 15 above HP, B 45 above HP",
                "parameters": {
                    "true_length": _param(80),
                    "point_A_height": _param(15),
                    "point_B_height": _param(45),
                },
            }
        )
        with self.assertRaises(ValueError):
            straight_line_endpoint_geometry(problem)


class TestCLIOfflineContract(unittest.TestCase):
    def _run_cli(self, stdin_text: str, *, as_module: bool = False) -> subprocess.CompletedProcess:
        cmd = (
            [sys.executable, "-m", "python.line_pipeline.cli"]
            if as_module
            else [sys.executable, str(CLI_PATH)]
        )
        return subprocess.run(
            cmd,
            input=stdin_text,
            capture_output=True,
            text=True,
            cwd=str(ROOT_DIR),
            check=False,
        )

    def test_cli_sl153_script_and_module_modes(self):
        raw = _sl153_raw_extraction()
        for as_module in (False, True):
            with self.subTest(as_module=as_module):
                proc = self._run_cli(json.dumps(raw), as_module=as_module)
                self.assertEqual(proc.returncode, 0)
                data = json.loads(proc.stdout)
                self.assertTrue(data["ok"])
                self.assertEqual(data["geometry_status"], "generated")
                self.assertAlmostEqual(
                    data["geometry"]["point_B"]["x"], 38.302222155948904, places=6
                )
                self.assertEqual(
                    data["traces"]["vertical_trace"]["status"],
                    "parallel_to_vp_no_finite_trace",
                )
                self.assertIsNone(data["traces"]["vertical_trace"]["point"])
                if not PYDANTIC_AVAILABLE:
                    self.assertIn("stdlib_compat", proc.stderr)

    def test_cli_envelope_format(self):
        envelope = {
            "extraction": _sl153_raw_extraction(),
            "ocr_text": "Override OCR text",
        }
        proc = self._run_cli(json.dumps(envelope))
        self.assertEqual(proc.returncode, 0)
        data = json.loads(proc.stdout)
        self.assertTrue(data["ok"])
        self.assertEqual(data["geometry_status"], "generated")

    def test_cli_empty_and_malformed_and_invalid_schema(self):
        p_empty = self._run_cli("   ")
        self.assertEqual(p_empty.returncode, 0)
        self.assertEqual(json.loads(p_empty.stdout)["status"], "rejected")
        self.assertIn("empty stdin", p_empty.stderr.lower())

        p_bad_json = self._run_cli("{not-json")
        self.assertEqual(p_bad_json.returncode, 0)
        self.assertEqual(json.loads(p_bad_json.stdout)["status"], "rejected")
        self.assertIn("malformed json", p_bad_json.stderr.lower())

        p_bad_schema = self._run_cli(
            json.dumps({"module": "straight_lines", "unexpected": 1})
        )
        self.assertEqual(p_bad_schema.returncode, 0)
        self.assertNotIn("Traceback", p_bad_schema.stdout)
        d_schema = json.loads(p_bad_schema.stdout)
        self.assertFalse(d_schema["ok"])
        self.assertEqual(d_schema["status"], "rejected")
        self.assertTrue(
            any("unexpected" in err for err in d_schema["errors"])
        )
        self.assertTrue(
            any("Extraction schema validation failed" in err for err in d_schema["errors"])
        )

    def test_cli_skips_geometry_on_ambiguity(self):
        ambiguous = _sl153_raw_extraction()
        ambiguous["parameters"]["inclination_vp"] = _param(20.0, unit="°")
        proc = self._run_cli(json.dumps(ambiguous))
        self.assertEqual(proc.returncode, 0)
        data = json.loads(proc.stdout)
        self.assertEqual(data["geometry_status"], "blocked_by_ambiguity")
        self.assertIsNone(data["geometry"])
        self.assertTrue(len(data["problem"]["ambiguities"]) >= 1)

    def test_cli_non_straight_lines_blocked_by_solver(self):
        proc = self._run_cli(
            json.dumps({"module": "planes", "raw_text": "A pentagonal plane"})
        )
        self.assertEqual(proc.returncode, 0)
        data = json.loads(proc.stdout)
        self.assertEqual(data["geometry_status"], "blocked_by_solver")
        self.assertIsNone(data["geometry"])


if __name__ == "__main__":
    unittest.main()
