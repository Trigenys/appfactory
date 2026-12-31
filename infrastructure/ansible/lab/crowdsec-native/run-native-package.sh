#!/usr/bin/env bash
# Native Ubuntu archive package qualification, disposable hosted CI only.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(uname -m)" = x86_64
command -v docker >/dev/null || { echo 'BLOCKED: Docker unavailable' >&2; exit 2; }

version='1.4.6-6ubuntu0.24.04.2'
base='ubuntu@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09'
docker pull --platform linux/amd64 "$base"
[[ "$base" == *@sha256:* ]]
echo "Resolved base: $base"
name="sec02c2-fetch-${GITHUB_RUN_ID:-0}-$$"
configured="sec02c2-install-${GITHUB_RUN_ID:-0}-$$"
fetch_image=
runtime_image=
cleanup() {
  docker rm -f "$name" "$configured" >/dev/null 2>&1 || true
  if [[ -n "$runtime_image" ]]; then docker image rm "$runtime_image" >/dev/null 2>&1 || true; fi
  if [[ -n "$fetch_image" ]]; then docker image rm "$fetch_image" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

# APT's signed Ubuntu repository metadata authenticates the downloads. This stage
# may reach Ubuntu mirrors but never installs or executes CrowdSec/dependencies.
timeout --kill-after=5s 180s docker run --name "$name" --platform linux/amd64 --pull never   --security-opt no-new-privileges=true --memory 768m --cpus 1 --pids-limit 128   -e "CROWDSEC_VERSION=$version" -i "$base" /bin/bash -euo pipefail -s <<'FETCH'
export DEBIAN_FRONTEND=noninteractive
test "$(dpkg --print-architecture)" = amd64
grep -qx 'VERSION_ID="24.04"' /etc/os-release
# Preserve fetched debs for the network-none installation stage.
rm -f /etc/apt/apt.conf.d/docker-clean
apt-get update -o Acquire::Retries=2
apt-cache policy crowdsec
apt-get --download-only --no-install-recommends -y install "crowdsec=$CROWDSEC_VERSION" python3-yaml iproute2
shopt -s nullglob
deb=(/var/cache/apt/archives/crowdsec_*.deb)
test "${#deb[@]}" = 1
test "$(dpkg-deb -f "${deb[0]}" Version)" = "$CROWDSEC_VERSION"
test "$(sha256sum "${deb[0]}" | awk '{print $1}')" = 22d6bd7acd9fa13157b1caa2450a713a7b18d0724d05a5c5ad9b8713ba29846b
sha256sum /var/cache/apt/archives/*.deb
if dpkg-query -W -f='${db:Status-Status}' crowdsec 2>/dev/null | grep -qx installed; then
  echo 'FAIL: package executed in download stage' >&2
  exit 1
fi
FETCH
fetch_image=$(docker commit "$name")

# Configure the real package in a network namespace with no external connectivity.
# These are disposable container settings, never changes to the hosted runner.
timeout --kill-after=5s 180s docker run --name "$configured" --platform linux/amd64 --pull never   --network none --security-opt no-new-privileges=true --memory 768m --cpus 1 --pids-limit 128   -e "CROWDSEC_VERSION=$version" -i "$fetch_image" /bin/bash -euo pipefail -s <<'INSTALL'
export DEBIAN_FRONTEND=noninteractive
install -d -m 0755 /etc/crowdsec /etc/systemd/system
umask 077
# Nonempty placeholder prevents the package postinst from registering with CAPI.
printf '%s\n' '# CAPI intentionally disabled; disposable synthetic lab' > /etc/crowdsec/online_api_credentials.yaml
printf '%s\n' '#!/bin/sh' 'exit 101' > /usr/sbin/policy-rc.d
chmod 0755 /usr/sbin/policy-rc.d
ln -s /dev/null /etc/systemd/system/crowdsec.service
printf '%s\n' '0123456789abcdef0123456789abcdef' > /etc/machine-id
if ! apt-get --no-download --no-install-recommends -y install "crowdsec=$CROWDSEC_VERSION" python3-yaml iproute2 >/tmp/native-install.log 2>&1; then
  echo 'FAIL: offline package install/configure; private temporary maintainer output not exported' >&2
  dpkg --audit >&2 || true
  exit 1
fi
test "$(dpkg-query -W -f='${Version}' crowdsec)" = "$CROWDSEC_VERSION"
test "$(readlink /etc/systemd/system/crowdsec.service)" = /dev/null
test "$(cat /etc/crowdsec/online_api_credentials.yaml)" = '# CAPI intentionally disabled; disposable synthetic lab'
test -s /etc/crowdsec/local_api_credentials.yaml
test "$(readlink -f /var/lib/crowdsec/hub/.index.json)" = /usr/share/crowdsec/hub/.index.json
if dpkg-query -W -f='${db:Status-Status} ${Package}\n' 'crowdsec*' | grep -E '^installed .*bouncer'; then
  echo 'FAIL: bouncer package present' >&2
  exit 1
fi
python3 - <<'PY'
from pathlib import Path
for entry in Path('/proc').glob('[0-9]*/comm'):
    try:
        assert entry.read_text().strip() != 'crowdsec', 'CrowdSec unexpectedly running after installation'
    except (FileNotFoundError, PermissionError, ProcessLookupError):
        pass
PY
test "$(ip -o link show | wc -l)" -eq 1
echo 'PASS: package installed offline; service masked, CAPI skipped, offline Hub, no bouncer'
INSTALL
runtime_image=$(docker commit "$configured")

# Only synthetic logs and an ephemeral local API are exercised. No network,
# production data, volumes, published ports, extra privileges or host mounts.
timeout --kill-after=5s 120s docker run --rm --platform linux/amd64 --pull never --network none   --cap-drop ALL --security-opt no-new-privileges=true --memory 768m --cpus 1 --pids-limit 128   -i "$runtime_image" /bin/bash -euo pipefail -s <<'RUNTIME'
config=/etc/crowdsec/config.yaml
python3 - <<'PY'
from pathlib import Path
import yaml
path = Path('/etc/crowdsec/config.yaml')
cfg = yaml.safe_load(path.read_text())
cfg['common']['daemonize'] = False
cfg['common']['log_media'] = 'stdout'
cfg['api']['server']['listen_uri'] = '127.0.0.1:8080'
cfg['api']['server'].pop('online_client', None)
Path('/tmp/native-auth.log').touch()
Path('/tmp/native-acquis.d').mkdir()
Path('/tmp/native-acquis.yaml').write_text('filenames:\n  - /tmp/native-auth.log\nlabels:\n  type: syslog\n')
cfg['crowdsec_service']['acquisition_path'] = '/tmp/native-acquis.yaml'
if 'acquisition_dir' in cfg['crowdsec_service']:
    cfg['crowdsec_service']['acquisition_dir'] = '/tmp/native-acquis.d'
for key in ('prometheus', 'pprof'):
    if key in cfg:
        cfg[key]['enabled'] = False
path.write_text(yaml.safe_dump(cfg, sort_keys=False))
local = Path(str(path) + '.local')
if local.exists():
    override = yaml.safe_load(local.read_text())
    assert isinstance(override, dict) and set(override) <= {'db_config'}
    assert set(override.get('db_config', {})) <= {'use_wal'}
PY
cscli version
crowdsec -c "$config" -t -no-capi
crowdsec -c "$config" -no-cs -no-capi >/tmp/native-lapi.log 2>&1 &
lapi=$!
trap 'kill "$lapi" 2>/dev/null || true; wait "$lapi" 2>/dev/null || true' EXIT
ready=false
for attempt in $(seq 1 15); do
  if ! kill -0 "$lapi" 2>/dev/null; then break; fi
  if timeout 3s cscli -c "$config" lapi status >/tmp/native-status.log 2>&1; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  echo 'FAIL: native local-only LAPI readiness' >&2
  exit 1
fi
# Reserved RFC 5737 synthetic addresses, not real hosts.
positive='May 16 07:50:30 lab sshd[10041]: Invalid user synthetic from 192.0.2.42 port 47738'
negative='May 16 07:50:31 lab sshd[10042]: Accepted publickey for synthetic from 192.0.2.42 port 47739 ssh2'
cscli -c "$config" explain --color no --type syslog --log "$positive" >/tmp/native-positive 2>&1
cscli -c "$config" explain --color no --type syslog --log "$negative" >/tmp/native-negative 2>&1
grep -Fq 'crowdsecurity/sshd-logs' /tmp/native-positive
grep -Eq 'crowdsecurity/ssh-bf([[:space:]]|$)' /tmp/native-positive
if grep -Eq 'crowdsecurity/ssh-bf([[:space:]]|$)' /tmp/native-negative; then
  echo 'FAIL: legitimate synthetic login matched scenario' >&2
  exit 1
fi
echo 'PASS: native package local API and synthetic SSH parser/routing (no enforcement)'
RUNTIME
