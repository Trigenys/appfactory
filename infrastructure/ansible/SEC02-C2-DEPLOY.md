# SEC-02C2 — native CrowdSec deployment, alert-only
Candidate operator runbook. The package CI experiment qualified a container, not
host systemd/journald behaviour. Rehearse all actions, including failure recovery,
on disposable Ubuntu 24.04 amd64 before HostBrr. No real host results in GitHub.
Use the exact native Ubuntu package 1.4.6-6ubuntu0.24.04.2, SHA256
22d6bd7acd9fa13157b1caa2450a713a7b18d0724d05a5c5ad9b8713ba29846b from native lab;
other dependency hashes require private review. No bouncer/automatic response or
online central API; CrowdSec may store local decisions but nothing enforces them.

## Commands
From infrastructure/ansible with the existing private inventory, local strict
host key and admin identity, use independent approval for each action. Never
publish transaction outputs. Check before each separate apply:
```bash
ANSIBLE_HOST_KEY_CHECKING=True ANSIBLE_PIPELINING=True ansible-playbook \
  -i "$PRIVATE_INVENTORY" playbooks/deploy-crowdsec.yml --limit "$HOST_ID" \
  --ask-become-pass --check -e @"$PRIVATE_C2_DEPLOY_VARS"
```
Only remove `--check` after exact action/commit/manifest and maintenance approval.
Private vars:
```yaml
approved_host_id: "<single reviewed host>"
crowdsec_action: stage
crowdsec_target_kind: disposable_lab  # production only for separately approved real host
crowdsec_review_approved: false
crowdsec_apply_approved: false
crowdsec_console_verified: false
crowdsec_vm_rollback_verified: false
crowdsec_package_sources_reviewed: false
crowdsec_maintenance_window_reviewed: false
crowdsec_manifest_sha256: ""
```
The `disposable_lab` target-kind is expressly for an independently identified, disposable VM with its own private inventory, host key and console. It permits the first qualification without falsely attesting that the rollback already passed. For a real server set `production` and require `crowdsec_vm_rollback_verified: true` even for check mode. Target kind is an operator attestation, not an automatic proof of virtualization. Never reuse lab approvals or inventory for a real host. The local controller must not be CI.

- **stage** only downloads exact new package transaction into a dedicated APT cache
  after `--check` privately displays the exact proposed package/version additions,
  using already-reviewed signed local indices (no apt update and no package
  maintainer scripts). Inspect private `/var/lib/trigenys-sec02c2/packages.tsv` and
  its SHA256, exact packages/versions and authenticated APT repositories; operator
  binds that digest in later actions. Refuse unrelated installed packages/upgrades,
  bouncers, old CrowdSec state, or candidate digest change. Fresh transaction only.
- **install** rechecks the complete simulated transaction and package bytes, uses
  `unshare --net` + APT no-download, with temporary policy-rc.d, service mask and
  nonempty CAPI credential placeholder before configuring packages. No host firewall
  change. Confirm service stopped/masked, local credentials generated, package/Hub
  exact; retain all private logs. Do not configure in presence of concurrent APT
  or unrelated service/package transactions; review APT hooks and unattended upgrades.
- **activate** separately configures exactly the SSH journald source (not broad logs,
  no duplicate source), disables online client, metrics and profiling, rejects
  notifications, uses explicit no-CAPI flags and systemd PrivateNetwork (LAPI on
  its own loopback only). Requires actual journal source evidence and checks isolated
  namespace and LAPI health. Resource limits are initial conservative ceilings
  requiring measurement, not proof of acceptable overhead. No host listener, no
  host egress policy changes, no bouncer; verifies local API via nsenter, no external
  access. Ensure independent SSH/sudo and workloads remain healthy.

Private diagnostic commands after activation (never send raw outputs to GitHub):
```bash
sudo systemctl is-active crowdsec.service
sudo systemctl show crowdsec.service -p PrivateNetwork -p MainPID -p MemoryCurrent
pid=$(sudo systemctl show crowdsec.service -p MainPID --value)
sudo nsenter -t "$pid" -n -- cscli lapi status
sudo nsenter -t "$pid" -n -- cscli metrics
sudo nsenter -t "$pid" -n -- cscli alerts list
```
Require journal acquisition, actual legitimate access controls and synthetic
threshold qualification on disposable VM. Do not generate failed logins on VPS.
Observe CPU/memory/disk and bounded retention; verify alert handling privately.
No upgrades of CrowdSec without renewed package, maintainer script and systemd
review; exact pilot package held pending security-update review.

## Disposable VM qualification (before production)

Use a fresh Ubuntu 24.04 amd64 VM with systemd, journald and the approved admin identity; verify strict SSH, sudo and console. Review the candidate exact version and APT sources, then run each action with `--check`, separately authorize and run without it: stage → install → activate → rollback. Record the manifest hash privately after stage and supply it for all subsequent actions. Check that stage changed no installed packages; install leaves CrowdSec masked and stopped with no unexpected package upgrades; activation exposes no host listener, uses one private network namespace and detects synthetic SSH inputs on that VM only; rollback stops, disables and masks the exact service, retains evidence and changes neither SSH nor firewall. Replay rollback and compare baseline service/SSH health. Test an interrupted/failed activation on a second disposable snapshot and verify it remains masked or is recovered from the console. Record actual results locally, including any failure, before marking the production qualification flag. No automatic production action follows this test.

## Rollback
Action rollback, separately approved and digest-bound, stops/disables/masks the
managed service, retains database, logs, package, config and transaction manifest.
It restores the previous operational condition (no detector running), not package
absence; do not purge evidence. Package removal and exact dependency reversal only
after independent review. From recovery console if unreachable:
```bash
sudo systemctl stop crowdsec.service
sudo systemctl disable crowdsec.service
sudo systemctl mask crowdsec.service
sudo systemctl is-active crowdsec.service
```
Do not touch SSH/firewall/other workloads. On an interrupted installation, review
whether /usr/sbin/policy-rc.d is exactly the temporary Trigenys three-line guard
and only remove it after checking no package operations remain. Retain mask and
CAPI placeholder. Never overwrite foreign policy or force APT repair while online.
No automatic retry or unattended cleanup of partial transaction; exact manifest,
package state and private diagnostics dictate recovery.

The successful offline install writes a root-owned marker bound to the approved
manifest digest; activation and rollback refuse stage-only or incomplete
installation. A failed partial install without marker stays masked and needs
console review. Rollback refuses a foreign service override or other drop-in,
even if a transaction manifest exists. The staged package payload review rejects
cron/timer entries because those would bypass the detector service's network
namespace.
