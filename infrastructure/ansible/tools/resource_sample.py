"""Read-only Linux capacity sample for local admission; PSI some avg10 in percent."""
import math
import os
import time
from pathlib import Path

def parse_available(raw):
    rows = [line.split() for line in raw.splitlines() if line.startswith("MemAvailable:")]
    if len(rows) != 1 or len(rows[0]) != 3 or rows[0][2] != "kB":
        raise ValueError("invalid MemAvailable")
    value = int(rows[0][1])
    if value < 0:
        raise ValueError("negative memory")
    return value * 1024

def parse_psi(raw):
    rows = [line.split()[1:] for line in raw.splitlines() if line.startswith("some ")]
    if len(rows) != 1:
        raise ValueError("missing or duplicate PSI some")
    fields = [x.split("=", 1)[1] for x in rows[0] if x.startswith("avg10=")]
    if len(fields) != 1:
        raise ValueError("invalid PSI avg10")
    value = float(fields[0])
    if not math.isfinite(value) or not 0 <= value <= 100:
        raise ValueError("PSI out of range")
    return value

def collect(proc=Path("/proc"), disk_path="/"):
    started = time.monotonic()
    sample = {"available_bytes": parse_available((proc / "meminfo").read_text())}
    for resource in ("memory", "cpu", "io"):
        sample[resource + "_psi"] = parse_psi((proc / "pressure" / resource).read_text())
    fs = os.statvfs(disk_path)
    sample["disk_free_bytes"] = fs.f_bavail * fs.f_frsize
    sample["age_seconds"] = time.monotonic() - started
    return sample
