#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(uname -m)" = x86_64
test -d /sys/kernel/tracing
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
image='docker.io/falcosecurity/falco:0.45.2@sha256:1562a643953f938e02f47319b5214d93a235f11f646d60e9b8a516fd5a64698e'
name="trigenys-falco-runtime-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
tmp="$(mktemp -d)"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
docker pull --platform linux/amd64 "$image"
install -m 0444 runtime-config.yaml runtime-rules.yaml "$tmp/"
printf 'synthetic positive\n' > "$tmp/trigenys-synthetic-falco-positive.txt"
printf 'synthetic negative\n' > "$tmp/trigenys-synthetic-falco-negative.txt"
# Dedicated GitHub-hosted VM, no credentials, no network, no Docker socket,
# no /etc mount, no privileged mode and no SYS_ADMIN fallback. Kernel tracing
# is narrowly authorized via driver capabilities; fail if unavailable.
docker run -d --pull never --name "$name" --network none --read-only \
  --cap-drop ALL --cap-add BPF --cap-add PERFMON --cap-add SYS_PTRACE --cap-add SYS_RESOURCE \
  --security-opt no-new-privileges:true --memory 512m --cpus 1 --pids-limit 128 \
  --tmpfs /tmp:rw,nodev,nosuid,noexec,size=32m \
  --mount type=bind,src=/sys/kernel/tracing,dst=/sys/kernel/tracing,readonly \
  --mount type=bind,src=/proc,dst=/host/proc,readonly \
  --mount "type=bind,src=$tmp/runtime-config.yaml,dst=/lab/runtime-config.yaml,readonly" \
  --mount "type=bind,src=$tmp/runtime-rules.yaml,dst=/lab/runtime-rules.yaml,readonly" \
  --entrypoint /usr/bin/falco "$image" -c /lab/runtime-config.yaml
is_running() { test "$(docker inspect -f '{{.State.Running}}' "$name")" = true; }
matched() {
  docker logs "$name" 2>/dev/null | python3 -c 'import json,sys
found=False
for line in sys.stdin:
 try:
  obj=json.loads(line)
 except ValueError:
  continue
 if isinstance(obj,dict) and obj.get("rule")==sys.argv[1] and obj.get("source")=="syscall":
  found=True
sys.exit(0 if found else 1)' "$1"
}
# Wait for startup, then ensure the unrelated fixture does not match.
negative_seen=false
for attempt in $(seq 1 20); do
  is_running || { docker logs --tail 40 "$name" >&2; exit 1; }
  cat "$tmp/trigenys-synthetic-falco-negative.txt" >/dev/null
  sleep 1
  if matched 'Trigenys Synthetic Negative Control'; then negative_seen=true; break; fi
done
test "$negative_seen" = true || { docker logs --tail 40 "$name" >&2; exit 1; }
if matched 'Trigenys Synthetic File Read'; then echo 'Unexpected alert before positive fixture' >&2; exit 1; fi
# Exercise a harmless open/read; retry through driver initialization.
for attempt in $(seq 1 20); do
  is_running || { docker logs --tail 40 "$name" >&2; exit 1; }
  cat "$tmp/trigenys-synthetic-falco-positive.txt" >/dev/null
  sleep 1
  if matched 'Trigenys Synthetic File Read'; then
    docker stats --no-stream --format 'lab_sample cpu={{.CPUPerc}} mem={{.MemUsage}}' "$name"
    printf '%s\n' '{"synthetic_syscall_detected":true,"production_qualified":false,"driver":"modern_ebpf"}'
    exit 0
  fi
done
echo 'No fixture syscall alert; driver or rule not qualified' >&2
docker logs --tail 40 "$name" >&2
exit 1
