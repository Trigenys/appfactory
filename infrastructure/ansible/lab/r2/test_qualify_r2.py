"""All tests fake the R2 client; no network or credentials."""
from datetime import datetime, timedelta, timezone
import copy
import io
import unittest

from qualify_r2 import Blocked, Failed, preflight, qualify


class FakeError(Exception):
    def __init__(self, code, status):
        self.response = {"Error": {"Code": code}, "ResponseMetadata": {"HTTPStatusCode": status}}


class FakeR2:
    def __init__(self, overwrite="locked", delete="locked"):
        self.overwrite, self.delete = overwrite, delete
        self.calls = []
        self.body = None

    def put_object(self, **kw):
        self.calls.append(("put", kw))
        if self.body is None:
            assert kw["IfNoneMatch"] == "*"
            self.body = kw["Body"]
            return
        if self.overwrite == "locked":
            raise FakeError("ObjectLockedByBucketPolicy", 409)
        if self.overwrite == "forbidden":
            raise FakeError("AccessDenied", 403)
        if self.overwrite == "wrong_status":
            raise FakeError("ObjectLockedByBucketPolicy", 403)
        self.body = kw["Body"]

    def get_object(self, **kw):
        self.calls.append(("get", kw))
        return {"Body": io.BytesIO(self.body), "ContentLength": len(self.body)}

    def delete_object(self, **kw):
        self.calls.append(("delete", kw))
        if self.delete == "locked":
            raise FakeError("ObjectLockedByBucketPolicy", 409)
        self.body = None


class Qualification(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.scope = {
            "schema": "trigenys.secops.r2-lab.v1",
            "account_id": "a" * 32, "bucket": "trigenys-secops-r2-lab-" + "b" * 12,
            "prefix": "secops-lab/" + "c" * 32 + "/",
            "disposable_test_bucket": True, "scoped_object_rw_credentials": True,
            "approved_by": "lab owner", "change_reference": "synthetic fixture",
            "retention_seconds": 900, "approved_until": (self.now + timedelta(minutes=10)).isoformat(),
        }
        self.evidence = {
            "account_id": self.scope["account_id"], "bucket": self.scope["bucket"],
            "observed_at": self.now.isoformat(),
            "response": {"success": True, "errors": [], "result": {"rules": [{
                "id": "lab-only", "enabled": True, "prefix": self.scope["prefix"],
                "condition": {"type": "Age", "maxAgeSeconds": 900}}]}},
        }

    def run_lab(self, client, report=None):
        return qualify(client, self.scope, self.evidence, now=self.now, nonce="d"*32, report=report)

    def test_pass_exact_denials_and_integrity(self):
        client = FakeR2()
        report = {}
        result = self.run_lab(client, report)
        self.assertEqual(result["read_integrity"], "verified")
        self.assertEqual(result["cleanup"], "not_performed")
        self.assertEqual([x[0] for x in client.calls], ["put", "get", "put", "get", "delete", "get"])
        self.assertTrue(all(x[1]["Bucket"] == self.scope["bucket"] and x[1]["Key"] == report["key"] for x in client.calls))
        self.assertFalse(report["production_qualified"])

    def test_wrong_bucket_preflight_stops_before_client(self):
        self.scope["bucket"] = "production"
        client = FakeR2()
        with self.assertRaises(Blocked):
            self.run_lab(client)
        self.assertFalse(client.calls)

    def test_scope_wrong_evidence(self):
        self.evidence["account_id"] = "f"*32
        with self.assertRaises(Blocked):
            self.run_lab(FakeR2())

    def test_scope_stale_evidence(self):
        self.evidence["observed_at"] = (self.now - timedelta(minutes=6)).isoformat()
        with self.assertRaises(Blocked):
            self.run_lab(FakeR2())

    def test_scope_expired(self):
        self.scope["approved_until"] = self.now.isoformat()
        with self.assertRaises(Blocked):
            self.run_lab(FakeR2())

    def test_indefinite_lock_refused(self):
        self.evidence["response"]["result"]["rules"][0]["condition"] = {"type": "Indefinite"}
        with self.assertRaises(Blocked):
            self.run_lab(FakeR2())

    def test_extra_rules_refused(self):
        rules = self.evidence["response"]["result"]["rules"]
        rules.append(copy.deepcopy(rules[0]))
        with self.assertRaises(Blocked):
            self.run_lab(FakeR2())

    def test_overwrite_granted_stops_before_delete(self):
        client = FakeR2(overwrite="allowed")
        with self.assertRaises(Failed):
            self.run_lab(client)
        self.assertNotIn("delete", [x[0] for x in client.calls])

    def test_wrong_denial_is_not_lock_proof(self):
        for mode in ("forbidden", "wrong_status"):
            client = FakeR2(overwrite=mode)
            with self.subTest(mode=mode), self.assertRaises(Failed):
                self.run_lab(client)
            self.assertNotIn("delete", [x[0] for x in client.calls])

    def test_delete_granted_fails(self):
        with self.assertRaises(Failed):
            self.run_lab(FakeR2(delete="allowed"))

    def test_tamper_fails_before_overwrite(self):
        class Tampered(FakeR2):
            def get_object(self, **kw):
                got = super().get_object(**kw)
                got["Body"] = io.BytesIO(b"X" * got["ContentLength"])
                return got
        client = Tampered()
        with self.assertRaises(Failed):
            self.run_lab(client)
        self.assertEqual([x[0] for x in client.calls], ["put", "get"])


if __name__ == "__main__":
    unittest.main()
