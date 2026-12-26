"""Offline shadow snapshot copy qualification; never a live backup or failover.

Only use already-frozen, operator-local snapshots. A WAL/journal/SHM sidecar
means the snapshot is not qualified for this offline tool; acquire a coherent
snapshot separately. The caller supplies an independently recorded R20 digest.
Publication requires a destination directory controlled by the operator.
"""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import stat
import tempfile

from resource_joint_audit import audit, verify_restore


def _sidecars(path):
    return any(os.path.lexists(str(path)+suffix) for suffix in ("-wal","-shm","-journal"))


def _identity(path):
    info=path.stat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("not a regular snapshot")
    return info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_ctime_ns


def qualify_frozen_copy(source_path, destination_path, expected_digest):
    """Create a private, verified copy, with no overwrites or live authority.

    The source must be genuinely frozen throughout. File identity and audit
    comparisons detect ordinary changes, not hostile concurrent replacement.
    An incomplete history may be equivalent but cannot publish as verified.
    """
    temp=None
    linked=False
    verification=None

    def result(reason, *, verified=False):
        return dict(published=linked,verified=verified,reason=reason,
                    verification=verification,execution_authorized=False)

    if not isinstance(expected_digest,str) or len(expected_digest)!=64 or any(c not in "0123456789abcdef" for c in expected_digest):
        return result("invalid-expected-digest")
    try:
        source=Path(source_path).resolve(strict=True)
        raw_destination=Path(destination_path)
        destination=raw_destination.parent.resolve(strict=True)/raw_destination.name
        before=_identity(source)
        if os.path.lexists(destination) or _sidecars(destination):
            return result("destination-exists")
        if _sidecars(source):
            return result("source-not-frozen")
        # Immutable SQLite mode prevents SQLite from creating source sidecars.
        # This is safe only for the already-frozen inputs required above.
        with closing(sqlite3.connect(source.as_uri()+"?mode=ro&immutable=1",uri=True)) as original:
            initial=audit(original)
            if not initial["consistent"] or initial["digest"]!=expected_digest:
                return result("source-digest-mismatch")
            fd,tempname=tempfile.mkstemp(prefix=".iro-copy-",suffix=".db",dir=destination.parent)
            temp=Path(tempname)
            os.close(fd)
            with closing(sqlite3.connect(temp)) as copied:
                original.backup(copied)
                mode=copied.execute("PRAGMA journal_mode=DELETE").fetchone()[0]
                if mode!="delete":
                    return result("destination-not-frozen")
            last=audit(original)
        if _identity(source)!=before or _sidecars(source) or last!=initial:
            return result("source-changed")
        if _sidecars(temp):
            return result("destination-not-frozen")
        verification=verify_restore(expected_digest,temp)
        if not verification["verified"]:
            return result("incomplete-history" if verification["equivalent"] else "restore-verification-failed")
        with temp.open("rb") as file:
            os.fsync(file.fileno())
        if os.path.lexists(destination) or _sidecars(destination):
            return result("destination-exists")
        # Atomic publication without replacing any destination, including
        # one created after the explicit existence check.
        os.link(temp,destination)
        linked=True
        temp.unlink()
        temp=None
        fd=os.open(destination.parent,os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        return result("verified",verified=True)
    except FileExistsError:
        return result("destination-exists")
    except (OSError,sqlite3.Error,ValueError,TypeError):
        return result("publication-durability-unknown" if linked else "copy-failed")
    finally:
        if temp is not None:
            # Private temporary sibling only; never remove any destination.
            for path in (temp,Path(str(temp)+"-wal"),Path(str(temp)+"-shm"),Path(str(temp)+"-journal")):
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass
