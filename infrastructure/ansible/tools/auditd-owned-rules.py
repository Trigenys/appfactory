#!/usr/bin/env python3
"""SEC-02D local change watches; no broad exec or global audit operations."""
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
BEFORE_STATE = MARKER.parent / "rules.json.before"
BEFORE_HELPER = MARKER.parent / "helper.before"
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
# WATCHES are mandatory: root-owned and present, or auditd does not start. Everything below is
# watched when its parent exists and no component is a symlink; a missing leaf is still watched
# so that its creation is recorded. The list resolved at install time is recorded in STATE.
SYSTEM_WATCHES = tuple((path, "trigenys_" + key) for key, paths in (
    ("identity", ("/etc/shadow", "/etc/gshadow")),
    ("privilege", ("/etc/pam.d",)),
    ("persistence", ("/etc/crontab", "/etc/cron.hourly", "/etc/cron.daily", "/etc/cron.weekly",
                     "/etc/cron.monthly", "/var/spool/cron", "/etc/systemd/user",
                     "/usr/lib/systemd/system", "/usr/lib/systemd/user", "/usr/local/lib/systemd",
                     "/var/lib/systemd/linger", "/etc/rc.local", "/etc/update-motd.d")),
    ("preload", ("/etc/ld.so.preload", "/etc/ld.so.conf", "/etc/ld.so.conf.d")),
    ("profile", ("/etc/profile", "/etc/profile.d", "/etc/bash.bashrc", "/etc/environment")),
    ("modules", ("/etc/modules", "/etc/modules-load.d", "/etc/modprobe.d")),
    ("binaries", ("/usr/local/bin", "/usr/local/sbin")),
    ("audit", ("/etc/audit", "/usr/local/libexec", "/etc/trigenys-vector-sender")),
) for path in paths)
# Per account (root and regular users). Never the whole home: CI workspaces would flood the log.
USER_WATCHES = (
    (".ssh", "trigenys_authkeys"),
    (".config/systemd", "trigenys_persistence"),
    (".bashrc", "trigenys_profile"),
    (".profile", "trigenys_profile"),
    (".bash_profile", "trigenys_profile"),
)
# Self-hosted CI runners, found through the root-owned units their svc.sh installs. Only the
# fixed files a job can rewrite to persist: self-update replaces bin and externals, and the
# work directory belongs to jobs.
RUNNER_UNITS = Path("/etc/systemd/system")
RUNNER_FILES = ("runsvc.sh", "svc.sh", ".env", ".path", ".runner", ".credentials", ".credentials_rsaparams")
# Module loads by a logged-in session. Written exactly as `auditctl -l` prints them.
SYSCALL_RULES = tuple(
    f"-a always,exit -F arch={arch} -S init_module,delete_module,finit_module -F auid!=-1 -F key=trigenys_modules"
    for arch in ("b64", "b32"))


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


def watch_line(path, key):
    return f"-w {path} -p wa -k {key}"


def required_rules():
    return [watch_line(path, key) for path, key in WATCHES]


def account_homes():
    import pwd
    return sorted({entry.pw_dir for entry in pwd.getpwall()
                   if (entry.pw_uid == 0 or 1000 <= entry.pw_uid < 65534)
                   and (entry.pw_dir == "/root" or entry.pw_dir.startswith("/home/"))})


def watchable(path):
    """An account owner controls paths in their home: never follow their symlinks."""
    if not re.fullmatch(r"(?:/[A-Za-z0-9_.-]+)+", path) or "/.." in path:
        return False
    current = Path(path)
    if not current.parent.is_dir():
        return False
    return not any(part.is_symlink() for part in (current, *current.parents))


def runner_dirs():
    return sorted({line.split("=", 1)[1].strip()
                   for unit in RUNNER_UNITS.glob("actions.runner.*.service")
                   for line in unit.read_text(errors="replace").splitlines()
                   if line.startswith("WorkingDirectory=")})


def desired_rules():
    optional = list(SYSTEM_WATCHES)
    optional += [(f"{home}/{name}", key) for home in account_homes() for name, key in USER_WATCHES]
    optional += [(f"{directory}/{name}", "trigenys_runner") for directory in runner_dirs() for name in RUNNER_FILES]
    rules = required_rules() + [watch_line(path, key) for path, key in optional if watchable(path)]
    return list(dict.fromkeys(rules + list(SYSCALL_RULES)))


def recorded_rules(state):
    """State written before rules were recorded owns exactly the mandatory watches."""
    rules = state.get("rules", required_rules())
    require(isinstance(rules, list) and all(isinstance(line, str) and line.startswith(("-w /", "-a always,exit "))
                                            and "trigenys_" in line for line in rules), "invalid recorded rules")
    return rules


def add_rules(rules, strict):
    """Load missing rules. Outside strict mode, one optional path must not stop auditd at boot."""
    present = canonical_rules()
    added, skipped = [], 0
    try:
        for line in rules:
            if line in present:
                continue
            optional = line not in required_rules()
            if not strict and optional and line.startswith("-w ") and not watchable(line.split()[1]):
                skipped += 1
                continue
            try:
                run("/usr/sbin/auditctl", *line.split())
            except RuntimeError:
                if strict or not optional:
                    raise
                skipped += 1
                continue
            added.append(line)
        require(canonical_rules() == present | set(added), "owned policy verification failed")
    except Exception:
        remove_rules(reversed(added), best_effort=True)
        raise
    if skipped:
        print(json.dumps({"warning": "optional audit rules not loaded", "count": skipped}), file=sys.stderr)


def remove_rules(rules, best_effort=False):
    for line in rules:
        args = line.split()
        args[0] = {"-w": "-W", "-a": "-d"}[args[0]]
        try:
            run("/usr/sbin/auditctl", *args)
        except RuntimeError:
            if not best_effort:
                raise


def validate_paths():
    for path, _ in WATCHES:
        st = Path(path).lstat()
        require(st.st_uid == 0 and (stat.S_ISREG(st.st_mode) or stat.S_ISDIR(st.st_mode))
                and not (st.st_mode & 0o022), f"watch path missing or unsafe: {path}")


def reconcile():
    state = verify_owned_boot()
    require_owned_daemon()
    validate_paths()
    rules = recorded_rules(state)
    require(canonical_rules() <= set(rules), "unmanaged policy detected; no rules changed")
    add_rules(rules, strict=False)


def require_owned_daemon():
    status = kernel()
    require(status["enabled"] == 1 and status["pid"] > 0, "auditd not enabled")
    main_pid = run("systemctl", "show", "auditd.service", "-p", "MainPID", "--value")
    require(main_pid.isdigit() and int(main_pid) == status["pid"], "daemon ownership mismatch")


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
    rules = desired_rules()
    if check:
        print(json.dumps({"changed": False, "plan": "activate", "watch_count": len(rules), "normalize_log_group": original != updated}))
        return
    # Persist ownership BEFORE service changes. On any interruption retain private state.
    helper_bytes = Path(__file__).read_bytes()
    write_new(STATE, json.dumps({"helper_sha256": sha(helper_bytes), "dropin_sha256": sha(DROPIN_BYTES),
                                 "initial_enabled": data["initial_enabled"],
                                 "config_before_sha256": sha(original), "config_sha256": sha(updated),
                                 "rules": rules}).encode() + b"\n", 0o600)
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
        require(kernel()["pid"] > 0 and canonical_rules() == set(rules), "runtime policy verification failed")
        verify_log_paths(strict=True)
    except Exception:
        # Do not continue with an enabled daemon on failed qualification.
        # This may itself fail closed if another administrator changed the rules/state.
        try:
            rollback(False)
        except Exception as repair_error:
            raise RuntimeError("activation failed; guarded rollback incomplete, console review required") from repair_error
        raise RuntimeError("activation failed; owned rollback completed; logs retained")
    print(json.dumps({"changed": True, "watch_count": len(rules), "active": True}))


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
    require(canonical_rules() <= set(recorded_rules(state)), "unmanaged audit rules present")
    return state


def replace_file(path, data, mode):
    tmp = path.with_name(path.name + ".new")
    if os.path.lexists(tmp):
        owned_file(tmp, mode)  # only our own interrupted write is removed
        tmp.unlink()
    write_new(tmp, data, mode)
    os.replace(tmp, path)
    fsync_dir(path.parent)


def upgrade(check):
    """Move an active installation to this helper and its rules, without restarting auditd."""
    data = marker()
    state = owned_state(data)
    require(not mask_state(), "service is masked; nothing active to upgrade")
    new_helper = Path(__file__).read_bytes()
    old_helper = owned_file(HELPER, 0o755)
    require(sha(old_helper) in (state["helper_sha256"], sha(new_helper)), "owned helper drift")
    verify_owned_unit({**state, "helper_sha256": sha(old_helper)})
    require(sha(CONFIG.read_bytes()) == state["config_sha256"], "audit config drift")
    audit_config()
    verify_log_paths(strict=True)
    require_owned_daemon()
    validate_paths()
    previous, desired = recorded_rules(state), desired_rules()
    current = canonical_rules()
    require(current <= set(previous) | set(desired), "unmanaged policy detected; no rules changed")
    stale, missing = sorted(current - set(desired)), set(desired) - current
    installed = sha(old_helper) == state["helper_sha256"] == sha(new_helper) and previous == desired
    if check or (installed and not stale and not missing):
        print(json.dumps({"changed": False, "plan": "upgrade", "add": len(missing), "remove": len(stale)}))
        return
    # The revert point is replaced only from a consistent installation, never from a half upgrade.
    consistent = sha(old_helper) == state["helper_sha256"] and current == set(previous)
    if consistent or not (os.path.lexists(BEFORE_STATE) and os.path.lexists(BEFORE_HELPER)):
        replace_file(BEFORE_STATE, owned_file(STATE), 0o600)
        replace_file(BEFORE_HELPER, old_helper, 0o600)
    try:
        # Every step leaves the loaded rules inside the recorded set.
        remove_rules(stale)
        replace_file(HELPER, new_helper, 0o755)
        replace_file(STATE, json.dumps({**state, "helper_sha256": sha(new_helper), "rules": desired}).encode() + b"\n", 0o600)
        add_rules(desired, strict=True)
        require(canonical_rules() == set(desired), "runtime policy verification failed")
    except Exception:
        try:
            revert(False, quiet=True)
        except Exception as repair_error:
            raise RuntimeError("upgrade failed; revert incomplete, console review required") from repair_error
        raise RuntimeError("upgrade failed; previous rules restored")
    print(json.dumps({"changed": True, "watch_count": len(desired), "added": len(missing), "removed": len(stale)}))


def revert(check, quiet=False):
    """Undo the last upgrade: previous helper, state and rules. auditd keeps running."""
    data = marker()
    state = owned_state(data)
    if not os.path.lexists(BEFORE_STATE):
        print(json.dumps({"changed": False, "plan": "revert", "reason": "no upgrade to revert"}))
        return
    before_bytes, helper_bytes = owned_file(BEFORE_STATE), owned_file(BEFORE_HELPER)
    before = json.loads(before_bytes)
    require(before["helper_sha256"] == sha(helper_bytes), "revert point drift")
    require(not mask_state(), "service is masked; use rollback")
    require_owned_daemon()
    previous = recorded_rules(before)
    current = canonical_rules()
    require(current <= set(previous) | set(recorded_rules(state)), "unmanaged policy detected; no rules changed")
    stale = sorted(current - set(previous))
    if check:
        print(json.dumps({"changed": False, "plan": "revert", "remove": len(stale)}))
        return
    remove_rules(stale)
    replace_file(STATE, before_bytes, 0o600)
    replace_file(HELPER, helper_bytes, 0o755)
    add_rules(previous, strict=False)
    BEFORE_STATE.unlink()
    BEFORE_HELPER.unlink()
    fsync_dir(MARKER.parent)
    if not quiet:
        print(json.dumps({"changed": True, "watch_count": len(previous), "removed": len(stale)}))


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
    # Configuration is not a rollback-owned artifact: preserve it verbatim,
    # even if missing or changed. Ownership of rules and unit is checked above.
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
    require(current <= set(recorded_rules(state)), "external rules present; cannot stop shared daemon")
    status = kernel()
    require(status["failure"] == data["initial_failure"], "kernel failure baseline changed")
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
    remove_rules(sorted(current))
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
    parser.add_argument("action", choices=("activate", "upgrade", "revert", "rollback", "preflight", "reconcile"))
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
    elif args.action == "upgrade":
        upgrade(args.check)
    elif args.action == "revert":
        revert(args.check)
    else:
        rollback(args.check)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(json.dumps({"changed": False, "error": str(e), "operator_review": True}), file=sys.stderr)
        raise SystemExit(1)
