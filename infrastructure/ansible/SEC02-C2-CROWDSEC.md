# SEC-02C2 — CrowdSec native Ubuntu qualification (alert-only)

This is a separate candidate from C1 native SSH controls. C1 can proceed independently;
no existing host installation is authorized by this document or CI. CrowdSec v1.8.3
container parser qualification does not qualify a native package, Hub bundle, daemon
lifecycle or host acquisition. Do not deploy a bouncer, firewall rules, automated
response, external reputation sharing or production decoys in this lot.

## RAIDER candidate and provenance

Reuse upstream CrowdSec [source](https://github.com/crowdsecurity/crowdsec) and
[SSH collection](https://github.com/crowdsecurity/hub/blob/master/collections/crowdsecurity/sshd.yaml).
Ubuntu Noble amd64 archive candidate:
`crowdsec=1.4.6-6ubuntu0.24.04.2` (security/universe, see
[Ubuntu Noble package](https://packages.ubuntu.com/noble/crowdsec)). It is a distinct
version from the lab image; not an instruction to downgrade an existing installation.
Recheck package and architecture, signed Ubuntu repository policy, security support,
package and dependency hashes and bundled Hub revision before approval. If archive
candidate changes, fail and review, never silently use a newer version. No remote
installation scripts or automatic Hub updates.

## Lab — package installation boundary

Run the native package experiment only on disposable isolated infrastructure. Download
the exact package/dependency transaction via authenticated Ubuntu APT first; no package
configuration or scripts during the network-connected acquisition stage. Review
maintainer scripts, conffiles and service activation, not only binary version.
Debian-family packaging can register a Central API identity in post-installation;
review the exact Ubuntu package independently. The package must not configure/start
with unrestricted network. Lab uses no external network during installation/configure
and no host data, ports, Docker socket or production secrets. Do not weaken isolation
if a postinst fails. Service startup disabled/masked and no bouncer dependency.
A blocking failure is useful evidence; do not conceal it or mark it qualified.

## Operator-local check

On the reviewed Ubuntu operator inventory, as independently verified
`trigenys-admin` with local sudo, obtain current cached candidate and review trusted
repository metadata privately. Check-only Ansible validates the proposed transaction.
It does not refresh APT caches, install packages, register CAPI, write config or
change existing services. Private inventory and results must remain private.

```bash
ANSIBLE_HOST_KEY_CHECKING=True ANSIBLE_PIPELINING=True \
ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/plan-crowdsec.yml \
  --limit "$HOST_ID" --check --ask-become-pass -e @"$PRIVATE_C2_VARS"
```

The private variable file contains:

```yaml
approved_host_id: "<reviewed inventory host>"
crowdsec_plan_approved: false
crowdsec_package_version: 1.4.6-6ubuntu0.24.04.2
crowdsec_package_architecture: amd64
```

Set the plan approval only after actual review. The check refuses any other package
candidate/architecture until a new qualification increment is reviewed.
No apply playbook until package lifecycle and privacy safeguards are proven. Evaluate
CPU/RAM/disk and current logging, firewall/SSH posture and existing workloads, and
record the separate maintenance/recovery approval. Any package record, bouncer,
unexpected dependency, service or existing configuration requires separate review.
Do not refresh APT lists during this preflight.

## Next qualification gates — before any host daemon start

1. Rehearse exact package acquisition, offline installation, service suppression,
   CAPI registration prevention and rollback on a disposable Ubuntu VM. The
   maintainer-script behavior and systemd lifecycle must be explicitly tested.
2. Verify local-only LAPI, unique generated local credentials (never exported),
   removal/disablement of online client, usage telemetry and unnecessary metrics,
   profiling, notification plugins/outputs, and no bouncer. Use version-specific
   schema and inspect effective settings, not a blind configuration copied from
   a different release. Prevent network egress via independently reviewed service
   isolation; no host-wide firewall change. Qualify systemd sandbox behavior separately.
3. Use only one approved SSH log source (journal or auth log, not both); make sure
   SSH acquisition is correct, not a broad stream of all application/client logs.
   Review bundled SSH parser/collection and scenario revision offline. Test actual
   synthetic logs on disposable host, repeated unexpected-auth events and legitimate
   auth, no actual attack on the VPS. Require expected alerts and zero false positive
   on legitimate fixture; check real volume and latency with bound resource budgets.
4. Confirm no public listener, no external exchange or automated remediation, no
   unrelated work or SSH changes, bounded disk/logs and DB, clean service health,
   restart/replay behavior, data retention, false positives, dropped events,
   and alert-only event normalization through existing SEC-04 path. LAPI alerts
   alone are not a signed off-host evidence trail.
5. Before any live change obtain exact owner approval and tested console and rollback.
   Use the already established C1 access verification and workload health checks.
   If approved later, stop/disable only the newly added agent if failing, preserve
   private logs/DB/evidence, restore its exact configuration/service state and remove
   only reviewed newly introduced dependencies after simulation. Never purge evidence,
   flush firewall, change SSH policy or touch production credentials.

The existing isolated parser test is not proof of native acquisition or time-window
alert threshold, and the preparatory package check is not deployment. Keep all actual
audit observations, identities, addresses and approvals out of GitHub.
