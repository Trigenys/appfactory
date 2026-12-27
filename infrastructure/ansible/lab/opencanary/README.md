# SEC-05 OpenCanary disposable laboratory

Run exclusively from a GitHub-hosted Ubuntu runner with:
```sh
bash infrastructure/ansible/lab/opencanary/run.sh
```

No VPS, public interface, real credentials, remote logger or host mounts. Dependency download is in a fresh Docker image build; execution is in a separate container with network none, a read-only root filesystem, no capabilities, a fixed unprivileged user, no host directories and strict resource/time limits. The test checks the network interface list, non-root identity and the expected sole TCP listener before sending one benign GET within the container. It requires the OpenCanary HTTP event type 3000 with the synthetic marker, loopback source/destination and port. It does not print raw logs.

OpenCanary 0.9.10 wheel SHA-256 is checked against https://pypi.org/project/opencanary/0.9.10/ (Trusted Publishing; no provenance attestation published). Source and event field contract reviewed at https://github.com/thinkst/opencanary/tree/v0.9.10 and its HTTP module/logger. Linux amd64 official Python manifest digest reviewed at https://hub.docker.com/layers/amd64/python/3.12-bookworm/images/sha256-b22e52bebdec5808415a214c52d9d46018095cdd48f998fb547ff481e5c8bbba. Transitive dependencies are not fully hash-locked; full artifact provenance and independent dependency review remain prerequisites to production.

LAB_PASS (when observed in CI) is evidence of one local synthetic HTTP alert, not security qualification for live services. Upstream package and transitive dependencies perform execution only in disposable CI; no actual VPS action or controls are enabled. No real user data or login credentials may be introduced. Network isolation, detector tuning, log redaction, independent export/storage and resource measurement require separate reviewed qualification.
