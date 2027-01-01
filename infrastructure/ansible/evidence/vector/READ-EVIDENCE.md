# Read retained evidence independently (operator workstation)

No new identity or key is needed: use the operator's own sign-in of the official
`cf` CLI (`cf auth login`, in the browser) on the operator workstation, never on
the monitored host, and only the two read commands below.

Trade-off, accepted for this one-operator setup: that sign-in can also write and
delete. The bucket lock is what protects retained evidence, so check separately
that it is still configured. If reading must ever be delegated, create an
"Object Read only" R2 credential scoped to the evidence bucket (owner approval)
and use it through the S3 API instead.

Do not publish names, output, IPs or evidence in GitHub or chat. Work in an
encrypted/private directory; restrict permissions and do not enable shell
tracing. Substitute locally reviewed values for the environment variables; do
not paste them into Git. Heartbeats alone create about one object per minute, so
keep the time window narrow.

```bash
set -euo pipefail
umask 077
: "${R2_BUCKET:?}" "${EVIDENCE_SOURCE:?}" "${SINCE:?}" "${UNTIL:?}"
# SINCE and UNTIL are UTC upload times, for example 2026-01-02T03:00
[[ "$EVIDENCE_SOURCE" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$ ]]
work=$(mktemp -d)
prefix="evidence/v1/$EVIDENCE_SOURCE/"
: > "$work/inventory.jsonl"
cursor=""
while :; do
  cf r2 objects list --bucket-name "$R2_BUCKET" --prefix "$prefix" --per-page 1000 \
    ${cursor:+--cursor "$cursor"} > "$work/page.json" 2> "$work/page.info"
  jq -c '.[]' "$work/page.json" >> "$work/inventory.jsonl"
  # The list is on stdout; the next page cursor is on stderr.
  info=$(sed -n 's/^result_info: //p' "$work/page.info")
  [[ -n "$info" ]] || { echo "NO PAGE INFORMATION, inventory may be incomplete" >&2; exit 1; }
  [[ $(jq -r '.is_truncated' <<< "$info") = "true" ]] || break
  cursor=$(jq -r '.cursor' <<< "$info")
done
jq -r --arg since "$SINCE" --arg until "$UNTIL" \
  'select(.last_modified >= $since and .last_modified < $until) | .key' \
  "$work/inventory.jsonl" | tr -d '\r' > "$work/keys.txt"
echo "selected: $(wc -l < "$work/keys.txt")"
while IFS= read -r key; do
  base=${key#"$prefix"}
  [[ "$key" = "$prefix"* && "$base" =~ ^[a-f0-9]{64}\.jsonl$ ]] ||
    { echo "UNEXPECTED KEY, escalate" >&2; exit 1; }
  cf r2 objects get "$key" --bucket-name "$R2_BUCKET" > "$work/$base" < /dev/null ||
    { echo "DOWNLOAD FAILED: $base" >&2; exit 1; }
  [[ $(sha256sum "$work/$base" | cut -d' ' -f1) = "${base%.jsonl}" ]] ||
    { echo "HASH MISMATCH, preserve and escalate: $base" >&2; exit 1; }
  echo "VERIFIED: $base"
done < "$work/keys.txt"
echo "files are in $work"
```

Run the block as a script, not pasted line by line: a failure exits the shell.
An object is verified only if its `VERIFIED` line is printed. The list and the
download were checked against the local R2 simulation of `cf` 1.4.0 (`--local`);
confirm once on the real bucket before relying on it.

Object `last_modified` is the upload time, not the event time: include the
backlog window when investigating event time. Keys are content hashes, not
chronological. Repeated enumeration of an actively written prefix is not a
transactional snapshot: use a closed interval, re-list and reconcile, document
gaps. Do not rely on Wrangler object listing or object_count.

If a test fails, preserve artifacts privately and escalate; do not edit or
delete the retained object. A matching digest proves bytes match the content
address, not source authenticity or legal admissibility. Keep original JSONL
unchanged. Verify the custodian's retention configuration separately.
Deduplicate only in a derived view using source_id + event_id, flag conflicting
duplicates, retain originals. Preserve manifest, transfer record, UTC
acquisition time, requested interval, scope and limitations; use existing
tools/evidence_manifest.py and tools/custody_record.py plus independent Minisign
signer for formal export. Never test deletion of real evidence.

Derived view of the verified files in `$work`: repeated deliveries are counted
once, and an event_id seen with different contents is listed under `conflicts`.

```bash
cat "$work"/*.jsonl | jq -sc 'group_by([.source_id, .event_id]) | {
  lines: (map(length) | add // 0), unique: length,
  repeated: (map(length - 1) | add // 0),
  conflicts: map(select((unique | length) > 1) | .[0] | [.source_id, .event_id])}'
```

Host events (auditd, CrowdSec, Falco) carry a `count`: several occurrences in
the same window are one line. `agent_health` lines have none: one line is one
report of one agent.

References:
- https://developers.cloudflare.com/r2/api/s3/api/
- https://developers.cloudflare.com/r2/buckets/bucket-locks/
- https://developers.cloudflare.com/r2/api/tokens/
