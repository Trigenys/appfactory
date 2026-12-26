import unittest
from resource_shadow import simulate

class ShadowTest(unittest.TestCase):
    def test_simulation(self):
        sample=dict(observed_ns=1000000000,available_bytes=100,disk_free_bytes=100,
                    memory_psi=1,cpu_psi=1,io_psi=1)
        policy=dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,
                    max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        jobs=[dict(id=str(i),memory=40,priority=10-i,eligible=["node"]) for i in range(2)]
        args=({"node":sample},{"node":policy},jobs)
        result=simulate(*args,now_ns=2000000000)
        self.assertEqual(result["simulated_reservations"],{"0":"reserved"})
        self.assertEqual(result["deferred"],["1"])
        self.assertFalse(result["execution_authorized"])
        self.assertEqual(result,simulate(*args,now_ns=2000000000))
