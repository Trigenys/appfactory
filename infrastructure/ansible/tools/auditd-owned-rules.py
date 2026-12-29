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
CONFIG = Path("/etc/audit/auditd.conf")
CONFIG_BACKUP = MARKER.parent / "auditd.conf.before"
LOGDIR = Path("/var/log/audit")
MASK = Path("/etc/systemd/system/auditd.service")
HELPER = Path("/usr/local/libexec/trigenys-auditd-rules.py")
DROPIN = Path("/etc/systemd/system/auditd.service.d/60-trigenys-sec02d.conf")
VERSION = "1:3.1.2-2.1ubuntu0.1"
DROPIN_BYTES = b"""[Unit]
RefuseManualStop=no
[Service]
ExecStartPre=/usr/bin/python3 /usr/local/libexec/trigenys-auditd-rules.py preflight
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
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_gid == 0
            and st.st_nlink == 1 and stat.S_IMODE(st.st_mode) == mode,
            f"unsafe ownership/type/mode: {path}")
    return path.read_bytes()


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def stable_parent(path, mode):
    if not path.exists():
        path.mkdir(mode=mode)
        fsync_dir(path.parent)
    st = path.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not(st.st_mode & 0o022),
            f"unsafe directory: {path}")


def write_new(path, data, mode):
    stable_parent(path.parent, 0o755)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, "wb") as f:
        os.fchown(f.fileno(), 0, 0)
        os.fchmod(f.fileno(), mode)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    fsync_dir(path.parent)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def kernel():
    result = {}
    for line in run("/usr/sbin/auditctl", "-s").splitlines():
        tokens = line.split()
        if len(tokens) == 2 and tokens[1].isdigit():
            result[tokens[0]] = int(tokens[1])
    require(result.get("enabled") in (0, 1), "kernel audit immutable or unknown")
    require(result.get("failure") in (0, 1), "kernel audit failure mode unsafe or unknown")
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
    verify_owned_boot()
    status = kernel()
    require(status["enabled"] == 1 and status["pid"] > 0, "auditd not enabled")
    main_pid = run("systemctl", "show", "auditd.service", "-p", "MainPID", "--value")
    require(main_pid.isdigit() and int(main_pid) == status["pid"], "daemon ownership mismatch")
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


def audit_config(allow_stock_group=False):
    cfg = CONFIG
    st = cfg.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
            and not(st.st_mode & 0o022), "unsafe audit config")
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
    groups = ("root", "adm") if allow_stock_group else ("root",)
    require(values.get("log_group", "root") in groups, "unexpected audit log group")
    require(values.get("tcp_listen_port", "0") in ("0", ""), "network listener configured")
    require(values.get("max_log_file_action") == "rotate", "rotation must be bounded")
    total = int(values["max_log_file"]) * int(values["num_logs"])
    require(0 < total <= 512, "audit retention exceeds 512 MiB or unknown")
    for key in ("space_left_action", "admin_space_left_action", "disk_full_action", "disk_error_action"):
        require(values.get(key) in ("syslog", "suspend", "rotate"), "unsafe audit failure policy")
    require(shutil.disk_usage("/var/log/audit").free >= (total + 1024) * 1024 * 1024, "insufficient disk headroom")
    require(values.get("plugin_dir", "/etc/audit/plugins.d") == "/etc/audit/plugins.d", "unexpected plugin directory")
    require(values.get("distribute_network", "no") == "no", "network distribution configured")
    require(values.get("overflow_action", "syslog") in ("syslog", "suspend", "ignore"), "unsafe dispatcher overflow policy")
    plugin_dir = Path("/etc/audit/plugins.d")
    if plugin_dir.exists():
        st = plugin_dir.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not(st.st_mode & 0o022), "unsafe plugin directory")
    for path in plugin_dir.glob("*.conf"):
        s = path.lstat()
        require(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and not(s.st_mode & 0o022), "unsafe plugin file")
        require(not re.search(r"(?im)^\s*active\s*=\s*yes\s*(?:#.*)?$", path.read_text()),
                "active remote/dispatcher plugin requires review")
    return values


def verify_log_paths(strict=False):
    st = LOGDIR.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not(st.st_mode & 0o022),
            "unsafe audit log directory")
    if strict:
        require(st.st_gid == 0 and not(st.st_mode & 0o077), "audit log directory not root-only")
    for path in LOGDIR.iterdir():
        st = path.lstat()
        require(re.fullmatch(r"audit\.log(?:\.[0-9]+)?", path.name) is not None
                and stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1,
                "unexpected audit log path")
        if strict:
            require(st.st_gid == 0 and not(st.st_mode & 0o077), "audit log not root-only")


def prepare_log_config():
    values = audit_config(allow_stock_group=True)
    verify_log_paths()
    original = CONFIG.read_bytes()
    updated = original
    if values.get("log_group") == "adm":
        updated, count = re.subn(rb"(?im)^([ \t]*log_group[ \t]*=[ \t]*)adm([ \t]*(?:#[^\r\n]*)?\r?)$",
                                 rb"\g<1>root\g<2>", original)
        require(count == 1, "stock audit log group cannot be safely normalized")
    return original, updated


def harden_log_config(original, updated):
    require(CONFIG.read_bytes() == original, "audit config changed during transaction")
    if updated != original:
        tmp = CONFIG.with_name("auditd.conf.trigenys-tmp")
        write_new(tmp, updated, 0o600)
        os.replace(tmp, CONFIG)
        fsync_dir(CONFIG.parent)
    os.chown(LOGDIR, 0, 0)
    os.chmod(LOGDIR, 0o700)
    for path in LOGDIR.iterdir():
        st = path.lstat()
        require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1,
                "unexpected audit log file during hardening")
        os.chown(path, 0, 0)
        os.chmod(path, stat.S_IMODE(st.st_mode) & 0o700)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    fsync_dir(LOGDIR)
    audit_config()
    verify_log_paths(strict=True)


def marker():
    require(os.geteuid() == 0, "must run as root")
    version = run("dpkg-query", "-W", "-f=${Version}", "auditd")
    require(version == VERSION, "unexpected auditd package version")
    try:
        parent = MARKER.parent.lstat()
        require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and stat.S_IMODE(parent.st_mode) == 0o700, "unsafe ownership directory")
        data = json.loads(owned_file(MARKER))
    except (OSError, ValueError, TypeError) as exc:
        raise RuntimeError("invalid package ownership marker") from exc
    require(isinstance(data, dict) and data.get("version") == version and data.get("initial_enabled") in (0, 1),
            "invalid package ownership marker")
    return data


def plan_activate():
    data = marker()
    require(MASK.is_symlink() and os.readlink(MASK) == "/dev/null", "service must be masked")
    require(not os.path.lexists(HELPER) and not os.path.lexists(DROPIN) and not os.path.lexists(STATE)
            and not os.path.lexists(CONFIG_BACKUP),
            "existing owned paths need separate review")
    require(not os.path.lexists(DROPIN.parent), "existing auditd service overrides need review")
    require(kernel()["pid"] == 0 and not canonical_rules(), "existing kernel policy or daemon")
    validate_paths()
    original, updated = prepare_log_config()
    return data, original, updated


def activate(check):
    data, original, updated = plan_activate()
    if check:
        print(json.dumps({"changed": False, "plan": "activate", "watch_count": len(WATCHES), "normalize_log_group": original != updated}))
        return
    # Persist ownership BEFORE service changes. On any interruption retain private state.
    helper_bytes = Path(__file__).read_bytes()
    write_new(STATE, json.dumps({"helper_sha256": sha(helper_bytes), "dropin_sha256": sha(DROPIN_BYTES),
                                 "initial_enabled": data["initial_enabled"],
                                 "config_before_sha256": sha(original), "config_sha256": sha(updated)}).encode() + b"\n", 0o600)
    write_new(CONFIG_BACKUP, original, 0o600)
    harden_log_config(original, updated)
    write_new(HELPER, helper_bytes, 0o755)
    write_new(DROPIN, DROPIN_BYTES, 0o644)
    # Only uninstall the exact mask established by the package stage.
    require(MASK.is_symlink() and os.readlink(MASK) == "/dev/null", "mask changed")
    MASK.unlink()
    fsync_dir(MASK.parent)
    try:
        run("systemctl", "daemon-reload")
        # Auditd package default augenrules is NOT run: drop-in replaces ExecStartPost.
        effective = run("systemctl", "show", "auditd.service", "-p", "ExecStartPost", "--value")
        require(str(HELPER) in effective and effective.count("path=") == 1
                and "augenrules" not in effective and "auditctl" not in effective,
                "unexpected rule loader")
        require(run("systemctl", "show", "auditd.service", "-p", "DropInPaths", "--value") == str(DROPIN),
                "unexpected effective systemd drop-ins")
        pre = run("systemctl", "show", "auditd.service", "-p", "ExecStartPre", "--value")
        require(str(HELPER) in pre and "preflight" in pre and pre.count("path=") == 1,
                "unexpected pre-start helper")
        for prop in ("ExecStop", "ExecStopPost"):
            effective_other = run("systemctl", "show", "auditd.service", "-p", prop, "--value")
            require("augenrules" not in effective_other and "auditctl" not in effective_other,
                    "unexpected additional audit rule loader")
        run("systemctl", "enable", "--now", "auditd.service")
        require(run("systemctl", "is-active", "auditd.service") == "active", "daemon not active")
        require(kernel()["pid"] > 0 and canonical_rules() == expected(), "runtime policy verification failed")
        verify_log_paths(strict=True)
    except Exception:
        # Do not continue with an enabled daemon on failed qualification.
        # This may itself fail closed if another administrator changed the rules/state.
        try:
            rollback(False)
        except Exception as repair_error:
            raise RuntimeError("activation failed; guarded rollback incomplete, console review required") from repair_error
        raise RuntimeError("activation failed; owned rollback completed; logs retained")
    print(json.dumps({"changed": True, "watch_count": len(WATCHES), "active": True}))


def owned_state(data):
    state = json.loads(owned_file(STATE))
    require(state.get("initial_enabled") == data["initial_enabled"], "ownership mismatch")
    require(sha(owned_file(CONFIG_BACKUP)) == state["config_before_sha256"], "config backup drift")
    return state


def verify_owned_unit(state):
    parent = DROPIN.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and parent.st_gid == 0 and not(parent.st_mode & 0o022)
            and list(DROPIN.parent.iterdir()) == [DROPIN], "foreign auditd override")
    require(sha(owned_file(HELPER, 0o755)) == state["helper_sha256"], "owned helper drift")
    require(sha(owned_file(DROPIN, 0o644)) == state["dropin_sha256"] == sha(DROPIN_BYTES), "owned override drift")


def verify_owned_boot():
    state = owned_state(marker())
    verify_owned_unit(state)
    require(sha(CONFIG.read_bytes()) == state["config_sha256"], "audit config drift")
    audit_config()
    verify_log_paths(strict=True)
    require(canonical_rules() <= expected(), "unmanaged audit rules present")


def mask_state():
    if not os.path.lexists(MASK):
        return False
    require(MASK.is_symlink() and os.readlink(MASK) == "/dev/null", "unexpected unit path")
    return True


def finish_masked_cleanup(data, state, check):
    """Resume only the empty owned drop-in directory after guarded rollback.

    The same safe layout can arise late in an interrupted activation. Never
    start a service, change kernel policy, or remove an unknown file here.
    """
    require(mask_state(), "incomplete rollback requires exact mask")
    status = kernel()
    require(status["pid"] == 0 and status["enabled"] == data["initial_enabled"]
            and status["failure"] == data["initial_failure"] and not canonical_rules(),
            "incomplete rollback kernel baseline changed")
    require(run("systemctl", "show", "auditd.service", "-p", "ActiveState", "--value") in ("inactive", "failed"),
            "incomplete rollback service not stopped")
    parent = DROPIN.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and parent.st_gid == 0
            and not(parent.st_mode & 0o022) and not list(DROPIN.parent.iterdir()),
            "foreign auditd override")
    if os.path.lexists(HELPER):
        require(sha(owned_file(HELPER, 0o755)) == state["helper_sha256"], "owned helper drift")
    require(sha(CONFIG.read_bytes()) == state["config_sha256"], "audit config drift")
    if check:
        print(json.dumps({"changed": False, "plan": "rollback_cleanup", "owned_rules": 0}))
        return
    if os.path.lexists(HELPER):
        HELPER.unlink()
        fsync_dir(HELPER.parent)
    # Reload before removing the last directory, so another interruption
    # remains distinguishable from a completed, reloaded rollback.
    run("systemctl", "daemon-reload")
    if run("systemctl", "show", "auditd.service", "-p", "ActiveState", "--value") == "failed":
        run("systemctl", "reset-failed", "auditd.service")
    require(run("systemctl", "show", "auditd.service", "-p", "ActiveState", "--value") == "inactive",
            "rollback did not make service inactive")
    require(mask_state() and not list(DROPIN.parent.iterdir()), "incomplete rollback layout changed")
    DROPIN.parent.rmdir()
    fsync_dir(DROPIN.parent.parent)
    print(json.dumps({"changed": True, "active": False, "logs_preserved": True}))


def rollback(check):
    data = marker()
    state = owned_state(data)
    if not os.path.lexists(HELPER) and not os.path.lexists(DROPIN.parent):
        status = kernel()
        require(MASK.is_symlink() and os.readlink(MASK) == "/dev/null"
                and status["pid"] == 0 and status["enabled"] == data["initial_enabled"]
                and not canonical_rules(), "terminal rollback state changed")
        require(run("systemctl", "show", "auditd.service", "-p", "ActiveState", "--value") == "inactive",
                "terminal service not inactive")
        print(json.dumps({"changed": False, "active": False, "logs_preserved": True}))
        return
    if os.path.lexists(DROPIN.parent) and not os.path.lexists(DROPIN):
        finish_masked_cleanup(data, state, check)
        return
    verify_owned_unit(state)
    # Both check and apply validate the mask BEFORE any policy or unit change.
    masked = mask_state()
    current = canonical_rules()
    require(current <= expected(), "external rules present; cannot stop shared daemon")
    status = kernel()
    require(status["failure"] == data["initial_failure"], "kernel failure baseline changed")
    require(sha(CONFIG.read_bytes()) == state["config_sha256"], "audit config drift")
    if masked:
        require(status["pid"] == 0, "masked service has an audit daemon; console review")
        require(run("systemctl", "show", "auditd.service", "-p", "ActiveState", "--value") in ("inactive", "failed"),
                "masked service not stopped; console review")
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
    if masked:
        # Interrupted activation before mask unlink: keep the exact mask; never unmask.
        run("systemctl", "disable", "auditd.service")
    else:
        run("systemctl", "disable", "--now", "auditd.service")
    require(kernel()["pid"] == 0, "daemon remained active; review")
    if kernel()["enabled"] != data["initial_enabled"]:
        run("/usr/sbin/auditctl", "-e", str(data["initial_enabled"]))
    require(mask_state() == masked, "unit path changed during rollback")
    if not masked:
        MASK.symlink_to("/dev/null")
    fsync_dir(MASK.parent)
    DROPIN.unlink()
    fsync_dir(DROPIN.parent)
    # Keep the exact empty directory until systemd is reloaded; interruptions
    # at every cleanup boundary can now use the same guarded resume path.
    finish_masked_cleanup(data, state, False)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("activate", "rollback", "preflight", "reconcile"))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    require(os.geteuid() == 0, "root required")
    virt = subprocess.run(["systemd-detect-virt", "--container", "--quiet"], check=False, timeout=5)
    require(virt.returncode == 1, "requires independent kernel, not a container")
    if args.action == "preflight":
        require(not args.check, "invalid preflight check action")
        verify_owned_boot()
        require(kernel()["pid"] == 0, "existing audit daemon")
    elif args.action == "reconcile":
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
