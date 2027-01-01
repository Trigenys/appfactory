#!/usr/bin/env bash
# Read-only Falco preflight for the target host. Run as root from a console or an
# admin session; prints no secret, environment file, address or command line.
set -u
export LC_ALL=C
ok=0
check() { if eval "$2" >/dev/null 2>&1; then echo "OK    $1"; else echo "BLOCK $1"; ok=1; fi; }
info() { printf 'INFO  %s: %s\n' "$1" "$2"; }

check 'root' '[ "$(id -u)" = 0 ]'
check 'Ubuntu 24.04' 'grep -qx "VERSION_ID=\"24.04\"" /etc/os-release'
check 'x86_64' '[ "$(uname -m)" = x86_64 ]'
info 'kernel' "$(uname -r)"
check 'kernel >= 5.8' 'printf "5.8\n%s\n" "$(uname -r)" | sort -V -C'
check 'BTF exposed' '[ -r /sys/kernel/btf/vmlinux ]'
check 'tracefs mounted' '[ -d /sys/kernel/tracing/events ] || [ -d /sys/kernel/debug/tracing/events ]'
check 'not a container guest' '! systemd-detect-virt --container --quiet'
info 'virtualization' "$(systemd-detect-virt 2>/dev/null || echo unknown)"
info 'lockdown' "$(cat /sys/kernel/security/lockdown 2>/dev/null || echo unavailable)"
check 'lockdown not confidentiality' '! grep -q "\[confidentiality\]" /sys/kernel/security/lockdown'
if command -v bpftool >/dev/null && bpftool version >/dev/null 2>&1; then
  check 'BPF ring buffer' 'bpftool feature probe kernel | grep -q "map_type ringbuf is available"'
  check 'BPF tracing programs' 'bpftool feature probe kernel | grep -q "program_type tracing is available"'
else
  info 'bpftool' 'absent, ring buffer not probed (Falco checks it at start)'
fi
info 'cpus' "$(nproc)"
info 'memory MiB (total/available)' "$(free -m | awk '/^Mem:/{print $2"/"$7}')"
check 'at least 1024 MiB available' '[ "$(awk "/MemAvailable/{print int(\$2/1024)}" /proc/meminfo)" -ge 1024 ]'
check 'at least 1 GiB free on /' '[ "$(df --output=avail -k / | tail -1)" -ge 1048576 ]'
info 'existing falco package' "$(dpkg-query -W -f='${db:Status-Status} ${Version}' falco 2>/dev/null || echo none)"
info 'existing falco paths' "$(ls -d /etc/falco /var/lib/trigenys-falco 2>/dev/null | tr '\n' ' ')"
info 'docker or containerd socket' "$(ls /run/docker.sock /run/containerd/containerd.sock 2>/dev/null | tr '\n' ' ')"
# Runner services decide the CI account and any extra writable directory.
for unit in $(systemctl list-units --type=service --all --no-legend 'actions.runner.*' | awk '{print $1}'); do
  systemctl show "$unit" -p User -p WorkingDirectory -p ActiveState | tr '\n' ' ' | sed 's/^/INFO  runner unit: /'; echo
  info 'falco_ci_runners entry' "{dir: $(systemctl show "$unit" -p WorkingDirectory --value), unit: $unit, user: $(systemctl show "$unit" -p User --value)}"
done
info 'runner units found' "$(systemctl list-units --type=service --all --no-legend 'actions.runner.*' | wc -l)"
exit "$ok"
