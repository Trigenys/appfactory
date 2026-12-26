"""Experimental single-writer joint reservation ledger; no dispatch authority."""
def initialize(db):
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    db.execute("""CREATE TABLE IF NOT EXISTS joint_shadow (
        id TEXT PRIMARY KEY, node TEXT NOT NULL, memory INTEGER NOT NULL,
        budget TEXT NOT NULL, cost INTEGER NOT NULL,
        released INTEGER NOT NULL DEFAULT 0 CHECK(released IN (0,1)))""")
    db.commit()

def reserve(db, request_id, node, memory, budget, cost, memory_limit, budget_limit):
    # Budget identifies one pre-reconciled currency/period envelope.
    # Costs use integer minor units; limits must come from a trusted authority.
    if any(not isinstance(x,str) or not x or len(x)>128 for x in (request_id,node,budget)):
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
        if used_memory+memory>memory_limit:
            return "memory-denied"
        if used_budget+cost>budget_limit:
            return "budget-denied"
        db.execute("INSERT INTO joint_shadow(id,node,memory,budget,cost) VALUES(?,?,?,?,?)",(request_id,node,memory,budget,cost))
        return "reserved"
# No release API: settlement and termination must be reconciled separately.
