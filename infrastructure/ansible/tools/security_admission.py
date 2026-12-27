"""SEC-07: pure, fail-closed gate for NEW workload placement only.

Input must originate from a trusted control-plane collector/reviewer. This
module does not authenticate, sign, fetch, or independently qualify evidence.
It never changes firewall, host state, workloads, or security services.
"""
import math
import re

SCHEMA = "trigenys.security.admission.v1"
BASELINE_MAX_AGE = 24 * 60 * 60
TELEMETRY_MAX_AGE = 5 * 60
BASELINE_CONTROLS = (
    "access_hardening",
    "provider_and_host_firewall",
    "docker_exposure_and_privileges",
    "workload_and_runner_isolation",
    "patch_and_integrity_review",
    "runtime_detection_qualified",
    "off_host_evidence_qualified",
    "incident_recovery_exercised",
)
TELEMETRY_CONTROLS = (
    "clock_synchronized",
    "runtime_detection_healthy",
    "off_host_collector_healthy",
    "export_integrity_healthy",
    "no_unresolved_evidence_loss",
    "no_open_critical_incident",
)


def _timestamp(value):
    try:
        return type(value) in (int, float) and math.isfinite(value) and value >= 0
    except OverflowError:
        return False


def _identifier(value):
    return type(value) is str and re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", value) is not None


def _section(section, controls, now, max_age, label):
    if type(section) is not dict:
        return False, f"{label}-missing"
    observed = section.get("observed_at_unix")
    if not _timestamp(observed) or observed > now:
        return False, f"{label}-invalid-time"
    if now - observed > max_age:
        return False, f"{label}-stale"
    checks = section.get("checks")
    if type(checks) is not dict or set(checks) != set(controls):
        return False, f"{label}-incomplete"
    for key in controls:
        # Explicit pass only: truthy values, unknowns and absent/disabled
        # controls must never be accepted as security qualification.
        if type(checks[key]) is not str or checks[key] != "pass":
            return False, f"{label}-not-qualified:{key}"
    return True, "eligible"


def admit_security(report, expected_host_id, expected_generation, now_unix):
    """Return (eligible, reason) without side effects.

    expected_generation is the trusted current inventory/config generation.
    Any baseline-affecting change must invalidate the old generation.
    now_unix is the trusted control-plane clock, never reporter-supplied.
    Fixed age thresholds are provisional pilot requirements, not benchmarks.
    """
    if not _identifier(expected_host_id) or not _identifier(expected_generation) or not _timestamp(now_unix):
        return False, "invalid-context"
    if type(report) is not dict or report.get("schema") != SCHEMA:
        return False, "unqualified-report"
    if type(report.get("host_id")) is not str or report["host_id"] != expected_host_id:
        return False, "host-mismatch"
    if type(report.get("generation")) is not str or report["generation"] != expected_generation:
        return False, "generation-mismatch"

    baseline = _section(report.get("baseline"), BASELINE_CONTROLS, now_unix,
                        BASELINE_MAX_AGE, "baseline")
    if not baseline[0]:
        return baseline
    telemetry = _section(report.get("telemetry"), TELEMETRY_CONTROLS, now_unix,
                         TELEMETRY_MAX_AGE, "telemetry")
    if not telemetry[0]:
        return telemetry
    return True, "eligible"


def admit_new_workload(report, expected_host_id, expected_generation, now_unix,
                       resource_sample, resource_policy, requested_bytes):
    """Security must pass before independent resource admission is evaluated."""
    verdict = admit_security(report, expected_host_id, expected_generation, now_unix)
    if not verdict[0]:
        return verdict
    from resource_admission import admit
    return admit(resource_sample, resource_policy, requested_bytes)
