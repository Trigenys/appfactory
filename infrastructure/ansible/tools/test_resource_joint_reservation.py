import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from resource_joint_reservation import initialize,reserve,settle,status,transition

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

    def test_settlement(self):
        with sqlite3.connect(":memory:") as db:
            initialize(db)
            self.assertEqual(reserve(db,"a","node",100,"period",60,100,100),"reserved")
            transition(db,"a","dispatch","dispatched","fixture-dispatch")
            self.assertEqual(settle(db,"a",80,"fixture"),"settled")
            self.assertEqual(settle(db,"a",80,"fixture"),"existing")
            with self.assertRaises(ValueError):
                settle(db,"a",81,"fixture")
            self.assertEqual(reserve(db,"b","node",100,"period",21,100,100),"budget-denied")
            self.assertEqual(reserve(db,"b","node",100,"period",20,100,100),"reserved")
            transition(db,"b","dispatch","dispatched","fixture-dispatch")
            self.assertEqual(settle(db,"b",30,"fixture2"),"settled")
            self.assertEqual(reserve(db,"c","node",1,"period",0,100,100),"budget-denied")

    def test_lifecycle_restart_and_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"lifecycle.db"
            with sqlite3.connect(path) as db:
                initialize(db)
                self.assertEqual(reserve(db,"a","node",100,"period",60,100,100),"reserved")
                with self.assertRaises(ValueError):
                    settle(db,"a",0,"no dispatch yet")
                self.assertEqual(transition(db,"a","dispatch","dispatched","fixture"),"applied")
                self.assertEqual(transition(db,"a","timeout","uncertain","timeout"),"applied")
            db.close()
            with sqlite3.connect(path) as db:
                initialize(db)
                self.assertEqual(status(db,"a"),"uncertain")
                self.assertEqual(transition(db,"a","dispatch","dispatched","fixture"),"existing")
                for event,target,evidence in [
                    ("dispatch","dispatched","conflict"),
                    ("retry","dispatched","retry"),
                    ("cancel","cancelled","timeout"),
                    ("@settle","running","reserved ID"),
                ]:
                    with self.assertRaises(ValueError):
                        transition(db,"a",event,target,evidence)
                self.assertEqual(reserve(db,"b","node",1,"period",0,100,100),"memory-denied")
                self.assertEqual(transition(db,"a","observe","running","fixture"),"applied")
                self.assertEqual(settle(db,"a",75,"end"),"settled")
                self.assertEqual(status(db,"a"),"settled")
                self.assertEqual(transition(db,"a","observe","running","fixture"),"existing")
                self.assertEqual(reserve(db,"b","node",100,"period",26,100,100),"budget-denied")
                self.assertEqual(reserve(db,"b","node",100,"period",25,100,100),"reserved")
            db.close()

    def test_cancel_dispatch_race(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"race.db"
            with sqlite3.connect(path) as db:
                initialize(db)
                reserve(db,"a","node",100,"period",100,100,100)
            db.close()
            def attempt(target):
                with sqlite3.connect(path,timeout=10) as db:
                    try:
                        return transition(db,"a",target,target,"fixture")
                    except ValueError:
                        return "denied"
            with ThreadPoolExecutor(max_workers=2) as pool:
                results=list(pool.map(attempt,["cancelled","dispatched"]))
            self.assertCountEqual(results,["applied","denied"])
            with sqlite3.connect(path) as db:
                if results[0]=="applied":
                    self.assertEqual(status(db,"a"),"cancelled")
                    self.assertEqual(reserve(db,"b","node",100,"period",100,100,100),"reserved")
                    self.assertEqual(transition(db,"a","cancelled","cancelled","fixture"),"existing")
                    with self.assertRaises(ValueError):
                        settle(db,"a",0,"fixture")
                else:
                    self.assertEqual(status(db,"a"),"dispatched")
                    self.assertEqual(reserve(db,"b","node",1,"period",0,100,100),"memory-denied")

    def test_settlement_transaction_rolls_back(self):
        with sqlite3.connect(":memory:") as db:
            initialize(db)
            reserve(db,"a","node",100,"period",100,100,100)
            transition(db,"a","dispatch","dispatched","fixture")
            db.execute("""CREATE TRIGGER abort_release BEFORE UPDATE ON joint_shadow
                       WHEN NEW.state='settled' BEGIN SELECT RAISE(ABORT,'fixture'); END""")
            with self.assertRaises(sqlite3.IntegrityError):
                settle(db,"a",5,"fixture")
            self.assertEqual(status(db,"a"),"dispatched")
            self.assertEqual(db.execute("SELECT count(*) FROM joint_settlement").fetchone()[0],0)
            self.assertEqual(db.execute("SELECT count(*) FROM joint_event WHERE state='settled'").fetchone()[0],0)

    def test_legacy_active_migrates_as_uncertain(self):
        with sqlite3.connect(":memory:") as db:
            db.execute("""CREATE TABLE joint_shadow(id TEXT PRIMARY KEY,node TEXT NOT NULL,
                memory INTEGER NOT NULL,budget TEXT NOT NULL,cost INTEGER NOT NULL,released INTEGER NOT NULL DEFAULT 0)""")
            db.execute("CREATE TABLE joint_settlement(id TEXT PRIMARY KEY,actual INTEGER NOT NULL,evidence TEXT NOT NULL)")
            db.execute("INSERT INTO joint_shadow VALUES('a','node',100,'period',50,0)")
            db.execute("INSERT INTO joint_shadow VALUES('b','node',100,'period',20,1)")
            db.execute("INSERT INTO joint_settlement VALUES('b',25,'old')")
            db.commit()
            initialize(db)
            self.assertEqual(status(db,"a"),"uncertain")
            self.assertEqual(status(db,"b"),"settled")
            with self.assertRaises(ValueError):
                transition(db,"a","cancel","cancelled","cannot establish no dispatch")
            self.assertEqual(settle(db,"b",25,"old"),"existing")
            self.assertEqual(reserve(db,"c","other",1,"period",26,100,100),"budget-denied")
            self.assertEqual(settle(db,"a",50,"reconciled"),"settled")

    def test_inconsistent_legacy_fails_closed(self):
        with sqlite3.connect(":memory:") as db:
            db.execute("""CREATE TABLE joint_shadow(id TEXT PRIMARY KEY,node TEXT NOT NULL,
                memory INTEGER NOT NULL,budget TEXT NOT NULL,cost INTEGER NOT NULL,released INTEGER NOT NULL DEFAULT 0)""")
            db.execute("CREATE TABLE joint_settlement(id TEXT PRIMARY KEY,actual INTEGER NOT NULL,evidence TEXT NOT NULL)")
            db.execute("INSERT INTO joint_shadow VALUES('a','node',100,'period',50,1)")
            db.commit()
            with self.assertRaises(ValueError):
                initialize(db)
            self.assertNotIn("state", {r[1] for r in db.execute("PRAGMA table_info(joint_shadow)")})
