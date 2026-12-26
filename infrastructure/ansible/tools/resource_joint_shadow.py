"""Experimental shadow-only joint capacity and budget simulation.

The caller supplies one explicit, independently normalized node-specific
marginal estimate per job, including explicit zero estimates. Budget caps
represent pre-reconciled remaining envelopes in the same minor units, net
of existing commitments. Evidence identifiers are not authenticated here.
"""
import sqlite3
from contextlib import closing

from resource_decision import plan
from resource_joint_reservation import initialize, reserve
from resource_placement import validate_jobs

_MAX = 2**53 - 1


def _identity(value, maximum=128):
    return isinstance(value, str) and bool(value) and value == value.strip() and len(value) <= maximum


def _minor(value):
    return type(value) is int and 0 <= value <= _MAX


def _validate_evidence(record, amount_key):
    if not isinstance(record, dict) or not _minor(record.get(amount_key)):
        raise ValueError("invalid evidence amount")
    if not _identity(record.get("evidence_id"), 256):
        raise ValueError("invalid evidence identity")
    observed, expires = record.get("observed_ms"), record.get("expires_ms")
    if not _minor(observed) or not _minor(expires) or not observed < expires:
        raise ValueError("invalid evidence validity interval")


def _current(record, now_ms):
    return record["observed_ms"] <= now_ms < record["expires_ms"]


def simulate(samples, policies, jobs, *, now_ns, costs, budget_caps):
    """Return a deterministic recommendation with *no* execution authority.

    Costs map job IDs to budget_id, node_id, cost_minor and evidence metadata.
    Caps map budget IDs to cap_minor and equivalent metadata. Budget IDs are
    opaque canonical currency/period/scope keys from the evidence producer.
    No database or external side effects: the ledger is private and in memory.
    """
    if not isinstance(costs, dict):
        raise ValueError("invalid evidence mappings")
    return _simulate(samples, policies, jobs, now_ns=now_ns,
                     options={j:[c] for j,c in costs.items()}, budget_caps=budget_caps, alternatives=False)


def simulate_alternatives(samples, policies, jobs, *, now_ns, cost_options, budget_caps):
    """Compare fresh, node-bound estimates within one budget per job.

    Greedy priority order; prefer lowest feasible cost, then node ID. Not a global
    optimum. Distinct currencies/scopes are deliberately not ranked against each other.
    """
    return _simulate(samples, policies, jobs, now_ns=now_ns,
                     options=cost_options, budget_caps=budget_caps, alternatives=True)


def _simulate(samples, policies, jobs, *, now_ns, options, budget_caps, alternatives):
    if type(now_ns) is not int or not 0 < now_ns // 1_000_000 <= _MAX:
        raise ValueError("invalid evidence clock")
    if not isinstance(samples, dict) or not isinstance(policies, dict) or not isinstance(jobs, list):
        raise ValueError("invalid problem")
    if len(samples) > 100 or len(policies) > 100 or any(not _identity(n) for n in policies):
        raise ValueError("invalid node inventory")
    validate_jobs(policies, jobs)
    job_ids = {j["id"] for j in jobs}
    if any(not _identity(i) for i in job_ids):
        raise ValueError("invalid job identity")
    if not isinstance(options, dict) or not isinstance(budget_caps, dict):
        raise ValueError("invalid evidence mappings")
    if len(options) > 500 or len(budget_caps) > 500 or not set(options) <= job_ids:
        raise ValueError("invalid evidence scope")
    for choices in options.values():
        if not isinstance(choices, list) or not 1 <= len(choices) <= 100:
            raise ValueError("invalid cost alternatives")
        for cost in choices:
            _validate_evidence(cost, "cost_minor")
            if not _identity(cost.get("budget_id")) or not _identity(cost.get("node_id")):
                raise ValueError("invalid cost scope")
        if len({c["node_id"] for c in choices}) != len(choices):
            raise ValueError("ambiguous node estimate")
        if len({c["budget_id"] for c in choices}) != 1:
            raise ValueError("incomparable budget scopes")
    for budget_id, cap in budget_caps.items():
        if not _identity(budget_id):
            raise ValueError("invalid budget identity")
        _validate_evidence(cap, "cap_minor")

    now_ms = now_ns // 1_000_000
    filtered, reasons, eligible_options, diagnostics = [], {}, {}, {}
    for job in jobs:
        job_id = job["id"]
        choices = options.get(job_id, [])
        valid, rejected = [], {}
        for cost in sorted(choices, key=lambda c: (c["cost_minor"], c["node_id"])):
            node = cost["node_id"]
            if not _current(cost, now_ms):
                rejected[node] = "cost-evidence-not-current"
            elif node not in job["eligible"]:
                rejected[node] = "cost-node-ineligible"
            elif cost["budget_id"] not in budget_caps:
                rejected[node] = "budget-evidence-missing"
            elif not _current(budget_caps[cost["budget_id"]], now_ms):
                rejected[node] = "budget-evidence-not-current"
            else:
                valid.append(cost)
        diagnostics[job_id] = rejected
        if not choices:
            reasons[job_id] = "cost-evidence-missing"
        elif not valid:
            reasons[job_id] = next(iter(rejected.values())) if len(choices)==1 else "alternatives-unavailable"
        eligible_options[job_id] = valid
        filtered.append(dict(job, eligible=[c["node_id"] for c in valid]))

    # Use the same admission/freshness and predicted-memory validation as the
    # existing decision engine. Its aggregate memory-only placement is not the
    # final answer: the ledger must admit both memory and budget atomically.
    decision = plan(samples, policies, filtered, now_ns=now_ns)
    capacity = decision["capacity_bytes"]
    placement, outcomes, evidence, consumed = {}, {}, {}, {}
    with closing(sqlite3.connect(":memory:")) as db:
        initialize(db)
        for job in sorted(filtered, key=lambda j: (-j["priority"],
                          -max(j["memory"], j.get("predicted_bytes") or 0), j["id"])):
            job_id = job["id"]
            if job_id in reasons:
                continue
            amount = max(job["memory"], job.get("predicted_bytes") or 0)
            for cost in eligible_options[job_id]:
                node, budget_id = cost["node_id"], cost["budget_id"]
                cap = budget_caps[budget_id]
                if node not in capacity:
                    diagnostics[job_id][node] = "capacity-unavailable"
                    continue
                outcome = reserve(db, job_id, node, amount, budget_id, cost["cost_minor"],
                                  capacity[node], cap["cap_minor"])
                outcomes[job_id] = outcome
                if outcome != "reserved":
                    diagnostics[job_id][node] = outcome
                    continue
                placement[job_id] = node
                consumed[budget_id] = consumed.get(budget_id, 0) + cost["cost_minor"]
                evidence[job_id] = dict(budget_id=budget_id, cost_minor=cost["cost_minor"],
                                        cost_evidence_id=cost["evidence_id"],
                                        budget_evidence_id=cap["evidence_id"])
                break
            if job_id not in placement:
                failed = diagnostics[job_id]
                reasons[job_id] = next(iter(failed.values())) if len(options[job_id])==1 else "alternatives-unavailable"
    result = dict(mode="shadow", execution_authorized=False, placement=placement,
                deferred=sorted(reasons), reasons=dict(sorted(reasons.items())),
                capacity_bytes=dict(sorted(capacity.items())), simulated_reservations=outcomes,
                evidence=evidence, reserved_cost_minor=dict(sorted(consumed.items())))
    if alternatives:
        result["rejected_options"] = {j:dict(sorted(d.items())) for j,d in sorted(diagnostics.items()) if d}
    return result
