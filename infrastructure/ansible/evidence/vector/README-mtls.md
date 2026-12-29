# SEC-04 — deploy the first independent evidence path

This is a **candidate deployable handoff**, not a live deployment. The first scope is
SSH journal metadata + heartbeat, from one monitored Ubuntu host to one independent
collector. No raw messages, usernames, credentials, web payloads, or audit records
are sent by these configs. They do not change SSH, firewall, services already
running, or application credentials. Auditd/Falco/CrowdSec ingestion can be added
later through dedicated reviewed allowlists. Do not use this as legal evidence
qualification or an assertion of source truth.

## What is already qualified and what is not

Reuse existing Vector 0.64.0 mTLS runtime, source/receiver allowlist tests and
resource tests in `lab/vector-mtls`, `lab/vector-benchmark`, and the offline
`tools/evidence_manifest.py`. The new native journal input, heartbeat, disk spool,
receiver file sink, systemd units, and cross-host behavior have not yet been run.
TOML parser success is not validation of Vector/VRL configuration.

These files transport and preserve **redacted** events, not original system logs.
The sender has a persistent local disk spool (512 MiB) and source checkpoints;
the receiver has another 512 MiB spool and append-only-by-convention hourly UTC
JSONL files. Backpressure blocks further ingestion rather than silently choosing
to drop new records, but the journal can still rotate, clocks may drift, the
source can suppress/fabricate records and queues can suffer power-loss. The
heartbeat is not a sequence/loss counter. Journal cursor hash gives stable
deduplication candidate for replay, not a signed sequence or proof of completeness.
Receiver sets its own timestamp and overwrites source identity using a dedicated
one-source listener. Native/file acknowledgement can mean buffering or file
delivery; it does **not** mean R2/object lock, durable signed receipt, or a
checkpoint committed independently. Do not feed IRO admission from this MVP.

## 1. Independent collector decision (owner approval)

- Choose an independent trusted endpoint, not the monitored VPS or a runner
  account controlled by it. A private network/allowlisted firewall path to a
  dedicated TLS listener is required. DNS/SAN and endpoint identity must be
  independently verified. No public service by default. No changes to existing
  firewall without a separately reviewed rule; no blind UFW modifications.
- Allocate a dedicated disk/quota and review retention; at least 512 MiB per
  Vector spool plus filesystem overhead/reserve, and a separate receiver incoming
  evidence storage limit with disk alerts. Do not schedule pruning until custodian
  retention and confirmed archive are in place. Memory/CPU unit ceilings are
  candidates (not production measurements); reduce or adjust only after lab
  measurement, never silently disable collection.
- Use a **dedicated issuance CA per monitored source/collector pair**. CA key is
  held offline, never copied to either host. Issue leafs with serverAuth and
  exact collector DNS SAN, clientAuth for the specific monitored host, short
  reviewed expiry and rotation. Generate each private key locally on its own
  host; share only CSRs/certs. The receiver's CA must not trust arbitrary other
  callers. Do not use shared multi-source CA plus claimed source ID. Keep
  receiver/R2/signing credentials off the monitored host.
- Before any live install, record owner authorization, maintenance boundary,
  console recovery, baseline, exact binary/config hash, approved credentials and
  reviewed private input values. No addresses, certificates or evidence in Git.

## 2. Configure and validate on disposable Ubuntu first

Use the same Vector release as the lab. Obtain reviewed upstream native
Linux/amd64 Vector **0.64.0** archive, verify its published SHA-256 using a
trusted release source and archive inspection, then install only its reviewed
binary at `/opt/trigenys-secops/vector/0.64.0/bin/vector`. Do not use curl-pipe
installers, overwrite the system Vector installation, or assume container digest
authenticates the native release. If the pinned native binary is not available
for the target architecture, stop and requalify. No download/install by these
configuration templates.

Prepare separately on each chosen role, initially in disposable environment:
- Dedicated non-login unprivileged user/group `trg-evidence-sender` or
  `trg-evidence-receiver`, no existing-account adoption, no sudo/SSH access.
  Sender gets only supplemental `systemd-journal` read access; this group can read
  more than SSH journals, so treat the local collector process as sensitive.
- Root-owned `/etc/trigenys-vector-sender` or `/etc/trigenys-vector-receiver`
  directories mode 0750 with role group; role-owned key file mode 0600 and
  root-owned public certs/config mode 0640 with role group. Never put private
  keys in environment. Root-owned env file mode 0600 read by systemd.
- Put the candidate `sender.toml` or `receiver.toml` at corresponding
  `/etc/trigenys-vector-ROLE/vector.toml`. Put only role-specific cert/key:
  sender: `ca.pem`, `source.pem`, `source.key`; receiver: `ca.pem`,
  `collector.pem`, `collector.key`.
- Sender env: `SECOPS_SOURCE_ID=<reviewed registry id>` and
  `SECOPS_COLLECTOR_URL=https://<private-reviewed-DNS>:<private-port>`.
  Receiver env: `SECOPS_EXPECTED_SOURCE_ID=<same reviewed id>` and
  `SECOPS_BIND_ADDRESS=<private-listen-address>:<private-port>`.
  Use real private values only in role-specific env file. Do not bind 0.0.0.0;
  require independent firewall restriction to approved source.
- Verify actual journal unit and Vector supports `emit_cursor` at exact
  release; this candidate collects current boot only (Ubuntu systemd
  compatibility), never claims prior-boot completeness. If SSH journal is not
  visible or cursor missing, block start acceptance. Record first visible
  current-boot interval; preserve existing logs separately.
- Check env/config/key permissions, duplicate services, directory free space,
  then install the corresponding unit at `/etc/systemd/system/`. Do not replace
  preexisting files or services. Validate before any enable/start with
  systemd-analyze verify and Vector validate using the role and its explicitly
  supplied environment. Candidate's validation path is in ExecStartPre.
  No `systemctl enable --now` until separate owner authorization after the
  disposable test. On approval start receiver first, then sender separately;
  verify service status and fresh heartbeat, then enable only after review.

### Minimal acceptance test (synthetic fixture only on disposable hosts)

Exercising real transport (not another simulation) is the immediate next step.

1. Confirm receiver listener only on reviewed private address and firewall source,
   no unexpected port/egress; confirm strict server/cert verification.
2. Exercise both fresh legitimate SSH session and existing isolated synthetic
   fixture (never invalid login attempts in production). Verify receiver has
   expected types, source ID, collector receive time and approved IP shape;
   no raw message/username/payload. Verify repeated heartbeats at ~60 s. Test
   with missing and rogue client cert in lab (do not renew/use keys on host).
3. Stop **only the independent receiver** temporarily within approved test
   reserve. Verify sender holds records on bounded spool; resume receiver,
   verify replay/duplicate handling and heartbeat/SSH continuity. Check local
   journal and Vector errors. Report any drops, incomplete coverage, queue
   exhaustion or unexpected behavior; do not declare recovery or durability
   from just a status 0.
4. Off-host operator watches every minute for missing heartbeat (provisional
   stale >300 s), service failure, disk/spool pressure and transform drops.
   Alert at 80% of reviewed evidence/spool quota; no automated purge or
   production workload shutdown. Validate independent clock and reconcile
   journal with receipt privately. Monitor baseline idle/representative CPU,
   RAM, disk and latency; record in FinOps privately. Do not rely on heartbeat
   alone.
5. Verify independent export/manifest and then separately exercise R2 protection
   gate below. Only an integrated test with signed verified retained copy,
   loss/continuity evidence and independent checkpoint can qualify full SEC-04.

## 3. Preserve and export real redacted records on collector only

Incoming hourly files are not sealed and can still receive records. During an
approved short collector-only maintenance, stop the new receiver (sender remains
running with bounded spool and monitored reserve). Confirm process stopped and
no other writers; copy only a reviewed closed interval to a new uniquely named
directory on an independent custody volume (not monitored host). Preserve
the incoming original and exact bytes/ordering. Never move/delete incoming
records before confirmed archive. Do not copy an active interval or accept
unexpected files/symlinks/hardlinks. Restart receiver immediately after the
copy; confirm fresh heartbeat and spool recovery. Record private UTC start/end,
host, registry identity, method, interval, source/receive times, loss/replay
assessment and custody. On restart failure, preserve spool and investigate.

Run existing manifest and verify against the sealed flat directory, manifest
outside source/record directory:

```bash
umask 077
python3 tools/evidence_manifest.py create "$SEALED_DIR" > "$PRIVATE_MANIFEST"
python3 tools/evidence_manifest.py verify "$SEALED_DIR" "$PRIVATE_MANIFEST"
```

Use independently reviewed Minisign and sign on separate custodian machine, key
never on monitored host. Follow SECURITY-EVIDENCE-OFFLINE.md and
`tools/custody_record.py` for context and transfer. Verify signature independently.
This is a manual first path, not automated retention or crash-safe receipt.

## 4. R2 clear unblocker, not secret sharing

Do **not** put R2/API credentials on the monitored host. Owner needs to authorize
independent collector/custodian (separate R2 test bucket, explicit lock rule,
short retained synthetic prefix, scoped temporary Object Read & Write credentials).
Run actual existing `lab/r2/qualify_r2.py` with reviewed approval and live lock
evidence on independent trusted disposable system; this is outside CI and not
production. See lab/r2/README.md. Test denied overwrite/deletion and retrieval.

Only after live gate: separately approve dedicated production evidence bucket and
retention/cost/legal/access policy, ensure collector identity cannot change lock,
unique key and conditional creation, independent content hash verification after
upload, signed manifest and custody log, reconcile retry/conflict/crash before any
durable checkpoint or evidence receipt. Object RW scope is not write-only; owner
admin may be able to reduce lock. No blanket promise that R2 is immutable against
a compromised admin. If cloud approval unavailable, keep protected independent
local records and mark external R2 qualification blocked. This MVP does not automate
R2 writes or claim receipt.

## Rollback

Stop/disable only newly installed sender/receiver service after separate approval
and preserving incoming files, checkpoints, spools, hashes and diagnostic journal.
Do not erase data directories or private manifests. Remove only exact owned new unit
and config after review, preserve role identities/certs until recovery and revoke
through custodian if needed. Restore only reviewed new network rule if applied; do
not touch firewall, SSH, CrowdSec, Auditd, Docker, existing workloads or backups.
Verify service health and independent custody. A stopped collector is a visible
security-telemetry outage, not success.

### Reusable synthetic CI compiler and transform test

From this directory, run `./validate-vector.sh <existing-digest-pinned-image>`
after the existing lab CI pulls its approved Vector 0.64.0 image. The script
refuses a floating tag, checks the actual version, runs Vector's own config
validator for both original candidates and executes synthetic sender and
receiver VRL unit cases in containers with network disabled. It neither reads
the host journal nor mounts real certs. This check does not replace the
existing mTLS integration lab or the native journald test in disposable Ubuntu.
The shell and TOML parsers pass locally; Vector runtime is not installed in this
workspace, so compiler/unit tests are **not yet executed here**.

Vector 0.64's environment interpolation is explicitly enabled for the reviewed
endpoint/bind value; restrict these values to private, non-secret addresses and
use certificate paths (never inline credentials). The service units contain the
corresponding explicit environment setting.

Reference:
- https://vector.dev/docs/reference/configuration/sources/journald/
- https://vector.dev/docs/reference/configuration/sources/exec/
- https://vector.dev/docs/reference/cli/
- https://vector.dev/docs/architecture/guarantees/
