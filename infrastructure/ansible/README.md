# Existing VPS adoption — phase 1

RAIDER: Adopt Ansible built-ins rather than implement a remote execution engine.
Upstream: https://github.com/ansible/ansible (GPL-3.0); dependency range is provisional until qualification and reproducible locking.

Project Registry remains canonical for host identity. An operator supplies a local inventory derived from the reviewed registry; no duplicate addresses or keys are committed. Use an independently verified SSH host key, an authorized local identity and SSH agent as needed. Never disable host key checking. No credentials in inventory committed to Git.

This playbook only gathers facts and runs read-only commands (Ansible may create temporary remote module files). No package installation, firewall changes, privilege escalation, service restarts or migration. Run against HostBrr only, not OVH. The existing root identity is temporary; the next reviewed phase establishes and tests a non-root administrator before restricting root.

From this directory, in a Python virtual environment with Python 3.11+:

```sh
python -m pip install -r requirements.txt
ansible-playbook -i /path/to/local-inventory.yml playbooks/adopt-audit.yml --syntax-check
ANSIBLE_HOST_KEY_CHECKING=True ansible-playbook -i /path/to/local-inventory.yml playbooks/adopt-audit.yml --limit trg-hostbrr-01 --check
```

Acceptance: one explicitly selected host, Ubuntu 24.04, cgroups v2, no failed units; compare observed resources against registry. Output is operator-local, not a public CI artifact. This is not a security certification or permission to deploy workloads. SSH host key verification, firewall, non-root access, unattended upgrades and private networking remain separate gates.

Rollback: no persistent configuration is intended; stop the audit on failure. No automatic apply or CI deployment is introduced.

## Windows/WSL operator compatibility

Prefer a clean checkout on the WSL filesystem. If intentionally using the Windows
OpenSSH client and its existing authorized agent, use locally reviewed inventory
variables, for example:

```yaml
ansible_ssh_executable: /mnt/c/Windows/System32/OpenSSH/ssh.exe
ansible_ssh_transfer_method: piped
ansible_ssh_use_tty: false
ansible_ssh_common_args: '-o StrictHostKeyChecking=yes'
```

Confirm the executable, existing key/agent and trusted host-key store from the actual
client; do not copy keys or disable verification. Check and preserve appropriate SSH
connection and sudo behavior separately. The piped transfer avoids relying on WSL's
SFTP/SCP paths with a Windows SSH client. For compatible operator sessions, enable
Ansible pipelining per invocation to reduce SSH round trips:

```bash
ANSIBLE_PIPELINING=True ANSIBLE_HOST_KEY_CHECKING=True ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/adopt-audit.yml --limit "$HOST_ID" --check
```

Pipelining is optional; keep host-key verification and the approved identity. Validate
`become` and interactive sudo independently before applying any change; if a privilege
escalation or TTY policy is incompatible, disable pipelining for that invocation rather
than weakening sudo/SSH policy. See the [Ansible SSH connection documentation](https://docs.ansible.com/projects/ansible/latest/collections/ansible/builtin/ssh_connection.html).
Store inventory privately. Use
`git ls-files --eol` to inspect line endings; the root .gitattributes enforces LF
for Unix scripts and Ansible inputs. For an older checkout with CRLF, use a fresh
clean checkout of the reviewed commit (preserve any uncommitted changes first).
Never run the wrapper from an unreviewed or modified checkout.

## SEC-01: security observation (issue #328)

RAIDER: use existing Linux/Ansible inspection primitives; assess [Lynis](https://github.com/CISOfy/lynis) and [its Ansible integration](https://github.com/CISOfy/lynis-ansible) for deeper reviewed checks instead of reinventing a host scanner. No agent installed during adoption.

Run locally with a reviewed inventory and verified host key. Operator explicitly selects one host; no privilege escalation is introduced. Existing root access, if used, must already be authorized. Ansible transfers a temporary script; this is not forensic acquisition.

```sh
ansible-playbook -i /path/to/local-inventory.yml playbooks/audit-security.yml \
  --limit trg-hostbrr-01 --check \
  -e approved_host_id=trg-hostbrr-01 -e security_audit_approved=true
```

The output contains allowlisted observations of global SSH settings, wildcard listener ports (not actual exposure), local firewall visibility, auditd kernel status, clock sync, selected service states and persistence-directory counts. Unknown is not success. No raw service logs, process arguments, keys, client data or IPs are intentionally emitted. Keep output private; do not attach real VPS output to GitHub. A compromised host may forge observations. No security compliance verdict; provider firewall, Docker exposure/privileges, account/SSH Match contexts, integrity and remote evidence remain to be reviewed. Do not change production settings based solely on this report.

### Security qualification increments (offline only)

- [SEC-02 hardening review](SECURITY-HARDENING-PLAN.md) and [staged operator change preparation](SEC02-STAGED-HARDENING.md)
- [SEC-03 detector qualification](SECURITY-DETECTOR-QUALIFICATION.md)
- [SEC-04 evidence integrity](SECURITY-EVIDENCE-OFFLINE.md) and [evidence contract](SECURITY-EVIDENCE-CONTRACT.md)
- [SEC-07 security-first admission](SECURITY-ADMISSION.md)

These are offline reference controls, not a live hardening rollout, detector deployment, authenticated evidence pipeline, or an active IRO integration. Qualification and human review remain required.

### Further SecOps offline qualification

- [SEC-04 off-host transport and continuity](SECURITY-EVIDENCE-DELIVERY.md)
- [SEC-05 isolated decoy review](SECURITY-DECOY-QUALIFICATION.md)
- [SEC-06 incident response and custody](SECURITY-INCIDENT-RESPONSE.md)
- [SEC-08 controlled exercises](SECURITY-EXERCISES.md)

All eight SEC workstreams now have reference deliverables, not operational qualification. Next gate: reproducible isolated lab deployment of reviewed upstream tools, independent authenticated collector/storage and recovery tests; no production change before measured qualification and explicit review.

### Upstream laboratory qualification

[Disposable testing laboratory](lab/README.md): pinned candidate upstream tools, synthetic fixtures, and independent GitHub-hosted jobs. Local TLS smoke tests pass; upstream jobs must run successfully before even limited lab qualification can be declared. No production deployment.

### Operator application candidates

- [Unified rollout and completion checklist](SECOPS-ROLLOUT.md)
- [SEC-02C2 CrowdSec staged native application](SEC02-C2-DEPLOY.md)
- [SEC-02D Auditd staged application](SEC02D-AUDITD-APPLY.md)
- [One account per self-hosted CI runner](RUNNER-ISOLATION.md)
- [Independent Vector collector candidate](evidence/vector/README.md)

These files are candidates for an authorized local operator, not proof of deployment. Never commit private inventory, approvals, reports or logs.
