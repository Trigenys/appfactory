# CrowdSec isolated SSH parser lab

This executable is the first **real upstream engine** qualification step, not a replacement IDS. The script pulls the official CrowdSec v1.8.3 immutable multi-platform manifest, selects linux/amd64, and runs its embedded, prebuilt Linux/SSHD collection inside an ephemeral Docker container. It bypasses the normal entrypoint and does not start the LAPI, bouncer, remediation, or perform Hub updates. The actual `cscli explain` implementation executes the CrowdSec engine in replay mode with `-no-api`.

## Run on disposable Linux/amd64 CI

```sh
bash infrastructure/ansible/lab/run-crowdsec.sh
```

A read-only image pull from GHCR is needed; the engine runs with `--network none`, no host mounts, no ports, no Linux capabilities, no-new-privileges, and CPU/RAM/PID ceilings. All fixture text is synthetic (RFC 5737 TEST-NET-1 source IP); no login attempts or live log collection. Container data is discarded. Do not use production credentials or an existing CrowdSec volume.

The positive SSH fixture must match the bundled `crowdsecurity/sshd-logs` parser and route to `crowdsecurity/ssh-bf`. The successful-auth negative fixture must not match either; output or engine failure blocks qualification. This exercises routing, not scenario threshold/overflow, real SSH acquisition, external evidence, runtime load, or remediation. It does not set SEC-07 production qualification. Before piloting, test a threshold/alert fixture, source provenance, version compatibility, false positives, collector continuity, and measured resource overhead.

## Upstream verification

- Registry: https://github.com/crowdsecurity/crowdsec/pkgs/container/crowdsec (official v1.8.3 multi-architecture SHA-256 `37c8e8120838a18e1e27e1cd175764018143121972f3934ae801129fcc3c3c42`)
- Baked Linux/whitelist collection and staging paths: https://github.com/crowdsecurity/crowdsec/blob/v1.8.3/build/docker/Dockerfile
- Actual explain no-API replay implementation: https://github.com/crowdsecurity/crowdsec/blob/v1.8.3/cmd/crowdsec-cli/cliexplain/explain.go
- CLI flags and expected parser/scenario tree: https://docs.crowdsec.net/docs/cscli/cscli_explain/ and https://docs.crowdsec.net/u/troubleshooting/not_detecting/

Local workspace status: shell syntax check only; no Docker daemon installed. Real upstream qualification must be run in GitHub-hosted CI; do not represent this script as a successful execution until CI reports pass.
