#!/usr/bin/env bash
set -euo pipefail

# Scoped to a disposable GitHub-hosted lab; never run on a production Docker host.
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ]] ; then
  printf '%s\n' 'Falco static lab only runs on a disposable GitHub-hosted runner' >&2
  exit 2
fi
if [[ "$(uname -m)" != x86_64 ]] ; then
  printf '%s\n' 'Falco pinned image is qualified on linux/amd64 only' >&2
  exit 2
fi
image='docker.io/falcosecurity/falco:0.45.2@sha256:1562a643953f938e02f47319b5214d93a235f11f646d60e9b8a516fd5a64698e'
fixture_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
tmp="$(mktemp -d)"
container="trigenys-falco-static-${GITHUB_RUN_ID:-0}-${GITHUB_RUN_ATTEMPT:-0}-$$"
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT

docker pull --platform linux/amd64 "$image"
# Only fixture directory is mounted; no /host, docker socket, devices, host PID
# namespace, privileged mode, kernel probe, or capabilities. No network at run time.
run_falco() {
  timeout --kill-after=5s 60s docker run --rm --pull never --platform linux/amd64 \
    --name "$container" --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --user 65534:65534 \
    --pids-limit 128 --memory 256m --cpus 1 \
    --mount "type=bind,src=$fixture_dir,dst=/lab-fixtures,readonly" \
    --entrypoint /usr/bin/falco "$image" "$@"
}

run_falco --version >"$tmp/version.txt" 2>&1
grep -Eqi '(^|[^0-9])0\.45\.2([^0-9]|$)' "$tmp/version.txt"
run_falco --validate /lab-fixtures/falco-valid-rules.yaml >"$tmp/valid.txt" 2>&1 || {
  cat "$tmp/valid.txt" >&2
  exit 1
}

set +e
run_falco --validate /lab-fixtures/falco-invalid-rules.yaml >"$tmp/invalid.txt" 2>&1
negative_status=$?
set -e
# Reject Docker start errors and timeouts, not just an arbitrary nonzero status.
if [[ "$negative_status" != 1 ]] || ! grep -Fq 'evt.trigenys_invalid_field' "$tmp/invalid.txt"; then
  printf '%s\n' "Invalid rule did not produce a field-specific parser failure (exit $negative_status)" >&2
  cat "$tmp/invalid.txt" >&2
  exit 1
fi
printf '%s\n' '{"schema":"trigenys.falco.static-lab.v1","image_digest":"sha256:1562a643953f938e02f47319b5214d93a235f11f646d60e9b8a516fd5a64698e","version":"0.45.2","valid_fixture":"accepted","negative_fixture":"rejected","runtime_events_tested":false,"production_qualified":false}'
