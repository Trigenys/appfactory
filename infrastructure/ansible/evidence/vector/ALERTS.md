# SEC-04A — external alerting, staged candidate

No real identities, credentials or results in Git. This does not deploy
anything. Keep the sender unchanged; the ingestion Worker changes only through the
optional sorting described in section 1 and the direct alerts of section 0. Enable
each stage in order with explicit owner authorization; the first stage has
offline executable tests, the second stage has a source candidate and a separate Notify dependency, the remaining stages are design/acceptance tasks.

## 0. Direct alerts through Notify (optional, off by default)

The ingestion Worker (`worker.mjs`) can alert through Notify `POST /v1/alerts`.
Nothing is sent, and no extra binding is needed, unless `NOTIFY_ALERTS` is the
exact string `true`.

| Code | Sent for | Severity |
|---|---|---|
| `host.silent` | no heartbeat for 10 minutes, repeated hourly | critical |
| `host.ssh_success` | successful SSH authentication | warning |
| `host.change` | `auditd_change` | warning |
| `host.tamper` | `auditd_tamper` | critical |
| `host.falco` | `falco_alert` above `notice` | critical |
| `host.crowdsec` | `crowdsec_alert`: the first at once, then at most one summary per hour | warning |
| `host.agent_<agent>` | that agent reports itself bad, or no longer reports while the host is heard | critical |
| `host.agent_<agent>_restored` | its first good report afterwards | warning |

A message holds a code, a count and the time of the first occurrence, never an
address, account, rule key, scenario or path. An agent failure also names the
agent and its last state, from the closed list of
[agent-health](agent-health/README.md). Refused logins are not sent:
CrowdSec reports the repeated ones. A message means "go and read the evidence"
([READ-EVIDENCE.md](READ-EVIDENCE.md)). Do not enable it together with the SSH
login observer of section 2, or each login is reported twice.

### Agent watch

`<agent>` is `auditd`, `crowdsec`, `bouncer`, `vector` or `falco`; the reports
come from [agent-health](agent-health/README.md), every five minutes.

- One alert per outage and one on recovery: further bad reports add nothing.
- An agent is missing after 15 minutes without a report, only while a heartbeat
  arrived in the last 3 minutes. A silent host gives `host.silent` alone; when
  heartbeats return, every agent gets 15 minutes again.
- The watch of an agent starts with its first report. A report older than the
  last one judged is ignored.
- A stopped Vector shows as `host.silent`; its state follows if it reports late.
- Root on the host can forge good reports: this proves an absence, not honesty.
- A previous Worker refuses `agent_health` (400, retried by the sender). Its
  alert object ignores the stored agent watch, so a rollback stays possible.

### Delivery

After the evidence is stored in R2, the Worker records the batch in one Durable
Object (`HostAlerts`, `host-alerts.mjs`, SQLite backend) before it replies. Only
that object calls Notify, from its alarm, so Notify never delays or fails the
ingestion. It uses the confirmed receipts of section 2
(`confirmed-group-v1`, `notify-receipts.mjs`): an alert is cleared only when
Notify answers `sent` for its `dedup_key`.

| Answer | Effect |
|---|---|
| `sent` | cleared; the next message of this kind waits 15 minutes (one hour for CrowdSec) and counts what happened meanwhile |
| timeout, network, 5xx, 429, unreadable, `202` or `200` without receipt | kept; same key and body after 1, 2, 4, 8, then every 15 minutes, without limit |
| `waiting` | kept; repeated when Notify says |
| other 4xx, or no usable token | kept and logged (`alert refused by Notify, kept`); tried again every 6 hours |
| `unresolved` for 30 minutes, or `conflict` | not resent, since it may have arrived; logged, and a new message states how many occurrences were not confirmed |

A reply lost after delivery is answered `sent` on the next attempt, so it gives
no duplicate. The state survives a restart of the Worker or of the object. For
each kind it holds at most one message in flight and one counter, so a long
outage does not grow it: on return, one message holds what was frozen at the
first attempt and the next one, 15 minutes later, everything else.

Limits:

- A receipt means Telegram accepted the message, not that someone read it.
- While Notify is down, nothing reports it except the Worker logs
  (`alert not delivered, will retry`). The heartbeat check of section 1 is the
  independent path.
- If the Durable Object cannot be written, the batch is still stored and
  acknowledged, the log says `alert not recorded` and this alert is lost. The
  evidence is not.
- Free plan (documented 2026-12-31): 100,000 rows written and 100,000 requests
  per day, shared by the account; above them the objects stop answering until
  00:00 UTC, which is the case above. One heartbeat per minute costs about 1,440
  requests and 2,880 rows per day.
- Notify keeps receipts 30 days: an outage longer than that, after a lost reply,
  could repeat one message.
- After an `unresolved` or `conflict` answer for a message that only announced
  unconfirmed occurrences, the count stays stored until the next event of that
  kind.
- The silence watch starts with the first heartbeat received after activation and
  shares the Cloudflare failure domain of the Worker: only the external check of
  section 1 covers an outage there.

Rejected alternative: the cron of Notify's WAHA watchdog. It needs a Notify
change and a D1 migration, every merge there deploys production, and its
5-minute step delays the alert.

### Activation, each step approved by the owner

1. Register a dedicated Notify caller for this Worker and provision its token as
   the `NOTIFY_CALLER_TOKEN` secret through AppFactory. AppFactory has no
   inter-service contract for this pair yet: build it first. Nobody creates or
   copies the token by hand. On the Notify side this is configuration, not code:
   the caller in `NOTIFY_API_CALLERS_JSON`, its `NOTIFY_CALLER_<NAME>_TOKEN`
   secret, and its name in `NOTIFY_CONFIRMED_ALERT_CALLERS_JSON`. Without the
   last one Notify answers 403 and the alerts wait.
2. Add to the Worker's **existing** configuration the entries below. This is a
   fragment: deploying it alone would drop the R2 binding and the variables.

   ```json
   {
     "vars": { "NOTIFY_ALERTS": "true" },
     "services": [{ "binding": "NOTIFY", "service": "REPLACE-notify-worker" }],
     "durable_objects": { "bindings": [{ "name": "HOST_ALERTS", "class_name": "HostAlerts" }] },
     "migrations": [{ "tag": "host-alerts-v1", "new_sqlite_classes": ["HostAlerts"] }]
   }
   ```

3. Trigger one SSH login and one silence on purpose, and check both arrive.

Rollback: set `NOTIFY_ALERTS` to `false` (pending alerts stay stored, the silence
and agent watches are disarmed). Keep the code and the class: Cloudflare does not roll back
across a Durable Object class migration, so decide on this before step 2 if a
version rollback must stay possible.

## 1. Dead-man switch: heartbeat (first)

Adopt Cloudflare R2 object-create notifications + Queues and the existing
open-source Healthchecks service (hosted independently of the monitored VPS
and Cloudflare, subject to owner approval). Avoid scanning all historical
content-addressed keys every minute, which grows with retention. No third-party
receives evidence records or source addresses; send an empty HTTPS ping only.

- One object queue, its dead-letter queue (DLQ) and the queue-only Worker
  `presence-worker.mjs`, which also finds the logins (section 2) and watches the
  queues (section 2b). No fetch handler, public route, or ingress secret.
  Configure the source ID, exact bucket name, private R2 binding EVIDENCE,
  and encrypted HEARTBEAT_PING_URL secret (one UUID-based hc-ping.com check).
  The R2 binding technically grants write access; this Worker only reads.
  Scope to the dedicated evidence bucket, audit deployment privileges, do
  not grant R2 credentials to the external monitor or monitored host.
- Register only object-create events under the reviewed source prefix and
  .jsonl suffix, with one rule and one queue. The provider documents overlapping
  rules as not allowed, and a second queue doubles the operations. Configure
  max_batch_size 1, max_batch_timeout 1 s, max_retries 5, DLQ and concurrency
  appropriate to provider limits; verify delivery and queue lag on lab first.
  One object per wake-up bounds the CPU time (free plan: 10 ms) and costs no extra
  queue operation, since these are billed per message.
- **Sorting at ingestion** replaces the event rule. With the optional binding
  `OBJECT_QUEUE` and the variable `SECOPS_BUCKET_NAME`, `worker.mjs` queues the
  object itself, and only when the batch holds a heartbeat or a login that must be
  reported. Other batches, such as refused logins, are retained without any queue
  operation, so a brute-force burst no longer uses up the daily allowance.
  The message has the format of the event rule: the consumer is unchanged.
  Never keep both: each object would be queued twice, at twice the cost.
  The evidence comes first: the object is queued after it is retained, with three
  attempts, and a queue failure never changes the reply to the sender. A lasting
  failure also stops the heartbeats, so the external monitor reports it; a login
  alert that fails three times is lost, but its evidence is not.
  Without the binding, the Worker only retains evidence, as before.
  Order: deploy the consumer first, then add the binding. A queue without a consumer
  only fills up. Rollback: remove the binding and deploy again.
- Only verified bytes with matching SHA-256 key and metadata, a fresh source
  heartbeat and fresh independent R2 upload/receipt reset the check. SSH
  activity alone never does. Source/receipt/upload freshness: 90 seconds,
  future clock tolerance 10 seconds. Invalid objects retry then go to DLQ.
  Stale but valid objects are acknowledged without ping. A refused ping is not
  retried: the next heartbeat follows within a minute, and retries during a monitor
  outage would use up the daily queue operations that the login alerts need.
- Only HTTP 200 with the exact body `OK` counts as a ping: the service also
  answers 200 for a deleted (`OK (not found)`) or rate-limited check. Redirects
  are refused and never followed. While a long backlog drains, heartbeats are
  stale by design: the check stays down until fresh evidence arrives again.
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

Lab: node --test heartbeat-observer.test.mjs presence-worker.test.mjs. Then real **disposable** R2/Queue
and external check: fresh heartbeat, SSH-only object, old buffered heartbeat,
wrong key/hash/source, duplicate, monitor 503, queue outage, no heartbeat,
recover, loss of cloud connectivity, DLQ and alert reception. Verify no change
to ingest ACK, locked evidence, sender or inbound sockets. Do not test by
interrupting production. Start external timer only after first fresh receipt
and verified notification routing. Rollback: remove only owned event
notification rule, disable owned consumer, pause external check explicitly;
retain queue/DLQ until inspected; never touch evidence or locks.

## 2. Unexpected successful SSH authentication (candidate, not enabled)

Two steps. The presence Worker reads and verifies each object once, then runs two
independent actions side by side: the presence ping and `fanout()`, which puts the
login alerts in the sanitized dispatch queue. Either one can fail or hang (10 s
limit) without stopping the other; only an alert that was not queued replays the
object. A replay can queue the same alert twice: Notify removes the duplicate.
Then the queue-only `login-observer.mjs` consumes the dispatch queue and calls
Notify. It alone holds the Notify token, and it has no access to the evidence.
For password or keyboard-interactive success, emit a versioned event containing
only a SHA-256 alert ID (source + event_id), the event type, a short reference
(first 12 hex digits of event_id) and a flag set when evidence was received more
than five minutes after the event. The operator finds the exact time and address
by searching the reference in the evidence. Do not discard old source
timestamps: a buffered login still matters. Fanout sends at most
100 tiny messages in one queue operation. Dispatch sends one stable ID
per event, no username, IP, source identifier, time or evidence in Notify.
Cloudflare queue delivery remains at-least-once; Notify owns durable dedup.
Reject and rebuild messages left in a dispatch queue by an earlier three-field
version of this candidate: the strict body check refuses them.

Grouping: a burst becomes one Telegram message. The dispatch queue waits up to
30 seconds and hands over at most 100 alerts; the Worker makes one Notify call per
event type. Notify then waits at least 5 minutes before the next message of the
same type. The message gives the number of new events and the first 20 references.
A single login is therefore announced after about 30 seconds, and one that follows
another of the same type after 5 minutes at most, or longer when more than 100 are
waiting (600 at once: 6 messages, the last after 25 minutes). The receipt stays per
event: a retry may regroup alerts in any way without announcing one twice.

Dispatch queue: `max_batch_size` 100, `max_batch_timeout` 30 s, `max_concurrency` 1,
`max_retries` 90.
Retries wait 1, 2, 4, 8, then 15 minutes, about 21 h 45 in total, so a Notify or
Telegram outage does not lose the alert. This stays inside the 24-hour message
retention of the free plan; with longer retention, `max_retries` accepts at most
100. Object queue: `max_retries` 5, about 31 minutes, then the DLQ. An alert
that waits for the 5-minute interval comes back when Notify says so; each return
costs one queue operation. A long outage during a burst is expensive: 300 alerts over
6 hours without Notify used about 6,400 operations in simulation, to compare with the
daily limit of section 5.

Reuse Trigenys Notify `POST /v1/alerts` and its independent Telegram channel,
not WAHA on a monitored host. Existing legacy receipt is insufficient: it can
return sent for a concurrent claim before Telegram acknowledges. Dependency:
[Notify confirmed receipts PR #186](https://github.com/Trigenys/trigenys-notify/pull/186)
(new opt-in modes, migration 0021: `confirmed-group-v1` for logins, `confirmed-v1`
for diagnostics). Never set
`NOTIFY_CONFIRMED_RECEIPTS_VERIFIED=true` until the exact deployed endpoint,
receipt header, scoped caller and actual consenting operator delivery are
qualified. Use a dedicated alert-only caller, reviewed HTTPS endpoint and
secret, in a separately approved deployment. A legacy 202 or 200 suppressed
cannot ACK a dispatch. Every failure retries with the same event IDs. Notify never
resends a pending/uncertain alert: it reports it to the operator after 10
minutes, and the message reaches the DLQ once its retries are used up. Queue age
and DLQs are watched independently (section 2b). Receipt = Telegram API acceptance plus
stored receipt, not proof of inbox visibility. On rollback, disable the owned
R2 event rule and consumers, retain DLQs and receipt ledger; no evidence
mutation or impact on heartbeat/ingest.

Lab tests: old mixed batch, different batch with same event, hash mismatch,
fanout failure/replay, 100 events, Notify downtime, concurrent deliveries,
ambiguous provider ACK and real consenting operator receipt. Verify configured
queue retention and alert-storm cost limits. Production gate: heartbeat stable
and confirmed Notify contract qualified; no resource provisioned here.

When Notify is served from `workers.dev` in the same Cloudflare account, deploy the
login Worker with the compatibility flag `global_fetch_strictly_public`. Without it
every call answers 404 (error 1042) and never reaches Notify. Start from
`login-observer.wrangler.example.json`, which sets it. Local simulators do not
reproduce this: send one test alert through the deployed pair before enabling the
R2 event rule.

## 2b. Queue watch (candidate, not enabled)

`queue-watch.mjs` is independent of Notify. It reads the metrics of the queues
through producer bindings and pings its own Healthchecks check. It never sends to,
reads or purges a queue.

It runs inside the presence Worker: start from `presence-worker.wrangler.example.json`.
The object queue wakes it about every minute, so no cron trigger is used.

- Isolation: object messages are settled first. The watch then runs at
  most every 4 minutes per isolate, for at most 10 seconds, and its errors are caught.
  It cannot block or replay a presence signal or a login alert. The two ping URLs must differ,
  otherwise the watch refuses to run.
- When nothing reaches the object queue, the watch does not run either: both
  external checks expire and both must alert. A stopped source therefore also raises
  the queue alert; look at the presence check first.

- `QUEUE_WATCH_DEAD`: comma-separated binding names of every DLQ.
  `QUEUE_WATCH_LIVE`: binding names of the object and dispatch queues. `QUEUE_WATCH_PING_URL`: encrypted secret, a check separate
  from the heartbeat one (period 5 min, grace 10 min).
- Success only when all DLQs are empty and no live message is older than 30
  minutes; otherwise it calls `/fail`. Unreadable metrics send nothing, so the
  check expires by itself. The same applies when messages are waiting but their age
  is unknown, which the provider reports just after a send: the watch runs again on
  the next batch.
- Inspect a DLQ message within its retention (24 hours on the free plan). An
  expired DLQ message empties the queue: a recovered check does not prove that
  the alert was handled.
- A producer binding technically allows sending. Audit deployment privileges.
- Start its external check only after one successful run has been observed.
- Alternative: `queue-watch.mjs` alone on a cron trigger. The free plan allows five
  per account; above that, the deployment uploads the Worker but fails with code
  10072 and the watch never runs.
- Real queue metrics (disposable queues): a message waiting for a retry is counted
  with its first write time, and a dead-lettered message was counted about ten
  seconds after its transfer. Use these metrics, not a live log tail, to prove
  delivery: the tail dropped lines during a burst of 100 alerts.

## 3–5. Next stages (ordered, not yet enabled)

3. Collector responses and 4. sender buffer now have a shared lab candidate
   in [diagnostics](diagnostics/README.md). The timer reads the forward sink's
   cumulative HTTP counters and pending bytes, retains notification transitions
   in SQLite and sends via the qualified Notify confirmed-v1 endpoint.
   This approach observes responses actually returned to the sender, including
   edge-generated HTTP statuses. Provider-wide metrics remain a separate view.
   Use a Notify caller separate from the login one: request IDs and rate limits
   are per caller.
5. Costs: provider metrics for Worker/Queue/R2 operations and retained bytes,
   plus actual billing reconciliation with Trigenys FinOps. Set an approved
   monthly budget and alert at 50/80/100%, and on unexpected daily rate spikes.
   No automatic deletion, retention shortening or cutoff of evidence. A single
   heartbeat per minute alone can create about 43,200 objects/month before SSH
   traffic; queue write/read/delete and readback add operations. Actual costs
   and budgets remain unverified. Estimate with current plan and observed
   workload, not this arithmetic as a bill.
   Queue budget: every message costs at least three operations (write, read,
   delete) per 64 KB; larger batches save nothing. The free plan allows 10,000
   operations per day for the whole account, and further operations then **fail**
   until 00:00 UTC, which silences the alerts. Compute objects per day x 3 before
   activation and keep a margin for bursts and retries.

Falco stays in lab/preparation until stable external evidence and first alert
are verified; no installation or rule activation implied.
