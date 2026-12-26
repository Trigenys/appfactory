import sys
import unittest

from resource_benchmark import compare, fingerprint, fixture, oracle, run_child, run_case


class BenchmarkTest(unittest.TestCase):
    def test_fixture_oracle_and_reproducibility(self):
        data = fixture("greedy", "oracle", 42)
        self.assertEqual(oracle(*data), 27)
        for group, scenario in [("rolling", "spikes"), ("greedy", "fragmented")]:
            rival = {"rolling": "river", "greedy": "ortools"}[group]
            self.assertEqual(fingerprint(fixture(group, scenario, 42)),
                             fingerprint(fixture(rival, scenario, 42)))
            self.assertNotEqual(fingerprint(fixture(group, scenario, 42)),
                                fingerprint(fixture(group, scenario, 87)))

    def test_child_bounds_and_invalid_output(self):
        self.assertEqual(run_child([sys.executable, "-c", "import time; time.sleep(3)"],
                                   timeout=.1)["status"], "timeout")
        self.assertEqual(run_child([sys.executable, "-c", "print('not json')"])["status"],
                         "invalid-output")
        self.assertEqual(run_child([sys.executable, "-c", "raise RuntimeError('x')"])["status"],
                         "worker-failed")

    def test_baselines_and_fallback(self):
        b = run_case("greedy", "oracle", 42)
        self.assertEqual(b["status"], "ok")
        self.assertEqual(b["metrics"]["score"], 18)
        self.assertGreater(b["peak_rss_kib"], 0)
        self.assertEqual(compare(b, {"status": "worker-failed"}, "greedy", "oracle"),
                         ("baseline-fallback", False))
        self.assertEqual(compare(b, b, "greedy", "oracle"),
                         ("invalid-challenger-result", False))
        c = dict(b, metrics=dict(b["metrics"], score=27, solver_status="OPTIMAL"))
        self.assertEqual(compare(b, c, "greedy", "oracle"), ("shadow-comparison", True))
        self.assertEqual(compare(b, dict(c, fixture_sha256="wrong"), "greedy", "oracle"),
                         ("fixture-mismatch", False))
        r = run_case("rolling", "cold-start", 42)
        self.assertEqual(r["status"], "ok")
        self.assertEqual(r["metrics"]["count"], 0)
