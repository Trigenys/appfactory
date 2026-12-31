"""Offline continuity review of already authenticated, normalized metadata.

Not a collector, authentication boundary, persistent checkpoint, or storage ACK.
Never emits raw events nor authorizes production based on local input.
"""
import re

SCHEMA = "trigenys.evidence.delivery.v1"
MAX_BATCH = 4096
MAX_SEQUENCE = 2**63 - 1
HEARTBEAT_MAX_AGE_SECONDS = 300  # provisional; qualify using actual transport
IDENTIFIER = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}\Z")
DIGEST = re.compile(r"[a-f0-9]{64}\Z")


def integer(value):
    return type(value) is int and 0 <= value <= MAX_SEQUENCE


def identifier(value):
    return type(value) is str and IDENTIFIER.fullmatch(value) is not None


def result(status, reason, cursor=None):
    return {"status": status, "reason": reason, "candidate_cursor": cursor,
            "durable_ack": False, "qualified": False}


def inspect_delivery(checkpoint, batch, now):
    """Review a batch against independent, trusted control-plane checkpoint.

    Caller must independently authenticate stream/epoch and bind the digest to
    actual stored event bytes. A candidate cursor MUST NOT be committed until
    durable evidence storage and checkpoint update have been qualified.
    """
    if (type(checkpoint) is not dict or set(checkpoint) != {"host", "stream", "epoch", "cursor"}
            or not all(identifier(checkpoint[k]) for k in ("host", "stream", "epoch"))
            or not integer(checkpoint["cursor"]) or not integer(now)):
        return result("blocked", "invalid-checkpoint")
    if (type(batch) is not dict or set(batch) != {"schema", "host", "stream", "epoch", "heartbeat_at",
                                             "produced_through", "dropped_total", "events"}
            or batch["schema"] != SCHEMA):
        return result("blocked", "invalid-batch")
    if any(batch[k] != checkpoint[k] or not identifier(batch[k])
           for k in ("host", "stream", "epoch")):
        return result("blocked", "stream-mismatch")
    heartbeat = batch["heartbeat_at"]
    if not integer(heartbeat) or heartbeat > now or now - heartbeat > HEARTBEAT_MAX_AGE_SECONDS:
        return result("blocked", "heartbeat-stale-or-invalid")
    produced = batch["produced_through"]
    dropped = batch["dropped_total"]
    cursor = checkpoint["cursor"]
    if not integer(produced) or produced < cursor or not integer(dropped):
        return result("blocked", "invalid-producer-counter")
    if dropped:
        return result("blocked", "reported-loss")
    events = batch["events"]
    if type(events) is not list or len(events) > MAX_BATCH:
        return result("blocked", "invalid-events")
    for event in events:
        if (type(event) is not dict or set(event) != {"seq", "sha256"}
                or not integer(event["seq"]) or event["seq"] == 0
                or type(event["sha256"]) is not str or not DIGEST.fullmatch(event["sha256"])):
            return result("blocked", "invalid-event")
        seq = event["seq"]
        if seq <= cursor:
            return result("blocked", "replay-or-out-of-order")
        if seq != cursor + 1:
            return result("blocked", "sequence-gap")
        if seq > produced:
            return result("blocked", "event-ahead-of-producer")
        cursor = seq
    # A lagging source can be healthy eventually, but is not complete now.
    if cursor < produced:
        return result("pending", "producer-ahead", cursor)
    return result("contiguous", "metadata-only", cursor)
