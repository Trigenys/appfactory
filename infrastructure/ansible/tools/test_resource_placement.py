import unittest
import importlib.util
from resource_placement import greedy,verify,optimize

class PlacementTest(unittest.TestCase):
    def setUp(self):
        self.nodes={"a":6,"b":4}
        self.jobs=[dict(id="flex",memory=4,priority=10,eligible=["a","b"]),
                   dict(id="fixed",memory=4,priority=9,eligible=["b"]),
                   dict(id="other",memory=2,priority=8,eligible=["a"])]
    def test_greedy(self):
        self.assertEqual(verify(self.nodes,self.jobs,greedy(self.nodes,self.jobs)),18)
    def test_invalid(self):
        for result in ({"fixed":"a"},{"fixed":"b","flex":"b"}):
            with self.assertRaises(ValueError):
                verify(self.nodes,self.jobs,result)
        with self.assertRaises(ValueError):
            greedy(self.nodes,self.jobs+self.jobs)
    @unittest.skipUnless(importlib.util.find_spec("ortools"),"optional solver absent")
    def test_solver(self):
        result,status=optimize(self.nodes,self.jobs)
        self.assertEqual(verify(self.nodes,self.jobs,result),27)
