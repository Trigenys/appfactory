"""SEC-01: bounded, redacted observations, never a compliance verdict."""
import datetime
import json
import os
from pathlib import Path
import shutil
import subprocess


def probe(argv):
    exe = shutil.which(argv[0], path="/usr/sbin:/usr/bin:/sbin:/bin")
    if not exe:
        return None
    try:
        result = subprocess.run(
            [exe, *argv[1:]], stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=5, check=False, text=True, errors="replace",
            env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"},
        )
        return result.stdout if result.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired):
        return None


def service(name, run=probe):
    out = run(["systemctl", "show", name, "--property=LoadState,ActiveState"])
    if out is None:
        return "unknown"
    pairs = dict(line.split("=", 1) for line in out.splitlines() if "=" in line)
    if pairs.get("LoadState") == "not-found":
        return "not_found"
    value = pairs.get("ActiveState")
    return value if value in {"active", "inactive", "failed", "activating", "deactivating"} else "unknown"


def ssh_settings(run=probe):
    output = run(["sshd", "-T"])
    keys = {"permitrootlogin", "passwordauthentication", "kbdinteractiveauthentication", "pubkeyauthentication", "permitEmptyPasswords".lower()}
    accepted = {"yes", "no", "prohibit-password", "without-password", "forced-commands-only"}
    result = {key: "unknown" for key in sorted(keys)}
    for line in (output or "").splitlines():
        key, _, value = line.partition(" ")
        if key in keys and value in accepted:
            result[key] = value
    return result


def listeners(run=probe):
    output = run(["ss", "-H", "-lntu"])
    if output is None:
        return {"status": "unknown"}
    wildcard = 0
    ports = set()
    total = 0
    for line in output.splitlines():
        fields = line.split()
        if len(fields) < 6 or fields[0] not in {"tcp", "udp"}:
            return {"status": "unknown"}
        host, sep, port = fields[4].rpartition(":")
        if not sep or not port.isdigit():
            return {"status": "unknown"}
        if host in {"*", "0.0.0.0", "[::]", "::"}:
            wildcard += 1
            ports.add(int(port))
        total += 1
    return {"status": "observed", "socket_count": total,
            "wildcard_socket_count": wildcard, "wildcard_ports": sorted(ports)}


def file_count(path):
    try:
        return sum(1 for _ in Path(path).iterdir())
    except OSError:
        return None


def collect(run=probe):
    ufw = run(["ufw", "status"])
    clock = run(["timedatectl", "show", "--property=NTPSynchronized", "--value"])
    audit = run(["auditctl", "-s"])
    audit_enabled = "unknown"
    for line in (audit or "").splitlines():
        words = line.split()
        if len(words) == 2 and words[0] == "enabled" and words[1] in {"0", "1", "2"}:
            audit_enabled = words[1]
    return {
        "schema": "trigenys.security.observation.v1",
        "observed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "verdict": "not_qualified",
        "privileged_observation": os.geteuid() == 0,
        "ssh_global_defaults": ssh_settings(run),
        "listeners": listeners(run),
        "ufw": "active" if ufw and ufw.startswith("Status: active") else
               "inactive" if ufw and ufw.startswith("Status: inactive") else "unknown",
        "nft_ruleset_readable": run(["nft", "list", "ruleset"]) is not None,
        "clock_synchronized": clock.strip() if clock and clock.strip() in {"yes", "no"} else "unknown",
        "audit_kernel_enabled": audit_enabled,
        "services": {name: service(name, run) for name in (
            "ssh.service", "docker.service", "caddy.service", "systemd-journald.service",
            "auditd.service", "crowdsec.service", "falco.service",
            "netdata.service", "unattended-upgrades.service")},
        "persistence_directory_counts": {
            "cron_d": file_count("/etc/cron.d"),
            "systemd_system": file_count("/etc/systemd/system")},
        "unverified": ["provider_firewall", "effective_network_reachability", "ssh_match_context",
                       "docker_published_ports_and_privileges", "account_and_key_review",
                       "process_integrity", "off_host_evidence_delivery", "incident_recovery"],
    }


if __name__ == "__main__":
    print(json.dumps(collect(), sort_keys=True))
