"""Private local export of the exact SEC-01 observation; no raw task output."""
import datetime as dt
import json
import os

from ansible.plugins.callback import CallbackBase

SERVICES = {"ssh.service", "docker.service", "caddy.service", "systemd-journald.service",
            "auditd.service", "crowdsec.service", "falco.service", "netdata.service",
            "unattended-upgrades.service"}
SSH = {"permitrootlogin", "passwordauthentication", "kbdinteractiveauthentication",
       "pubkeyauthentication", "permitemptypasswords"}
UNVERIFIED = ["provider_firewall", "effective_network_reachability", "ssh_match_context",
              "docker_published_ports_and_privileges", "account_and_key_review",
              "process_integrity", "off_host_evidence_delivery", "incident_recovery"]
FIELDS = {"schema", "observed_at", "verdict", "privileged_observation", "ssh_global_defaults",
          "listeners", "ufw", "nft_ruleset_readable", "clock_synchronized",
          "audit_kernel_enabled", "services", "persistence_directory_counts", "unverified"}


def count(n):
    return isinstance(n, int) and not isinstance(n, bool) and 0 <= n <= 10**7


def choice(value, choices):
    return isinstance(value, str) and value in choices


def mapping(value, keys, validator):
    return isinstance(value, dict) and set(value) == keys and all(validator(v) for v in value.values())


def validate(r):
    if not isinstance(r, dict) or set(r) != FIELDS:
        return False
    if r["schema"] != "trigenys.security.observation.v1" or r["verdict"] != "not_qualified":
        return False
    try:
        observed = dt.datetime.fromisoformat(r["observed_at"])
        if observed.utcoffset() != dt.timedelta(0):
            return False
    except (TypeError, ValueError):
        return False
    if not all(type(r[k]) is bool for k in ("privileged_observation", "nft_ruleset_readable")):
        return False
    if not mapping(r["ssh_global_defaults"], SSH, lambda x: choice(x, {"yes","no","unknown","prohibit-password","without-password","forced-commands-only"})):
        return False
    if not mapping(r["services"], SERVICES, lambda x: choice(x, {"active","inactive","failed","activating","deactivating","not_found","unknown"})):
        return False
    if not mapping(r["persistence_directory_counts"], {"cron_d","systemd_system"}, lambda x: x is None or count(x)):
        return False
    l = r["listeners"]
    if not isinstance(l, dict):
        return False
    if l != {"status": "unknown"}:
        if set(l) != {"status","socket_count","wildcard_socket_count","wildcard_ports"} or l["status"] != "observed":
            return False
        total, wildcard, ports = l["socket_count"], l["wildcard_socket_count"], l["wildcard_ports"]
        if not count(total) or not count(wildcard) or wildcard > total or not isinstance(ports,list):
            return False
        if len(ports) > wildcard or not all(isinstance(p,int) and not isinstance(p,bool) and 0 <= p <= 65535 for p in ports) or ports != sorted(set(ports)):
            return False
    return (choice(r["ufw"], {"active","inactive","unknown"}) and
            choice(r["clock_synchronized"], {"yes","no","unknown"}) and
            choice(r["audit_kernel_enabled"], {"0","1","2","unknown"}) and
            r["unverified"] == UNVERIFIED)


class CallbackModule(CallbackBase):
    CALLBACK_VERSION = 2.0
    CALLBACK_TYPE = "stdout"
    CALLBACK_NAME = "trigenys_security_export"

    def __init__(self):
        super().__init__()
        self.reports = []

    def v2_runner_on_ok(self, result):
        if result._task.get_name() == "Report allowlisted observation to local operator":
            self.reports.append((result._host.get_name(), result._result.get("msg")))

    def v2_playbook_on_stats(self, stats):
        expected = os.environ.get("TRIGENYS_EXPORT_HOST")
        dest = os.environ.get("TRIGENYS_EXPORT_FILE")
        if not expected or not dest or set(stats.processed) != {expected} or len(self.reports) != 1:
            return
        summary = stats.summarize(expected)
        if summary.get("ok") != 3 or any(summary.get(k,0) for k in ("changed","failures","unreachable","skipped","rescued","ignored")):
            return
        host, report = self.reports[0]
        if host != expected or not validate(report):
            return
        payload = (json.dumps(report, sort_keys=True, indent=2) + "\n").encode()
        if len(payload) > 65536:
            return
        fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd,"wb") as f:
            f.write(payload)
            f.flush()
            os.fsync(f.fileno())
