#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
test "$(uname -m)" = x86_64
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
image='timberio/vector:0.64.0-debian@sha256:7082f74b3b403057f75fdde4233a61e91c665b3c94106cd1792b86c2a5042a63'
tmp="$(mktemp -d)"
receiver="trigenys-vector-mtls-receiver-${GITHUB_RUN_ID:-0}-$$"
sender="trigenys-vector-mtls-sender-${GITHUB_RUN_ID:-0}-$$"
cleanup() {
  docker rm -f "$sender" "$receiver" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
umask 077
mkdir -m 0755 "$tmp/collector" "$tmp/trusted" "$tmp/missing" "$tmp/rogue"
# CA private keys and CSRs stay in the owner-only temporary directory and are never mounted.
for trust in trusted rogue; do
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=Trigenys Synthetic ${trust} CA" \
    -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
    -keyout "$tmp/$trust-ca.key" -out "$tmp/$trust-ca.pem" >/dev/null 2>&1
done

issue_leaf() {
  local name=$1 trust=$2 usage=$3 san=$4 out=$5 serial=$6
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$name" \
    -keyout "$out/$name.key" -out "$tmp/$name-$trust.csr" >/dev/null 2>&1
  printf '%s\n' 'basicConstraints=critical,CA:FALSE' 'keyUsage=critical,digitalSignature,keyEncipherment' \
    "extendedKeyUsage=$usage" "subjectAltName=$san" > "$tmp/$name-$trust.ext"
  openssl x509 -req -days 1 -in "$tmp/$name-$trust.csr" -CA "$tmp/$trust-ca.pem" \
    -CAkey "$tmp/$trust-ca.key" -set_serial "$serial" -extfile "$tmp/$name-$trust.ext" \
    -out "$out/$name.pem" >/dev/null 2>&1
}
issue_leaf collector trusted serverAuth 'IP:127.0.0.1,DNS:collector.lab' "$tmp/collector" 1
issue_leaf source trusted clientAuth 'DNS:source.lab' "$tmp/trusted" 2
issue_leaf source rogue clientAuth 'DNS:source.lab' "$tmp/rogue" 3
for bundle in collector trusted missing rogue; do
  install -m 0444 "$tmp/trusted-ca.pem" "$tmp/$bundle/ca.pem"
done
install -m 0444 receiver.toml "$tmp/collector/vector.toml"
install -m 0444 sender.toml "$tmp/trusted/vector.toml"
install -m 0444 sender.toml "$tmp/rogue/vector.toml"
# The missing-client variant differs only in identity configuration.
sed -E '/^tls\.(crt_file|key_file) = /d' sender.toml > "$tmp/missing/vector.toml"
chmod 0444 "$tmp/missing/vector.toml" "$tmp/collector/"{collector.pem,collector.key} \
  "$tmp/trusted/"{source.pem,source.key} "$tmp/rogue/"{source.pem,source.key}
# The mounted bundle keys are world-readable only inside an owner-only temporary parent,
# to permit the unprivileged container UID. Never mount the CA private key.
openssl verify -purpose sslserver -CAfile "$tmp/trusted-ca.pem" "$tmp/collector/collector.pem" >/dev/null
openssl verify -purpose sslclient -CAfile "$tmp/trusted-ca.pem" "$tmp/trusted/source.pem" >/dev/null
openssl verify -purpose sslclient -CAfile "$tmp/rogue-ca.pem" "$tmp/rogue/source.pem" >/dev/null
if openssl verify -purpose sslclient -CAfile "$tmp/trusted-ca.pem" "$tmp/rogue/source.pem" >/dev/null 2>&1; then
  echo "Unexpected trusted rogue fixture" >&2; exit 1
fi

docker pull --platform linux/amd64 "$image"
flags=(--rm --pull never --platform linux/amd64 --read-only --user 65534:65534
       --cap-drop ALL --security-opt no-new-privileges:true --memory 384m --cpus 1 --pids-limit 64
       --tmpfs /var/lib/vector:rw,noexec,nosuid,nodev,size=16m,uid=65534,gid=65534
       --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,uid=65534,gid=65534)
for bundle in collector trusted missing rogue; do
  timeout 45 docker run "${flags[@]}" --network none -v "$tmp/$bundle:/lab:ro" \
    "$image" validate --no-environment /lab/vector.toml
done

# The receiver has network none; senders share only its isolated loopback namespace.
# Nothing listens on a host interface; there is no bridge route or outbound connection.
docker run -d --name "$receiver" "${flags[@]}" --network none \
  -v "$tmp/collector:/lab:ro" "$image" --config /lab/vector.toml >/dev/null
test "$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$receiver")" = none
ready=0
for i in {1..50}; do
  if docker exec "$receiver" /bin/sh -c 'grep -q "0100007F:1770 .* 0A " /proc/net/tcp'; then ready=1; break; fi
  sleep 0.2
done
if [[ "$ready" != 1 ]]; then
  docker logs "$receiver" >&2 || true
  echo "Receiver listener never became ready" >&2; exit 1
fi
# Ensure only loopback exists, and only the reviewed TCP listener is exposed.
docker exec "$receiver" /bin/sh -c 'test "$(ls /sys/class/net)" = lo'

send() {
  local bundle=$1 event=$2 seq=$3
  printf '{"event":"%s","seq":%d,"password":"SYNTHETIC_NEVER_FORWARD"}\n' "$event" "$seq" |
    timeout --kill-after=5s 45s docker run --name "$sender" -i "${flags[@]}" \
      --network "container:$receiver" -v "$tmp/$bundle:/lab:ro" "$image" \
      --require-healthy=true --config /lab/vector.toml
}
send trusted before_negative 1 > "$tmp/trusted-before.log" 2>&1 || { cat "$tmp/trusted-before.log" >&2; exit 1; }
# Both structurally valid, locally generated client configurations must fail the
# receiver healthcheck; arbitrary process failures/timeouts do not count.
for bundle in missing rogue; do
  set +e
  send "$bundle" "rejected_$bundle" 99 > "$tmp/$bundle.log" 2>&1
  status=$?
  set -e
  if [[ "$status" == 0 || "$status" == 124 || "$status" == 125 || "$status" == 126 || "$status" == 127 || "$status" == 137 ]] ||
     ! grep -Eqi 'health[[:space:]]*check.*fail' "$tmp/$bundle.log"; then
    cat "$tmp/$bundle.log" >&2; echo "Expected authentication healthcheck rejection: $bundle ($status)" >&2; exit 1
  fi
done
# Positive after the negatives establishes that the same receiver remains available.
send trusted after_negative 2 > "$tmp/trusted-after.log" 2>&1 || { cat "$tmp/trusted-after.log" >&2; exit 1; }
for i in {1..30}; do
  docker logs "$receiver" > "$tmp/received.ndjson" 2> "$tmp/receiver.log"
  if grep -q 'after_negative' "$tmp/received.ndjson"; then break; fi
  sleep 0.2
done
python3 - "$tmp/received.ndjson" <<'PY'
import json
import pathlib
import sys

raw = pathlib.Path(sys.argv[1]).read_text()
events = [json.loads(line) for line in raw.splitlines() if line.strip()]
if len(events) != 2 or not all(type(e) is dict for e in events):
    raise SystemExit("Expected exactly two accepted records")
pairs = sorted((e.get("event"), e.get("seq")) for e in events)
if pairs != [("after_negative", 2), ("before_negative", 1)]:
    raise SystemExit("Transport output mismatch")
if any(e.get("source") != "synthetic-mtls-lab" or "password" in e for e in events):
    raise SystemExit("Unexpected source or forbidden field")
if "SYNTHETIC_NEVER_FORWARD" in raw or "rejected_" in raw:
    raise SystemExit("Negative or sensitive fixture forwarded")
print(json.dumps({"result": "LAB_PASS", "vector": "0.64.0", "accepted": 2,
                  "missing_client_identity_rejected": True,
                  "untrusted_client_identity_rejected": True,
                  "production_qualified": False}))
PY
