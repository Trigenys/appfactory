"""Run fixed synthetic exercises and verify fail-closed reporting."""
import json
import unittest
from unittest.mock import patch

import security_exercise


class ExerciseTests(unittest.TestCase):
    def test_real_synthetic_exercise(self):
        result = security_exercise.run_exercises()
        self.assertEqual(result["status"], "SYNTHETIC_PASS", result)
        self.assertEqual(len(result["results"]), 9)
        self.assertTrue(all(value == "pass" for value in result["results"].values()))
        self.assertIs(result["production_qualified"], False)
        self.assertIs(result["live_tests_executed"], False)
        self.assertEqual(result["authorization"], "none")

    def test_failure_or_truthy_value_is_not_pass(self):
        for value in (False, 1, "pass", None):
            with self.subTest(value=value), patch.object(
                security_exercise, "SCENARIOS", (("synthetic", lambda: value),),
            ):
                result = security_exercise.run_exercises()
                self.assertEqual(result["status"], "SYNTHETIC_FAIL")
                self.assertIs(result["production_qualified"], False)

    def test_exception_is_redacted(self):
        def broken():
            raise RuntimeError("secret-never-output")
        with patch.object(security_exercise, "SCENARIOS", (("synthetic", broken),)):
            result = security_exercise.run_exercises()
        self.assertEqual(result["results"], {"synthetic": "error"})
        self.assertNotIn("secret-never-output", json.dumps(result))
        self.assertEqual(result["status"], "SYNTHETIC_FAIL")

    def test_empty_suite_is_not_pass(self):
        with patch.object(security_exercise, "SCENARIOS", ()):
            self.assertEqual(security_exercise.run_exercises()["status"], "SYNTHETIC_FAIL")

    def test_cli_exit_codes(self):
        with patch("builtins.print"):
            self.assertEqual(security_exercise.main(), 0)
            with patch.object(security_exercise, "SCENARIOS", (("synthetic", lambda: False),)):
                self.assertEqual(security_exercise.main(), 2)


if __name__ == "__main__":
    unittest.main()
