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
