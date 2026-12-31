# SEC-02C1 — native limits, staged application and console rollback

This generic candidate does not authorize or record any real host change. Keep all
addresses, SSH contexts, local identity paths, evidence, inventory and audit results
private. No IP lists, firewall rules, bouncers, agent installation or external sharing.
It reuses Ubuntu OpenSSH controls and the SEC-02B transaction pattern.

## Policy and limits

- `MaxAuthTries` limits authentication attempts **within a single connection**, not
  the number of legitimate connections over a time window.
- `LoginGraceTime` limits time spent unauthenticated. Start with the existing value
  where supported; optionally review 90 or 60 seconds only after measuring actual
  handshake times, especially the Windows/WSL client. Example candidates: 4 attempts
  and 120 seconds if existing settings are no stricter.
- Neither `MaxStartups`, `PerSourceMaxStartups`, `MaxSessions`, nor other
  capacity/penalty settings are changed. Never introduce a per-IP limit or ban in C1.
  Existing server/provider resource limits, concurrent unauthenticated load and
  network failures can still deny connections; no absolute lockout-free guarantee.
- Require one intended key and `IdentitiesOnly=yes`; a client offering many keys
  can hit MaxAuthTries even if the correct key is loaded. Verify actual ssh client
  configuration and the operator's representative Ansible workload.
- The native settings are not time-window brute-force detection. CrowdSec detection
  (existing lab parser, no bouncer) remains a separate C2 qualification.

See [Ubuntu Noble sshd_config](https://manpages.ubuntu.com/manpages/noble/man5/sshd_config.5.html).
Do not weaken a stricter existing limit. If both values are already effective,
the playbook does nothing.

## Preflight and private variables

Run as the verified `trigenys-admin` via the existing strict host-key inventory,
with interactive sudo. Test the provider console and retain an independent privileged
session; verify completed SEC-02B (root SSH denied, X11 off), service health, all
Include/Match contexts and backup/rollback in disposable Ubuntu. Capture actual
pre-change config snapshot privately; the transaction stores hashes, not a full
backup. Record evidence before enabling flags. No approval may be inherited.

Private variable file (0600, never Git):

```yaml
approved_host_id: "<reviewed host identifier>"
sec02c_action: apply
sec02c_review_approved: false
sec02c_apply_approved: false
sec02c_console_verified: false
sec02c_recovery_session_open: false
sec02c_lot_b_verified: false
sec02c_interactive_sudo_verified: false
sec02c_operator_identity_verified: false
sec02c_baseline_burst_verified: false
sec02c_lab_rollback_verified: false
sec02c_record_sha256: ""
ssh_root_context: "<reviewed root connection context>"
ssh_admin_context: "<reviewed administrator connection context>"
ssh_throttle_max_auth_tries: 4
ssh_throttle_login_grace_time: 120
```

Use real private OpenSSH `-C` contexts with user, addr, host, laddr, lport, and
review other applicable contexts separately. Remove any obsolete
`ssh_throttle_per_source_max_startups` variable: passing it now fails closed.
Only true evidence may turn gate flags true. The playbook cannot authenticate
operator attestation flags itself.

## Legitimate burst qualification — before/after (operator local)

Use the actual authorized local client and a reviewed private SSH config alias
pointing to the owned host. Confirm strict known-hosts, existing approved agent,
explicit identity and that `ssh -G` reports one identity. The alias must not set
`IdentityFile` in addition to `--identity`; also check inherited matching `Host *`,
`Include` and other matching rules. OpenSSH accumulates identity entries, so `-i`
does not replace them. Use an isolated reviewed alias/config with no additional
`IdentityFile` and let `--identity` supply the single path. Do not pass an address,
password or private key contents to this script; the identity path is local,
prefer the public key path for agent selection where supported. For the Windows
client use its actual executable and client-native identity path. For baseline,
after reload and after rollback use the same parameters and workload conditions.

```bash
python3 tools/qualify-ssh-burst-local.py \
  --ssh-client "$PRIVATE_SSH_CLIENT" \
  --identity "$PRIVATE_IDENTITY_PATH" \
  --alias "$PRIVATE_SSH_ALIAS" --count 40 --parallel 4 \
  --approved-owned-host
```

This runs only authenticated `true` commands against an explicitly approved owned
host, strict host key, no multiplexing, no password attempts or retries. It runs
bounded batches, stops launching after any failed batch, and emits only aggregate
counts and elapsed seconds. It refuses CI. Choose concurrency against the observed
existing concurrent-capacity and workload reserve; start lower if necessary. Require
zero failures, all 40 (or reviewed representative count 20–60) within 120 seconds,
and record aggregate and client configuration privately. If even baseline fails,
do not apply. Also run the actual representative Ansible read-only `--check`
workload from the intended client, with `--ask-become-pass` and approved pipelining,
before and after. Do not test invalid SSH logins or attempt to saturate the host.
Test again with a fresh admin login and interactive sudo. Any new refusal, timeout,
health regression or unexplained delta is a rollback/no-go, not a reason to increase
limits blindly. A synthetic burst is not proof under all attack conditions.

## Check and application

```bash
export ANSIBLE_HOST_KEY_CHECKING=True
ANSIBLE_PIPELINING=True ansible-playbook -i "$PRIVATE_INVENTORY" \
  playbooks/apply-ssh-throttle.yml --limit "$HOST_ID" --check \
  --ask-become-pass -e @"$PRIVATE_C_VARS"
```

Check validates exact target, current config, CLI preview, and refuses weakening.
It does not write a file or prove merged policy. With action `apply`, remove
`--check` only after distinct owner approval of the exact commit/candidate and after
test gates. New candidate:
`/etc/ssh/sshd_config.d/00-trigenys-ssh-throttle.conf`, two lines only, root:root
0644. It must be absent for a fresh transaction. Record directory
`/var/lib/trigenys-sec02c` root:root 0700; `baseline.json` 0600 records the hash of
the exact candidate and sorted effective policy hashes before change. Save its
SHA-256 privately for replay/rollback. The playbook validates full merged `sshd -t`,
compares global/root/admin effective options except the two approved limits, verifies
root/X11 denial and key-only policy, then reloads `ssh.service` (never restart).
No new concurrency settings, service, firewall, bans or addresses. It marks success
after reload; on caught failure it removes only its exact new drop-in, confirms
original full effective policy and reloads. Controller failure may require console
recovery. A replay with the bound record and exact candidate does not reload or write.
A partial transaction without a committed marker requires review/rollback.

Run fresh login, sudo, burst, representative Ansible checks and service health after
reload. Maintain the existing session and console until all checks succeed.

## Rollback

In the private variable file use `sec02c_action: rollback` and exact
`sec02c_record_sha256` from application. Keep the two original candidate values,
same contexts and independent recovery attestations. Run the same `--check`
command; remove check only after explicit rollback approval. It verifies transaction
integrity, exact owned candidate and absence of unrelated effective-policy drift,
removes only lot C's drop-in, verifies restored full effective policy matches
baseline, then reloads. It retains transaction evidence. On failure it attempts to
restore the exact pre-rollback candidate and validate before reload; otherwise
stop and use console. No automatic cleanup/re-application, no change to lot B.
Test fresh access, sudo, burst and workload health again.

### Emergency console procedure (if SSH is unavailable)

Use the already-tested provider console or retained privileged session. Keep it
open. Check the exact C drop-in and private transaction record; compare their
SHA-256 values with the prior private record and reviewed two-line candidate,
check root ownership, modes and no symlinks. If they mismatch, stop and review
from console; do not remove another policy. If exact and the private recovery
destination does not exist, move just this file out of the Include directory:

```bash
sudo sha256sum /etc/ssh/sshd_config.d/00-trigenys-ssh-throttle.conf
sudo sha256sum /var/lib/trigenys-sec02c/baseline.json
# Only after independent comparison and rollback approval:
sudo test ! -e /var/lib/trigenys-sec02c/console-restored.conf && \
sudo test ! -L /var/lib/trigenys-sec02c/console-restored.conf && \
sudo mv --no-clobber -T -- /etc/ssh/sshd_config.d/00-trigenys-ssh-throttle.conf \
  /var/lib/trigenys-sec02c/console-restored.conf
sudo /usr/sbin/sshd -t
# Only if syntax AND privately compared effective policy match pre-change:
sudo systemctl reload ssh.service
```

Do not proceed if any step fails; if the drop-in was already absent, inspect the
baseline before reload, do not move other files. If restored config fails syntax
or effective review, restore exact moved file to original path only after checking
path absence, and validate before any reload; escalate in console if uncertain.
Do not delete SEC-02B's root restriction, restore root keys, alter firewall,
enable password SSH, or restart SSH. Verify independent new admin login and sudo,
then repeat bounded burst and health checks. Keep local evidence and no public IPs.

This playbook's CI covers syntax, denied gates and offline harness tests only.
Successful real apply, rollback, fault rescue and representative burst still need
disposable-host and operator qualification. No actual host result in this repository.
