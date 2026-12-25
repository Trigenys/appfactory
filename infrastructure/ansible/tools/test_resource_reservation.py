import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from resource_reservation import initialize,reserve,release

class ReservationTest(unittest.TestCase):
    def test_concurrent(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"ledger.db"
            with sqlite3.connect(path) as db:
                initialize(db)
            def attempt(i):
                with sqlite3.connect(path,timeout=10) as db:
                    return reserve(db,str(i),"node",60,100)
            with ThreadPoolExecutor(max_workers=2) as pool:
                results=list(pool.map(attempt,range(2)))
            self.assertCountEqual(results,["reserved","denied"])
            winner=str(results.index("reserved"))
            with sqlite3.connect(path) as db:
                self.assertEqual(reserve(db,winner,"node",60,100),"existing")
                with self.assertRaises(ValueError):
                    reserve(db,winner,"node",61,100)
                self.assertTrue(release(db,winner))
                self.assertFalse(release(db,winner))
                self.assertEqual(reserve(db,winner,"node",60,100),"released")
                self.assertEqual(reserve(db,"new","node",100,100),"reserved")
