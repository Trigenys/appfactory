"""Refuse an exception list that could silently hide findings forever."""
import datetime
import sys

import yaml

with open(sys.argv[1], encoding="utf-8") as handle:
    document = yaml.safe_load(handle) or {}
limit = datetime.date.today() + datetime.timedelta(days=90)
errors = []
if not isinstance(document, dict) or set(document) - {"vulnerabilities"}:
    sys.exit("only a 'vulnerabilities' list is accepted")
for entry in document.get("vulnerabilities") or []:
    name = entry.get("id", "<no id>")
    if not (entry.get("paths") or entry.get("purls")):
        errors.append(f"{name}: limit it with paths or purls")
    if not str(entry.get("statement") or "").strip():
        errors.append(f"{name}: statement (reason) is required")
    expiry = entry.get("expired_at")
    if type(expiry) is not datetime.date or expiry > limit:
        errors.append(f"{name}: expired_at (YYYY-MM-DD, at most 90 days ahead) is required")
if errors:
    sys.exit("\n".join(errors))
