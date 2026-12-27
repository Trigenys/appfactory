#!/usr/bin/env bash
set -euo pipefail
# This script is intentionally restricted to disposable GitHub-hosted runners.
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(uname -m)" = x86_64
cd "$(dirname "${BASH_SOURCE[0]}")"
image="trigenys-opencanary-lab:${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
trap 'docker image rm -f "$image" >/dev/null 2>&1 || true' EXIT
docker build --pull --platform linux/amd64 --tag "$image" .
# No mounts, port publication, environment/credentials, host namespaces or privileges.
timeout 60 docker run --rm --init --network none --read-only \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges --memory 384m \
  --cpus 1 --pids-limit 64 "$image"
