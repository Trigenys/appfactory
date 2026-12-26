"""Experimental durable reservation ledger; no dispatch authority."""
_ALLOWED = {
    "reserved": {"dispatched", "cancelled"},
    "dispatched": {"running", "uncertain"},
    "running": {"uncertain"},
    "uncertain": {"running"},
}

def initialize(db):
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS joint_shadow (
            id TEXT PRIMARY KEY, node TEXT NOT NULL, memory INTEGER NOT NULL,
            budget TEXT NOT NULL, cost INTEGER NOT NULL,
            released INTEGER NOT NULL DEFAULT 0 CHECK(released IN (0,1)))""")
        db.execute("""CREATE TABLE IF NOT EXISTS joint_settlement (
            id TEXT PRIMARY KEY, actual INTEGER NOT NULL, evidence TEXT NOT NULL)""")
        if "state" not in {r[1] for r in db.execute("PRAGMA table_info(joint_shadow)")}:
            db.execute("""ALTER TABLE joint_shadow ADD COLUMN state TEXT NOT NULL
                DEFAULT 'uncertain' CHECK(state IN
                ('reserved','dispatched','running','uncertain','cancelled','settled'))""")
            # R16 has no dispatch history; never assume legacy active work is safe to cancel.
            db.execute("UPDATE joint_shadow SET state='settled' WHERE released=1")
        db.execute("""CREATE TABLE IF NOT EXISTS joint_event (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL,
            event_id TEXT NOT NULL, state TEXT NOT NULL, evidence TEXT NOT NULL,
            UNIQUE(request_id,event_id))""")
        mismatch = db.execute("""SELECT j.id FROM joint_shadow j
            LEFT JOIN joint_settlement s ON s.id=j.id
            WHERE (j.state IN ('cancelled','settled')) != j.released
               OR (j.state='settled') != (s.id IS NOT NULL) LIMIT 1""").fetchone()
        orphan = db.execute("""SELECT s.id FROM joint_settlement s
            LEFT JOIN joint_shadow j ON j.id=s.id WHERE j.id IS NULL LIMIT 1""").fetchone()
        if mismatch or orphan:
            raise ValueError("inconsistent lifecycle/settlement")

def _identifier(value):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= 128

def _evidence(value):
    return isinstance(value, str) and bool(value.strip()) and len(value) <= 256

def status(db, request_id):
    """Return the recorded state; an absent ID is not an authorization."""
    row = db.execute("SELECT state FROM joint_shadow WHERE id=?", (request_id,)).fetchone()
    return row[0] if row else None

def transition(db, request_id, event_id, target, evidence):
    """Persist a shadow transition; never dispatch or retry external work here.

    Replays return 'existing', even when later events advanced the state.
    A caller must not treat this or 'applied' as external execution authority.
    """
    if not _identifier(request_id) or not _identifier(event_id) or event_id.startswith("@"):
        raise ValueError("invalid event identity")
    if target not in ("dispatched", "running", "uncertain", "cancelled") or not _evidence(evidence):
        raise ValueError("invalid transition")
    with db:
        db.execute("BEGIN IMMEDIATE")
        current = status(db, request_id)
        if current is None:
            raise ValueError("unknown reservation")
        prior = db.execute("SELECT state,evidence FROM joint_event WHERE request_id=? AND event_id=?",
                           (request_id, event_id)).fetchone()
        if prior is not None:
            if tuple(prior) != (target, evidence):
                raise ValueError("conflicting event replay")
            return "existing"
        if target not in _ALLOWED.get(current, set()):
            raise ValueError("illegal lifecycle transition")
        db.execute("INSERT INTO joint_event(request_id,event_id,state,evidence) VALUES(?,?,?,?)",
                   (request_id, event_id, target, evidence))
        db.execute("UPDATE joint_shadow SET state=?,released=? WHERE id=?",
                   (target, int(target == "cancelled"), request_id))
        return "applied"

def reserve(db, request_id, node, memory, budget, cost, memory_limit, budget_limit):
    # Budget identifies one pre-reconciled currency/period envelope.
    # Costs use integer minor units; limits must come from a trusted authority.
    if any(not _identifier(x) for x in (request_id,node,budget)):
        raise ValueError("invalid identity")
    if any(type(x) is not int or not 0<=x<2**53 for x in (memory,cost,memory_limit,budget_limit)) or memory==0:
        raise ValueError("invalid amount")
    with db:
        db.execute("BEGIN IMMEDIATE")
        old=db.execute("SELECT node,memory,budget,cost,released FROM joint_shadow WHERE id=?",(request_id,)).fetchone()
        if old is not None:
            if tuple(old[:4])!=(node,memory,budget,cost):
                raise ValueError("conflicting replay")
            return "released" if old[4] else "existing"
        used_memory=sum(r[0] for r in db.execute("SELECT memory FROM joint_shadow WHERE node=? AND released=0",(node,)))
        used_budget=sum(r[0] for r in db.execute("SELECT cost FROM joint_shadow WHERE budget=? AND released=0",(budget,)))
        used_budget+=sum(r[0] for r in db.execute("SELECT s.actual FROM joint_settlement s JOIN joint_shadow j ON s.id=j.id WHERE j.budget=?",(budget,)))
        if used_memory+memory>memory_limit:
            return "memory-denied"
        if used_budget+cost>budget_limit:
            return "budget-denied"
        db.execute("INSERT INTO joint_shadow(id,node,memory,budget,cost,state) VALUES(?,?,?,?,?,'reserved')",(request_id,node,memory,budget,cost))
        db.execute("INSERT INTO joint_event(request_id,event_id,state,evidence) VALUES(?,'@reserve','reserved','joint reservation')",(request_id,))
        return "reserved"

def settle(db, request_id, actual, evidence):
    """Shadow-only: record caller-attested termination and final cost atomically.

    Actual overruns are retained. Evidence authentication is outside this ledger.
    """
    if not _identifier(request_id) or type(actual) is not int or not 0 <= actual < 2**53 or not _evidence(evidence):
        raise ValueError("invalid settlement")
    with db:
        db.execute("BEGIN IMMEDIATE")
        current = status(db, request_id)
        if current is None:
            raise ValueError("unknown reservation")
        prior = db.execute("SELECT actual,evidence FROM joint_settlement WHERE id=?", (request_id,)).fetchone()
        if prior is not None:
            if tuple(prior) != (actual,evidence) or current != "settled":
                raise ValueError("conflicting settlement")
            return "existing"
        if current not in {"dispatched", "running", "uncertain"}:
            raise ValueError("illegal settlement")
        db.execute("INSERT INTO joint_settlement VALUES(?,?,?)", (request_id,actual,evidence))
        db.execute("INSERT INTO joint_event(request_id,event_id,state,evidence) VALUES(?,'@settle','settled',?)",
                   (request_id,evidence))
        db.execute("UPDATE joint_shadow SET released=1,state='settled' WHERE id=?", (request_id,))
        return "settled"
