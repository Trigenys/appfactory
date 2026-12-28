# SEC-02 — staged operator change preparation

No live host observations, credentials or change records belong here. This is a generic
candidate runbook. All inventory, SSH contexts, package versions, snapshots, approvals
and logs stay in the operator's private workspace. Every stage is separate; a successful
check is not approval to apply, and no job deploys to an existing host.

RAIDER: reuse the existing account and sudo playbooks, Ubuntu OpenSSH native controls,
[dev-sec baseline references](https://github.com/dev-sec/ansible-collection-hardening),
[CrowdSec](https://github.com/crowdsecurity/crowdsec) and [Linux Audit](https://github.com/linux-audit/audit-userspace).
No wholesale upstream role or package install against an existing host.

## Common gates (repeat before each stage)

- Review exact Git commit and relevant green CI. Derive single-host inventory from the
  Registry; verify SSH host key independently, console/recovery access and fresh baseline.
  Keep an existing independently authenticated session and provider console available.
- Set local shell umask 077 and host key checking; use a local reviewed variable file
  for each lot. The `approved_host_id` must match the one selected `--limit`.
  Check mode flags authorize review only; removing `--check` requires **new owner approval**
  for that exact candidate. Record snapshot, validation, rollback owner and window privately.
- Exercise candidate and rollback on disposable Ubuntu 24.04 first. Confirm representative
  workloads are healthy and no pending production incidents or conflicting operations.
  Stop on failed or skipped critical validation, unexpected change or uncertain recovery.
- After any change: verify new independent SSH, sudo and workloads, collect fresh SEC-01
  privately, compare against baseline; no automatic progression or reboot.

## A — create separate admin, then stage sudo

Reuse `playbooks/bootstrap-admin.yml` and `playbooks/stage-admin-sudo.yml`. The local
bootstrap variable file includes `approved_host_id`, `bootstrap_admin_approved: true`,
and the reviewed Ed25519 public key only. Do not copy the private key or put passwords
in arguments, inventory, Git or logs. A fresh key identity is preferable; confirm it
is available from the approved client. Root policy remains unchanged.

```bash
ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/bootstrap-admin.yml --limit "$HOST_ID" --check -e @"$PRIVATE_BOOTSTRAP_VARS"
```

Review account absence and filesystem state, then after distinct approval run the same
command without check. Initial check cannot predict dependent paths owned by a not-yet-created
user; those tasks are skipped, not tested. Verify new key login from a fresh independent
session with multiplexing disabled. If account is managed already, replay verifies exact
marker and key, rather than overwriting or creating anything; stop on drift.

Set the admin local sudo password interactively through the existing approved root session.
Never enable SSH password authentication. Separately preview sudo using a private variable file
containing `approved_host_id` and `sudo_stage_approved: true`:

```bash
ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/stage-admin-sudo.yml --limit "$HOST_ID" --check -e @"$PRIVATE_SUDO_VARS"
```

After distinct approval apply the sudo stage. Verify `visudo -c`, new admin SSH with
strict host-key checking, `sudo -k`, password-authenticated `sudo -v`, `sudo id -u` = 0;
test that `sudo -n` after invalidating timestamp fails. Test actual administration with
the new identity before closing any root session.

Rollback (root session/console): only undo exact newly created sudo drop-in after comparing
snapshot and validate with `visudo -c`; revoke the staged key and lock the staged account.
For a new account, optional deletion requires separately reviewed ownership, no sessions or
workload dependencies, and retained home/evidence. Do not blindly delete home or other
accounts. For preexisting state, restore exact prior files; no automatic account deletion.
### Interrupted bootstrap: controlled recovery (A only)

The managed marker is deliberately committed last. A failed SSH transport or controller
can leave a newly created account, home, key or ownership directory without its final
marker. This state must fail closed; do not bypass assertions, use `--start-at-task`,
change the approved key, delete the account blindly, or manufacture an ownership marker.

1. Stop the failed play and keep the existing root session and console. Check that the
   previous invocation has ended; no concurrent bootstrap, sudo stage or root restriction.
   Collect private output, exact reviewed commit, pre-change account/group/path snapshot,
   approved public-key fingerprint and task success/failure record. No logs, keys or
   local state in Git. If the pre-change snapshot does not prove the account and paths
   were absent, stop for incident/adoption review; name equality is insufficient.
2. Inspect read-only through root: `getent passwd trigenys-admin`, `id trigenys-admin`,
   `passwd -S trigenys-admin`, account/group membership and sudo policy, sessions and
   running processes by UID. Compare home/shell, UID/GID, lock state, exact key contents
   (compare privately), ownership, permissions, symlinks and marker directory/file
   with the reviewed playbook. Verify any files outside the home, jobs and services
   owned by the UID/GID. Use the snapshot and task log to establish provenance of every
   partial artifact; stop on intervening login, unknown ownership, unexpected access,
   or mismatch. Preserve evidence before any change. Password lock alone does not
   revoke SSH key access.
3. **Preferred recovery: restore the proven pre-change state.** Under a separate owner
   approval and protected console, revoke only the newly staged authorized key (preserve
   a private evidence copy), ensure no active sessions or workload dependencies, and
   undo only the new sudo policy if it exists and is independently proven to belong to
   this attempt; validate sudoers. Archive rather than delete the new home and preserve
   numeric UID/GID, ownership and modes. Remove only the proven new account (no recursive
   home deletion), review any newly created group and residual paths separately, and
   remove only the proven empty ownership directory. If there is any uncertainty, stop.
   A password lock or home move alone is not a complete rollback. Recheck that the
   exact pre-change state is restored, including no residual account or reserved paths.
   Rerun the original bootstrap with `--check`; a new apply requires separate approval.
4. **Alternative if only the final marker is missing:** require independently verified
   provenance for every artifact, exact reviewed identity, locked password, exact
   authorized key, home and .ssh ownership/modes, no extra access, no unexpected
   sudo policy and a root-owned regular 0700 marker directory with no unexpected
   content. Missing/mismatching intermediate artifacts must use rollback or a distinct
   reviewed reconstruction, not this alternative. After explicit owner approval,
   the operator may complete only the final marker in the existing safe directory
   using the exact bytes `trigenys-admin:v1` plus newline, root:root mode 0600,
   no symlink or replacement; verify it immediately. Re-run bootstrap in check mode
   against the same approved key and require zero changes; independently exercise
   the new SSH login, then proceed to sudo only after a new approval.
5. Capture a private recovery record, retained evidence, exact restored/verified
   state, successful fresh access and rollback result. If recovery is incomplete,
   leave SEC-02A blocked; do not restrict root.

The CI interrupted-state fixture only proves that a missing marker cannot silently
adopt an account or grant sudo; it is not a live recovery exercise. Rehearse the
selected recovery path on disposable Ubuntu before production.

## B — deny direct SSH root access and X11 forwarding

See [SEC02-B-APPLY.md](SEC02-B-APPLY.md) for the separate approved policy, key retirement and rollback actions. The application playbook requires tested console and interactive sudo, and retires the exact root key only after fresh post-reload admin validation.

After A has passed, run the full SEC-02 offline review in
[SECURITY-HARDENING-PLAN.md](SECURITY-HARDENING-PLAN.md). An independent root session
and tested provider console must remain available. The private variables include
`approved_host_id`, `root_restriction_review_approved: true`, and the actual reviewed
`ssh_admin_context` / `ssh_root_context` (OpenSSH `-C` values:
user, addr, host, laddr, lport). Contexts and effective configuration remain private.

```bash
ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/inspect-root-restriction.yml --limit "$HOST_ID" --check -e @"$PRIVATE_ROOT_VARS" --ask-become-pass
```

Use the newly verified admin inventory; `--ask-become-pass` prompts locally.
Check validates current SSH syntax and a command-line candidate in two contexts; it
does not test the merged configuration or prove a fresh session. Review all Include
and Match precedence, SSH socket/service configuration and any root SSH automation.
Candidate contains only `PermitRootLogin no` and `X11Forwarding no`. Confirm no approved X11-dependent workflow before applying. Use a separate reviewed drop-in, for example
`/etc/ssh/sshd_config.d/00-trigenys-root-restriction.conf` **only if** confirmed
effective and path absent, root-owned 0644. Never overwrite another policy. Save original
config/ownership/hash privately. In isolated lab test full merged `sshd -t` and
`sshd -T -C` for root/admin and other applicable contexts. After distinct production
approval, repeat before reload of the actual SSH service (not restart); verify fresh
admin key and sudo first, then separate fresh root-key login must be refused. Disable
multiplexing for these tests.

Rollback: from surviving root session or provider console remove only the newly
created drop-in, or restore exact saved state if a separate reviewed change used another
path; validate full `sshd -t`, reload, and verify access independently. If effective
policy is uncertain, stop before reload. Verify effective `x11forwarding no` in every applicable context before and after reload. No closed-root test before admin success.

## C — native SSH anti-bruteforce mitigation, then CrowdSec

Start with native throttling (not IP bans). Review lower `LoginGraceTime` and
`MaxAuthTries` (candidate examples 60 seconds / 4 attempts); preserve existing
`MaxStartups`. Optional `PerSourceMaxStartups` is a concurrent unauthenticated
connection limit, not rate-window blocking; shared NAT and workloads must be evaluated.
Verify approved SSH clients use the intended key with `IdentitiesOnly=yes`, and do
not weaken an existing stricter setting. Private variables: `approved_host_id`,
`ssh_throttle_review_approved: true`, reviewed `ssh_admin_context`,
`ssh_throttle_max_auth_tries`, `ssh_throttle_login_grace_time`,
`ssh_throttle_per_source_max_startups` (keep existing value if supported).
Review only after B is verified:

```bash
ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/inspect-ssh-throttle.yml --limit "$HOST_ID" --check -e @"$PRIVATE_THROTTLE_VARS" --ask-become-pass
```

The preview does not install or reload. Use the same independent SSH transaction and
lab/approval gates as B, but a distinct reviewed drop-in (e.g.
`00-trigenys-ssh-throttle.conf`) and no change to root policy. Rollback removes only
that drop-in, validates full config, reloads and tests access and workload health; do
not remove B's restriction. Actual limits must derive from representative measurements.

CrowdSec repeated-attempt detection is a separate C2 gate. The existing isolated parser
qualification is not an Ubuntu package install qualification. Pin and review host package
and Hub sources, verify no bouncer, inspect package auto-start behavior in disposable
Ubuntu, configure local-only API and disable external signal sharing before first start.
Observe validated synthetic events, false positives, overhead and egress. No active
IP enforcement until an independent, bounded temporary remediation/allowlist trial
with recovery and explicit approval. Rollback stop/disable only newly installed
component, restore exact config/service state and preserve alerts. No firewall flush,
no blanket banning. Official [CrowdSec offline sharing configuration](https://docs.crowdsec.net/u/troubleshooting/configuration/).

## D — auditd package and selective rules

First review the cached candidate with `apt-cache policy auditd` in an approved
session. Verify repository/signature provenance and the exact version, disk reserve,
existing kernel audit state, service and package state; don't refresh indices in a
check run. Private variables: `approved_host_id`, `auditd_plan_approved: true`,
`auditd_package_version`. Run:

```bash
ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/plan-auditd.yml --limit "$HOST_ID" --check -e @"$PRIVATE_AUDITD_VARS"
```

The read-only simulation must propose only reviewed additions, no upgrades/removals.
It does not validate installation or rule compatibility. In disposable Ubuntu, install
the exact reviewed package transaction, record maintainer-script/startup behavior and
baseline `auditctl -s`, `auditctl -l`. After separate approval, install only reviewed
packages; no reboot, no kernel flag change, no unrelated upgrades or firewall changes.
Review bounded disk rotation/reserve and failure policy, events/lost/backlog; require
zero unexplained loss on representative load.

In a subsequent separate rule approval, prefer narrow write/attribute watches on existing
identity, SSH/sudo, cron and systemd configuration paths (e.g. /etc/passwd, /etc/group,
 /etc/sudoers.d, /etc/ssh/sshd_config.d, /etc/cron.d, /etc/systemd/system). Review exact
paths, rule collision and workload volume in private. No blanket execve/TTY auditing,
secret file watches, global delete-all (-D), immutable mode (-e 2), panic policy (-f 2)
or whole STIG ruleset. Native audit records may still contain sensitive context:
root-only local storage, allowlist/redact before export. `augenrules --check` only
detects generated-rule drift; it does not validate rule syntax. Qualify full candidate
and rollback in disposable VM before loading on host. Test with unique harmless file
and exact temporary watch, then remove that specific watch.

Rollback: preserve evidence, undo only newly owned rules and restore the exact
previous config/runtime state with reviewed procedure; verify existing rules remain.
Stop/disable newly installed daemon only if separately approved and safe; never
purge audit logs, globally clear rules or force reboot. Missing kernel support,
immutable existing policy, uncontrolled package changes or unresolved rule conflict
are stop conditions.

Reference: [Ubuntu auditd manual](https://manpages.ubuntu.com/manpages/noble/man8/auditd.8.html).

## Separate follow-ups

Review unnecessary listeners/services, scheduled patches/reboot and
credential rotation as separate changes when applicable. Keep runner access isolation,
remote evidence collection and restoration gates independent. No live results, credentials
or sensitive incident details in PRs/CI, even when a stage passes.
