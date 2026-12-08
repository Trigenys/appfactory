# CI FinOps — offline accounting (P0)

Related: #286, #159, #267, #191, #271. No changes to existing CI routing in this increment.

`node scripts/finops/report.mjs /path/to/usage.csv > /private/report.json`

Optional dated visibility snapshot: `--visibility /private/visibility.json`, with shape `{"as_of":"2026-12-01","repositories":{"example/repo":"private"}}`. Visibility is not inferred from discounts. Unknown remains unknown. Default output replaces repository/workflow names with report-local aliases and excludes usernames, user IDs, organization names and raw rows. `--include-names` is intended only for private local analysis. Even redacted reports contain sensitive business metrics: never publish without review. Input, visibility snapshot and output must stay outside the repository. No network, tokens, billing edits, uploads or new dependencies.

Amounts use signed fixed-scale BigInt (12 decimal places), exact gross/discount/net sums and a visible reconciliation delta. Invalid CSV structure and unsupported numeric precision fail closed. No aggregation of minutes with gigabyte-hours. Preserve adjustments and unmatched amounts, rather than inventing billed cost or estimating included credit from gross usage alone. Repository, workflow, daily, SKU and visibility rollups retain SKU/unit dimensions. The analyzer assumes GitHub USD exports; no conversion or automatic historical visibility inference. Aliases cannot be compared across exports without a privately maintained mapping. Cost comparisons require equivalent workloads, SKUs and time windows.

Run `node --test test/finops-usage.test.mjs`. Synthetic cases cover escaped CSV fields, exact decimals, negative adjustments, unit isolation, redaction and malformed data. No production data is part of the test suite. Real hosted CI qualification and before/after savings remain pending.
