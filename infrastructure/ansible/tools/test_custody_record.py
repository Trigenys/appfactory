import copy
import pathlib
import tempfile
import unittest

from custody_record import SCHEMA, ZERO, event_sha256, load_journal, validate


def journal_fixture():
    j = {"schema": SCHEMA, "incident_id": "INC-001", "evidence_id": "EV-001",
         "manifest_sha256": "a" * 64, "events": []}
    for seq, (action, actor, recipient) in enumerate((
        ("acquire", "custodian-a", None), ("hold", "custodian-a", None),
        ("verify", "custodian-a", None), ("transfer", "custodian-a", "custodian-b"),
        ("access", "custodian-b", "analyst-1"), ("export", "custodian-b", "recipient-1")
    ), start=1):
        e = {"sequence": seq, "at_utc": f"2026-12-27T01:02:{seq:02}Z",
             "action": action, "actor_id": actor, "recipient_id": recipient,
             "reason_ref": f"approval-{seq}", "prev_sha256": j["events"][-1]["event_sha256"] if seq > 1 else ZERO}
        e["event_sha256"] = event_sha256(j, e)
        j["events"].append(e)
    return j


def rechain(j):
    prev = ZERO
    for e in j["events"]:
        e["prev_sha256"] = prev
        e["event_sha256"] = event_sha256(j, e)
        prev = e["event_sha256"]
    return prev


class CustodyTests(unittest.TestCase):
    def setUp(self):
        self.j = journal_fixture()
        self.head = self.j["events"][-1]["event_sha256"]
        self.count = len(self.j["events"])

    def validate(self, j=None, head=None, count=None):
        return validate(self.j if j is None else j, self.head if head is None else head,
                        self.count if count is None else count)

    def test_good_and_pure(self):
        old = copy.deepcopy(self.j)
        self.assertEqual(self.validate(), (True, "consistent"))
        self.assertEqual(old, self.j)

    def test_truncation(self):
        self.j["events"].pop()
        self.assertEqual(self.validate(), (False, "event_count_mismatch"))

    def test_modified_reason(self):
        self.j["events"][0]["reason_ref"] = "new-reason"
        self.assertEqual(self.validate(), (False, "event_digest_mismatch"))

    def test_recomputed_chain_still_fails_anchor(self):
        self.j["events"][-1]["reason_ref"] = "new-reason"
        rechain(self.j)
        self.assertEqual(self.validate(), (False, "anchor_mismatch"))

    def test_evidence_rebinding(self):
        self.j["evidence_id"] = "EV-002"
        self.assertEqual(self.validate(), (False, "event_digest_mismatch"))

    def test_wrong_custodian(self):
        self.j["events"][-1]["actor_id"] = "custodian-a"
        self.assertEqual(self.validate(head=rechain(self.j)), (False, "not_current_custodian"))

    def test_no_hold_release(self):
        self.j["events"][-1]["action"] = "release_hold"
        self.j["events"][-1]["recipient_id"] = None
        self.assertEqual(self.validate(head=rechain(self.j)), (False, "invalid_action"))

    def test_bad_timestamps(self):
        for incorrect in ("2026-12-27T01:02:00Z", "2026-02-30T00:00:00Z", "2026-12-27T01:02:06+01:00"):
            with self.subTest(incorrect=incorrect):
                self.j["events"][-1]["at_utc"] = incorrect
                self.assertEqual(self.validate(head=rechain(self.j)), (False, "invalid_time_order"))

    def test_invalid_transfer(self):
        self.j["events"][3]["recipient_id"] = "custodian-a"
        self.assertEqual(self.validate(head=rechain(self.j)), (False, "invalid_recipient"))

    def test_malformed_event(self):
        self.j["events"][1]["sequence"] = True
        self.assertEqual(self.validate(), (False, "sequence_mismatch"))

    def test_invalid_anchor(self):
        self.assertEqual(self.validate(head="bad"), (False, "invalid_anchor"))
        self.assertEqual(self.validate(count=True), (False, "invalid_anchor"))

    def test_duplicate_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "journal.json"
            path.write_text('{"schema":1,"schema":2}')
            with self.assertRaises(ValueError):
                load_journal(path)


if __name__ == "__main__":
    unittest.main()
