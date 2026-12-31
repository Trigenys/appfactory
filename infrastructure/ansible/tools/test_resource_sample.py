import tempfile
import unittest
from pathlib import Path
from resource_sample import collect, parse_available, parse_psi

class SampleTest(unittest.TestCase):
    def test_memory(self):
        self.assertEqual(parse_available("MemAvailable: 42 kB\n"), 43008)
        for raw in ("", "MemAvailable: -1 kB", "MemAvailable: 1 MB", "MemAvailable: 1 kB\nMemAvailable: 2 kB"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                parse_available(raw)

    def test_pressure(self):
        self.assertEqual(parse_psi("some avg10=1.25 avg60=2 total=10\n"), 1.25)
        for raw in ("", "some avg10=nan", "some avg10=101", "some avg10=-1", "some avg10=1 avg10=2"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                parse_psi(raw)

    def test_collect(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "meminfo").write_text("MemAvailable: 42 kB\n")
            (root / "pressure").mkdir()
            for resource in ("memory", "cpu", "io"):
                (root / "pressure" / resource).write_text("some avg10=1.25\n")
            sample = collect(root, tmp)
            self.assertEqual(sample["available_bytes"], 43008)
            self.assertEqual(sample["cpu_psi"], 1.25)
            self.assertGreaterEqual(sample["age_seconds"], 0)
            (root / "pressure" / "io").unlink()
            with self.assertRaises(OSError):
                collect(root, tmp)
