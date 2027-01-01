# SEC-04 — independent HTTPS evidence ingestion (candidate only)

Owner decision proposed: replace the always-on independent Vector receiver with
a Cloudflare Worker and a dedicated locked R2 bucket. Vector stays on the
monitored host. No cloud resources, deployment, credentials, retention change,
or real host modification is performed by this repository. The previous native
mTLS receiver files are retained for optional lab use; see the earlier design in
`README-mtls.md`. Do not start that receiver for the Worker path.

## Contract and boundaries

- Scope: redacted SSH authentication metadata, 60-second heartbeat, the
  closed host event types and agent health states below, from one registered source; no raw journals,
  command lines, file contents or paths, usernames, keys, credentials or
  application payloads.
- Vector sends HTTPS POST batches to `/v1/ingest` (newline-delimited UTF-8 JSON,
  at most 100 events, no compression, sender 32 KiB batch target, Worker hard
  128 KiB body limit). Strict TLS certificate/hostname validation, dedicated
  bearer secret, no inbound port and no R2 or Cloudflare account token on the VPS.
- Worker binds one source identity and one dedicated R2 bucket. Only POST on the
  exact route; no public read, list, update or delete endpoint. Strict five-field
  schema, server-side source identity check, canonical re-encoding, body and event
  bounds; reject entire invalid batch without a write. No raw body, token, IP,
  source identifier or storage key in responses or application logs.
- SSH event types distinguish password and keyboard-interactive success
  (`ssh_auth_success_password`, `ssh_auth_success_interactive`) from generic
  successful authentication. These are high-priority alert candidates on an
  intentionally key-only server; interactive authentication can also involve
  MFA, so retain its separate type. The Worker stores the types and sends no
  notification unless the direct alerts of [ALERTS.md](ALERTS.md) are enabled
  (off by default). SSH failure includes authenticating-user
  connection close/reset/disconnect and maximum-attempt messages. The sender
  extracts the terminal endpoint from recognized SSH log syntax, not a
  username-controlled embedded endpoint; unrecognized suffixes yield an empty
  IP. An IP remains a network observation, not attribution to an individual.
- One content-addressed JSONL object per canonical batch:
  `evidence/v1/<source-id>/<sha256>.jsonl`. R2 conditional create with
  `If-None-Match: *` and SHA-256 upload verification; independent R2 upload
  timestamp and receiver UTC time in object metadata. HTTP 204 only after the
  awaited put or exact duplicate verified by reading and hashing the existing
  object. This includes a locked-object conflict and ambiguous write result;
  any unverified storage failure returns 503 for retry. No overwrite/delete
  call. Retries with different batching can duplicate events: reconcile by
  source + event_id, not just batch hash.
- R2 bucket locks are configured separately by the custodian and must cover
  `evidence/v1/` (or the whole dedicated bucket), with approved retention
  before real records are accepted. The Worker R2 binding is not inherently
  write-only and cannot attest lock configuration; the narrow app route, scoped
  separate bucket, and independent custodian are the boundary. Admins with
  lock-management permission can remove or shorten a lock. Do not claim
  absolute WORM, nonrepudiation, legal admissibility, or source authenticity.
- Bearer token is sufficient for this one-source pilot over validated HTTPS.
  Generate a dedicated random 32-byte token (64 lowercase hex); keep only in
  the sender root-owned systemd environment file and Worker secret. Rotate
  independently; token compromise allows fabricated/additional events and
  possible storage/request-cost abuse, not reading or deleting retained data.
  Configure provider rate limiting/usage alerts and review retention costs
  before production. mTLS can be added later without changing the event schema.
- Vector uses the existing 512 MiB disk buffer with blocking backpressure.
  Startup healthcheck is disabled so outages do not prevent local buffering.
  Only a verified fresh heartbeat/receipt demonstrates end-to-end health.
  The explicit custom retry strategy retains batches for 401, 403, 404 and
  the configured transient HTTP codes, including Cloudflare edge failures.
  Correct credentials/URL promptly; pending batches remain bounded by the
  disk spool and journal retention. HTTP 400 (schema) and 413 (body limit)
  are permanent rejections, as are other unlisted status codes (e.g. 405/415);
  Vector may discard such batches. Alert on delivery errors and reconcile gaps;
  never claim lossless transport. A 413 can come from the Worker or an upstream
  HTTP intermediary. Vector does not split a refused batch on retry; adding
  413 to the retry set could indefinitely retain an unsendable batch. Keep the
  32 KiB target below the receiver limit, investigate any 413 immediately,
  preserve the local journal, and reconcile/recover missing events where
  possible. A discarded batch is not recoverable from the Vector spool.
  Disk sync/rotation and source compromise can
  still lose or falsify events. Heartbeat is not sequence proof.
  Keep `current_boot_only = true`: false is rejected at runtime by Vector on
  systemd 250–257, including Ubuntu 24.04 (255), even though
  `vector validate --no-environment` can succeed. Verify the service remains
  active after startup and a fresh heartbeat arrives. Lines written after Vector
  stops and before a subsequent system reboot may never be ingested; preserve
  the local journal separately. After relaunch, events may be duplicated across
  differently batched objects: deduplicate by source_id + event_id at read time.
  Do not feed IRO admission from this MVP.

## Host events: auditd, CrowdSec, Falco

| `event_type` | Added fields | Local source |
| --- | --- | --- |
| `auditd_change` | `rule_key`, `result`, `uid`, `auid`, `count` | journal `_TRANSPORT=audit`, SYSCALL records carrying a `trigenys_*` rule key |
| `auditd_tamper` | `action` (`rule_removed`, `audit_disabled`, `auditd_stopped`), `result`, `auid`, `count` | same, CONFIG_CHANGE records |
| `crowdsec_alert` | `scenario`, `observed_ip`, `count` | journal of `crowdsec.service`, overflow lines |
| `falco_alert` | `rule`, `priority`, `count` | JSON output of `falco-modern-bpf.service` |
| `agent_health` | `agent`, `state` | journal of `trigenys-agent-health.service` ([agent-health](agent-health/README.md)) |

Every event also has `source_id`, `source_timestamp` and `event_id`, the SHA-256
of the journal cursor (the cursor itself is not sent). `uid` and `auid` are
numbers, -1 when unset. `observed_ip` follows the SSH policy: the observed
address is kept as evidence, it is not attribution.

- The sender reads only the journal, with the `systemd-journal` group it already
  needs for SSH: no root, no audit log file access, no CrowdSec API or database.
- Identical events of a 30-second window (closed after 5 quiet seconds) become
  one event with a `count`; the timestamp and `event_id` are the first ones.
  Nothing is sampled or dropped.
- `agent_health` lines are sent one per agent every five minutes, never grouped:
  about 9 000 more host batches and R2 writes a month.
- At most 6 requests per minute, about 260 000 R2 writes a month in the worst
  case, plus the heartbeats (about 43 000); the free plan includes one million
  Class A operations. A longer burst waits in its own 256 MiB disk buffer, then
  blocks the journal reader. It never competes with the SSH sink for its buffer;
  check the free disk for both buffers (768 MiB).
- The vocabularies are closed on both sides: add a value to the Worker and deploy
  it before a sender emits it. An unknown `trigenys_*` rule key is sent as
  `trigenys_other`, an unsafe Falco rule name as `unrecognized`.
- A refusal shows up in the sender journal and as `authenticated batch rejected`
  in the Worker log. A refused host batch (400) is retried without end and never
  dropped; it keeps its room in the host buffer until the Worker accepts it.

Not covered: events of a previous boot not read before the reboot, journal
rotation, records journald itself drops under load, a silent host channel (only
the SSH channel has a heartbeat; agent health reports cover it once the agent
watch is enabled) and the diagnostics timer, which watches the
`forward` sink only. An earlier audit rule outside our set can match first and
keep its own key, so the change is not reported.

### Deployment order and rollback (owner approval at each step)

First run `check-host-sources.sh` on the host (read only, states and counts).

1. Worker. It accepts the current sender unchanged and stores the same bytes.
2. Audit rules: create any missing `~/.ssh`, then `upgrade`
   (see [SEC02D](../../SEC02D-AUDITD-APPLY.md)).
3. Sender configuration: `vector validate`, restart the sender, check a fresh
   heartbeat and the sender journal.
4. [Agent health](agent-health/README.md): install the collector and take its
   baseline last, since the baseline covers the installed sender configuration.
   With sorting at ingestion (`OBJECT_QUEUE`), host batches never reach the SSH
   observers; an R2 event rule would send them to the dead-letter queue.

Rollback in reverse: disable the agent health timer (with direct alerts enabled,
each watched agent is then reported missing once), previous sender
configuration, then `revert` of the audit rules, then the previous Worker only if needed. Keep the new Worker while host
events are still buffered: an older one refuses them. `upgrade` and `revert`
change audit rules, so `rule_removed` events are expected during these steps.

## Lab and qualification (no automatic deployment)

`bash e2e/run-e2e.sh <vector-image@sha256> [previous-worker.mjs] [sender.toml]`
runs the real Vector binary and the real Worker code on a synthetic journal, in
an internal Docker network. With a previous Worker, it answers first and is
replaced after two refusals.

1. Run offline `node --test worker.test.mjs` (Node 24), then
   `bash validate-vector.sh <approved-digest-pinned-vector-image>`.
   The Node tests use a fake R2 binding and native crypto shim; they do not
   prove live Cloudflare storage or transport. Vector config compilation and
   synthetic VRL tests remain in the existing CI. No CI uses cloud credentials.
2. With explicit owner permission for a disposable Cloudflare resource only,
   create a dedicated private lab bucket; configure and independently verify
   an age lock covering the synthetic evidence prefix. Use
   `lab/r2/qualify_r2.py` as the existing independent lock test procedure
   for its own synthetic lab prefix; it is not a test of this Worker's prefix.
   Separately verify the actual Worker-written synthetic object cannot be
   overwritten or deleted during its lock with an independent lab custodian
   credential. A Wrangler `r2 object delete` success message alone is not proof
   of deletion or of lock enforcement. For a synthetic object, independently
   read it back and verify its exact bytes/hash after the denied/no-op delete;
   record the API result and check separately that the lock remains configured.
   Never test destruction on real evidence.
3. Deploy the reviewed Worker code in `worker.mjs`, with the two modules it
   imports (`host-alerts.mjs`, `notify-receipts.mjs`), into a disposable Worker
   using the Cloudflare dashboard or a new `cf` project
   (https://developers.cloudflare.com/r2/get-started/workers-api/).
   Set compatibility date 2026-12-29; bind private test bucket as
   `EVIDENCE`, set `SECOPS_SOURCE_ID` to the synthetic source id, and
   define `SECOPS_INGEST_TOKEN` as an encrypted Worker secret. No bucket
   public access or public R2 URL. Do not configure a real account, bucket,
   endpoint, or secret in Git. Record only aggregate pass/fail privately.
   Enable status/latency metrics and sanitized operational alerts, but do
   not enable capture of Authorization headers, request bodies, or source
   addresses in logs/traces. Verify provider privacy/logging settings.
4. Use disposable Ubuntu with actual Vector 0.64.0, verify the Worker TLS
   identity, auth rejection, exact schema, heartbeat, R2 checksum and first
   receipt/locked duplicate. Simulate lost response, endpoint unavailable,
   restored endpoint and spool recovery; confirm no new inbound socket.
   Test wrong token and invalid schema on synthetic batches only, observing
   retry and recovery for bad credentials/route, and permanent 400/413 rejection
   alerts and documented loss behavior. Test concurrent
   duplicate and actual locked-object behavior. Verify retrieval with
   independently scoped custodian credentials, not the sender token.
5. Independently monitor last receipt/heartbeat (stale >300 seconds),
   rejected batches, disk/spool pressure (80% advisory), journal rotation,
   and request/storage costs. An independent collector outage is an incident,
   not success. Export a closed retained interval to a separate custodian,
   verify object bytes against SHA-256 keys and metadata, record UTC interval,
   custody and gaps, use existing `tools/evidence_manifest.py`,
   Minisign and `tools/custody_record.py` for signed independent exports.
   No signing key on monitored host; a content digest alone is not a signature.
6. Production only on explicit owner decision after lab: separate real bucket,
   retention, cost/access policy and verified prefix lock; no live results or
   endpoints in GitHub. Deploy the Worker BEFORE starting the sender. Verify
   the intended endpoint with an authenticated synthetic request and independent
   readback of a retained object under the correct prefix. A sender startup or
   configuration validation alone is not an end-to-end readiness check.

## Operational limits and incidents

- During persistent 401/403/404 responses the sender deliberately retries.
  A service stop/restart can wait for the configured 45-second stop timeout
  and then be killed by systemd. Do not repeatedly restart to fix a remote
  authentication or routing refusal. Preserve the spool, correct the Worker
  endpoint or secret, and verify resumed receipts and pending delivery. A
  forced stop is not a guarantee of zero loss. For token rotation, coordinate
  the remote secret and private sender environment update in an approved
  maintenance window; this V1 uses one token, so temporary refusals are
  possible. Confirm fresh receipts after restarting and reconcile event IDs.
- A full 512 MiB spool is not yet qualified: blocking backpressure is not
  unlimited durable storage. Journal rotation and reboot can create gaps.
  Monitor occupancy and journal retention; test saturation and recovery with
  synthetic events in an isolated lab, not production evidence.
- Actual consumption/costs must be measured independently (Worker requests,
  R2 operations, storage and retention); do not assume the free tier suffices.
- Automatic alert delivery is not implemented by this Worker. Until independent
  alerting exists, assign an operator to check receipts, failures, spool pressure
  and provider usage during a bounded pilot; missing heartbeats and unexpected
  password/interactive auth require investigation. Do not claim unattended SOC
  coverage.

## Sender operator handoff

Reuse the same vetted native Vector binary and unprivileged service account
described in the previous design; no existing service/account adoption.
Install only the review-approved sender config and unit, no receiver or
cert/key path. The dedicated sender account needs supplemental systemd-journal
read access, which is broader than SSH, so treat it as sensitive. Root-owned
config 0640, root-only env 0600, private spool, no sudo for the service user.
Private environment keys:
```text
SECOPS_SOURCE_ID=<private reviewed source identifier>
SECOPS_COLLECTOR_URL=https://<private-reviewed-worker-dns>/v1/ingest
SECOPS_INGEST_TOKEN=<private 64 lowercase hex token>
```
Do not print the rendered configuration or environment. The unit refuses an
HTTP URL or malformed token before starting; the endpoint must also be
independently reviewed and bound to the intended dedicated Worker. Validate
Vector config and systemd unit locally, then start only after approved
qualification. Verify actual SSH and workload health, receipt and resources.
Rollback stops/disables only the new sender, preserves spool/journal/config
and independent retained evidence, revokes dedicated token separately if
needed; never delete protected records or change other security services.

References:
- https://vector.dev/docs/reference/configuration/sinks/http/
- https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
- https://developers.cloudflare.com/r2/buckets/bucket-locks/
- https://developers.cloudflare.com/workers/configuration/secrets/

## Follow-up operator runbooks

- [SEC-04A staged alerts](ALERTS.md) — independent watchdog candidate, no deployment.
- [Read and verify retained evidence](READ-EVIDENCE.md) — S3 read-only custodian workflow.
