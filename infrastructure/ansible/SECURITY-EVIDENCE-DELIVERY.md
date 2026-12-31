# SEC-04 — off-host continuity and transport qualification

Offline reference control only. Reuse [Vector](https://github.com/vectordotdev/vector) or [Fluent Bit](https://github.com/fluent/fluent-bit), not a custom transport daemon. Vector is a candidate because source/sink acknowledgements and disk buffering are documented; select exact supported components and pin release after comparative resource measurements. See https://vector.dev/docs/architecture/guarantees/ and https://docs.fluentbit.io/manual/administration/backpressure. Buffer acknowledgement is not necessarily final durable evidence receipt. No deployment, bucket creation or network requests in this increment.

## Target
- Monitored VPS: allowlisted sources, redaction, authenticated encrypted transport, bounded spool and drop counters; prohibit forwarding client payloads, credentials and secrets.
- Independent collector: authenticate host identity and source, map epoch to reviewed registry generation, record independent receive time, check event sequence and hash actual stored bytes. Persist checkpoint outside monitored host; never trust a host-supplied cursor or blindly accept epoch reset.
- Independent evidence bucket: persist immutable, uniquely keyed batch, verify object length and digest, then transactionally commit checkpoint (reconcile after crash). Acknowledge source only after agreed durability semantics. Deduplicate stable keys with identical stored digest; conflict alerts preserve both copies, never overwrite. Keep credentials independently scoped; test R2 bucket lock and admin permission boundaries (https://developers.cloudflare.com/r2/buckets/bucket-locks/).
- Heartbeat and cumulative loss counter; unknown, stale, missing, reset, gap, conflicting or incomplete stream is not qualification. Alert even when no events arrive. Lost source events before sequence assignment or a compromised producer can evade counters; maintain independent signals.

## Offline helper
`tools/evidence_delivery.py` checks synthetic metadata batches for sequence continuity against an independent checkpoint. It never emits raw content, writes state, uploads nor acknowledges evidence. A candidate cursor is advisory only; even a contiguous batch has qualified=false. Any replay/reordering blocks review pending independent duplicate reconciliation. Heartbeat age 300 s is provisional. Positive cumulative drop count blocks until reviewed incident disposition and independent generation transition.

## Required disposable-environment qualification
1. Synthetic SSH/HTTP/runtime fixture -> source -> collector -> locked test bucket; verify redaction and identity.
2. Network outage, buffer pressure, restart at each stage, duplicate and conflicting deliveries, out-of-order batch, missing sequence, invalid epoch and heartbeat; no silent loss or cursor advance.
3. Denied credentials, failed upload, object overwrite/delete rejection, retention rule change permissions, crash between upload and checkpoint commit. Verify independent recovery and signed manifest.
4. Measure CPU/RAM/disk/latency/egress/storage and false alarms under synthetic load. Establish limits before rollout; never turn off security to satisfy cost.
5. Only after independent reviewer approval may these signals feed SEC-07. Existing workloads continue; no automatic isolation.
