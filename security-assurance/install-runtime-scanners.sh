#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]]
dir="${1:?new private directory required}"
shift
(($#)) || set -- trivy zap   # optional tool selection; default unchanged
mkdir -m 700 -- "$dir"
here="$(cd "$(dirname "$0")" && pwd)"
for name; do
  [[ "$name" == trivy || "$name" == zap ]]
  url="$(node -p 'require(process.argv[1]).tools[process.argv[2]].url' "$here/runtime-lock.json" "$name")"
  digest="$(node -p 'require(process.argv[1]).tools[process.argv[2]].sha256' "$here/runtime-lock.json" "$name")"
  curl --fail --silent --show-error --location --retry 2 --connect-timeout 15 --max-time 240 --proto '=https' --proto-redir '=https' "$url" -o "$dir/$name.tar.gz"
  printf '%s  %s\n' "$digest" "$dir/$name.tar.gz" | sha256sum --check --status
  if [[ "$name" == trivy ]]; then
    tar -xOzf "$dir/$name.tar.gz" trivy > "$dir/trivy"
    chmod 500 "$dir/trivy"
  else
    mkdir -m 700 "$dir/zap"
    tar --no-same-owner --no-same-permissions -xzf "$dir/$name.tar.gz" --strip-components=1 -C "$dir/zap"
    test -f "$dir/zap/zap.sh"
  fi
  rm -f -- "$dir/$name.tar.gz"
done
