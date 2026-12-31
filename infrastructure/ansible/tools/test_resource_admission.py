import unittest
from resource_admission import admit

class AdmissionTest(unittest.TestCase):
    def test_policy(self):
        sample = dict(available_bytes=100, memory_psi=1, cpu_psi=1, io_psi=1, age_seconds=1, disk_free_bytes=100)
        policy = dict(reserve_bytes=40, max_memory_psi=5, max_cpu_psi=5, max_io_psi=5, max_age_seconds=10, min_disk_bytes=50)
        self.assertEqual(admit(sample, policy, 60), (True, "eligible"))
        self.assertEqual(admit(sample, policy, 61), (False, "memory-reserve"))
        for key, value, reason in [("memory_psi", 6, "memory-pressure"), ("cpu_psi", 6, "cpu-pressure"), ("io_psi", 6, "io-pressure"), ("age_seconds", 11, "stale-sample"), ("disk_free_bytes", 49, "disk-reserve"), ("available_bytes", float("nan"), "invalid-input")]:
            with self.subTest(key=key):
                self.assertEqual(admit(dict(sample, **{key: value}), policy, 20), (False, reason))
        self.assertEqual(admit({}, policy, 20), (False, "invalid-input"))
        self.assertEqual(admit(sample, policy, -1), (False, "invalid-input"))
