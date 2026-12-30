# Sender diagnostics qualification

For the disposable Ubuntu lab, append diagnostics.toml to an isolated copy of
sender.toml and run Vector 0.64.0 as the regular sender account. The fragment
projects the forward sink's HTTP response counters and single stage-0 pending
byte gauge onto a loopback Prometheus endpoint. Verify the chosen port is free.
The original sender configuration is the rollback artifact.

Install diagnostics.py under the ExecStart path of the supplied service. Put
NOTIFY_ALERT_URL and NOTIFY_CALLER_TOKEN in the root-owned 0600 environment
file named in that service. Review the exact HTTPS origin, use a dedicated
alert caller and qualify Notify confirmed-v1 on a consenting lab channel.
Install the timer and service on the disposable system and start the timer.
A sample runs after boot and 15 seconds after the previous invocation ends.

Use a synthetic receiver to return two mixed non-success responses, then a
third inside 300 seconds. Expect one repeated-refusal incident. Return a
single 400, then a 413. Each is a lost batch: the first is reported on the next
sample, later ones are grouped into one message per 300 seconds with their count. Retries count as individual
HTTP responses. Verify actual counter labels for forward, and check the
projected endpoint contains only secops_pending_bytes and secops_responses_total
with an optional status label and standard Prometheus exposition comments.
During a controlled outage produce synthetic records and cross 70% then 85% of
402653184 bytes. This is the usable capacity: Vector 0.64.0 reserves one 128 MiB
data file out of the configured 536870912 bytes, and the source blocks there, so
a threshold computed on the configured size never fires. Drain the spool, expect
one easing and one recovery message, and confirm another crossing can alert.
Test missing gauge, process restart, unreachable Notify, outbox replay after
restart, and a legacy receipt. Confirm R2 evidence and authorized operator
receipt separately. Use local synthetic traffic and private qualification notes.

Buffer levels open at 70% and 85% and close at 60% and 75%, so a level hovering
near a threshold does not repeat. spool_easing marks critical back to warning,
spool_recovered marks the end. HTTP increments use sample time; the first sample
establishes the baseline. The last known counters stay the baseline across a gap,
so a refusal during the gap is still reported. diagnostics_unknown needs two
missed samples in a row or more than 300 seconds without a sample: one missed
sample during a sender restart stays silent. Counter resets between samples can hide some
attempts. A transport failure before an HTTP response remains visible through
the external heartbeat and resulting buffer pressure. The observer depends
on the sender host: if its timer stops, nothing reports it, and only the
external heartbeat covers a full host or sender outage. Local root can tamper with these operational measurements.
The timer retries a queued transition using its original opaque request ID
until a confirmed-v1 receipt. Review persistent pending notifications and
reconcile them before replay after Notify's 30-day receipt retention.
An HTTP 400/413 notification calls for review of the source journal and retained
objects. The gauge uses the reviewed forward buffer capacity; update and
qualify the denominator if the sender configuration changes. Start this
version with a new state file; do not reuse one from an earlier lab candidate.

Rollback stops and disables the diagnostics timer, waits for the oneshot to
finish, and restores the reviewed sender configuration in an approved window.
Preserve its existing spool, SQLite state, credentials and any pending
notification for private reconciliation. The collector and its retention
settings are outside this change.

Upstream references:
- https://github.com/vectordotdev/vector/blob/v0.64.0/src/internal_events/http_client.rs
- https://vector.dev/docs/reference/configuration/sinks/http/#buffer_size_bytes
- https://vector.dev/docs/reference/configuration/sources/internal_metrics/
