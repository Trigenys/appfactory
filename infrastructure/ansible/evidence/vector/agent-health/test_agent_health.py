import json
import tempfile
import unittest
from pathlib import Path

import agent_health as health

NOW = 100_000.0


class Host:
    """A synthetic host: files under a temporary /etc, /proc and cgroups, commands answered from state."""

    def __init__(self, root):
        self.etc, self.proc, self.cgroups = root / "etc", root / "proc", root / "cgroup"
        self.state_dir = root / "state"
        self.active = {unit: "active" for unit in health.UNITS.values()}
        self.units = {unit: "[Service]\nExecStart=/synthetic/" + unit for unit in health.UNITS.values()}
        self.audit = {"enabled": 1, "failure": 1, "pid": 700, "lost": 0}
        self.rules = ["-w /etc/passwd -p wa -k trigenys_identity", "-w /etc/group -p wa -k trigenys_identity"]
        self.audit_records = "SYSCALL synthetic\n"
        self.snapshots = []
        self.falco_started = 10.0
        self.broken = set()
        for name in ("audit/auditd.conf", "crowdsec/config.yaml", "crowdsec/trigenys-ssh-acquis.yaml",
                     "crowdsec/profiles.yaml", "crowdsec/parsers/s02-enrich/local.yaml",
                     "crowdsec/bouncers/firewall.yaml", "trigenys-vector-sender/vector.toml",
                     "falco/falco.yaml", "falco/falco_rules.yaml", "falco/config.d/zz-trigenys.yaml",
                     "falco/rules.d/trigenys_rules.yaml", "crowdsec/hub/ssh-bf.yaml"):
            self.write(name, "synthetic " + name)
        (self.etc / "crowdsec/scenarios").mkdir()
        try:
            (self.etc / "crowdsec/scenarios/ssh-bf.yaml").symlink_to(self.etc / "crowdsec/hub/ssh-bf.yaml")
            self.links = True
        except OSError:  # Windows without the symlink privilege
            self.links = False
        self.children(journalctl=True)

    def write(self, name, text):
        path = self.etc / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def children(self, journalctl):
        procs = {"10": "crowdsec", **({"11": "journalctl"} if journalctl else {})}
        unit = self.cgroups / "crowdsec.service"
        unit.mkdir(parents=True, exist_ok=True)
        (unit / "cgroup.procs").write_text("\n".join([*procs, "12"]))  # 12 has just exited
        for pid, comm in procs.items():
            (self.proc / pid).mkdir(parents=True, exist_ok=True)
            (self.proc / pid / "comm").write_text(comm + "\n")

    def snapshot(self, time, events, drops):
        self.snapshots.append(json.dumps({"time": time, "rule": health.FALCO_METRICS,
                                          "output_fields": {"scap.n_evts": events, "scap.n_drops": drops}}))

    def run(self, argv):
        command = " ".join(argv)
        if any(command.startswith(prefix) for prefix in self.broken):
            return 2, ""
        if argv[:2] == ["systemctl", "is-active"]:
            return (0 if self.active[argv[2]] == "active" else 3), self.active[argv[2]] + "\n"
        if argv[:2] == ["systemctl", "cat"]:
            return 0, self.units[argv[2]]
        if argv[:2] == ["systemctl", "show"]:
            return 0, "%d\n" % (self.falco_started * 1e6)
        if argv == ["auditctl", "-s"]:
            return 0, "".join("%s %d\n" % item for item in self.audit.items()) + "backlog_wait_time 60000\n"
        if argv == ["auditctl", "-l"]:
            return 0, "\n".join(self.rules or ["No rules"]) + "\n"
        if argv[:2] == ["journalctl", "_TRANSPORT=audit"]:
            return 0, self.audit_records
        if argv[:3] == ["journalctl", "-u", "falco-modern-bpf.service"]:
            return (0, "\n".join(["Falco started, synthetic", *self.snapshots])) if self.snapshots else (1, "")
        raise AssertionError("unexpected command: " + command)

    def context(self):
        return {"runner": self.run, "etc": self.etc, "proc": self.proc, "cgroups": self.cgroups, "now": NOW}

    def baseline(self, *agents):
        context = self.context()
        return health.baseline(list(agents or health.UNITS), state_dir=self.state_dir, **context)

    def report(self):
        lines = []
        health.report(state_dir=self.state_dir, emit=lines.append, **self.context())
        return {entry["agent"]: entry["state"] for entry in map(json.loads, lines)}


class AgentHealthTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.host = Host(Path(directory.name))
        self.host.snapshot("t1", 1000, 0)

    def changed(self, agent, state):
        """Only this agent leaves ok."""
        self.assertEqual(self.host.report(), {**dict.fromkeys(health.UNITS, "ok"), agent: state})

    def test_healthy_host_prints_one_closed_line_per_recorded_agent(self):
        self.host.baseline("auditd", "crowdsec", "vector", "falco")
        lines = []
        health.report(state_dir=self.host.state_dir, emit=lines.append, **self.host.context())
        self.assertEqual(lines, ['{"agent":"%s","state":"ok"}' % a for a in ("auditd", "crowdsec", "vector", "falco")])

    def test_each_stopped_unit_is_reported_for_its_agent_only(self):
        self.host.baseline()
        for agent, unit in health.UNITS.items():
            with self.subTest(agent):
                self.host.active[unit] = "inactive"
                self.changed(agent, "stopped")
                self.host.active[unit] = "active"
                self.changed(agent, "ok")

    def test_audit_disabled_daemon_gone_rules_removed_or_silent(self):
        self.host.baseline()
        for state, field, value in (("disabled", "enabled", 0), ("stopped", "pid", 0)):
            before = self.host.audit[field]
            self.host.audit[field] = value
            self.changed("auditd", state)
            self.host.audit[field] = before
        rules = list(self.host.rules)
        for remaining in ([], rules[:1]):
            self.host.rules = remaining
            self.changed("auditd", "rules_changed")
        self.host.rules = rules
        self.host.audit_records = ""
        self.changed("auditd", "no_activity")

    def test_losses_before_the_baseline_are_not_reported(self):
        self.host.snapshots = []
        self.host.snapshot("t1", 1000, 7)
        self.host.audit["lost"] = 40
        self.host.baseline()
        self.changed("falco", "ok")

    def test_lost_audit_events_alert_once_then_recover(self):
        self.host.audit["lost"] = 40
        self.host.baseline()
        self.changed("auditd", "ok")
        self.host.audit["lost"] = 41
        self.changed("auditd", "events_lost")
        self.changed("auditd", "ok")
        self.host.audit["lost"] = 0  # reboot
        self.changed("auditd", "ok")

    def test_changed_rules_configuration_or_unit_of_every_agent(self):
        self.host.baseline()
        for agent, name in (("auditd", "audit/auditd.conf"), ("crowdsec", "crowdsec/profiles.yaml"),
                            ("crowdsec", "crowdsec/parsers/s02-enrich/local.yaml"),
                            ("bouncer", "crowdsec/bouncers/firewall.yaml"),
                            ("vector", "trigenys-vector-sender/vector.toml"),
                            ("falco", "falco/rules.d/trigenys_rules.yaml"), ("falco", "falco/config.d/zz-trigenys.yaml")):
            with self.subTest(name):
                self.host.write(name, "neutralised")
                self.changed(agent, "rules_changed")
                self.host.write(name, "synthetic " + name)
        self.host.write("falco/rules.d/extra.yaml", "disable every rule")
        self.changed("falco", "rules_changed")
        (self.host.etc / "falco/rules.d/extra.yaml").unlink()
        self.host.units["falco-modern-bpf.service"] += " --disable-source syscall"
        self.changed("falco", "rules_changed")

    def test_crowdsec_hub_upgrade_is_silent_but_a_removed_or_emptied_item_is_not(self):
        if not self.host.links:
            self.skipTest("symbolic links unavailable")
        self.host.baseline()
        self.host.write("crowdsec/hub/ssh-bf.yaml", "newer version")
        self.changed("crowdsec", "ok")
        self.host.write("crowdsec/hub/ssh-bf.yaml", "")
        self.changed("crowdsec", "rules_changed")
        (self.host.etc / "crowdsec/scenarios/ssh-bf.yaml").unlink()
        self.changed("crowdsec", "rules_changed")

    def test_crowdsec_without_its_journal_reader(self):
        self.host.baseline()
        self.host.children(journalctl=False)
        self.changed("crowdsec", "no_activity")

    def test_falco_lost_events_frozen_counter_and_missing_record(self):
        self.host.baseline()
        self.host.snapshot("t2", 2000, 5)
        self.changed("falco", "events_lost")
        self.changed("falco", "events_lost")  # same record, same verdict
        self.host.snapshot("t3", 3000, 5)
        self.changed("falco", "ok")
        self.host.snapshot("t4", 3000, 5)
        self.changed("falco", "no_activity")
        self.host.snapshot("t5", 50, 0)  # restarted sensor
        self.changed("falco", "ok")
        self.host.snapshots = []
        self.changed("falco", "no_activity")
        self.host.falco_started = NOW - 60  # no record is due yet
        self.changed("falco", "ok")

    def test_a_check_that_fails_is_unknown_and_says_nothing_else(self):
        self.host.baseline()
        self.host.broken = {"auditctl", "journalctl -u"}
        states = self.host.report()
        self.assertEqual((states["auditd"], states["falco"], states["vector"]), ("unknown", "unknown", "ok"))

    def test_baseline_refuses_an_unhealthy_agent_and_unknown_names(self):
        self.host.audit["enabled"] = 0
        with self.assertRaisesRegex(SystemExit, "auditd is disabled"):
            self.host.baseline()
        self.assertFalse((self.host.state_dir / "baseline.json").exists())
        for agents in (["sshd"], []):
            with self.assertRaises(SystemExit):
                health.baseline(agents, state_dir=self.host.state_dir)

    def test_report_without_baseline_fails_and_prints_nothing(self):
        with self.assertRaises(OSError):
            self.host.report()


if __name__ == "__main__":
    unittest.main()
