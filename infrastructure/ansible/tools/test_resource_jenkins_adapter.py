import unittest

from resource_jenkins_adapter import normalize
from resource_jenkins_evidence import request_id


class AdapterTest(unittest.TestCase):
    def setUp(self):
        self.controller="controller-a"
        self.bindings={123:dict(job_id="folder/build",attempt=1,revision="a"*40,
                                memory=10,priority=5,eligible=["node-b","node-a"])}
        self.run=dict(controller_id=self.controller,job_id="folder/build",queue_id=123,
                      attempt=1,revision="a"*40)
        self.id=request_id(self.run)
        self.assignment=dict(agent_id="agent-a",jenkins_node_name="jenkins-node",
                             scope_id="attempt-scope-1",budget_id="XAF-period")

    def queue_row(self, **extra):
        row=dict(id=123,task=dict(fullName="folder/build"),buildable=True,blocked=False,
                 stuck=False, executable=None)
        row.update(extra)
        return row

    def build_row(self, **extra):
        row=dict(queueId=123,job_id="folder/build",number=42,building=True,result=None,
                 builtOn="jenkins-node")
        row.update(extra)
        return row

    def queue(self,*rows,observed=1000,**kwargs):
        return dict(observed_ms=observed,controller_id=self.controller,complete=True,items=list(rows),**kwargs)

    def builds(self,*rows,observed=1001,**kwargs):
        return dict(observed_ms=observed,controller_id=self.controller,complete=True,builds=list(rows),**kwargs)

    def adapter(self,queue,builds,**kwargs):
        args=dict(controller_id=self.controller,bindings=self.bindings,now_ms=1100,max_age_ms=100)
        args.update(kwargs)
        return normalize(queue,builds,**args)

    def test_queue_to_normalized_job_and_stable_identity(self):
        q=self.queue(self.queue_row(actions=[{"password":"do-not-copy"}],url="ignored"))
        result=self.adapter(q,self.builds())
        self.assertEqual(result["jobs"],[dict(id=self.id,memory=10,priority=5,eligible=["node-a","node-b"])])
        self.assertEqual(result["observations"][self.id]["expected_run"],self.run)
        self.assertNotIn("do-not-copy",str(result))
        self.assertFalse(result["execution_authorized"])
        later=self.adapter(self.queue(),self.builds(self.build_row()))
        self.assertEqual(later["jobs"],[])
        self.assertEqual(later["observations"][self.id]["state"],"running-reported")
        self.assertEqual(later["deferred"][self.id],"already-running")

    def test_no_new_admission_if_build_queued_or_assigned(self):
        q=self.queue(self.queue_row())
        out=self.adapter(q,self.builds(self.build_row()))
        self.assertEqual(out["jobs"],[])
        self.assertEqual(out["deferred"][self.id],"already-running")
        out=self.adapter(self.queue(self.queue_row(executable=dict(number=42))),self.builds())
        self.assertEqual(out["deferred"][self.id],"build-missing-after-dispatch")
        out=self.adapter(q,self.builds(),bindings={123:dict(self.bindings[123],assignment=self.assignment)})
        self.assertEqual(out["deferred"][self.id],"existing-assignment-needs-reconciliation")
        out=self.adapter(self.queue(),self.builds())
        self.assertEqual(out["deferred"][self.id],"queue-and-build-missing")

    def test_terminal_report_is_only_candidate(self):
        bindings={123:dict(self.bindings[123],assignment=self.assignment)}
        build=self.build_row(building=False,result="SUCCESS")
        result=self.adapter(self.queue(),self.builds(build),bindings=bindings)
        self.assertEqual(result["jobs"],[])
        candidate=result["corroboration"][self.id]
        self.assertEqual(candidate["expected_run"],self.run)
        self.assertEqual(candidate["expected_agent_id"],"agent-a")
        self.assertEqual(candidate["expected_scope_id"],"attempt-scope-1")
        self.assertEqual(candidate["expected_budget_id"],"XAF-period")
        self.assertFalse(candidate["terminal_confirmed"])
        self.assertFalse(candidate["release_authorized"])
        missing=self.adapter(self.queue(),self.builds(dict(build,builtOn="")),bindings=bindings)
        self.assertEqual(missing["corroboration"],{})
        self.assertEqual(missing["deferred"][self.id],"terminal-assignment-unknown")
        conflict=self.adapter(self.queue(self.queue_row(executable=dict(number=41))),self.builds(build),bindings=bindings)
        self.assertEqual(conflict["corroboration"],{})
        self.assertEqual(conflict["deferred"][self.id],"queue-build-conflict")

    def test_stale_missing_partial_or_out_of_order_snapshots(self):
        q=self.queue(self.queue_row())
        b=self.builds()
        for queue,builds,reason in [(None,b,"snapshot-missing"),(q,None,"snapshot-missing"),
              (dict(q,observed_ms=999),b,"snapshot-not-current"),
              (q,dict(b,observed_ms=1101),"snapshot-not-current"),
              (q,dict(b,complete=False),"snapshot-incomplete"),
              (dict(q,observed_ms=1002),b,"build-snapshot-precedes-queue")]:
            with self.subTest(reason=reason):
                result=self.adapter(queue,builds)
                self.assertEqual(result["jobs"],[])
                self.assertEqual(result["deferred"][self.id],reason)
        with self.assertRaises(ValueError):
            self.adapter(q,dict(b,controller_id="controller-b"))

    def test_duplicate_and_unauthorized_rows(self):
        q=self.queue_row()
        unrelated=dict(id=999,task=dict(fullName="private-job"),url="secret-url")
        build=self.build_row(queueId=-1)
        out=self.adapter(self.queue(q,unrelated,q),self.builds(build))
        self.assertEqual(len(out["jobs"]),1)
        self.assertNotIn("private-job",str(out))
        self.assertNotIn("secret-url",str(out))
        with self.assertRaises(ValueError):
            self.adapter(self.queue(q,dict(q,blocked=True)),self.builds())
        with self.assertRaises(ValueError):
            self.adapter(self.queue(),self.builds(self.build_row(),self.build_row(number=43)))

    def test_exact_job_binding_no_fallback_to_name_url_or_user_parameters(self):
        for task in (dict(name="folder/build"),dict(fullName="other-job")):
            with self.assertRaises(ValueError):
                self.adapter(self.queue(self.queue_row(task=task)),self.builds())
        with self.assertRaises(ValueError):
            self.adapter(self.queue(),self.builds(self.build_row(job_id="other-job")))
        q=self.queue(self.queue_row(memory=999999,priority=100,eligible=["evil-node"]))
        self.assertEqual(self.adapter(q,self.builds())["jobs"][0]["memory"],10)
        self.assertNotIn("evil-node",str(self.adapter(q,self.builds())))

    def test_queue_cancelled_blocked_and_unknown_build_do_not_release(self):
        for queue,build,expected in [
             (self.queue(self.queue_row(cancelled=True)),self.builds(),"cancellation-needs-reconciliation"),
             (self.queue(self.queue_row(blocked=True)),self.builds(),"queue-not-eligible"),
             (self.queue(self.queue_row(stuck=True)),self.builds(),"queue-not-eligible"),
             (self.queue(),self.builds(self.build_row(building=False,result=None)),"build-status-unknown")]:
            result=self.adapter(queue,build)
            self.assertEqual(result["jobs"],[])
            self.assertEqual(result["deferred"][self.id],expected)
            self.assertFalse(result["release_authorized"])

    def test_malformed_trusted_inputs_and_snapshot_flags(self):
        for bad in (dict(self.bindings[123],revision="main"),dict(self.bindings[123],memory=True),
                    dict(self.bindings[123],predicted_bytes=-1),dict(self.bindings[123],eligible=["a","a"])):
            with self.assertRaises(ValueError):
                self.adapter(self.queue(),self.builds(),bindings={123:bad})
        with self.assertRaises(ValueError):
            self.adapter(self.queue(self.queue_row(buildable=1)),self.builds())
        with self.assertRaises(ValueError):
            self.adapter(self.queue(),self.builds(self.build_row(building=1)))


if __name__=="__main__":
    unittest.main()
