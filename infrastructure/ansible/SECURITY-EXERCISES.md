# SEC-08 — Controlled security exercises (issue #328)

Status: offline synthetic regressions only; not a production qualification, incident-response certification, or authorization to test any real host. RAIDER: reuse the existing SEC-01/02/03/04/07 modules and their upstream interfaces. Do not create an attack simulator or replacement IDS. Reference: [NIST SP 800-84, Test, Training, and Exercise Programs](https://csrc.nist.gov/pubs/sp/800/84/final).

## Execute

From infrastructure/ansible (no credentials, network, or VPS required):

```sh
python3 tools/security_exercise.py
python3 -m unittest discover -s tools -p 'test_security_exercise.py' -v
```

The fixed suite consumes only synthetic in-memory fixtures and temporary files; it does not probe live services, launch processes against them, or send network requests. The mock audit executor never invokes system commands. It tests:

- SEC-01: absent observation remains unknown; local audit output cannot qualify admission.
- SEC-02: absent provider console recovery prevents review; complete attestations still do not authorize changes.
- SEC-03: recognized alert routes to review, unknown stays unmapped and CPU anomaly is not attribution.
- SEC-04: known evidence bytes verify; altered, missing or added material fails.
- SEC-07: stale telemetry, export loss, critical incident, wrong inventory generation and unknown detector qualification block new admission.

Exit 0 means only synthetic conditions passed; exit 2 means failure/error. Even on success, production_qualified is false, live_tests_executed is false and authorization is none. The output cannot substitute for authenticated SEC-07 admission inputs. No raw exception strings are emitted.

## Next qualification phases (not executed)

| Phase | Controlled scenario | Evidence to retain |
|---|---|---|
| Tabletop | Synthetic credential-risk alert, data-loss allegation, critical incident escalation | Reviewer acknowledgements, timeline, role ownership, decisions and gaps |
| Lab | Disposable VM: use supported parser fixtures for SSH/Caddy patterns, known benign Falco event, synthetic decoy event, legitimate-access negative control | Version/digest, expected and actual alerts, false positives, timestamp and collector binding |
| Lab evidence transport | Isolated collector outage simulation; synthetic files, replay, gap, duplicate and storage permission checks; no production keys | Heartbeats, sequence, integrity verification, external signatures, retention controls, measured limits |
| Lab recovery | Separate disposable backup with noncustomer synthetic data, restore and verify service semantics | Restore time, integrity, independently reviewed recovery outcome |
| Qualification | Resource measurements during controlled load; compare admission, retention and detector health | CPU/RAM/I/O, event losses, p95 delay and cost; explicit thresholds and review |

For each lab phase: review scope and ownership, approvals, rollback and stop conditions before starting. Use isolated, disposable systems and never third-party IPs, live customer data, real credentials, or genuine malware. A scope breach, unexpected outbound traffic, uncontrolled resource use, real service impact, or inability to review evidence ends the exercise. Log observations and corrective actions, then retest. No exercise grants permission for automatic response, scanner deployment, or a production change.
