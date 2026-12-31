#!/usr/bin/env bash
# Real Linux audit kernel lifecycle, only on an isolated GitHub-hosted VM.
# No production inventory, SSH, global audit reset, raw log output or artifacts.
set -Eeuo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted \
   && ${RUNNER_OS:-} == Linux && $(uname -m) == x86_64 ]]
[[ $(cat /proc/1/comm) == systemd ]]
if systemd-detect-virt --container --quiet; then
  echo 'BLOCKED: Linux audit policy is not container-isolated' >&2; exit 2
fi
systemd-detect-virt --vm --quiet || { echo 'BLOCKED: disposable VM required' >&2; exit 2; }
grep -qx 'VERSION_ID="24.04"' /etc/os-release
sudo -n true
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
ansible_root=$(cd -- "$here/../.." && pwd)
cd "$ansible_root"
version='1:3.1.2-2.1ubuntu0.1'
tmp=$(mktemp -d "${RUNNER_TEMP:?}/sec02d-vm.XXXXXXXX")
fixture=''
sender_dir=''
phase=preflight
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ -n $fixture ]]; then sudo -n rm -- "$fixture" >/dev/null 2>&1 || true; fi
  if id trg-ci-sender >/dev/null 2>&1; then
    sudo -n pkill -u trg-ci-sender || true
    sleep 1
    sudo -n userdel trg-ci-sender >/dev/null 2>&1 || true
  fi
  if [[ -n $sender_dir ]]; then sudo -n rm -rf -- "$sender_dir"; fi
  rm -rf -- "$tmp"
  if ((rc)); then printf 'FAIL: SEC-02D disposable VM phase %s (no raw output exported)\n' "$phase" >&2; fi
  exit "$rc"
}
trap cleanup EXIT

# Never adopt/reset existing policy. APT update downloads signed package indices
# only; extract the exact package to inspect the running kernel *before* installation.
status=$(dpkg-query -W -f='${db:Status-Abbrev}' auditd 2>/dev/null || true)
[[ -z $status || $status == 'un ' || $status == un ]] || { echo 'BLOCKED: existing auditd package record' >&2; exit 2; }
for p in /etc/audit /var/log/audit /etc/systemd/system/auditd.service \
         /etc/systemd/system/auditd.service.d /var/lib/trigenys-sec02d \
         /usr/local/libexec/trigenys-auditd-rules.py; do
  if sudo -n test -e "$p" || sudo -n test -L "$p"; then
    echo "BLOCKED: existing system or managed audit state" >&2; exit 2
  fi
done
if command -v auditctl >/dev/null || sudo -n pgrep -x auditd >/dev/null; then
  echo "BLOCKED: existing auditctl or auditd process" >&2; exit 2
fi
[[ -z $(sudo -n dpkg --audit) ]]
phase=download-probe
sudo -n apt-get update -o Acquire::Retries=2 >"$tmp/apt-update.log" 2>&1
mkdir "$tmp/deb" "$tmp/extract"
(cd "$tmp/deb"; apt-get download "auditd=$version" "libauparse0t64=$version" >"$tmp/download.log" 2>&1)
shopt -s nullglob
debs=("$tmp/deb/"*.deb)
[[ ${#debs[@]} == 2 ]]
for deb in "${debs[@]}"; do
  [[ $(dpkg-deb -f "$deb" Version) == "$version" ]]
  case $(dpkg-deb -f "$deb" Package) in auditd|libauparse0t64) ;; *) exit 2;; esac
  dpkg-deb -x "$deb" "$tmp/extract"
done
probe="$tmp/extract/usr/sbin/auditctl"
[[ -x $probe ]] || probe="$tmp/extract/sbin/auditctl"
[[ -x $probe ]]
phase=kernel-preflight
probe_run() { sudo -n env LD_LIBRARY_PATH="$tmp/extract/usr/lib/x86_64-linux-gnu:$tmp/extract/lib/x86_64-linux-gnu" "$probe" "$@"; }
initial=$(probe_run -s)
initial_enabled=$(awk '$1 == "enabled" {print $2}' <<<"$initial")
initial_failure=$(awk '$1 == "failure" {print $2}' <<<"$initial")
initial_pid=$(awk '$1 == "pid" {print $2}' <<<"$initial")
initial_lost=$(awk '$1 == "lost" {print $2}' <<<"$initial")
[[ $initial_enabled =~ ^[01]$ && $initial_failure =~ ^[01]$ && $initial_pid == 0 && $initial_lost =~ ^[0-9]+$ ]]
rules=$(probe_run -l)
[[ -z $rules || $rules == 'No rules' ]] || { echo 'BLOCKED: existing kernel audit rules' >&2; exit 2; }
echo 'PASS: clean disposable VM, exact APT candidate and mutable empty kernel audit policy'

phase=controller
python3 -m venv "$tmp/venv"
"$tmp/venv/bin/pip" install -r requirements.txt >"$tmp/pip.log" 2>&1
ap="$tmp/venv/bin/ansible-playbook"
# This is synthetic local inventory. No network connection/identity test is claimed.
cat >"$tmp/inventory.yml" <<'INVENTORY'
all:
  hosts:
    auditd-ci-local:
      ansible_host: 127.0.0.1
      ansible_connection: local
      ansible_user: trigenys-admin
      ansible_python_interpreter: /usr/bin/python3
      ansible_become_method: sudo
INVENTORY
cat >"$tmp/install.yml" <<'VARS'
approved_host_id: auditd-ci-local
auditd_target_kind: disposable_lab
auditd_package_version: '1:3.1.2-2.1ubuntu0.1'
auditd_review_approved: true
auditd_install_approved: true
auditd_kernel_preflight_verified: true
auditd_lab_qualified: false
auditd_console_verified: true
auditd_maintenance_verified: true
VARS
printf 'auditd_initial_enabled: %s\nauditd_initial_failure: %s\n' "$initial_enabled" "$initial_failure" >>"$tmp/install.yml"
cat >"$tmp/rules.yml" <<'VARS'
approved_host_id: auditd-ci-local
auditd_target_kind: disposable_lab
auditd_rules_review_approved: true
auditd_rules_apply_approved: true
auditd_console_verified: true
auditd_lab_qualified: false
auditd_maintenance_verified: true
VARS
# Scope the anti-CI environment removal to this invocation only; the outer
# script has already hard-gated the hosted VM and generated local inventory.
play() {
  local name=$1; shift
  if ! env -u CI -u GITHUB_ACTIONS ANSIBLE_NOCOLOR=True "$ap" \
       -i "$tmp/inventory.yml" -c local --limit auditd-ci-local \
       "playbooks/$name.yml" "$@" >"$tmp/ansible.log" 2>&1; then
    # Only task names, not module output, audit paths, journal or error payload.
    grep -E '^(TASK \[|PLAY RECAP)' "$tmp/ansible.log" | tail -n 8 >&2 || true
    return 1
  fi
}
phase=d1-console-exception-check
# Production admission flags are tested here on the disposable local inventory
# only. Check mode must neither create the transaction nor install packages.
for flags in \
  '{"auditd_d1_console_exception_approved":false,"auditd_d1_owner_risk_accepted":false}' \
  '{"auditd_d1_console_exception_approved":true,"auditd_d1_owner_risk_accepted":false}' \
  '{"auditd_d1_console_exception_approved":false,"auditd_d1_owner_risk_accepted":true}'; do
  if play install-auditd --check -e @"$tmp/install.yml" \
      -e '{"auditd_target_kind":"production","auditd_lab_qualified":true,"auditd_console_verified":false,"auditd_install_approved":false}' \
      -e "$flags"; then exit 1; fi
done
play install-auditd --check -e @"$tmp/install.yml" \
  -e '{"auditd_target_kind":"production","auditd_lab_qualified":true,"auditd_console_verified":false,"auditd_install_approved":false,"auditd_d1_console_exception_approved":true,"auditd_d1_owner_risk_accepted":true}'
sudo -n test ! -e /var/lib/trigenys-sec02d
sudo -n test ! -L /etc/systemd/system/auditd.service
echo 'PASS: D1-only production exception admission in check mode, no writes'
phase=install-check
play install-auditd --check -e @"$tmp/install.yml"
digest=$(python3 - "$tmp/ansible.log" <<'PY'
import pathlib, re, sys
s = pathlib.Path(sys.argv[1]).read_text()
hashes = set(re.findall(r'transaction_sha256["\x27]?\s*:\s*["\x27]?([0-9a-f]{64})', s))
if len(hashes) != 1:
    raise SystemExit("BLOCKED: expected one plan digest")
print(hashes.pop())
PY
)
[[ $digest =~ ^[0-9a-f]{64}$ ]]
sudo -n test ! -e /var/lib/trigenys-sec02d
sudo -n test ! -L /etc/systemd/system/auditd.service
phase=install-apply
play install-auditd -e @"$tmp/install.yml" -e "auditd_transaction_sha256=$digest"
[[ $(sudo -n readlink /etc/systemd/system/auditd.service) == /dev/null ]]
[[ $(sudo -n /usr/sbin/auditctl -s | awk '$1=="pid"{print $2}') == 0 ]]
after_install_rules=$(sudo -n /usr/sbin/auditctl -l)
[[ -z $after_install_rules || $after_install_rules == 'No rules' ]]
sudo -n test -s /var/lib/trigenys-sec02d/installed.json
echo 'PASS: actual install check/apply, masked daemon and empty kernel policy'
# D1 exception cannot satisfy the separate D2 admission gate, even with
# an otherwise valid activation plan.
if play manage-auditd-rules --check -e @"$tmp/rules.yml" \
    -e '{"auditd_target_kind":"production","auditd_lab_qualified":true,"auditd_console_verified":false,"auditd_d1_console_exception_approved":true,"auditd_d1_owner_risk_accepted":true,"auditd_rules_action":"activate"}'; then exit 1; fi


# Exercise D2's production admission branch on the disposable local inventory.
# Never fake an armed timer for an activation apply.
phase=d2-admission
d2_exception='{"auditd_target_kind":"production","auditd_lab_qualified":true,"auditd_console_verified":false,"auditd_d2_owner_risk_accepted":true,"auditd_d2_timer_armed":false}'
play manage-auditd-rules --check -e @"$tmp/rules.yml" -e "$d2_exception" -e auditd_rules_action=activate
if play manage-auditd-rules -e @"$tmp/rules.yml" -e "$d2_exception" -e auditd_rules_action=activate; then exit 1; fi
if play manage-auditd-rules --check -e @"$tmp/rules.yml" -e "$d2_exception" \
    -e '{"auditd_d2_owner_risk_accepted":false,"auditd_d2_timer_armed":true}' -e auditd_rules_action=activate; then exit 1; fi
if play manage-auditd-rules --check -e @"$tmp/rules.yml" -e "$d2_exception" \
    -e '{"auditd_target_kind":"disposable_lab"}' -e auditd_rules_action=activate; then exit 1; fi
sudo -n test ! -e /var/lib/trigenys-sec02d/rules.json
[[ $(sudo -n readlink /etc/systemd/system/auditd.service) == /dev/null ]]
echo 'PASS: D2 check exception without timer, unarmed activation and unapproved/lab exceptions refused'

# Run the regression unit tests without touching kernel state.
python3 tools/test_auditd_owned_rules.py
if [[ ${1:-normal} == interrupted ]]; then
  phase=install-recovery
  cat >"$tmp/recovery.yml" <<'VARS'
approved_host_id: auditd-ci-local
auditd_target_kind: disposable_lab
auditd_console_verified: true
auditd_maintenance_verified: true
auditd_recovery_review_approved: true
auditd_recovery_approved: true
auditd_lab_qualified: false
VARS
  marker=/var/lib/trigenys-sec02d/installed.json
  original_hash=$(sudo -n sha256sum "$marker")
  for damage in missing empty; do
    if [[ $damage == missing ]]; then sudo -n rm -- "$marker"; else sudo -n truncate -s 0 "$marker"; fi
    if play manage-auditd-rules --check -e @"$tmp/rules.yml" -e auditd_rules_action=activate; then exit 1; fi
    grep -Fq 'invalid package ownership marker' "$tmp/ansible.log"
    recovery_exception='{"auditd_target_kind":"production","auditd_lab_qualified":true,"auditd_console_verified":false,"auditd_d1_console_exception_approved":true,"auditd_d1_owner_risk_accepted":true}'
    for flags in \
      '{"auditd_d1_console_exception_approved":true,"auditd_d1_owner_risk_accepted":false}' \
      '{"auditd_d1_console_exception_approved":false,"auditd_d1_owner_risk_accepted":true}'; do
      if play recover-auditd-install --check -e @"$tmp/recovery.yml" -e "$recovery_exception" \
          -e "$flags" -e "auditd_transaction_sha256=$digest"; then exit 1; fi
    done
    play recover-auditd-install --check -e @"$tmp/recovery.yml" -e "$recovery_exception" -e "auditd_transaction_sha256=$digest"
    if [[ $damage == missing ]]; then sudo -n test ! -e "$marker"; else sudo -n test ! -s "$marker"; fi
    play recover-auditd-install -e @"$tmp/recovery.yml" -e "$recovery_exception" -e "auditd_transaction_sha256=$digest"
    [[ $(sudo -n sha256sum "$marker") == "$original_hash" ]]
    [[ $(sudo -n readlink /etc/systemd/system/auditd.service) == /dev/null ]]
    [[ $(sudo -n /usr/sbin/auditctl -s | awk '$1=="pid"{print $2}') == 0 ]]
  done
  echo 'PASS: missing and empty markers recovered only from sealed plan; check did not write'
  phase=masked-activation-interruption
  # Fault injection on the hosted disposable VM: terminate precisely before
  # unlinking the managed mask, after real activation writes. No production hook.
  set +e
  sudo -n python3 - tools/auditd-owned-rules.py <<'PY'
import importlib.util, os, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("rules", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
real_unlink = Path.unlink
def interrupted(path, *args, **kwargs):
    if path == mod.MASK:
        os._exit(77)
    return real_unlink(path, *args, **kwargs)
Path.unlink = interrupted
mod.activate(False)
PY
  rc=$?
  set -e
  [[ $rc == 77 ]]
  [[ $(sudo -n readlink /etc/systemd/system/auditd.service) == /dev/null ]]
  sudo -n test -s /etc/systemd/system/auditd.service.d/60-trigenys-sec02d.conf
  play manage-auditd-rules --check -e @"$tmp/rules.yml" -e auditd_rules_action=rollback
  phase=rollback-unlink-interruption
  # Actual VM rollback interrupted immediately AFTER the drop-in unlink.
  set +e
  sudo -n python3 - tools/auditd-owned-rules.py <<'PY'
import importlib.util, os, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("rules", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
real_unlink = Path.unlink
def interrupted(path, *args, **kwargs):
    result = real_unlink(path, *args, **kwargs)
    if path == mod.DROPIN:
        os._exit(78)
    return result
Path.unlink = interrupted
mod.rollback(False)
PY
  rc=$?
  set -e
  [[ $rc == 78 ]]
  sudo -n test -d /etc/systemd/system/auditd.service.d
  sudo -n test ! -e /etc/systemd/system/auditd.service.d/60-trigenys-sec02d.conf
  printf '\n# disposable VM interrupted cleanup drift fixture\n' | sudo -n tee -a /etc/audit/auditd.conf >/dev/null
  drift_hash=$(sudo -n sha256sum /etc/audit/auditd.conf)
  sudo -n test -s /usr/local/libexec/trigenys-auditd-rules.py
  play manage-auditd-rules --check -e @"$tmp/rules.yml" -e auditd_rules_action=rollback
  sudo -n test -d /etc/systemd/system/auditd.service.d
  sudo -n test -s /usr/local/libexec/trigenys-auditd-rules.py
  play manage-auditd-rules -e @"$tmp/rules.yml" -e auditd_rules_action=rollback
  sudo -n test ! -e /etc/systemd/system/auditd.service.d
  sudo -n test ! -e /usr/local/libexec/trigenys-auditd-rules.py
  play manage-auditd-rules --check -e @"$tmp/rules.yml" -e auditd_rules_action=rollback
  play manage-auditd-rules -e @"$tmp/rules.yml" -e auditd_rules_action=rollback
  [[ $(sudo -n readlink /etc/systemd/system/auditd.service) == /dev/null ]]
  [[ $(sudo -n systemctl is-active auditd.service || true) == inactive ]]
  empty_rules=$(sudo -n /usr/sbin/auditctl -l)
  [[ -z $empty_rules || $empty_rules == 'No rules' ]]
  [[ $(sudo -n /usr/sbin/auditctl -s | awk '$1=="enabled"{print $2}') == "$initial_enabled" ]]
  [[ $(sudo -n sha256sum /etc/audit/auditd.conf) == "$drift_hash" ]]
  echo 'PASS: rollback check/apply/replay after activation mask and rollback drop-in unlink interruptions'
  exit 0
fi
mode=${1:-normal}
[[ $mode == normal || $mode == upgrade ]]
# Canonical policy source is the exact checked-out helper, not a duplicate rule list.
# Root is required: the selection depends on which account directories exist.
owned() {
  sudo -n env PYTHONDONTWRITEBYTECODE=1 python3 - <<'PY'
import importlib.util
spec = importlib.util.spec_from_file_location("rules", "tools/auditd-owned-rules.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
print("\n".join(sorted(mod.desired_rules())))
PY
}
loaded() { sudo -n /usr/sbin/auditctl -l | LC_ALL=C sort; }
unchanged() { grep -Eq 'changed=0 ' "$tmp/ansible.log"; }
phase=activation-check
play manage-auditd-rules --check -e @"$tmp/rules.yml" -e auditd_rules_action=activate
[[ $(sudo -n readlink /etc/systemd/system/auditd.service) == /dev/null ]]
phase=activation-apply
if [[ $mode == upgrade ]]; then
  # Start from the helper and rules of the revision before the extended selection.
  git -C "$ansible_root" show \
    1803fe748712f31c281cd481ec788e44e82fa6ce:infrastructure/ansible/tools/auditd-owned-rules.py \
    >"$tmp/previous-helper.py"
  sudo -n env PYTHONDONTWRITEBYTECODE=1 python3 "$tmp/previous-helper.py" activate >"$tmp/previous.log" 2>&1
else
  play manage-auditd-rules -e @"$tmp/rules.yml" -e auditd_rules_action=activate
fi
sudo -n systemctl is-active --quiet auditd.service
pid=$(sudo -n /usr/sbin/auditctl -s | awk '$1=="pid"{print $2}')
[[ $pid =~ ^[1-9][0-9]*$ && $pid == "$(sudo -n systemctl show -p MainPID --value auditd.service)" ]]
if [[ $mode == upgrade ]]; then
  phase=upgrade-check
  previous_rules=$(loaded)
  [[ $(wc -l <<<"$previous_rules") == 8 ]]
  mkdir -p -m 700 -- "$HOME/.ssh"
  # Stand-in for a self-hosted runner: only its unit and directory are needed.
  sudo -n mkdir -p /opt/trg-ci-runner
  sudo -n touch /opt/trg-ci-runner/runsvc.sh
  printf '[Service]\nWorkingDirectory=/opt/trg-ci-runner\n' |
    sudo -n tee /etc/systemd/system/actions.runner.trg-ci.service >/dev/null
  play manage-auditd-rules --check -e @"$tmp/rules.yml" -e auditd_rules_action=upgrade
  [[ $(loaded) == "$previous_rules" ]]
  phase=upgrade-apply
  play manage-auditd-rules -e @"$tmp/rules.yml" -e auditd_rules_action=upgrade
  [[ $(loaded) == "$(owned)" && $(loaded) != "$previous_rules" ]]
  phase=upgrade-replay
  play manage-auditd-rules -e @"$tmp/rules.yml" -e auditd_rules_action=upgrade
  unchanged
  phase=revert
  play manage-auditd-rules --check -e @"$tmp/rules.yml" -e "$d2_exception" -e auditd_rules_action=revert
  [[ $(loaded) == "$(owned)" ]]
  play manage-auditd-rules -e @"$tmp/rules.yml" -e "$d2_exception" -e auditd_rules_action=revert
  [[ $(loaded) == "$previous_rules" ]]
  play manage-auditd-rules -e @"$tmp/rules.yml" -e "$d2_exception" -e auditd_rules_action=revert
  unchanged
  phase=upgrade-again
  play manage-auditd-rules -e @"$tmp/rules.yml" -e auditd_rules_action=upgrade
  echo 'PASS: upgrade from the previous helper, replay without write, revert and upgrade again'
  phase=runner-file-event
  [[ $(loaded | grep -c 'trigenys_runner') == 7 ]]
  # Written through a link elsewhere, which a path match on the opened name would miss.
  ln -s /opt/trg-ci-runner/runsvc.sh "$tmp/through"
  printf '# inert\n' | sudo -n tee "$tmp/through" >/dev/null
  # The event names the link, so match the inode of the file that was really written.
  inode=$(sudo -n stat -c %i /opt/trg-ci-runner/runsvc.sh)
  found=false
  for _ in $(seq 1 20); do
    if sudo -n /usr/sbin/ausearch --input-logs -k trigenys_runner >"$tmp/event.log" 2>&1 &&
      grep -q "inode=$inode " "$tmp/event.log"; then
      found=true; break
    fi
    sleep 1
  done
  [[ $found == true ]]
  echo 'PASS: runner fixed files watched from the runner unit and a write through a link recorded'
fi
sudo -n systemctl is-active --quiet auditd.service
[[ $pid == "$(sudo -n /usr/sbin/auditctl -s | awk '$1=="pid"{print $2}')" ]]
expected=$(owned)
[[ -n $expected && $(loaded) == "$expected" ]]
echo 'PASS: actual activation and exactly the owned kernel watches'

phase=benign-event
# A hidden, empty, mode-0600 fixture is never a runnable cron entry. O_EXCL
# creation in the watched directory, then verify only the matching event exists.
fixture=$(sudo -n mktemp /etc/cron.d/.trigenys-sec02d-ci.XXXXXXXX)
sudo -n chmod 0600 -- "$fixture"
sudo -n test ! -x "$fixture"
found=false
for _ in $(seq 1 20); do
  if sudo -n /usr/sbin/ausearch --input-logs -k trigenys_persistence -f "$fixture" >"$tmp/event.log" 2>&1; then
    found=true; break
  fi
  sleep 1
done
[[ $found == true ]]
sudo -n rm -- "$fixture"
fixture=''
lost=$(sudo -n /usr/sbin/auditctl -s | awk '$1=="lost"{print $2}')
[[ $lost =~ ^[0-9]+$ && $lost == "$initial_lost" ]]
# Root-only directory and audit log. Never read/display the event or UID names.
for p in /var/log/audit /var/log/audit/audit.log; do
  read -r owner group mode <<<"$(sudo -n stat -c '%u %g %a' "$p")"
  [[ $owner == 0 && $group == 0 && $mode =~ ^[0-7]{3,4}$ ]]
  (( (8#$mode & 8#077) == 0 ))
done
echo 'PASS: harmless metadata event recorded locally, private log permissions and no increase in kernel lost counter'

if [[ $mode == upgrade ]]; then
  # The real Vector binary reads this VM's journal as an account whose only extra
  # right is the systemd-journal group, and posts to the Worker code on loopback.
  phase=host-export
  : >"$HOME/.ssh/trigenys-ci-fixture"
  rm -- "$HOME/.ssh/trigenys-ci-fixture"
  image='timberio/vector:0.64.0-debian@sha256:7082f74b3b403057f75fdde4233a61e91c665b3c94106cd1792b86c2a5042a63'
  sender_dir=$(mktemp -d /tmp/trg-sender.XXXXXXXX)
  docker pull --quiet "$image" >"$tmp/pull.log"
  container=$(docker create "$image")
  docker cp "$container:/usr/bin/vector" "$sender_dir/vector" >/dev/null
  docker rm "$container" >/dev/null
  sudo -n useradd --system --no-create-home --shell /usr/sbin/nologin --groups systemd-journal trg-ci-sender
  sed "s#^data_dir = .*#data_dir = \"$sender_dir/data\"#" evidence/vector/sender.toml >"$sender_dir/sender.toml"
  chmod 0755 "$sender_dir" "$sender_dir/vector"
  chmod 0644 "$sender_dir/sender.toml"
  sudo -n install -d -o trg-ci-sender -m 0700 "$sender_dir/data"
  LISTEN=127.0.0.1 TIMEOUT_MS=150000 \
    REQUIRE=auditd_change:trigenys_identity,auditd_change:trigenys_persistence,auditd_change:trigenys_authkeys,auditd_tamper:rule_removed,heartbeat: \
    node evidence/vector/e2e/collector.mjs evidence/vector/worker.mjs >"$tmp/collector.log" 2>&1 &
  collector=$!
  sudo -n -u trg-ci-sender env VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true \
    SECOPS_SOURCE_ID=synthetic-e2e SECOPS_COLLECTOR_URL=http://127.0.0.1:8787/v1/ingest \
    SECOPS_INGEST_TOKEN=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
    timeout 170 "$sender_dir/vector" --config "$sender_dir/sender.toml" >"$tmp/vector.log" 2>&1 &
  if ! wait "$collector"; then
    grep -E '^(timeout|answered)' "$tmp/collector.log" | tail -n 5 >&2 || true
    grep -E ' (ERROR|WARN) ' "$tmp/vector.log" | tail -n 5 | cut -c1-200 >&2 || true
    exit 1
  fi
  sudo -n pkill -u trg-ci-sender
  wait || true
  grep '^passed' "$tmp/collector.log"
  echo 'PASS: live kernel records exported by an unprivileged journal reader'
fi

phase=rollback-check
# Benign configuration drift is not ownership drift; preserve exact bytes.
printf '\n# disposable VM rollback drift fixture\n' | sudo -n tee -a /etc/audit/auditd.conf >/dev/null
drift_hash=$(sudo -n sha256sum /etc/audit/auditd.conf)
play manage-auditd-rules --check -e @"$tmp/rules.yml" -e "$d2_exception" -e auditd_rules_action=rollback
[[ $(loaded) == "$expected" ]]
phase=rollback-apply
play manage-auditd-rules -e @"$tmp/rules.yml" -e "$d2_exception" -e auditd_rules_action=rollback
[[ $(sudo -n readlink /etc/systemd/system/auditd.service) == /dev/null ]]
[[ $(sudo -n systemctl is-active auditd.service || true) == inactive ]]
final=$(sudo -n /usr/sbin/auditctl -s)
[[ $(awk '$1=="pid"{print $2}' <<<"$final") == 0 ]]
[[ $(awk '$1=="enabled"{print $2}' <<<"$final") == "$initial_enabled" ]]
[[ $(awk '$1=="failure"{print $2}' <<<"$final") == "$initial_failure" ]]
final_rules=$(sudo -n /usr/sbin/auditctl -l)
[[ -z $final_rules || $final_rules == 'No rules' ]]
sudo -n test -s /var/log/audit/audit.log
sudo -n test -s /var/lib/trigenys-sec02d/rules.json
[[ $(sudo -n sha256sum /etc/audit/auditd.conf) == "$drift_hash" ]]
echo 'PASS: actual rollback restored baseline kernel policy, masked service and preserved changed configuration and evidence'
phase=rollback-replay
saved_state_hash=$(sudo -n sha256sum /var/lib/trigenys-sec02d/rules.json)
play manage-auditd-rules --check -e @"$tmp/rules.yml" -e auditd_rules_action=rollback
play manage-auditd-rules -e @"$tmp/rules.yml" -e auditd_rules_action=rollback
[[ $(sudo -n readlink /etc/systemd/system/auditd.service) == /dev/null ]]
[[ $(sudo -n systemctl is-active auditd.service || true) == inactive ]]
[[ $(sudo -n /usr/sbin/auditctl -s | awk '$1=="pid"{print $2}') == 0 ]]
[[ $(sudo -n /usr/sbin/auditctl -s | awk '$1=="enabled"{print $2}') == "$initial_enabled" ]]
final_rules=$(sudo -n /usr/sbin/auditctl -l)
[[ -z $final_rules || $final_rules == 'No rules' ]]
[[ $(sudo -n sha256sum /var/lib/trigenys-sec02d/rules.json) == "$saved_state_hash" ]]
echo 'PASS: rollback replay maintained exact terminal baseline and transaction record'
