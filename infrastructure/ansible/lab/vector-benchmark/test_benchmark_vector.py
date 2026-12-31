import io
import json
import unittest

from benchmark_vector import fixture, check_output, parse_cgroup, MEMORY_LIMIT_BYTES


def record(n, **extra):
    return json.dumps({"source": "synthetic-benchmark", "event": "benchmark", "seq": n, **extra}) + "\n"


class BenchmarkTests(unittest.TestCase):
    def test_fixture_count_and_malformed(self):
        stream = io.StringIO()
        fixture(stream, 3)
        rows = [json.loads(line) for line in stream.getvalue().splitlines()]
        self.assertEqual([row["seq"] for row in rows], [0, 1, 2, {}])
        self.assertIn("password", rows[0])

    def test_order_not_assumed(self):
        self.assertEqual(check_output(io.StringIO(record(2) + record(0) + record(1)), 3), 3)

    def test_duplicate_rejected(self):
        with self.assertRaises(ValueError):
            check_output(io.StringIO(record(0) + record(0)), 2)

    def test_missing_rejected(self):
        with self.assertRaises(ValueError):
            check_output(io.StringIO(record(0)), 2)

    def test_forbidden_field_rejected(self):
        with self.assertRaises(ValueError):
            check_output(io.StringIO(record(0, password="redacted")), 1)

    def test_invalid_bool_sequence_rejected(self):
        with self.assertRaises(ValueError):
            check_output(io.StringIO(record(True)), 1)

    def test_metric_parser(self):
        self.assertEqual(parse_cgroup("logs\nTRIGENYS_BENCH_CGROUP_V2 cpu_before_usec=100 cpu_after_usec=350 memory_peak_bytes=4096\n"), (250, 4096))

    def test_invalid_metric(self):
        for msg in ("no marker", "TRIGENYS_BENCH_CGROUP_V2 cpu_before_usec=5 cpu_after_usec=2 memory_peak_bytes=4096",
                    f"TRIGENYS_BENCH_CGROUP_V2 cpu_before_usec=1 cpu_after_usec=2 memory_peak_bytes={MEMORY_LIMIT_BYTES+1}"):
            with self.subTest(msg=msg), self.assertRaises(ValueError):
                parse_cgroup(msg)

    def test_duplicate_metric(self):
        line = "TRIGENYS_BENCH_CGROUP_V2 cpu_before_usec=1 cpu_after_usec=2 memory_peak_bytes=4096"
        with self.assertRaises(ValueError):
            parse_cgroup(line + "\n" + line)


if __name__ == "__main__":
    unittest.main()
