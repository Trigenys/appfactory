#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]]
dir="${1:?private destination required}"
mkdir -m 700 -- "$dir"
here="$(cd "$(dirname "$0")" && pwd)"
# Values come only from the reviewed canonical lock, not the scanned repository.
for name in gitleaks osv; do
  url="$(node -p 'require(process.argv[1]).tools[process.argv[2]].url' "$here/scanner-lock.json" "$name")"
  digest="$(node -p 'require(process.argv[1]).tools[process.argv[2]].sha256' "$here/scanner-lock.json" "$name")"
  curl --fail --silent --show-error --location --retry 2 --connect-timeout 15 --max-time 120 --proto '=https' --proto-redir '=https' "$url" -o "$dir/$name.download"
  printf '%s  %s\n' "$digest" "$dir/$name.download" | sha256sum --check --status
  if [[ "$name" == gitleaks ]]; then
    tar -xOzf "$dir/$name.download" gitleaks > "$dir/gitleaks"
  else
    mv -- "$dir/$name.download" "$dir/osv"
  fi
  chmod 500 "$dir/$name"
  rm -f -- "$dir/$name.download"
done
