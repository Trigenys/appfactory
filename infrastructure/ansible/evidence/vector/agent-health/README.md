# Health of the security agents

The host heartbeat only says that Vector and the network work. This collector says,
for each agent, whether it still does its job, and the Worker judges the answer
outside the host, where the host cannot silence the judgement.

Every five minutes, `trigenys-agent-health.timer` runs `agent_health.py report` as
root, read-only. It writes one line per watched agent to the journal:
`{"agent":"falco","state":"ok"}`. Vector forwards it as an `agent_health` event;
the line holds nothing else.

| Agent | Unit | Neutralised when |
|---|---|---|
| `auditd` | `auditd` | `enabled 0`; no daemon; `trigenys_` rules gone or changed; `lost` counter raised; no audit record for 6 hours |
| `crowdsec` | `crowdsec` | configuration, acquisition, profile, local parser or scenario changed or removed; its journal reader gone |
| `bouncer` | `crowdsec-firewall-bouncer` | configuration changed. Its firewall rules are not checked |
| `vector` | `trigenys-vector-sender` | configuration or unit changed |
| `falco` | `falco-modern-bpf` | configuration or rules changed; new dropped events; event counter frozen; no hourly metrics record for 150 minutes |

States: `ok`, `stopped`, `disabled`, `rules_changed`, `events_lost`, `no_activity`
and `unknown` (a check failed: not proven healthy). Every unit definition is part
of its agent's fingerprint. CrowdSec items installed from the hub are links that
upgrades rewrite: only their presence is checked.

## Install

Watch only what the host runs; a host without a bouncer leaves `bouncer` out.

```sh
sudo install -D -m 0755 agent_health.py /usr/local/libexec/trigenys-agent-health.py
sudo install -m 0644 trigenys-agent-health.service trigenys-agent-health.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo python3 -I /usr/local/libexec/trigenys-agent-health.py baseline auditd crowdsec vector falco
sudo systemctl enable --now trigenys-agent-health.timer
sudo systemctl start trigenys-agent-health.service
journalctl -u trigenys-agent-health.service -o cat -n 4
```

The baseline records the state the operator approves: fingerprints only, in
`/var/lib/trigenys-agent-health` (root, `0700`). It is refused while one of the
named agents is not healthy. Run it again, with every watched agent, after a
reviewed change: rules, configuration, package upgrade, or a new Vector sender.
Until then the agent is reported `rules_changed`: one alert, then one recovery.

The Worker watches an agent from its first report. Removing an agent from the
baseline, or disabling the timer, therefore gives one `no report` alert per agent.
Setting `NOTIFY_ALERTS` to `false` on the Worker, until its next alarm, forgets them.

Deployment order with the Worker and the sender, and the rollback:
[../README.md](../README.md). Alerts received: [../ALERTS.md](../ALERTS.md).

Remove: `sudo systemctl disable --now trigenys-agent-health.timer`, then delete the
two units, the script and `/var/lib/trigenys-agent-health`.

## Limits

- Root on the host can forge the reports, replace the collector or take a new
  baseline. The Worker proves an absence, not the honesty of what arrives. Tamper
  alerts already sent and retained evidence stay outside its reach.
- A change made and undone between two reports is not seen here; auditd and Falco
  record the change itself.
- A stopped Vector cannot report itself: it shows as the host silence alert.
- Nothing injects a test event: an agent whose rules are intact but that detects
  nothing is only caught by the counters and the journal checks above.

## Tests

```sh
python3 -m unittest discover -s infrastructure/ansible/evidence/vector/agent-health -v
```

Synthetic files and commands only. One test needs symbolic links and is skipped
where they cannot be created.
