# R2 retention lab — controlled synthetic object only

**Current status:** 11 local mock-client tests pass. No R2 network call, token, real bucket, or retention change performed. This harness can only prove a live lab result after an independently authorized execution; neither mock tests nor offline preflight qualify production.

## Owner/reviewer prerequisites (manual, outside CI)

- Explicitly authorize a newly created, empty, disposable R2 bucket named `trigenys-secops-r2-lab-<12 lowercase hex>` in the independently reviewed account. No production account/bucket credentials, customer data, other applications, inherited lock rules, or public endpoint. The script does not create or delete buckets.
- Owner configures exactly **one enabled Age lock rule** covering a unique prefix `secops-lab/<32 lowercase hex>/`, for 300–3600 seconds. The scope should be reviewed in the provider dashboard; use the shortest appropriate duration. No Date or Indefinite lock. Never weaken existing production retention. This setup is not performed by the harness. 
- Owner generates explicitly bucket-scoped, **Object Read & Write** S3 credentials, limited to this test bucket, not Admin Read & Write. No credentials in Git, report, terminal args, logs, or shared runners. Use `R2_LAB_ACCESS_KEY_ID` and `R2_LAB_SECRET_ACCESS_KEY` in an isolated operator session; revoke after exercise. Do not put Cloudflare REST tokens on a monitored VPS.
- A separate trusted reviewer gets actual lock rules from Cloudflare **GET** `/accounts/{account_id}/r2/buckets/{bucket_name}/lock` with appropriate independently scoped REST read access; saves its successful JSON response in the evidence wrapper below, records the UTC timestamp, and verifies the account/bucket binding. Object credentials cannot inspect or mutate the REST rules. The wrapper is an operator attestation, not a cryptographically attested provider response. Use it within five minutes. Confirm the lock and scope again immediately before execution; owner could change policy concurrently. 
- Review pricing, short retention period, scope, sole synthetic object, and cleanup ownership. No automatic cleanup; retained synthetic object stays until independently reviewed post-expiry cleanup. Apply a new short-lived approval (expiry within 15 minutes). Install a separately reviewed, pinned boto3/botocore version supporting `IfNoneMatch` and checksum config in a disposable operator environment; the script has no installation logic and never uses default credentials.

### Operator-supplied JSON files (private, outside Git)

Approval shape (placeholders need replacement; no token fields):

```json
{
  "schema": "trigenys.secops.r2-lab.v1",
  "account_id": "<32 lowercase hex account ID>",
  "bucket": "trigenys-secops-r2-lab-<12 lowercase hex>",
  "prefix": "secops-lab/<32 lowercase hex>/",
  "disposable_test_bucket": true,
  "scoped_object_rw_credentials": true,
  "retention_seconds": 900,
  "approved_by": "<independent owner/reviewer>",
  "change_reference": "<authorized change record>",
  "approved_until": "<future UTC timestamp within 15 minutes>"
}
```

Owner's verified read-only evidence wrapper (example structure, not actual provider evidence):

```json
{
  "account_id": "<same account>",
  "bucket": "<same test bucket>",
  "observed_at": "<recent UTC timestamp>",
  "response": {
    "success": true,
    "errors": [],
    "result": {
      "rules": [{
        "id": "<owner-reviewed actual ID>",
        "enabled": true,
        "prefix": "<same exact prefix>",
        "condition": {"type": "Age", "maxAgeSeconds": 900}
      }]
    }
  }
}
```

First run offline (no network, no credentials):

```sh
python3 qualify_r2.py --approval /private/lab-approval.json --lock-evidence /private/lab-lock.json
```

Only after separately approved scope and valid preflight, on an operator-controlled disposable system, explicitly invoke with test-only environment credentials:

```sh
python3 qualify_r2.py --approval /private/lab-approval.json --lock-evidence /private/lab-lock.json --execute --confirm-bucket 'trigenys-secops-r2-lab-<12 lowercase hex>'
```

No live operation from GitHub Actions. The endpoint is constructed from the reviewed account ID and the official default-jurisdiction R2 S3 endpoint (regional/custom endpoints are deliberately unsupported). First write is a random fresh single key in the exact approved prefix, using conditional creation `IfNoneMatch="*"`. Check byte-level integrity and content length; then try an unconditional overwrite and single-object delete **only on the synthetic object just created by this execution**. Both must return exactly HTTP 409 and `ObjectLockedByBucketPolicy`. Verify original bytes again after each attempt. Unexpected failure or overwrite success immediately stops; a failed report may still identify one created synthetic object. Never retries writes, never changes or removes rules, never attempts bucket/admin operations, never tests production. A generic AccessDenied (403), PreconditionFailed (412), or timeout is not a successful lock test. JSON reports deliberately use generic errors and no credentials. Keep reports in the independent evidence record; hashes support integrity but do not authenticate provider evidence or actor identity by themselves.

## Provider limits and remaining qualification

Cloudflare documents that a lock prevents deletion and overwrite of existing protected objects, but doesn't stop new objects, and the strictest matching retention rule applies. Multi-object delete can return HTTP 200 while each protected key fails; the test avoids this ambiguity and only uses a single-object delete. An admin with rule-management access can remove or shorten protection; there is no demonstrated independently immutable log if that identity is compromised. This is a short-age **lab** policy, not production retention or a legal hold. S3 credentials with Object Read & Write are bucket-scoped, not write-only; independent custody and narrower architectural permissions remain necessary. This harness does not prove effective credential scope or independently verify the approval/GET record authenticity; an accountable owner must review that boundary, revoke credentials, and record the outcome.

References:
- https://developers.cloudflare.com/r2/buckets/bucket-locks/
- https://developers.cloudflare.com/api/r2/buckets/locks/methods/get/
- https://developers.cloudflare.com/api/r2/buckets/locks/methods/replace/
- https://developers.cloudflare.com/r2/api/tokens/
- https://developers.cloudflare.com/r2/api/s3/conditional-operations/
- https://developers.cloudflare.com/r2/api/error-codes/

## Offline CI

```sh
python3 -m unittest discover -s infrastructure/ansible/lab/r2 -v
```

Tests inject a fake S3 client, validate scope, age, current evidence, one-rule prefix, denial codes, fail-stop logic, and integrity. This is safe in CI and does not require boto3. CI must never run the live command.
