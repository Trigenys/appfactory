# IRO — Unified Cost Ledger proposal v0.1

Status: proposed, shadow-only. No purchasing or provider mutation authority.

Reuse scripts/finops/usage.mjs and compare.mjs unchanged. Their USD Actions reports are offline accounting evidence, not live quotas or price quotes. Preserve gross, discount, net, reconciliation delta, SKU and unit. Report-local aliases must never be treated as stable workload IDs.

## Normalized evidence
Each record carries schema version, stable source record ID, provider, resource ID, optional workload ID, currency (ISO 4217), exact decimal amount as string, cost kind (actual, committed, allocated, marginal-estimate), period start/end, observed timestamp, provenance reference and verification status. Keep source records private. Unknown allocation is explicit, never zero. FOCUS-inspired, not claimed compliant until mapped to a pinned release.

Separate actual payments, amortized fixed costs and incremental estimates; never sum these as one spend measure. Use explicit dated FX evidence for cross-currency comparison; retain original amounts. Corrections retain provenance and supersede prior records. Deduplicate by source and stable ID. Budget reservations require atomic durable accounting before any paid action.

## Decision contract
Inputs: per-node capacity and freshness, predicted workload resource bounds, cost evidence and budget policy. Output: eligible candidates, rejected constraints, predicted marginal cost, uncertainty and evidence IDs. Missing or stale cost evidence blocks paid recommendations; it must not prevent safe already-authorized zero-incremental-charge workloads where that fact is independently established. Production safety takes precedence over cost. No automatic purchases, migrations or changes to critical workloads.

## Qualification
Compare River to rolling quantile baseline using chronological holdout and peak underprediction. Compare OR-Tools CP-SAT to greedy feasible placement; enforce time and memory limits and validate solver output independently. No production dependency adoption before pinned versions, license review, vulnerability checks and measured resource envelope. Shadow mode only until reservations, concurrency, rollback and live acceptance are qualified.

Upstream candidates: https://github.com/online-ml/river (BSD-3-Clause), https://github.com/google/or-tools (Apache-2.0), https://github.com/FinOps-Open-Cost-and-Usage-Spec/FOCUS_Spec (license review pending). Flux is a possible expense source; its available connector exposes uncategorized expense review, not a complete ledger export. Do not infer complete spend from it.

### Correction lineage (shadow)
`reconcile()` in `scripts/finops/ledger.mjs` resolves immutable source-local correction chains before aggregation. Each correction has a new record ID and `supersedes` the prior record ID; provider, resource, workload, currency, kind and period are invariant. Missing parents, forks, non-increasing observation times and downgrades from verified to unverified fail closed. The output retains superseded records for audit. Use only the active records for scoped summaries, never as an authoritative budget snapshot; no source signature or payment authorization is implied.

### Shadow budget envelope (v1)
`compileEnvelope(snapshot, records, nowMs, minorUnitDigits)` in `scripts/finops/envelope.mjs` converts reconciled decimal evidence into the integer `costs` and `budget_caps` input of joint shadow simulation. The configured precision must be fixed for a budget scope and period; unrepresentable or negative minor amounts fail closed. The cap is the limit less paid, unpaid commitments and existing pending reservations, so only new isolated simulated work is charged against it. Each workload has one active marginal estimate bound to one node, and each evidence item carries a deterministic fingerprint and freshness bound. Scope, currency, period and precision define the envelope identity. Missing, stale, unverified and incompatible estimates are not zero-cost evidence. Retain the source records and snapshot privately for provenance; hashes are correlation identifiers, not signatures. Do not reuse an envelope as a live balance or replay simulation reservations into a live ledger. Authenticated provider evidence is still open. The v1 single-node API remains supported.

### Multi-node estimates (shadow v2)
`compileAlternatives` produces `cost_options` (one active estimate per workload/node) for `simulate_alternatives`. Both reuse the v1 normalized evidence and joint reservation ledger. Rank candidates by increasing minor-unit cost within the same budget scope (no implicit FX), then node ID; attempt in priority order and fall back only to independently evidenced, eligible nodes. Each accepted job holds RAM and cost exactly once; missing/stale options and denials are explicit. This deterministic greedy heuristic is not a global minimum-cost solver. No dispatch or live balance authority is implied.
