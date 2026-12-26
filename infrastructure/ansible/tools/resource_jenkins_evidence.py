"""Shadow-only authenticated Jenkins event envelopes.

HMAC authenticates the emitter's claim, not its truth. Never release resources
or grant execution based on this module. Keys are supplied privately by the
caller, not stored in the replay ledger. The ledger is single-writer SQLite.
"""
import hashlib
import hmac
import json
import re
import unicodedata

_MAX = 2**53 - 1
_DOMAIN = b"trigenys/iro/jenkins-evidence/v1\0"
_RUN_FIELDS = {"controller_id", "job_id", "queue_id", "attempt", "revision"}
_EVENT_FIELDS = {"version", "source", "actor_id", "run", "request_id",
                 "event_id", "observed_ms", "kind", "evidence_ref"}
_KINDS = {
    "controller": {"queued", "dispatched", "queue-cancelled", "terminal-reported", "agent-lost"},
    "agent": {"running", "process-exited"},
}


def _identity(value, limit=128):
    return (isinstance(value, str) and 0 < len(value) <= limit
            and value == value.strip()
            and not any(unicodedata.category(ch).startswith("C") for ch in value))


def _positive(value):
    return type(value) is int and 0 < value <= _MAX


def _canonical(value):
    # Exact v1 signing profile: sorted keys, ASCII JSON, no insignificant
    # whitespace, only the strictly validated field types below.
    return json.dumps(value, sort_keys=True, ensure_ascii=True,
                      separators=(",", ":"), allow_nan=False).encode("ascii")


def _run(run):
    if not isinstance(run, dict) or set(run) != _RUN_FIELDS:
        raise ValueError("invalid run identity")
    if not _identity(run["controller_id"]) or not _identity(run["job_id"], 512):
        raise ValueError("invalid run identity")
    if not _positive(run["queue_id"]) or not _positive(run["attempt"]):
        raise ValueError("invalid run identity")
    revision = run["revision"]
    if not isinstance(revision, str) or not re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", revision):
        raise ValueError("invalid immutable revision")


def request_id(run):
    """Stable digest binds controller, job, queue item, attempt and revision."""
    _run(run)
    return "jenkins-" + hashlib.sha256(_canonical(run)).hexdigest()


def _event(event):
    if not isinstance(event, dict) or set(event) != _EVENT_FIELDS:
        raise ValueError("invalid event envelope")
    if type(event["version"]) is not int or event["version"] != 1:
        raise ValueError("invalid event version")
    source, kind = event["source"], event["kind"]
    if not isinstance(source, str) or source not in _KINDS or not isinstance(kind, str) or kind not in _KINDS[source]:
        raise ValueError("invalid event kind for source")
    if not _identity(event["actor_id"]) or not _identity(event["event_id"]):
        raise ValueError("invalid event identity")
    if not _identity(event["evidence_ref"], 512) or not _positive(event["observed_ms"]):
        raise ValueError("invalid evidence metadata")
    if event["request_id"] != request_id(event["run"]):
        raise ValueError("invalid request binding")
    if source == "controller" and event["actor_id"] != event["run"]["controller_id"]:
        raise ValueError("invalid controller identity")


def _key(key):
    if not isinstance(key, bytes) or not 32 <= len(key) <= 1024:
        raise ValueError("invalid principal credential")


def sign_event(event, key):
    """Return a signed v1 envelope. Intended for fixture/producer use."""
    _event(event)
    _key(key)
    digest = hmac.new(key, _DOMAIN + _canonical(event), hashlib.sha256).hexdigest()
    return dict(event, run=dict(event["run"]), signature=digest)


def initialize(db):
    """Create the durable replay ledger; never store signing credentials."""
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    with db:
        db.execute("""CREATE TABLE IF NOT EXISTS jenkins_shadow_event (
            source TEXT NOT NULL, controller TEXT NOT NULL, actor TEXT NOT NULL,
            event_id TEXT NOT NULL, digest TEXT NOT NULL,
            request_id TEXT NOT NULL, observed_ms INTEGER NOT NULL,
            PRIMARY KEY(source,controller,actor,event_id))""")


def _principal_keys(keys):
    if not isinstance(keys, dict) or len(keys) > 1000:
        raise ValueError("invalid principal credentials")
    seen = set()
    for principal, key in keys.items():
        if (not isinstance(principal, tuple) or len(principal) != 3
                or not isinstance(principal[0], str) or principal[0] not in _KINDS
                or not _identity(principal[1]) or not _identity(principal[2])
                or (principal[0] == "controller" and principal[1] != principal[2])):
            raise ValueError("invalid principal identity")
        _key(key)
        # HMAC pads short keys and hashes long keys; detect equivalent keys
        # as well as byte-identical credentials.
        normalized = hashlib.sha256(key).digest() if len(key) > 64 else key
        normalized = normalized.ljust(64, b"\0")
        if normalized in seen:
            raise ValueError("credentials must not be shared between principals")
        seen.add(normalized)


def verify_and_record(db, envelope, *, keys, expected_run, expected_agent_id=None,
                      now_ms, max_age_ms):
    """Authenticate and record one current event against independent binding.

    keys maps (source, controller_id, actor_id) to distinct private bytes.
    expected_run and expected_agent_id must come from an independent trusted
    shadow correlation, never copied from the event being verified. An agent
    event cannot authenticate unless the expected assigned agent is supplied.
    Timestamps must not be future-dated and must be within explicit max age.
    Exact duplicates are safe to recognize; conflicting replay IDs fail closed.
    Neither an authenticated webhook nor a process-exited claim is terminal
    proof. Trusted external process evidence and reconciliation are still needed.
    """
    if not _positive(now_ms) or not _positive(max_age_ms):
        raise ValueError("invalid verification clock")
    if not isinstance(envelope, dict) or set(envelope) != _EVENT_FIELDS | {"signature"}:
        raise ValueError("invalid signed envelope")
    event = {k: v for k, v in envelope.items() if k != "signature"}
    _event(event)
    _run(expected_run)
    if event["run"] != expected_run:
        raise ValueError("unexpected run")
    if event["source"] == "agent":
        if not _identity(expected_agent_id) or event["actor_id"] != expected_agent_id:
            raise ValueError("unexpected agent")
    if not 0 <= now_ms - event["observed_ms"] <= max_age_ms:
        raise ValueError("event outside freshness window")
    _principal_keys(keys)
    principal = (event["source"], event["run"]["controller_id"], event["actor_id"])
    key = keys.get(principal)
    signature = envelope["signature"]
    if key is None or not isinstance(signature, str) or not re.fullmatch(r"[0-9a-f]{64}", signature):
        raise ValueError("invalid event authentication")
    payload = _canonical(event)
    if not hmac.compare_digest(signature, hmac.new(key, _DOMAIN + payload, hashlib.sha256).hexdigest()):
        raise ValueError("invalid event authentication")
    digest = hashlib.sha256(payload).hexdigest()

    with db:
        db.execute("BEGIN IMMEDIATE")
        identity = (*principal, event["event_id"])
        prior = db.execute("""SELECT digest FROM jenkins_shadow_event
            WHERE source=? AND controller=? AND actor=? AND event_id=?""", identity).fetchone()
        replay = prior is not None
        if replay:
            if not hmac.compare_digest(prior[0], digest):
                raise ValueError("conflicting event replay")
        else:
            db.execute("""INSERT INTO jenkins_shadow_event
                (source,controller,actor,event_id,digest,request_id,observed_ms)
                VALUES(?,?,?,?,?,?,?)""", (*identity, digest, event["request_id"], event["observed_ms"]))
    return dict(mode="shadow", authenticated=True, replayed=replay,
                request_id=event["request_id"], source=event["source"],
                actor_id=event["actor_id"], kind=event["kind"],
                evidence_ref=event["evidence_ref"], observed_ms=event["observed_ms"],
                terminal_claim=event["kind"] in {"terminal-reported", "process-exited"},
                terminal_confirmed=False, release_authorized=False, execution_authorized=False)
