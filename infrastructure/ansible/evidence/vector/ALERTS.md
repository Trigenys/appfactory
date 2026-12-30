# SEC-04A — external alerting, staged candidate

No real identities, credentials or results in Git. This does not deploy
anything. Keep the existing ingestion Worker and sender unchanged. Enable
each stage in order with explicit owner authorization; the first stage has
offline executable tests, the second stage has a source candidate and a separate Notify dependency, the remaining stages are design/acceptance tasks.

## 1. Dead-man switch: heartbeat (first)

Adopt Cloudflare R2 object-create notifications + Queues and the existing
open-source Healthchecks service (hosted independently of the monitored VPS
and Cloudflare, subject to owner approval). Avoid scanning all historical
content-addressed keys every minute, which grows with retention. No third-party
receives evidence records or source addresses; send an empty HTTPS ping only.

- Separate queue, dead-letter queue (DLQ) and queue-only Worker
  `heartbeat-observer.mjs`. No fetch handler, public route, or ingress secret.
  Configure the source ID, exact bucket name, private R2 binding EVIDENCE,
  and encrypted HEARTBEAT_PING_URL secret (one UUID-based hc-ping.com check).
  The R2 binding technically grants write access; this Worker only reads.
  Scope to the dedicated evidence bucket, audit deployment privileges, do
  not grant R2 credentials to the external monitor or monitored host.
- Register only object-create events under the reviewed source prefix and
  .jsonl suffix. Use a dedicated queue, not an existing consumer. Configure
  max_batch_size 5, max_batch_timeout 1 s, max_retries 5, DLQ and concurrency
  appropriate to provider limits; verify delivery and queue lag on lab first.
- Only verified bytes with matching SHA-256 key and metadata, a fresh source
  heartbeat and fresh independent R2 upload/receipt reset the check. SSH
  activity alone never does. Source/receipt/upload freshness: 90 seconds,
  future clock tolerance 10 seconds. Invalid objects retry then go to DLQ.
  Stale but valid objects are acknowledged without ping.
- External check: period 60 s, grace 150 s (210 s after last successful ping);
  combined with bounded stale replay window, aim for detection within about
  five minutes of the final source heartbeat, plus provider notification
  latency. Duplicates may reset the timer inside the 90-second freshness
  window only; not exact-once, not proof against a compromised sender.
  Configure an independent email or other approved channel and test both
  loss and recovery. No real check created by this repository.
- Validate provider terms, data location, plan and budget before provisioning.
  Avoid logs/traces containing the ping URL or queue messages; review provider
  observability settings. Never share the ping UUID. Queue messages themselves
  contain storage keys and must be protected, including the DLQ.

Lab: node --test heartbeat-observer.test.mjs. Then real **disposable** R2/Queue
and external check: fresh heartbeat, SSH-only object, old buffered heartbeat,
wrong key/hash/source, duplicate, monitor 503, queue outage, no heartbeat,
recover, loss of cloud connectivity, DLQ and alert reception. Verify no change
to ingest ACK, locked evidence, sender or inbound sockets. Do not test by
interrupting production. Start external timer only after first fresh receipt
and verified notification routing. Rollback: remove only owned event
notification rule, disable owned consumer, pause external check explicitly;
retain queue/DLQ until inspected; never touch evidence or locks.

## 2. Unexpected successful SSH authentication (candidate, not enabled)

Separate queue-only `login-observer.mjs`, with its own R2 event notification
queue and sanitized dispatch queue (and DLQs). Do not attach these consumers
to the heartbeat queue. Verify actual R2 bytes using the shared verifier.
For password or keyboard-interactive success, emit a versioned event containing
only a SHA-256 alert ID (source + event_id) and the event type. Do not discard
old source timestamps: a buffered login still matters. Fanout sends at most
100 tiny messages in one queue operation. Dispatch uses one stable request ID
per event, no username, IP, source identifier, time or evidence in Notify.
Cloudflare queue delivery remains at-least-once; Notify owns durable dedup.

Reuse Trigenys Notify `POST /v1/alerts` and its independent Telegram channel,
not WAHA on a monitored host. Existing legacy receipt is insufficient: it can
return sent for a concurrent claim before Telegram acknowledges. Dependency:
[Notify confirmed receipts PR #186](https://github.com/Trigenys/trigenys-notify/pull/186)
(new opt-in `confirmed-v1`, migration 0021). Never set
`NOTIFY_CONFIRMED_RECEIPTS_VERIFIED=true` until the exact deployed endpoint,
receipt header, scoped caller and actual consenting operator delivery are
qualified. Use a dedicated alert-only caller, reviewed HTTPS endpoint and
secret, in a separately approved deployment. A legacy 202 or 200 suppressed
cannot ACK a dispatch. 503 retries; pending/uncertain receipts go to DLQ for
manual reconciliation rather than blind resend. Monitor queue age, DLQ and
provider rate limits independently. Receipt = Telegram API acceptance plus
stored receipt, not proof of inbox visibility. On rollback, disable the owned
R2 event rule and consumers, retain DLQs and receipt ledger; no evidence
mutation or impact on heartbeat/ingest.

Lab tests: old mixed batch, different batch with same event, hash mismatch,
fanout failure/replay, 100 events, Notify downtime, concurrent deliveries,
ambiguous provider ACK and real consenting operator receipt. Verify configured
queue retention and alert-storm cost limits. Production gate: heartbeat stable
and confirmed Notify contract qualified; no resource provisioned here.

## 3–5. Next stages (ordered, not yet enabled)

3. Collector refusals: independent provider status metrics for the dedicated
   endpoint. Proposed threshold >=3 non-2xx ingest responses in 5 minutes,
   immediate 400/413 because batches can be lost. Classify 401/403/404,
   429 and 5xx separately; edge refusals may not reach Worker. Confirm actual
   metrics dimensions and availability before promising coverage. Local sender
   errors unavailable to cloud telemetry are a separate signal; do not count
   raw unauthenticated Internet requests as confirmed sender failures.
4. Buffer: proposed warning 70%, critical 85%, plus any observed disk-full
   or discarded-event counter. Vector's API is disabled: qualify a local-only
   internal_metrics source and sanitized, authenticated diagnostics separately
   from evidence, without opening a public socket. Measure pending-byte metric,
   not apparent allocated file size, and test saturation/recovery on a lab.
   A diagnostic outage cannot suppress the external heartbeat alarm.
5. Costs: provider metrics for Worker/Queue/R2 operations and retained bytes,
   plus actual billing reconciliation with Trigenys FinOps. Set an approved
   monthly budget and alert at 50/80/100%, and on unexpected daily rate spikes.
   No automatic deletion, retention shortening or cutoff of evidence. A single
   heartbeat per minute alone can create about 43,200 objects/month before SSH
   traffic; queue write/read/delete and readback add operations. Actual costs
   and budgets remain unverified. Estimate with current plan and observed
   workload, not this arithmetic as a bill.

Falco stays in lab/preparation until stable external evidence and first alert
are verified; no installation or rule activation implied.
