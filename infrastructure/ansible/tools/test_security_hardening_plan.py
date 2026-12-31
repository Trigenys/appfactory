import datetime as dt
import tempfile
import unittest
from pathlib import Path
from security_hardening_plan import GATES, SSH_TARGET, read_json, review_plan


class PlanTests(unittest.TestCase):
    def setUp(self):
        self.now = dt.datetime(2026, 12, 27, tzinfo=dt.timezone.utc)
        self.audit = {
            "schema": "trigenys.security.observation.v1",
            "observed_at": self.now.isoformat(),
            "privileged_observation": True,
            "ssh_global_defaults": dict(SSH_TARGET),
            "listeners": {"status": "observed"},
            "clock_synchronized": "yes",
        }
        self.approval = {
            "schema": "trigenys.security.hardening-review.v1",
            "host_id": "test-host",
            "audit_sha256": "a" * 64,
            "approved_for_review": True,
            "evidence": {key: {"confirmed": True, "reference": "reviewed-in-private"}
                         for key in GATES},
        }

    def plan(self):
        return review_plan(self.audit, self.approval, "a" * 64, "test-host", self.now)

    def test_complete_is_review_only(self):
        result = self.plan()
        self.assertEqual(result["status"], "READY_FOR_HUMAN_REVIEW")
        self.assertFalse(result["applied"])
        self.assertFalse(result["evidence_verified"])
        self.assertFalse(result["security_qualified"])

    def test_missing_console_recovery(self):
        del self.approval["evidence"]["provider_console_access"]
        self.assertIn("provider_console_access", self.plan()["blockers"])

    def test_no_string_boolean(self):
        self.approval["evidence"]["independent_nonroot_ssh"]["confirmed"] = "true"
        self.assertIn("independent_nonroot_ssh", self.plan()["blockers"])

    def test_hash_host_binding(self):
        self.approval.update(host_id="other-host", audit_sha256="b" * 64)
        self.assertEqual(self.plan()["blockers"], ["audit_digest_mismatch", "host_mismatch"])

    def test_stale_or_future(self):
        for diff in (-25, 1):
            self.audit["observed_at"] = (self.now + dt.timedelta(hours=diff)).isoformat()
            self.assertIn("stale_or_future_audit", self.plan()["blockers"])

    def test_unknown_unprivileged_not_pass(self):
        self.audit["ssh_global_defaults"]["permitrootlogin"] = "unknown"
        self.audit["privileged_observation"] = False
        self.assertIn("unknown_ssh_permitrootlogin", self.plan()["blockers"])
        self.assertIn("nonprivileged_observation", self.plan()["blockers"])

    def test_review_candidate_without_echoing_input(self):
        self.audit["ssh_global_defaults"]["permitrootlogin"] = "yes"
        self.approval["evidence"]["provider_console_access"]["reference"] = "private-token"
        result = self.plan()
        self.assertEqual(result["ssh_comparison"]["permitrootlogin"], "review_change")
        self.assertNotIn("private-token", str(result))

    def test_duplicate_json_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "input.json"
            path.write_text('{"approved": true, "approved": false}')
            with self.assertRaises(ValueError):
                read_json(path)


if __name__ == "__main__":
    unittest.main()
