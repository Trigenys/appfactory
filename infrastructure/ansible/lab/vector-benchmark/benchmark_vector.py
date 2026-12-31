#!/usr/bin/env python3
"""Bounded Vector synthetic resource benchmark; disposable GitHub-hosted runner only."""

import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

IMAGE = "timberio/vector:0.64.0-debian@sha256:7082f74b3b403057f75fdde4233a61e91c665b3c94106cd1792b86c2a5042a63"
N = 50_000
MEMORY_LIMIT_BYTES = 384 * 1024 * 1024
MARKER = re.compile(r"^TRIGENYS_BENCH_CGROUP_V2 cpu_before_usec=(\d+) cpu_after_usec=(\d+) memory_peak_bytes=(\d+)$")
CONFIG = """data_dir = "/var/lib/vector"

[sources.fixture]
type = "stdin"
decoding.codec = "json"

[transforms.allowlist]
type = "remap"
inputs = ["fixture"]
source = '''
. = {
  "source": "synthetic-benchmark",
  "event": string!(.event),
  "seq": int!(.seq)
}
'''
drop_on_error = true

[sinks.review]
type = "console"
inputs = ["allowlist"]
target = "stdout"
encoding.codec = "json"
"""
# Shell is passed as a command argument; stdin remains the synthetic event stream.
# Private cgroup v2 counters are read inside the container, never through host mounts.
CONTAINER_COMMAND = """set -eu
test -r /sys/fs/cgroup/cgroup.controllers
test -r /sys/fs/cgroup/memory.peak
test -r /sys/fs/cgroup/cpu.stat
test "$(cat /sys/fs/cgroup/memory.max)" = "402653184"
test "$(cat /sys/fs/cgroup/cpu.max)" = "100000 100000"
cat > /tmp/vector.toml <<'VECTOR_CONFIG'
""" + CONFIG + """VECTOR_CONFIG
/usr/bin/vector validate --no-environment /tmp/vector.toml >&2
cpu_before=$(awk '$1 == "usage_usec" {print $2}' /sys/fs/cgroup/cpu.stat)
/usr/bin/vector --config /tmp/vector.toml
cpu_after=$(awk '$1 == "usage_usec" {print $2}' /sys/fs/cgroup/cpu.stat)
peak=$(cat /sys/fs/cgroup/memory.peak)
printf '%s\\n' "TRIGENYS_BENCH_CGROUP_V2 cpu_before_usec=$cpu_before cpu_after_usec=$cpu_after memory_peak_bytes=$peak" >&2
"""


def fixture(stream, n=N):
    for seq in range(n):
        obj = {"event": "benchmark", "seq": seq, "password": "SYNTHETIC_NOT_FOR_OUTPUT",
               "body": "x" * 64}
        stream.write(json.dumps(obj, separators=(",", ":")) + "\n")
    stream.write('{"event":"malformed","seq":{}}\n')


def check_output(stream, n=N):
    seen = bytearray(n)
    count = 0
    for line in stream:
        if not line.strip():
            continue
        obj = json.loads(line)
        if type(obj) is not dict or set(obj) != {"source", "event", "seq"}:
            raise ValueError("Unexpected output schema")
        seq = obj["seq"]
        if (obj["source"] != "synthetic-benchmark" or obj["event"] != "benchmark"
                or type(seq) is not int or not 0 <= seq < n or seen[seq]):
            raise ValueError("Unexpected or duplicate synthetic record")
        seen[seq] = 1
        count += 1
    if count != n or not all(seen):
        raise ValueError("Synthetic output incomplete")
    return count


def parse_cgroup(log_text):
    matches = [m for line in log_text.splitlines() if (m := MARKER.fullmatch(line.strip()))]
    if len(matches) != 1:
        raise ValueError("Missing or ambiguous cgroup metric marker")
    before, after, peak = map(int, matches[0].groups())
    if after <= before or not 0 < peak <= MEMORY_LIMIT_BYTES:
        raise ValueError("Invalid resource counter")
    return after - before, peak


def main():
    if (os.environ.get("GITHUB_ACTIONS") != "true"
            or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"
            or platform.machine() != "x86_64"):
        raise SystemExit("Only disposable GitHub-hosted Linux/amd64 runners are authorized")
    if platform.system() != "Linux" or not shutil.which("docker"):
        raise SystemExit("Docker on Linux required")
    subprocess.run(["docker", "pull", "--platform", "linux/amd64", IMAGE], check=True, timeout=120)
    name = f"trigenys-vector-bench-{uuid.uuid4().hex}"
    with tempfile.TemporaryDirectory(prefix="vector-synthetic-bench-") as tmp:
        root = Path(tmp)
        src, dst, err = (root / file for file in ("input.ndjson", "output.ndjson", "stderr.log"))
        with src.open("w", encoding="utf-8") as stream:
            fixture(stream)
        command = ["docker", "run", "--rm", "-i", "--name", name, "--pull", "never",
                   "--platform", "linux/amd64", "--network", "none", "--cgroupns", "private",
                   "--read-only", "--user", "65534:65534", "--cap-drop", "ALL",
                   "--security-opt", "no-new-privileges:true", "--memory", "384m",
                   "--memory-swap", "384m", "--cpus", "1", "--pids-limit", "64",
                   "--tmpfs", "/var/lib/vector:rw,noexec,nosuid,nodev,size=16m,uid=65534,gid=65534",
                   "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m,uid=65534,gid=65534",
                   "--entrypoint", "/bin/sh", IMAGE, "-ec", CONTAINER_COMMAND]
        try:
            with src.open("rb") as data, dst.open("wb") as output, err.open("wb") as diag:
                started = time.monotonic()
                finished = subprocess.run(command, stdin=data, stdout=output, stderr=diag,
                                          timeout=90, check=False)
                duration = time.monotonic() - started
            if finished.returncode:
                print(err.read_text(encoding="utf-8", errors="replace")[-6000:], file=sys.stderr)
                raise SystemExit("Vector benchmark execution failed")
            with dst.open(encoding="utf-8") as output:
                count = check_output(output)
            cpu_usec, peak_bytes = parse_cgroup(err.read_text(encoding="utf-8"))
            print(json.dumps({
                "schema": "trigenys.vector.synthetic-benchmark.v1",
                "result": "LAB_PASS",
                "vector_version": "0.64.0",
                "image": IMAGE,
                "input_valid_events": N,
                "input_malformed_events": 1,
                "output_valid_events": count,
                "wall_seconds_including_startup_shutdown": round(duration, 3),
                "end_to_end_events_per_second": round(count / duration, 2),
                "processing_cgroup_cpu_seconds": round(cpu_usec / 1e6, 6),
                "container_cgroup_peak_memory_mib": round(peak_bytes / 1024**2, 2),
                "container_memory_limit_mib": 384,
                "container_cpu_limit_cores": 1,
                "production_qualified": False
            }, sort_keys=True))
        finally:
            subprocess.run(["docker", "rm", "-f", name], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, check=False, timeout=15)


if __name__ == "__main__":
    main()
