# IRO — integrated recommendation pipeline (R29)

Status: shadow-only, local library API. No live service, execution, settlement, purchasing or host changes.

`resource_pipeline.recommend_from_history(db, tenant, queue, bindings, policies, *, now_ns, max_age_ns, cost_options, budget_caps, window=50, minimum=10, quantile=.95, allow_declared_only=False)`

1. Validate a single caller-owned, bounded queue snapshot and preserve its aged priority order.
2. Require one independently supplied tenant/workload/profile binding for every active job; reject extra/missing or cross-tenant bindings and queued prediction injection.
3. Read workload peaks and node observations in one SQLite history snapshot; use the declared memory floor plus the current rolling model. Cold/stale history blocks unless explicit declared-only fallback; censored history always blocks.
4. Validate node costs and budget caps, including inputs for blocked jobs; blocked jobs have no eligible nodes. Reuse the isolated joint ledger to check memory and budget together, with only one reservation per job.
5. Return placement, deferred reasons, capped cost totals per budget, queue ranks and private learning/evidence lineage. Neither a recommendation nor an evidence fingerprint is authorization. Queue/history remain unchanged.

Compatibility: the existing memory-only `plan_from_history` and queue `recommend` use shared preparation functions. The R28 JSON boundary still exposes the original joint shadow planner, not this private history-backed function. Host and workload observations, bindings, cost data and clock require source authentication before live use; caller-managed queue serialization is not a multi-writer durable queue. Cross-tenant authorization, global retention/quotas, calibrated error limits, real reservation visibility, API transport and executor reconciliation remain separate acceptance gates.

RAIDER: reuse existing planner/evidence/queue/learning modules; [Kueue](https://github.com/kubernetes-sigs/kueue) admission/fairness patterns are useful for later comparison, not a reason to provision Kubernetes. No new dependency or provider is required. Tests cover deterministic replay, predicted floor, budget fallback denial, cold/censored observations, incorrect scopes and malicious predicted input.
