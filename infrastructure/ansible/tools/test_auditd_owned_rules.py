"""Fault-boundary regression tests for SEC-02D; no host audit mutations."""

import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from types import SimpleNamespace
from unittest import mock


HELPER = Path(__file__).with_name("auditd-owned-rules.py")
spec = importlib.util.spec_from_file_location("auditd_owned_rules", HELPER)
rules = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rules)


class InterruptedRollback(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        self.mask = base / "auditd.service"
        self.helper = base / "owned-helper"
        self.dropin = base / "auditd.service.d" / "60-trigenys-sec02d.conf"
        self.dropin.parent.mkdir()
        self.helper.write_text("fixture")
        self.dropin.write_bytes(rules.DROPIN_BYTES)
        self.config = base / "auditd.conf"
        self.config.write_text("fixture config")
        self.state = {"helper_sha256": rules.sha(self.helper.read_bytes()),
                      "config_sha256": rules.sha(self.config.read_bytes())}
        self.status = {"pid": 0, "enabled": 1, "failure": 1, "lost": 0}
        self.current = set()
        self.calls = []
        for name, value in {
            "MASK": self.mask,
            "HELPER": self.helper,
            "DROPIN": self.dropin,
            "CONFIG": self.config,
            "marker": lambda: {"initial_enabled": 1, "initial_failure": 1},
            "owned_state": lambda _data: self.state,
            "owned_file": lambda path, mode=0o600: path.read_bytes(),
            "verify_owned_unit": lambda _state: None,
            "kernel": lambda: self.status.copy(),
            "canonical_rules": lambda: self.current.copy(),
            "run": self._run,
        }.items():
            patcher = mock.patch.object(rules, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

        real_lstat = Path.lstat
        def fixture_lstat(path, *args, **kwargs):
            st = real_lstat(path, *args, **kwargs)
            if path == self.dropin.parent:
                return SimpleNamespace(st_mode=st.st_mode, st_uid=0, st_gid=0)
            return st
        patcher = mock.patch.object(Path, "lstat", fixture_lstat)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _run(self, *args):
        self.calls.append(args)
        if args[:2] == ("systemctl", "show"):
            if "ActiveState" in args:
                return "inactive"
            if "UnitFileState" in args:
                return "masked" if self.mask.is_symlink() else "disabled"
            if "MainPID" in args:
                return "0"
        if args[:2] == ("systemctl", "is-active"):
            return "inactive"
        if args[:2] == ("systemctl", "is-enabled"):
            return "masked"
        if args[:2] in (("systemctl", "daemon-reload"), ("systemctl", "disable")):
            if "--now" not in args:
                return ""
        raise AssertionError(f"Unexpected or unsafe command: {args}")

    def _rollback(self, check):
        output = io.StringIO()
        with redirect_stdout(output):
            rules.rollback(check)
        return json.loads(output.getvalue().splitlines()[-1])

    def _assert_no_mutation(self):
        self.assertTrue(self.helper.is_file())
        self.assertTrue(self.dropin.is_file())
        self.assertTrue(all(call[1] in ("show", "is-active", "is-enabled")
                            for call in self.calls))

    def test_masked_before_unlink_check_apply_and_terminal_replay(self):
        self.mask.symlink_to("/dev/null")
        self.assertFalse(self._rollback(True)["changed"])
        self._assert_no_mutation()
        self.assertEqual(os.readlink(self.mask), "/dev/null")
        self.assertTrue(self._rollback(False)["changed"])
        self.assertEqual(os.readlink(self.mask), "/dev/null")
        self.assertFalse(os.path.lexists(self.helper))
        self.assertFalse(os.path.lexists(self.dropin.parent))
        self.assertNotIn(("systemctl", "disable", "--now", "auditd.service"), self.calls)
        self.calls.clear()
        self.assertFalse(self._rollback(True)["changed"])
        self.assertFalse(self._rollback(False)["changed"])
        self.assertEqual(os.readlink(self.mask), "/dev/null")
        self.assertTrue(all(args[1] in ("show", "is-active", "is-enabled") for args in self.calls))

    def test_foreign_mask_symlink_refused_during_check_and_apply(self):
        self.mask.symlink_to("/unowned/unit")
        for check in (True, False):
            with self.subTest(check=check):
                self.calls.clear()
                with self.assertRaisesRegex(RuntimeError, r"(?i)(mask|unit path)"):
                    self._rollback(check)
                self._assert_no_mutation()
                self.assertEqual(os.readlink(self.mask), "/unowned/unit")

    def test_foreign_regular_unit_refused_during_check_and_apply(self):
        self.mask.write_text("foreign custom unit")
        for check in (True, False):
            with self.subTest(check=check):
                self.calls.clear()
                with self.assertRaisesRegex(RuntimeError, r"(?i)(mask|unit path)"):
                    self._rollback(check)
                self._assert_no_mutation()
                self.assertEqual(self.mask.read_text(), "foreign custom unit")

    def test_masked_state_with_live_daemon_is_not_silently_adopted(self):
        self.mask.symlink_to("/dev/null")
        self.status["pid"] = 4321
        for check in (True, False):
            with self.subTest(check=check):
                self.calls.clear()
                with self.assertRaises(RuntimeError):
                    self._rollback(check)
                self._assert_no_mutation()


    def test_resume_after_dropin_unlink_with_or_without_helper(self):
        self.mask.symlink_to("/dev/null")
        self.dropin.unlink()
        plan = self._rollback(True)
        self.assertEqual(plan["plan"], "rollback_cleanup")
        self.assertTrue(self.helper.exists())
        self.assertTrue(self.dropin.parent.exists())
        self.assertTrue(all(call[1] == "show" for call in self.calls))
        # Interrupt a real cleanup immediately after helper unlink.
        with mock.patch.object(rules, "fsync_dir", side_effect=OSError("cut")):
            with self.assertRaisesRegex(OSError, "cut"):
                self._rollback(False)
        self.assertFalse(self.helper.exists())
        self.assertTrue(self.dropin.parent.exists())
        self.assertEqual(self._rollback(True)["plan"], "rollback_cleanup")
        self.assertTrue(self._rollback(False)["changed"])
        self.assertFalse(self.dropin.parent.exists())
        self.assertFalse(self._rollback(False)["changed"])

    def test_cleanup_refuses_foreign_entry_or_guard_drift(self):
        self.mask.symlink_to("/dev/null")
        self.dropin.unlink()
        foreign = self.dropin.parent / "foreign.conf"
        foreign.write_text("foreign")
        for check in (True, False):
            with self.assertRaisesRegex(RuntimeError, "foreign auditd override"):
                self._rollback(check)
        self.assertTrue(foreign.exists())
        foreign.unlink()
        original = self.helper.read_bytes()
        self.helper.write_bytes(b"foreign")
        for check in (True, False):
            with self.assertRaisesRegex(RuntimeError, "owned helper drift"):
                self._rollback(check)
        self.helper.write_bytes(original)
        self.status["pid"] = 7
        for check in (True, False):
            with self.assertRaisesRegex(RuntimeError, "kernel baseline changed"):
                self._rollback(check)
        self.status["pid"] = 0
        self.current.add("foreign rule")
        for check in (True, False):
            with self.assertRaisesRegex(RuntimeError, "kernel baseline changed"):
                self._rollback(check)
        self.assertTrue(self.helper.exists())
        self.assertTrue(self.dropin.parent.exists())

    def test_cleanup_refuses_missing_mask(self):
        self.dropin.unlink()
        for check in (True, False):
            with self.assertRaisesRegex(RuntimeError, "requires exact mask"):
                self._rollback(check)
        self.assertTrue(self.helper.exists())
        self.assertTrue(self.dropin.parent.exists())

    def test_rollback_preserves_changed_config(self):
        self.mask.symlink_to("/dev/null")
        self.config.write_bytes(b"changed config\n")
        before = self.config.stat()
        self.assertEqual(self._rollback(True)["plan"], "rollback")
        self.assertTrue(self._rollback(False)["changed"])
        self.assertEqual(self.config.read_bytes(), b"changed config\n")
        self.assertEqual(self.config.stat().st_mtime_ns, before.st_mtime_ns)
        self.assertFalse(self._rollback(False)["changed"])

    def test_interrupted_cleanup_preserves_changed_config(self):
        self.mask.symlink_to("/dev/null")
        self.dropin.unlink()
        self.config.write_bytes(b"changed after interruption\n")
        self.assertEqual(self._rollback(True)["plan"], "rollback_cleanup")
        self.assertTrue(self._rollback(False)["changed"])
        self.assertEqual(self.config.read_bytes(), b"changed after interruption\n")
        self.assertFalse(self._rollback(False)["changed"])

    def test_rollback_does_not_recreate_missing_config(self):
        self.mask.symlink_to("/dev/null")
        self.config.unlink()
        self.assertFalse(self._rollback(True)["changed"])
        self.assertTrue(self._rollback(False)["changed"])
        self.assertFalse(self.config.exists())


class OwnershipMarkerDiagnostics(unittest.TestCase):
    def test_missing_empty_malformed_marker_has_bounded_reason(self):
        marker = mock.Mock()
        marker.parent.lstat.return_value = SimpleNamespace(
            st_mode=stat.S_IFDIR | 0o700, st_uid=0, st_gid=0
        )
        for contents in (FileNotFoundError("private-path-fixture"), b"", b"{", b"[]"):
            with self.subTest(contents=contents):
                kwargs = {"side_effect": contents} if isinstance(contents, Exception) else {"return_value": contents}
                with mock.patch.object(rules, "MARKER", marker), \
                        mock.patch.object(rules.os, "geteuid", return_value=0), \
                        mock.patch.object(rules, "run", return_value=rules.VERSION), \
                        mock.patch.object(rules, "owned_file", **kwargs):
                    with self.assertRaisesRegex(RuntimeError, r"^invalid package ownership marker$"):
                        rules.marker()


class DurableWrites(unittest.TestCase):
    def test_write_new_syncs_file_then_containing_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "marker.json"
            types = []
            real_fsync = os.fsync

            def observed_fsync(fd):
                types.append(stat.S_IFMT(os.fstat(fd).st_mode))
                real_fsync(fd)

            with mock.patch.object(rules, "stable_parent"), \
                    mock.patch.object(rules.os, "fchown"), \
                    mock.patch.object(rules.os, "fsync", side_effect=observed_fsync):
                rules.write_new(target, b'{"fixture":true}\n', 0o600)
            self.assertEqual(target.read_bytes(), b'{"fixture":true}\n')
            self.assertIn(stat.S_IFREG, types)
            self.assertIn(stat.S_IFDIR, types)
            self.assertLess(types.index(stat.S_IFREG), len(types) - 1 - types[::-1].index(stat.S_IFDIR))


class FakeKernelRules:
    """Just enough of auditctl: -w/-W and -a/-d round-trip through the canonical listing."""

    def __init__(self):
        self.loaded = set()
        self.calls = []
        self.fail_on = None

    def run(self, *args):
        self.calls.append(args)
        if args[0] != "/usr/sbin/auditctl":
            raise AssertionError(f"Unexpected or unsafe command: {args}")
        flag = args[1]
        line = " ".join(({"-W": "-w", "-d": "-a"}.get(flag, flag),) + args[2:])
        if flag in ("-w", "-a"):
            if self.fail_on and self.fail_on in line:
                raise RuntimeError("command failed: auditctl")
            self.loaded.add(line)
        else:
            self.loaded.remove(line)
        return ""


class RuleSelection(unittest.TestCase):
    def test_legacy_state_owns_exactly_the_eight_mandatory_watches(self):
        self.assertEqual(rules.recorded_rules({}), rules.required_rules())
        self.assertEqual(len(rules.required_rules()), 8)

    def test_recorded_rules_reject_foreign_entries(self):
        for value in (["-w /etc/passwd -p wa -k other"], ["-D"], "trigenys_", [1]):
            with self.assertRaises(RuntimeError):
                rules.recorded_rules({"rules": value})

    def test_paths_cover_every_requested_persistence_surface(self):
        paths = {path for path, _ in rules.SYSTEM_WATCHES}
        self.assertTrue({"/etc/shadow", "/etc/gshadow", "/etc/crontab", "/etc/cron.daily", "/var/spool/cron",
                         "/etc/systemd/user", "/usr/lib/systemd/system", "/etc/ld.so.preload",
                         "/etc/profile.d", "/etc/modprobe.d", "/usr/local/bin", "/usr/local/sbin"} <= paths)
        self.assertFalse(paths & {path for path, _ in rules.WATCHES})
        self.assertEqual(len(rules.SYSCALL_RULES), 2)

    def test_missing_leaf_is_watched_but_missing_parent_and_symlinks_are_not(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp).resolve() / "home"
            home.mkdir()
            (home / "target").mkdir()
            (home / ".ssh").symlink_to(home / "target")
            self.assertTrue(rules.watchable(str(home / ".bashrc")))
            self.assertFalse(rules.watchable(str(home / ".config" / "systemd")))
            self.assertFalse(rules.watchable(str(home / ".ssh")))
            self.assertFalse(rules.watchable(str(home / ".ssh" / "authorized_keys")))
            self.assertFalse(rules.watchable(str(home / "with space")))
            with mock.patch.object(rules, "account_homes", return_value=[str(home)]), \
                    mock.patch.object(rules, "SYSTEM_WATCHES", ()):
                desired = rules.desired_rules()
            self.assertIn(rules.watch_line(f"{home}/.bashrc", "trigenys_profile"), desired)
            self.assertFalse(any("/.ssh" in line for line in desired))
            self.assertEqual(desired[:8], rules.required_rules())

    def test_runner_fixed_files_are_watched_from_their_units_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            units = Path(tmp).resolve()
            runner = units / "runner"
            runner.mkdir()
            (units / "actions.runner.example.service").write_text(f"[Service]\nWorkingDirectory={runner}\n")
            (units / "actions.runner.gone.service").write_text(f"[Service]\nWorkingDirectory={units}/gone\n")
            (units / "actions.runner.odd.service").write_text("[Service]\nWorkingDirectory=-~\n")
            (units / "other.service").write_text(f"[Service]\nWorkingDirectory={units}\n")
            with mock.patch.object(rules, "RUNNER_UNITS", units), \
                    mock.patch.object(rules, "account_homes", return_value=[]), \
                    mock.patch.object(rules, "SYSTEM_WATCHES", ()):
                desired = rules.desired_rules()
        watched = [line for line in desired if line.endswith("-k trigenys_runner")]
        self.assertEqual(watched, [rules.watch_line(f"{runner}/{name}", "trigenys_runner")
                                   for name in rules.RUNNER_FILES])


class RuleLoading(unittest.TestCase):
    def setUp(self):
        self.kernel = FakeKernelRules()
        for name, value in {"run": self.kernel.run, "canonical_rules": lambda: set(self.kernel.loaded),
                            "watchable": lambda _path: True}.items():
            patcher = mock.patch.object(rules, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.optional = rules.watch_line("/home/fixture/.ssh", "trigenys_authkeys")

    def test_boot_tolerates_an_optional_failure_but_qualification_does_not(self):
        self.kernel.fail_on = "/home/fixture"
        wanted = rules.required_rules() + [self.optional]
        with redirect_stderr(io.StringIO()) as errors:
            rules.add_rules(wanted, strict=False)
        self.assertEqual(self.kernel.loaded, set(rules.required_rules()))
        self.assertIn('"count": 1', errors.getvalue())
        self.kernel.loaded.clear()
        with self.assertRaises(RuntimeError):
            rules.add_rules(wanted, strict=True)
        self.assertEqual(self.kernel.loaded, set())

    def test_mandatory_failure_stops_even_at_boot_and_removes_what_was_added(self):
        self.kernel.fail_on = "/etc/sudoers.d"
        with self.assertRaises(RuntimeError):
            rules.add_rules(rules.required_rules(), strict=False)
        self.assertEqual(self.kernel.loaded, set())

    def test_syscall_rules_are_removed_with_delete_syntax(self):
        rules.add_rules(list(rules.SYSCALL_RULES), strict=True)
        rules.remove_rules(rules.SYSCALL_RULES)
        self.assertEqual(self.kernel.loaded, set())
        self.assertEqual([call[1] for call in self.kernel.calls], ["-a", "-a", "-d", "-d"])


class UpgradeAndRevert(unittest.TestCase):
    OLD_HELPER = b"previous helper\n"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        self.state_path = base / "rules.json"
        self.helper = base / "installed-helper"
        self.config = base / "auditd.conf"
        self.before_state = base / "rules.json.before"
        self.before_helper = base / "helper.before"
        self.config.write_text("fixture config")
        self.helper.write_bytes(self.OLD_HELPER)
        self.original = json.dumps({"helper_sha256": rules.sha(self.OLD_HELPER), "initial_enabled": 1,
                                    "config_sha256": rules.sha(self.config.read_bytes())}).encode() + b"\n"
        self.state_path.write_bytes(self.original)
        self.kernel = FakeKernelRules()
        self.kernel.loaded = set(rules.required_rules())
        self.desired = rules.required_rules() + [rules.watch_line("/etc/shadow", "trigenys_identity"),
                                                 *rules.SYSCALL_RULES]
        for name, value in {
            "STATE": self.state_path, "HELPER": self.helper, "CONFIG": self.config,
            "MARKER": base / "installed.json",
            "BEFORE_STATE": self.before_state, "BEFORE_HELPER": self.before_helper,
            "marker": lambda: {"initial_enabled": 1},
            "owned_state": lambda _data: json.loads(self.state_path.read_bytes()),
            "owned_file": lambda path, mode=0o600: path.read_bytes(),
            "write_new": lambda path, data, mode: path.write_bytes(data),
            "fsync_dir": lambda _path: None, "mask_state": lambda: False,
            "verify_owned_unit": lambda _state: None, "require_owned_daemon": lambda: None,
            "validate_paths": lambda: None, "audit_config": lambda: {},
            "verify_log_paths": lambda strict=False: None, "watchable": lambda _path: True,
            "desired_rules": lambda: list(self.desired),
            "run": self.kernel.run, "canonical_rules": lambda: set(self.kernel.loaded),
        }.items():
            patcher = mock.patch.object(rules, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def call(self, function, check=False):
        with redirect_stdout(io.StringIO()) as output:
            function(check)
        return json.loads(output.getvalue().splitlines()[-1])

    def state(self):
        return json.loads(self.state_path.read_bytes())

    def assert_previous_installation(self):
        self.assertEqual(self.kernel.loaded, set(rules.required_rules()))
        self.assertEqual(self.helper.read_bytes(), self.OLD_HELPER)
        self.assertEqual(self.state_path.read_bytes(), self.original)

    def test_check_is_read_only_then_upgrade_is_idempotent_and_reversible(self):
        plan = self.call(rules.upgrade, check=True)
        self.assertEqual((plan["changed"], plan["add"], plan["remove"]), (False, 3, 0))
        self.assert_previous_installation()
        self.assertFalse(self.before_state.exists())

        self.assertTrue(self.call(rules.upgrade)["changed"])
        self.assertEqual(self.kernel.loaded, set(self.desired))
        self.assertEqual(self.state()["rules"], self.desired)
        self.assertEqual(self.helper.read_bytes(), Path(rules.__file__).read_bytes())
        self.kernel.calls.clear()
        self.assertFalse(self.call(rules.upgrade)["changed"])
        self.assertEqual(self.kernel.calls, [])

        self.assertTrue(self.call(rules.revert)["changed"])
        self.assert_previous_installation()
        self.assertFalse(self.before_state.exists())
        self.assertFalse(self.call(rules.revert)["changed"])

    def test_failed_rule_load_restores_the_previous_installation(self):
        self.kernel.fail_on = "init_module"
        with self.assertRaisesRegex(RuntimeError, "previous rules restored"):
            self.call(rules.upgrade)
        self.assert_previous_installation()

    def test_interrupted_upgrade_resumes_and_keeps_the_first_revert_point(self):
        replace = rules.replace_file

        def interrupted(path, data, mode):
            if path == self.state_path and self.helper.read_bytes() != self.OLD_HELPER:
                raise KeyboardInterrupt
            replace(path, data, mode)

        with mock.patch.object(rules, "replace_file", interrupted), self.assertRaises(KeyboardInterrupt):
            self.call(rules.upgrade)
        self.assertEqual(self.state_path.read_bytes(), self.original)
        self.assertTrue(self.call(rules.upgrade)["changed"])
        self.assertEqual(self.kernel.loaded, set(self.desired))
        self.assertEqual(self.before_state.read_bytes(), self.original)
        self.call(rules.revert)
        self.assert_previous_installation()

    def test_account_removed_later_drops_its_rules(self):
        extra = rules.watch_line("/home/fixture/.ssh", "trigenys_authkeys")
        self.desired.append(extra)
        self.call(rules.upgrade)
        self.desired.remove(extra)
        self.assertEqual(self.call(rules.upgrade)["removed"], 1)
        self.assertNotIn(extra, self.kernel.loaded)

    def test_unmanaged_rule_stops_upgrade_without_change(self):
        self.kernel.loaded.add("-w /tmp/foreign -p wa -k foreign")
        with self.assertRaisesRegex(RuntimeError, "unmanaged"):
            self.call(rules.upgrade)
        self.assertEqual(self.helper.read_bytes(), self.OLD_HELPER)


if __name__ == "__main__":
    unittest.main()
