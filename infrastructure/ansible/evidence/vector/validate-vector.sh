#!/usr/bin/env bash
# CI-only candidate compiler and transform tests. Does not use Docker secrets, host
# journal, live SSH, R2, external receiver, network, real addresses or key material.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
image="${1:?Pass the existing approved Vector 0.64.0 digest-pinned container image}"
[[ "$image" =~ @sha256:[0-9a-f]{64}$ ]] || {
  printf 'Use the exact reviewed digest-pinned Vector image\n' >&2; exit 2;
}
docker image inspect "$image" >/dev/null
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
cat sender.toml sender-tests.toml > "$work/sender-with-tests.toml"
cat sender.toml diagnostics/diagnostics.toml > "$work/sender-diagnostics.toml"
cat receiver.toml receiver-tests.toml > "$work/receiver-with-tests.toml"
run() {
  docker run --rm --network none --entrypoint vector \
    --env VECTOR_DANGEROUSLY_ALLOW_ENV_VAR_INTERPOLATION=true \
    --env SECOPS_SOURCE_ID=synthetic-ci \
    --env SECOPS_EXPECTED_SOURCE_ID=synthetic-ci \
    --env SECOPS_COLLECTOR_URL=https://collector.invalid/v1/ingest \
    --env SECOPS_INGEST_TOKEN=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
    --env SECOPS_BIND_ADDRESS=127.0.0.1:6000 \
    --mount "type=bind,src=$PWD,dst=/candidate,readonly" \
    --mount "type=bind,src=$work,dst=/fixtures,readonly" \
    "$image" "$@"
}
version="$(run --version)"
[[ "$version" =~ (^|[[:space:]])0\.64\.0([[:space:]]|$) ]] || {
  printf 'Expected Vector 0.64.0; got %s\n' "$version" >&2; exit 2;
}
run validate --no-environment /candidate/sender.toml
run validate --no-environment /candidate/receiver.toml
run validate --no-environment /fixtures/sender-diagnostics.toml
run test /fixtures/sender-with-tests.toml
run test /fixtures/receiver-with-tests.toml
printf '%s\n' 'Vector candidate compiles and synthetic transform tests passed; no native journal, HTTPS delivery or durable receipt was exercised.'
