import dataclasses
import json
import unittest
from security_detectors import CATEGORIES, classify


class DetectorContractTests(unittest.TestCase):
    def test_all_internal_routes_review_only(self):
        for (source, kind), (severity, category) in CATEGORIES.items():
            with self.subTest(source=source, kind=kind):
                result = classify({"source": source, "kind": kind})
                self.assertEqual(result.state, "mapped")
                self.assertEqual(result.severity, severity)
                self.assertEqual(result.category, category)
                self.assertFalse(result.qualified)
                self.assertEqual(result.action, "review_only")

    def test_cpu_is_not_mining_or_attribution(self):
        result = classify({"source": "netdata", "kind": "cpu_anomaly"})
        self.assertEqual(result.severity, "low")
        self.assertEqual(result.category, "resource_anomaly")

    def test_unknown_rule_or_wrong_source_requires_review(self):
        for event in [{"source": "falco", "kind": "unknown"},
                      {"source": "netdata", "kind": "ssh_brute_force"}]:
            self.assertEqual(classify(event).state, "unmapped")

    def test_malformed_input_does_not_raise(self):
        for event in [None, [], {}, {"source": [], "kind": "x"},
                      {"source": "x", "kind": {}}]:
            self.assertEqual(classify(event).state, "invalid")

    def test_sensitive_raw_data_not_echoed(self):
        result = classify({"source": "falco", "kind": "sensitive_file_change",
                           "command": "secret-do-not-print", "credential": "private-token",
                           "action": "block", "qualified": True})
        data = json.dumps(dataclasses.asdict(result))
        self.assertNotIn("secret-do-not-print", data)
        self.assertNotIn("private-token", data)
        self.assertIn("review_only", data)
        self.assertFalse(result.qualified)


if __name__ == "__main__":
    unittest.main()
