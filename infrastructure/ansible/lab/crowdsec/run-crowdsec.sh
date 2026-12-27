#!/usr/bin/env bash
# Real, isolated CrowdSec parser/scenario-routing replay. No VPS or network traffic.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(uname -m)" = x86_64

# Upstream official GHCR immutable manifest (v1.8.3); see qualification README.
image='ghcr.io/crowdsecurity/crowdsec:v1.8.3@sha256:37c8e8120838a18e1e27e1cd175764018143121972f3934ae801129fcc3c3c42'
command -v docker >/dev/null || { echo 'BLOCKED: Docker unavailable' >&2; exit 2; }
docker pull --platform linux/amd64 "$image"

# Do not launch docker_start.sh: it may update the Hub and start API services.
# Reuse the prebuilt Linux/SSHD parser/scenario collection staged in this image.
# Only Docker pull uses the network; replay has network disabled.
timeout --kill-after=5s 90s docker run --rm --pull never --platform linux/amd64 --network none \
  --cap-drop ALL --security-opt no-new-privileges=true \
  --memory 768m --cpus 1 --pids-limit 128 \
  --entrypoint /bin/bash "$image" -euo pipefail -c '
    mkdir -p /etc/crowdsec /var/lib/crowdsec
    cp -RP /staging/etc/crowdsec/. /etc/crowdsec/
    cp -RP /staging/var/lib/crowdsec/. /var/lib/crowdsec/
    cscli version
    # Positive: fixed synthetic invalid user. Negative: synthetic successful login.
    # Documentation address; no connection is made to it.
    positive="May 16 07:50:30 lab sshd[10041]: Invalid user synthetic from 192.0.2.42 port 47738"
    negative="May 16 07:50:31 lab sshd[10042]: Accepted publickey for synthetic from 192.0.2.42 port 47739 ssh2"
    cscli explain --color no --only-successful-parsers --type syslog --log "$positive" >/tmp/positive.out
    cscli explain --color no --only-successful-parsers --type syslog --log "$negative" >/tmp/negative.out
    cat /tmp/positive.out /tmp/negative.out
    # Successful-login logs may still be parsed by the SSH parser; only the
    # failed-login scenario must be absent from the legitimate fixture.
    grep -F "crowdsecurity/sshd-logs" /tmp/positive.out
    grep -E "crowdsecurity/ssh-bf([[:space:]]|$)" /tmp/positive.out
    if grep -Eq "crowdsecurity/ssh-bf([[:space:]]|$)" /tmp/negative.out; then
      echo "FAIL: negative fixture matched ssh-bf" >&2
      exit 1
    fi
    echo "PASS: upstream CrowdSec SSH parser and scenario routing; parser replay only"
  '
