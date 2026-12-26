import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from resource_jenkins_evidence import initialize, request_id, sign_event, verify_and_record


class JenkinsEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.run_id = dict(controller_id="controller-a", job_id="folder/build",
                           queue_id=123, attempt=1, revision="a"*40)
        self.controller_key = b"C"*32
        self.agent_key = b"A"*32
        self.keys = {("controller","controller-a","controller-a"): self.controller_key,
                     ("agent","controller-a","agent-a"): self.agent_key}

    def event(self, source="controller", kind="dispatched", **kwargs):
        event = dict(version=1, source=source,
                     actor_id="controller-a" if source=="controller" else "agent-a",
                     run=dict(self.run_id), request_id=request_id(self.run_id),
                     event_id="event-1", observed_ms=1000, kind=kind, evidence_ref="fixture-observation")
        event.update(kwargs)
        return event

    def verify(self, db, envelope, **kwargs):
        args = dict(keys=self.keys, expected_run=self.run_id, expected_agent_id="agent-a",
                    now_ms=1100, max_age_ms=100)
        args.update(kwargs)
        return verify_and_record(db, envelope, **args)

    def test_signed_terminal_claims_never_authorize_release(self):
        with sqlite3.connect(":memory:") as db:
            initialize(db)
            for source,kind,key in [("controller","terminal-reported",self.controller_key),
                                    ("agent","process-exited",self.agent_key)]:
                verdict = self.verify(db, sign_event(self.event(source,kind), key))
                self.assertTrue(verdict["authenticated"])
                self.assertTrue(verdict["terminal_claim"])
                self.assertFalse(verdict["terminal_confirmed"])
                self.assertFalse(verdict["release_authorized"])
                self.assertFalse(verdict["execution_authorized"])
                self.assertFalse(verdict["replayed"])

    def test_restart_replay_and_conflict(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"evidence.sqlite"
            original = sign_event(self.event(), self.controller_key)
            db = sqlite3.connect(path)
            initialize(db)
            self.assertFalse(self.verify(db, original)["replayed"])
            db.close()
            db = sqlite3.connect(path)
            initialize(db)
            self.assertTrue(self.verify(db, original)["replayed"])
            changed = sign_event(self.event(evidence_ref="different"), self.controller_key)
            with self.assertRaisesRegex(ValueError, "conflicting"):
                self.verify(db, changed)
            new_run = dict(self.run_id, attempt=2)
            changed = sign_event(self.event(run=new_run, request_id=request_id(new_run)), self.controller_key)
            with self.assertRaisesRegex(ValueError, "conflicting"):
                self.verify(db, changed, expected_run=new_run)
            self.assertEqual(db.execute("SELECT count(*) FROM jenkins_shadow_event").fetchone()[0],1)
            db.close()

    def test_concurrent_duplicate(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"evidence.sqlite"
            db=sqlite3.connect(path)
            initialize(db)
            db.close()
            envelope=sign_event(self.event(),self.controller_key)
            def attempt(_):
                db=sqlite3.connect(path,timeout=10)
                try:
                    return self.verify(db,envelope)["replayed"]
                finally:
                    db.close()
            with ThreadPoolExecutor(max_workers=2) as pool:
                self.assertCountEqual(list(pool.map(attempt,range(2))),[False,True])

    def test_binding_and_signature_tampering(self):
        with sqlite3.connect(":memory:") as db:
            initialize(db)
            signed = sign_event(self.event(),self.controller_key)
            for field,value in (("observed_ms",1001),("evidence_ref","tampered"),("event_id","new"),
                                ("kind","terminal-reported"),("signature","0"*64)):
                with self.subTest(field=field),self.assertRaises(ValueError):
                    self.verify(db,dict(signed,**{field:value}))
            for key,value in (("controller_id","controller-b"),("job_id","other/build"),
                              ("queue_id",124),("attempt",2),("revision","b"*40)):
                new_run=dict(self.run_id,**{key:value})
                self.assertNotEqual(request_id(new_run),request_id(self.run_id))
                with self.subTest(key=key),self.assertRaises(ValueError):
                    self.verify(db,signed,expected_run=new_run)
            self.assertEqual(db.execute("SELECT count(*) FROM jenkins_shadow_event").fetchone()[0],0)

    def test_role_separation_and_expected_agent(self):
        with sqlite3.connect(":memory:") as db:
            initialize(db)
            event=self.event("agent","process-exited")
            valid=sign_event(event,self.agent_key)
            with self.assertRaises(ValueError):
                self.verify(db,sign_event(event,self.controller_key))
            with self.assertRaises(ValueError):
                self.verify(db,valid,expected_agent_id=None)
            with self.assertRaises(ValueError):
                self.verify(db,valid,expected_agent_id="agent-b")
            with self.assertRaises(ValueError):
                self.verify(db,valid,keys={**self.keys,("agent","controller-a","agent-b"):self.agent_key})
            with self.assertRaises(ValueError):
                self.verify(db,valid,keys={**self.keys,("agent","controller-a","agent-b"):self.agent_key+b"\0"})
            for bad in (self.event("controller","process-exited"), self.event("agent","dispatched"),
                        self.event(actor_id="controller-b"), self.event(version=True),
                        self.event(event_id=" x"), self.event(evidence_ref="foo\x00bar")):
                with self.subTest(bad=bad),self.assertRaises(ValueError):
                    sign_event(bad,self.controller_key)

    def test_freshness_and_strict_schema(self):
        with sqlite3.connect(":memory:") as db:
            initialize(db)
            old=sign_event(self.event(observed_ms=999),self.controller_key)
            future=sign_event(self.event(observed_ms=1101),self.controller_key)
            for envelope in (old,future):
                with self.assertRaises(ValueError):
                    self.verify(db,envelope)
            signed=sign_event(self.event(),self.controller_key)
            for malformed in (dict(signed,extra="unknown"),dict(signed,signature=[])):
                with self.assertRaises(ValueError):
                    self.verify(db,malformed)
            for kwargs in (dict(max_age_ms=True),dict(now_ms=0),dict(keys={})):
                with self.assertRaises(ValueError):
                    self.verify(db,signed,**kwargs)
            for value in (True,0,2**53):
                with self.assertRaises(ValueError):
                    request_id(dict(self.run_id,queue_id=value))
            with self.assertRaises(ValueError):
                request_id(dict(self.run_id,revision="main"))
            with self.assertRaises(ValueError):
                sign_event(self.event(),b"short")
            self.assertTrue(self.verify(db,signed)["authenticated"])


if __name__ == "__main__":
    unittest.main()
