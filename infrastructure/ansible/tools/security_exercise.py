"""SEC-08: run fixed synthetic regressions, never contact or modify a VPS."""
import datetime as dt
import json
from pathlib import Path
import sys
import tempfile

from evidence_manifest import create, verify
from security_admission import (
    BASELINE_CONTROLS, TELEMETRY_CONTROLS, TELEMETRY_MAX_AGE,
    SCHEMA, admit_security, admit_new_workload,
)
from security_audit import listeners, ssh_settings
from security_detectors import classify
from security_hardening_plan import GATES, SSH_TARGET, review_plan

HOST = "synthetic-host"
GENERATION = "synthetic-generation"
NOW = 1_800_000_000


def _report():
    return {
        "schema": SCHEMA,
        "host_id": HOST,
        "generation": GENERATION,
        "baseline": {"observed_at_unix": NOW, "checks": dict.fromkeys(BASELINE_CONTROLS, "pass")},
        "telemetry": {"observed_at_unix": NOW, "checks": dict.fromkeys(TELEMETRY_CONTROLS, "pass")},
    }


def _unknown_audit():
    # Probe functions receive a mock executor, never inspect the machine.
    return (
        listeners(lambda _: None).get("status") == "unknown"
        and all(value == "unknown" for value in ssh_settings(lambda _: None).values())
        and admit_security(
            {"schema": "trigenys.security.observation.v1", "verdict": "not_qualified"},
            HOST, GENERATION, NOW,
        ) == (False, "unqualified-report")
    )


def _hardening_requires_recovery():
    now = dt.datetime.fromtimestamp(NOW, dt.timezone.utc)
    audit = {
        "schema": "trigenys.security.observation.v1", "observed_at": now.isoformat(),
        "privileged_observation": True, "ssh_global_defaults": dict(SSH_TARGET),
        "listeners": {"status": "observed"}, "clock_synchronized": "yes",
    }
    approval = {
        "schema": "trigenys.security.hardening-review.v1", "host_id": HOST,
        "audit_sha256": "a" * 64, "approved_for_review": True,
        "evidence": {key: {"confirmed": True, "reference": "synthetic"} for key in GATES
                     if key != "provider_console_access"},
    }
    blocked = review_plan(audit, approval, "a" * 64, HOST, now)
    approval["evidence"]["provider_console_access"] = {"confirmed": True, "reference": "synthetic"}
    candidate = review_plan(audit, approval, "a" * 64, HOST, now)
    return (
        "provider_console_access" in blocked["blockers"]
        and candidate["status"] == "READY_FOR_HUMAN_REVIEW"
        and candidate["applied"] is False
        and candidate["security_qualified"] is False
    )


def _review_only_detection():
    result = classify({"source": "falco", "kind": "sensitive_file_change",
                       "action": "block", "qualified": True})
    unknown = classify({"source": "falco", "kind": "unknown"})
    cpu = classify({"source": "netdata", "kind": "cpu_anomaly"})
    return (
        result.state == "mapped" and result.action == "review_only" and result.qualified is False
        and unknown.state == "unmapped" and unknown.action == "review_only"
        and cpu.category == "resource_anomaly" and cpu.severity == "low"
    )


def _evidence_integrity():
    # All files are synthetic, created locally and removed on context exit.
    with tempfile.TemporaryDirectory(prefix="trigenys-sec08-") as tmp:
        root = Path(tmp)
        item = root / "synthetic.ndjson"
        payload = b'{"test":1}\n'
        item.write_bytes(payload)
        manifest = create(root)
        if not verify(root, manifest):
            return False
        item.write_bytes(b'{"test":2}\n')
        if verify(root, manifest):
            return False
        item.write_bytes(payload)
        extra = root / "extra.ndjson"
        extra.write_bytes(payload)
        if verify(root, manifest):
            return False
        extra.unlink()
        item.unlink()
        # Keep an alternate file so the directory is not empty.
        extra.write_bytes(payload)
        return not verify(root, manifest)


def _stale_telemetry():
    report = _report()
    report["telemetry"]["observed_at_unix"] -= TELEMETRY_MAX_AGE + 1
    return admit_security(report, HOST, GENERATION, NOW) == (False, "telemetry-stale")


def _export_loss():
    report = _report()
    report["telemetry"]["checks"]["no_unresolved_evidence_loss"] = "fail"
    return admit_security(report, HOST, GENERATION, NOW) == (
        False, "telemetry-not-qualified:no_unresolved_evidence_loss"
    )


def _critical_incident():
    report = _report()
    report["telemetry"]["checks"]["no_open_critical_incident"] = "fail"
    # Invalid resource data intentionally forces a security-first decision.
    # Resource admission must never be reached for a security denial.
    return admit_new_workload(report, HOST, GENERATION, NOW, None, None, 1) == (
        False, "telemetry-not-qualified:no_open_critical_incident"
    )


def _generation_mismatch():
    return admit_security(_report(), HOST, "other-generation", NOW) == (
        False, "generation-mismatch"
    )


def _unqualified_baseline():
    report = _report()
    report["baseline"]["checks"]["runtime_detection_qualified"] = "unknown"
    return admit_security(report, HOST, GENERATION, NOW) == (
        False, "baseline-not-qualified:runtime_detection_qualified"
    )


SCENARIOS = (
    ("sec01_unknown_observation", _unknown_audit),
    ("sec02_recovery_gate", _hardening_requires_recovery),
    ("sec03_review_only", _review_only_detection),
    ("sec04_tamper_missing_extra", _evidence_integrity),
    ("sec07_stale_telemetry", _stale_telemetry),
    ("sec07_export_loss", _export_loss),
    ("sec07_incident_blocks", _critical_incident),
    ("sec07_generation_binding", _generation_mismatch),
    ("sec07_unqualified_baseline", _unqualified_baseline),
)


def run_exercises():
    results = {}
    for name, exercise in SCENARIOS:
        try:
            results[name] = "pass" if exercise() is True else "fail"
        except Exception:
            # Avoid printing potentially sensitive exception arguments.
            results[name] = "error"
    passed = bool(results) and all(value == "pass" for value in results.values())
    return {
        "schema": "trigenys.security.synthetic-exercise.v1",
        "status": "SYNTHETIC_PASS" if passed else "SYNTHETIC_FAIL",
        "results": results,
        "production_qualified": False,
        "live_tests_executed": False,
        "authorization": "none",
    }


def main():
    result = run_exercises()
    print(json.dumps(result, sort_keys=True))
    return 0 if result["status"] == "SYNTHETIC_PASS" else 2


if __name__ == "__main__":
    sys.exit(main())
