"""Offline structural/integrity check of a sealed custody journal; no live actions.

The expected head hash and count MUST come from an independently authenticated
anchor. This module does not authenticate custodians or verify signatures.
"""
import argparse
import datetime as dt
import hashlib
import hmac
import json
import re
import sys

SCHEMA = "trigenys.evidence.custody.v1"
ZERO = "0" * 64
MAX_EVENTS = 10000
MAX_BYTES = 8 * 1024 * 1024
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\Z", re.ASCII)
DIGEST = re.compile(r"[0-9a-f]{64}\Z", re.ASCII)
UTC = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z\Z", re.ASCII)
JOURNAL_KEYS = {"schema", "incident_id", "evidence_id", "manifest_sha256", "events"}
EVENT_KEYS = {"sequence", "at_utc", "action", "actor_id", "recipient_id", "reason_ref", "prev_sha256", "event_sha256"}


def identifier(value):
    return type(value) is str and ID.fullmatch(value) is not None


def digest(value):
    return type(value) is str and DIGEST.fullmatch(value) is not None


def timestamp(value):
    if type(value) is not str or UTC.fullmatch(value) is None:
        return None
    try:
        return dt.datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
    except ValueError:
        return None


def event_sha256(journal, event):
    # Bind each event to a specific incident, evidence ID and manifest bytes.
    payload = {k: journal[k] for k in JOURNAL_KEYS - {"events"}}
    payload["event"] = {k: event[k] for k in EVENT_KEYS - {"event_sha256"}}
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")
    return hashlib.sha256(encoded).hexdigest()


def validate(journal, expected_head, expected_count):
    """Return (consistent, reason). No side effects, structural check only."""
    if not digest(expected_head) or type(expected_count) is not int or not 0 < expected_count <= MAX_EVENTS:
        return False, "invalid_anchor"
    if type(journal) is not dict or set(journal) != JOURNAL_KEYS or journal.get("schema") != SCHEMA:
        return False, "invalid_journal"
    if not identifier(journal["incident_id"]) or not identifier(journal["evidence_id"]) or not digest(journal["manifest_sha256"]):
        return False, "invalid_binding"
    events = journal["events"]
    if type(events) is not list or not 0 < len(events) <= MAX_EVENTS or len(events) != expected_count:
        return False, "event_count_mismatch"
    prev = ZERO
    previous_time = None
    custodian = None
    held = False
    for seq, event in enumerate(events, start=1):
        if type(event) is not dict or set(event) != EVENT_KEYS:
            return False, "invalid_event"
        if type(event["sequence"]) is not int or event["sequence"] != seq:
            return False, "sequence_mismatch"
        at = timestamp(event["at_utc"])
        if at is None or (previous_time is not None and at < previous_time):
            return False, "invalid_time_order"
        actor, recipient, action = event["actor_id"], event["recipient_id"], event["action"]
        if not identifier(actor) or not identifier(event["reason_ref"]):
            return False, "invalid_actor_or_reason"
        if type(action) is not str or action not in {"acquire", "transfer", "access", "export", "verify", "hold"}:
            return False, "invalid_action"
        if recipient is not None and not identifier(recipient):
            return False, "invalid_recipient"
        if not digest(event["prev_sha256"]) or not hmac.compare_digest(event["prev_sha256"], prev):
            return False, "broken_link"
        if not digest(event["event_sha256"]) or not hmac.compare_digest(event["event_sha256"], event_sha256(journal, event)):
            return False, "event_digest_mismatch"
        if seq == 1:
            if action != "acquire" or recipient is not None:
                return False, "invalid_acquisition"
            custodian = actor
        else:
            if actor != custodian:
                return False, "not_current_custodian"
            if action in ("transfer", "access", "export"):
                if not identifier(recipient) or recipient == actor:
                    return False, "invalid_recipient"
                if action == "transfer":
                    custodian = recipient
            elif action in ("verify", "hold"):
                if recipient is not None:
                    return False, "unexpected_recipient"
                if action == "hold":
                    if held:
                        return False, "already_held"
                    held = True
            else:
                return False, "invalid_action"
        prev, previous_time = event["event_sha256"], at
    if not hmac.compare_digest(prev, expected_head):
        return False, "anchor_mismatch"
    return True, "consistent"


def unique_keys(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ValueError("duplicate key")
        out[key] = value
    return out


def load_journal(path):
    with open(path, "rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("journal too large")
    return json.loads(data, object_pairs_hook=unique_keys)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("journal")
    parser.add_argument("--expected-head", required=True)
    parser.add_argument("--expected-count", type=int, required=True)
    args = parser.parse_args()
    try:
        consistent, reason = validate(load_journal(args.journal), args.expected_head, args.expected_count)
    except (OSError, ValueError, TypeError, RecursionError, OverflowError):
        consistent, reason = False, "invalid_input"
    print(json.dumps({"consistent": consistent, "reason": reason,
                      "anchor_authenticated": False, "custodians_authenticated": False}))
    return 0 if consistent else 1


if __name__ == "__main__":
    sys.exit(main())
