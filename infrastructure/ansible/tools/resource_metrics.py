"""Bounded redacted decision summaries and Prometheus-style snapshot samples.

RAIDER Learn: https://prometheus.io/docs/practices/naming/ and
https://github.com/prometheus/client_python. Use static metric dimensions, base
units, and collect from existing shadow decisions. Adapt a real client registry
only if a separately reviewed exporter is needed; no endpoint or dependency now.

Only aggregate counts are exported. Job/node/tenant/budget identifiers, exact
amounts, raw evidence, hashes, ranks, clocks and arbitrary strings never leave
this projection. Aggregate counts are still internal operational metadata;
this is not an authorization boundary or a telemetry persistence mechanism.
"""
MAX_JOBS = 500
MAX_NODES = 100
REASONS = (
    "alternatives-unavailable", "budget-denied", "budget-evidence-missing",
    "budget-evidence-not-current", "capacity-unavailable", "cost-evidence-missing",
    "cost-evidence-not-current", "cost-node-ineligible", "cpu-pressure",
    "disk-reserve", "invalid-input", "io-pressure", "learning-censored",
    "learning-cold-start", "learning-stale", "memory-denied", "memory-pressure",
    "memory-reserve", "stale-sample", "unspecified", "other",
)
LEARNING_STATES = ("learned", "cold-start", "stale", "censored", "other")
RESERVATIONS = ("reserved", "memory-denied", "budget-denied", "existing", "released", "denied", "other")
ERRORS = ("invalid_request", "request_too_large", "invalid_server_clock",
          "shadow_ledger_unavailable", "other")


def _invalid():
    raise ValueError("invalid shadow decision")


def _identifier(value):
    if type(value) is not str or not 1 <= len(value) <= 256:
        _invalid()
    return value


def _mapping(value, limit):
    if type(value) is not dict or len(value) > limit:
        _invalid()
    for key in value:
        _identifier(key)
    return value


def _ids(value, limit):
    if type(value) is not list or len(value) > limit:
        _invalid()
    for item in value:
        _identifier(item)
    result = set(value)
    if len(result) != len(value):
        _invalid()
    return result


def _count(values, choices):
    counts = dict.fromkeys(choices, 0)
    for value in values:
        # Unexpected reason strings are reduced to a constant, never labels.
        _identifier(value)
        counts[value if value in counts else "other"] += 1
    return counts


def _subset(mapping, jobs):
    if not set(mapping) <= jobs:
        _invalid()


def summarize(result):
    """Validate and summarize one shadow result without emitting raw metadata.

    This accepts pure placement, joint, historical learning and composed
    results; unknown fields are ignored, not recursively serialized. Error
    responses deliberately lack job counts because the request size is unknown.
    Partial optional diagnostics are not treated as lifecycle evidence.
    """
    if type(result) is not dict or result.get("mode") != "shadow" or result.get("execution_authorized") is not False:
        _invalid()
    summary = dict(schema_version=1, mode="shadow", execution_authorized=False)
    if "error" in result:
        if any(k in result for k in ("placement", "deferred", "capacity_bytes", "reasons",
                                    "learning", "deferred_learning", "simulated_reservations", "rejected_options")):
            _invalid()
        return dict(summary, status="error", error_counts=_count([result["error"]], ERRORS))
    for required in ("placement", "deferred", "capacity_bytes"):
        if required not in result:
            _invalid()
    placement = _mapping(result["placement"], MAX_JOBS)
    deferred = _ids(result["deferred"], MAX_JOBS)
    capacities = _mapping(result["capacity_bytes"], MAX_NODES)
    if any(type(value) is not int or not 0 <= value <= 10**12 for value in capacities.values()):
        _invalid()
    for node in placement.values():
        if _identifier(node) not in capacities:
            _invalid()
    if set(placement) & deferred:
        _invalid()
    jobs = set(placement) | deferred
    if len(jobs) > MAX_JOBS:
        _invalid()
    reasons = _mapping(result.get("reasons", {}), MAX_JOBS)
    _subset(reasons, deferred)
    per_job = [reasons.get(j, "unspecified") for j in deferred]
    summary.update(status="ok", counts=dict(jobs=len(jobs), placed=len(placement),
                   deferred=len(deferred), admissible_nodes=len(capacities)),
                   reason_counts=_count(per_job, REASONS))
    if "learning" in result:
        learning = _mapping(result["learning"], MAX_JOBS)
        _subset(learning, jobs)
        states = []
        for forecast in learning.values():
            if type(forecast) is not dict or forecast.get("execution_authorized", False) is not False:
                _invalid()
            states.append(forecast.get("state"))
        summary["learning_counts"] = _count(states, LEARNING_STATES)
    if "deferred_learning" in result:
        blocked = _mapping(result["deferred_learning"], MAX_JOBS)
        _subset(blocked, deferred)
        for job_id, state in blocked.items():
            if state not in ("cold-start", "stale", "censored"):
                _invalid()
            if "learning" in result and (job_id not in learning or learning[job_id].get("state") != state):
                _invalid()
        summary["learning_deferral_counts"] = _count(blocked.values(), LEARNING_STATES)
    if "simulated_reservations" in result:
        reservations = _mapping(result["simulated_reservations"], MAX_JOBS)
        _subset(reservations, jobs)
        for job_id, state in reservations.items():
            if (job_id in placement and state != "reserved") or (job_id in deferred and state == "reserved"):
                _invalid()
        if not set(placement) <= set(reservations):
            _invalid()
        summary["reservation_counts"] = _count(reservations.values(), RESERVATIONS)
    if "rejected_options" in result:
        rejected = _mapping(result["rejected_options"], MAX_JOBS)
        _subset(rejected, jobs)
        option_counts = dict.fromkeys(REASONS, 0)
        for diagnostic in rejected.values():
            counts = _count(_mapping(diagnostic, MAX_NODES).values(), REASONS)
            for key, count in counts.items():
                option_counts[key] += count
        summary["rejected_option_counts"] = option_counts
    # Never inspect reserved_cost_minor or evidence, not even their totals.
    # Different budget/currency scopes are incomparable, and evidence may be private.
    return summary


def prometheus_text(result):
    """Format a single safe summary as deterministic snapshot gauges.

    Counters require a separately designed deduplication/aggregation authority;
    a replayed shadow decision is not a new event. Omit unavailable families
    rather than reporting absent observations or parse errors as zero jobs.
    """
    summary = summarize(result)
    lines = []
    def family(name, help_text, values, label=None):
        lines.extend((f"# HELP {name} {help_text}", f"# TYPE {name} gauge"))
        if label is None:
            lines.append(f"{name} {values}")
        else:
            # Label keys and all values originate from fixed constants above.
            for key, value in values.items():
                lines.append(f'{name}{{{label}="{key}"}} {value}')

    family("iro_shadow_decision_status", "Current shadow decision result.",
           {s: int(summary["status"] == s) for s in ("ok", "error")}, "status")
    if summary["status"] == "error":
        family("iro_shadow_decision_errors", "Error classification for this result.",
               summary["error_counts"], "reason")
        return "\n".join(lines) + "\n"
    counts = summary["counts"]
    family("iro_shadow_jobs", "Current shadow decision job counts.",
           {k: counts[k] for k in ("placed", "deferred")}, "outcome")
    family("iro_shadow_admissible_nodes", "Nodes passing this shadow capacity observation.", counts["admissible_nodes"])
    family("iro_shadow_deferred_jobs", "Deferred jobs by reason.", summary["reason_counts"], "reason")
    for field, name, help_text, label in (
        ("learning_counts", "iro_shadow_learning_jobs", "Jobs with supplied learning states.", "state"),
        ("learning_deferral_counts", "iro_shadow_learning_deferrals", "Jobs blocked by learning state.", "state"),
        ("reservation_counts", "iro_shadow_simulated_reservations", "Simulated reservation outcomes.", "outcome"),
        ("rejected_option_counts", "iro_shadow_rejected_options", "Rejected placement cost or capacity options.", "reason"),
    ):
        if field in summary:
            family(name, help_text, summary[field], label)
    return "\n".join(lines) + "\n"
