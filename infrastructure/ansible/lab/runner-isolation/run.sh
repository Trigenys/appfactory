#!/usr/bin/env bash
# Runner isolation playbook on an isolated GitHub-hosted VM: two stand-in runners
# sharing one account, as svc.sh installs them. No real runner, host or secret.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted \
   && ${RUNNER_OS:-} == Linux ]]
[[ $(cat /proc/1/comm) == systemd ]]
sudo -n true
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd "$here/../.."
tmp=$(mktemp -d "${RUNNER_TEMP:?}/runner-isolation.XXXXXXXX")
units=(actions.runner.lab-iso-a.service actions.runner.lab-iso-b.service)
phase=setup
cleanup() {
  local rc=$?
  trap - EXIT
  if ((rc)); then
    printf 'FAIL: runner isolation lab phase %s\n' "$phase" >&2
    sudo -n journalctl -u "${units[0]}" -u "${units[1]}" -n 30 -o cat --no-pager >&2 || true
    grep -E '^(TASK \[|fatal:|failed:)' "$tmp/ansible.log" 2>/dev/null | tail -n 8 | cut -c1-600 >&2 || true
  fi
  exit "$rc"
}
trap cleanup EXIT
refute() { if "$@"; then echo "UNEXPECTED success: $*" >&2; return 1; fi; }
prop() { systemctl show "$1" -p "$2" --value; }
owner() { stat -c '%U:%a' "$1"; }

# The stand-in listener reports what its own service context can reach.
cat >"$tmp/runsvc.sh" <<'LISTENER'
#!/bin/bash
cd "$(dirname "$0")"
[[ -e _diag/fail && $(id -un) != ci-shared ]] && exit 1
try() { if "$@" >/dev/null 2>&1; then echo yes; else echo no; fi; }
{
  echo "user=$(id -un) groups=$(id -nG) shell=$SHELL"
  echo "sudo=$(try sudo -n true)"
  for other in /opt/tg-iso-*; do
    [[ $other == "$PWD" ]] || echo "other_runner=$(try head -c1 "$other/.credentials")"
  done
  echo "homes=$(ls /home | tr '\n' ' ')"
  echo "write_system=$(try touch /opt/tg-iso-probe)"
  echo "write_own=$(try touch _work/probe "$HOME/probe" /tmp/probe)"
} >_diag/probe
trap 'exit 0' TERM INT
while :; do sleep 1; done
LISTENER

sudo -n useradd --create-home --shell /bin/bash ci-shared
for r in a b; do
  d=/opt/tg-iso-$r
  sudo -n install -d -m 0755 -o ci-shared -g ci-shared "$d" "$d/_work" "$d/_diag"
  sudo -n install -m 0755 -o ci-shared -g ci-shared "$tmp/runsvc.sh" "$d/runsvc.sh"
  echo lab-fixture | sudo -n -u ci-shared tee "$d/.credentials" >/dev/null
  sudo -n -u ci-shared ln -s "$d/_work" "$d/work-link"
  sudo -n tee "/etc/systemd/system/actions.runner.lab-iso-$r.service" >/dev/null <<UNIT
[Unit]
Description=Lab runner $r
[Service]
ExecStart=$d/runsvc.sh
User=ci-shared
WorkingDirectory=$d
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=1min
MemoryMax=3G
CPUQuota=300%
[Install]
WantedBy=multi-user.target
UNIT
done
sudo -n systemctl daemon-reload
sudo -n systemctl enable --now "${units[@]}"
sleep 3
sudo -n grep -qx 'other_runner=yes' /opt/tg-iso-a/_diag/probe
echo 'PASS: baseline, one shared account reads the other runner'

phase=controller
python3 -m venv "$tmp/venv"
"$tmp/venv/bin/pip" install -r requirements.txt >"$tmp/pip.log" 2>&1
cat >"$tmp/inventory.yml" <<'INVENTORY'
all:
  hosts:
    isolation-ci-local:
      ansible_connection: local
      ansible_user: trigenys-admin
      ansible_python_interpreter: /usr/bin/python3
      ansible_become_method: sudo
INVENTORY
cat >"$tmp/vars.yml" <<'VARS'
approved_host_id: isolation-ci-local
runner_isolation_review_approved: true
runner_isolation_apply_approved: true
runner_isolation_settle_seconds: 3
runner_isolation_runners:
  - {unit: actions.runner.lab-iso-a.service, user: tg-iso-a}
  - {unit: actions.runner.lab-iso-b.service, user: tg-iso-b}
VARS
play() {
  local action=$1; shift
  # The anti-CI variables are removed for this invocation only, after the hosted VM gate.
  env -u CI -u GITHUB_ACTIONS ANSIBLE_NOCOLOR=True "$tmp/venv/bin/ansible-playbook" \
    -i "$tmp/inventory.yml" --limit isolation-ci-local -e "@$tmp/vars.yml" \
    -e "runner_isolation_action=$action" "$@" playbooks/manage-runner-isolation.yml >"$tmp/ansible.log" 2>&1 || return 1
  printf '%s %s: %s\n' "$action" "${*:-}" "$(grep -oE 'ok=[0-9]+ +changed=[0-9]+' "$tmp/ansible.log" | tr -s ' ')"
}
unchanged() { grep -qE 'changed=0 ' "$tmp/ansible.log"; }
original() {
  local r u
  for r in a b; do
    u=actions.runner.lab-iso-$r.service
    [[ $(prop "$u" ActiveState) == active && $(prop "$u" User) == ci-shared ]]
    [[ $(owner "/opt/tg-iso-$r") == ci-shared:755 ]]
    [[ ! -e /etc/systemd/system/$u.d/50-isolation.conf ]]
  done
}
pids() { echo "$(prop "${units[0]}" MainPID) $(prop "${units[1]}" MainPID)"; }

phase=simulation
before=$(pids)
play apply --check
original
refute id -u tg-iso-a
[[ $(pids) == "$before" ]]
echo 'PASS: simulation creates no account and restarts nothing'

phase=busy
sudo -n -u ci-shared bash -c 'exec -a /opt/tg-iso-a/bin/Runner.Worker sleep 300' &
job=$!
sleep 2
refute play apply
grep -q 'a job is running' "$tmp/ansible.log"
sudo -n pkill -f '^/opt/tg-iso-a/bin/Runner[.]Worker'
wait "$job" || true
original
refute id -u tg-iso-a
echo 'PASS: a running job blocks the move'

phase=home-dependency
echo /home/ci-shared/tool/bin | sudo -n tee /opt/tg-iso-a/.path >/dev/null
refute play apply
original
refute id -u tg-iso-a
sudo -n rm /opt/tg-iso-a/.path
echo 'PASS: a dependency on the original home blocks the move'

phase=failed-start
sudo -n touch /opt/tg-iso-a/_diag/fail
refute play apply
grep -q 'original account restored' "$tmp/ansible.log"
original
sudo -n rm /opt/tg-iso-a/_diag/fail
echo 'PASS: a runner that does not start goes back to its original account'

phase=apply
play apply
for r in a b; do
  u=actions.runner.lab-iso-$r.service
  d=/opt/tg-iso-$r
  [[ $(prop "$u" ActiveState) == active && $(prop "$u" NRestarts) == 0 ]]
  [[ $(prop "$u" User) == "tg-iso-$r" && $(owner "$d") == "tg-iso-$r:750" ]]
  [[ $(ps -o user:32= -p "$(prop "$u" MainPID)" | tr -d ' ') == "tg-iso-$r" ]]
  [[ $(prop "$u" MemoryMax) == 3221225472 && $(prop "$u" CPUQuotaPerSecUSec) == 3s ]]
  [[ $(prop "$u" KillMode) == mixed && $(prop "$u" NoNewPrivileges) == yes ]]
  sudo -n cat "$d/_diag/probe"
  for line in "user=tg-iso-$r groups=tg-iso-$r shell=/bin/bash" sudo=no other_runner=no \
              "homes=tg-iso-$r " write_system=no write_own=yes; do
    sudo -n grep -qxF "$line" "$d/_diag/probe"
  done
  [[ -z $(sudo -n find "$d" ! -user "tg-iso-$r" -print -quit) ]]
done
echo 'PASS: one account per runner, no sudo, no access to the other, ceilings kept'

phase=replay
before=$(pids)
play apply
unchanged
[[ $(pids) == "$before" ]]
play apply --check
unchanged
echo 'PASS: replay and check are no-ops'

phase=rollback
play rollback --check
[[ $(pids) == "$before" && $(prop "${units[0]}" User) == tg-iso-a ]]
play rollback
original
sleep 1
# The second runner restarted after the first one was shared again.
sudo -n grep -qx 'other_runner=yes' /opt/tg-iso-b/_diag/probe
for r in a b; do
  [[ -z $(sudo -n find "/opt/tg-iso-$r" ! -user ci-shared -print -quit) ]]
done
before=$(pids)
play rollback
unchanged
[[ $(pids) == "$before" ]]
echo 'PASS: rollback restores the original unit and replays cleanly'
echo 'LIMIT: stand-in listeners; a real runner, its jobs and its self-update are not proven.'
