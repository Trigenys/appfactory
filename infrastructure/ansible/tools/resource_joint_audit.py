"""Read-only consistency audit and restore comparison for frozen shadow snapshots.

No repair, authority, authenticity or live failover decision is provided. Use
SQLite's backup API to produce coherent snapshots; copying a WAL database file
without its committed WAL can silently omit data.
"""
import hashlib
import json
from pathlib import Path
import sqlite3

from resource_joint_reservation import _ALLOWED, _evidence, _identifier


def _amount(value, minimum=0):
    return type(value) is int and minimum <= value < 2**53


def audit(db):
    """Inspect a consistent read transaction, leaving an idle connection idle."""
    if db.in_transaction:
        raise ValueError("audit requires an idle connection")
    issues = []
    incomplete = set()

    def flag(code, request_id=None):
        issues.append({"code": code, "request_id": request_id})

    def report(digest=None, counts=None, accounting=None):
        consistent = not issues
        return dict(consistent=consistent,
                    history_complete=consistent and not incomplete,
                    incomplete_history_count=len(incomplete),
                    issues=issues, counts=counts, digest=digest,
                    accounting=accounting if consistent else None,
                    execution_authorized=False)

    try:
        db.execute("BEGIN")
        if [tuple(row) for row in db.execute("PRAGMA integrity_check")] != [("ok",)]:
            flag("sqlite-integrity")
            return report()
        reservations = [tuple(row) for row in db.execute(
            "SELECT id,node,memory,budget,cost,released,state FROM joint_shadow ORDER BY id")]
        settlements = [tuple(row) for row in db.execute(
            "SELECT id,actual,evidence FROM joint_settlement ORDER BY id")]
        events = [tuple(row) for row in db.execute(
            "SELECT seq,request_id,event_id,state,evidence FROM joint_event ORDER BY seq")]
        digest = hashlib.sha256(json.dumps(
            ["joint-shadow-audit-v1", reservations, settlements, events],
            ensure_ascii=True, separators=(",", ":")).encode()).hexdigest()
        by_id, by_settlement, by_events = {}, {}, {}
        for request_id,node,memory,budget,cost,released,state in reservations:
            if request_id in by_id:
                flag("duplicate-reservation",request_id)
            by_id[request_id] = (released,state)
            if not all(_identifier(x) for x in (request_id,node,budget)) or not _amount(memory,1) or not _amount(cost):
                flag("invalid-reservation",request_id)
            if state not in {"reserved","dispatched","running","uncertain","cancelled","settled"} or type(released) is not int or released != int(state in {"cancelled","settled"}):
                flag("invalid-release-state",request_id)
        for request_id,actual,evidence in settlements:
            if request_id in by_settlement:
                flag("duplicate-settlement",request_id)
            by_settlement[request_id] = (actual,evidence)
            if not _amount(actual) or not _evidence(evidence):
                flag("invalid-settlement",request_id)
            if request_id not in by_id:
                flag("orphan-settlement",request_id)
        event_keys = set()
        last_seq = 0
        for seq,request_id,event_id,state,evidence in events:
            if type(seq) is not int or seq <= last_seq:
                flag("invalid-event-sequence",request_id)
            if type(seq) is int:
                last_seq = seq
            if not _identifier(request_id) or not _identifier(event_id) or not _evidence(evidence):
                flag("invalid-event",request_id)
            key = (request_id,event_id)
            if key in event_keys:
                flag("duplicate-event",request_id)
            event_keys.add(key)
            if request_id not in by_id:
                flag("orphan-event",request_id)
            by_events.setdefault(request_id,[]).append((event_id,state,evidence))
        for request_id,(_,recorded) in by_id.items():
            history = by_events.get(request_id,[])
            settlement = by_settlement.get(request_id)
            if (recorded == "settled") != (settlement is not None):
                flag("settlement-state-mismatch",request_id)
            if history and history[0][0] == "@reserve":
                current = "reserved"
                if history[0][1:] != ("reserved","joint reservation"):
                    flag("invalid-reserve-event",request_id)
                history = history[1:]
            else:
                # R16 had no transition history; migrated active rows were
                # uncertain and migrated released rows settled. Missing starts
                # cannot be distinguished from lost R17 evidence.
                incomplete.add(request_id)
                current = "settled" if not history and recorded == "settled" else "uncertain"
            for event_id,target,evidence in history:
                if event_id == "@settle":
                    if current not in {"dispatched","running","uncertain"} or target != "settled":
                        flag("invalid-terminal-transition",request_id)
                    if settlement is None or evidence != settlement[1]:
                        flag("settlement-evidence-mismatch",request_id)
                elif not isinstance(event_id,str) or event_id.startswith("@") or target not in _ALLOWED.get(current,set()):
                    flag("illegal-transition",request_id)
                current = target
            if current != recorded:
                flag("event-state-mismatch",request_id)
        accounting = None
        if not issues:
            memory_by_node, reserved_by_budget, actual_by_budget = {}, {}, {}
            for request_id,node,memory,budget,cost,released,state in reservations:
                if not released:
                    memory_by_node[node] = memory_by_node.get(node,0)+memory
                    reserved_by_budget[budget] = reserved_by_budget.get(budget,0)+cost
                if state == "settled":
                    actual_by_budget[budget] = actual_by_budget.get(budget,0)+by_settlement[request_id][0]
            accounting = dict(memory_by_node=memory_by_node,
                              reserved_cost_by_budget=reserved_by_budget,
                              actual_cost_by_budget=actual_by_budget)
        return report(digest, dict(reservations=len(reservations),settlements=len(settlements),events=len(events)),
                      accounting)
    except (sqlite3.Error, ValueError, TypeError, OverflowError):
        flag("unreadable-or-invalid-ledger")
        return report()
    finally:
        if db.in_transaction:
            db.rollback()


def audit_snapshot(path):
    """Open an existing local SQLite snapshot read-only (never create a DB)."""
    try:
        db = sqlite3.connect(Path(path).resolve(strict=True).as_uri()+"?mode=ro",uri=True)
    except (OSError, sqlite3.Error, ValueError):
        return dict(consistent=False,history_complete=False,incomplete_history_count=0,
                    issues=[dict(code="snapshot-unavailable",request_id=None)],counts=None,accounting=None,
                    digest=None,execution_authorized=False)
    try:
        return audit(db)
    finally:
        db.close()


def verify_restore(expected_digest, restored_path):
    """Compare to a previously recorded, independently trusted audit digest.

    Equal digest proves only equivalence of the selected rows. Incomplete
    legacy history cannot pass full verification and should be reconciled.
    """
    result = audit_snapshot(restored_path)
    equivalent = (isinstance(expected_digest,str) and len(expected_digest)==64
                  and result["consistent"] and expected_digest==result["digest"])
    return dict(equivalent=equivalent,
                verified=equivalent and result["history_complete"],
                audit=result,execution_authorized=False)
