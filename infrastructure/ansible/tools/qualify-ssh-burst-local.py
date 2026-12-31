#!/usr/bin/env python3
"""Operator-only authenticated SSH burst check; no public target or invalid login."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
import re
import subprocess
import time


def ssh_command(client, identity, alias):
    return [client, "-l", "trigenys-admin", "-i", identity,
            "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
            "-o", "IdentitiesOnly=yes", "-o", "PreferredAuthentications=publickey",
            "-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no",
            "-o", "ControlMaster=no", "-o", "ControlPath=none",
            "-o", "ConnectionAttempts=1", "-o", "ConnectTimeout=15",
            "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no",
            "-o", "ForwardX11=no", "-o", "RequestTTY=no", alias]


def run_one(command, timeout):
    try:
        result = subprocess.run(command + ["true"], stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                timeout=timeout, check=False)
        return result.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def run_burst(command, count, parallel, deadline_seconds=120, runner=run_one):
    start = time.monotonic()
    attempted = succeeded = 0
    with ThreadPoolExecutor(max_workers=parallel) as pool:
        while attempted < count:
            remaining = deadline_seconds - (time.monotonic() - start)
            if remaining <= 0:
                break
            batch = min(parallel, count - attempted)
            futures = [pool.submit(runner, command, min(20, remaining)) for _ in range(batch)]
            attempted += batch
            outcomes = [f.result() for f in futures]
            succeeded += sum(outcomes)
            if not all(outcomes):
                break  # already submitted bounded batch may finish; no further attempts
    elapsed = time.monotonic() - start
    passed = succeeded == count and elapsed <= deadline_seconds
    return {"requested": count, "attempted": attempted, "succeeded": succeeded,
            "failed": attempted - succeeded, "parallel": parallel,
            "elapsed_seconds": round(elapsed, 3), "passed": passed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ssh-client", default="ssh")
    parser.add_argument("--identity", required=True, help="Reviewed identity path suitable for actual client")
    parser.add_argument("--alias", required=True, help="Reviewed private SSH config alias, not address")
    parser.add_argument("--count", type=int, default=40)
    parser.add_argument("--parallel", type=int, default=4)
    parser.add_argument("--approved-owned-host", action="store_true")
    args = parser.parse_args()
    if os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS"):
        parser.error("Operator-only; no CI target")
    if not args.approved_owned_host or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,62}", args.alias):
        parser.error("Explicit approval and local SSH alias required")
    if not 20 <= args.count <= 60 or not 1 <= args.parallel <= 4:
        parser.error("Use 20-60 successful connections and 1-4 concurrent, within reviewed capacity")
    command = ssh_command(args.ssh_client, args.identity, args.alias)
    # Verify the effective client has exactly one configured identity; -i alone may not override
    # other IdentityFile entries. Never print the private effective configuration.
    try:
        effective = subprocess.run([command[0], "-G", *command[1:]], stdin=subprocess.DEVNULL,
                                   capture_output=True, text=True, timeout=15, check=False)
    except (OSError, subprocess.TimeoutExpired):
        parser.error("Unable to evaluate reviewed SSH client")
    identities = [line for line in effective.stdout.splitlines() if line.startswith("identityfile ")]
    if effective.returncode != 0 or len(identities) != 1:
        parser.error("Effective SSH client must have exactly one configured identity")
    result = run_burst(command, args.count, args.parallel)
    print(json.dumps(result, sort_keys=True))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
