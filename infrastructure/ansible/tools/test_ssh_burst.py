"""Offline tests; never opens a connection."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("burst", Path(__file__).with_name("qualify-ssh-burst-local.py"))
burst = importlib.util.module_from_spec(spec)
spec.loader.exec_module(burst)


class BurstTests(unittest.TestCase):
    def test_strict_fresh_key_only_command(self):
        cmd = burst.ssh_command("ssh", "private-path", "local-alias")
        for option in ("BatchMode=yes", "StrictHostKeyChecking=yes", "IdentitiesOnly=yes",
                       "ControlMaster=no", "ControlPath=none", "ConnectionAttempts=1",
                       "PreferredAuthentications=publickey", "PasswordAuthentication=no"):
            self.assertIn(option, cmd)
        self.assertIn("trigenys-admin", cmd)

    def test_all_connections(self):
        result = burst.run_burst([], 40, 4, runner=lambda command, timeout: True)
        self.assertTrue(result["passed"])
        self.assertEqual(result["succeeded"], 40)

    def test_stop_after_first_failed_batch(self):
        result = burst.run_burst([], 40, 4, runner=lambda command, timeout: False)
        self.assertFalse(result["passed"])
        self.assertEqual(result["attempted"], 4)
        self.assertEqual(result["failed"], 4)

    def test_no_launch_after_deadline(self):
        result = burst.run_burst([], 40, 4, deadline_seconds=0, runner=lambda command, timeout: True)
        self.assertFalse(result["passed"])
        self.assertEqual(result["attempted"], 0)


if __name__ == "__main__":
    unittest.main()
