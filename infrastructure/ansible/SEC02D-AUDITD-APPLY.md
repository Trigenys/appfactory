# SEC-02D — narrow Linux Audit deployment (operator-only)

Reuse Ubuntu auditd (https://packages.ubuntu.com/noble-updates/auditd and
https://manpages.ubuntu.com/manpages/noble/man8/auditd.8.html). The expected Noble
amd64 candidate is **1:3.1.2-2.1ubuntu0.1**; do not substitute a new release or
downgrade. If local cached candidate differs, stop and requalify the exact package.

The installation and activation are independent approvals. Use a checked private
inventory and the existing trigenys-admin sudo session, retain console recovery.
Review package origin/maintainer scripts and rehearse on a disposable Ubuntu VM
with real kernel audit support; lab Docker without CAP_AUDIT_CONTROL is not a
runtime substitute. Ensure no concurrent package operation, enough disk, no active
audit policy and workload maintenance window.

Private install vars (review booleans only true after actual verification):

```yaml
approved_host_id: "<reviewed host>"
auditd_package_version: "1:3.1.2-2.1ubuntu0.1"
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

Review exact signed APT source and dependency transaction locally; record the
private digest from the check. Obtain separate install approval. Apply without
`--check` using bound digest; no unrelated package upgrades/removals/reboot.
The package is installed with startup inhibition and remains masked. The playbook
checks PID 0, kernel auditing mutable, no existing rules, and exact version before
writing the ownership marker. If the package stage is interrupted or kernel rules
are already present, do not force activation; review the private transaction and
console state. The package and logs are deliberately not purged on rollback.

Private activation vars:

```yaml
approved_host_id: "<reviewed host>"
auditd_rules_action: activate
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
kernel policy, private local log path/rotation (maximum 512 MiB configured rotation
plus at least 1 GiB free), no network listener or active dispatcher plugin.
If stock package log policy differs, stop and review it rather than overriding
or reducing retention blindly. Activation writes only a dedicated persistent
helper and systemd drop-in. The drop-in replaces the package's default
`augenrules --load` (which may globally clear rules) with eight owned watches
on identity, sudo, SSH and scheduled/service configuration metadata. It verifies
no unexpected startup/shutdown rule loader. No blanket execve, secrets paths,
TTY, global -D, immutable policy, forced panic/halt or firewall changes.

After owner approval, apply without check. The daemon should start, own the kernel
audit PID and expose exactly the eight watches. Check locally:
`sudo auditctl -s`, `sudo auditctl -l`, `sudo systemctl is-active auditd`.
Inspect lost/backlog baseline, service CPU/memory and bounded local logs. In the
disposable VM exercise a unique harmless temporary file and exact temporary watch;
remove that watch afterwards, verify existing rules and successful local event
search. Do not mutate real SSH/identity/service files solely to create an alert.
Raw records can contain process context; never export them unredacted or to Github.

Rollback: set action `rollback`, review its own --check, obtain separate approval
before apply. The helper removes only exact owned watches, verifies daemon PID
ownership and absence of unrelated rules, disables/stops and masks only the added
auditd service, restores previous mutable kernel enable state, removes owned
helper/drop-in only after checking their hashes. Retain package, audit logs and
private evidence/transaction. Do not reuse an old ownership record as an install
approval. Activation failure attempts the same guarded rollback; if incomplete or
ownership drift occurs, use console and review state. Do not clear all rules,
reboot, purge package, delete logs, disable auditing of unrelated workloads or
override kernel immutability. The private transaction directory must be archived
under separate review before any new deployment.
