# Disposable SecOps laboratory (issue #328)

The pull request workflow **SecOps isolated lab** runs on GitHub-hosted Ubuntu runners in parallel, not self-hosted infrastructure. Only synthetic fixture data; all upstream tool containers run with no network, no published ports, no host system or Docker socket access, no production keys or live actions. Registry pulls and dependency installation occur before the isolated exercises. Do not run on HostBrr or OVH. Failed checks block lab qualification; no result constitutes production authorization.

- [CrowdSec](crowdsec/CROWDSEC-LAB.md): SSH parser/scenario routing positive/negative (not a threshold-based attack response).
- [Falco](falco/FALCO-STATIC-LAB.md): actual rules compiler positive/negative; syscall/runtime driver intentionally not exercised.
- [OpenCanary](opencanary/README.md): local synthetic HTTP request and alert verification; dependency tree not fully hash-locked.
- [Vector](vector/README.md): actual JSON input, output allowlist and invalid event rejection.
- [Mutual TLS](tls/README.md): real ephemeral TLS trust and negative certificate checks via local socketpair.

Resource caps are lab ceilings, not performance measurement. A subsequent reviewed disposable VM must test actual syscall driver, detector integration, end-to-end Vector mTLS delivery with spool/checkpoint failure/recovery, independent signed evidence, and R2 object protection. R2 testing requires a separate approved disposable bucket/account scope, short reviewed retention and dedicated test-only credentials; never use production buckets or data. Cloudflare lock rules can be changed by suitably privileged administrators, so independent credentials and permission tests remain essential. Do not create anything until the test bucket scope and retention are reviewed.
