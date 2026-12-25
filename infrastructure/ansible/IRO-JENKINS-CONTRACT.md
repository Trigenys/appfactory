# Jenkins integration — proposed shadow contract

Reuse Jenkins throttle-concurrents (upstream README.adoc) for static executor ceilings, not byte reservations. Flyweight tasks are excluded by that plugin; nested builds can deadlock. Controller runs no builds. No plugin installation or live dispatch authorized.

## Lifecycle
Stable request identity binds controller, job, queue item, attempt and immutable revision. Authenticate controller and agent separately. Proposed states: queued, reserved, dispatched, running, terminal-confirmed, released; unknown dispatch or agent loss remains reserved pending reconciliation. Duplicate events are idempotent; conflicting identities fail closed. No expiry releases a running job. Confirm termination using trusted agent/process evidence, not webhook alone.

## Capacity authority
One durable writer must atomically validate fresh trusted node observation, policy revision, budget and outstanding reservations. Do not subtract running allocations twice from MemAvailable: define a conservative accounting envelope and distinguish pending from running. Reject stale or unknown evidence. No automatic purchase, migration or production mutation. SQLite authority is single-host, not HA; fail closed on loss. Require backup/restore and fencing before failover.

## Qualification
Shadow simulation uses an isolated in-memory ledger, never the live ledger. Compare recommendations to actual queue/build history. Test concurrent submissions, restart, duplicate callbacks, cancellation, lost agent, uncertain dispatch and stale observations. Jenkins credentials stay outside Git. Only after explicit review may a dedicated agent pilot be enabled.
