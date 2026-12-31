import sqlite3
import tempfile
import unittest
from pathlib import Path

import resource_history
from resource_learning import forecast, initialize, plan_from_history, record_peak


class LearningTest(unittest.TestCase):
    def put(self, d, run, completed, peak, tenant="t", workload="w", profile="p",
            recorded=100, kind="complete", max_rows=100):
        return record_peak(d, tenant, workload, profile, run, completed, peak,
                           kind, f"e-{run}", now_ns=recorded, retention_ns=1000,
                           max_rows=max_rows)

    def predict(self, d, now=101, age=50, declared=20, **kw):
        return forecast(d, "t", "w", "p", declared, now_ns=now, max_age_ns=age,
                        window=kw.get("window", 3), minimum=kw.get("minimum", 2), quantile=1)

    def test_scope_chronology_late_ingestion_and_floor(self):
        with sqlite3.connect(":memory:") as d:
            initialize(d)
            self.put(d, "b", 90, 70)
            self.put(d, "a", 80, 30)
            self.put(d, "late", 95, 99, recorded=130)
            self.put(d, "tenant", 90, 999, tenant="other")
            self.put(d, "workload", 90, 999, workload="other")
            self.put(d, "profile", 90, 999, profile="other")
            a = self.predict(d)
            self.assertEqual((a["state"], a["predicted_bytes"], a["effective_bytes"]),
                             ("learned", 70, 70))
            self.assertEqual(a["evidence_ids"], ["e-a", "e-b"])
            self.assertEqual(self.predict(d, declared=90)["effective_bytes"], 90)
            self.assertEqual(self.predict(d, now=131)["predicted_bytes"], 99)
            self.assertEqual(a, self.predict(d))
            self.assertFalse(a["execution_authorized"])
            self.assertEqual(a["uncertainty"], "uncalibrated")

    def test_replay_persistence_and_scope_retention(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"history.db"
            with sqlite3.connect(path) as d:
                initialize(d)
                self.put(d,"a",80,50,max_rows=2)
                self.put(d,"b",90,60,max_rows=2)
                self.assertFalse(self.put(d,"b",90,60,recorded=101))
                with self.assertRaises(ValueError):
                    self.put(d,"b",90,61)
                self.put(d,"c",95,70,max_rows=2)
                for k in range(4):
                    self.put(d,str(k),90,999,tenant="other",max_rows=1)
            with sqlite3.connect(path) as d:
                a=self.predict(d)
                self.assertEqual(a["evidence_ids"],["e-b","e-c"])
                self.assertEqual(a["predicted_bytes"],70)
                self.assertEqual(d.execute("SELECT recorded_ns FROM workload_peak WHERE run_id='b'").fetchone()[0],100)

    def test_stale_cold_censored_and_future(self):
        with sqlite3.connect(":memory:") as d:
            initialize(d)
            self.assertEqual(self.predict(d)["state"],"cold-start")
            self.put(d,"a",80,50)
            self.assertEqual(self.predict(d)["state"],"cold-start")
            self.assertEqual(self.predict(d,age=10)["state"],"stale")
            self.put(d,"oom",95,70,kind="censored")
            self.assertEqual(self.predict(d)["state"],"censored")
            self.assertIsNone(self.predict(d)["predicted_bytes"])
            for value in (True,-1,10**12+1):
                with self.assertRaises(ValueError):
                    self.put(d,"bad",90,value)
            with self.assertRaises(ValueError):
                self.put(d,"future",101,10)

    def test_placement_uses_floor_and_node_freshness(self):
        with sqlite3.connect(":memory:") as d:
            initialize(d)
            policy=dict(reserve_bytes=30,min_disk_bytes=50,max_age_seconds=1e-7,
                        max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
            sample=dict(available_bytes=100,disk_free_bytes=100,memory_psi=1,cpu_psi=1,io_psi=1)
            resource_history.append(d,"node",95,sample,now_ns=100,
                                    max_age_ns=1000,retention_ns=1000,max_rows=100)
            resource_history.append(d,"stale",1,sample,now_ns=100,
                                    max_age_ns=1000,retention_ns=1000,max_rows=100)
            self.put(d,"a",80,70)
            self.put(d,"b",90,70)
            self.put(d,"oom",90,60,workload="oom",kind="censored")
            jobs=[dict(id="a",workload="w",profile="p",memory=10,priority=10,eligible=["node","stale"]),
                  dict(id="b",workload="cold",profile="p",memory=10,priority=9,eligible=["node"]),
                  dict(id="c",workload="oom",profile="p",memory=10,priority=8,eligible=["node"])]
            before=d.total_changes
            kw=dict(now_ns=102,max_age_ns=50,minimum=2,quantile=1)
            r=plan_from_history(d,"t",{"node":policy,"stale":dict(policy,max_age_seconds=1e-8)},jobs,**kw)
            self.assertEqual(r["placement"],{"a":"node"})
            self.assertEqual(r["deferred_learning"],{"b":"cold-start","c":"censored"})
            self.assertEqual(r["capacity_bytes"],{"node":70})
            self.assertEqual(r["learning"]["a"]["effective_bytes"],70)
            self.assertFalse(r["execution_authorized"])
            self.assertEqual(d.total_changes,before)
            fallback=plan_from_history(d,"t",{"node":policy,"stale":policy},jobs,
                                       allow_declared_only=True,**kw)
            self.assertNotIn("c",fallback["placement"])
            only_cold=plan_from_history(d,"t",{"node":policy},[jobs[1]],
                                         allow_declared_only=True,**kw)
            self.assertEqual(only_cold["placement"],{"b":"node"})
            self.assertIsNone(only_cold["learning"]["b"]["predicted_bytes"])
            with self.assertRaises(ValueError):
                plan_from_history(d,"t",{"node":policy},[dict(jobs[1],tenant="wrong")],**kw)
            with self.assertRaises(ValueError):
                plan_from_history(d,"t",{"node":policy},[dict(jobs[1],predicted_bytes=0)],**kw)

    def test_complete_as_of_excludes_same_time(self):
        with sqlite3.connect(":memory:") as d:
            initialize(d)
            self.put(d,"same",100,90)
            self.assertEqual(self.predict(d,now=100,minimum=1)["state"],"cold-start")
            self.assertEqual(self.predict(d,now=101,minimum=1)["predicted_bytes"],90)
