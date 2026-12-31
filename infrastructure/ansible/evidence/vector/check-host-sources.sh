#!/usr/bin/env bash
# Read-only check of the monitored host before the host event export. Run as root.
# Prints states and counts only: no record, account name or address.
set -uo pipefail
[[ $EUID -eq 0 ]] || { echo "run as root" >&2; exit 2; }
sender="${1:-trg-evidence-sender}"

echo "audit journal socket: $(systemctl is-active systemd-journald-audit.socket 2>/dev/null)"
auditctl -s | grep -E '^(enabled|failure|lost|backlog_limit) '
echo "owned audit rules loaded: $(auditctl -l | grep -cE 'trigenys_')"

for match in "_TRANSPORT=audit" "_SYSTEMD_UNIT=crowdsec.service" "_SYSTEMD_UNIT=falco-modern-bpf.service"; do
  lines=$(runuser -u "$sender" -G systemd-journal -- journalctl "$match" -b -n 1 -q -o cat 2>/dev/null | wc -l)
  echo "sender reads $match: $([[ $lines -gt 0 ]] && echo yes || echo 'no record or no access')"
done

echo "crowdsec overflow lines, 7 days: $(journalctl -u crowdsec.service --since -7d -q -o cat 2>/dev/null |
  grep -cE 'msg="(Ip|Range) .* performed ')"
echo "keyed audit records, 24 h: $(journalctl _TRANSPORT=audit --since -24h -q -o cat 2>/dev/null |
  grep -c 'key="trigenys_')"

# Same account range as the audit helper: watches need an existing directory.
getent passwd | awk -F: '($3==0 || ($3>=1000 && $3<65534)) && ($6=="/root" || index($6,"/home/")==1) {print $6}' |
  { missing=0; while IFS= read -r home; do [[ -d "$home/.ssh" ]] || missing=$((missing + 1)); done
    echo "account homes without .ssh: $missing"; }

df -h --output=avail /var/lib | tail -n 1 | sed 's/^ */free for sender buffers (768 MiB at most): /'
