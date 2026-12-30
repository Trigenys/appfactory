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

CAPACITY = 536870912
PERMANENT = {400, 413}
WINDOW = 300
MAX_GAP = 45
METRIC = re.compile(r'(secops_pending_bytes|secops_responses_total)(?:\{([^}]*)\})?\s+(\S+)(?:\s+\d+)?')
MESSAGES = {
    "collector_permanent": "Le collecteur a refusé un lot HTTP 400 ou 413. Vérifier les pertes et le journal local.",
    "collector_repeated": "Au moins trois réponses HTTP hors succès ont été observées en cinq minutes.",
    "spool_warning": "Le tampon de preuves atteint le seuil de 70 %.",
    "spool_critical": "Le tampon de preuves atteint le seuil de 85 %.",
    "diagnostics_unknown": "Mesures du transport indisponibles. Vérifier la collecte locale.",
}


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
        CREATE TABLE IF NOT EXISTS recent (ts INTEGER, n INTEGER, permanent INTEGER);
        CREATE TABLE IF NOT EXISTS active (code TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, code TEXT, seq INTEGER, attempted INTEGER DEFAULT 0);
    """)


def transition(db, code, firing, now):
    if not firing:
        db.execute("DELETE FROM active WHERE code=?", (code,))
    elif db.execute("INSERT OR IGNORE INTO active VALUES(?)", (code,)).rowcount:
        db.execute("INSERT INTO outbox(id,code,seq) VALUES(?,?,?)", (uuid4().hex, code, now))


def record(db, now, sample):
    db.execute("BEGIN IMMEDIATE")
    try:
        old = db.execute("SELECT ts,counters FROM sample WHERE id=1").fetchone()
        gap = old is not None and not 0 < now - old[0] <= MAX_GAP
        transition(db, "diagnostics_unknown", sample is None or gap, now)
        if sample is not None:
            pending, counters = sample
            continuous = old and 0 < now - old[0] <= MAX_GAP
            if continuous:
                prior = json.loads(old[1])
                count = lost = 0
                for status, value in counters.items():
                    if 200 <= status < 300:
                        continue
                    before = prior.get(str(status), 0)
                    delta = value - before if value >= before else value
                    count += delta
                    if status in PERMANENT:
                        lost += delta
                db.execute("INSERT INTO recent VALUES(?,?,?)", (now, count, lost))
            else:
                db.execute("DELETE FROM recent")
            db.execute("DELETE FROM recent WHERE ts<=?", (now - WINDOW,))
            count, lost = db.execute("SELECT coalesce(sum(n),0),coalesce(sum(permanent),0) FROM recent").fetchone()
            transition(db, "collector_permanent", lost > 0, now)
            transition(db, "collector_repeated", count >= 3, now)
            transition(db, "spool_critical", pending * 100 >= CAPACITY * 85, now)
            transition(db, "spool_warning", CAPACITY * 70 <= pending * 100 < CAPACITY * 85, now)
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
    for key, code in db.execute("SELECT id,code FROM outbox ORDER BY attempted,seq,id LIMIT 16").fetchall():
        if time.monotonic() >= deadline:
            break
        with db:
            db.execute("UPDATE outbox SET attempted=? WHERE id=?", (time.time_ns(), key))
        if post(key, code):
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
    def post(key, code):
        identity = "secops-diag:" + key
        payload = dict(severity="warning" if code == "spool_warning" else "critical",
                       code=code, summary=MESSAGES[code], dedup_key=identity)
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
