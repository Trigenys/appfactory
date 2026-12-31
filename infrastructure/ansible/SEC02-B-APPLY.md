# SEC-02B — operator application and rollback

Candidate, not approval or live qualification. Review this exact commit and green CI,
then exercise the full B1/B2/rollback workflow on disposable Ubuntu 24.04 before host apply.
The playbook assumes the managed `trigenys-admin` key already works, interactive sudo
has been personally verified (fresh session, `sudo -k`, `sudo -v`, `sudo id -u`), and
the provider console has been independently tested. Keep an existing privileged/root
session and console open through every stage. No automated attempt to unlock or obtain
credentials. An inventory using the administrator and strict host-key checking is
required. No CI execution against a VPS. Review all Include/Match contexts and root
automation, X11 dependencies, service health and full SEC-02 gate before approving.

## Local input

From `infrastructure/ansible`, use the reviewed private single-host inventory and an
operator-local variable file (0600, not Git). Replace placeholders with independently
reviewed values; never paste private keys or passwords. Do not fabricate evidence flags.
The backup digest for B2/rollback comes from B1 private output: compare with exact
saved backup over the authorized console. The bits of the two public keys must match;
comments may differ. Root line must be the exact plain Ed25519 line, without options.

```yaml
approved_host_id: "<reviewed inventory host>"
sec02b_action: policy
sec02b_review_approved: false
sec02b_apply_approved: false
sec02b_console_verified: false
sec02b_recovery_session_open: false
sec02b_interactive_sudo_verified: false
sec02b_full_review_completed: false
sec02b_lab_rollback_verified: false
sec02b_fresh_admin_after_reload_verified: false
sec02b_root_denial_verified: false
sec02b_backup_sha256: ""
ssh_root_context: "<user=root,host=...,addr=...,laddr=...,lport=...>"
ssh_admin_context: "<user=trigenys-admin,host=...,addr=...,laddr=...,lport=...>"
admin_public_key: "<reviewed complete public key line>"
root_approved_key_line: "<exact reviewed plain public key line in root file>"
```

All review and recovery gates must be true on evidence before B1/B2 check. Set apply
approval true only for the specific action the owner explicitly authorizes, never
inherit B1 approval for B2 or rollback. Private records should identify exact commit,
inventory, action, backup digest, snapshot, operator, maintenance window and approval.
The playbook cannot independently authenticate these attestations.

```bash
export ANSIBLE_HOST_KEY_CHECKING=True
ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/apply-root-restriction.yml \
  --limit "$HOST_ID" --check --ask-become-pass -e @"$PRIVATE_B_VARS"
```

### B1 — policy only

Use action `policy`. Read-only check validates current configuration, paths, exact
approved key in both locations and CLI candidate. It predicts a backup, two-line
drop-in and reload; cannot prove merged config before writing. The drop-in and
transaction directory must be absent. After explicit B1 approval, remove `--check`;
do not remove the existing root key in this step.

The playbook writes a private root authorization backup
`/var/lib/trigenys-sec02b/root-authorized_keys.before` (0600, root-owned directory
0700), verifies its SHA-256, installs only
`/etc/ssh/sshd_config.d/00-trigenys-root-restriction.conf` with `PermitRootLogin no`
and `X11Forwarding no`. It validates complete `sshd -t`, global and reviewed
root/admin effective settings, checks other admin settings did not change, then
reloads `ssh.service` (never restart). It records a marker only after successful
reload. Validation/reload failure attempts to remove only the exact newly created
drop-in and reload the validated previous config; controller/SSH interruption is
not covered by Ansible rescue.

From independent sessions immediately verify fresh administrator SSH and
password-authenticated sudo, then fresh root-key login is refused (not an existing
multiplexed session). Verify X11 policy and all applicable Match contexts, workload
reachability, and provider console. Capture private backup hash. Keep the original
root/console recovery session open. Stop if any test fails.

### B2 — retire key only

Use `retire_key` and fill `sec02b_backup_sha256` from checked B1 backup, set
post-reload test attestations only after real verification. Repeat `--check`.
After separate approval, remove `--check`. The playbook requires the policy marker,
exact drop-in, effective policy and original backup digest; if key state is not
exactly original or expected post-removal, abort. It removes only the exact reviewed
line matching the administrator's key material; all other bytes are preserved. If
already retired, no key change. It does not reload SSH for a key-file change. If
any unrelated key has changed, stop rather than overwriting. All raw content remains
private. Re-test independent access and record fresh SEC-01 privately.

### Rollback

Separate action `rollback`, with matching original backup digest, explicit approval,
reviewed inventory and surviving access. Check first; then apply if approved. The
playbook verifies that current root key file is either exact backup or exact expected
post-retirement, and that the drop-in is absent or exactly the owned candidate.
It restores original bytes and validates digest, removes only the exact owned
drop-in, checks complete `sshd -t`, then reloads. Keep both recovery paths open,
verify effective policy and fresh authorized access. The private transaction is
retained as evidence; do not reset it automatically or allow another B1 until a
separate reviewed archival/cleanup.

If the administrator is inaccessible or the controller is interrupted, recover via
already-tested provider console or surviving privileged session. Reconcile exact
paths and hashes with private record; never overwrite a drifted key or drop-in.
Only after confirming the backup is root-owned, mode 0600 and exact expected SHA-256,
compare current root key bytes to saved original or exact reviewed post-retirement.
Restore backup atomically with root:root mode 0600 only if that check passes. Confirm
the drop-in exactly equals the two expected lines before removing it. If already
absent, do not remove anything else. Validate `/usr/sbin/sshd -t` before
`systemctl reload ssh.service`. If validation fails, do not reload; reconcile full
config with the reviewed pre-change snapshot from console. Do not disable host-key
checking, reboot, delete unrelated root keys, or change the firewall. Verify fresh
authorized root/admin access and workload health; retain evidence. If the backup is
missing after a partial B1, root keys should be unchanged; review against pre-change
snapshot and do not invent a transaction marker.

This runbook assumes no concurrent configuration writers; preflight/rollback checks
do not prevent privileged third-party races. CI verifies syntax and rejection paths;
real daemon reload, key retirement, session survival and recovery require disposable
Ubuntu and operator qualification. No live host result belongs in GitHub.
