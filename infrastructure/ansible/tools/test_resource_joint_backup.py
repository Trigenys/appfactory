import hashlib
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from resource_joint_audit import audit, audit_snapshot
from resource_joint_backup import qualify_frozen_copy
from resource_joint_reservation import initialize, reserve


def snapshot(path, incomplete=False):
    with closing(sqlite3.connect(path)) as db:
        initialize(db)
        reserve(db,"request","node",10,"period",20,100,100)
        if incomplete:
            db.execute("DELETE FROM joint_event")
            db.execute("UPDATE joint_shadow SET state='uncertain'")
            db.commit()
        return audit(db)["digest"]


def file_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


class BackupTest(unittest.TestCase):
    def test_verified_offline_copy(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp)
            source=directory/"source.db"
            destination=directory/"restored.db"
            expected=snapshot(source)
            before=file_hash(source)
            result=qualify_frozen_copy(source,destination,expected)
            self.assertTrue(result["published"])
            self.assertTrue(result["verified"])
            self.assertFalse(result["execution_authorized"])
            self.assertEqual(audit_snapshot(destination)["digest"],expected)
            self.assertEqual(file_hash(source),before)
            self.assertEqual(destination.stat().st_mode & 0o777,0o600)
            self.assertEqual(set(directory.iterdir()),{source,destination})

    def test_no_overwrite_or_alias(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp)
            source=directory/"source.db"
            expected=snapshot(source)
            destination=directory/"existing.db"
            destination.write_bytes(b"keep")
            self.assertEqual(qualify_frozen_copy(source,destination,expected)["reason"],"destination-exists")
            self.assertEqual(destination.read_bytes(),b"keep")
            self.assertEqual(qualify_frozen_copy(source,source,expected)["reason"],"destination-exists")
            destination.unlink()
            destination.symlink_to(directory/"missing.db")
            self.assertFalse(qualify_frozen_copy(source,destination,expected)["published"])
            self.assertTrue(destination.is_symlink())
            destination.unlink()
            real_link=__import__("os").link
            def race(src,dst):
                Path(dst).write_bytes(b"concurrent-owner")
                return real_link(src,dst)
            with patch("resource_joint_backup.os.link",side_effect=race):
                self.assertEqual(qualify_frozen_copy(source,destination,expected)["reason"],"destination-exists")
            self.assertEqual(destination.read_bytes(),b"concurrent-owner")
            self.assertEqual(set(directory.iterdir()),{source,destination})

    def test_wrong_digest_and_incomplete_history(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/"source.db"
            destination=Path(tmp)/"restore.db"
            expected=snapshot(source,True)
            self.assertEqual(qualify_frozen_copy(source,destination,"0"*64)["reason"],"source-digest-mismatch")
            self.assertEqual(qualify_frozen_copy(source,destination,None)["reason"],"invalid-expected-digest")
            result=qualify_frozen_copy(source,destination,expected)
            self.assertEqual(result["reason"],"incomplete-history")
            self.assertTrue(result["verification"]["equivalent"])
            self.assertFalse(result["verified"])
            self.assertFalse(destination.exists())
            self.assertEqual(set(Path(tmp).iterdir()),{source})

    def test_reject_wal_sidecar_without_touching_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/"source.db"
            destination=Path(tmp)/"restore.db"
            with closing(sqlite3.connect(source)) as db:
                initialize(db)
                reserve(db,"request","node",10,"period",20,100,100)
                expected=audit(db)["digest"]
                wal=Path(str(source)+"-wal")
                self.assertTrue(wal.exists())
                before=file_hash(wal)
                self.assertEqual(qualify_frozen_copy(source,destination,expected)["reason"],"source-not-frozen")
                self.assertEqual(file_hash(wal),before)
                self.assertFalse(destination.exists())
            destination_sidecar=Path(str(destination)+"-journal")
            destination_sidecar.write_bytes(b"keep")
            self.assertEqual(qualify_frozen_copy(source,destination,expected)["reason"],"destination-exists")
            self.assertEqual(destination_sidecar.read_bytes(),b"keep")

    def test_failed_verification_does_not_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/"source.db"
            destination=Path(tmp)/"restore.db"
            expected=snapshot(source)
            with patch("resource_joint_backup.verify_restore",return_value=dict(verified=False,equivalent=False)):
                result=qualify_frozen_copy(source,destination,expected)
            self.assertEqual(result["reason"],"restore-verification-failed")
            self.assertFalse(destination.exists())
            self.assertEqual(set(Path(tmp).iterdir()),{source})

    def test_source_drift_detected(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/"source.db"
            destination=Path(tmp)/"restore.db"
            expected=snapshot(source)
            def drift(db):
                report=audit(db)
                if not getattr(drift,"first",False):
                    drift.first=True
                    with closing(sqlite3.connect(source)) as changed:
                        changed.execute("UPDATE joint_shadow SET cost=21")
                        changed.commit()
                return report
            with patch("resource_joint_backup.audit",side_effect=drift):
                result=qualify_frozen_copy(source,destination,expected)
            self.assertEqual(result["reason"],"source-changed")
            self.assertFalse(destination.exists())

    def test_directory_sync_failure_reports_publication_uncertain(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/"source.db"
            destination=Path(tmp)/"restore.db"
            expected=snapshot(source)
            with patch("resource_joint_backup.os.fsync",side_effect=[None,OSError("fixture")]):
                result=qualify_frozen_copy(source,destination,expected)
            self.assertTrue(result["published"])
            self.assertFalse(result["verified"])
            self.assertEqual(result["reason"],"publication-durability-unknown")
            self.assertEqual(audit_snapshot(destination)["digest"],expected)
