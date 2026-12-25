import unittest
from resource_decision import plan

class DecisionTest(unittest.TestCase):
    def test_shadow(self):
        sample=dict(observed_ns=10000000000,available_bytes=100,disk_free_bytes=100,
                    memory_psi=1,cpu_psi=1,io_psi=1)
        policy=dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,
                    max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        jobs=[dict(id="a",memory=30,predicted_bytes=50,priority=10,eligible=["fresh","stale"]),
              dict(id="b",memory=20,priority=9,eligible=["fresh"])]
        result=plan({"fresh":sample,"stale":dict(sample,observed_ns=1)},
                    {"fresh":policy,"stale":policy},jobs,now_ns=11000000000)
        self.assertEqual(result["placement"],{"a":"fresh"})
        self.assertEqual(result["deferred"],["b"])
        self.assertFalse(result["execution_authorized"])
        self.assertEqual(result["capacity_bytes"],{"fresh":60})
