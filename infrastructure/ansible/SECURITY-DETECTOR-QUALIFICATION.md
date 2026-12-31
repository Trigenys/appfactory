# SEC-03 — detector qualification (issue #328)

Native Falco for CI runner hosts: [FALCO-HOST.md](FALCO-HOST.md).

Status: candidate design, **not qualified or deployed**. Reuse the upstream security engines; do not implement a replacement IDS. The offline Python classifier only routes already-normalized events for review. It is not a parser, collector authentication boundary, or live detector.

## RAIDER — upstream and scope

| Candidate | Reuse | Local qualification target |
|---|---|---|
| CrowdSec | [SSHD collection](https://github.com/crowdsecurity/hub/blob/master/collections/crowdsecurity/sshd.yaml), [Caddy collection](https://app.crowdsec.net/hub/author/crowdsecurity/collections/caddy) | Repeated auth failure, HTTP probing, legitimate access; source IP context verified behind proxy |
| Falco | [Stable upstream rules](https://github.com/falcosecurity/rules/blob/main/rules/falco_rules.yaml), [maturity list](https://falcosecurity.github.io/rules/) | Benign terminal in test container; reversible synthetic test writes to a dedicated fixture; normal workloads; kernel/driver compatibility and loss counters |
| Linux auditd | audit policy and journal | Observe approved test identity/persistence change and normal admin activity |
| Netdata | Existing telemetry | CPU anomaly only, not evidence of miner identity |
| OpenCanary | Later isolated SEC-05 | Decoy activity only on our controlled systems |

Before installation, pin exact release/rule versions, check license, signature/digest, and architecture; record qualification evidence. Do not enable unknown/custom upstream rules automatically. Initial mode **alert-only**: no bouncer, remediation, automatic isolation, or external sharing. Verify CrowdSec telemetry/privacy settings before enabling its external connectivity.

## Qualification sequence

1. Create disposable Ubuntu host/VM and local synthetic logs; never test against production IPs, credentials, or live customer traffic. Verify no actual secrets in logs. Pin CrowdSec binary and Hub revision; use local Hub checkout and [cscli hubtest](https://docs.crowdsec.net/docs/cscli/cscli_hubtest/) for parser/scenario fixtures (success, failure, edge cases). Validate source-IP extraction from direct traffic and from a trusted reverse proxy (spoofed forwarding headers must not be accepted).
2. Validate reviewed upstream Falco rule file(s) with [Falco CLI](https://falco.org/docs/reference/daemon/cli-arguments/) for the pinned release; exercise benign fixtures in disposable workloads and parse [structured alert output](https://falco.org/docs/concepts/outputs/channels/). Configure minimal rule output and redact raw command lines, credentials, cookies and user payloads before export. Measure monitored events, kernel buffer drops, unavailable fields and resource budget. A successful syntax/fixture run does not establish real runtime coverage.
3. Normalize through version-pinned adapters with authenticated collector identity, reviewed source/rule mapping, observed/receive time, host/workload ID and sequence. Do not trust embedded source IP or claimed origin as personal identity. Unknown rule/version must alarm as unmapped; malformed events must be counted. Deduplicate using collector identity and stable event ID while preserving original records per SEC-04.
4. Classifier tests here demonstrate only event routing and non-enforcement. Before production approval, require detector field-level tests, legitimate negative controls, failure/restart tests, false-positive review, CPU/RAM/IO/export-volume measurements, heartbeat/drop reporting and one synthetic incident trace to the independent evidence store. Qualification and remediation policy require human review; telemetry loss blocks new IRO admissions rather than stopping existing workloads.

## Definition of done

- Source version/digest + review and test reports preserved.
- Auth and runtime detections demonstrated against controlled fixtures; harmless maintenance behavior evaluated.
- Unknown/invalid event paths, no-control behavior, detector outage and evidence export verified.
- Security owner reviews exception scope, TTL, false positives, privacy and measured overhead.
- Actual HostBrr/OVH deployment separately approved, no automatic IP block or changes in this increment.
