# SEC-04 Vector native mutual-TLS local integration laboratory

Run from repository root on a disposable GitHub-hosted Ubuntu x86_64 runner:

```sh
bash infrastructure/ansible/lab/vector-mtls/qualify-vector-mtls.sh
```

Uses the same official Vector 0.64.0 image and immutable index digest as the passing standalone Vector fixture. The actual Vector sink/client and Vector source/server speak native Vector v2 over TLS. The server requires a trusted client certificate; the client verifies the server's certificate and hostname/IP. OpenSSL issues one-time test certificates with distinct trusted and untrusted authorities. Each container sees only its own leaf identity bundle; the CA signing keys remain outside the containers.

The receiver binds strictly to 127.0.0.1:6000 in a Docker `--network none` namespace. The sender shares only this namespace using `--network container:<receiver>`; neither exposes host ports, joins a bridge or has outbound routing. No host logs or Docker socket are mounted. Both containers run unprivileged with a read-only root filesystem, bounded tmpfs and resource ceilings. Registry pull occurs before isolated execution.

Positive and negative controls:
- An authenticated sender must deliver a synthetic event before the negatives.
- A sender without a client certificate and a sender with a valid certificate from a different CA must fail the healthcheck. All configurations must first pass offline validation; arbitrary errors and timeouts are rejected.
- The authenticated sender must deliver another synthetic event afterwards, proving receiver availability.
- Receiver output must contain exactly the two expected synthetic events, no rejected event and no forbidden synthetic field.

This exercises actual native Vector transport and certificate trust in isolated containers, not remote physical hosts, durable acknowledgements, disk buffering, signatures, R2, intrusion detection, performance or production authorization. No production keys or real evidence. Container caps are ceilings, not measurements. Static shell and TOML checks and local OpenSSL trusted/rogue certificate fixture generation/verification passed; Docker is unavailable in the local authoring environment so the full test awaits GitHub Actions. Negative certificate and receipt behaviors are required CI assertions, not claimed outcomes.

Upstream references: https://vector.dev/docs/reference/configuration/sources/vector/ and https://vector.dev/docs/reference/configuration/sinks/vector/ (mutual certificate verification and hostname settings), https://vector.dev/docs/reference/cli/ (`--require-healthy`), https://vector.dev/docs/setup/installation/platforms/docker/ and https://hub.docker.com/layers/timberio/vector/0.64.0-debian/images/sha256-27137c154edfc6a20cea2ebad5d48c08b3335986097ee05a97e67370bb478b46 (official image and digest).

CI run 52131853453: all four Vector configurations validated; execution stopped before transport because Vector 0.64.0 requires an explicit boolean value for the `--require-healthy` option. Use `--require-healthy=true`; keep all positive and negative controls unchanged. Rerun required.
