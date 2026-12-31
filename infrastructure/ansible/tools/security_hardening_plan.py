"""SEC-02: offline, fail-closed hardening review. Never changes the host."""
import argparse
import datetime as dt
import hashlib
import json
import re
import sys

GATES = (
    "provider_console_access",
    "independent_nonroot_ssh",
    "password_authenticated_sudo",
    "ssh_match_context_review",
    "provider_and_host_firewall_review",
    "docker_exposure_review",
    "runner_workload_isolation_review",
    "backup_and_rollback_exercise",
    "application_maintenance_window",
)
SSH_TARGET = {
    "permitrootlogin": "no",
    "passwordauthentication": "no",
    "kbdinteractiveauthentication": "no",
    "pubkeyauthentication": "yes",
    "permitemptypasswords": "no",
}
MAX_BYTES = 65536
MAX_AGE = dt.timedelta(hours=24)


def read_json(path):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate JSON key")
            result[key] = value
        return result
    with open(path, "rb") as handle:
        raw = handle.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("Oversized input")
    obj = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(obj, dict):
        raise ValueError("Expected object")
    return raw, obj


def review_plan(audit, approval, digest, host_id, now):
    blockers = []
    if not isinstance(host_id, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", host_id):
        blockers.append("invalid_host_id")
    if audit.get("schema") != "trigenys.security.observation.v1":
        blockers.append("invalid_audit_schema")
    try:
        observed = dt.datetime.fromisoformat(audit.get("observed_at"))
        if observed.utcoffset() is None or not dt.timedelta(0) <= now - observed <= MAX_AGE:
            blockers.append("stale_or_future_audit")
    except (ValueError, TypeError):
        blockers.append("invalid_audit_timestamp")
    if approval.get("schema") != "trigenys.security.hardening-review.v1":
        blockers.append("invalid_review_schema")
    if approval.get("host_id") != host_id:
        blockers.append("host_mismatch")
    if approval.get("audit_sha256") != digest:
        blockers.append("audit_digest_mismatch")
    if approval.get("approved_for_review") is not True:
        blockers.append("review_not_approved")
    evidence = approval.get("evidence")
    if not isinstance(evidence, dict):
        evidence = {}
    for gate in GATES:
        item = evidence.get(gate)
        if (not isinstance(item, dict) or item.get("confirmed") is not True
                or not isinstance(item.get("reference"), str)
                or not item["reference"].strip() or len(item["reference"]) > 256):
            blockers.append(gate)
    ssh = audit.get("ssh_global_defaults")
    if not isinstance(ssh, dict):
        ssh = {}
    comparison = {}
    for key, target in SSH_TARGET.items():
        current = ssh.get(key)
        if not isinstance(current, str) or current not in {
            "yes", "no", "prohibit-password", "without-password", "forced-commands-only"
        }:
            blockers.append("unknown_ssh_" + key)
            comparison[key] = "unknown"
        else:
            comparison[key] = "matches_candidate" if current == target else "review_change"
    if audit.get("privileged_observation") is not True:
        blockers.append("nonprivileged_observation")
    listeners = audit.get("listeners")
    if not isinstance(listeners, dict) or listeners.get("status") != "observed":
        blockers.append("unknown_listeners")
    if audit.get("clock_synchronized") != "yes":
        blockers.append("clock_not_verified")
    # Evidence references are attestations supplied by the operator, not verification.
    # Even a complete checklist cannot authorize a configuration change.
    return {
        "schema": "trigenys.security.hardening-plan.v1",
        "status": "BLOCKED" if blockers else "READY_FOR_HUMAN_REVIEW",
        "blockers": sorted(set(blockers)),
        "candidate_ssh": SSH_TARGET,
        "ssh_comparison": comparison,
        "applied": False,
        "evidence_verified": False,
        "security_qualified": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True)
    parser.add_argument("--audit", required=True)
    parser.add_argument("--review", required=True)
    args = parser.parse_args()
    try:
        raw, audit = read_json(args.audit)
        _, approval = read_json(args.review)
        result = review_plan(audit, approval, hashlib.sha256(raw).hexdigest(),
                             args.host, dt.datetime.now(dt.timezone.utc))
    except (OSError, UnicodeError, ValueError, TypeError):
        print(json.dumps({"status": "BLOCKED", "blockers": ["invalid_input"],
                          "applied": False, "security_qualified": False}))
        return 2
    print(json.dumps(result, sort_keys=True))
    return 0 if result["status"] == "READY_FOR_HUMAN_REVIEW" else 2


if __name__ == "__main__":
    sys.exit(main())
