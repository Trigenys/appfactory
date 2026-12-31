# Runtime scanner assurance — phase 3 of #199

Pinned official Linux x64 release assets, 2026-12-01: [Trivy v0.77.0](https://github.com/aquasecurity/trivy/releases/tag/v0.77.0), [ZAP v2.17.1](https://github.com/zaproxy/zaproxy/releases/tag/v2.17.1). SHA-256 asset metadata in runtime-lock.json; verified downloads before extraction. No paid tools. Separate opt-in capability, no product deployment or new VPS workload.

Trivy: scan local Docker image archive (max 2 GiB) using --input, no execution or registry target lookup. Explicit approval required for advisory DB retrieval; offline dependency resolution is requested, not a network isolation guarantee. Scope OS/library vulnerabilities only, all severities; no secret or IaC scan. Fresh temp config/cache, no consumer ignore policy, private raw report removed. Summary checks image ID, package coverage, exit consistency, archive SHA-256 before/after. DB freshness/provenance, archive-to-release binding and actual deployed image digest remain gates. Do not use archive hash alone as trusted provenance. Local command: node security-assurance/scan-container.mjs /private/bin/trivy /private/image.tar /private/summary.json true. Incomplete/finding-bearing scan returns 2; failed execution 1; no release eligibility inferred.

ZAP: passive scan helper only, NOT an active penetration test or crawler. Requires actual loopback-only Linux network namespace (only lo interface), explicit approval, local HTTP port and bounded path list, no redirects; checks observed requests, enabled passive rules, drained queue and alert count. API key ephemeral; raw alerts never logged. ZAP and app run as unprivileged user; namespace created on ephemeral hosted runner for synthetic canary only. No production URL, credentials, spider, active scan, auth scenario or product-specific DAST yet. A real application needs a reviewed isolated startup and route fixture with independent authorization. A clean passive result covers only requested traffic, not ASVS.

Canary creates scratch image with synthetic installed npm package metadata, no downloaded/executed app dependency, and a local synthetic HTML fixture missing security headers. CI tests aggregate parsing, coverage and real scanners. Existing source workflow unchanged. No automatic product caller or release gate; use existing issue #199 to track trusted policy and evidence provenance, scanner coverage, SBOM schema and future adoption. No claim of real product security from synthetic tests.

### Canary failure learning (2026-12-01)
Initial ZAP canary reached the daemon but timed out awaiting exact passive coverage (run 46693027546). The manual accessUrl API initiator did not establish the expected coverage; the exact internal cause was not demonstrated by the original aggregate logs. Use explicit local GETs through the proxy, verify actual fixture responses and exact request history, retain the drained-queue and enabled-scanner checks, and emit only numeric diagnostic counts on failure. Do not weaken the release gate or infer that a running daemon is sufficient.

## 2026-12-01 — ZAP history cardinality is not HTTP request cardinality
Second canary run 46693800290 observed 2 history entries for 1 expected request, pending=0 and 62 enabled rules. ZAP v2.17.1 HistoryReference defines TYPE_PROXIED=1 and TYPE_TEMPORARY=0; CoreAPI numberOfMessages counts history records without filtering those types. This is a supported hypothesis for the excess, not confirmed record types from the failed run. Validate exact approved successful proxied paths, permit only matching temporary rows, reject unknown types/extra proxied rows/duplicates, and report type counts if coverage fails. Fixture independently counts server requests. Keep queue drain and all release blocks. Retest before merging.

## ZAP third canary — separate internal records from HTTP evidence
Run 46698011435 confirmed historyTypes 0:1, 1:1, pending=0, enabled=62. The strict validator rejected a record before counting it, but prior logging did not identify the predicate. Temporary history records are not HTTP coverage evidence and need not contain a complete HTTP response. Validate only the actual proxied rows for exact approved path and successful HTTP response; keep unique IDs, reject unexpected types, require exact independent fixture request count and drained queue. Add reason codes for each rejection, without logging raw request/response content. The specific malformed field in the third run remains unconfirmed; require real canary success.

## Build gate for product images

`.github/actions/container-gate` runs the same pinned Trivy inside the job that built the image, so nothing is uploaded and the scanned image is the built one. It does not use `aquasecurity/trivy-action`: the release archive is checksum-verified from runtime-lock.json, which matters after the March 2026 compromise of Trivy release tags ([GHSA-69fq-xp46-6x23](https://github.com/advisories/GHSA-69fq-xp46-6x23)).

```yaml
- uses: Trigenys/appfactory/.github/actions/container-gate@<reviewed commit sha>
  with:
    image: product:${{ github.sha }}
```

Blocking: CRITICAL vulnerabilities that have a published fix (exit 10) and end-of-life base systems (exit 11). HIGH findings that have a fix are listed in the log and do not block; a product can raise the bar with `severity: CRITICAL,HIGH`. Unfixed vulnerabilities do not block.

Exceptions go through `ignore_file`, a `.trivyignore.yaml` reviewed in the product repository. The gate refuses an entry that lacks a scope (`paths` or `purls`), a `statement`, or an `expired_at` at most 90 days ahead; after that date Trivy blocks again. See `example.trivyignore.yaml` next to the action: the official `postgres:16-alpine` image is refused because of its `gosu` binary, not because of PostgreSQL.

The vulnerability database is downloaded at run time, so the same image can pass today and fail tomorrow. Scope: OS and library packages only; no secret, configuration or IaC scan. Trivy is bumped by changing runtime-lock.json after reading its advisories.
