"""Offline SEC-05 OpenCanary candidate review; no network and no execution."""
import argparse
import ipaddress
import json
import re
import sys

SCHEMA = "trigenys.security.decoy-plan.v1"
MAX_BYTES = 16 * 1024
FIELDS = {
    "schema", "asset_owner", "host_id", "purpose", "upstream",
    "service", "listen_address", "listen_port", "isolation",
    "evidence", "review",
}
ISOLATION = {
    "dedicated_disposable_lab", "not_production", "no_public_ingress",
    "deny_all_egress", "nonroot", "no_host_network", "no_host_mounts",
    "no_real_secrets", "least_privilege", "resource_limits",
}
EVIDENCE = {
    "redact_credentials_and_payloads", "synthetic_inputs_only",
    "local_reviewed_spool", "no_remote_logger",
}
REVIEW = {"authorized_owner", "port_conflict_checked", "rollback_tested"}
SHA = re.compile(r"[0-9a-f]{64}\Z", re.ASCII)
REVISION = re.compile(r"[0-9a-f]{40}\Z", re.ASCII)
IDENTIFIER = re.compile(r"[a-z0-9][a-z0-9-]{0,62}\Z", re.ASCII)


def all_true(obj, expected):
    return isinstance(obj, dict) and set(obj) == expected and all(obj[k] is True for k in expected)


def validate(plan, expected_host):
    """Reject incomplete/untrusted declarations; never return a deployed config."""
    blockers = []
    if not isinstance(expected_host, str) or not IDENTIFIER.fullmatch(expected_host):
        blockers.append("invalid_expected_host")
    if not isinstance(plan, dict) or set(plan) != FIELDS:
        blockers.append("invalid_plan_fields")
        plan = {}
    if plan.get("schema") != SCHEMA:
        blockers.append("invalid_schema")
    if plan.get("asset_owner") != "Trigenys" or plan.get("host_id") != expected_host:
        blockers.append("unapproved_asset")
    if plan.get("purpose") != "synthetic_isolated_qualification":
        blockers.append("unapproved_purpose")
    upstream = plan.get("upstream")
    if (not isinstance(upstream, dict) or set(upstream) != {"source", "revision", "sha256"}
            or upstream.get("source") != "https://github.com/thinkst/opencanary"
            or not isinstance(upstream.get("revision"), str)
            or not REVISION.fullmatch(upstream["revision"])
            or not isinstance(upstream.get("sha256"), str)
            or not SHA.fullmatch(upstream["sha256"])):
        blockers.append("unqualified_upstream_pin")
    # Initial qualification uses deliberately narrow local HTTP only.
    if plan.get("service") != "http":
        blockers.append("service_not_allowlisted")
    try:
        address = plan.get("listen_address")
        if not isinstance(address, str) or ipaddress.ip_address(address) != ipaddress.IPv4Address("127.0.0.1"):
            raise ValueError("address")
    except ValueError:
        blockers.append("non_loopback_binding")
    port = plan.get("listen_port")
    if type(port) is not int or not 1024 <= port <= 65535:
        blockers.append("invalid_unprivileged_port")
    if not all_true(plan.get("isolation"), ISOLATION):
        blockers.append("isolation_not_attested")
    if not all_true(plan.get("evidence"), EVIDENCE):
        blockers.append("evidence_not_attested")
    if not all_true(plan.get("review"), REVIEW):
        blockers.append("review_not_attested")
    return {
        "schema": "trigenys.security.decoy-review.v1",
        "status": "BLOCKED" if blockers else "READY_FOR_HUMAN_REVIEW",
        "blockers": sorted(set(blockers)),
        "network_verified": False,
        "applied": False,
        "security_qualified": False,
    }


def read_plan(path):
    def unique(pairs):
        obj = {}
        for key, val in pairs:
            if key in obj:
                raise ValueError("duplicate field")
            obj[key] = val
        return obj
    with open(path, "rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("input too large")
    return json.loads(data, object_pairs_hook=unique)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan", required=True)
    parser.add_argument("--host", required=True)
    args = parser.parse_args()
    try:
        result = validate(read_plan(args.plan), args.host)
    except (OSError, ValueError, TypeError, RecursionError):
        result = {"status": "BLOCKED", "blockers": ["invalid_input"],
                  "network_verified": False, "applied": False, "security_qualified": False}
    print(json.dumps(result, sort_keys=True))
    return 0 if result["status"] == "READY_FOR_HUMAN_REVIEW" else 2


if __name__ == "__main__":
    sys.exit(main())
