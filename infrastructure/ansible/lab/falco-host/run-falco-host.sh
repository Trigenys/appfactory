#!/usr/bin/env bash
# Native package, systemd unit and modern eBPF on an isolated GitHub-hosted VM.
# Synthetic inventory and fixtures only: no production host, SSH or secret.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted \
   && ${RUNNER_OS:-} == Linux && $(uname -m) == x86_64 ]]
[[ $(cat /proc/1/comm) == systemd ]]
if systemd-detect-virt --container --quiet; then
  echo 'BLOCKED: a container does not prove the host unit or driver' >&2; exit 2
fi
systemd-detect-virt --vm --quiet
grep -qx 'VERSION_ID="24.04"' /etc/os-release
sudo -n true
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ansible_root=$(cd -- "$here/../.." && pwd)
cd "$ansible_root"
tmp=$(mktemp -d "${RUNNER_TEMP:?}/sec03-falco.XXXXXXXX")
phase=preflight
cleanup() {
  local rc=$?
  trap - EXIT
  if ((rc)); then
    printf 'FAIL: Falco host lab phase %s\n' "$phase" >&2
    sudo -n journalctl -u falco-modern-bpf.service -o cat --no-pager 2>/dev/null \
      | grep -v '^{' | tail -n 20 >&2 || true
  fi
  exit "$rc"
}
trap cleanup EXIT

# "! command" does not trip errexit, hence an explicit helper for negative checks.
refute() { if "$@"; then echo "UNEXPECTED success: $*" >&2; return 1; fi; }
installed() { dpkg-query -W -f='${db:Status-Status}' falco 2>/dev/null | grep -qx installed; }
listens() { sudo -n ss -ltnp | grep -q '"falco"'; }
refute installed
sudo -n bash playbooks/files/falco-preflight.sh
sudo -n useradd --create-home --shell /bin/bash ci-runner

# Two installations of the real runner package, one account, started before the
# sensor as on a host that already runs CI.
phase=runners
runner_version=2.339.1
runner_sha256=54f810059f43463d2caf9d57fec2fc04fab8f57fd207c6d77be57ff7f07ba11f
curl -sSfL -o "$tmp/runner.tar.gz" \
  "https://github.com/actions/runner/releases/download/v$runner_version/actions-runner-linux-x64-$runner_version.tar.gz"
echo "$runner_sha256  $tmp/runner.tar.gz" | sha256sum -c --quiet
sudo -n install -d -m 0755 /srv/tg-lab
sudo -n install -m 0644 "$tmp/runner.tar.gz" /srv/tg-lab/actions-runner.tar.gz
runners() { sudo -n env TG_FALCO_LAB=disposable PYTHONDONTWRITEBYTECODE=1 python3 "$here/runners.py" "$1"; }
runners setup

phase=controller
python3 -m venv "$tmp/venv"
"$tmp/venv/bin/pip" install -r requirements.txt >"$tmp/pip.log" 2>&1
cat >"$tmp/inventory.yml" <<'INVENTORY'
all:
  hosts:
    falco-ci-local:
      ansible_host: 127.0.0.1
      ansible_connection: local
      ansible_user: trigenys-admin
      ansible_python_interpreter: /usr/bin/python3
      ansible_become_method: sudo
INVENTORY
cat >"$tmp/vars.yml" <<'VARS'
approved_host_id: falco-ci-local
falco_target_kind: disposable_lab
falco_review_approved: true
falco_apply_approved: true
falco_console_verified: true
falco_ci_user: ci-runner
falco_metrics_interval: 15s
falco_extra_secret_files: [/srv/tg-lab/secret.conf]
falco_ci_runners:
  - {dir: /opt/tg-runner-a, unit: actions.runner.lab-a.service}
  - {dir: /opt/tg-runner-b, unit: actions.runner.lab-b.service}
VARS

# The anti-CI variables are removed for this invocation only; the script has
# already hard-gated the hosted VM and generated a local inventory.
play() {
  local action=$1; shift
  if ! env -u CI -u GITHUB_ACTIONS ANSIBLE_NOCOLOR=True "$tmp/venv/bin/ansible-playbook" \
       -i "$tmp/inventory.yml" --limit falco-ci-local -e "@$tmp/vars.yml" \
       -e "falco_action=$action" "$@" playbooks/manage-falco.yml >"$tmp/ansible.log" 2>&1; then
    grep -E '^(TASK \[|fatal:|PLAY RECAP|falco-ci-local )' "$tmp/ansible.log" | tail -n 6 | cut -c1-900 >&2 || true
    return 1
  fi
  printf '%s %s: %s\n' "$action" "${*:-apply}" "$(grep -oE 'ok=[0-9]+ +changed=[0-9]+' "$tmp/ansible.log" | tr -s ' ')"
}
unchanged() {
  grep -qE 'changed=0 ' "$tmp/ansible.log" || {
    grep -B3 '^changed:' "$tmp/ansible.log" | grep '^TASK' >&2 || true
    return 1
  }
}
absent() {
  local p
  refute installed
  for p in /etc/falco /etc/falcoctl /usr/share/falco /var/lib/falco /var/lib/trigenys-falco \
           /usr/share/keyrings/trigenys-falco.asc /etc/apt/sources.list.d/trigenys-falco.list \
           /etc/systemd/system/falco-modern-bpf.service.d /usr/lib/systemd/system/falco-modern-bpf.service \
           /etc/systemd/system/falcoctl-artifact-follow.service /usr/bin/falco; do
    if sudo -n test -e "$p" || sudo -n test -L "$p"; then echo "LEFTOVER: $p" >&2; return 1; fi
  done
  [[ -z $(apt-mark showhold falco) ]]
  refute pgrep -x falco
}
prop() { systemctl show "$1" -p "$2" --value; }
exercise() { sudo -n env TG_FALCO_LAB=disposable python3 "$here/exercise.py" "$1"; }

memory_report() {
  local cg
  cg=/sys/fs/cgroup$(prop falco-modern-bpf.service ControlGroup)
  echo "CPUS possible=$(cat /sys/devices/system/cpu/possible) online=$(nproc)"
  echo "MEMORY peak=$(prop falco-modern-bpf.service MemoryPeak) $(grep -E '^(anon|file|kernel|percpu|vmalloc|slab|shmem) ' "$cg/memory.stat" | tr '\n' ' ')"
}

phase=simulation
play install --check
absent
echo 'PASS: simulation changes nothing'

phase=install
play install
[[ $(dpkg-query -W -f='${db:Status-Status} ${Version}' falco) == 'installed 0.45.2' ]]
[[ $(apt-mark showhold falco) == falco ]]
[[ $(prop falco-modern-bpf.service ActiveState) == inactive ]]
[[ $(prop falco-modern-bpf.service UnitFileState) == disabled ]]
[[ $(prop falcoctl-artifact-follow.service LoadState) == masked ]]
refute pgrep -x 'falco|falcoctl'
refute grep -qE '^falco ' /proc/modules
echo 'PASS: installed, held, stopped, follower masked, no kernel module'
play install
unchanged
echo 'PASS: install replay writes nothing'

phase=activate
play activate
play activate
unchanged
play install
unchanged
echo 'PASS: activation and replays converge'

phase=limits
pid=$(prop falco-modern-bpf.service MainPID)
[[ $(awk '/^CapEff:/ {print $2}' "/proc/$pid/status") == 000000c001080004 ]]
[[ $(prop falco-modern-bpf.service MemoryMax) == 1073741824 ]]
memory_report
[[ $(prop falco-modern-bpf.service MemorySwapMax) == 0 ]]
[[ $(prop falco-modern-bpf.service CPUQuotaPerSecUSec) == 1s ]]
[[ $(prop falco-modern-bpf.service TasksMax) == 256 ]]
refute listens
echo 'PASS: five capabilities, memory/CPU/task limits, no listening socket'

phase=idle
exercise idle
phase=cases
exercise cases
phase=runner-cases
runners cases
phase=noise
exercise noise
phase=metrics
exercise metrics
[[ $(prop falco-modern-bpf.service ActiveState) == active && $(prop falco-modern-bpf.service NRestarts) == 0 ]]
echo 'PASS: sensor alive with no restart after cases and load'

# One runner moves to its own account, as after manage-runner-isolation.yml.
phase=second-account
sudo -n useradd --create-home --shell /usr/sbin/nologin ci-runner-b
sudo -n chown -R -h ci-runner-b:ci-runner-b /opt/tg-runner-b
refute play install
sed 's/lab-b\.service}/lab-b.service, user: ci-runner-b}/' "$tmp/vars.yml" >"$tmp/vars-b.yml"
grep -q 'user: ci-runner-b' "$tmp/vars-b.yml"
play install -e "@$tmp/vars-b.yml"
uid_b=$(id -u ci-runner-b)
since=$(date +%s)
alerted() {
  sudo -n journalctl -u falco-modern-bpf.service -o cat --no-pager --since="@$since" \
    | grep -F '"TG CI account wrote a persistence file"' | grep -qE "\"user\.uid\": ?$uid_b[,}]"
}
for _ in $(seq 30); do
  sudo -n runuser -u ci-runner-b -- /bin/sh -c 'echo "# lab" >>/home/ci-runner-b/.bashrc'
  sleep 2
  if alerted; then break; fi
done
alerted
play install -e "@$tmp/vars-b.yml"
unchanged
echo 'PASS: a second declared account is required, watched and converges'

phase=rollback
play rollback --check
[[ $(prop falco-modern-bpf.service ActiveState) == active ]]
play rollback
absent
kept=$(sudo -n journalctl -u falco-modern-bpf.service -o cat --no-pager | grep -c '^{')
((kept > 0))
play rollback
unchanged
echo "PASS: rollback removes package, files and unit, replays cleanly and keeps $kept journal records"
echo 'LIMIT: hosted VM and synthetic cases only; the target server, its real runners and off-host delivery are not proven.'
