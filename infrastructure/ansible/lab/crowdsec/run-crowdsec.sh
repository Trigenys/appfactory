#!/usr/bin/env bash
# Isolated upstream CrowdSec parser/scenario-routing replay. No VPS or live traffic.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(uname -m)" = x86_64

image='ghcr.io/crowdsecurity/crowdsec:v1.8.3@sha256:37c8e8120838a18e1e27e1cd175764018143121972f3934ae801129fcc3c3c42'
command -v docker >/dev/null || { echo 'BLOCKED: Docker unavailable' >&2; exit 2; }
docker pull --platform linux/amd64 "$image"

# v1.8.3 explain forks crowdsec with -no-api, but the engine now authenticates
# its watcher eagerly. Supply a temporary loopback-only LAPI in the same
# isolated container. No internet, mapped ports, Hub updates, real credentials,
# host mounts, or bouncers; the normal docker_start.sh is intentionally bypassed.
timeout --kill-after=5s 120s docker run --rm -i --pull never --platform linux/amd64 --network none \
  --cap-drop ALL --security-opt no-new-privileges=true \
  --memory 768m --cpus 1 --pids-limit 128 \
  --entrypoint /bin/bash "$image" -euo pipefail -s <<'LAB'
mkdir -p /etc/crowdsec /var/lib/crowdsec
cp -RP /staging/etc/crowdsec/. /etc/crowdsec/
cp -RP /staging/var/lib/crowdsec/. /var/lib/crowdsec/
printf '%s\n' '0123456789abcdef0123456789abcdef' > /etc/machine-id
config=/etc/crowdsec/config.yaml
# Only patch the disposable container configuration, not the baked Hub.
yq -i '
  .common.log_media = "stdout" |
  .api.server.listen_uri = "127.0.0.1:8080" |
  del(.api.server.online_client) |
  .api.server.disable_usage_metrics_export = true |
  .prometheus.enabled = false |
  .pprof.enabled = false
' "$config"
cscli version
umask 077
# Generate credentials in the container's own database; never print or export them.
if ! cscli -c "$config" machines add synthetic-lab --auto --force \
     --url http://127.0.0.1:8080/ \
     --file /etc/crowdsec/local_api_credentials.yaml >/tmp/machine-registration.log 2>&1; then
  echo "FAIL: temporary LAPI machine registration (credentials/log not exported)" >&2
  exit 1
fi
crowdsec -c "$config" -no-cs -no-capi >/tmp/lapi.log 2>&1 &
lapi=$!
trap 'kill "$lapi" 2>/dev/null || true; wait "$lapi" 2>/dev/null || true' EXIT

# Require real authenticated LAPI readiness before replay. No infinite wait.
ready=false
for attempt in $(seq 1 15); do
  if ! kill -0 "$lapi" 2>/dev/null; then break; fi
  if timeout 3s cscli -c "$config" lapi status >/tmp/lapi-status.log 2>&1; then
    ready=true
    break
  fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  echo "FAIL: local LAPI failed authentication/readiness" >&2
  cat /tmp/lapi.log >&2
  exit 1
fi

positive="May 16 07:50:30 lab sshd[10041]: Invalid user synthetic from 192.0.2.42 port 47738"
negative="May 16 07:50:31 lab sshd[10042]: Accepted publickey for synthetic from 192.0.2.42 port 47739 ssh2"

# The original job concealed the child diagnostic: explain writes the combined
# child output to stdout on error. Always surface parser output from both runs.
replay() {
  local fixture=$1 output=$2
  if ! cscli -c "$config" explain --color no --only-successful-parsers \
       --type syslog --log "$fixture" >"$output" 2>&1; then
    cat "$output" >&2
    echo "FAIL: upstream CrowdSec replay returned nonzero" >&2
    return 1
  fi
  cat "$output"
}
replay "$positive" /tmp/positive.out
replay "$negative" /tmp/negative.out
grep -F "crowdsecurity/sshd-logs" /tmp/positive.out
grep -E "crowdsecurity/ssh-bf([[:space:]]|$)" /tmp/positive.out
if grep -Eq "crowdsecurity/ssh-bf([[:space:]]|$)" /tmp/negative.out; then
  echo "FAIL: negative fixture matched ssh-bf" >&2
  exit 1
fi
echo "PASS: upstream CrowdSec SSH parser and scenario routing; parser replay only"
LAB
