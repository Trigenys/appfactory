# AppFactory Security Assurance — foundation V1

Status: dependency-free evidence register and release eligibility validator, opt-in. No scanner, pentest, deployment, external audit or certification is performed by this module. It checks coverage, metadata, evidence presence, review freshness and unresolved high/critical findings; evidence authenticity and actual security require qualified review.

## Ownership / reuse
AppFactory owns this implementation; TEOS devsecops-engineering owns engineering guidance. Reuse the existing RAIDER impact-aware CI and artifact-provenance-sbom practices. Do not duplicate scanners, create a second platform or silently retrofit every repo. SchoolOS is the first brownfield consumer. ASVS applies to web applications and relied-on controls; select standards relevant to other product types, do not claim ASVS certifies Android/desktop binaries.

Catalog: official ASVS 5.0.0 version tag, https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.flat.json, Git blob f7ae2926598c4648ff7614a6968e4c8fd89524bd; only IDs, levels and chapter IDs copied (345 total, 70 L1, 183 L2, 92 L3). Refer to official text for assessment. Upstream attribution: OWASP ASVS project, CC BY-SA 4.0; no endorsement implied. Catalog refresh requires explicit version migration, coverage checks and reassessment; never rewrite previous evidence automatically.

## Local usage
From a trusted AppFactory checkout at reviewed immutable commit:
```sh
node --test test/security-assurance.test.mjs
node security-assurance/cli.mjs init /path/to/new-register.json 2 "Web/API scope"
node security-assurance/cli.mjs report /path/to/register.json
node security-assurance/cli.mjs gate /path/to/register.json /path/to/findings.json CANDIDATE_SHA
```
Init refuses overwrite. Reports return 0 for structurally valid incomplete registers; gate returns 2 for ineligible and 1 for malformed/missing data. No network, dependencies or credentials needed. Use full immutable release candidate SHA; avoid self-referential evidence commits by storing review evidence in a separately reviewed assurance artifact tied to the candidate SHA, not requiring evidence changes in the candidate source itself. Do not use mutable branch names, fake SHAs, scanner success alone or green fixture tests as product assurance.

Register schema: compatible with initial SchoolOS ASVS 5.0.0 schema. Optional selectedL3 lists exact additional L3 IDs when targeting lower level. For PASS set applicability APPLICABLE and evidence records {commit,environment,date,check,reference,reviewer}; for NOT_APPLICABLE record reviewed reason and applicability NOT_APPLICABLE. Both require owner, reviewer, reviewedOn, reviewedRevision. FAIL/BLOCKED require owner/reason. Review scope includes dependencies and inherited security controls, no blanket N/A. Evidence references may point to reviewed shared service revision; reviewedRevision ties applicability/review to candidate. Reassess after changes. Do not put raw secrets, PII or pentest exploit details in committed evidence.

Findings input: schemaVersion:1, revision: full candidate SHA, status: REVIEWED, scope exactly register.assessmentScope, reviewer, reviewedOn (YYYY-MM-DD), evidenceReference, findings array. Each finding has id, severity CRITICAL/HIGH/MEDIUM/LOW/INFO and status OPEN/RESOLVED/ACCEPTED; RESOLVED requires retestReference; ACCEPTED requires owner/reason/expiresOn. No unresolved high/critical accepted. Empty list requires actual scoped review evidence, not a fabricated empty report. Gate never asserts certification. Expiry is checked against the current UTC date, and future-dated review/evidence is rejected. The release owner must verify the required level against trusted product policy and the actual evidence. The library accepts minimumLevel explicitly; CLI defaults to the register target and must be wrapped by trusted policy before automatic enforcement. Future hardening will add trusted artifact provenance.

## Roadmap and scope boundaries
1. Foundation: canonical catalog, init/report/gate, targeted regression tests. Adopt read-only report in SchoolOS; no blanket release enforcement or auto-provision.
2. Reuse existing CI or add one reviewed opt-in reusable workflow with immutable refs, read-only permissions, selected trusted runner, no untrusted PR on privileged runner. Integrate Gitleaks, OSV-Scanner/Trivy, Semgrep Community and SBOM with existing pipelines, choose one per overlapping responsibility; pin and verify tools, cache and scope jobs. No paid plan, no automatic fix or external target scan.
3. Add authorized isolated ZAP/DAST and product-specific tests (tenant isolation, authorization, financial integrity), report normalization, verified scan completion and provenance. Never infer security from missing findings or skipped scanner.
4. Add release candidate gate with evidence review, exception expiry and independent audit as needed. Do not make production claims before every applicable requirement is verified. No per-product costly workflow or mandatory rollout before canary and review.

This foundation does not implement all future roadmap items. Keep product-specific threat models and findings in their own private repositories; central code contains only synthetic tests. No production or paid infrastructure.

Phase 1 source scanner implementation: [manual opt-in source scans](security-source-scanning.md). Not a complete release pipeline.

Phase 4: [signed manual-review release gate](trusted-release-security-gate.md). Automatic provenance and protected production enforcement remain pending.

Declared components outside lockfiles and images (bundled native libraries, runtimes, CI host packages, SHA-pinned Actions): [component watch](security-component-watch.md).
