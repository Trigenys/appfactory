# SEC-02D — narrow Linux Audit deployment (operator-only)

Reuse Ubuntu auditd (https://packages.ubuntu.com/noble-updates/auditd and
https://manpages.ubuntu.com/manpages/noble/man8/auditd.8.html). The expected Noble
amd64 candidate is **1:3.1.2-2.1ubuntu0.1**; do not substitute a new release or
downgrade. If local cached candidate differs, stop and requalify the exact package.

The installation and activation are independent approvals. Use a checked private
inventory and the existing trigenys-admin sudo session, retain console recovery.
Review package origin/maintainer scripts and rehearse on a disposable Ubuntu VM
with an independent kernel and real kernel audit support. Never activate in a
container, even privileged: audit rules are kernel-global. Use the hosted VM
regression job or the operator's disposable VM, not HostBrr. Ensure no concurrent package operation, enough disk, no active
audit policy and workload maintenance window.

Private install vars (review booleans only true after actual verification):

```yaml
approved_host_id: "<reviewed host>"
auditd_package_version: "1:3.1.2-2.1ubuntu0.1"
auditd_target_kind: disposable_lab  # production only with independent owner approval
auditd_kernel_preflight_verified: false
auditd_initial_enabled: -1  # set to privately observed 0 or 1
auditd_initial_failure: -1  # set to privately observed 0 or 1
auditd_review_approved: false
auditd_install_approved: false
auditd_lab_qualified: false
auditd_console_verified: false
auditd_d1_console_exception_approved: false
auditd_d1_owner_risk_accepted: false
auditd_maintenance_verified: false
auditd_transaction_sha256: ""
```

```bash
ANSIBLE_HOST_KEY_CHECKING=True ANSIBLE_PIPELINING=True ansible-playbook \
  -i "$PRIVATE_INVENTORY" playbooks/install-auditd.yml --limit "$HOST_ID" \
  --check --ask-become-pass -e @"$PRIVATE_D_INSTALL_VARS"
```

For the first disposable run, `auditd_target_kind: disposable_lab` permits
qualification without falsely attesting prior lab success. For production set
`production` and require completed independent VM qualification, not inherited
lab flags. The controller must not be CI (the dedicated hosted VM harness scopes
an exception to a synthetic local inventory).
Before **any** install, inspect the kernel with the exact signed archive's
`auditctl` and, if missing, its matching signed `libauparse0t64` dependency
extracted into a root-owned private temporary directory (no install, no untrusted
binary, no package scripts; use a process-local library path only). Confirm `auditctl -s` reports PID 0,
mutable `enabled` 0 or 1, `failure` 0 or 1, and `auditctl -l` shows no rules.
If the binary cannot run, kernel policy cannot be checked, or existing state is
present, stop without installation. Record the result privately, set `auditd_initial_enabled` and
`auditd_initial_failure` to the actual values, and only then set
`auditd_kernel_preflight_verified: true`. Review exact signed APT source and
dependency transaction locally; record the private digest from the check. Obtain separate install approval. Apply without
`--check` using bound digest; no unrelated package upgrades/removals/reboot.
The package is installed with startup inhibition and remains masked. Needrestart
is suspended just for the installation task; pending restarts need a separate
maintenance decision. `auditd` is held at the reviewed version for this pilot
because the persistent helper binds that version. Monitor security notices and
qualify a reviewed upgrade before releasing the hold; do not leave it indefinitely. The playbook
checks PID 0, kernel auditing mutable, no existing rules, and exact version before
writing the ownership marker. If the package stage is interrupted or kernel rules
are already present, do not force activation; review the private transaction and
console state. The package and logs are deliberately not purged on rollback.

Private activation vars:

```yaml
approved_host_id: "<reviewed host>"
auditd_rules_action: activate
auditd_target_kind: disposable_lab
auditd_rules_review_approved: false
auditd_rules_apply_approved: false
auditd_console_verified: false
auditd_d2_owner_risk_accepted: false
auditd_d2_timer_armed: false
auditd_lab_qualified: false
auditd_maintenance_verified: false
```

```bash
ANSIBLE_HOST_KEY_CHECKING=True ANSIBLE_PIPELINING=True ansible-playbook \
  -i "$PRIVATE_INVENTORY" playbooks/manage-auditd-rules.yml --limit "$HOST_ID" \
  --check --ask-become-pass -e @"$PRIVATE_D_RULE_VARS"
```

The helper verifies root-owned package transaction, masked service, mutable empty
kernel policy (no `failure=2` panic), local log path/rotation (maximum 512 MiB
configured rotation plus at least 1 GiB free), no network listener or active
remote/dispatcher plugin. Stock `log_group=adm` is normalized to `root` only
within approved activation, with a private original configuration backup, exact
hash and root-only log directory/files. Other group values are refused.
If stock package log policy differs, stop and review it rather than overriding
or reducing retention blindly. Activation writes only a dedicated persistent
helper and systemd drop-in. The drop-in replaces the package's default
`augenrules --load` (which may globally clear rules) with owned watches
(see "Watched surfaces" below). A pre-start check verifies the exact owned
configuration and rule policy; reconcile checks the actual audit daemon PID.
It verifies no unexpected startup/shutdown rule loader. No blanket execve, secrets paths,
TTY, global -D, immutable policy, forced panic/halt or firewall changes.

After owner approval, apply without check. The daemon should start, own the kernel
audit PID and expose exactly the planned rules (`watch_count` in the check). Check locally:
`sudo auditctl -s`, `sudo auditctl -l`, `sudo systemctl is-active auditd`.
Inspect lost/backlog baseline, service CPU/memory and bounded local logs. In the disposable VM create/chmod/remove an inert empty hidden file in a watched
directory (for example `/etc/cron.d/.trigenys-sec02d-test.*`) and verify the
`trigenys_persistence` event with `ausearch` locally, without printing raw records.
Ensure the kernel lost counter did not increase; verify root-only log permissions.
Reboot only the disposable VM once and verify enabled service, the same
rules and no unrelated changes. The hosted VM job cannot test console/reboot. Do not mutate real SSH/identity/service files solely to create an alert.
Raw records can contain process context, and the daemon may also log kernel/PAM
events beyond the explicit owned rules. Never export raw records to GitHub.
This is not exhaustive process monitoring or a guarantee of forensic integrity.

Rollback: set action `rollback`, review its own --check, obtain separate approval
before apply. The helper removes only exact owned watches, verifies daemon PID
ownership and absence of unrelated rules, disables/stops and masks only the added
auditd service, restores previous mutable kernel enable state, removes owned
helper/drop-in only after checking their hashes. Retain package, audit logs, hardened log permissions/config and private original
config backup/evidence/transaction. Rollback replay verifies exact masked,
inactive, empty kernel state and returns no change. Reactivation is refused from
this terminal state; use a separately reviewed fresh transaction. Do not reuse an old ownership record as an install
approval. Activation failure attempts the same guarded rollback; if incomplete or
ownership drift occurs, use console and review state. Do not clear all rules,
reboot, purge package, delete logs, disable auditing of unrelated workloads or
override kernel immutability. The private transaction directory must be archived
under separate review before any new deployment.

## Watched surfaces and upgrading an active installation

Eight mandatory watches (identity, sudo, SSH server configuration, `/etc/cron.d`,
`/etc/systemd/system`) must exist and be root-owned, or auditd does not start. The
others are optional: a path is watched when its parent exists and no component is a
symlink, including when the leaf does not exist yet, so that its creation is seen.

| Key | Paths |
|---|---|
| `trigenys_identity` | `passwd`, `group`, `shadow`, `gshadow` |
| `trigenys_privilege` | `sudoers`, `sudoers.d`, `pam.d` |
| `trigenys_ssh` | `sshd_config`, `sshd_config.d` |
| `trigenys_authkeys` | `~/.ssh` of root and each account under `/home` (uid 1000 and above) |
| `trigenys_persistence` | crontabs, `cron.*`, `/var/spool/cron`, system and user units, linger, `rc.local`, `update-motd.d`, `~/.config/systemd` |
| `trigenys_preload` | `ld.so.preload`, `ld.so.conf`, `ld.so.conf.d` |
| `trigenys_profile` | `profile`, `profile.d`, `bash.bashrc`, `environment`, account shell profiles |
| `trigenys_modules` | module configuration, plus module load or unload by a login session |
| `trigenys_binaries` | `/usr/local/bin`, `/usr/local/sbin` |
| `trigenys_audit` | `/etc/audit`, `/usr/local/libexec`, the evidence sender configuration |
| `trigenys_runner` | `runsvc.sh`, `svc.sh`, `.env`, `.path`, `.runner`, `.credentials*` of each self-hosted runner |

Home directories are not watched recursively (CI workspaces would flood the log).
Before installing or upgrading, create any missing `~/.ssh` (mode 0700, owned by the
account): a directory created later is only recorded as created until auditd is next
restarted. An account added later is watched after `upgrade` is run again. Custom
`AuthorizedKeysFile` locations are not covered.

Runner directories are read from `WorkingDirectory` in
`/etc/systemd/system/actions.runner.*.service`; run `upgrade` again after adding a runner.
Only the fixed files above are watched: `bin`, `externals` and the work directory are not.
A runner self-update rewrites `runsvc.sh` and is recorded too, so a `trigenys_runner`
event is a record to read, not a verdict. Telling an update from a job is left to the
runtime sensor.

`upgrade` moves an active installation to the current helper and rules without
restarting auditd; `revert` restores the previous helper, state and rules. Both take
`--check`. A failed upgrade reverts itself; an interrupted one is completed by running
it again, or undone with `revert`. Do not reboot between an interruption and the
rerun: the pre-start check refuses a half-written installation. `rollback` still
removes the whole installation and is not the way to undo an upgrade.

## Interrupted installation and durable ownership recovery

Before APT, the playbook writes the exact simulation lines, package set and
preinstall kernel baseline into the private plan, fsyncs the plan and directories,
and publishes a durable seal while auditd is masked. The final installed marker
is published atomically only after the exact installed versions, clean dpkg,
hold, unchanged kernel baseline, effective inactive mask and absence of the
temporary startup guard have been verified. The affected filesystems and marker
file/directory are synced before success. This does not prove hardware power-loss
durability on the production disk; qualify with independent VM power cuts before
production and retain this limitation even after lab qualification.

If installation completed but the marker is missing or empty, use the separate
`playbooks/recover-auditd-install.yml` with the same private inventory and exact
original `auditd_transaction_sha256`; require review
(`auditd_recovery_review_approved: true`), console or the D1-only owner risk
exception, and maintenance approval, then
`--check` before granting `auditd_recovery_approved: true` for the separate apply.
Use the same target-kind and lab qualification rules as D1. Recovery never
installs or configures packages, changes kernel rules, starts a service, or
overwrites a nonempty invalid marker. It requires the sealed plan, exact package
versions, hold, clean dpkg, original kernel baseline, mask and no activation
artifacts or policy guard. A legacy unsealed plan cannot be adopted by this
helper; preserve evidence and rebuild the disposable VM or obtain a separately
reviewed legacy recovery plan. Do not fabricate a seal/marker.

If power was lost during dpkg, use the tested console or an available authorized
administrative session if the owner accepted the D1-only risk, keep the auditd mask, and
inspect dpkg state plus private sealed plan. Do not run unattended repair or
blindly remove `/usr/sbin/policy-rc.d`. Confirm there is no ongoing APT/dpkg
operation, that every unfinished package belongs to the sealed exact transaction,
and that versions match. A separate approved console recovery may configure
**only the planned pending package names** with needrestart suspended and the
exact temporary startup guard still in place. Do not use global
`dpkg --configure -a` if any unrelated pending package exists. If dependencies
or state differ, stop and review rather than force repair. A preexisting policy
guard is refused before D1; only remove a leftover guard after independently
verifying it is the exact temporary file generated by the pinned Ansible apt
module, root-owned and not a symlink, with no unrelated policy or backup. Sync
its parent directory, verify clean dpkg, inactive mask and empty kernel rules,
hold the exact auditd version, then run the recovery playbook as above.
A forgotten startup guard would inhibit subsequent unrelated service starts.

If activation was interrupted after writing the exact owned drop-in but before
lifting the mask, rollback check and apply now accept the existing /dev/null
mask only with no active audit daemon and no foreign policy. The mask remains
in place throughout. Foreign masks/units are refused before touching any rules.
Other incomplete or mismatched ownership state requires console review; do not
remove evidence to bypass guards.

## Console recovery for partially written activation or rollback artifacts

The helper intentionally refuses incomplete or foreign ownership layouts. In
particular, `foreign auditd override` can mean an empty directory created by
this transaction, not necessarily an external override. Do not interpret the
message alone as evidence of an intrusion. The following are conservative
manual recovery decision points, not an automatically qualified repair.
Rehearse the applicable repair on a disposable VM before using it on production.

From the tested console, with no concurrent Ansible, auditd or package
operation, first preserve a private root-only copy of the transaction directory,
audit configuration, unit/drop-in/helper metadata and any audit logs; record
hashes and timestamps locally. Inspect symlinks with lstat/readlink, not by
following them. Confirm all of the following before any filesystem repair:

- The sealed install plan and installed marker belong to this transaction.
  Compare the reviewed package version, digest and original kernel baseline.
- The exact local mask points to `/dev/null`, systemd reports masked and inactive
  (MainPID 0), and no enablement or additional runtime/vendor override exists
  beyond the reviewed stock unit and any exact owned artifact.
- `auditctl -s` has PID 0, enabled and failure match the original private
  baseline, and `auditctl -l` has no rules. If not, stop; this procedure is
  not a way to clear rules or stop another daemon.
- Remaining files have expected root ownership, mode, type and link count.
  Verify any complete helper against the exact reviewed source and
  `rules.json` hash, the drop-in against `DROPIN_BYTES` in that helper and
  the state hash, and the configuration against the recorded before/after
  hashes. No unexpected entry or symlink is acceptable.

Classify the interruption before requesting a separate repair approval:

1. **Early activation, before the complete original config backup.** The
   ownership state or backup may be absent, empty or incomplete. If there
   are no helper/drop-in artifacts and the unchanged config and install
   baseline can independently be proven, keep the mask and preserve every
   partial file. When a valid `rules.json` exists, a missing/incomplete
   backup may only be restored from independently verified original bytes
   matching `config_before_sha256`; archive the incomplete file first,
   write the verified backup as root:root 0600 and fsync file and parent.
   A missing/corrupt state or unprovable original config is not permission
   to invent either file. Escalate for a separately reviewed fresh
   transaction/recovery plan; do not retry activation over partial state.
2. **Activation between helper creation and completed drop-in.** A helper
   or its drop-in directory can be only partly present. Do not create a
   missing executable or drop-in merely to satisfy the rollback guard.
   If the state and backup are valid and the mask, kernel and unit checks
   above hold, separately review removal of only demonstrably owned
   remaining activation artifacts, retaining the configuration, backup,
   state, logs and package. A partial file without independently established
   provenance is a stop condition, not permission to remove it.
3. **Rollback after removal of the drop-in but before removal of its
   directory.** The guarded rollback now resumes this layout, including after
   deletion of the helper. It verifies the exact mask, stopped service,
   original kernel enable/failure baseline, zero rules, root-owned empty
   drop-in directory, valid ownership state/backup and the exact helper hash if
   it remains. A foreign entry, helper/unit drift or different kernel state
   is still refused; live configuration drift alone does not block cleanup. Run rollback --check then the
   separately approved apply; expect a no-change replay. The directory is
   removed only after systemd reload and inactive-state verification.
   Preserve the state, backup, hardened log policy and logs.

For approved manual cleanup in case 2 (or separately reviewed recovery if case 3 refuses), remove only individually verified paths
and fsync affected parent directories; reload systemd while the verified
mask remains intact. Confirm the mask, inactive service, original kernel
baseline and no rules again. With valid `rules.json` and original config
backup and neither helper nor drop-in directory present, run the existing
rollback playbook in check mode, then separately approved apply; the expected
terminal replay is no change. If the check refuses, stop and retain evidence.
No global audit rule changes, package purge, log deletion, unmask, or creation
of fabricated markers is authorized by this section.

## A damaged temporary package startup guard

A power cut can leave `/usr/sbin/policy-rc.d` zero-length, even if it has
executable mode. Do not assume an empty executable denies service starts:
the documented denial status is 101, and empty-file behavior was not tested.
See https://manpages.debian.org/trixie/init-system-helpers/invoke-rc.d.8.en.html.
The auditd mask is an independent safeguard, not protection for other services.

Keep the mask and suspend all package operations. Preserve the guard's
metadata and bytes and verify that it was absent before the sealed
transaction, belongs exclusively to the interrupted install, and is not a
symlink or replacement for an unrelated policy. An empty file alone cannot
establish ownership. If provenance is established, a separately reviewed
console repair may restore the exact temporary guard bytes and permissions
from the pinned Ansible module (not guessed content), fsync file and parent,
and verify the guard returns 101 in a disposable test before resuming the
approved exact pending-package repair above. If provenance is uncertain,
stop for review; never overwrite/delete an unknown policy. After clean dpkg,
remove only the verified transaction guard, sync the directory, recheck the
mask, package hold and kernel baseline, then use the sealed-plan recovery
playbook. This damaged-guard repair has not been qualified on a live host.

## Production admission (read-only before D1)

Use the exact qualified code, pinned Ansible environment and reviewed private
inventory. No live results, addresses, raw logs or private variables belong
in source control or PR comments.

- Verify the provider console independently of SSH; log in as the authorized
  operator and confirm sudo access, or use the explicit D1-only exception below.
  Keep SSH open. Do not reboot or stop SSH on production for this test.
- Confirm Ubuntu 24.04 amd64, independent kernel (not a container), healthy
  existing SSH/CrowdSec/monitoring, no failed units, adequate disk and memory,
  synchronized time and no concurrent apt/dpkg operation. Verify clean dpkg
  and the absence of all paths rejected by the install playbook, including
  `policy-rc.d` (even an empty file or dangling symlink).
- From the exact signed package archive, use the read-only `auditctl -s` and
  `-l` preflight described above. Verify no daemon/rules and record actual
  enabled/failure values; do not infer them from the VM.
- Review APT candidate and exact simulation locally, then run D1 `--check`
  only with `auditd_install_approved: false`. Bind the **production** digest
  to the private vars file; do not reuse a lab digest or package count.
- Return only a private go/no-go summary to the owner. Separate explicit D1
  approval is required before removing `--check`. After D1 confirm the
  package is held, correctly masked with PID 0 and no rules, and D1 marker
  and seal are intact. D2 has its own simulation and owner approval; neither
  lab qualification nor production preflight grants permission to activate.

### D2 confirmed-commit admission alternative (production only)

The default tested-console route remains available. Without a tested console,
a production owner may accept the residual risk of D2 explicitly using
`auditd_d2_owner_risk_accepted: true` while keeping
`auditd_console_verified: false`. For an actual activation, the operator's
production wrapper must also set `auditd_d2_timer_armed: true` only after
verifying the independently qualified persistent confirmed-commit timer is
enabled, active and unexpired for the exact helper, before invoking the
playbook. These are truthful operator attestations, not a timer installed or
verified by Ansible. Use the single activation/rollback serialization and
post-activation fresh SSH confirmation from the qualified wrapper. If the
timer is absent or expired, do not activate. The 15-minute deadline remains
independent of Ansible and the management connection.

Check mode (including activation simulation) and rollback do not require an
armed timer; without console they still require the production D2 risk
acceptance. This allows recovery even after the timer has fired or been
removed. All existing target, lab qualification, review, maintenance and
separate apply approval requirements remain unchanged. The no-console
alternative is not available for disposable lab inventory and is not satisfied
by D1 risk flags. The timer does not repair general network/firewall failure
or a damaged package database.

### D1-only exception to prior console login

The default remains a verified independent console. For production D1 and
D1-only install ownership recovery, the owner can explicitly accept the risk
of having neither a tested console nor a confirmed provider recovery path.
Set `auditd_console_verified: false`,
`auditd_d1_console_exception_approved: true` and
`auditd_d1_owner_risk_accepted: true` only after that specific owner decision.
Record privately the host, reviewed transaction, date, maintenance window,
and acceptance of potentially prolonged downtime or complete reinstall/data
loss if SSH becomes unavailable. This is risk acceptance, not a claim that a
recovery mechanism has been verified. No provider confirmation is required.
The exception is not itself permission to reinstall or destroy anything.

All other admission controls and the distinct install approval remain required.
Run a fresh D1 check against the exact code and actual host with no install
approval, then confirm the current package plan and no active package operation
immediately before apply. Keep SSH open; no forced reboot. Verify mask, inactive
daemon, empty policy, exact held package, sealed marker, healthy SSH and existing
services afterward. If installation is interrupted and a working authorized
administrative connection remains, the same exception may be used in
`recover-auditd-install.yml` with its separate review, check and recovery apply
approval. It does not create access if SSH is lost and does not authorize
package repair automatically. Neither these flags nor D1 approval authorize D2
or D2 rollback. D2 requires its own console or the separately qualified
confirmed-commit admission alternative above.

### Configuration drift during rollback

Boot/activation still checks the exact configuration hash. Rollback verifies the
owned package/state/backup, unit, helper and actual kernel policy, but does not
require the live auditd configuration to match the activated hash. It neither
reads for authorization nor restores, deletes, or recreates the live config.
Preserve any modified configuration as evidence; investigate before any later
activation. Foreign rules, unit/helper drift or unsafe kernel state still refuse
rollback. The D2 watchdog must report such refusals, not bypass them.
