import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from resource_joint_reservation import initialize,reserve

class JointTest(unittest.TestCase):
    def test_budget_contention(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"joint.db"
            with sqlite3.connect(path) as db:
                initialize(db)
            def attempt(i):
                with sqlite3.connect(path,timeout=10) as db:
                    return reserve(db,str(i),str(i),60,"XAF-period",60,100,100)
            with ThreadPoolExecutor(max_workers=2) as pool:
                results=list(pool.map(attempt,range(2)))
            self.assertCountEqual(results,["reserved","budget-denied"])
            winner=str(results.index("reserved"))
            loser=str(results.index("budget-denied"))
            with sqlite3.connect(path) as db:
                self.assertEqual(reserve(db,winner,winner,60,"XAF-period",60,100,100),"existing")
                self.assertEqual(reserve(db,loser,loser,100,"XAF-period",40,100,100),"reserved")
                self.assertEqual(reserve(db,"third",winner,41,"XAF-period",0,100,100),"memory-denied")
                with self.assertRaises(ValueError):
                    reserve(db,winner,winner,60,"XAF-period",61,100,100)
