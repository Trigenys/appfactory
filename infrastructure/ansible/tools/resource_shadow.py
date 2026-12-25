"""Simulation only: use a dedicated in-memory ledger, never a live authority."""
import sqlite3
from resource_decision import plan
from resource_reservation import initialize,reserve

def simulate(samples,policies,jobs,*,now_ns):
    decision=plan(samples,policies,jobs,now_ns=now_ns)
    by_id={j["id"]:j for j in jobs}
    reservations={}
    db=sqlite3.connect(":memory:")
    try:
        initialize(db)
        for job,node in decision["placement"].items():
            j=by_id[job]
            amount=max(j["memory"],j.get("predicted_bytes") or 0)
            reservations[job]=reserve(db,job,node,amount,decision["capacity_bytes"][node])
    finally:
        db.close()
    return dict(decision,simulated_reservations=reservations,
                execution_authorized=False)
