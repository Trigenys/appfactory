"""Exercise only the locally isolated OpenCanary HTTP service and verify its log."""
import http.client
import importlib.metadata
import json
import os
from pathlib import Path
import subprocess
import time

NODE = "synthetic-canary-lab"
PORT = 18080
USER_AGENT = "TrigenysSyntheticLab/1"
LOG = Path("/tmp/canary.ndjson")


def local_network_only():
    # Require Docker's --network none, unprivileged process, no other interfaces.
    return os.getuid() != 0 and set(os.listdir("/sys/class/net")) == {"lo"}


def tcp_listeners():
    found = set()
    for name in ("tcp", "tcp6"):
        path = Path("/proc/net") / name
        if not path.exists():
            continue
        for line in path.read_text().splitlines()[1:]:
            fields = line.split()
            if fields[3] == "0A":
                found.add((name, fields[1]))
    return found


def request():
    conn = http.client.HTTPConnection("127.0.0.1", PORT, timeout=2)
    try:
        conn.request("GET", "/index.html", headers={"User-Agent": USER_AGENT})
        response = conn.getresponse()
        response.read(8192)
        return response.status == 200
    finally:
        conn.close()


def valid_event(item):
    if type(item) is not dict:
        return False
    data = item.get("logdata")
    return (
        item.get("node_id") == NODE
        and item.get("logtype") == 3000
        and item.get("src_host") == "127.0.0.1"
        and item.get("dst_host") == "127.0.0.1"
        and item.get("dst_port") == PORT
        and type(item.get("src_port")) is int
        and 1 <= item["src_port"] <= 65535
        and isinstance(item.get("utc_time"), str)
        and isinstance(data, dict)
        and data.get("PATH") == "/index.html"
        and data.get("USERAGENT") == USER_AGENT
        and not {"USERNAME", "PASSWORD"}.intersection(data)
    )


def main():
    if not local_network_only() or tcp_listeners() or LOG.exists():
        raise RuntimeError("Isolation/freshness precondition failed")
    if importlib.metadata.version("opencanary") != "0.9.10":
        raise RuntimeError("Unexpected upstream release")
    # Direct non-root Twisted foreground launch avoids opencanaryd's sudo wrapper.
    process = subprocess.Popen(
        ["/opt/venv/bin/twistd", "-n", "-o", "-y",
         "/opt/venv/bin/opencanary.tac", "--pidfile="],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        deadline = time.monotonic() + 30
        expected_listener = {("tcp", f"0100007F:{PORT:04X}")}
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError("Canary terminated")
            listeners = tcp_listeners()
            if listeners == expected_listener:
                break
            if listeners:
                raise RuntimeError("Unexpected listener")
            time.sleep(0.2)
        else:
            raise RuntimeError("HTTP listener startup timed out")
        if not request():
            raise RuntimeError("Synthetic HTTP request failed")
        matched = False
        for _ in range(50):
            if LOG.exists():
                for line in LOG.read_text().splitlines():
                    try:
                        item = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if valid_event(item):
                        matched = True
                        break
            if matched:
                break
            time.sleep(0.1)
        if not matched or tcp_listeners() != expected_listener or not local_network_only():
            raise RuntimeError("Expected event or isolation missing")
        print(json.dumps({"result": "LAB_PASS", "opencanary": "0.9.10",
                          "synthetic_http_event": True, "production_qualified": False}))
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    main()
