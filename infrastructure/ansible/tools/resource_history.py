"""SQLite shadow-mode history; no scheduling or remote trust implied."""
import math
import sqlite3

def initialize(db):
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    db.execute("""CREATE TABLE IF NOT EXISTS samples (
        node TEXT NOT NULL, observed_ns INTEGER NOT NULL,
        available_bytes INTEGER NOT NULL, disk_free_bytes INTEGER NOT NULL,
        memory_psi REAL NOT NULL, cpu_psi REAL NOT NULL, io_psi REAL NOT NULL,
        PRIMARY KEY(node, observed_ns)) WITHOUT ROWID""")
    db.commit()

def append(db, node, observed_ns, sample, *, now_ns, max_age_ns, retention_ns, max_rows):
    if not isinstance(node, str) or not node or len(node)>128:
        raise ValueError("invalid node")
    if any(type(x) is not int or x<=0 for x in (observed_ns, now_ns, max_age_ns, retention_ns, max_rows)):
        raise ValueError("invalid history bounds")
    if not 0 <= now_ns-observed_ns <= min(max_age_ns, retention_ns):
        raise ValueError("stale or future sample")
    sizes = [sample[k] for k in ("available_bytes","disk_free_bytes")]
    pressures = [sample[k] for k in ("memory_psi","cpu_psi","io_psi")]
    if any(type(x) is not int or not 0<=x<2**63 for x in sizes):
        raise ValueError("invalid bytes")
    if any(type(x) not in (int,float) or not math.isfinite(x) or not 0<=x<=100 for x in pressures):
        raise ValueError("invalid pressure")
    row = (node, observed_ns, *sizes, *pressures)
    with db:
        db.execute("BEGIN IMMEDIATE")
        old = db.execute("SELECT * FROM samples WHERE node=? AND observed_ns=?",row[:2]).fetchone()
        if old is not None and tuple(old)!=row:
            raise ValueError("conflicting sample identity")
        if old is None:
            db.execute("INSERT INTO samples VALUES (?,?,?,?,?,?,?)",row)
        db.execute("DELETE FROM samples WHERE observed_ns < ?",(now_ns-retention_ns,))
        db.execute("""DELETE FROM samples WHERE (node,observed_ns) IN
            (SELECT node,observed_ns FROM samples ORDER BY observed_ns DESC,node DESC LIMIT -1 OFFSET ?)""",(max_rows,))
    return old is None

def recent(db,node,limit):
    if type(limit) is not int or not 1<=limit<=10000:
        raise ValueError("invalid query limit")
    rows=db.execute("SELECT * FROM samples WHERE node=? ORDER BY observed_ns DESC LIMIT ?",(node,limit)).fetchall()
    return list(reversed(rows))
