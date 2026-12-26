import sqlite3
import tempfile
import unittest
from pathlib import Path

from resource_joint_audit import audit, audit_snapshot, verify_restore
from resource_joint_reservation import initialize, reserve, settle, transition


def fixture(db):
    initialize(db)
    for request_id in ("active","cancelled","settled"):
        reserve(db,request_id,"node",10,"period",10,100,100)
    transition(db,"active","d","dispatched","fixture")
    transition(db,"active","u","uncertain","fixture")
    transition(db,"cancelled","c","cancelled","fixture")
    transition(db,"settled","d","dispatched","fixture")
    transition(db,"settled","r","running","fixture")
    settle(db,"settled",12,"terminal-fixture")


class AuditTest(unittest.TestCase):
    def test_clean_and_non_mutating(self):
        with sqlite3.connect(":memory:") as db:
            fixture(db)
            before=list(db.iterdump())
            changes=db.total_changes
            report=audit(db)
            self.assertTrue(report["consistent"])
            self.assertTrue(report["history_complete"])
            self.assertFalse(report["execution_authorized"])
            self.assertEqual(report["counts"],dict(reservations=3,settlements=1,events=9))
            self.assertEqual(report["accounting"],dict(memory_by_node={"node":10},
                    reserved_cost_by_budget={"period":10},actual_cost_by_budget={"period":12}))
            self.assertEqual(report,audit(db))
            self.assertEqual(db.total_changes,changes)
            self.assertFalse(db.in_transaction)
            self.assertEqual(before,list(db.iterdump()))

    def test_tampering_is_detected(self):
        for sql,code in (
            ("UPDATE joint_shadow SET state='running' WHERE id='active'","event-state-mismatch"),
            ("UPDATE joint_shadow SET released=1 WHERE id='active'","invalid-release-state"),
            ("UPDATE joint_shadow SET memory=-1 WHERE id='active'","invalid-reservation"),
            ("DELETE FROM joint_settlement WHERE id='settled'","settlement-state-mismatch"),
            ("UPDATE joint_settlement SET evidence='changed' WHERE id='settled'","settlement-evidence-mismatch"),
            ("INSERT INTO joint_settlement VALUES('missing',10,'evidence')","orphan-settlement"),
            ("INSERT INTO joint_event(request_id,event_id,state,evidence) VALUES('missing','x','running','evidence')","orphan-event"),
            ("INSERT INTO joint_event(request_id,event_id,state,evidence) VALUES('cancelled','x','running','evidence')","illegal-transition"),
            ("UPDATE joint_event SET evidence='changed' WHERE request_id='active' AND event_id='@reserve'","invalid-reserve-event"),
        ):
            with self.subTest(sql=sql), sqlite3.connect(":memory:") as db:
                fixture(db)
                db.execute(sql)
                db.commit()
                report=audit(db)
                self.assertFalse(report["consistent"])
                self.assertFalse(report["history_complete"])
                self.assertIn(code,{issue["code"] for issue in report["issues"]})

    def test_incomplete_legacy_or_missing_start(self):
        with sqlite3.connect(":memory:") as db:
            fixture(db)
            db.execute("DELETE FROM joint_event WHERE request_id='settled'")
            db.commit()
            report=audit(db)
            self.assertTrue(report["consistent"])
            self.assertFalse(report["history_complete"])
            self.assertEqual(report["incomplete_history_count"],1)
            db.execute("DELETE FROM joint_event WHERE request_id='cancelled'")
            db.commit()
            self.assertFalse(audit(db)["consistent"])

    def test_restore_and_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/"source.db"
            destination=Path(tmp)/"restored.db"
            with sqlite3.connect(source) as db:
                fixture(db)
                before=audit(db)
                with sqlite3.connect(destination) as restored:
                    db.backup(restored)
            verified=verify_restore(before["digest"],destination)
            self.assertTrue(verified["verified"])
            self.assertFalse(verified["execution_authorized"])
            self.assertFalse(verify_restore("0"*64,destination)["equivalent"])
            with sqlite3.connect(destination) as db:
                db.execute("UPDATE joint_shadow SET cost=11 WHERE id='active'")
                db.commit()
            # Structurally valid drift must fail digest comparison.
            self.assertTrue(audit_snapshot(destination)["consistent"])
            self.assertFalse(verify_restore(before["digest"],destination)["verified"])
            missing=Path(tmp)/"missing.db"
            self.assertFalse(audit_snapshot(missing)["consistent"])
            self.assertFalse(missing.exists())
            empty=Path(tmp)/"empty.db"
            with sqlite3.connect(empty):
                pass
            self.assertFalse(audit_snapshot(empty)["consistent"])

    def test_active_transaction_is_not_rolled_back(self):
        with sqlite3.connect(":memory:") as db:
            fixture(db)
            db.execute("UPDATE joint_shadow SET cost=11 WHERE id='active'")
            with self.assertRaises(ValueError):
                audit(db)
            self.assertTrue(db.in_transaction)
            self.assertEqual(db.execute("SELECT cost FROM joint_shadow WHERE id='active'").fetchone()[0],11)
            db.rollback()
