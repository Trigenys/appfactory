# SEC-03 — native Falco on CI runner hosts (operator-only, issue #328)

Status: qualified on a disposable hosted VM only. **Not installed on any server.**
Alert only: nothing blocks, kills or remediates.

## Pins and reuse

| Item | Value |
|---|---|
| Falco | 0.45.2, `.deb` from the signed repository `download.falco.org/packages/deb stable main` |
| Package SHA-256 | `cc237bf34e0886e1735bb4eb576b0a20a880f3afe158412522118f49fd260eb1` |
| Signing key | fingerprint `478B 2FBB C75F 4237 B731 DA43 6510 6822 B35B 1B1F`, file checksum enforced |
| Rules | upstream `falco-rules` 5.2.0 as shipped by the package, checksum enforced |
| Driver | `modern_ebpf` (CO-RE): kernel BTF and BPF ring buffer, no module, no compiler |

Sources: [packages](https://falco.org/docs/setup/packages/),
[driver](https://falco.org/docs/concepts/event-sources/kernel/),
[rules releases](https://github.com/falcosecurity/rules/releases).

Adopt: upstream package, systemd unit and stable rules. Adapt: miner process
names and stratum condition from `falco-sandbox-rules` (Apache-2.0). Not used:
`falcoctl` automatic updates (masked), Falcosidekick, web server, prevention.
Upgrading means changing the four pins together and running the lab again.

## What `install` changes

- APT source and key, package held at the pinned version, no driver download.
- `falcoctl-artifact-follow.service` masked so rules never change by themselves.
- `/etc/falco/config.d/zz-trigenys.yaml`: JSON to stdout only, every matching rule
  reported, hourly metrics record.
- `/etc/falco/rules.d/trigenys_rules.yaml`: the local rules (mode 0600).
- systemd drop-in: memory and CPU ceilings, no swap, 256 tasks, capabilities
  limited to `BPF`, `PERFMON`, `SYS_RESOURCE`, `SYS_PTRACE`, `DAC_READ_SEARCH`.
  The process stays `root`, as in the upstream unit.
- The service is **not** started; `activate` enables and starts it.

## Local rules

| Rule (prefix `TG`) | Priority | Exceptions |
|---|---|---|
| Known miner process | Critical | process names only |
| Stratum protocol on command line | Critical | none |
| Outbound connection to a usual mining pool port | Warning | loopback and private ranges |
| Execution from a temporary directory | Warning | `go` build cache run by `go`; root `debconf` scripts |
| Standard input redirected to a network connection | Critical | loopback; stdout-only redirections |
| CI account wrote / moved a persistence file | Critical | none |
| CI account scheduled or enabled a task | Critical | `crontab -l` |
| CI account wrote outside its work and temporary directories | Warning | CI home, `/tmp`, `/var/tmp`, `/dev`, `/proc`, own runtime directory, `falco_ci_extra_write_dirs` |
| Private key or secret file read | Warning | `systemd`, OpenSSH binaries, runner binaries on their own credential files |

`/dev/shm` execution, sensitive file reads and container cases come from the
upstream stable rules. Upstream outputs are replaced: no command line, argument
or environment value is ever written.

## Measured on the hosted VM (4 vCPU, 16 GiB, 2026-12-31)

| Phase | CPU (one core) | Memory |
|---|---|---|
| Idle, 60 s | 0.2 % | 50 MiB |
| Runner-like load, 30 s (two runs) | 1.9 to 3.0 % | 50 to 51 MiB |
| Probe load at start | not measured | peak 550 MiB |

A 512 MiB ceiling made the sensor die from the OOM killer at start, hence the
1 GiB ceiling. The cause of that start-up peak is not identified; watch
`systemctl show falco-modern-bpf -p MemoryPeak` after activation.

No dropped syscall event, and **no alert** for: `npm install`, a C build,
`pip install` in a venv, a git commit, tar archive and extract, a Docker image
build and run, `apt-get install`, and 3000 process launches. Real jobs differ.
Expect alerts from jobs that run binaries or scripts from `/tmp`, open `.env`
files under `/etc`, write outside the runner home (global installs, `sudo`
steps run as root are not concerned), use `crontab`, or edit shell profiles
(tool installers often append to `.bashrc`). Tune with one narrow exception per
observed case, never by disabling a rule.

## Before touching a server

Run `playbooks/files/falco-preflight.sh` as root on the target (read-only). It
must show no `FAIL`. The `runner unit` lines give the account for `falco_ci_user`
and any working directory outside its home (`falco_ci_extra_write_dirs`).

## Install, activate, roll back

From a controller outside CI, one reviewed host, private inventory and variables:

```yaml
approved_host_id: <inventory host>
falco_target_kind: production
falco_review_approved: true
falco_apply_approved: true
falco_lab_qualified: true        # only after a green lab run on the merged revision
falco_console_verified: true     # provider console tested
falco_ci_user: <runner account>
falco_ci_extra_write_dirs: []
falco_extra_secret_files: []
```

```bash
run() { ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/manage-falco.yml \
  --limit "$HOST_ID" --ask-become-pass -e @"$PRIVATE_FALCO_VARS" "$@"; }
run -e falco_action=install --check
run -e falco_action=install
run -e falco_action=activate
# Complete removal (journal records stay):
run -e falco_action=rollback --check
run -e falco_action=rollback
```

After activation, on the host: `systemctl status falco-modern-bpf`,
`journalctl -u falco-modern-bpf -o cat | tail`, and run one CI job on each runner
while watching the alerts. Emergency stop without removal:
`systemctl disable --now falco-modern-bpf`.

## Alert record for the off-host exporter

Source: journald, unit `falco-modern-bpf.service`. Keep the messages that start
with `{`; other lines are sensor logs. One JSON object per line:

```json
{"time":"2026-01-01T00:00:00.000000000+0000","priority":"Critical","rule":"TG Known miner process",
 "source":"syscall","hostname":"...","tags":["miner","trigenys"],
 "output_fields":{"evt.type":"execve","user.uid":1001,"user.name":"...","proc.name":"xmrig",
                  "proc.exepath":"...","proc.pname":"bash","container.id":"host"}}
```

Recommended export allow-list: `time`, `priority`, `rule`, `source`, `tags`, and
from `output_fields`: `evt.type`, `user.uid`, `proc.name`, `proc.pname`,
`container.id`. Paths (`proc.exepath`, `fd.name`, `fs.path.target`) and remote
addresses (`fd.sip`, `fd.sport`, and `fd.name` when `fd.type` is `ipv4`/`ipv6`)
may identify people or infrastructure: keep them local or redact them.
`user.name` and `hostname` should be replaced by the exporter's own source id.

Records with `source` = `internal` are the sensor's own messages: the hourly
`Falco internal: metrics snapshot` works as a heartbeat (`scap.n_drops` should
stay 0) and syscall drop notices mean events were missed. **The metrics record
carries the host name and the addresses of every network interface**, and Falco
0.45.2 offers no option to remove them: forward only `scap.n_evts`,
`scap.n_drops`, `falco.cpu_usage_perc` and `falco.duration_sec`.

## Limits

- `root` (or a runner with Docker access, which is root-equivalent) can stop,
  reconfigure or blind the sensor, and edit the local journal. Only records
  already sent off host survive that.
- Name-based rules are easy to evade: renamed miner, pool on port 443, script
  read by an interpreter (`python3 /tmp/x.py`), relay through loopback, a binary
  renamed like a runner process reading runner credentials.
- Persistence detection covers the listed paths and commands, for the CI account
  only. Auditd and integrity checks remain separate controls.
- No prevention, no network policy, no detection of what a CI job does inside its
  own working directory.
