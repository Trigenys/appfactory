"""Fault-boundary regression tests for SEC-02D; no host audit mutations."""

import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from contextlib import redirect_stdout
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


if __name__ == "__main__":
    unittest.main()
