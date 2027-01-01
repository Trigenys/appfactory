#!/usr/bin/env python3
"""Read-only health report of the host's security agents, for the journal.

baseline <agent>...  record what healthy looks like; refuses an agent that is not
report               print one {"agent", "state"} line per recorded agent

Agents and states are closed vocabularies, mirrored by sender.toml and worker.mjs.
Nothing else is ever printed by `report`: no path, rule, counter or error text.
"""
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

STATE_DIR = Path("/var/lib/trigenys-agent-health")
ETC = Path("/etc")
PROC = Path("/proc")
CGROUPS = Path("/sys/fs/cgroup/system.slice")
UNITS = {
    "auditd": "auditd.service",
    "crowdsec": "crowdsec.service",
    "bouncer": "crowdsec-firewall-bouncer.service",
    "vector": "trigenys-vector-sender.service",
    "falco": "falco-modern-bpf.service",
}
# Content compared with the baseline, relative to /etc.
FILES = {
    "auditd": ["audit/auditd.conf"],
    "crowdsec": ["crowdsec/config.yaml", "crowdsec/config.yaml.local", "crowdsec/*acquis*.yaml",
                 "crowdsec/acquis.d/*", "crowdsec/*-acquis.d/*", "crowdsec/profiles.yaml",
                 "crowdsec/profiles.yaml.local", "crowdsec/simulation.yaml"],
    "bouncer": ["crowdsec/bouncers/*"],
    "vector": ["trigenys-vector-sender/vector.toml"],
    "falco": ["falco/falco.yaml", "falco/falco_rules.yaml", "falco/falco_rules.local.yaml",
              "falco/config.d/*", "falco/rules.d/*"],
}
# CrowdSec items: links to the hub are upgraded legitimately, so only their
# presence counts; local files are compared by content.
ITEMS = {"crowdsec": ["crowdsec/scenarios/*", "crowdsec/parsers/*/*", "crowdsec/postoverflows/*/*"]}
AUDIT_SILENCE = "-6h"  # cron sessions alone write audit records every hour
FALCO_SILENCE_S = 150 * 60  # its metrics record is hourly
FALCO_METRICS = "Falco internal: metrics snapshot"


def run(argv):
    done = subprocess.run(argv, capture_output=True, text=True, errors="replace", timeout=20,
                          env={**os.environ, "LC_ALL": "C"})
    return done.returncode, done.stdout


def output(argv, runner):
    code, text = runner(argv)
    if code:
        raise RuntimeError("command failed")
    return text


def fingerprint(agent, runner=run, etc=ETC):
    digest = hashlib.sha256()

    def add(name, value):
        digest.update(name.encode() + b"\0" + hashlib.sha256(value).digest())

    add("unit", output(["systemctl", "cat", UNITS[agent]], runner).encode())
    if agent == "auditd":
        rules = output(["auditctl", "-l"], runner).splitlines()
        add("loaded", "\n".join(sorted(rules)).encode())
    for pattern in FILES[agent]:
        for path in sorted(etc.glob(pattern)):
            if path.is_file():
                add(path.relative_to(etc).as_posix(), path.read_bytes())
    for pattern in ITEMS.get(agent, []):
        for path in sorted(etc.glob(pattern)):
            name = path.relative_to(etc).as_posix()
            if path.is_symlink():
                # A link emptied or left dangling no longer loads anything.
                add(name, b"link" if path.exists() and path.stat().st_size else b"broken")
            elif path.is_file():
                add(name, path.read_bytes())
    return digest.hexdigest()


def audit_status(runner):
    status = {}
    for line in output(["auditctl", "-s"], runner).splitlines():
        words = line.split()
        if len(words) == 2 and words[1].isdigit():
            status[words[0]] = int(words[1])
    return {key: status[key] for key in ("enabled", "pid", "lost")}


def reads_journal(proc=PROC, cgroups=CGROUPS):
    """CrowdSec reads SSH logs through a journalctl child: without it, it sees nothing."""
    for pid in (cgroups / UNITS["crowdsec"] / "cgroup.procs").read_text().split():
        try:
            if (proc / pid / "comm").read_text().strip() == "journalctl":
                return True
        except OSError:
            continue  # the process ended meanwhile
    return False


def falco_state(last, runner, now):
    unit = UNITS["falco"]
    # Exit status 1 only says that nothing matched.
    code, text = runner(["journalctl", "-u", unit, "-b", "-q", "-o", "cat",
                         "--since=-%ds" % FALCO_SILENCE_S, "--grep=" + FALCO_METRICS])
    if code not in (0, 1):
        raise RuntimeError("command failed")
    snapshot = None
    for line in text.splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if isinstance(record, dict) and record.get("rule") == FALCO_METRICS:
            snapshot = record
    if snapshot is None:
        started = output(["systemctl", "show", "-p", "ActiveEnterTimestampMonotonic", "--value", unit], runner)
        return "no_activity" if now - int(started) / 1e6 > FALCO_SILENCE_S else "ok"
    stamp = snapshot["time"]
    previous = last.get("falco")
    if previous and previous["time"] == stamp:
        return previous["state"]  # the verdict holds until the next record
    events = int(snapshot["output_fields"]["scap.n_evts"])
    drops = int(snapshot["output_fields"]["scap.n_drops"])
    same_process = previous is not None and events >= previous["events"]
    if drops > (previous["drops"] if same_process else 0):
        state = "events_lost"
    elif same_process and events == previous["events"]:
        state = "no_activity"
    else:
        state = "ok"
    last["falco"] = {"time": stamp, "events": events, "drops": drops, "state": state}
    return state


def judge(agent, base, last, runner=run, etc=ETC, proc=PROC, cgroups=CGROUPS, now=None):
    """State of one agent against its baseline entry; `last` keeps the counters between runs."""
    if runner(["systemctl", "is-active", UNITS[agent]])[1].strip() not in ("active", "reloading"):
        return "stopped"
    if agent == "auditd":
        status = audit_status(runner)
        lost = status["lost"] > last.get("lost", status["lost"])
        last["lost"] = status["lost"]
        if status["enabled"] == 0:
            return "disabled"
        if status["pid"] == 0:
            return "stopped"
        if "trigenys_" not in output(["auditctl", "-l"], runner):
            return "rules_changed"
    if fingerprint(agent, runner, etc) != base["fingerprint"]:
        return "rules_changed"
    if agent == "auditd":
        if lost:
            return "events_lost"
        if not output(["journalctl", "_TRANSPORT=audit", "-q", "-o", "cat", "-n", "1",
                       "--since=" + AUDIT_SILENCE], runner).strip():
            return "no_activity"
    if agent == "crowdsec" and base.get("reads_journal") and not reads_journal(proc, cgroups):
        return "no_activity"
    if agent == "falco":
        return falco_state(last, runner, time.monotonic() if now is None else now)
    return "ok"


def save(path, value):
    temporary = path.with_name(path.name + ".new")
    temporary.write_text(json.dumps(value), encoding="utf-8")
    os.chmod(temporary, 0o600)
    os.replace(temporary, path)


def baseline(agents, state_dir=STATE_DIR, **context):
    """All agents or none: a baseline taken on a neutralised agent would hide it."""
    if not agents or any(agent not in UNITS for agent in agents):
        raise SystemExit("usage: baseline <" + "|".join(UNITS) + ">...")
    entries, last = {}, {}
    for agent in dict.fromkeys(agents):
        entry = {"fingerprint": fingerprint(agent, context.get("runner", run), context.get("etc", ETC))}
        if agent == "crowdsec":
            entry["reads_journal"] = reads_journal(context.get("proc", PROC), context.get("cgroups", CGROUPS))
        state = judge(agent, entry, last, **context)
        if state not in ("ok", "events_lost"):  # past losses are counted from here
            raise SystemExit("baseline refused: %s is %s" % (agent, state))
        if state == "events_lost" and agent in last:
            last[agent]["state"] = "ok"  # the same record must not be reported afterwards
        entries[agent] = entry
    state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    save(state_dir / "last.json", last)
    save(state_dir / "baseline.json", entries)
    return entries


def report(state_dir=STATE_DIR, emit=print, **context):
    entries = json.loads((state_dir / "baseline.json").read_text(encoding="utf-8"))
    try:
        last = json.loads((state_dir / "last.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        last = {}
    for agent, entry in entries.items():
        if agent not in UNITS:
            continue
        try:
            state = judge(agent, entry, last, **context)
        except Exception:  # what cannot be checked is not healthy; no detail leaves
            state = "unknown"
        emit(json.dumps({"agent": agent, "state": state}, separators=(",", ":")))
    save(state_dir / "last.json", last)


def main(argv):
    if argv[:1] == ["baseline"]:
        print("baseline recorded: " + " ".join(baseline(argv[1:])))
    elif argv == ["report"]:
        report()
    else:
        raise SystemExit("usage: baseline <agent>... | report")


if __name__ == "__main__":
    main(sys.argv[1:])
