"""Single SQLite authority, shadow only. No automatic expiry or execution."""
def initialize(db):
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    db.execute("""CREATE TABLE IF NOT EXISTS reservations (
        id TEXT PRIMARY KEY, node TEXT NOT NULL, bytes INTEGER NOT NULL,
        released INTEGER NOT NULL DEFAULT 0 CHECK(released IN (0,1)))""")
    db.commit()

def reserve(db, request_id, node, requested, capacity):
    # Capacity must be supplied by a trusted admission authority, net of safety reserve.
    if any(not isinstance(x,str) or not x or len(x)>128 for x in (request_id,node)):
        raise ValueError("invalid identity")
    if type(requested) is not int or type(capacity) is not int or not 0<requested<2**53 or not 0<=capacity<2**53:
        raise ValueError("invalid capacity")
    with db:
        db.execute("BEGIN IMMEDIATE")
        old=db.execute("SELECT node,bytes,released FROM reservations WHERE id=?",(request_id,)).fetchone()
        if old is not None:
            if tuple(old[:2])!=(node,requested):
                raise ValueError("conflicting reservation")
            return "released" if old[2] else "existing"
        used=sum(r[0] for r in db.execute("SELECT bytes FROM reservations WHERE node=? AND released=0",(node,)))
        if used+requested>capacity:
            return "denied"
        db.execute("INSERT INTO reservations(id,node,bytes) VALUES(?,?,?)",(request_id,node,requested))
        return "reserved"

def release(db,request_id):
    # Caller must independently establish workload termination.
    with db:
        db.execute("BEGIN IMMEDIATE")
        return db.execute("UPDATE reservations SET released=1 WHERE id=? AND released=0",(request_id,)).rowcount==1
