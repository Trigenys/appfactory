#!/usr/bin/env python3
"""SEC-02D local metadata watches; no broad exec or global audit operations."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys

MARKER = Path("/var/lib/trigenys-sec02d/installed.json")
STATE = MARKER.parent / "rules.json"
MASK = Path("/etc/systemd/system/auditd.service")
HELPER = Path("/usr/local/libexec/trigenys-auditd-rules.py")
DROPIN = Path("/etc/systemd/system/auditd.service.d/60-trigenys-sec02d.conf")
VERSION = "1:3.1.2-2.1ubuntu0.1"
DROPIN_BYTES = b"""[Unit]
RefuseManualStop=no
[Service]
ExecStartPost=
ExecStartPost=/usr/bin/python3 /usr/local/libexec/trigenys-auditd-rules.py reconcile
"""
WATCHES = (
    ("/etc/passwd", "trigenys_identity"),
    ("/etc/group", "trigenys_identity"),
    ("/etc/sudoers", "trigenys_privilege"),
    ("/etc/sudoers.d", "trigenys_privilege"),
    ("/etc/ssh/sshd_config", "trigenys_ssh"),
    ("/etc/ssh/sshd_config.d", "trigenys_ssh"),
    ("/etc/cron.d", "trigenys_persistence"),
    ("/etc/systemd/system", "trigenys_persistence"),
)


def run(*args):
    p = subprocess.run(args, text=True, capture_output=True, check=False,
                       env={**os.environ, "LC_ALL": "C"}, timeout=30)
    if p.returncode:
        raise RuntimeError(f"command failed: {args[0]} {args[1]}; rc={p.returncode}")
    return p.stdout.strip()


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def owned_file(path, mode=0o600):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == mode,
            f"unsafe ownership/type/mode: {path}")
    return path.read_bytes()


def stable_parent(path, mode):
    if not path.exists():
        path.mkdir(mode=mode)
    st = path.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not(st.st_mode & 0o022),
            f"unsafe directory: {path}")


def write_new(path, data, mode):
    stable_parent(path.parent, 0o755)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def kernel():
    result = {}
    for line in run("/usr/sbin/auditctl", "-s").splitlines():
        tokens = line.split()
        if len(tokens) == 2 and tokens[1].isdigit():
            result[tokens[0]] = int(tokens[1])
    require(result.get("enabled") in (0, 1), "kernel audit immutable or unknown")
    require("pid" in result and "lost" in result, "kernel status incomplete")
    return result


def canonical_rules():
    lines = run("/usr/sbin/auditctl", "-l").splitlines()
    return {line.strip() for line in lines if line.strip() not in ("", "No rules")}


def expected():
    return {f"-w {path} -p wa -k {key}" for path, key in WATCHES}


def validate_paths():
    for path, _ in WATCHES:
        st = Path(path).lstat()
        require(st.st_uid == 0 and (stat.S_ISREG(st.st_mode) or stat.S_ISDIR(st.st_mode))
                and not (st.st_mode & 0o022), f"watch path missing or unsafe: {path}")


def reconcile():
    require(kernel()["enabled"] == 1, "auditd not enabled")
    validate_paths()
    before = canonical_rules()
    require(before <= expected(), "unmanaged policy detected; no rules changed")
    added = []
    try:
        for path, key in WATCHES:
            line = f"-w {path} -p wa -k {key}"
            if line not in before:
                run("/usr/sbin/auditctl", "-w", path, "-p", "wa", "-k", key)
                added.append((path, key))
        require(canonical_rules() == expected(), "owned policy verification failed")
    except Exception:
        for path, key in reversed(added):
            try:
                run("/usr/sbin/auditctl", "-W", path, "-p", "wa", "-k", key)
            except Exception:
                pass
        raise


def audit_config():
    cfg = Path("/etc/audit/auditd.conf")
    st = cfg.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not(st.st_mode & 0o022),
            "unsafe audit config")
    values = {}
    for line in cfg.read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        key, value = [x.strip().lower() for x in line.split("=", 1)]
        require(key not in values, "duplicate audit option")
        values[key] = value
    require(values.get("log_file") == "/var/log/audit/audit.log", "unexpected audit log path")
    require(values.get("local_events", "yes") == "yes" and values.get("write_logs", "yes") == "yes",
            "local logs not enabled")
    require(values.get("log_group", "root") == "root", "non-root audit log group")
    require(values.get("tcp_listen_port", "0") in ("0", ""), "network listener configured")
    require(values.get("max_log_file_action") == "rotate", "rotation must be bounded")
    total = int(values["max_log_file"]) * int(values["num_logs"])
    require(0 < total <= 512, "audit retention exceeds 512 MiB or unknown")
    for key in ("space_left_action", "admin_space_left_action", "disk_full_action", "disk_error_action"):
        require(values.get(key) in ("syslog", "suspend", "rotate"), "unsafe audit failure policy")
    require(shutil.disk_usage("/var/log/audit").free >= (total + 1024) * 1024 * 1024, "insufficient disk headroom")
    for path in Path("/etc/audit/plugins.d").glob("*.conf"):
        s = path.lstat()
        require(stat.S_ISREG(s.st_mode) and s.st_uid == 0, "unsafe plugin file")
        require(not re.search(r"(?im)^\s*active\s*=\s*yes\s*(?:#.*)?$", path.read_text()),
                "active remote/dispatcher plugin requires review")


def marker():
    require(os.geteuid() == 0, "must run as root")
    version = run("dpkg-query", "-W", "-f=${Version}", "auditd")
    require(version == VERSION, "unexpected auditd package version")
    parent = MARKER.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and stat.S_IMODE(parent.st_mode) == 0o700, "unsafe ownership directory")
    data = json.loads(owned_file(MARKER))
    require(data.get("version") == version and data.get("initial_enabled") in (0, 1),
            "invalid package ownership marker")
    return data


def plan_activate():
    data = marker()
    require(MASK.is_symlink() and os.readlink(MASK) == "/dev/null", "service must be masked")
    require(not os.path.lexists(HELPER) and not os.path.lexists(DROPIN) and not os.path.lexists(STATE),
            "existing owned paths need separate review")
    require(not DROPIN.parent.exists(), "existing auditd service overrides need review")
    require(kernel()["pid"] == 0 and not canonical_rules(), "existing kernel policy or daemon")
    validate_paths()
    audit_config()
    return data


def activate(check):
    data = plan_activate()
    if check:
        print(json.dumps({"changed": False, "plan": "activate", "watch_count": len(WATCHES)}))
        return
    # Persist ownership BEFORE service changes. On any interruption retain private state.
    helper_bytes = Path(__file__).read_bytes()
    write_new(STATE, json.dumps({"helper_sha256": sha(helper_bytes), "dropin_sha256": sha(DROPIN_BYTES),
                                 "initial_enabled": data["initial_enabled"]}).encode() + b"\n", 0o600)
    write_new(HELPER, helper_bytes, 0o755)
    write_new(DROPIN, DROPIN_BYTES, 0o644)
    # Only uninstall the exact mask established by the package stage.
    require(MASK.is_symlink() and os.readlink(MASK) == "/dev/null", "mask changed")
    MASK.unlink()
    try:
        run("systemctl", "daemon-reload")
        # Auditd package default augenrules is NOT run: drop-in replaces ExecStartPost.
        effective = run("systemctl", "show", "auditd.service", "-p", "ExecStartPost", "--value")
        require(str(HELPER) in effective and effective.count("path=") == 1
                and "augenrules" not in effective and "auditctl" not in effective,
                "unexpected rule loader")
        for prop in ("ExecStartPre", "ExecStop", "ExecStopPost"):
            effective_other = run("systemctl", "show", "auditd.service", "-p", prop, "--value")
            require("augenrules" not in effective_other and "auditctl" not in effective_other,
                    "unexpected additional audit rule loader")
        run("systemctl", "enable", "--now", "auditd.service")
        require(run("systemctl", "is-active", "auditd.service") == "active", "daemon not active")
        require(kernel()["pid"] > 0 and canonical_rules() == expected(), "runtime policy verification failed")
    except Exception:
        # Do not continue with an enabled daemon on failed qualification.
        # This may itself fail closed if another administrator changed the rules/state.
        try:
            rollback(False)
        except Exception as repair_error:
            raise RuntimeError("activation failed; guarded rollback incomplete, console review required") from repair_error
        raise RuntimeError("activation failed; owned rollback completed; logs retained")
    print(json.dumps({"changed": True, "watch_count": len(WATCHES), "active": True}))


def rollback(check):
    data = marker()
    state = json.loads(owned_file(STATE))
    require(state.get("initial_enabled") == data["initial_enabled"], "ownership mismatch")
    require(sha(owned_file(HELPER, 0o755)) == state["helper_sha256"], "owned helper drift")
    require(sha(owned_file(DROPIN, 0o644)) == state["dropin_sha256"] == sha(DROPIN_BYTES), "owned override drift")
    current = canonical_rules()
    require(current <= expected(), "external rules present; cannot stop shared daemon")
    status = kernel()
    if status["pid"] > 0:
        main_pid = run("systemctl", "show", "auditd.service", "-p", "MainPID", "--value")
        require(main_pid.isdigit() and int(main_pid) == status["pid"], "daemon ownership mismatch")
    if check:
        print(json.dumps({"changed": False, "plan": "rollback", "owned_rules": len(current)}))
        return
    for path, key in WATCHES:
        if f"-w {path} -p wa -k {key}" in current:
            run("/usr/sbin/auditctl", "-W", path, "-p", "wa", "-k", key)
    require(not canonical_rules(), "rollback did not remove only owned policy")
    # Explicit rollback never purges logs or package. Unit is ours and was absent before install.
    run("systemctl", "disable", "--now", "auditd.service")
    require(kernel()["pid"] == 0, "daemon remained active; review")
    if kernel()["enabled"] != data["initial_enabled"]:
        run("/usr/sbin/auditctl", "-e", str(data["initial_enabled"]))
    require(not os.path.lexists(MASK), "unexpected unit path")
    MASK.symlink_to("/dev/null")
    DROPIN.unlink()
    HELPER.unlink()
    DROPIN.parent.rmdir()
    run("systemctl", "daemon-reload")
    # state and original logs deliberately retained, no silent re-activation.
    print(json.dumps({"changed": True, "active": False, "logs_preserved": True}))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("activate", "rollback", "reconcile"))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    require(os.geteuid() == 0, "root required")
    if args.action == "reconcile":
        require(not args.check, "invalid check action")
        marker()
        reconcile()
    elif args.action == "activate":
        activate(args.check)
    else:
        rollback(args.check)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(json.dumps({"changed": False, "error": str(e), "operator_review": True}), file=sys.stderr)
        raise SystemExit(1)
