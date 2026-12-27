# Falco binary/static lab qualification (SEC-03)

This is a real execution of the upstream Falco binary in a restricted disposable GitHub-hosted runner, not a mocked parser. It is a static qualification only, and neither starts the Falco runtime driver nor intercepts kernel events.

## Pin and run

Use `bash infrastructure/ansible/lab/falco/qualify-falco-static.sh` on the disposable GitHub-hosted Ubuntu runner. Official release [0.45.2](https://github.com/falcosecurity/falco/releases/tag/0.45.2) and [official Docker Hub digest](https://hub.docker.com/layers/falcosecurity/falco/0.45.2/images/sha256-c2a978dfab3b1e0950f87bf5a0869ce6cd0e9a62af03a4f73f702cf9908d20d9) were independently looked up. Pin the published index digest `sha256:1562a643953f938e02f47319b5214d93a235f11f646d60e9b8a516fd5a64698e`, explicitly choose linux/amd64, and check `--version`. A digest identifies the published image; signature/provenance verification remains a separate qualification requirement before deployment.

The [upstream CLI](https://falco.org/docs/reference/daemon/cli-arguments/) documents `--validate` as loading rules, checking them and exiting. The lab requires successful validation of a standalone synthetic rule and a field-specific rejection of a deliberately invalid rule, not just an arbitrary failure. Docker is unprivileged within its container, with no capabilities, scoped read-only fixture mount, read-only root filesystem, no runtime network, and resource limits. Registry access occurs during the explicit image pull only. No driver loader, host mounts, kernel instrumentation, socket, devices, or public ports are used.

## Remaining gate

This does not test kernel/eBPF availability, capture coverage, dropped events, actual detection on a benign event, compatibility of the HostBrr kernel, performance, alert routing, or off-host retention. None of those pass merely because static rules compile. In an independently approved, disposable VM, use a reviewed kernel probe and a benign, lab-owned synthetic process plus a negative control; establish least privilege, measurements and independent collector verification. Never run the driver or change production permissions based on this static exercise alone.
