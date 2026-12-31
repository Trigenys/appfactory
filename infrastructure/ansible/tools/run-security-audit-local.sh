#!/usr/bin/env bash
set -euo pipefail
# Run on the authorized operator workstation only. No SSH keys are copied.
if [[ "${CI:-}" == true || -n "${GITHUB_ACTIONS:-}" ]]; then
  echo 'Operator audit must not run in CI' >&2; exit 2
fi
if [[ $# != 2 || "$2" != "--approved-read-only-hostbrr" || ! -f "$1" ]]; then
  echo 'Usage: bash tools/run-security-audit-local.sh /private/reviewed-inventory.yml --approved-read-only-hostbrr' >&2
  exit 2
fi
command -v ansible-playbook >/dev/null
inventory="$(realpath -- "$1")"
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
umask 077
out="$(mktemp -d "${TMPDIR:-/tmp}/trigenys-sec01.XXXXXXXX")"
export ANSIBLE_HOST_KEY_CHECKING=True
export ANSIBLE_CALLBACK_PLUGINS="$PWD/callback_plugins"
export ANSIBLE_STDOUT_CALLBACK=trigenys_security_export
export TRIGENYS_EXPORT_HOST=trg-hostbrr-01
export TRIGENYS_EXPORT_FILE="$out/observation.json"
if ! ansible-playbook -i "$inventory" playbooks/audit-security.yml --limit trg-hostbrr-01 \
    --check -e approved_host_id=trg-hostbrr-01 -e security_audit_approved=true \
    >"$out/local-diagnostics.log" 2>&1 || ! test -s "$TRIGENYS_EXPORT_FILE"; then
  rm -f -- "$TRIGENYS_EXPORT_FILE"
  echo "No valid observation; review private diagnostics: $out/local-diagnostics.log" >&2
  exit 1
fi
echo "Private observation: $TRIGENYS_EXPORT_FILE"
sha256sum -- "$TRIGENYS_EXPORT_FILE"
echo 'Observation only, not a security qualification. Keep diagnostics private.'
