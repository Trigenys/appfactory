import sqlite3
import unittest

from resource_jenkins_evidence import initialize, request_id, sign_event
from resource_jenkins_reconciliation import reconcile, sign_evidence


class ReconciliationTest(unittest.TestCase):
    def setUp(self):
        self.run_id = dict(controller_id="controller-a", job_id="folder/build",
                           queue_id=123, attempt=1, revision="a"*40)
        self.request = request_id(self.run_id)
        self.controller_key, self.agent_key = b"C"*32, b"A"*32
        self.process_key, self.cost_key = b"P"*32, b"F"*32
        self.keys = {("controller","controller-a","controller-a"): self.controller_key,
                     ("agent","controller-a","agent-a"): self.agent_key}
        self.db = sqlite3.connect(":memory:")
        initialize(self.db)

    def tearDown(self):
        self.db.close()

    def claim(self, source="controller", kind="terminal-reported", **extra):
        fields = dict(version=1, source=source,
                      actor_id="controller-a" if source=="controller" else "agent-a",
                      run=dict(self.run_id), request_id=self.request,
                      event_id="claim-1", observed_ms=1000, kind=kind, evidence_ref="claim-proof")
        fields.update(extra)
        return sign_event(fields,self.controller_key if source=="controller" else self.agent_key)

    def proof(self, kind, **extra):
        fields = dict(version=1, kind=kind, authority_id="observer" if kind=="process" else "finops",
                      request_id=self.request, agent_id="agent-a", scope_id="generation-1",
                      observed_ms=1001, evidence_id=kind+"-proof",
                      status="scope-terminated" if kind=="process" else "final")
        if kind=="cost":
            fields.update(budget_id="XAF-period",actual_minor=20)
        fields.update(extra)
        return sign_evidence(fields,self.process_key if kind=="process" else self.cost_key)

    def reconcile(self, claim=None, **extra):
        kwargs=dict(keys=self.keys, expected_run=self.run_id, expected_agent_id="agent-a",
                    expected_scope_id="generation-1", expected_budget_id="XAF-period",
                    process_authority_id="observer", process_key=self.process_key,
                    cost_authority_id="finops", cost_key=self.cost_key,
                    now_ms=1100, max_age_ms=100)
        kwargs.update(extra)
        return reconcile(self.db, self.claim() if claim is None else claim, **kwargs)

    def test_complete_evidence_candidate_never_authorizes_release(self):
        result=self.reconcile(process_evidence=self.proof("process"),cost_evidence=self.proof("cost"))
        self.assertEqual(result["status"],"candidate")
        candidate=result["settlement_candidate"]
        self.assertEqual(candidate["actual_minor"],20)
        self.assertEqual(candidate["request_id"],self.request)
        self.assertEqual(candidate["budget_id"],"XAF-period")
        self.assertEqual(candidate["process_authority_id"],"observer")
        for key in ("execution_authorized","release_authorized","settlement_authorized"):
            self.assertFalse(result[key])
        duplicate=self.reconcile(process_evidence=self.proof("process"),cost_evidence=self.proof("cost"))
        self.assertTrue(duplicate["claim_replayed"])
        self.assertEqual(duplicate["settlement_candidate"],candidate)
        self.assertEqual(self.db.execute("SELECT count(*) FROM jenkins_shadow_event").fetchone()[0],1)
        self.assertEqual(self.db.execute("SELECT count(*) FROM sqlite_master WHERE name='joint_shadow'").fetchone()[0],0)

    def test_missing_running_and_nonfinal_are_blocked(self):
        process=self.proof("process")
        cost=self.proof("cost")
        for p,c,reason in [(None,cost,"process-evidence-missing"),
                           (self.proof("process",status="running"),cost,"scope-not-proven-terminated"),
                           (self.proof("process",status="unknown"),cost,"scope-not-proven-terminated"),
                           (process,None,"cost-evidence-missing"),
                           (process,self.proof("cost",status="pending",actual_minor=None),"cost-not-final")]:
            with self.subTest(reason=reason):
                result=self.reconcile(process_evidence=p,cost_evidence=c)
                self.assertEqual(result["status"],"blocked")
                self.assertEqual(result["reason"],reason)
                self.assertIsNone(result["settlement_candidate"])
        result=self.reconcile(process_evidence=process,cost_evidence=self.proof("cost",actual_minor=0))
        self.assertEqual(result["settlement_candidate"]["actual_minor"],0)

    def test_controller_agent_lost_not_terminal(self):
        result=self.reconcile(self.claim(kind="agent-lost"),process_evidence=self.proof("process"),
                              cost_evidence=self.proof("cost"))
        self.assertEqual(result["reason"],"no-terminal-claim")
        self.assertIsNone(result["settlement_candidate"])

    def test_requires_actual_signed_r21_claim(self):
        with self.assertRaises(ValueError):
            self.reconcile({"authenticated":True,"terminal_claim":True},
                           process_evidence=self.proof("process"),cost_evidence=self.proof("cost"))
        forged=dict(self.claim(),kind="dispatched")
        with self.assertRaises(ValueError):
            self.reconcile(forged,process_evidence=self.proof("process"),cost_evidence=self.proof("cost"))

    def test_exact_proof_binding_freshness_and_tampering(self):
        good=self.proof("process")
        cost=self.proof("cost")
        for proof in [self.proof("process",agent_id="agent-b"),
                      self.proof("process",request_id="another-attempt"),
                      self.proof("process",scope_id="old-generation"),
                      self.proof("process",authority_id="agent-a"),
                      self.proof("process",observed_ms=999),
                      self.proof("process",observed_ms=1101),
                      dict(good,status="running")]:
            with self.subTest(proof=proof),self.assertRaises(ValueError):
                self.reconcile(process_evidence=proof,cost_evidence=cost)
        for proof in [self.proof("cost",budget_id="different-period"),
                      self.proof("cost",agent_id="agent-b"),
                      self.proof("cost",scope_id="old-generation"),
                      self.proof("cost",observed_ms=999),
                      dict(cost,actual_minor=0)]:
            with self.subTest(proof=proof),self.assertRaises(ValueError):
                self.reconcile(process_evidence=good,cost_evidence=proof)
        for value in (False,-1,0.1,2**53):
            with self.assertRaises(ValueError):
                self.proof("cost",actual_minor=value)

    def test_authorities_must_be_independent(self):
        process=self.proof("process")
        cost=self.proof("cost")
        for changes in (dict(process_authority_id="agent-a"),
                        dict(cost_authority_id="observer"),
                        dict(cost_key=self.process_key),
                        dict(cost_key=self.agent_key+b"\0")):
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                self.reconcile(process_evidence=process,cost_evidence=cost,**changes)

    def test_agent_claim_with_distinct_signed_attestations(self):
        result=self.reconcile(self.claim("agent","process-exited"),
                              process_evidence=self.proof("process"),cost_evidence=self.proof("cost"))
        self.assertEqual(result["status"],"candidate")
        self.assertEqual(result["settlement_candidate"]["claim_source"],"agent")
        self.assertFalse(result["settlement_authorized"])


if __name__ == "__main__":
    unittest.main()
