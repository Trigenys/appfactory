# IRO — upstream qualification and adoption decisions

Status: **proposed, shadow-only**, 2026-12-26. Companion qualification notes for [AppFactory PR #325](https://github.com/Trigenys/appfactory/pull/325), not a new delivery baseline, procurement request, or deployment approval. Existing Jenkins, FinOps and resource-admission contracts remain authoritative within their scope. No dependency installation, remote endpoint, live dispatch or production host change is authorized.

## Ownership and RAIDER

AppFactory owns the reusable infrastructure admission contract and provider integrations; [Project Registry](https://github.com/EagleFox31/project-registry) owns project/capability and host identities. FinOps keeps accounting evidence and budget provenance. Jenkins remains the CI executor, not the memory/budget authority. An upstream workflow engine could own orchestration only, not automatically supersede these boundaries.

Reviewed the canonical [RAIDER standard at registry revision 884779a](https://github.com/EagleFox31/project-registry/blob/884779a86d2770845157405a0d239efc051a7b49/RAIDER.md), its [failure memory](https://github.com/EagleFox31/project-registry/blob/884779a86d2770845157405a0d239efc051a7b49/docs/engineering/lessons-learned.md), AppFactory engineering governance and the [TEOS APL pinned reference](https://github.com/Trigenys/trigenys-engineering-os/blob/56d6ec647c0c2cdd061483d0aad0b5a9f6d1214d/skills/project-management/references/adaptive-project-lifecycle.md). Apply:

- Reusable / Agnostic: injected host, policy, budget and executor identities, no consumer-specific forks or hard-coded environments.
- Idempotent / Durable: one atomic reservation authority, replay with stable identities, compare/reconcile-before-retry, fail closed for untrusted or incomplete evidence, preserve existing contracts.
- Engineering-grade: measured benefit, explicit provider adapters, least privilege, deterministic baseline, bounded dependency cost, scoped CI, regression tests and failure memory.
- Retroactive: existing Docker/Caddy/Jenkins ownership is preserved. Audit and brownfield verification precede any separately authorized changes.
- Reuse-first: search and select Adopt / Adapt / Learn / Build. A verified repository or dependency version is not equivalent to a qualified artifact or runtime.

Registry-backed credentials and host inventory stay outside these notes. No new registry, duplicate cost source or shared workflow service is created here.

## Candidate decision register

### River — Adapt experimentally; retain rolling-quantile admission baseline

[Repository](https://github.com/online-ml/river), [releases](https://github.com/online-ml/river/releases). River 0.27.0 is a verified upstream release and already the explicit experimental benchmark dependency in AppFactory. BSD-3-Clause is the declared upstream license; exact distribution/transitive licensing, hashes and vulnerabilities must still be checked. The current challenger compares a quantile regression model with rolling peaks on synthetic workloads; it is not used for admission. No production model is qualified.

**Proof of done:** chronological predict-before-learn comparisons by workload, cold starts, drift, spikes, failed/censored jobs, holdout and repeated seeds; report peak-underprediction frequency and magnitude, conservative overestimation, MAE, latency and peak RSS. Reject invalid predictions and enforce declared memory floor; missing model/dependency falls back without changing safety limits. Adopt only if safety is no worse than the baseline and a predeclared, measured benefit justifies cost on the target envelope. Thresholds and data availability must be agreed before evaluation, not selected after results. Keep baseline if benefit is absent or inconclusive.

### OR-Tools CP-SAT — Adapt experimentally; deterministic greedy fallback

[Repository](https://github.com/google/or-tools), [bounded solving sample](https://github.com/google/or-tools/blob/stable/ortools/sat/samples/solve_with_time_limit_sample_sat.py), Apache-2.0. Existing experimental placement implementation uses integer capacities, two-second solve limit and one search worker, independently verifies returned placements, and compares score to greedy. The solve limit is not a whole-process deadline or memory ceiling. Exact release/artifact pin is pending; no version claim is made here.

**Proof of done:** dependency lock with hashes after compatibility review; exercise the optional solver rather than accepting skipped tests; small exhaustive oracle, seeded large/fragmented fixtures, infeasible/timeout/invalid output and missing dependency. Verify constraints and objective independently; always retain at least the feasible greedy result, with explicit fallback status. Measure full process wall time and peak RSS under configurable work-size and external memory/time caps; record solver status and objective bounds where applicable. FinOps budget constraints must be rechecked by the authoritative ledger, not delegated to a solver. No production adoption until measured gains and bounded overhead pass pre-agreed thresholds.

### Jenkins — Adopt existing mechanisms conditionally; do not replace admission

[Throttle Concurrent Builds](https://github.com/jenkinsci/throttle-concurrent-builds-plugin) (MIT) supplies static executor concurrency limits. Its documentation excludes flyweight tasks and warns about build-chain deadlocks and a possible ignored throttle after controller restart. [Lockable Resources](https://github.com/jenkinsci/lockable-resources-plugin) can coordinate finite named resources; named locks are not dynamic bytes, verified final cost or remote execution evidence. Plugin versions and compatibility with the actual controller/JDK and dependency graph remain unverified; do not install either from this document.

**Proof of done:** inspect existing enabled plugin versions/configuration read-only, review Jenkins advisories and dependency compatibility, test a disposable matching controller/agent with no credentials or real job effects. Cover nested/flyweight work, controller restart, agent loss, duplicate/out-of-order callbacks, cancellation and lost acknowledgment. Controller executes no builds. Verify resource caps under stress, trusted terminal reconciliation and rollback/second apply. Prefer existing facilities over creating a competing queue. An apparently completed Jenkins job does not establish termination of all remote work by itself.

### DBOS Transact — Learn now; conditional Adapt POC only

[Python repository](https://github.com/dbos-inc/dbos-transact-py), [MIT license](https://github.com/dbos-inc/dbos-transact-py/blob/main/LICENSE), [dependency manifest](https://github.com/dbos-inc/dbos-transact-py/blob/main/pyproject.toml), [Python programming guide](https://github.com/dbos-inc/dbos-docs/blob/main/docs/python/programming-guide.md), [recovery architecture](https://docs.dbos.dev/architecture). DB-backed workflow checkpoints, queues and recovery could remove generic orchestration maintenance. The guide offers SQLite for examples and recommends PostgreSQL for production; the manifest includes SQLAlchemy and psycopg. No measured deployment footprint or qualified immutable release pin yet. Recovery retries interrupted steps; external effects must be idempotent or reconciled. Do not promise exactly-once remote effects.

**Decision:** keep the small local SQLite shadow invariant ledger now. Build only the application-specific joint memory/budget invariant and state/evidence reconciliation that external schedulers do not supply. Defer DBOS adoption until the baseline is tested and orchestration need is demonstrated; avoid a second source of authoritative state or unnecessary database/service. [DBOS ownership checks](https://docs.dbos.dev/explanations/concurrent-executions) are useful patterns, not fencing for arbitrary external side effects. No dependency activation in this change.

**Proof of done:** isolated no-network disposable workflow harness with pinned artifact and lock; compare the local baseline with crash before/after checkpoint, duplicate delivery, stale owner, restart and corrupt/incomplete observations. Demonstrate conservative retention on ambiguous dispatch; no double admission, duplicate debit or release without trusted terminal/cost evidence. Test deterministic replay, schema migration/rollback, backup/restore and fencing against stale writers before any distributed failover. Measure idle/active RSS, DB growth, CPU, latency, downtime and burden versus baseline. If authority split or external effect reconciliation cannot be made safe, do not adopt.

### FOCUS — Adapt a reference mapping; reuse existing FinOps first

[FOCUS specification repository](https://github.com/FinOps-Open-Cost-and-Usage-Spec/FOCUS_Spec) and [release history](https://github.com/FinOps-Open-Cost-and-Usage-Spec/FOCUS_Spec/releases). The published v1.4 release is a verified reference candidate; not a claim that it is the newest release, and no conformance is claimed for IRO. Review license/errata for the exact chosen edition and record a normative mapping before claiming compatibility. FOCUS is a cost/usage data standard, not a decision, pricing or reservation authority.

**Proof of done:** preserve existing scripts/finops usage and comparison accounting, normalized exact amounts, original currency, source identity and provenance, separate paid/committed/allocated/marginal kinds, explicit unknowns, period boundaries and deduplicated source records. Add source-to-schema mapping with unsupported fields documented. Reconcile spend and commitments before creating a budget envelope; verify denomination/minor-unit conversion without rounding silently, currency/time mismatch, stale/incomplete snapshots, duplicate/conflicting records, corrections, overrun and provider invoice disagreement. Keep private source records outside Git and avoid treating a provider's billing data as real-time execution permission. A Flux expense-review interface is not established as a complete ledger export.

### Other candidates — Learn, defer

- [Huey](https://github.com/coleifer/huey) is a lightweight queue supporting SQLite without a separate broker; evaluate only if a noncritical periodic task queue is actually needed. It does not replace the atomic authority or evidence reconciliation.
- [OpenCost](https://github.com/opencost/opencost) models Kubernetes and cloud allocation. Learn cost-allocation concepts; standalone Docker/OVH/HostBrr does not justify a Kubernetes service merely to collect cost data.
- [Prometheus node_exporter](https://github.com/prometheus/node_exporter) exposes Linux pressure and host metrics; adapt an existing authorized collector if present, rather than add parallel scraping. Current read-only local collector remains baseline.
- Internal [SchoolOS BIRDS proposed ADR](https://github.com/EagleFox31/CamerSchool/blob/main/docs/architecture/ADR_BIRDS_PROPOSED.md), identified by canonical RAIDER, offers patterns for atomic all-or-none reservation, bounded queues, conservative ambiguity resolution and fairness. **Learn** only; transaction-domain guarantees and synthetic results do not establish IRO suitability. Registry requires generic contracts, actual security/panne/load qualification and another consumer before transverse adoption. Do not copy the SchoolOS harness or introduce an extra scheduler on that basis.

## Independent work packages (proposed, not a second roadmap)

Reconcile with existing PR/backlog before adding issues or assigning owners. Parallel tracks are disjoint except where explicitly dependent:

1. **Authority / safety:** joint reservation and persistent lifecycle, cancellation before dispatch, ambiguous dispatch/restart, transactional settlement and repeatability. Then authenticated evidence, reconciliation, backup/restore and fencing. Owner of reservation/lifecycle paths must coordinate all changes.
2. **FinOps:** existing data contract, mapping and amount/freshness/provenance tests can proceed independently. Binding budget evidence to the atomic authority depends on the reviewed authority interface; the shadow planner must not mistake separated read-only checks for atomic authorization.
3. **Prediction / placement:** workload telemetry fixtures and rolling/greedy vs River/CP-SAT benchmarks can proceed independently of authority and FinOps changes, using synthetic or approved sanitized records. No safety policy adjustment from synthetic optimization alone.
4. **Executor:** Jenkins adapter contract/fixtures and read-only configuration review can proceed independently. Actual execution, a live pilot or plugin installation waits for the authority, authenticated evidence and independent acceptance.
5. **Orchestration reconsideration:** DBOS POC only if work package 1 exposes an evidenced generic orchestration gap, after independent owner approval of cost/resource caps. Stop if the local baseline satisfies the approved contract.

## Common admission gates

- **Security and supply chain:** immutable artifact pins and provenance; direct and transitive licenses, SBOM and applicable vulnerability/advisory review; exceptions need an explicit owner and expiry. Least privilege, secret-free fixtures, trusted origin, no live credentials in experimental CI. Review existing failures before repeating risky experiments; record significant new near misses and prevention.
- **Resource/cost:** measured target CPU/memory/disk/PSI headroom, separate per-node budgets and workload protections; cap whole subprocess time, memory and input sizes. Compare against baseline with repeatable harness, fixture provenance and exact revision. Report runner time and known incremental cost; unknown is unknown, never zero. No new paid resource, runner or provider action without separate human approval. Experimental job frequency and cost must be approved; do not multiply unrelated CI workloads.
- **Safety:** fail closed on stale, unauthorized, incomplete or conflicting evidence; no predictive/solver/plugin bypass, no memory double counting, no automatic migration or purchase. Only validated terminal evidence plus reconciled final cost can release the held authority after dispatch. Never use wall-clock expiry alone as a substitute for termination proof.
- **Release:** versioned interfaces, tests and regression evidence on exact revision; brownfield adoption and rollback tested; independent review and explicit owner acceptance. A green check, synthetic benchmark, repository link or merged PR is not production qualification.
- **Decision:** record PASS/FAIL/INCONCLUSIVE for each hypothesis with links, measured cost/footprint and remaining uncertainty; if cap reached without evidence, defer rather than silently expand scope. Adoption remains pending until required gates pass.

## Present evidence and limitations

PR #325 is a draft, with read-only/shadow components. At inspected revision 5226147c6a4e151346688c5ad2fb2f9f4a8c710d, [CI](https://github.com/Trigenys/appfactory/actions/runs/51879254778) and [Ansible adoption](https://github.com/Trigenys/appfactory/actions/runs/51879254813) passed. Subsequent revision c157e6cc also passed [CI](https://github.com/Trigenys/appfactory/actions/runs/51879938030) and [Ansible adoption](https://github.com/Trigenys/appfactory/actions/runs/51879938031). These checks apply only to their corresponding revisions. Later joint shadow integration and restore audit changes are pending exact-revision CI evidence; reconcile the current PR before reporting implementation status. Upstream repository/docs and existing AppFactory contracts were inspected, not installed or benchmarked by this study. No real target resource footprint, cost, security review, license lock, acceptance or live execution is evidenced here. No production authorization follows from this document.
