import copy
import sqlite3
import unittest
from resource_learning import initialize,record_peak
from resource_history import append
from resource_queue import new_queue,enqueue
from resource_pipeline import recommend_from_history

class PipelineTest(unittest.TestCase):
    NOW=200_000_000_000
    def fixture(self,db):
        initialize(db)
        sample=dict(available_bytes=100,disk_free_bytes=100,memory_psi=1,cpu_psi=1,io_psi=1)
        policy=dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        for node in ("a","b"):
            append(db,node,self.NOW-1_000_000,sample,now_ns=self.NOW,max_age_ns=10**9,retention_ns=10**9,max_rows=100)
        for workload,peak,kind in [("old",55,"complete"),("new",40,"complete"),("oom",20,"censored"),("free",10,"complete"),("missing",10,"complete")]:
            record_peak(db,"t",workload,"p","run",self.NOW-2_000_000,peak,kind,"proof",
                        now_ns=self.NOW-1_000_000,retention_ns=10**9,max_rows=100)
        queue=new_queue(aging_ms=100)
        for i,(job,priority) in enumerate([("old",1),("new",100),("cold",50),("oom",50),("missing",50),("free",50)]):
            queue,_=enqueue(queue,dict(id=job,memory=10,priority=priority,eligible=["a","b"]),enqueued_ms=1000+i)
        bindings={job:dict(tenant="t",workload=job,profile="p") for job in queue["items"]}
        def quote(node,cost):
            return dict(node_id=node,budget_id="cap",cost_minor=cost,evidence_id="quote",observed_ms=199000,expires_ms=201000)
        costs={"old":[quote("a",30)],"new":[quote("a",5),quote("b",60)],"cold":[quote("b",0)],
               "oom":[quote("b",0)],"free":[quote("b",0)]}
        caps={"cap":dict(cap_minor=80,evidence_id="cap-proof",observed_ms=199000,expires_ms=201000)}
        return queue,bindings,{"a":policy,"b":policy},costs,caps

    def recommend(self,db,fixture,**kwargs):
        queue,bindings,policies,costs,caps=fixture
        return recommend_from_history(db,"t",queue,bindings,policies,now_ns=self.NOW,max_age_ns=10**9,
            cost_options=costs,budget_caps=caps,minimum=1,**kwargs)

    def test_integrated_learning_fairness_and_budget(self):
        with sqlite3.connect(":memory:") as db:
            f=self.fixture(db);before=copy.deepcopy(f);changes=db.total_changes
            out=self.recommend(db,f)
            self.assertEqual(out["queue_order"][0],"old")
            self.assertEqual(out["placement"],{"old":"a","free":"b"})
            self.assertEqual(out["learning"]["old"]["effective_bytes"],55)
            self.assertEqual(out["rejected_options"]["new"],{"a":"memory-denied","b":"budget-denied"})
            self.assertEqual(out["reasons"]["cold"],"learning-cold-start")
            self.assertEqual(out["reasons"]["oom"],"learning-censored")
            self.assertEqual(out["reasons"]["missing"],"cost-evidence-missing")
            self.assertEqual(out["reserved_cost_minor"],{"cap":30})
            self.assertFalse(out["execution_authorized"])
            self.assertEqual(out,self.recommend(db,f))
            self.assertEqual(f,before)
            self.assertEqual(db.total_changes,changes)

    def test_explicit_fallback_not_censored_and_malformed_quotes(self):
        with sqlite3.connect(":memory:") as db:
            f=self.fixture(db)
            out=self.recommend(db,f,allow_declared_only=True)
            self.assertEqual(out["placement"].get("cold"),"b")
            self.assertNotIn("oom",out["placement"])
            f[3]["oom"][0]["cost_minor"]=-1
            with self.assertRaises(ValueError):
                self.recommend(db,f)

    def test_binding_and_prediction_injection(self):
        with sqlite3.connect(":memory:") as db:
            f=self.fixture(db)
            f[1]["cold"]["tenant"]="other"
            with self.assertRaises(ValueError):
                self.recommend(db,f)
            f[1]["cold"]["tenant"]="t"
            f[0]["items"]["old"]["job"]["predicted_bytes"]=1000
            with self.assertRaises(ValueError):
                self.recommend(db,f)
