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
auditd_review_approved: false
auditd_install_approved: false
auditd_lab_qualified: false
auditd_console_verified: false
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
present, stop without installation. Record the result privately and then set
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
`augenrules --load` (which may globally clear rules) with eight owned watches
on identity, sudo, SSH and scheduled/service configuration metadata. A pre-start check verifies the exact owned
configuration and rule policy; reconcile checks the actual audit daemon PID.
It verifies no unexpected startup/shutdown rule loader. No blanket execve, secrets paths,
TTY, global -D, immutable policy, forced panic/halt or firewall changes.

After owner approval, apply without check. The daemon should start, own the kernel
audit PID and expose exactly the eight watches. Check locally:
`sudo auditctl -s`, `sudo auditctl -l`, `sudo systemctl is-active auditd`.
Inspect lost/backlog baseline, service CPU/memory and bounded local logs. In the disposable VM create/chmod/remove an inert empty hidden file in a watched
directory (for example `/etc/cron.d/.trigenys-sec02d-test.*`) and verify the
`trigenys_persistence` event with `ausearch` locally, without printing raw records.
Ensure the kernel lost counter did not increase; verify root-only log permissions.
Reboot only the disposable VM once and verify enabled service, exactly eight
rules and no unrelated changes. The hosted VM job cannot test console/reboot. Do not mutate real SSH/identity/service files solely to create an alert.
Raw records can contain process context, and the daemon may also log kernel/PAM
events beyond the eight explicit metadata watches. Never export raw records to GitHub.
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
