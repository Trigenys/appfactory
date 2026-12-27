import copy
import unittest
from evidence_delivery import inspect_delivery, SCHEMA


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        self.now = 1800000000
        self.cp = {"host": "pilot", "stream": "audit", "epoch": "epoch-1", "cursor": 4}
        self.batch = {"schema": SCHEMA, "host": "pilot", "stream": "audit", "epoch": "epoch-1",
                      "heartbeat_at": self.now, "produced_through": 6, "dropped_total": 0,
                      "events": [{"seq": 5, "sha256": "a"*64}, {"seq": 6, "sha256": "b"*64}]}

    def check(self):
        return inspect_delivery(self.cp, self.batch, self.now)

    def test_contiguous_not_acked(self):
        self.assertEqual(self.check(), {"status": "contiguous", "reason": "metadata-only",
                                      "candidate_cursor": 6, "durable_ack": False, "qualified": False})

    def test_missing_sequence(self):
        self.batch["events"].pop(0)
        self.assertEqual(self.check()["reason"], "sequence-gap")

    def test_duplicate_or_replay(self):
        self.batch["events"][1]["seq"] = 5
        self.assertEqual(self.check()["reason"], "replay-or-out-of-order")

    def test_stale_heartbeat(self):
        self.batch["heartbeat_at"] -= 301
        self.assertEqual(self.check()["reason"], "heartbeat-stale-or-invalid")

    def test_future_heartbeat(self):
        self.batch["heartbeat_at"] += 1
        self.assertEqual(self.check()["reason"], "heartbeat-stale-or-invalid")

    def test_loss(self):
        self.batch["dropped_total"] = 1
        self.assertEqual(self.check()["reason"], "reported-loss")

    def test_epoch_change(self):
        self.batch["epoch"] = "epoch-2"
        self.assertEqual(self.check()["reason"], "stream-mismatch")

    def test_pending(self):
        self.batch["events"].pop()
        self.assertEqual(self.check()["status"], "pending")
        self.assertFalse(self.check()["durable_ack"])

    def test_idle_stream(self):
        self.batch["events"] = []
        self.batch["produced_through"] = self.cp["cursor"]
        self.assertEqual(self.check()["status"], "contiguous")

    def test_corrupt_digest(self):
        self.batch["events"][0]["sha256"] = "bad"
        self.assertEqual(self.check()["reason"], "invalid-event")

    def test_counter_bool(self):
        self.batch["dropped_total"] = False
        self.assertEqual(self.check()["reason"], "invalid-producer-counter")

    def test_no_mutation(self):
        old = copy.deepcopy(self.batch)
        self.check()
        self.assertEqual(self.batch, old)

    def test_event_ahead_of_counter(self):
        self.batch["produced_through"] = 5
        self.assertEqual(self.check()["reason"], "event-ahead-of-producer")


if __name__ == "__main__":
    unittest.main()
