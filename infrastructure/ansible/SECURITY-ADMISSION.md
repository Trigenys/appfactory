# SEC-07 — IRO security-first admission (offline pilot contract)

**Status:** pure reference implementation with synthetic tests; not wired to an IRO controller, not deployed, not a certification of any VPS. Issue #328; consult SEC-01/04 before introducing a real collector.

## Trust boundary

The existing SEC-01 audit deliberately emits `trigenys.security.observation.v1` and `not_qualified`; it must never satisfy the admission gate even if its local services look healthy. A compromised host can forge this audit. A separate trusted control-plane reviewer/collector must authenticate, verify integrity and freshness, bind the reviewed baseline to the current canonical Project Registry host and configuration generation, and provide the report. The new pure function does not implement signatures, replay protection, authentication, collection, qualification or trusted storage. A fabricated report can satisfy the pure function, so never expose it as an authorization endpoint or pass arbitrary workload/host JSON directly.

Use the control-plane clock, independently verified host ID and current generation; invalidate generation whenever baseline-affecting topology, privileges, policies, or controls change. Assessment and telemetry must report each enumerated control as explicit `pass`; missing, unknown, disabled, malformed, future-dated or stale data denies new admission. The provisional pilot deadlines are 24 hours for baseline and five minutes for telemetry; they are fixed in the reference gate and must be ratified against measurements before production.

## Contract

- Input schema `trigenys.security.admission.v1` includes `host_id`, `generation`, `baseline`, `telemetry`. Sections contain `observed_at_unix` (trusted, non-negative UTC epoch seconds), `checks` (exact control set). No sensitive raw logs, addresses or credentials.
- Baseline checks: access, network/firewall, Docker, runners/workloads, patch and integrity, runtime detector qualification, off-host evidence qualification, exercised incident recovery. See module constants for stable names.
- Telemetry checks: clock sync, runtime detector, off-host collector, export integrity, no unresolved evidence loss, no open critical incident. The collector/reviewer—not the audited host—must derive these from authenticated, current source data.
- Output: `(eligible: bool, reason: str)`; never a compliance verdict. `admit_new_workload` first calls security admission and then existing resource admission; abundant resources/financial savings cannot override security failure. Both gates must succeed.

## Operational boundary

This gate is used for new workload placement only. It neither stops nor restarts existing workloads, opens firewall ports, disables detectors, changes retention, suppresses alerts, nor performs automatic quarantine. Existing service anomalies require independent alerting and a reviewed incident procedure. Before wiring, qualify identity and evidence freshness, forged/replayed reports, revocation on generation changes, end-to-end stale telemetry, recovery without unsafe bypass, and resource/latency overhead. Record reasons in restricted operator telemetry; never send evidence to public CI.

RAIDER: reuse existing `resource_admission.admit` and Project Registry instead of replacing the resource admission engine. No new dependencies.
