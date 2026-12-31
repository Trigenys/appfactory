# Vector synthetic throughput and cgroup resource benchmark

Run on a dedicated GitHub-hosted Linux/amd64 runner:

```sh
python3 -m unittest discover -s infrastructure/ansible/lab/vector-benchmark -v
python3 infrastructure/ansible/lab/vector-benchmark/benchmark_vector.py
```

The second command runs the actual pinned upstream Vector 0.64.0 image already qualified for local ingestion (same manifest digest). Fifty thousand deterministic JSON records and one malformed record are piped from an ephemeral local file; no host filesystem mounts, devices, sockets, production data or credentials. The container is nonroot, read-only, capability-free, with no networking, a private cgroup namespace, 384 MiB RAM/no extra swap, 1 CPU and 64 PIDs. Registry pull is outside the measured interval. Stdout must contain every distinct valid sequence exactly once with no sensitive fixture fields; the malformed event must not appear.

Measurements reported as one JSON record:
- Wall time and events/s include container startup/shutdown and stdout transfer, excluding the image pull and fixture generation.
- CPU seconds are the private cgroup v2 usage delta between configuration validation and Vector exit; they include tiny measurement shell overhead.
- Memory is the private cgroup v2 peak for the whole container lifetime, including startup/config validation, process and charged cache; it is not a process RSS reading.
- Kernel counters and limit checks are mandatory. Missing cgroup v2 support or counters fails; no guessed value is emitted.

This is one synthetic fixed-volume measurement per run, not a statistically representative benchmark, a real VPS sample, remote transport, disk spool / R2 storage, Falco overhead, or proof of acceptable production resource use. Collect multi-run lab measurements and a separate controlled HostBrr baseline before selecting FinOps limits. No production qualification is asserted. Docker is not available locally; parser unit tests and embedded TOML/shell checks passed locally, actual benchmark awaits CI.

Upstream: https://github.com/vectordotdev/vector ; https://vector.dev/docs/reference/configuration/sources/stdin/ ; https://vector.dev/docs/reference/configuration/sinks/console/ ; https://docs.kernel.org/admin-guide/cgroup-v2.html
