import sqlite3
import unittest
from diagnostics import CAPACITY, flush, initialize, parse_metrics, record


class Diagnostics(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        initialize(self.db)

    def codes(self):
        return [r[0] for r in self.db.execute("SELECT code FROM outbox ORDER BY rowid")]

    def test_http_window_and_first_new_series(self):
        record(self.db, 1, (0, {204: 10}))
        record(self.db, 16, (0, {204: 15, 401: 2}))
        self.assertEqual(self.codes(), [])
        record(self.db, 31, (0, {401: 2, 503: 1}))
        record(self.db, 46, (0, {401: 2, 503: 1}))
        self.assertEqual(self.codes(), ["collector_repeated"])

    def test_permanent_reject_and_reset(self):
        record(self.db, 10, (0, {413: 500}))
        record(self.db, 25, (0, {413: 501}))
        record(self.db, 40, (0, {413: 1}))
        self.assertEqual(self.codes(), ["collector_permanent"])

    def test_window_expires(self):
        record(self.db, 1, (0, {}))
        for ts in range(16, 332, 15):
            record(self.db, ts, (0, {403: 2}))
        record(self.db, 346, (0, {403: 3}))
        self.assertEqual(self.codes(), [])

    def test_warning_critical_and_rearm(self):
        for ts, pct in enumerate([69, 70, 70, 85, 100, 0, 85], 1):
            record(self.db, ts, ((CAPACITY * pct + 99) // 100, {}))
        self.assertEqual(self.codes(), ["spool_warning", "spool_critical", "spool_recovered", "spool_critical"])

    def test_malformed_missing_and_replay(self):
        sample = 'secops_responses_total{status="401"} 3\nsecops_pending_bytes 128\n'
        self.assertEqual(parse_metrics(sample), (128, {401: 3}))
        for bad in ["", sample*2, sample.replace("128", "NaN"), sample.replace('status=', 'host=')]:
            with self.assertRaises(ValueError):
                parse_metrics(bad)
        record(self.db, 1, None)
        record(self.db, 16, None)
        ids = []
        def send(key, *_):
            ids.append(key)
            return len(ids) == 2
        flush(self.db, send)
        self.assertEqual(self.codes(), ["diagnostics_unknown"])
        flush(self.db, send)
        self.assertEqual(ids[0], ids[1])
        self.assertEqual(self.codes(), [])

    def test_full_vector_buffer_is_critical(self):
        # Gauge read on Vector 0.64.0 with max_size 536870912, disk full and source blocked.
        record(self.db, 1, (402554608, {}))
        self.assertEqual(self.codes(), ["spool_critical"])

    def test_wavering_gauge_and_recovery(self):
        series = [69, 71] * 20 + [84, 86] * 20 + [74, 76, 61, 59, 71]
        for i, pct in enumerate(series):
            record(self.db, 1 + i * 15, (CAPACITY * pct // 100 + 1, {}))
        self.assertEqual(self.codes(), ["spool_warning", "spool_critical", "spool_easing",
                                        "spool_recovered", "spool_warning"])

    def test_every_lost_batch_is_counted_once(self):
        lost = [0, 1, 1, 2, 4] + [4] * 40 + [5]
        for i, value in enumerate(lost):
            record(self.db, 1000 + i * 15, (0, {400: value}))
        rows = self.db.execute("SELECT count FROM outbox WHERE code='collector_permanent' ORDER BY rowid")
        self.assertEqual([r[0] for r in rows], [1, 3, 1])

    def test_loss_during_gap_or_sender_restart(self):
        record(self.db, 1000, (0, {400: 2}))
        record(self.db, 1200, (0, {400: 3}))
        record(self.db, 9000, (0, {413: 1}))
        rows = self.db.execute("SELECT code,count FROM outbox ORDER BY rowid").fetchall()
        self.assertEqual(rows, [("collector_permanent", 1), ("diagnostics_unknown", 0), ("collector_permanent", 1)])

    def test_single_missed_sample_is_quiet(self):
        for ts, sample in [(1000, (0, {})), (1015, None), (1030, (0, {})), (1045, None), (1060, (0, {}))]:
            record(self.db, ts, sample)
        self.assertEqual(self.codes(), [])
        record(self.db, 1075, None)
        record(self.db, 1090, None)
        self.assertEqual(self.codes(), ["diagnostics_unknown"])


if __name__ == "__main__":
    unittest.main()
