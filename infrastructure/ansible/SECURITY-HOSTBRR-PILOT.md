# SEC-09 — Pilot HostBrr: operator review and gates (#328)

**Status: operator runbook; live status and evidence remain private. This document confers no production qualification or deployment authorization.** AppFactory PR #325 is still the laboratory/adoption branch. The Project Registry remains the canonical host identity source; obtain a fresh reviewed entry from `EagleFox31/project-registry:registry/knowledge.json` before any operation. Do not copy its addresses, access paths, identities or credentials to Git.

Registry snapshot reviewed for this plan (knowledge blob `427110440f338ffaf84ae8af7fcdd2753d9d0e66`): `trg-hostbrr-01`, Ubuntu 24.04.5 LTS, 5 vCPU, 19,456 MiB reported RAM, 4,096 MiB swap, 96 GB disk. Registry reports SSH, Netdata, vps-health and two repository GitHub runners. These are historical observations, not verified current state; protect the existing runner workloads and do not assume spare capacity. The recorded encrypted SSH key requires an authorized local SSH agent. OVH is outside this pilot.

## 0 — Operator-only prerequisites (before connecting)

- Review PR #325 at its exact approved commit, verify relevant CI evidence and record the commit and registry generation in a private change record. Confirm all required lab gates succeeded before installing any agent. Previous CI only qualifies the fixture tested; no live host security verdict.
- Owner identifies local operator, exact host, approved access identity, maintenance window, test owner, stop/rollback owner and recovery deadline. Verify host key independently against trusted provider/console records; load the approved SSH identity into the operator agent. Do not disable host-key checks, change firewall, guess credentials, copy keys, or use a GitHub self-hosted runner for remote administration.
- Test provider console/emergency access independently before changing anything; preserve existing access/session. Verify backup restoration and documented rollback before each write phase.
- Review live workload inventory, current jobs/maintenance and customer-impact paths. Review privacy, storage limits, clock source, provider firewall, private network, and evidence destination. No secrets, raw service logs, user addresses or host credentials in PR/CI artifacts.
- Gate: stop if host identity uncertain, no console, no independent authentication, unsupported kernel/OS, mismatched resources, insufficient disk/CPU/RAM reserve, pending production incident, active unreviewed deployment or missing approval.

## 1 — Baseline observation (read-only operator side)

From the reviewed commit, work in a private local directory. Local inventory must be derived from the canonical registry and identify **one selected host** only; supply verified SSH host key and existing authorized credentials locally. Do not run the following on production CI; execution records and stdout remain operator-local.

```bash
cd infrastructure/ansible
umask 077
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export ANSIBLE_HOST_KEY_CHECKING=True
ansible-playbook -i /private/reviewed-inventory.yml playbooks/adopt-audit.yml --syntax-check
ansible-playbook -i /private/reviewed-inventory.yml playbooks/audit-security.yml --syntax-check
ansible-playbook -i /private/reviewed-inventory.yml playbooks/adopt-audit.yml --limit trg-hostbrr-01 --check
ansible-playbook -i /private/reviewed-inventory.yml playbooks/audit-security.yml \
  --limit trg-hostbrr-01 --check \
  -e approved_host_id=trg-hostbrr-01 -e security_audit_approved=true
```

The two playbooks use read-only commands (the transport creates temporary module/script files). SEC-01 emits an allowlisted JSON object under Ansible's debug `msg`, not a ready-made output file; save only that object as `/private/observation.json` with mode 0600 and bind its SHA-256, capture timestamp, verified host, registry generation and operator identity in the private review. Keep the original local transcript separately; no arbitrary parsing or fabricated defaults. Root-level visibility is necessary for the later SEC-02 review: use only an already approved root session if appropriate, never force escalation through this audit playbook. Unknown visibility remains unknown. Do not infer exposure from wildcard listeners alone.

Pass: exactly one selected host, successful execution, zero persistent changes, Ubuntu 24.04, cgroup v2, no failed units and reviewed observed resources/pressure. Preserve comparison results and baseline runner/job health. If audit fails, stop; do not retry with new privileges or change infrastructure to force a pass.

See [Windows/WSL compatibility](README.md#windowswsl-operator-compatibility) for local Windows OpenSSH transport.

## 2 — Access and hardening review (separate change approval)

Use [SEC02-STAGED-HARDENING.md](SEC02-STAGED-HARDENING.md) for the separate operator check/rollback lots; all live evidence stays private.

Review SSH Includes/Match and real listening/exposure including provider/local firewall and Docker published ports. Assess true workload/runners separation, backup restore, patch/reboot window. Current Registry notes prior UFW configuration and SSH hardening, not current enforcement proof.

Existing `playbooks/bootstrap-admin.yml` and `playbooks/stage-admin-sudo.yml` are **mutating**, not part of the read-only phase. Bootstrap requires explicit host, approval, reviewed ed25519 **public** key and a managed identity marker; preserve root access and verify a separate new login. Sudo staging additionally requires interactive password set and operator verification with a separate session; it validates its config through visudo. If account exists without expected root-owned marker or recovery uncertain, stop and review; do not overwrite or adopt an unmanaged account. Review full inventory/keys and mutation plan before any use. Never disable current root access or reload SSH until independent console and admin access are verified and reviewed rollback prepared.

Create the private SEC-02 attestation only after truthful checks. Exact schema/gates are in `tools/security_hardening_plan.py`: provider_console_access, independent_nonroot_ssh, password_authenticated_sudo, ssh_match_context_review, provider_and_host_firewall_review, docker_exposure_review, runner_workload_isolation_review, backup_and_rollback_exercise, application_maintenance_window. Each gate needs `confirmed: true` plus completed private evidence reference; no dummy attestations. Bind the exact report SHA-256 with `schema: trigenys.security.hardening-review.v1`, `host_id: trg-hostbrr-01`, `audit_sha256`, `approved_for_review: true`, and `evidence` object.

```bash
sha256sum /private/observation.json
python3 tools/security_hardening_plan.py --host trg-hostbrr-01 \
  --audit /private/observation.json --review /private/review.json
```

A report older than 24h, incorrect digest, missing gate or unknown observation blocks review. Exit 0 is **READY_FOR_HUMAN_REVIEW** only. Never infer apply approval. Before separately approved live SSH/firewall changes, save exact original config state/recovery info, test candidate on disposable Ubuntu, validate configuration and operator access independently, and apply one reviewed change at a time. Revert via original session/console to validated previous config if any connectivity, health, or authentication regression. No blind reboot, no wholesale upstream hardening-role apply, no alteration to workload or runner credentials.

## 3 — Detector staging, alert-only (only after lab + baseline + explicit change approval)

RAIDER: adopt/adapt upstream [CrowdSec](https://github.com/crowdsecurity/crowdsec), [Falco](https://github.com/falcosecurity/falco) and [Vector](https://github.com/vectordotdev/vector) already tested in disposable jobs, not new detection/transport implementations. Use exact immutable upstream candidate versions/digests in `lab/README.md` and linked scripts; verify actual HostBrr kernel, driver, package provenance and compatible stack separately. Confirm container/package lifecycle and uninstall/restore plans, no public port or unnecessary privileges. Evaluate package update policy and redaction before actual records cross trust boundary.

- Start with read-only monitoring baseline from existing Netdata/health telemetry (no new service). Record idle and representative runner-job CPU, RAM, PSI, disk write latency and remaining disk; baseline and approved non-regression budgets must be determined by operator, not invented from a CI VM.
- In separate maintenance-approved change, qualify one tool at a time: CrowdSec parsing and trusted-proxy origin (alerts only); Falco bounded audit-only rules and driver capability support; Vector allowlist and bounded local spool. No bouncer, automated block, quarantine, password attempts, malware, raw command-line/credential export, external reputation sharing or production decoy. Synthetic harmless fixtures only in isolated test workloads.
- Observe event consistency, unknown parser/rule fields, false positives under legitimate workloads, dropped events, service heartbeat, resource overhead and runner generation/access. Measure before/after with matching workload; store private timestamps and deltas.
- Stop on any workload regression, unexpected privileges/ports, unexplained loss/drop, unhealthy runner, resource budget breach, data leakage or uncontrolled enforcement. Roll back only the newly introduced component to saved configuration/version (stop/disable the newly introduced service as pre-approved; preserve its evidence first, do not stop existing workload/runner services). Re-establish baseline and record failure memory under RAIDER.

## 4 — Off-host evidence (subsequent independent lab and change approval)

Native Vector mTLS between two containers is a transport fixture, not independent durable storage. Require a distinct trusted collector outside HostBrr, reviewed TLS identities and source bindings, receiver time/sequence/digest checks, bounded spool/drop/missing heartbeat monitoring, immutable distinct object keys and signed manifests. Make transport receipt distinct from durable storage acknowledgment; failure, replay or outage must not advance accepted checkpoint. Security evidence identities must be independent/scoped and never accessible to self-hosted runners.

For R2 qualification use `lab/r2/README.md` and its operator-enabled harness only after dedicated disposable bucket, short retention, distinct test-only credentials and explicit scope approval. Never reuse production backup buckets/keys; no live R2 writes or bucket configuration changes in automated CI. Validate overwrite/delete resistance and restoration outside the monitored host. Signed manifest/chain of custody and tested reconciliation remain required; retain no sensitive values in Git.

## 5 — Pilot decision and next gates

Keep existing workloads and runners running. Pilot acceptance requires: recorded owner approval, health and resource headroom, verified access/recovery, reviewed monitoring event samples and negative controls, off-host end-to-end authenticated durable export/loss behavior, independently verified evidence restore and measured overhead within approved budgets. Evaluate false positives and privacy. SEC-07 only gates **new** admissions using independent fresh authenticated data; never auto-block existing workloads or treat an audit report as qualified. A successful local laboratory test cannot satisfy this trust boundary.

The operator submits a private decision record: reviewed commit/generation, audit SHA-256, test evidence references, versions/digests, baseline/deltas, gate statuses, verified rollback/restore, exceptions with expiry, reviewer, and explicit go/no-go. Expose only redacted status in GitHub. Missing evidence is **NO-GO**. OVH and production rollout are separate decisions; no unattended deployment or response from this PR.

**Boundary:** this document records no live connection, runtime deployment, storage write, measured pilot overhead or restoration evidence. Keep operational results private. Prepare and approve first.

## Operator local export shortcut

After the baseline prerequisites are verified, on the authorized operator workstation (not CI), configure the reviewed local inventory and existing SSH identity. From infrastructure/ansible in the reviewed checkout with Ansible installed:

```bash
bash tools/run-security-audit-local.sh /private/reviewed-inventory.yml --approved-read-only-hostbrr
```

This runs SEC-01 only; the earlier adoption audit and all other review gates still apply. It exports the strict allowlisted observation to a temporary operator-private directory (file mode 0600), prints its SHA-256 and keeps diagnostics local. No SCP of raw logs, no SSH credential export, no privilege change. No file is accepted if the playbook fails, changes a host, or returns an unexpected report. A matching hash is not proof of source integrity, and the report remains not_qualified. Move the report into approved private evidence storage before temp cleanup. The callback is a convenience, not a substitute for reviewing the result in context. CI tests the callback locally on the disposable runner; that test does not verify a live host.

Benchmark from run 52188231555: Vector 50,000 valid events in 3.221 seconds including startup/shutdown; 50,000 valid outputs, malformed rejected; 15,521.97 events/s, 2.100835 CPU seconds, 52.29 Mio peak container memory. These are isolated synthetic measurements, not the proposed live VPS capacity budget.
