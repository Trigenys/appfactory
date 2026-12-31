"""Synthetic test data only; no production host or control-plane changes."""
import copy
import unittest
from unittest.mock import patch
import sys
import types

from security_admission import (
    admit_security, admit_new_workload, BASELINE_CONTROLS, TELEMETRY_CONTROLS,
    BASELINE_MAX_AGE, TELEMETRY_MAX_AGE, SCHEMA,
)


class SecurityAdmissionTest(unittest.TestCase):
    NOW = 1_800_000_000

    def report(self):
        return {
            "schema": SCHEMA,
            "host_id": "trg-hostbrr-01",
            "generation": "inventory-123",
            "baseline": {"observed_at_unix": self.NOW, "checks": dict.fromkeys(BASELINE_CONTROLS, "pass")},
            "telemetry": {"observed_at_unix": self.NOW, "checks": dict.fromkeys(TELEMETRY_CONTROLS, "pass")},
        }

    def check(self, report):
        return admit_security(report, "trg-hostbrr-01", "inventory-123", self.NOW)

    def test_synthetic_all_pass(self):
        self.assertEqual(self.check(self.report()), (True, "eligible"))

    def test_sec01_audit_is_not_qualification(self):
        self.assertEqual(self.check({"schema": "trigenys.security.observation.v1", "verdict": "not_qualified"}), (False, "unqualified-report"))

    def test_required_controls_cannot_be_omitted(self):
        for section, controls in (("baseline", BASELINE_CONTROLS), ("telemetry", TELEMETRY_CONTROLS)):
            for key in controls:
                with self.subTest(section=section, key=key):
                    report = self.report()
                    del report[section]["checks"][key]
                    self.assertEqual(self.check(report), (False, f"{section}-incomplete"))

    def test_every_control_requires_pass(self):
        for section, controls in (("baseline", BASELINE_CONTROLS), ("telemetry", TELEMETRY_CONTROLS)):
            for key in controls:
                for bad in ("unknown", "disabled", "fail", "pending", True, None, 1):
                    with self.subTest(section=section, key=key, bad=bad):
                        report = self.report()
                        report[section]["checks"][key] = bad
                        self.assertEqual(self.check(report), (False, f"{section}-not-qualified:{key}"))

    def test_freshness_limits_and_clock_sanity(self):
        for section, limit in (("baseline", BASELINE_MAX_AGE), ("telemetry", TELEMETRY_MAX_AGE)):
            report = self.report()
            report[section]["observed_at_unix"] = self.NOW - limit
            self.assertEqual(self.check(report), (True, "eligible"))
            report[section]["observed_at_unix"] -= 1
            self.assertEqual(self.check(report), (False, f"{section}-stale"))
            for bad in (self.NOW + 1, -1, float("nan"), float("inf"), True, "1800000000", None, 10**1000):
                report[section]["observed_at_unix"] = bad
                self.assertEqual(self.check(report), (False, f"{section}-invalid-time"))

    def test_binding(self):
        for key, reason in (("host_id", "host-mismatch"), ("generation", "generation-mismatch")):
            report = self.report()
            report[key] = "unrelated"
            self.assertEqual(self.check(report), (False, reason))

    def test_invalid_context(self):
        for host, gen, now in (("", "gen", self.NOW), ("host", "", self.NOW), ("host", "gen", True), ("host", "gen", float("nan"))):
            self.assertEqual(admit_security(self.report(), host, gen, now), (False, "invalid-context"))

    def test_untrusted_or_malformed_report(self):
        for report in (None, 10, [], {}, {"schema": "unknown"}):
            self.assertEqual(self.check(report), (False, "unqualified-report"))
        for section in ("baseline", "telemetry"):
            report = self.report()
            report[section] = []
            self.assertEqual(self.check(report), (False, f"{section}-missing"))
            report = self.report()
            report[section]["checks"]["unexpected"] = "pass"
            self.assertEqual(self.check(report), (False, f"{section}-incomplete"))

    def test_security_denial_cannot_be_overridden_by_finops(self):
        fake = types.ModuleType("resource_admission")
        from unittest.mock import Mock
        fake.admit = Mock(return_value=(True, "eligible"))
        report = self.report()
        report["telemetry"]["checks"]["no_open_critical_incident"] = "fail"
        with patch.dict(sys.modules, {"resource_admission": fake}):
            self.assertEqual(admit_new_workload(report, "trg-hostbrr-01", "inventory-123", self.NOW, {}, {}, 100),
                             (False, "telemetry-not-qualified:no_open_critical_incident"))
            fake.admit.assert_not_called()

    def test_resource_policy_still_applies_after_security(self):
        fake = types.ModuleType("resource_admission")
        from unittest.mock import Mock
        fake.admit = Mock(return_value=(False, "memory-reserve"))
        with patch.dict(sys.modules, {"resource_admission": fake}):
            self.assertEqual(admit_new_workload(self.report(), "trg-hostbrr-01", "inventory-123", self.NOW, {"a": 1}, {"b": 2}, 100),
                             (False, "memory-reserve"))
            fake.admit.assert_called_once_with({"a": 1}, {"b": 2}, 100)

    def test_reports_not_mutated(self):
        report = self.report()
        before = copy.deepcopy(report)
        self.check(report)
        self.assertEqual(report, before)


if __name__ == "__main__":
    unittest.main()
