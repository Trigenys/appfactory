import copy
import json
from pathlib import Path
import tempfile
import unittest
from security_decoy_plan import validate, read_plan, SCHEMA, ISOLATION, EVIDENCE, REVIEW


class DecoyPlanTests(unittest.TestCase):
    def plan(self):
        return {"schema": SCHEMA, "asset_owner": "Trigenys", "host_id": "disposable-lab-01",
                "purpose": "synthetic_isolated_qualification",
                "upstream": {"source": "https://github.com/thinkst/opencanary",
                             "revision": "a" * 40, "sha256": "b" * 64},
                "service": "http", "listen_address": "127.0.0.1", "listen_port": 18080,
                "isolation": dict.fromkeys(ISOLATION, True),
                "evidence": dict.fromkeys(EVIDENCE, True), "review": dict.fromkeys(REVIEW, True)}

    def check(self, plan):
        return validate(plan, "disposable-lab-01")

    def blocked(self, plan, reason):
        result = self.check(plan)
        self.assertEqual(result["status"], "BLOCKED")
        self.assertIn(reason, result["blockers"])
        self.assertFalse(result["applied"])

    def test_positive_is_review_only(self):
        result = self.check(self.plan())
        self.assertEqual(result["status"], "READY_FOR_HUMAN_REVIEW")
        for key in ("network_verified", "applied", "security_qualified"):
            self.assertFalse(result[key])

    def test_owner_and_host_bound(self):
        for key, value in (("asset_owner", "other"), ("host_id", "prod-vps")):
            p = self.plan()
            p[key] = value
            self.blocked(p, "unapproved_asset")

    def test_external_bind_rejected(self):
        for value in ("0.0.0.0", "::", "192.168.1.1", "localhost", "", None, True):
            p = self.plan()
            p["listen_address"] = value
            self.blocked(p, "non_loopback_binding")

    def test_public_egress_and_privileges_rejected(self):
        for key in ISOLATION:
            for bad in (False, "true", 1, None):
                p = self.plan()
                p["isolation"][key] = bad
                self.blocked(p, "isolation_not_attested")

    def test_no_raw_payload_or_remote_logger(self):
        for key in EVIDENCE:
            p = self.plan()
            p["evidence"][key] = False
            self.blocked(p, "evidence_not_attested")

    def test_unreviewed_changes_blocked(self):
        for key in REVIEW:
            p = self.plan()
            del p["review"][key]
            self.blocked(p, "review_not_attested")

    def test_no_other_services_or_privileged_port(self):
        for service in ("ssh", "ftp", "http_proxy", ["http"], None):
            p = self.plan()
            p["service"] = service
            self.blocked(p, "service_not_allowlisted")
        for port in (80, True, 0, "18080", -1, 65536):
            p = self.plan()
            p["listen_port"] = port
            self.blocked(p, "invalid_unprivileged_port")

    def test_source_and_pin_are_explicit(self):
        for key, value in (("source", "https://other.invalid/"), ("revision", "latest"), ("sha256", "")):
            p = self.plan()
            p["upstream"][key] = value
            self.blocked(p, "unqualified_upstream_pin")

    def test_extra_unknown_fields_and_sensitive_input_not_printed(self):
        p = self.plan()
        p["raw_payload"] = "synthetic-secret"
        result = self.check(p)
        self.assertIn("invalid_plan_fields", result["blockers"])
        self.assertNotIn("synthetic-secret", json.dumps(result))

    def test_input_is_not_mutated(self):
        p = self.plan()
        saved = copy.deepcopy(p)
        self.check(p)
        self.assertEqual(p, saved)

    def test_duplicate_json_keys(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "plan.json"
            path.write_text('{"schema":"first","schema":"second"}')
            with self.assertRaises(ValueError):
                read_plan(path)


if __name__ == "__main__":
    unittest.main()
