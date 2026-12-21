# SSH administrator staging

RAIDER Adopt: native Ansible user/file/copy modules. No external hardening role is required for this narrow operation. Upstream reference: https://github.com/ansible/ansible

Phase A stages a locked-password non-root account with an explicitly supplied Ed25519 public key. Despite the intended administrator role, **no sudo privilege is granted yet**. Phase B must establish a reviewed sudo authentication mechanism, verify independent login and privilege escalation, then separately approve root restriction. Never disable the existing root session during Phase A.

Use the reviewed local inventory and independently verified host fingerprint. Supply the public key in a local YAML extra-vars file (never a private key). Set bootstrap_admin_approved: true only after reviewing the plan. Run --check first, then explicitly approve actual execution. Existing account is a stop condition, including partial previous runs; inspect and reconcile manually rather than overwrite.

No firewall, SSH daemon configuration, sudoers or service changes. Keep the provider console and original root session available. Rollback of a newly created unused account requires explicit operator approval and inspection of its files/processes. No automatic deletion.

Qualification pending: syntax, negative guard tests, disposable-host execution, live HostBrr acceptance. No automatic deployment.
