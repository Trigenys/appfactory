# SecOps — operational rollout, one closure checklist

This is the remaining execution checklist, not an additional qualification layer.
Keep private host, registry, approvals, actual audit and incident results outside Git.
Use exact reviewed PR commit, authorized local operator and single-host inventory;
never execute host changes from self-hosted CI or without explicit owner approval.
No raw logs, addresses, keys or live evidence in this repository.

## Track 1 — protect

- Complete the existing C1 action from [SEC02-C-APPLY.md](SEC02-C-APPLY.md):
  disposable check/apply/rollback and fault recovery, private pre/post legitimate
  burst, then approved host change. Do not add IP bans or alter concurrency limits.
- C2: use [SEC02-C2-DEPLOY.md](SEC02-C2-DEPLOY.md), exact native package candidate
  and reviewed package transaction. Install/configure only with protected local
  service startup and outbound-deny, local SSH acquisition, no bouncer or CAPI.
  Require local synthetic positive/negative qualification and normal workloads.
  Stop and retain evidence on failure.

## Track 2 — detect

- Install reviewed Linux Audit package and narrow owned rules using the prepared
  [D runbook](SEC02D-AUDITD-APPLY.md); verify existing kernel state, bounded log rotation, synthetic metadata
  watches and loss/backlog counters. No broad exec/TTY/secret acquisition, immutable
  configuration or resetting unrelated rules.
- Use Netdata and existing health signals for resource anomalies. High CPU alone
  is not proof of a miner.
- Falco/OpenCanary are additive subsequent components using the qualified lab
  candidates, not prerequisites for declaring the local protection baseline complete.
  Before deploying either, verify actual host runtime/kernel and representative
  overhead, with independent rollback and isolated decoy scope.

## Track 3 — preserve independently

- Use the [Vector sender/receiver candidate](evidence/vector/README.md) and SEC-04 delivery/custody controls.
  Test exactly one independently administered collector and separate source identity.
  No production secrets or storage administration credentials on audited host.
- Cloudflare R2: owner authorizes a dedicated disposable lab bucket, short prefix
  age lock and separate narrowly scoped test identities. Run existing
  [R2 lab harness](lab/r2/README.md) using private approval and provider-read lock
  evidence. No production storage write, no automatic bucket creation.
  Validate overwrite/delete denial, restoration and credential boundary. Then
  authorize a dedicated real evidence destination, retention and cost budget.
- Test real redacted synthetic event from host to independent storage, receiver
  timestamp, actual bytes/digest, durable receipt semantics and loss/replay/outage
  behavior. A local spool, transport acknowledgement, or unsigned export does not
  imply durable independent proof.

## One measurement pass for the three tracks

Use the existing Netdata and resource/FinOps primitives, supplemented by the
read-only `playbooks/audit-secops-overhead.yml` to collect private snapshots of
service memory, cumulative CPU/IO, disk usage, PSI and audit counters. Same workload,
matched observation duration and representative runner job before/after each approved
increment. Never treat a missing counter as zero.

```bash
ANSIBLE_HOST_KEY_CHECKING=True ANSIBLE_PIPELINING=True \
ansible-playbook -i "$PRIVATE_INVENTORY" playbooks/audit-secops-overhead.yml \
  --limit "$HOST_ID" --check --ask-become-pass -e @"$PRIVATE_OVERHEAD_VARS"
```

Private vars: `approved_host_id`, `secops_overhead_review_approved: true`.
Record timestamp, baseline and deltas; use existing FinOps budget caps, audit/
evidence retention and actual storage/transport usage. The CPU nanosecond counter
difference over elapsed time gives average CPU core utilization; restarted/reset
counters cannot be compared. Record available RAM and PSI, not only allocated RAM.
Stop a newly introduced component on unexplained loss or workload regression after
saving evidence. Do not stop healthy existing services or disable security to meet
a cost target.

## Completion criteria

**Local protection baseline:** approved C1, CrowdSec alert-only and narrow Auditd
running; independently working administrator/console, workload healthy, alerts
and selected audit changes visible, no unexplained drops or excessive resource
overhead. Keep no automatic enforcement.

**Independent evidence baseline:** real redacted authenticated events reach
independent durable storage; deny overwrite/delete, verify retrieval/digest,
test outage and reconcile receipt; define owner and retention budget. Only then
call this host's minimum SecOps rollout complete. Falco and OpenCanary improve
coverage but should not delay the first operational baseline. No claim of perfect
protection or legal attribution. Existing IRO admission contract remains fail-closed
until actual qualifying evidence is available.
