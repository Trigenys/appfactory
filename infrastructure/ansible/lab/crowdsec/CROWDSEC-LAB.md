# CrowdSec isolated SSH parser lab

This is a real upstream parser/routing qualification, not a replacement IDS. It pulls the official pinned v1.8.3 Linux/amd64 image, bypasses the normal entrypoint and reuses its preloaded Linux/SSH Hub items.

## Run on disposable Linux/amd64 CI

```sh
bash infrastructure/ansible/lab/crowdsec/run-crowdsec.sh
```

Only the image pull needs network access. The runtime container has no external network, no mapped ports, no host mounts, no extra capabilities and no-new-privileges; CPU/RAM/PID ceilings apply. A temporary local API (LAPI) binds only to 127.0.0.1:8080 **inside** that isolated container, with no log-processing agent or central API (-no-cs -no-capi). Its credentials are generated in the disposable container, never exported. Metrics/profiling and CAPI configuration are disabled. Readiness requires authenticated `cscli lapi status`, and the API is terminated and the whole container discarded on exit.

## Failure analysis and corrective design

GitHub job 161157611682 reached v1.8.3, then failed when `cscli explain` ran CrowdSec. The detailed child diagnostic was inadvertently redirected to a temporary file and lost at container removal. The exact v1.8.3 source confirms explain uses `-no-api` but CrowdSec's `InitLAPIClient` eagerly calls `AuthenticateWatcher` against its configured LAPI endpoint. A staged image without LAPI cannot authenticate. This version explicitly supplies the isolated loopback API and always emits synthetic fixture replay diagnostics on failure. CI must verify the corrected run; no unobserved success is claimed.

## Qualification boundary

Synthetic RFC 5737 TEST-NET-1 SSH log lines only; no actual SSH connections or production logs. Positive fixture must match `crowdsecurity/sshd-logs` and route to `crowdsecurity/ssh-bf`. The successful-auth fixture must not route to that scenario (it may be parsed by the same SSH parser). Any readiness, replay or assertion failure blocks qualification. No bouncer, remediation, live SSH acquisition, Hub updates or external evidence collection takes place. Threshold/overflow, operational false positives and measured resource overhead remain separate qualification gates.

## Upstream references

- Exact pinned GHCR image index: https://github.com/crowdsecurity/crowdsec/pkgs/container/crowdsec
- Baked Hub and configuration paths: https://github.com/crowdsecurity/crowdsec/blob/v1.8.3/build/docker/Dockerfile
- Explain implementation and child failure output: https://github.com/crowdsecurity/crowdsec/blob/v1.8.3/cmd/crowdsec-cli/cliexplain/explain.go
- Eager LAPI authentication: https://github.com/crowdsecurity/crowdsec/blob/v1.8.3/pkg/apiclient/client.go
- LAPI registration and authentication: https://docs.crowdsec.net/docs/cscli/cscli_machines_add/ and https://docs.crowdsec.net/docs/cscli/cscli_lapi_status/
- Parser replay: https://docs.crowdsec.net/docs/cscli/cscli_explain/

Local verification: Bash syntax and runner guard only; no local Docker available. CI must execute this exact version.
