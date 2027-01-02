"""
Unit tests for Capybara Python + SymPy solver (python/sympy_solver.py).

Works in TWO modes honestly:
- When SymPy IS installed: executes full symbolic math tests for valid calculations,
  contradictory equations, underdetermined systems, angle conversion, and exceptions.
- When SymPy is NOT installed: verifies that gate rejections, schema checks, and
  unsupported types still work, AND verifies that missing SymPy reports honest
  'runtime_unavailable' rather than silently replacing SymPy with non-SymPy math.
"""

import json
import subprocess
import sys
import unittest
from pathlib import Path

SOLVER_PATH = Path(__file__).resolve().parent / "sympy_solver.py"
sys.path.insert(0, str(SOLVER_PATH.parent))

import sympy_solver  # noqa: E402


def _make_payload(solver_schema, *, ready=True, units=None, ambiguities=None, extraction=None):
    payload = {
        "solver_schema": solver_schema,
        "validation": {
            "ready_for_solver": ready,
            "schema_errors": [] if ready else ["Blocked by validation"],
            "warnings": [],
        },
    }
    if units is not None:
        payload["units"] = units
    if ambiguities is not None:
        payload["ambiguities"] = ambiguities
    if extraction is not None:
        payload["extraction"] = extraction
    return payload


class TestSymPySolverContract(unittest.TestCase):
    def test_gate_rejects_ready_for_solver_false(self):
        out = sympy_solver.solve_payload(_make_payload({"object_type": "LINE"}, ready=False))
        self.assertEqual(out["status"], "rejected")
        self.assertFalse(out["ready_for_geometry"])

    def test_gate_rejects_malformed_payload(self):
        out = sympy_solver.solve_payload(["not-an-object"])
        self.assertEqual(out["status"], "rejected")
        self.assertFalse(out["ready_for_geometry"])

    def test_gate_rejects_unsupported_problem_type(self):
        out = sympy_solver.solve_payload(_make_payload({"object_type": "SOLID"}))
        self.assertEqual(out["status"], "unsupported")
        self.assertEqual(out["problem_type"], "SOLID")
        self.assertFalse(out["ready_for_geometry"])

    def test_gate_rejects_zero_and_negative_lengths(self):
        out_zero = sympy_solver.solve_payload(_make_payload({"object_type": "LINE", "true_length_mm": 0}))
        self.assertEqual(out_zero["status"], "rejected")
        out_neg = sympy_solver.solve_payload(_make_payload({"object_type": "LINE", "true_length_mm": -50}))
        self.assertEqual(out_neg["status"], "rejected")

    def test_gate_rejects_non_finite_numbers(self):
        out = sympy_solver.solve_payload(_make_payload({"object_type": "LINE", "true_length_mm": float("inf")}))
        self.assertEqual(out["status"], "rejected")

    def test_gate_rejects_invalid_units(self):
        out = sympy_solver.solve_payload(
            _make_payload({"object_type": "LINE", "true_length_mm": 80}, units={"length": "cm", "angle": "deg"})
        )
        self.assertEqual(out["status"], "rejected")
        self.assertIn("mm", " ".join(out["errors"]))

    def test_gate_rejects_critical_ambiguity(self):
        out = sympy_solver.solve_payload(
            _make_payload(
                {"object_type": "LINE", "true_length_mm": 80},
                ambiguities=[{"field": "theta", "reason": "Unclear 30 vs 80", "severity": "critical"}],
            )
        )
        self.assertEqual(out["status"], "rejected")

    def test_cli_handles_malformed_json(self):
        proc = subprocess.run(
            [sys.executable, str(SOLVER_PATH)],
            input="{invalid json",
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0)
        data = json.loads(proc.stdout)
        self.assertEqual(data["status"], "rejected")

    def test_honest_runtime_unavailable_when_sympy_missing(self):
        if sympy_solver.SYMPY_AVAILABLE:
            self.skipTest("SymPy is installed in this environment.")
        out = sympy_solver.solve_payload(
            _make_payload(
                {
                    "object_type": "LINE",
                    "true_length_mm": 80,
                    "theta_hp_deg": 30,
                    "phi_vp_deg": 45,
                    "p_above_hp_mm": 15,
                    "p_in_front_of_vp_mm": 10,
                }
            )
        )
        self.assertEqual(out["status"], "runtime_unavailable")
        self.assertFalse(out["ready_for_geometry"])
        self.assertFalse(out["engine"]["sympy_available"])
        self.assertIn("SymPy is not installed", " ".join(out["errors"]))


@unittest.skipUnless(sympy_solver.SYMPY_AVAILABLE, "Requires SymPy package installed")
class TestSymPyMathCalculations(unittest.TestCase):
    def test_valid_tl_and_angles(self):
        out = sympy_solver.solve_payload(
            _make_payload(
                {
                    "object_type": "LINE",
                    "true_length_mm": 80,
                    "theta_hp_deg": 30,
                    "phi_vp_deg": 45,
                    "p_above_hp_mm": 15,
                    "p_in_front_of_vp_mm": 10,
                }
            )
        )
        self.assertEqual(out["status"], "solved")
        self.assertTrue(out["ready_for_geometry"])
        calc = out["calculated_parameters"]
        self.assertAlmostEqual(calc["abs_delta_z_mm"], 40.0, places=3)
        self.assertAlmostEqual(calc["abs_delta_y_mm"], 56.5685, places=3)
        self.assertAlmostEqual(calc["front_view_length_mm"], 56.5685, places=3)
        self.assertAlmostEqual(calc["top_view_length_mm"], 69.282, places=3)
        self.assertAlmostEqual(calc["dep_projector_distance_mm"], 40.0, places=3)

    def test_contradictory_angles_over_90(self):
        out = sympy_solver.solve_payload(
            _make_payload({"object_type": "LINE", "true_length_mm": 80, "theta_hp_deg": 60, "phi_vp_deg": 45})
        )
        self.assertEqual(out["status"], "inconsistent")
        self.assertFalse(out["ready_for_geometry"])

    def test_contradictory_fv_exceeds_tl(self):
        out = sympy_solver.solve_payload(
            _make_payload(
                {
                    "object_type": "LINE",
                    "true_length_mm": 60,
                    "front_view_length_mm": 75,
                    "theta_hp_deg": 30,
                    "phi_vp_deg": 45,
                }
            )
        )
        self.assertEqual(out["status"], "inconsistent")
        self.assertFalse(out["ready_for_geometry"])

    def test_underdetermined_system(self):
        out = sympy_solver.solve_payload(_make_payload({"object_type": "LINE", "true_length_mm": 80}))
        self.assertEqual(out["status"], "underdetermined")
        self.assertFalse(out["ready_for_geometry"])
        self.assertTrue(len(out["unresolved_parameters"]) > 0)

    def test_apparent_lengths_and_dep(self):
        out = sympy_solver.solve_payload(
            _make_payload(
                {
                    "object_type": "LINE",
                    "front_view_length_mm": 56.5685,
                    "top_view_length_mm": 69.282,
                    "dep_projector_distance_mm": 40,
                    "p_above_hp_mm": 15,
                    "p_in_front_of_vp_mm": 10,
                }
            )
        )
        self.assertEqual(out["status"], "solved")
        self.assertAlmostEqual(out["calculated_parameters"]["true_length_mm"], 80.0, places=2)


if __name__ == "__main__":
    unittest.main()
