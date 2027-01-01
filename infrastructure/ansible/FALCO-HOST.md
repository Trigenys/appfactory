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
| CI account wrote outside its work and temporary directories | Warning | CI homes, `/tmp`, `/var/tmp`, `/dev`, `/proc`, their runtime directories, `falco_ci_extra_write_dirs` |
| Private key or secret file read | Warning | `systemd`, OpenSSH binaries, runner binaries on their own credential files |

## Runner installations

Each runner of the host is declared in `falco_ci_runners`: `dir` (installation),
`unit` (systemd service), `work` (default `<dir>/_work`) and `user` (default
`falco_ci_user`). `install` refuses an empty list or a directory not owned by its
declared account. Everything under `dir` is the installation, except `work` and
`<dir>/_diag`.

Runners isolated with one account each ([RUNNER-ISOLATION.md](RUNNER-ISOLATION.md))
declare that account in `user`; run `install` again after changing it. Every
declared account, plus `falco_ci_user`, is covered by the CI account rules. Their
homes form one common allowed set: a write from one account into another home is
left to file permissions.

| Rule (prefix `TG Runner`, all Critical) | Fires on | Not on |
|---|---|---|
| installation modified | any user writing, moving, linking or removing anything in an installation, or the directory itself; links into it | the listener of that runner; the listed steps of its self-update |
| update script changed outside self-update | `work/_update.sh` or `work` written or replaced | the listener |
| update script started outside self-update | a shell started on `work/_update.sh` | started by the listener |
| credential read | `.credentials*`, `.credential_store` | that runner's own `Runner.*` binaries |
| process accessed another runner | read or change anywhere in another runner, `work` included | |

The listener is recognised by its binary under `<dir>/bin`, the argument `run`,
a parent under `<dir>/externals` and no worker among its ancestors. The
self-update is **not** excluded as a whole: after the listener exits, the
generated script may only rewrite `runsvc.sh` and `update.finished` and replace
the `bin` and `externals` links. Anything else it did would raise an alert, as
would a future runner release that changes these steps (then review the rule).
A process belongs to a runner by its service cgroup, or else by a binary under
the installation among itself and its ancestors.

Expected alerts from maintenance: `config.sh`, `svc.sh`, `env.sh` or a manual
edit of an installation. A tool cache or directory shared between runners would
raise the last rule.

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

Runner rules, with two stand-in runners installed from the real runner package
(its binaries are replaced by a stand-in that follows the same process tree, and
the real update script is run): **no local or upstream alert** during jobs (npm,
C, git, venv, tar) and three consecutive self-updates; every positive and
negative runner case passed, including attribution by service cgroup alone. The
probe used 3.6 % of one core and 51 MiB under that load. A real listener, a real
release upgrade and the target's own jobs are not proven.

## Before touching a server

Run `playbooks/files/falco-preflight.sh` as root on the target (read-only). It
must show no `BLOCK`. The `runner unit` lines give the account for `falco_ci_user`
(any one of them if the runners have separate accounts); the `falco_ci_runners
entry` lines give one declaration per runner. If a runner
was configured with another work folder, add `work:`. Directories outside the
home, `/tmp` and the runners' own `_work` go in `falco_ci_extra_write_dirs`.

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
falco_ci_runners:
  - {dir: <runner installation>, unit: <runner unit>.service}  # user: <account> if it differs
falco_ci_extra_write_dirs: []
falco_extra_secret_files: []
```

```bash
run() { ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/manage-falco.yml \
  --limit "$HOST_ID" --ask-become-pass -e @"$PRIVATE_FALCO_VARS" "$@"; }
run -e falco_action=install --check   # simulation: nothing changes
run -e falco_action=install           # package and rules, service left stopped
run -e falco_action=activate
# Complete removal (journal records stay):
run -e falco_action=rollback --check
run -e falco_action=rollback
```

Before `install`, have the provider console at hand and note `free -m`. Neither
the runners nor any other service is restarted by these actions. Changing a
runner declaration later means running `install` again: a running sensor is then
restarted with the new rules.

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
- Runner rules trust the runner's own binaries: code injected into a real
  listener or worker (startup hooks) inherits their exceptions.
- A job that detaches itself and starts its own `_update.sh` gets the exception
  of the update steps; the two update script rules still report the replacement
  and the start.
- A write through a symbolic link into an installation is **not** reported
  (measured): only the creation of the link is. A link whose target does not name
  the installation (relative, or through another link) may escape both (not tested). Auditd
  watches follow the file, so they cover the fixed runner files. A write through
  such a link into `bin` or `externals` is seen by neither control.
- Only declared runners are watched. After adding, moving or removing a runner,
  update `falco_ci_runners` and run `install` again; nothing reports a runner
  that was not declared.
- Proven with stand-in runner binaries on a hosted VM. The real runners, a real
  runner release upgrade and the kernel of the target are checked only at
  installation.
- Renaming a parent directory of an installation is not matched.
- Persistence detection covers the listed paths and commands, for the declared CI
  accounts only. Auditd and integrity checks remain separate controls.
- No prevention, no network policy, no detection of what a CI job does inside its
  own working directory.
