"""Private, local shadow learning from explicitly scoped workload peak evidence.

RAIDER Learn: River's progressive validation and Kubernetes VPA's scoped
historical recommendations are useful patterns; no new dependency/collector.
https://github.com/online-ml/river/blob/main/river/evaluate/progressive_validation.py
https://github.com/kubernetes/autoscaler/blob/master/vertical-pod-autoscaler/docs/components.md
Adapt existing history, RollingPeak, and read-only decision contracts.
Host memory samples are never transformed into per-workload peak labels.
Caller-supplied identities and evidence are not authenticated by this module.
"""
import hashlib
import json
import math

import resource_history
from resource_decision import plan
from resource_placement import validate_jobs
from resource_prediction import RollingPeak

MAX_PEAK = 10**12  # Same integer domain as placement.
MAX_TIME = 2**63 - 1


def _identity(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 128:
        raise ValueError("invalid workload identity")
    return value


def _scope(tenant, workload, profile):
    return tuple(_identity(x) for x in (tenant, workload, profile))


def _positive_time(value):
    if type(value) is not int or not 0 < value <= MAX_TIME:
        raise ValueError("invalid time/bounds")
    return value


def initialize(db):
    resource_history.initialize(db)
    db.execute("""CREATE TABLE IF NOT EXISTS workload_peak (
        tenant TEXT NOT NULL, workload TEXT NOT NULL, profile TEXT NOT NULL,
        run_id TEXT NOT NULL, completed_ns INTEGER NOT NULL, recorded_ns INTEGER NOT NULL,
        peak_bytes INTEGER NOT NULL CHECK(peak_bytes >= 0),
        kind TEXT NOT NULL CHECK(kind IN ('complete','censored')),
        evidence_id TEXT NOT NULL,
        PRIMARY KEY(tenant, workload, profile, run_id)
    ) WITHOUT ROWID""")
    db.execute("""CREATE INDEX IF NOT EXISTS workload_peak_chronology
        ON workload_peak (tenant, workload, profile, completed_ns DESC, run_id DESC)""")
    db.commit()


def record_peak(db, tenant, workload, profile, run_id, completed_ns, peak_bytes,
                kind, evidence_id, *, now_ns, retention_ns, max_rows):
    """Record completed observations or censored lower bounds, never pending runs.

    Profile identifies a comparable workload/runtime configuration. Retention is
    scoped, so another tenant cannot evict these rows by filling its own history.
    Pruning bounds each scope, not the entire database; global quotas and source
    authentication are separate unqualified operational concerns. Replays do
    not change recorded time. A pruned record has no retained replay guarantee.
    """
    key = (*_scope(tenant, workload, profile), _identity(run_id))
    _identity(evidence_id)
    for value in (completed_ns, now_ns, retention_ns):
        _positive_time(value)
    if type(max_rows) is not int or not 1 <= max_rows <= 10000:
        raise ValueError("invalid retention row bound")
    if not 0 <= now_ns - completed_ns <= retention_ns:
        raise ValueError("future or expired completion")
    if type(peak_bytes) is not int or not 0 <= peak_bytes <= MAX_PEAK:
        raise ValueError("invalid peak")
    if kind not in ("complete", "censored"):
        raise ValueError("invalid peak kind")
    with db:
        db.execute("BEGIN IMMEDIATE")
        old = db.execute("""SELECT completed_ns,peak_bytes,kind,evidence_id
            FROM workload_peak WHERE tenant=? AND workload=? AND profile=? AND run_id=?""",
            key).fetchone()
        if old is not None:
            if tuple(old) != (completed_ns, peak_bytes, kind, evidence_id):
                raise ValueError("conflicting peak replay")
            return False
        db.execute("INSERT INTO workload_peak VALUES(?,?,?,?,?,?,?,?,?)",
                   (*key, completed_ns, now_ns, peak_bytes, kind, evidence_id))
        db.execute("""DELETE FROM workload_peak WHERE tenant=? AND workload=? AND profile=?
            AND completed_ns < ?""", (*key[:3], now_ns-retention_ns))
        db.execute("""DELETE FROM workload_peak WHERE tenant=? AND workload=? AND profile=?
            AND run_id IN (SELECT run_id FROM workload_peak
                WHERE tenant=? AND workload=? AND profile=?
                ORDER BY completed_ns DESC,run_id DESC LIMIT -1 OFFSET ?)""",
            (*key[:3], *key[:3], max_rows))
        return True


def forecast(db, tenant, workload, profile, declared_bytes, *, now_ns,
             max_age_ns, window=50, minimum=10, quantile=.95):
    """As-of forecast from fresh, already-recorded observations in one scope.

    A recent censored observation in the model window prevents extrapolation.
    Prediction is an uncalibrated estimate, not a safety bound or guarantee.
    Retention means this is not an archival reconstruction of old decisions.
    """
    scope = _scope(tenant, workload, profile)
    for value in (now_ns, max_age_ns):
        _positive_time(value)
    if type(declared_bytes) is not int or not 0 < declared_bytes <= MAX_PEAK:
        raise ValueError("invalid declared bytes")
    if type(quantile) not in (float, int) or not math.isfinite(quantile):
        raise ValueError("invalid quantile")
    model = RollingPeak(window=window, minimum=minimum, quantile=quantile)
    latest = db.execute("""SELECT run_id,completed_ns,recorded_ns,peak_bytes,kind,evidence_id
        FROM workload_peak WHERE tenant=? AND workload=? AND profile=?
        AND completed_ns<? AND recorded_ns<=?
        ORDER BY completed_ns DESC,run_id DESC LIMIT ?""", (*scope, now_ns, now_ns, window)).fetchall()
    rows = [tuple(r) for r in reversed(latest) if now_ns-r[1] <= max_age_ns]
    censored = sum(r[4] == "censored" for r in rows)
    if censored:
        state = "censored"
    elif not rows and latest:
        state = "stale"
    elif len(rows) < minimum:
        state = "cold-start"
    else:
        state = "learned"
    predicted = None
    if state == "learned":
        for row in rows:
            model.learn(row[3])
        predicted = model.predict()
    payload = [scope, rows, now_ns, max_age_ns, window, minimum, quantile]
    provenance = hashlib.sha256(json.dumps(payload, separators=(",", ":")).encode()).hexdigest()
    return dict(state=state, predicted_bytes=predicted,
                effective_bytes=max(declared_bytes, predicted or 0),
                model="rolling-peak-v1", uncertainty="uncalibrated",
                sample_count=len(rows), censored_count=censored,
                complete_count=len(rows)-censored,
                maximum_observed_bytes=max((r[3] for r in rows), default=None),
                evidence_ids=[r[5] for r in rows], provenance_sha256=provenance,
                oldest_completion_ns=rows[0][1] if rows else None,
                newest_completion_ns=latest[0][1] if latest else None,
                as_of_ns=now_ns, max_age_ns=max_age_ns, window=window,
                minimum=minimum, quantile=quantile, execution_authorized=False)


def prepare_from_history(db, tenant, policies, jobs, *, now_ns, max_age_ns,
                      window=50, minimum=10, quantile=.95, allow_declared_only=False):
    """Join latest per-node telemetry to scoped learned workload predictions.

    Single tenant per call; this is not an authentication boundary. A fresh
    model is required unless the caller explicitly opts for declared-only
    cold/stale fallback. Censored histories are always deferred. No reservation,
    state mutation, or dispatch is performed; current capacity can race.
    """
    tenant = _identity(tenant)
    _positive_time(now_ns)
    _positive_time(max_age_ns)
    if type(allow_declared_only) is not bool:
        raise ValueError("invalid fallback policy")
    if not isinstance(policies, dict) or not isinstance(jobs, list):
        raise ValueError("invalid problem")
    if len(policies)>100 or any(not isinstance(n,str) or not n for n in policies):
        raise ValueError("invalid inventory")
    validate_jobs(policies, jobs)
    # Validate model configuration even when the job list is empty.
    if type(quantile) not in (int, float) or not math.isfinite(quantile):
        raise ValueError("invalid quantile")
    RollingPeak(window=window, minimum=minimum, quantile=quantile)
    learned, blocked, candidates, samples = {}, {}, [], {}
    with db:
        db.execute("BEGIN")  # One read snapshot of workload + node histories.
        for j in jobs:
            if "predicted_bytes" in j or ("tenant" in j and j["tenant"] != tenant):
                raise ValueError("untrusted prediction or cross-tenant job")
            j_id = j["id"]
            evidence = forecast(db, tenant, j["workload"], j["profile"], j["memory"],
                now_ns=now_ns, max_age_ns=max_age_ns, window=window,
                minimum=minimum, quantile=quantile)
            learned[j_id] = evidence
            state = evidence["state"]
            if state == "censored" or (state != "learned" and not allow_declared_only):
                blocked[j_id] = state
                continue
            candidates.append(dict(j, predicted_bytes=evidence["predicted_bytes"]))
        for node in policies:
            recent = resource_history.recent(db, node, 1)
            if not recent:
                continue
            _, observed, memory, disk, mem_psi, cpu_psi, io_psi = recent[-1]
            # Future last samples are not a basis for choosing an older sample.
            if observed > now_ns:
                continue
            samples[node] = dict(observed_ns=observed, available_bytes=memory,
                disk_free_bytes=disk, memory_psi=mem_psi, cpu_psi=cpu_psi, io_psi=io_psi)
    return dict(samples=samples, jobs=candidates, learning=learned, deferred_learning=blocked,
                allow_declared_only=allow_declared_only)


def plan_from_history(db, tenant, policies, jobs, *, now_ns, max_age_ns,
                      window=50, minimum=10, quantile=.95, allow_declared_only=False):
    """Compatibility wrapper: memory-only history recommendation."""
    prepared=prepare_from_history(db,tenant,policies,jobs,now_ns=now_ns,max_age_ns=max_age_ns,
        window=window,minimum=minimum,quantile=quantile,allow_declared_only=allow_declared_only)
    decision=plan(prepared["samples"],policies,prepared["jobs"],now_ns=now_ns)
    deferred = [j["id"] for j in jobs if j["id"] not in decision["placement"]]
    return dict(decision, deferred=deferred, learning=prepared["learning"],
                deferred_learning=prepared["deferred_learning"], allow_declared_only=allow_declared_only,
                execution_authorized=False)
