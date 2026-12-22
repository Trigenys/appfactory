import sqlite3
import tempfile
import unittest
from pathlib import Path
from resource_history import initialize, append, recent

class HistoryTest(unittest.TestCase):
    def test_history(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"history.db"
            db=sqlite3.connect(path)
            initialize(db)
            sample=dict(available_bytes=100,disk_free_bytes=200,memory_psi=1,cpu_psi=2,io_psi=3)
            def put(t, s=sample):
                return append(db,"node",t,s,now_ns=100,max_age_ns=50,retention_ns=50,max_rows=2)
            self.assertTrue(put(80))
            self.assertFalse(put(80))
            with self.assertRaises(ValueError):
                put(80,dict(sample,available_bytes=101))
            for t in (49,101):
                with self.assertRaises(ValueError):
                    put(t)
            put(90)
            put(100)
            db.close()
            db=sqlite3.connect(path)
            self.assertEqual([r[1] for r in recent(db,"node",10)],[90,100])
            self.assertEqual(recent(db,"other",10),[])
            db.close()
