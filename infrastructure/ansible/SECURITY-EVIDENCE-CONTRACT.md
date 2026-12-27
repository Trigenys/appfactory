# SEC-04 — evidence pipeline contract (design, issue #328)

Status: proposed, not deployed or qualified. IRO must not consider a host qualified on the basis of a local health or security observation alone.

## Sources and collection boundaries
- SSH, sudo, system audit, Caddy redacted access/security events, Docker lifecycle and runtime alerts. Retain source ID, UTC event and receive times, event type, source sequence/cursor, collector version, and relevant observed network/process identifiers.
- Exclude raw credentials, authorization headers, cookies and unrelated client payloads. Use protected access and documented retention. Separate operational/security logs from legal-hold exports.
- Transport authenticated and encrypted to an off-host collector. Bounded local spool with loss counters and an off-host heartbeat; alarm on missing events, lag, disk pressure or suspected log deletion. A compromised host can falsify or suppress events; delivery and hashes do not prove truth.
- Prefer upstream logging collection integrations; qualify against resource limits before introducing agents.

## Preservation and investigation
- Separate R2 evidence bucket and account roles from application backups. Host/collector identity must not be able to alter retention or delete protected records. Verify supported permissions, object locks and denied overwrite/delete in disposable bucket first.
- Original redacted records and analysis copies separate; external manifest SHA-256 for each export, sign using a key unavailable on the audited host; verify independently. Document source/cursor, time interval, collection method and known gaps.
- Human-controlled incident hold, access and export journal recording custodian, timestamps, hashes, reason and transfer recipient. No automatic release or shortening of retention by IRO. Retention period needs privacy, legal and budget review.
- For active compromise, prioritize containment and preservation; destructive actions need review. Obtain provider records and snapshots through authorized processes. IP is an observed indicator, not identity. No attempts to access or implant software on third-party systems.
- References: https://csrc.nist.gov/Projects/incident-response ; https://developers.cloudflare.com/r2/buckets/bucket-locks/

## Qualification gates (not yet passed)
Synthetic event reaches off-host collector; clock drift and sequence gaps observable; transport outage and recovery tested; exhausted spool reports loss; invalid/truncated export rejected; changed file fails digest verification; VPS credentials cannot overwrite/delete protected object or change retention; access and exports journaled; evidence retrievable under incident exercise; resource and storage costs recorded. Failure or stale security telemetry blocks new workload admission, but does not blindly stop existing production workloads.
