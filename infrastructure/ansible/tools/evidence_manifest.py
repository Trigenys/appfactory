"""Offline integrity inventory for a sealed, flat evidence export directory.

Authenticity is external: a trusted custodian must sign the manifest and retain
the signature independently. This program never uploads or modifies evidence.
"""
import argparse
import datetime as dt
import hashlib
import hmac
import json
import os
import re
import stat
import sys

SCHEMA = "trigenys.evidence.manifest.v1"
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}\Z", re.ASCII)
DIGEST = re.compile(r"[0-9a-f]{64}\Z", re.ASCII)
MAX_FILES = 10000
MAX_MANIFEST_BYTES = 4 * 1024 * 1024


def valid_name(name):
    return isinstance(name, str) and NAME.fullmatch(name) is not None


def fingerprint(s):
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def inventory(directory):
    dfd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        before = os.fstat(dfd)
        names = sorted(os.listdir(dfd))
        if not names or len(names) > MAX_FILES or not all(map(valid_name, names)):
            raise ValueError("invalid export inventory")
        result = []
        for name in names:
            # O_NONBLOCK avoids blocking on an unexpected FIFO before fstat.
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dfd)
            try:
                first = os.fstat(fd)
                if not stat.S_ISREG(first.st_mode) or first.st_nlink != 1:
                    raise ValueError("not a standalone regular file")
                digest = hashlib.sha256()
                total = 0
                while True:
                    chunk = os.read(fd, 1024 * 1024)
                    if not chunk:
                        break
                    digest.update(chunk)
                    total += len(chunk)
                    if total > first.st_size:
                        raise ValueError("file changed during inventory")
                last = os.fstat(fd)
                current = os.stat(name, dir_fd=dfd, follow_symlinks=False)
                if (total != first.st_size or fingerprint(first) != fingerprint(last)
                        or fingerprint(last) != fingerprint(current)):
                    raise ValueError("file changed during inventory")
                result.append({"name": name, "bytes": total, "sha256": digest.hexdigest()})
            finally:
                os.close(fd)
        if names != sorted(os.listdir(dfd)) or fingerprint(before) != fingerprint(os.fstat(dfd)):
            raise ValueError("directory changed during inventory")
        return result
    finally:
        os.close(dfd)


def create(directory):
    return {"schema": SCHEMA, "created_at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
            "files": inventory(directory)}


def no_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def load_manifest(path):
    with open(path, "rb") as stream:
        data = stream.read(MAX_MANIFEST_BYTES + 1)
    if len(data) > MAX_MANIFEST_BYTES:
        raise ValueError("manifest exceeds size limit")
    return json.loads(data, object_pairs_hook=no_duplicates)


def verify(directory, manifest):
    if not isinstance(manifest, dict) or set(manifest) != {"schema", "created_at_utc", "files"} or manifest["schema"] != SCHEMA:
        raise ValueError("invalid manifest schema")
    timestamp = dt.datetime.fromisoformat(manifest["created_at_utc"])
    if timestamp.utcoffset() != dt.timedelta(0):
        raise ValueError("timestamp must be UTC")
    entries = manifest["files"]
    if not isinstance(entries, list) or not 0 < len(entries) <= MAX_FILES:
        raise ValueError("invalid file list")
    names = []
    for entry in entries:
        if (not isinstance(entry, dict) or set(entry) != {"name", "bytes", "sha256"}
                or not valid_name(entry["name"]) or type(entry["bytes"]) is not int
                or entry["bytes"] < 0 or not isinstance(entry["sha256"], str)
                or DIGEST.fullmatch(entry["sha256"]) is None):
            raise ValueError("invalid entry")
        names.append(entry["name"])
    if names != sorted(set(names)):
        raise ValueError("duplicate or unsorted filenames")
    observed = inventory(directory)
    if len(observed) != len(entries):
        return False
    return all(a["name"] == b["name"] and a["bytes"] == b["bytes"]
               and hmac.compare_digest(a["sha256"], b["sha256"]) for a, b in zip(observed, entries))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("create").add_argument("directory")
    check = sub.add_parser("verify")
    check.add_argument("directory")
    check.add_argument("manifest")
    args = parser.parse_args()
    try:
        if args.action == "create":
            print(json.dumps(create(args.directory), sort_keys=True, separators=(",", ":")))
            return 0
        okay = verify(args.directory, load_manifest(args.manifest))
        print(json.dumps({"integrity_match": okay, "signature_verified": False, "authenticity": "not_evaluated"}))
        return 0 if okay else 1
    except (OSError, TypeError, ValueError, OverflowError, RecursionError):
        # Avoid echoing names or raw data from untrusted evidence in logs.
        print("Evidence inventory or verification failed", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
