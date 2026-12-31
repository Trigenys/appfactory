import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

# Local tests isolate callback behavior without requiring Ansible. CI also
# executes the real callback on the disposable runner.
base = types.ModuleType("ansible.plugins.callback")
base.CallbackBase = object
path = Path(__file__).resolve().parent / "callback_plugins/trigenys_security_export.py"
if not path.exists():
    path = Path(__file__).resolve().parent.parent / "callback_plugins/trigenys_security_export.py"
spec = importlib.util.spec_from_file_location("export", path)
mod = importlib.util.module_from_spec(spec)
with patch.dict(sys.modules, {"ansible.plugins.callback": base}):
    spec.loader.exec_module(mod)


def observation():
    return {"schema":"trigenys.security.observation.v1","observed_at":"2026-12-28T00:00:00+00:00",
            "verdict":"not_qualified","privileged_observation":False,
            "ssh_global_defaults":dict.fromkeys(mod.SSH,"unknown"),"listeners":{"status":"unknown"},
            "ufw":"unknown","nft_ruleset_readable":False,"clock_synchronized":"unknown",
            "audit_kernel_enabled":"unknown","services":dict.fromkeys(mod.SERVICES,"unknown"),
            "persistence_directory_counts":{"cron_d":None,"systemd_system":1},
            "unverified":mod.UNVERIFIED.copy()}


class Stats:
    processed = {"pilot":1}
    def summarize(self, host):
        return {"ok":3,"changed":0,"failures":0}


class ExportTests(unittest.TestCase):
    def test_valid(self):
        self.assertTrue(mod.validate(observation()))

    def test_unexpected_secret_or_verdict(self):
        r = observation()
        r["secret"] = "synthetic"
        self.assertFalse(mod.validate(r))
        r = observation()
        r["verdict"]="qualified"
        self.assertFalse(mod.validate(r))

    def test_invalid_ports(self):
        r=observation()
        r["listeners"]={"status":"observed","socket_count":1,"wildcard_socket_count":1,"wildcard_ports":[True]}
        self.assertFalse(mod.validate(r))

    def test_export_private_and_single_host(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"observation.json"
            callback=mod.CallbackModule()
            callback.reports=[("pilot",observation())]
            with patch.dict(os.environ, {"TRIGENYS_EXPORT_HOST":"pilot","TRIGENYS_EXPORT_FILE":str(p)}):
                callback.v2_playbook_on_stats(Stats())
            self.assertTrue(p.exists())
            self.assertEqual(p.stat().st_mode & 0o777,0o600)

    def test_failed_or_wrong_host_no_export(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"observation.json"
            c=mod.CallbackModule()
            c.reports=[("other",observation())]
            with patch.dict(os.environ, {"TRIGENYS_EXPORT_HOST":"pilot","TRIGENYS_EXPORT_FILE":str(p)}):
                c.v2_playbook_on_stats(Stats())
            self.assertFalse(p.exists())


if __name__ == "__main__":
    unittest.main()
