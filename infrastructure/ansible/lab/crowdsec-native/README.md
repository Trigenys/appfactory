# SEC-02C2 — Native Ubuntu package lab

This is a real separate package/lifecycle and parser replay candidate for the Ubuntu
Noble amd64 archive version `1.4.6-6ubuntu0.24.04.2`. It is not the existing upstream
v1.8.3 container lab and never downgrades or modifies an existing host. See
[Ubuntu signed package archive](https://packages.ubuntu.com/noble/crowdsec) and
[upstream release](https://github.com/crowdsecurity/crowdsec/tree/v1.4.6).
Related Debian packaging [postinst reference](https://sources.debian.org/src/crowdsec/1.4.6-10/debian/crowdsec.postinst/)
is not a substitute for qualifying the exact Ubuntu artifact.

Run only in disposable hosted CI:
```sh
bash infrastructure/ansible/lab/crowdsec-native/run-native-package.sh
```

1. Pull Ubuntu 24.04 for amd64, resolve and record immutable base image digest for
   that run. Tag resolution can change between runs; compare recorded base, exact
   package version and dependency hashes before reusing a result.
2. Download only via authenticated Ubuntu APT indices, pinned CrowdSec version,
   no package execution in network-connected acquisition. Record package hashes.
3. Configure package in a network-none container: preseed disabled external API
   credential placeholder, suppress service activation, mask service, no host mounts.
   Require exact version, untouched placeholder, local-only credentials, bundled
   offline Hub, no bouncer and no running CrowdSec process after install. All
   generated credentials and temporary install diagnostics stay inside the lab.
4. Start an ephemeral local API in network-none, capability-dropped container,
   remove online client configuration, disable metrics/profiling, use only synthetic
   acquisition path, explicitly no CAPI, require authenticated readiness and run
   actual upstream SSH parser/positive and legitimate negative replay. No ports
   published; no real address/log/key used. All containers/images removed at end.

**Boundary:** this validates a particular package transaction and local parser
if CI succeeds; it is not systemd service lifecycle on real VM, journald acquisition,
threshold/overflow, privacy on a connected host, workload overhead, or evidence export.
A package install or replay failure blocks qualification and must not be worked around
by allowing network egress. No test uses production resources or data. A separate
disposable VM and owner approval are still needed before any native host installation.
