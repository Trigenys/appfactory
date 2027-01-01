#!/usr/bin/env bash
# Offline end to end: real Vector, real Worker code, synthetic journal, internal
# network without egress. No host journal, account, R2 or real address.
# Usage: run-e2e.sh <vector-image@sha256> [previous-worker.mjs] [sender.toml]
set -euo pipefail
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
image="${1:?Pass the approved Vector 0.64.0 digest-pinned container image}"
previous="${2:-}"
sender="${3:-$here/../sender.toml}"
node_image="node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f"
export MSYS_NO_PATHCONV=1
name="trg-evidence-e2e-$$"
work="$(mktemp -d)"
cleanup() {
  docker rm -f "$name-vector" "$name-collector" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
cp "$here/collector.mjs" "$here/journal.jsonl" "$work/"
tr -d '\r' < "$here/journalctl" > "$work/journalctl"
chmod 0755 "$work" "$work/journalctl"
cp "$here/../worker.mjs" "$here/../host-alerts.mjs" "$here/../notify-receipts.mjs" "$work/"
tr -d '\r' < "$sender" \
  | sed -e '/^\[sources\.\(ssh\|host\)\]$/a journalctl_path = "/e2e/journalctl"' > "$work/sender.toml"
sources=all
grep -q '^\[sources\.host\]$' "$work/sender.toml" || sources=ssh
agents=yes
grep -q '^\[transforms\.agent_allowlist\]$' "$work/sender.toml" || agents=no
workers=(/e2e/worker.mjs)
if [[ -n $previous ]]; then
  cp "$previous" "$work/previous.mjs"
  workers+=(/e2e/previous.mjs)
fi
mount="$work"
command -v cygpath >/dev/null && mount="$(cygpath -m "$work")"

docker network create --internal "$name" >/dev/null
docker run --detach --name "$name-collector" --network "$name" --network-alias collector \
  --memory 512m --cpus 1 --env SOURCES="$sources" --env AGENTS="$agents" --volume "$mount:/e2e:ro" \
  "$node_image" node /e2e/collector.mjs "${workers[@]}" >/dev/null
docker run --detach --name "$name-vector" --network "$name" --memory 1g --cpus 1 \
  --tmpfs /var/lib/trigenys-vector-sender --volume "$mount:/e2e:ro" \
  --env VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true \
  --env SECOPS_SOURCE_ID=synthetic-e2e \
  --env SECOPS_COLLECTOR_URL=http://collector:8787/v1/ingest \
  --env SECOPS_INGEST_TOKEN=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  --entrypoint vector "$image" --config /e2e/sender.toml >/dev/null
status="$(docker wait "$name-collector")"
docker logs "$name-collector" 2>&1 | grep -v '^stored ' | tail -n 20
if [[ $status != 0 ]]; then
  docker logs "$name-collector" 2>&1 | grep '^stored ' | tail -n 20
  docker logs "$name-vector" 2>&1 | tail -n 30
  exit 1
fi
