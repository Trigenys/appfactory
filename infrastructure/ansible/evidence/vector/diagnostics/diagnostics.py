"""One scheduled sample, durable incident transitions and confirmed Notify delivery."""
import argparse
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4

# Vector 0.64.0 disk buffers reserve one 128 MiB data file: 384 of the configured 512 MiB are usable.
CAPACITY = 536870912 - 134217728
PERMANENT = {400, 413}
WINDOW = 300
METRIC = re.compile(r'(secops_pending_bytes|secops_responses_total)(?:\{([^}]*)\})?\s+(\S+)(?:\s+\d+)?')
MESSAGES = {
    "collector_permanent": "Lots de preuves refusés définitivement (HTTP 400 ou 413) : {count}. Vérifier les pertes et le journal local.",
    "collector_repeated": "Au moins trois réponses HTTP hors succès ont été observées en cinq minutes.",
    "spool_warning": "Le tampon de preuves atteint le seuil de 70 %.",
    "spool_critical": "Le tampon de preuves atteint le seuil de 85 %.",
    "spool_easing": "Le tampon de preuves redescend sous 75 %. Il reste élevé.",
    "spool_recovered": "Le tampon de preuves est revenu à la normale, sous 60 %.",
    "diagnostics_unknown": "Mesures du transport indisponibles. Vérifier la collecte locale.",
}
WARNINGS = {"spool_warning", "spool_easing", "spool_recovered"}


def parse_metrics(body):
    counters = {}
    pending = None
    for line in body.splitlines():
        if not line.startswith(("secops_pending_bytes", "secops_responses_total")):
            continue
        match = METRIC.fullmatch(line)
        if not match:
            raise ValueError("unexpected metric")
        name, labels, raw = match.groups()
        value = float(raw)
        if not math.isfinite(value) or not value.is_integer() or not 0 <= value < 2**53:
            raise ValueError("invalid metric value")
        if name == "secops_pending_bytes":
            if labels or pending is not None:
                raise ValueError("ambiguous buffer gauge")
            pending = int(value)
        else:
            tag = re.fullmatch(r'status="([1-5][0-9]{2})"', labels or "")
            if not tag or int(tag[1]) in counters:
                raise ValueError("ambiguous HTTP counter")
            counters[int(tag[1])] = int(value)
    if pending is None:
        raise ValueError("missing buffer gauge")
    return pending, counters


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS sample (id INTEGER PRIMARY KEY CHECK(id=1), ts INTEGER, counters TEXT);
        CREATE TABLE IF NOT EXISTS recent (ts INTEGER, n INTEGER);
        CREATE TABLE IF NOT EXISTS active (code TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, code TEXT, seq INTEGER, attempted INTEGER DEFAULT 0, count INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER);
    """)


def enqueue(db, code, now, count=0):
    db.execute("INSERT INTO outbox(id,code,seq,count) VALUES(?,?,?,?)", (uuid4().hex, code, now, count))


def transition(db, code, firing, now):
    if not firing:
        db.execute("DELETE FROM active WHERE code=?", (code,))
    elif db.execute("INSERT OR IGNORE INTO active VALUES(?)", (code,)).rowcount:
        enqueue(db, code, now)


def get(db, key):
    row = db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row[0] if row else 0


def put(db, key, value):
    db.execute("INSERT OR REPLACE INTO meta VALUES(?,?)", (key, value))


def spool(db, pending, now):
    """Levels 0/1/2 open at 70/85 % and close below 60/75 %, so a wavering gauge stays quiet."""
    before = get(db, "spool_level")
    above = lambda pct: pending * 100 >= CAPACITY * pct
    if above(85) or (before == 2 and above(75)):
        level = 2
    elif above(70) or (before >= 1 and above(60)):
        level = 1
    else:
        level = 0
    if level != before:
        code = ("spool_recovered" if level == 0 else "spool_critical" if level == 2
                else "spool_warning" if before == 0 else "spool_easing")
        enqueue(db, code, now)
        put(db, "spool_level", level)


def record(db, now, sample):
    db.execute("BEGIN IMMEDIATE")
    try:
        old = db.execute("SELECT ts,counters FROM sample WHERE id=1").fetchone()
        elapsed = now - old[0] if old else None
        # One missed sample is normal while the sender restarts; a long silence is not.
        misses = 0 if sample is not None else get(db, "misses") + 1
        put(db, "misses", misses)
        silent = elapsed is not None and elapsed > WINDOW
        transition(db, "diagnostics_unknown", misses >= 2 or silent, now)
        if sample is not None:
            pending, counters = sample
            count = lost = 0
            if old:
                # The last known counters stay the baseline across a gap: a loss is never forgotten.
                prior = json.loads(old[1])
                for status, value in counters.items():
                    if 200 <= status < 300:
                        continue
                    before = prior.get(str(status), 0)
                    delta = value - before if value >= before else value
                    count += delta
                    if status in PERMANENT:
                        lost += delta
            if old and not 0 < elapsed <= WINDOW:
                # Refusals older than the window, or a clock change: not a burst.
                db.execute("DELETE FROM recent")
                count = 0
            db.execute("INSERT INTO recent VALUES(?,?)", (now, count))
            db.execute("DELETE FROM recent WHERE ts<=?", (now - WINDOW,))
            total = db.execute("SELECT coalesce(sum(n),0) FROM recent").fetchone()[0]
            transition(db, "collector_repeated", total >= 3, now)
            # First loss immediately, later ones grouped: every lost batch is counted exactly once.
            unreported = get(db, "lost_unreported") + lost
            reported_at = get(db, "lost_reported_at")
            if unreported and not (reported_at and 0 <= now - reported_at < WINDOW):
                enqueue(db, "collector_permanent", now, unreported)
                put(db, "lost_reported_at", now)
                unreported = 0
            put(db, "lost_unreported", unreported)
            spool(db, pending, now)
            db.execute("INSERT OR REPLACE INTO sample VALUES(1,?,?)", (now, json.dumps(counters)))
        db.commit()
    except BaseException:
        db.rollback()
        raise


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def flush(db, post):
    # Stable request IDs allow recovery after a lost response or interrupted delete.
    deadline = time.monotonic() + 7
    for key, code, count in db.execute("SELECT id,code,count FROM outbox ORDER BY attempted,seq,id LIMIT 16").fetchall():
        if time.monotonic() >= deadline:
            break
        with db:
            db.execute("UPDATE outbox SET attempted=? WHERE id=?", (time.time_ns(), key))
        if post(key, code, count):
            with db:
                db.execute("DELETE FROM outbox WHERE id=?", (key,))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--state", required=True)
    args = parser.parse_args()
    os.umask(0o077)
    endpoint = os.environ["NOTIFY_ALERT_URL"]
    url = urlsplit(endpoint)
    token = os.environ["NOTIFY_CALLER_TOKEN"]
    if (url.scheme != "https" or not url.hostname or url.username or url.password or
            url.path != "/v1/alerts" or url.query or url.fragment or
            not re.fullmatch(r"[!-~]{32,256}", token)):
        raise SystemExit("invalid private Notify configuration")
    http = build_opener(ProxyHandler({}), NoRedirect())
    def post(key, code, count):
        identity = "secops-diag:" + key
        payload = dict(severity="warning" if code in WARNINGS else "critical",
                       code=code, summary=MESSAGES[code].format(count=count), dedup_key=identity)
        req = Request(endpoint, json.dumps(payload).encode(), {
            "Authorization": "Bearer " + token, "Content-Type": "application/json",
            "X-Request-Id": identity, "X-Notify-Receipt-Mode": "confirmed-v1"})
        try:
            with http.open(req, timeout=6) as reply:
                return (reply.status == 202 and reply.headers.get("X-Notify-Receipt-Mode") == "confirmed-v1"
                        and json.loads(reply.read(4096)).get("state") == "sent")
        except (OSError, HTTPError, ValueError, AttributeError):
            return False
    db = sqlite3.connect(Path(args.state))
    initialize(db)
    try:
        with http.open("http://127.0.0.1:19598/metrics", timeout=3) as r:
            data = r.read(262145)
        if len(data) > 262144:
            raise ValueError("metrics too large")
        sample = parse_metrics(data.decode("utf-8"))
    except (ValueError, OSError):
        sample = None
    record(db, int(time.time()), sample)
    flush(db, post)
    queued = db.execute("SELECT count(*) FROM outbox").fetchone()[0]
    db.close()
    print("pending_notifications=" + str(queued))
    return int(bool(queued) or sample is None)


if __name__ == "__main__":
    raise SystemExit(main())
