"""End-to-end *fixture-only* qualification; never contact Jenkins or a VPS."""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from resource_api import handle_plan
from resource_jenkins_evidence import initialize as init_claims, request_id, sign_event
from resource_jenkins_reconciliation import reconcile, sign_evidence
from resource_joint_audit import audit, audit_snapshot
from resource_joint_backup import qualify_frozen_copy
from resource_joint_reservation import initialize, reserve, settle, status, transition
from resource_queue import enqueue, new_queue, recommend, retire
from resource_history import append as append_sample
from resource_learning import initialize as init_learning, record_peak
from resource_pipeline import recommend_from_history


class StagingFixture(unittest.TestCase):
    # Synthetic identities and fixed demonstration keys; never credentials.
    CONTROLLER_KEY=b"c"*32
    AGENT_KEY=b"a"*32
    PROCESS_KEY=b"p"*32
    COST_KEY=b"f"*32

    def setUp(self):
        self.run=dict(controller_id="fixture-controller",job_id="fixture-old",
                      queue_id=1,attempt=1,revision="a"*40)
        self.other_run=dict(self.run,job_id="fixture-new",queue_id=2)
        self.request=request_id(self.run)
        self.other=request_id(self.other_run)
        self.agent="fixture-agent-a"
        self.other_agent="fixture-agent-b"
        self.scope="fixture-generation-1"
        self.budget="fixture:XAF:period"
        self.now=1000
        self.keys={("controller","fixture-controller","fixture-controller"):self.CONTROLLER_KEY,
                   ("agent","fixture-controller",self.agent):self.AGENT_KEY}
        self.jobs=[dict(id=self.request,memory=30,predicted_bytes=60,priority=1,eligible=[self.agent]),
                   dict(id=self.other,memory=40,priority=100,eligible=[self.other_agent])]
        self.samples={n:dict(observed_ns=self.now*10**6,available_bytes=100,disk_free_bytes=100,
                        memory_psi=1,cpu_psi=1,io_psi=1)
                      for n in (self.agent,self.other_agent)}
        self.policies={n:dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,
                        max_memory_psi=5,max_cpu_psi=5,max_io_psi=5) for n in self.samples}
        evidence=dict(evidence_id="fixture-quote",observed_ms=999,expires_ms=2000)
        self.options={j["id"]:[dict(evidence,node_id=j["eligible"][0],budget_id=self.budget,
                                    cost_minor=15 if j["id"]==self.request else 10)]
                      for j in self.jobs}
        self.caps={self.budget:dict(evidence,cap_minor=20)}
        self.queue,_=enqueue(new_queue(aging_ms=10),self.jobs[0],enqueued_ms=10)
        self.queue,_=enqueue(self.queue,self.jobs[1],enqueued_ms=self.now)

    def ask_queue(self):
        return recommend(self.queue,self.samples,self.policies,now_ns=self.now*10**6,
                         cost_options=self.options,budget_caps=self.caps)

    def ask_pipeline(self,db):
        init_learning(db)
        now_ns=self.now*10**6
        for node,sample in self.samples.items():
            append_sample(db,node,sample["observed_ns"],sample,now_ns=now_ns,
                          max_age_ns=10**9,retention_ns=10**9,max_rows=100)
        # Learned values are independently scoped historical fixtures, never
        # caller predictions or host memory labels. One sample is sufficient
        # only for this deterministic test, not production qualification.
        queue=new_queue(aging_ms=10)
        bindings={}
        for index,j in enumerate(self.jobs):
            job={k:v for k,v in j.items() if k!="predicted_bytes"}
            queue,_=enqueue(queue,job,enqueued_ms=10 if index==0 else self.now)
            bindings[j["id"]]=dict(tenant="fixture-tenant",workload=j["id"],profile="fixture-profile")
            record_peak(db,"fixture-tenant",j["id"],"fixture-profile","prior-run",
                        now_ns-2*10**6,60 if index==0 else 40,"complete","fixture-peak",
                        now_ns=now_ns-10**6,retention_ns=10**9,max_rows=100)
        changes=db.total_changes
        result=recommend_from_history(db,"fixture-tenant",queue,bindings,self.policies,
                    now_ns=now_ns,max_age_ns=10**9,cost_options=self.options,
                    budget_caps=self.caps,minimum=1)
        self.assertEqual(db.total_changes,changes)
        self.assertEqual(result["queue_order"],[self.request,self.other])
        self.assertEqual(result["learning"][self.request]["effective_bytes"],60)
        self.assertEqual(result["placement"],{self.request:self.agent})
        self.assert_no_authority(result)
        return result

    def claim(self,kind,event_id):
        return sign_event(dict(version=1,source="controller",actor_id="fixture-controller",
                  run=self.run,request_id=self.request,event_id=event_id,observed_ms=1100,
                  kind=kind,evidence_ref="fixture-claim"),self.CONTROLLER_KEY)

    def proof(self,kind,**updates):
        record=dict(version=1,kind=kind,authority_id="fixture-observer" if kind=="process" else "fixture-finops",
                    request_id=self.request,agent_id=self.agent,scope_id=self.scope,
                    observed_ms=1101,evidence_id="fixture-"+kind,
                    status="scope-terminated" if kind=="process" else "final")
        if kind=="cost":
            record.update(budget_id=self.budget,actual_minor=21)
        record.update(updates)
        return sign_evidence(record,self.PROCESS_KEY if kind=="process" else self.COST_KEY)

    def reconcile(self,db,claim,**kwargs):
        return reconcile(db,claim,keys=self.keys,expected_run=self.run,
              expected_agent_id=self.agent,expected_scope_id=self.scope,
              expected_budget_id=self.budget,process_authority_id="fixture-observer",
              process_key=self.PROCESS_KEY,cost_authority_id="fixture-finops",cost_key=self.COST_KEY,
              now_ms=1200,max_age_ms=100,**kwargs)

    def assert_no_authority(self,result):
        for key in ("execution_authorized","settlement_authorized","release_authorized"):
            if key in result:
                self.assertIs(result[key],False)
        self.assertIn("execution_authorized",result)

    def test_queue_and_versioned_boundary_parity(self):
        proposal=self.ask_queue()
        self.assertEqual(proposal["queue_order"],[self.request,self.other])
        self.assertEqual(proposal["placement"],{self.request:self.agent})
        self.assertEqual(proposal["reasons"],{self.other:"budget-denied"})
        self.assert_no_authority(proposal)
        # The versioned wire contract takes already supplied priorities. The fixture
        # translates rank exactly, without adding permission to run.
        jobs=[dict(j,priority=100-i) for i,j in enumerate(self.jobs)]
        samples={n:dict({k:v for k,v in s.items() if k!="observed_ns"},
                        observed_ms=s["observed_ns"]//10**6) for n,s in self.samples.items()}
        body=dict(api_version=1,samples=samples,policies=self.policies,jobs=jobs,
                  envelope=dict(version=2,mode="shadow",execution_authorized=False,
                                cost_options=self.options,budget_caps=self.caps))
        code,wire=handle_plan(json.dumps(body).encode(),now_ms=self.now)
        self.assertEqual(code,200)
        self.assert_no_authority(wire)
        for field in ("placement","reasons","capacity_bytes","reserved_cost_minor","evidence"):
            self.assertEqual(wire[field],proposal[field])
        body["envelope"]["execution_authorized"]=True
        code,denied=handle_plan(json.dumps(body).encode(),now_ms=self.now)
        self.assertEqual(code,400)
        self.assert_no_authority(denied)
        body["envelope"]["execution_authorized"]=False
        code,stale=handle_plan(json.dumps(body).encode(),now_ms=2000)
        self.assertEqual(code,200)
        self.assertEqual(stale["placement"],{})
        self.assert_no_authority(stale)

    def test_disposable_lifecycle_reconcile_restart_and_restore(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            ledger=root/"shadow.db"
            claims=root/"claims.db"
            backup=root/"restored.db"
            with closing(sqlite3.connect(root/"learning.db")) as history:
                proposal=self.ask_pipeline(history)
            # Explicit TEST FIXTURE wiring only: a proposal does not authorize
            # any reservation, transition, action or external execution.
            with closing(sqlite3.connect(ledger)) as db:
                initialize(db)
                self.assertEqual(audit(db)["counts"]["reservations"],0)
                selected=proposal["placement"][self.request]
                evidence=proposal["evidence"][self.request]
                self.assertEqual(reserve(db,self.request,selected,proposal["learning"][self.request]["effective_bytes"],evidence["budget_id"],
                    evidence["cost_minor"],proposal["capacity_bytes"][selected],20),"reserved")
                self.assertEqual(transition(db,self.request,"fixture-dispatch","dispatched","fixture-only"),"applied")
                self.assertEqual(transition(db,self.request,"fixture-running","running","fixture-only"),"applied")
                self.assertEqual(transition(db,self.request,"fixture-lost","uncertain","fixture-only"),"applied")
                before=audit(db)
                self.assertEqual(before["accounting"]["memory_by_node"],{self.agent:60})
            # Separate replay DB and a restart; no live transport or secrets.
            with closing(sqlite3.connect(claims)) as event_db:
                init_claims(event_db)
                lost=self.reconcile(event_db,self.claim("agent-lost","lost"))
                self.assertEqual(lost["reason"],"no-terminal-claim")
                terminal=self.claim("terminal-reported","terminal")
                blocked=self.reconcile(event_db,terminal)
                self.assertEqual(blocked["reason"],"process-evidence-missing")
                self.assert_no_authority(lost)
                self.assert_no_authority(blocked)
                with self.assertRaises(ValueError):
                    self.reconcile(event_db,terminal,
                        process_evidence=self.proof("process",scope_id="different-generation"),
                        cost_evidence=self.proof("cost"))
                with self.assertRaises(ValueError):
                    self.reconcile(event_db,dict(terminal,kind="dispatched"))
            with closing(sqlite3.connect(claims)) as event_db, closing(sqlite3.connect(ledger)) as db:
                init_claims(event_db)
                initialize(db)
                self.assertEqual(audit(db),before)
                self.assertEqual(status(db,self.request),"uncertain")
                self.assertEqual(transition(db,self.request,"fixture-lost","uncertain","fixture-only"),"existing")
                with self.assertRaises(ValueError):
                    transition(db,self.request,"fixture-cancel","cancelled","late cancellation")
                # The held memory on one node and budget across the nodes
                # independently block unrelated synthetic reservations.
                self.assertEqual(reserve(db,"probe-memory",self.agent,1,self.budget,0,60,20),"memory-denied")
                self.assertEqual(reserve(db,self.other,self.other_agent,40,self.budget,10,60,20),"budget-denied")
                complete=self.reconcile(event_db,terminal,process_evidence=self.proof("process"),
                                        cost_evidence=self.proof("cost"))
                self.assertEqual(complete["status"],"candidate")
                self.assertTrue(complete["claim_replayed"])
                self.assert_no_authority(complete)
                self.assertEqual(audit(db),before)
                candidate=complete["settlement_candidate"]
                self.assertEqual(candidate["request_id"],self.request)
                self.assertEqual(candidate["budget_id"],self.budget)
                self.assertEqual(candidate["agent_id"],self.agent)
                self.assertEqual(candidate["scope_id"],self.scope)
                # Simulated adjudication is an explicit fixture-only call.
                # It deliberately is NOT part of the reconciliation API.
                fixture_reference="fixture:"+hashlib.sha256(json.dumps(candidate,sort_keys=True).encode()).hexdigest()
                self.assertEqual(settle(db,self.request,candidate["actual_minor"],fixture_reference),"settled")
                self.assertEqual(settle(db,self.request,21,fixture_reference),"existing")
                self.assertEqual(reserve(db,self.other,self.other_agent,40,self.budget,0,60,20),"budget-denied")
                report=audit(db)
                self.assertTrue(report["history_complete"])
                self.assertEqual(report["accounting"]["memory_by_node"],{})
                self.assertEqual(report["accounting"]["actual_cost_by_budget"],{self.budget:21})
            copied=qualify_frozen_copy(ledger,backup,report["digest"])
            self.assertTrue(copied["verified"])
            self.assert_no_authority(copied)
            self.assertEqual(audit_snapshot(backup),report)
            with closing(sqlite3.connect(backup.as_uri()+"?mode=ro",uri=True)) as db:
                self.assertEqual(status(db,self.request),"settled")
            # Queue changes only upon explicit acknowledgement, not a recommendation.
            self.assertEqual(self.ask_queue()["placement"],proposal["placement"])
            retired,disposition=retire(self.queue,self.request,retired_ms=1200,reason="reviewed")
            self.assertEqual(disposition,"retired")
            self.assertEqual(retire(json.loads(json.dumps(retired)),self.request,
                                    retired_ms=1200,reason="reviewed"),(retired,"existing"))
