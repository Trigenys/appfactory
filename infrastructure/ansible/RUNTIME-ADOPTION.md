# Runtime adoption

Read-only first: run audit-runtime.yml with an explicit single-host limit and approved_host_id. Review live evidence before installing anything. Existing OVH Docker and Caddy remain under their current ownership; do not overwrite Caddy imports or deploy scripts.

HostBrr is a candidate for Docker, Jenkins agents and staging. No workload migration is authorized by this contract.

## Resource admission

Use cgroups v2 and systemd slices, with production protected and CI opportunistic. Observe PSI, memory availability, swap and disk before admitting builds. Never lower a running workload's hard memory ceiling to reclaim memory automatically. Pause new CI admissions rather than kill production. Establish thresholds from measured workload baselines, not nominal combined RAM. Nodes have independent memory and CPU.

## Acceptance

Review host audit, ownership, existing listeners, disk and pressure; qualify installation and second apply on disposable Ubuntu before production. Existing service health and rollback are mandatory. No secrets in audit output.
