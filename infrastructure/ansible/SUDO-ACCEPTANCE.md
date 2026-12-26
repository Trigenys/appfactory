# Administrator privilege acceptance

Proposed human administrator policy: password-authenticated sudo, no passwordless full root. Use native Ansible modules (Adopt). This is not a CI service identity.

After Phase A and independent SSH login, keep the original root session and provider console available. Set the local account password interactively with passwd trigenys-admin; never store it in Git or extra-vars. Verify effective SSH configuration still prohibits password and keyboard-interactive authentication. Review the existing sudo policy for conflicting grants. Run stage-admin-sudo.yml with explicit approved_host_id and sudo_stage_approved, first in check mode. Verify visudo -c and, from the independent administrator session, sudo -k then sudo -v and sudo id -u (expect 0). Verify passwordless escalation is not available. Root SSH restriction is a separate approved operation. Rollback: remove only the managed sudoers drop-in from the retained root session after inspection. No SSH restart here.

Pending: disposable-host tests including conflicting sudo policy and locked password rejection; live acceptance. 
