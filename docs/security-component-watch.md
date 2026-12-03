# Declared-component vulnerability watch

Status: opt-in, dependency-free. Complements the [source scan](security-source-scanning.md) (secrets and Node lockfiles via OSV-Scanner) and the [container scan](security-runtime-scanning.md) (Trivy on image archives). It covers what neither can see: components a product **declares** because no lockfile or image lists them — native libraries bundled in a desktop build (SQLite), language runtimes, CI host packages, SHA-pinned GitHub Actions. It does not replace a scanner, prove absence of vulnerabilities or authorize a release.

## Contract
- **Inventory** (`schemaVersion: 1`, product-owned): `scope` and `components[]` with `id` (lowercase, unique), `name`, `version`, `source` (where the version comes from), optional `kind` (`native`, `runtime`, `os-package`, `action`, …), and at least one coordinate: `purl`, `cpe` (CPE 2.3 with version) or `osv` (`ecosystem`, `name`, optional `version`). Actions carry `pin` (full commit SHA) and their release version. A component no advisory database indexes (an internal reusable workflow) declares `noAdvisorySource` with a justification instead: reported as `DECLARED_NONE`, never as checked.
- **Triage** (`schemaVersion: 1`, product-owned, private repository): `decisions[]` keyed by `component` + `advisory` (an alias such as the CVE id also matches). `status`: `NOT_AFFECTED` or `FIXED` (need `evidenceReference`), `ACCEPTED` or `UNDER_INVESTIGATION`; every decision has `owner`, `reviewedOn`, `justification` and, except `FIXED`, `expiresOn`.
- **Report**: `status` `CLEAR` | `ACTION_REQUIRED` | `INCOMPLETE`, coverage per component (`OSV`, `NVD`, `DECLARED_NONE`, `NOT_COVERED`, `ERROR`), untriaged or expired blocking advisories, stale decisions, and `findings[]` in the [release gate](security-assurance.md) shape (`id`, `severity`, `status` `OPEN`/`RESOLVED`/`ACCEPTED`, `retestReference` or `owner`/`reason`/`expiresOn`).

## Policy
- Fail closed: a transport error, a component with no queried source, or an SHA-pinned `uses:` missing from the inventory makes the run `INCOMPLETE`, never `CLEAR`.
- Unknown severity is treated as `HIGH`. `CRITICAL`/`HIGH` advisories need a decision; an expired decision is action required again. An unexpired `ACCEPTED` decision clears the watch but the release gate still blocks `CRITICAL`/`HIGH` that are not `RESOLVED`.
- Sources: OSV batch API for purl types and ecosystems it indexes (npm, PyPI, Debian, GitHub Actions, …); NVD CVE API 2.0 only with `--nvd`, for CPE-only components. NVD `virtualMatchString` also returns CVEs where the product is only a platform, so a CVE is kept only when a `vulnerable` match for the same vendor:product covers the version.
- No credentials required. `NVD_API_KEY` (optional, raises the NVD rate limit) is read from the environment and never printed. Stdout carries aggregate counts only; identifiers stay in the report file (mode 0600). Keep product reports in the product's private space.
- `sbom` writes a deterministic CycloneDX 1.5 document (no timestamp, content-derived serial) and is a no-op when unchanged.

## Usage
```sh
node security-assurance/component-watch.mjs sbom security/components.json security/components.cdx.json
node security-assurance/component-watch.mjs check security/components.json security/cve-triage.json /tmp/watch.json --nvd --workflows=.github/workflows
```
Exit codes: `0` clear, `2` action required or incomplete, `1` invalid input or usage. Run on a schedule or before a release from a reviewed immutable AppFactory commit; tests: `npm run test:component-watch` (no network).

## Limits
Results are only as good as the declared versions and the advisory databases: vendor patches backported without a version change (distribution packages), unpublished CVEs and native code not in NVD are not detected. Pagination beyond one NVD page is refused rather than truncated. No scheduled workflow is shipped; a reusable workflow is a follow-up once a product canary has run.
