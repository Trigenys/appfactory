# Read retained evidence independently (operator workstation)

Use a dedicated R2 Object Read only credential scoped to the evidence bucket,
not the sender token, not a Cloudflare account-wide admin token and never on
the monitored host. Create/rotate credentials only with owner approval.
Use official AWS CLI v2 and its configured private profile, or an equivalent
S3 client with SigV4. Do not publish names, credentials, output, IPs or
evidence in GitHub or chat. Work in an encrypted/private directory; restrict
permissions and do not enable shell tracing. Substitute locally reviewed
values for the four environment variables below; do not paste them into Git.

```bash
set -euo pipefail
umask 077
: "${R2_ENDPOINT:?}" "${R2_BUCKET:?}" "${R2_PROFILE:?}" "${EVIDENCE_SOURCE:?}"
[[ "$EVIDENCE_SOURCE" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$ ]]
# R2_ENDPOINT = reviewed HTTPS S3 endpoint for the account/jurisdiction.
[[ "$R2_ENDPOINT" = https://* ]]
export AWS_PAGER=""
work=$(mktemp -d)
prefix="evidence/v1/$EVIDENCE_SOURCE/"
aws --profile "$R2_PROFILE" --region auto --endpoint-url "$R2_ENDPOINT" \
  s3api list-objects-v2 --bucket "$R2_BUCKET" --prefix "$prefix" \
  --output json > "$work/inventory.json"
# Paginate normally (do not add --no-paginate or --max-items).
# View inventory privately; object LastModified is receipt/upload, not event time.
jq '.Contents // [] | length' "$work/inventory.json"
```

Select the required objects by LastModified and Key from the private inventory;
include the backlog window if investigating event time. Keys are content hashes,
not chronological. Do not rely on Wrangler object listing or object_count.
Repeated enumeration of an actively written prefix is not a transactional
snapshot: use a closed interval, re-list and reconcile, document gaps.

For each selected key (read into KEY locally), fetch and verify:

```bash
: "${KEY:?selected exact key}"
[[ "$KEY" = "$prefix"* ]]
base=${KEY#"$prefix"}
[[ "$base" =~ ^[a-f0-9]{64}\.jsonl$ ]]
expected=${base%.jsonl}
dest="$work/$base"
[[ ! -e "$dest" && ! -e "$dest.meta.json" ]]
aws --profile "$R2_PROFILE" --region auto --endpoint-url "$R2_ENDPOINT" \
  s3api get-object --bucket "$R2_BUCKET" --key "$KEY" "$dest" \
  --output json > "$dest.meta.json" || { echo "DOWNLOAD FAILED: $base" >&2; exit 1; }
actual=$(sha256sum "$dest" | cut -d' ' -f1)
[[ "$actual" = "$expected" ]] || { echo "HASH MISMATCH, preserve and escalate: $base" >&2; exit 1; }
jq -e --arg sha "$expected" '.Metadata.sha256 == $sha' "$dest.meta.json" >/dev/null ||
  { echo "METADATA MISMATCH, preserve and escalate: $base" >&2; exit 1; }
echo "VERIFIED: $base"
```

Run the block as a script, not pasted line by line: a failure exits the shell.
An object is verified only if its `VERIFIED` line is printed.

If a test fails, preserve artifacts privately and escalate; do not edit or
delete the retained object. A matching digest proves bytes match the content
address, not source authenticity or legal admissibility. Keep original JSONL
and metadata unchanged. Verify the custodian's retention configuration
separately. Deduplicate only in a derived view using source_id + event_id,
flag conflicting duplicates, retain originals. Preserve manifest, transfer
record, UTC acquisition time, requested interval, scope and limitations;
use existing tools/evidence_manifest.py and tools/custody_record.py plus
independent Minisign signer for formal export. Never test deletion of real
evidence. The S3 profile must have no write/delete/lock-management permission.

Derived view of the verified files in `$work`: repeated deliveries are counted
once, and an event_id seen with different contents is listed under `conflicts`.

```bash
cat "$work"/*.jsonl | jq -sc 'group_by([.source_id, .event_id]) | {
  lines: (map(length) | add // 0), unique: length,
  repeated: (map(length - 1) | add // 0),
  conflicts: map(select((unique | length) > 1) | .[0] | [.source_id, .event_id])}'
```

References:
- https://developers.cloudflare.com/r2/api/s3/api/
- https://developers.cloudflare.com/r2/platform/troubleshooting/
- https://developers.cloudflare.com/r2/buckets/event-notifications/
