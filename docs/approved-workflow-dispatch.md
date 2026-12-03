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
