# SEC-05 — isolated OpenCanary qualification (issue #328)

Status: **offline review reference, no OpenCanary installed, no listening socket
or firewall change**. Reuse [OpenCanary upstream](https://github.com/thinkst/opencanary),
a lightweight decoy engine. Its [configuration guide](https://github.com/thinkst/opencanary/blob/master/docs/starting/opencanary.rst)
documents a unique node ID, JSON configuration and logger; upstream sample logs
may include usernames and passwords. Treat these as sensitive, including
when supplied unsolicited. Do not reuse a real credential as bait.

## Narrow pilot contract

Only a Trigenys-owned explicitly reviewed disposable lab system, with no
production applications or customer data, and a synthetic local HTTP decoy
on IPv4 loopback (127.0.0.1) and an unprivileged port, are eligible for human
review. No public ingress, no host network, no host mounts, no remote logger,
no production trust, no credentials, no privileged container, no lateral
reach, and deny-all network egress. No interactions with third-party systems,
active tracing, credential collection for attribution, callbacks into client
machines, or other retaliation. This pilot cannot justify public exposure.

The pure Python gate accepts a **review declaration**, not an actual OpenCanary
configuration. It rejects unknown fields, unapproved asset/purpose, an unpinned
upstream source, unsafe binding, other service types, malformed data, missing
isolation controls and missing privacy/review controls. The declared revision
and SHA-256 are format-checked only, not verified artifact digests. All
attestations must be obtained independently by the operator, never from
the decoy itself. Passing is only READY_FOR_HUMAN_REVIEW, not deployment.

Review schema and field names are in `tools/security_decoy_plan.py` with
synthetic examples in `tools/test_security_decoy_plan.py`. Use local
temporary files with restricted permissions; no customer or incident records
in Git or CI.

```sh
python3 tools/security_decoy_plan.py --host disposable-lab-01 --plan /reviewed/decoy-plan.json
python3 -m unittest discover -s tools -p 'test_security_decoy_plan.py' -v
```

## Independent lab qualification (not executed)

1. Select and record a reviewed upstream release/commit and artifact SHA-256;
   verify source, license, dependencies, vulnerability review and signature
   where available; install only on a fresh lab VM after explicit approval.
2. Compare the exact pinned upstream `--copyconfig` output/config keys with
   the planned policy. Set unique synthetic `device.node_id`; explicitly
   disable every service except HTTP, including any newly introduced service,
   discovery, portscan and proxy modules. Confirm supported HTTP bind control
   in pinned code; do not assume setting an unknown key binds the listener.
   Reinforce the loopback-only constraint with a separately reviewed network
   namespace or firewall policy. No privileged mode or host networking.
3. Set a reviewed local-only log sink, restricted permissions and bounded
   storage. Raw logs must be treated as sensitive, not uploaded
   automatically; discard unnecessary raw payload, credentials, cookies and
   headers before export. A minimal redacted event contains node/host identity,
   event time UTC, receive time, internal event type and source observation.
   IP observations are not identity. Confirm field extraction and retention
   policy with synthetic data before enabling any actual telemetry.
4. After operator approval, verify the effective listener and effective
   firewall from independent observations; ensure no public access or egress.
   Generate only a benign synthetic request to loopback within that lab
   (not production), verify one classified decoy_access alert through SEC-03,
   ensure negative controls and malformed events are handled. Measure
   CPU/RAM/log volume and test bounded spool and lost-event alerting.
5. Test teardown: stop the service, confirm listeners and optional isolated
   network resources disappear, and preserve approved synthetic test
   manifests. Record gaps, versions, metrics and review; production or wider
   private-network deployment requires a separate authorization and design.

Passing this offline checklist neither starts a service nor proves it is
isolated. Real isolation is a property of the deployed network and workload,
not of the JSON declaration. A canary alert is an indicator for investigation,
not proof of intrusion or legal attribution.
