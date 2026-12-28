# Disposable SecOps laboratory (issue #328)

The pull request workflow **SecOps isolated lab** runs on GitHub-hosted Ubuntu runners in parallel, not self-hosted infrastructure. Only synthetic fixture data; upstream tool containers run with no external network, no published ports, no Docker socket access, no production keys or live actions. The dedicated Falco runtime job is the only exception to the no-host-system-mount rule: it uses read-only proc/tracing mounts and limited kernel capabilities on a disposable runner only. Registry pulls and dependency installation occur before the isolated exercises. Do not run on HostBrr or OVH. Failed checks block lab qualification; no result constitutes production authorization.

- [CrowdSec](crowdsec/CROWDSEC-LAB.md): SSH parser/scenario routing positive/negative (not a threshold-based attack response).
- [Falco](falco/FALCO-STATIC-LAB.md): actual rules compiler positive/negative; syscall/runtime driver intentionally not exercised.
- [OpenCanary](opencanary/README.md): local synthetic HTTP request and alert verification; dependency tree not fully hash-locked.
- [Vector](vector/README.md): actual JSON input, output allowlist and invalid event rejection.
- [Mutual TLS](tls/README.md): real ephemeral TLS trust and negative certificate checks via local socketpair.

Resource caps are lab ceilings, not performance measurement. A subsequent reviewed disposable VM must test actual syscall driver, detector integration, end-to-end Vector mTLS delivery with spool/checkpoint failure/recovery, independent signed evidence, and R2 object protection. R2 testing requires a separate approved disposable bucket/account scope, short reviewed retention and dedicated test-only credentials; never use production buckets or data. Cloudflare lock rules can be changed by suitably privileged administrators, so independent credentials and permission tests remain essential. Do not create anything until the test bucket scope and retention are reviewed.

## Second lab increment

Prior run [52118492212](https://github.com/Trigenys/appfactory/actions/runs/52118492212): Falco static, OpenCanary, Vector local and standalone mTLS succeeded; CrowdSec replay failed, now corrected based on upstream LAPI initialization and with diagnostic preservation. Correction awaits rerun.

- [Vector native mTLS](vector-mtls/README.md): end-to-end synthetic native transport; trusted identity and missing/rogue client controls.
- [Falco real syscall](falco-runtime/README.md): attempts the actual modern eBPF driver in a dedicated hosted VM, no broad privileged/SYS_ADMIN fallback. Unsupported driver is a failed qualification, not a pass.
- [R2 lock qualification](r2/README.md): mocked preflight and lock error checks in CI only. Actual isolated bucket exercise requires independent owner approval and credentials; no bucket creation or retention changes here.

No production qualification or live incident actions. The real network transport between independently managed hosts, retention permissions in actual Cloudflare, signed evidence and measured production overhead remain outstanding.

## Third lab increment

Run [52187999151](https://github.com/Trigenys/appfactory/actions/runs/52187999151), commit `8f65d94ac2cd23731d626c801b4aa2dc6dc1a7ca`: all eight jobs succeeded; native Vector mTLS accepted two authorized synthetic events and rejected missing/unknown client identities. Falco eBPF emitted the expected syscall alert. Container snapshot 35.34 MiB RAM, 0.19% CPU, not a representative workload baseline. R2 stayed offline. Both remaining project workflows also passed.

- [Vector resource benchmark](vector-benchmark/README.md): 50,000 synthetic events, output integrity and allowlist, measured wall throughput, cgroup CPU time and peak RAM. Requires successful CI execution; no extrapolation to HostBrr.
- [HostBrr pilot runbook](../SECURITY-HOSTBRR-PILOT.md): operator-only gates, no live change or credential capture. Real access, rollback and independent R2 route still needed.

## Native Ubuntu CrowdSec package qualification

[SEC-02C2 native package lab](crowdsec-native/README.md): separate from the v1.8.3 parser image. Exact archive candidate, disposable acquisition then isolated package configuration, no bouncer or external API. This does not authorize any VPS install.
