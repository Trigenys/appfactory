"""Opt-in R2 lock qualification. No bucket/configuration changes; one synthetic object.
Default is offline preflight; unit tests use only in-memory fake S3 clients.
"""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import uuid


class Blocked(Exception):
    pass


class Failed(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Blocked(message)


def utc(value):
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, ValueError):
        raise Blocked("invalid UTC timestamp") from None
    require(dt.utcoffset() == timedelta(0), "timestamp must be UTC")
    return dt


def preflight(scope, evidence, now=None):
    now = now or datetime.now(timezone.utc)
    require(isinstance(scope, dict) and isinstance(evidence, dict), "expected JSON objects")
    require(scope.get("schema") == "trigenys.secops.r2-lab.v1", "invalid approval schema")
    require(scope.get("disposable_test_bucket") is True, "disposable bucket attestation required")
    require(scope.get("scoped_object_rw_credentials") is True, "test-only credential attestation required")
    account = scope.get("account_id", "")
    bucket = scope.get("bucket", "")
    prefix = scope.get("prefix", "")
    require(isinstance(account, str) and re.fullmatch(r"[0-9a-f]{32}", account), "invalid account ID")
    require(isinstance(bucket, str) and re.fullmatch(r"trigenys-secops-r2-lab-[0-9a-f]{12}", bucket), "test bucket name required")
    require(isinstance(prefix, str) and re.fullmatch(r"secops-lab/[0-9a-f]{32}/", prefix), "unique approved test prefix required")
    for field in ("approved_by", "change_reference"):
        value = scope.get(field)
        require(isinstance(value, str) and 1 <= len(value.strip()) <= 160, f"{field} required")
    retention = scope.get("retention_seconds")
    require(type(retention) is int and 300 <= retention <= 3600, "only short Age retention (300-3600s) permitted")
    require(now < utc(scope.get("approved_until", "")) <= now + timedelta(minutes=15), "approval must expire within 15 minutes")
    require(evidence.get("account_id") == account and evidence.get("bucket") == bucket,
            "lock evidence does not match approved account/bucket")
    observed = utc(evidence.get("observed_at", ""))
    require(timedelta(0) <= now - observed <= timedelta(minutes=5), "lock evidence stale or in the future")
    response = evidence.get("response")
    require(isinstance(response, dict) and response.get("success") is True and not response.get("errors"),
            "lock evidence must be successful Cloudflare GET")
    result = response.get("result")
    require(isinstance(result, dict), "missing lock rule result")
    rules = result.get("rules")
    # Refuse all extra rules, including overlapping wildcard/indefinite rules.
    require(isinstance(rules, list) and len(rules) == 1 and isinstance(rules[0], dict),
            "exactly one test lock rule required")
    rule = rules[0]
    require(rule.get("enabled") is True and rule.get("prefix") == prefix and
            rule.get("condition") == {"type": "Age", "maxAgeSeconds": retention} and
            isinstance(rule.get("id"), str) and bool(rule["id"].strip()), "unexpected lock rule")
    return account, bucket, prefix


def check_lock_denial(operation, method, **kwargs):
    try:
        method(**kwargs)
    except Exception as exc:
        response = getattr(exc, "response", {})
        if isinstance(response, dict):
            error = response.get("Error", {})
            meta = response.get("ResponseMetadata", {})
            if (isinstance(error, dict) and isinstance(meta, dict)
                    and error.get("Code") == "ObjectLockedByBucketPolicy"
                    and meta.get("HTTPStatusCode") == 409):
                return
        raise Failed(f"{operation}: expected exact R2 lock error (409)") from None
    raise Failed(f"{operation}: unexpectedly permitted; halt")


def verify_read(client, bucket, key, body):
    try:
        response = client.get_object(Bucket=bucket, Key=key)
        stream = response["Body"]
        try:
            actual = stream.read(len(body) + 1)
        finally:
            stream.close()
        if response.get("ContentLength") != len(body) or actual != body:
            raise Failed("read-back integrity mismatch")
    except Failed:
        raise
    except Exception:
        raise Failed("read-back operation failed") from None


def qualify(client, scope, evidence, *, now=None, nonce=None, report=None):
    _, bucket, prefix = preflight(scope, evidence, now)
    nonce = nonce or uuid.uuid4().hex
    require(isinstance(nonce, str) and re.fullmatch("[0-9a-f]{32}", nonce), "invalid test nonce")
    key = prefix + nonce + ".json"
    body = (json.dumps({"synthetic": True, "nonce": nonce}, sort_keys=True) + "\n").encode()
    if report is not None:
        report.update({"bucket": bucket, "key": key, "sha256": hashlib.sha256(body).hexdigest(),
                       "production_qualified": False})
    try:
        # Fresh key only; IfNoneMatch avoids overwriting an existing object even if a collision occurs.
        client.put_object(Bucket=bucket, Key=key, Body=body, IfNoneMatch="*", ContentType="application/json")
    except Exception:
        raise Failed("initial conditional upload failed; check test key with owner") from None
    verify_read(client, bucket, key, body)
    check_lock_denial("overwrite", client.put_object, Bucket=bucket, Key=key,
                     Body=b'{"synthetic":true,"overwrite_attempt":true}\n', ContentType="application/json")
    verify_read(client, bucket, key, body)
    check_lock_denial("delete", client.delete_object, Bucket=bucket, Key=key)
    verify_read(client, bucket, key, body)
    return {"upload": "created", "read_integrity": "verified",
            "overwrite": "denied_409_ObjectLockedByBucketPolicy",
            "delete": "denied_409_ObjectLockedByBucketPolicy",
            "cleanup": "not_performed"}


def load_json(path):
    require(Path(path).stat().st_size <= 65536, "input JSON too large")
    def unique(pairs):
        values = {}
        for key, value in pairs:
            require(key not in values, "duplicate input JSON key")
            values[key] = value
        return values
    return json.loads(Path(path).read_text(), object_pairs_hook=unique)


def live_client(account):
    # Deliberately no default credential chain, config/profile, or endpoint argument.
    access = os.getenv("R2_LAB_ACCESS_KEY_ID")
    secret = os.getenv("R2_LAB_SECRET_ACCESS_KEY")
    require(access and secret, "explicit test-only R2_LAB credentials required")
    try:
        import boto3
        from botocore.config import Config
    except ImportError:
        raise Blocked("approved boto3/botocore release is required for live run") from None
    return boto3.session.Session().client(
        "s3", endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
        aws_access_key_id=access, aws_secret_access_key=secret,
        region_name="auto", verify=True,
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"},
                      proxies={}, connect_timeout=5, read_timeout=10,
                      retries={"total_max_attempts": 1},
                      request_checksum_calculation="when_required",
                      response_checksum_validation="when_required"))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--approval", required=True)
    parser.add_argument("--lock-evidence", required=True)
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--confirm-bucket")
    args = parser.parse_args(argv)
    report = {"schema": "trigenys.r2.qualify-result.v1", "production_qualified": False,
              "network_executed": False, "cleanup": "not_performed"}
    try:
        scope, evidence = load_json(args.approval), load_json(args.lock_evidence)
        account, bucket, _ = preflight(scope, evidence)
        if not args.execute:
            report["status"] = "PREFLIGHT_ONLY"
        else:
            require(args.confirm_bucket == bucket, "exact test bucket confirmation required")
            require(os.getenv("CI") not in {"true", "1"} and os.getenv("GITHUB_ACTIONS") != "true",
                    "live R2 qualification must not run in CI")
            client = live_client(account)
            report["network_executed"] = True
            report.update(qualify(client, scope, evidence, report=report))
            report["status"] = "LAB_PASS"
        code = 0
    except (Blocked, Failed) as exc:
        report.update(status="BLOCKED" if isinstance(exc, Blocked) else "LAB_FAIL", reason=str(exc))
        code = 2 if isinstance(exc, Blocked) else 1
    except Exception:
        # Never print raw SDK exceptions or credentials.
        report.update(status="BLOCKED", reason="invalid input or unavailable client; manual review required")
        code = 2
    print(json.dumps(report, sort_keys=True))
    return code


if __name__ == "__main__":
    sys.exit(main())
