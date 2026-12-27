# SEC-06 — incident response and evidence custody

**Status:** proposed operator runbook and offline structural validator. No live collection, containment, disclosure, custody service, signature verification, or qualification in this increment. Review before use on production. Issue #328 and SEC-04 evidence contract are prerequisites.

## RAIDER — reuse before building

- Incident lifecycle: [NIST SP 800-61 Rev. 3](https://csrc.nist.gov/pubs/sp/800/61/r3/final), [NIST incident response project](https://csrc.nist.gov/Projects/incident-response).
- Digital investigation support: evaluate [DFIR-IRIS](https://github.com/dfir-iris/iris-web) case management in an independent, isolated environment, with tested identity, access, export, retention and resource usage. Not installed. Use a small reviewed journal interface instead of introducing an entire stack upfront.
- Reuse SEC-04 manifests, separate external evidence storage and trusted custodian signature procedure. No custom signature primitive; SHA-256 chains alone do not prove custody or authenticity.

## Incident decision workflow

Assign accountable roles through the Project Registry and secure contact directory: incident coordinator, infrastructure owner, evidence custodian (separate from affected host), privacy/legal reviewer, and service owner. Maintain an alternate out-of-band contact channel and validated provider support contacts. Do not publish names, live host identifiers, credentials or incident evidence in GitHub.

| Stage | Operator responsibility | Decision / exit |
|---|---|---|
| 1. Alert and triage | Open a unique incident reference; record UTC time, alert source, host/workload reference, confidence, observed facts vs hypothesis, evidence gaps, current impact. Confirm signal via independent telemetry. | Suspected incident remains explicitly unresolved until classified. Missing telemetry or open critical incident blocks *new* IRO placement; does not stop existing services. |
| 2. Containment | If active harm, coordinate promptly with service owner/provider; weigh preserving evidence against immediate risk. Use approved isolation/credential containment scoped to owned workloads. Ensure console/recovery access; document actor, decision, scope and result. | Human-approved control; never automatically kill processes, wipe files, reboot or alter firewall based on one alert. |
| 3. Preservation | Using a qualified operator and authorized provider procedures, preserve relevant snapshots, off-host records and applicable volatile evidence where practicable. Do not execute suspicious payloads or alter originals. Capture collection method, clock uncertainty, source/version, legal authority, omissions and known losses. | Separate confidential original evidence from analysis copies; hash, sign and preserve externally. If authenticity cannot be established, mark uncertainty. |
| 4. Analysis and remediation | Examine protected working copies, correlate independent observations, confirm persistence scope and identify root cause. On a trusted workstation revoke/rotate affected secrets and rebuild from reviewed artifacts as appropriate. | Record confidence and false positives; never attribute a person solely from IP, geo-IP, or a honeypot interaction. No access to third-party systems, counterattacks, spyware or trace implants. |
| 5. Recovery | Validate access, backups, application tests, network posture, trusted binaries, fresh detector health and independent evidence delivery. Invalidate affected baseline generation; require reviewed SEC-07 qualification. | Service owner and incident coordinator approve return; no automatic release of retention or hold. |
| 6. Closure and disclosure | Assemble controlled report: incident scope, chronological observations, uncertainty, impacted services, decisions and provider records; signed manifest, original record references, custody anchor, evidence gaps, secure recipient authorization. | Privacy/legal reviewer determines lawful scope and authorized channels (including provider/authorities where appropriate). Preserve legal hold until specifically reviewed and authorized. |

Classify independently of product routing: critical = credible active compromise, unauthorized privileged access, ongoing material impact or suspected loss of evidence integrity; high = credible indicators requiring prompt investigation with uncertainty retained; medium/low = suspicious or weak signals without confirmation. Severity is human-reviewed; availability and safety may warrant urgent containment before full acquisition. Do not claim guaranteed attribution or legal admissibility.

## Custody record format

One sealed manifest per evidence ID. Create records on the independent custodian system, not on the monitored host. Use approved opaque IDs for actor, recipient, incident, evidence and reason/approval references; do not embed personal details, IPs, free text or secrets in these IDs. Detailed lawful supporting records live separately.

Schema `trigenys.evidence.custody.v1`: envelope `schema`, `incident_id`, `evidence_id`, `manifest_sha256`, `events`. Each event contains exact keys `sequence` (1-based integer), `at_utc` (YYYY-MM-DDTHH:MM:SSZ), `action`, `actor_id`, `recipient_id`, `reason_ref`, `prev_sha256`, `event_sha256`. First event is acquisition with actor as custodian; previous hash is 64 zeroes. Transfer changes custody; access/export records current custodian and external recipient (without changing custody); verify/hold have null recipient. Hold release is deliberately unsupported by the reference validator: handle only through separate reviewed legal procedures. Sequence serializes simultaneous timestamps; sources with skew must be reconciled and limitations recorded rather than silently rewriting dates.

Event digest binds the envelope's schema, incident, evidence ID and manifest digest plus event fields (excluding event digest) in canonical sorted compact ASCII JSON with SHA-256. Obtain the final head and event count from an independently authenticated, separately retained checkpoint/anchor (including the journal context and signing key identity), then verify against that checkpoint. The journal schema and canonicalization are proposed local contracts, not an external evidentiary standard.

```sh
python3 tools/custody_record.py /reviewed/sealed-journal.json \
  --expected-head "$AUTHENTICATED_HEAD" --expected-count "$AUTHENTICATED_COUNT"
```

The CLI checks schema, identifier format, temporal ordering, linkage, event hashes, current custody and checkpoint head/count. Output is deliberately `anchor_authenticated: false` and `custodians_authenticated: false`; even a consistent chain has not independently verified identity, signature, authority, truthful acquisition, source integrity or relevance. Validate the manifest contents using SEC-04 separately, and verify the expected manifest digest against the authenticated journal. A forged journal with a forged anchor can pass. An older valid anchor does not prove no later records exist; verify latest checkpoint through trusted custody service.

## Production qualification not yet passed

Run a benign, scoped exercise on disposable systems: synthetic critical alert; assigned coordinator, preserved external evidence, verified manifest, documented transfer/access/export; independently authenticated anchor and attempted edit/truncation/rebinding rejected; missing logs, custody gaps and stale telemetry visible; service recovery reviewed and SEC-07 requalification exercised. Measure recovery time, overhead, storage and false positives. Simulate provider request and authority disclosure approval using test data only, no real disclosure. Do not use production data or any external party in exercises.
