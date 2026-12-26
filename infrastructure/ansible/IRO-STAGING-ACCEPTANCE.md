# IRO disposable staging qualification

## Purpose and scope

This is a **local synthetic staging harness**, not a Jenkins or VPS deployment
and not a release gate for paid/external execution. It uses Python, temporary
SQLite files and explicitly fake credentials. Do not run it against an
operational database or introduce production secrets.

RAIDER: reuse the existing qualification modules and SQLite backup API;
avoid recreating the planner, budget ledger, HMAC replay and audit logic.
The upstream [Jenkins Unit Test Harness](https://github.com/jenkinsci/jenkins-test-harness)
provides Maven-phase testing for Jenkins core and plugins; a future Jenkins
adapter can reuse it. Do not add Jenkins or Java to this purely local fixture.

## Reproduce locally

From the repository's infrastructure/ansible/tools directory:

```sh
python3 -m unittest test_resource_iro_staging -v
python3 -m unittest discover -s . -p 'test_resource_*.py' -v
```

No listener, network access, provider API, package installation, or service
restart is required for the staging fixture.

## Acceptance evidence

- Aged queue order stays deterministic and recommendations preserve budget and
  capacity constraints. Versioned API comparison produces the same selected
  placement and accounting, while an authorization flag or expired quote
  cannot produce dispatch permission.
- Scoped workload history provides the learned memory estimate through the
  unified recommendation pipeline; the source history is not changed by planning.
  Minimum sample count is deliberately reduced to one for the deterministic
  fixture, not presented as a production confidence threshold.
- An independently correlated Jenkins request ID binds the same synthetic
  attempt through reservation and claim verification.
- A lost agent and missing terminal evidence retain memory and budget.
  Conflicting/tampered claims and misbound process evidence fail closed.
- Restarted SQLite ledgers retain uncertainty and reject a second allocation
  whose memory or budget would overcommit the envelope.
- A valid reconciliation returns a settlement **candidate**, with all release,
  settlement and execution authorization flags false; the joint ledger remains
  unchanged. The harness deliberately invokes settlement separately with an
  explicit **fixture-only** adjudication to test accounting; this is not an
  authorization bridge to the real ledger.
- Actual cost overruns remain visible and continue blocking allocations.
  Frozen snapshot recovery preserves the audited digest and accounting.
- Queue retirement is explicit and its JSON-rehydrated replay is idempotent.

All failures in the fixture are qualification failures, not signals to retry a
real action. The tests check logical reservation/settlement/event rows;
the independent Jenkins replay DB and learning DB are separate stores and
their cross-store recovery is not qualified by the reservation snapshot.

## Gates still open before any operational staging or pilot

- Reviewed deployment target, network/security topology, resource limits,
  database ownership, identity and credential rotation, least-privilege
  execution boundaries and isolated noncritical workers.
- Real authenticated observations and independently verified process and cost
  evidence. HMAC authenticity alone does not prove actual execution termination
  or provider settlement.
- Operational backup of **all** authoritative stores, independently retained
  digests, restore drills, disaster recovery objectives, and fencing against
  duplicate writers. A local snapshot copy is not a crash-recovery or HA claim.
- Enforced monotonic correlation, bounded durable queue/replay retention,
  rollback/abort controls, service-level measurements on the actual pilot,
  and explicit owner approval. No external action is authorized here.
