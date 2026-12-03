# Approved GitHub workflow dispatch — initial pilot

RAIDER: reuse the existing GitHub App JWT issuer in `src/github.ts`, the SEO broker's repository-scoped token issuance approach and SEO Monitor's dispatch/status transport pattern. Keep the existing SEO implementation and RoadmapBroker read-only interface unchanged.

Pilot: `studio-staging-r2:v1` maps only to `Trigenys/trigenys-studio/.github/workflows/appfactory-infrastructure-staging.yml` on main with prepare_r2=true and prepare_hyperdrive=false (the workflow requalifies Hyperdrive when R2 is requested). No generic command, repository, ref, URL, input values, repository_dispatch fallback or public HTTP route.

## Activation gates (not yet enabled)
- Green CI and exact active AppFactory deployment.
- Apply the additive D1 migration migrations/workflow-dispatch/0001_dispatch.sql on the existing COMMAND_CENTER_DB; inspect empty ledger. No replacement of the database.
- Verify the existing AppFactory GitHub App installation has Actions write on the exact target repo. The pilot fails closed if GitHub denies this; never widen permissions automatically or reuse a PAT. No credential returned to an agent.
- Bind the private WorkflowBroker entrypoint to Studio only. Studio must use its existing authentication and global admin authorization, derive actorId from the verified principal, require explicit contract choice, and use its existing MCP-to-REST dispatcher. Ordinary operators must not access it.
- Qualify the binding, denied paths, ledger, actual provider response and exact run status. Only then explicitly enable WORKFLOW_DISPATCH_ENABLED. Do not set the flag in this change.
- Existing manual dispatch remains available; check live workflow runs and resource inventory before the pilot. This ledger prevents broker duplicates, not manual or other external dispatches; existing workflow concurrency and idempotent preparation remain necessary.

## Failure model
One durable claim per versioned capability. A provider timeout, ambiguous response, or lost receipt leaves a non-expiring recovery state; no automatic retry/reset. GitHub REST API version 2026-03-10 returns the workflow run ID on HTTP 200; a legacy 204 is ambiguous. Track only the recorded exact run; verify repo/workflow/ref/event and return safe status. D1 stores the authenticated actor, operation ID, timestamps and run ID. No logs of tokens or provider bodies. The dispatch is not proof of success: inspect job results and actual R2 metadata separately.

New capabilities require their own reviewed contracts and authorization. The one-shot pilot is deliberately not a general-purpose workflow runner; repeated operations and safe operator recovery will require explicit lifecycle design.

References:
- https://docs.github.com/en/rest/actions/workflows?apiVersion=2026-03-10#create-a-workflow-dispatch-event
- https://docs.github.com/en/rest/apps/installations?apiVersion=2026-03-10#create-an-installation-access-token-for-an-app
- docs/seo-github-broker.md

## Research and engineering rationale (2026-12-03)

- Birrell and Nelson, Implementing Remote Procedure Calls, ACM TOCS 1984, https://www.microsoft.com/en-us/research/publication/implementing-remote-procedure-calls/ — a failed remote call can leave execution uncertain; distinguish a local receipt from the external effect.
- Lee, Park, Kejriwal, Matsushita and Ousterhout, Implementing Linearizability at Large Scale and Low Latency, SOSP 2015, section 3, https://web.stanford.edu/~ouster/cgi-bin/papers/rifl.pdf — durable completion records must be atomic with operation effects for RIFL's exactly-once semantics. We cannot make a GitHub dispatch and D1 receipt one atomic operation. The broker is a conservative one-shot dispatch attempt with durable duplicate suppression, not an exactly-once distributed transaction. The registry does not exclude external/manual dispatches.
- Malcolm Featonby, AWS Builders' Library, Making retries safe with idempotent APIs, https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/ — stable caller identity, request identity, immutable parameters and semantically equivalent replay receipts. A generic repeatable workflow broker needs explicit operation identity and intent binding; do not reuse the one-shot contract as a generic repeatable API.
- GitHub REST API 2026-03-10, https://docs.github.com/en/rest/actions/workflows?apiVersion=2026-03-10 — successful dispatch returns a run identifier and URLs; this receipt is not proof of workflow completion. The API contract does not document an idempotency key for dispatch.

### Recovery protocol candidate (not yet implemented or qualified)
Do not expire, delete or automatically reclaim an uncertain dispatch claim. If a dispatch response is lost, collect read-only evidence from the exact repository/workflow/ref/event. An explicit unique operation identifier propagated into a future workflow input and run-name could support positive correlation, but a missing run or a timestamp match alone cannot prove non-execution. Validate any correlated run and retain audit evidence; require a reviewed recovery transition. A new request must not silently reuse a different intent. Keep manual/external execution outside the broker's duplicate-suppression guarantee.

### Experimental acceptance criteria
1. Concurrent requests for one pilot contract: at most one provider POST through the broker.
2. Lost HTTP response after provider acceptance: durable recovery state; no second POST.
3. Receipt-write failure/crash: claim survives; no automatic retry.
4. Stale, wrong-workflow or wrong-branch run: reject even if numeric ID is valid.
5. Repeated successful request: same recorded run, no second provider POST.
6. Qualification probe: no provider dispatch and no D1 ledger mutation.
7. Production acceptance: verify actual completed run, job receipt, exact marker and private R2 metadata independently.

This is a targeted review of paper sections and industrial documentation, not a comprehensive systematic review. Experiments 1–5 have partial mock/SQLite evidence; actual cross-service failure injection and recovery remain future work.
