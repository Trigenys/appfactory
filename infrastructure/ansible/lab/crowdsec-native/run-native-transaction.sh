#!/usr/bin/env bash
# Exercise the *real* staged production helper inside a disposable Ubuntu systemd
# container ONLY. No remote inventory, host mounts, host networking or published
# ports. Privilege is necessary for private namespaces and systemd, and is allowed
# only on an ephemeral GitHub-hosted runner; never invoke on a self-hosted runner.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && $(uname -m) == x86_64 ]]
command -v docker >/dev/null || { echo 'BLOCKED: Docker unavailable' >&2; exit 2; }

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
helper="$here/../../playbooks/files/crowdsec-native-transaction.sh"
[[ -f $helper && ! -L $helper ]]
base='ubuntu@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09'
tag="sec02c2-transaction-${GITHUB_RUN_ID:-0}-$$"
bootstrap="$tag-bootstrap"
runtime="$tag-runtime"
network="$tag-net"
image=
cleanup() {
  docker rm -f "$runtime" "$bootstrap" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  [[ -z $image ]] || docker image rm "$image" >/dev/null 2>&1 || true
}
trap cleanup EXIT
# Do not print private/package-maintainer diagnostics, journal contents or credentials.
trap 'echo "FAIL: disposable transaction harness at line $LINENO" >&2' ERR

timeout --kill-after=5s 180s docker pull --platform linux/amd64 "$base"
# Bootstrap only systemd/test-fixture prerequisites in a separate unprivileged
# container. Keep authenticated APT indices for the transaction's stage action.
timeout --kill-after=5s 240s docker run --name "$bootstrap" --platform linux/amd64 --pull never \
  --security-opt no-new-privileges=true --memory 1g --cpus 2 --pids-limit 256 -i "$base" \
  /bin/bash -euo pipefail -s <<'BOOTSTRAP'
export DEBIAN_FRONTEND=noninteractive
rm -f /etc/apt/apt.conf.d/docker-clean
# Suppress Debian service starts in this throwaway image build; remove guard
# afterwards because the actual transaction installs and removes its own.
printf '%s\n' '#!/bin/sh' 'exit 101' >/usr/sbin/policy-rc.d
chmod 0755 /usr/sbin/policy-rc.d
apt-get update -o Acquire::Retries=2 >/tmp/bootstrap.log 2>&1
apt-get --no-install-recommends -y install systemd systemd-sysv dbus iproute2 nftables libsqlite3-0 >>/tmp/bootstrap.log 2>&1
rm -f /usr/sbin/policy-rc.d /tmp/bootstrap.log
# SQLite's package metadata must exercise the "never installed" CrowdSec state.
test "$(dpkg-query -W -f='${db:Status-Abbrev}' crowdsec | xargs)" = un
systemd-machine-id-setup >/dev/null
test -z "$(dpkg --audit)"
BOOTSTRAP
image=$(docker commit "$bootstrap")

# Stage needs authenticated Ubuntu mirrors. Use a throwaway bridge network,
# then detach it before installation: no Internet access in the runtime test.
docker network create --driver bridge "$network" >/dev/null
docker create --name "$runtime" --platform linux/amd64 --pull never \
  --network "$network" --privileged --cgroupns private \
  --memory 1g --cpus 2 --pids-limit 512 --hostname sec02c2-synthetic \
  --tmpfs /run --tmpfs /run/lock --stop-timeout 5 "$image" /sbin/init >/dev/null
docker start "$runtime" >/dev/null

inside() {
  timeout --kill-after=5s 150s docker exec "$runtime" "$@"
}
ready=false
for try in $(seq 1 30); do
  if inside systemctl is-active --quiet systemd-journald.service; then ready=true; break; fi
  sleep 1
done
[[ $ready == true ]] || { echo 'BLOCKED: disposable systemd/journald is unavailable' >&2; exit 2; }
# Use docker cp (not a host bind mount) to run exactly the committed helper.
docker cp "$helper" "$runtime:/root/transaction.sh"
inside chmod 0700 /root/transaction.sh
# The script's anti-CI guard is not changed. This local docker exec targets only
# the newly created disposable container; it never reaches a remote host.
action() { inside env -u GITHUB_ACTIONS -u CI /bin/bash /root/transaction.sh "$@"; }

before=$(inside dpkg-query -W -f='${Package}\t${db:Status-Abbrev}\t${Version}\n')
action stage check not-staged
inside test ! -e /var/lib/trigenys-sec02c2
inside test ! -e /var/cache/apt/archives/trigenys-sec02c2
action stage apply not-staged
[[ $(inside dpkg-query -W -f='${Package}\t${db:Status-Abbrev}\t${Version}\n') == "$before" ]]
digest=$(inside sha256sum /var/lib/trigenys-sec02c2/packages.tsv | cut -d' ' -f1)
[[ $digest =~ ^[0-9a-f]{64}$ ]]
echo 'PASS: stage check/apply and no dpkg state change'

docker network disconnect "$network" "$runtime"
[[ $(inside ip -o link show | wc -l) == 1 ]]
before_firewall=$(inside nft list ruleset)
# Refuse modified archives before writing configuration/mask; then restore the
# exact bytes for the real install. The only data here are package binaries.
inside /bin/bash -euo pipefail -c '
  f=$(find /var/cache/apt/archives/trigenys-sec02c2 -maxdepth 1 -name "crowdsec_*.deb" -print -quit)
  test -n "$f"; cp "$f" /tmp/c2-archive.backup; printf "\\0" >>"$f"
'
if action install check "$digest" || action install apply "$digest"; then
  echo 'FAIL: tampered archive was accepted' >&2; exit 1
fi
inside test ! -e /etc/crowdsec
inside test ! -e /etc/systemd/system/crowdsec.service
inside test ! -e /var/lib/trigenys-sec02c2/installed.sha256
inside /bin/bash -euo pipefail -c '
  f=$(find /var/cache/apt/archives/trigenys-sec02c2 -maxdepth 1 -name "crowdsec_*.deb" -print -quit)
  test -n "$f"; cat /tmp/c2-archive.backup >"$f"; rm /tmp/c2-archive.backup
'
action install check "$digest"
inside test ! -e /etc/crowdsec
action install apply "$digest"
[[ $(inside readlink /etc/systemd/system/crowdsec.service) == /dev/null ]]
if inside systemctl is-active --quiet crowdsec.service; then
  echo 'FAIL: offline installation started service' >&2; exit 1
fi
inside test ! -e /usr/sbin/policy-rc.d
echo 'PASS: install check/apply with archive tamper refusal and masked service'

# A synthetic unit emits journald records labeled exactly ssh.service. No
# OpenSSH daemon modification, actual authentication attempt or real source.
inside systemd-run --quiet --wait --collect --unit=ssh.service \
  --property=Type=oneshot --property=SyslogIdentifier=sshd \
  /bin/echo 'synthetic journal acquisition seed'
inside journalctl --sync
inside /bin/bash -c 'test -n "$(journalctl -q -n 1 --no-pager -o cat _SYSTEMD_UNIT=ssh.service)"'
# Transient units can remain in systemd's garbage-collection queue even after
# --wait. Ensure the name is reusable before the second fixture.
collected=false
for try in $(seq 1 30); do
  if [[ $(inside systemctl show -p LoadState --value ssh.service 2>/dev/null || true) == not-found ]]; then collected=true; break; fi
  sleep 1
done
[[ $collected == true ]] || { echo 'BLOCKED: fixture unit did not collect' >&2; exit 2; }
action activate check "$digest"
[[ $(inside readlink /etc/systemd/system/crowdsec.service) == /dev/null ]]
action activate apply "$digest"
inside systemctl is-active --quiet crowdsec.service
[[ $(inside systemctl show -p PrivateNetwork --value crowdsec.service) == yes ]]
pid=$(inside systemctl show -p MainPID --value crowdsec.service)
[[ $pid =~ ^[1-9][0-9]*$ ]]
[[ $(inside nsenter -t "$pid" -n -- ip -o link show | wc -l) == 1 ]]
[[ -z $(inside ss -H -lnt 'sport = :8080') ]]
inside nsenter -t "$pid" -n -- cscli lapi status >/dev/null 2>&1
inside /bin/bash -euo pipefail -c '
  if dpkg-query -W -f="${db:Status-Status} ${Package}\n" "crowdsec*" | grep -Eq "^installed .*bouncer"; then exit 1; fi
'
# Feed only RFC 5737 fixture records. They originate from the journal test unit,
# with no login attempts or actual attackers. Require the real parser/scenario
# to produce a local alert; do not expose alert contents in CI.
inside systemd-run --quiet --wait --collect --unit=ssh.service \
  --property=Type=oneshot --property=SyslogIdentifier=sshd \
  /bin/bash -c 'for i in $(seq 1 12); do echo "Invalid user synthetic from 192.0.2.42 port $((40000+i))"; sleep 0.2; done'
inside journalctl --sync
alert=false
for try in $(seq 1 20); do
  if inside nsenter -t "$pid" -n -- cscli alerts list 2>/dev/null | grep -Fq '192.0.2.42'; then alert=true; break; fi
  sleep 1
done
[[ $alert == true ]] || { echo 'FAIL: no local alert from synthetic ssh.service journal' >&2; exit 1; }
[[ $(inside nft list ruleset) == "$before_firewall" ]]
echo 'PASS: activation and isolated LAPI; synthetic journald alert; no bouncer or firewall changes'

action rollback check "$digest"
inside systemctl is-active --quiet crowdsec.service
action rollback apply "$digest"
[[ $(inside readlink /etc/systemd/system/crowdsec.service) == /dev/null ]]
[[ $(inside systemctl is-active crowdsec.service || true) == inactive ]]
inside test -s /var/lib/trigenys-sec02c2/packages.tsv
inside test -s /var/lib/trigenys-sec02c2/installed.sha256
action rollback check "$digest"
action rollback apply "$digest"
[[ $(inside readlink /etc/systemd/system/crowdsec.service) == /dev/null ]]
[[ $(inside systemctl is-active crowdsec.service || true) == inactive ]]
if action activate check "$digest"; then
  echo 'FAIL: activation check accepted terminal rollback state' >&2; exit 1
fi
[[ $(inside readlink /etc/systemd/system/crowdsec.service) == /dev/null ]]
[[ $(inside systemctl is-active crowdsec.service || true) == inactive ]]
[[ $(inside nft list ruleset) == "$before_firewall" ]]
echo 'PASS: rollback check/apply/replay with retained transaction records; synthetic container only'
