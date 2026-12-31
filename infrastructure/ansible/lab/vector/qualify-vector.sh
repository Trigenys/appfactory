#!/usr/bin/env bash
set -euo pipefail
# Disposable GitHub-hosted runners only, not production or self-hosted runners.
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(uname -m)" = x86_64
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
image='timberio/vector:0.64.0-debian@sha256:7082f74b3b403057f75fdde4233a61e91c665b3c94106cd1792b86c2a5042a63'
tmp="$(mktemp -d)"
name="trigenys-vector-lab-${RANDOM}-$$"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
chmod 0755 "$tmp"
install -m 0444 vector.toml "$tmp/vector.toml"
docker pull "$image"
flags=(--rm --pull never --network none --read-only --user 65534:65534 --cap-drop ALL
       --security-opt no-new-privileges --memory 384m --cpus 1 --pids-limit 64
       --tmpfs /var/lib/vector:rw,noexec,nosuid,nodev,size=16m,uid=65534,gid=65534
       --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,uid=65534,gid=65534
       -v "$tmp/vector.toml:/lab/vector.toml:ro")
docker run "${flags[@]}" "$image" --version | grep -E '^vector 0\.64\.0([[:space:]]|$)'
docker run "${flags[@]}" "$image" validate --no-environment /lab/vector.toml
# Simulated source only. No actual logs, credentials or devices are mounted.
printf '%s\n' \
  '{"event":"auth_test","seq":1,"password":"SYNTHETIC_NEVER_FORWARD","body":"SYNTHETIC_PAYLOAD"}' \
  '{"event":"runtime_test","seq":2,"authorization":"SYNTHETIC_NEVER_FORWARD"}' \
  '{"event":"malformed","seq":{}}' |
  timeout 60 docker run --name "$name" -i "${flags[@]}" "$image" --config /lab/vector.toml > "$tmp/received.ndjson"
python3 - "$tmp/received.ndjson" <<'PY'
import json
import pathlib
import sys
p = pathlib.Path(sys.argv[1])
received = [json.loads(line) for line in p.read_text().splitlines() if line.strip()]
expected = [
    {"source": "synthetic-lab", "event": "auth_test", "seq": 1},
    {"source": "synthetic-lab", "event": "runtime_test", "seq": 2},
]
if sorted(received, key=lambda e: e.get("seq", -1)) != expected:
    raise SystemExit("Vector routing/allowlist check failed")
print("Vector lab: 2/2 valid events, malformed rejected, sensitive fixture fields absent")
PY
