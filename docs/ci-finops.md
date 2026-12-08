# CI FinOps — offline accounting (P0)

Related: #286, #159, #267, #191, #271. No changes to existing CI routing in this increment.

`node scripts/finops/report.mjs /path/to/usage.csv > /private/report.json`

Optional dated visibility snapshot: `--visibility /private/visibility.json`, with shape `{"as_of":"2026-12-01","repositories":{"example/repo":"private"}}`. Visibility is not inferred from discounts. Unknown remains unknown. Default output replaces repository/workflow names with report-local aliases and excludes usernames, user IDs, organization names and raw rows. `--include-names` is intended only for private local analysis. Even redacted reports contain sensitive business metrics: never publish without review. Input, visibility snapshot and output must stay outside the repository. No network, tokens, billing edits, uploads or new dependencies.

Amounts use signed fixed-scale BigInt (12 decimal places), exact gross/discount/net sums and a visible reconciliation delta. Invalid CSV structure and unsupported numeric precision fail closed. No aggregation of minutes with gigabyte-hours. Preserve adjustments and unmatched amounts, rather than inventing billed cost or estimating included credit from gross usage alone. Repository, workflow, daily, SKU and visibility rollups retain SKU/unit dimensions. The analyzer assumes GitHub USD exports; no conversion or automatic historical visibility inference. Aliases cannot be compared across exports without a privately maintained mapping. Cost comparisons require equivalent workloads, SKUs and time windows.

Run `node --test test/finops-usage.test.mjs`. Synthetic cases cover escaped CSV fields, exact decimals, negative adjustments, unit isolation, redaction and malformed data. No production data is part of the test suite. Real hosted CI qualification and before/after savings remain pending.

## Comparable before/after windows (P0)

`node scripts/finops/compare-cli.mjs BEFORE.csv AFTER.csv MANIFEST.json > /private/comparison.json`

Manifest v1: `{"version":1,"equivalentWorkload":true,"scope":{"repository":"example/repo","workflows":[".github/workflows/project-automation.yml",".github/workflows/bootstrap-proof.yml"]},"before":{"start":"2026-12-01","end":"2026-12-07","complete":true,"events":{"edited":{"total":100,"completed":100}}},"after":{"start":"2026-12-08","end":"2026-12-14","complete":true,"events":{"edited":{"total":100,"completed":100}}}}`.

Exact workflow names must match the export; include proof refresh, repairs and fallbacks in the cohort. Event counts include the same workload definition in both periods, and completed means verified converged work, not merely a green runner. Attest complete exports and equivalent workload outside the tool. Reject overlapping or unequal date windows, different event-category mixes, regressed completion rates, missing compute rows and unreconciled amounts. Normalize by number of events using exact integer arithmetic; disclose SKU differences. Net is reported separately; do not infer a production saving from a synthetic campaign or from credits. No names or raw rows in output. The report cannot independently prove cohort attribution or billing completeness.

The original core CI job did not explicitly execute the new FinOps tests. Both accounting and comparison suites are imported by the existing `test/ci-impact.test.mjs` gate; this avoids a separate runner or a global CI workflow change. Run the existing `npm run test:ci-impact` command, or run the two FinOps test files separately.

## Exact target evidence (P0 #286)

The comparator emits `target_evidence`: separate normalized compute-minute and gross-cost verdicts at the 80% target. The threshold uses unrounded integer cross multiplication; a displayed 80.0000% may still be below the target. For conservative comparable-cohort evidence, changed SKU sets, unconfirmed SKU quantity proportions, or an event category without verified completions on either side yield INCONCLUSIVE. Observed amounts and reductions remain visible; this does not remove any existing acceptance criterion. Credits and net charges are not target inputs. MET describes the supplied, attested comparison only, not a production-qualified result; `production_verified` is always false because the offline tool cannot validate provider evidence. Actual pilot and approved comparable billing windows remain necessary.
