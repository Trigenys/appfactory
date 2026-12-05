# Stack-neutral repository bootstrap (v1)

Use the existing reviewed AppFactory GitOps request path when a product needs a private repository but does not fit an existing runtime blueprint.

```json
{
  "name": "Research Product",
  "slug": "research-product",
  "projectType": "repository",
  "private": true,
  "description": "A research product with an independently selected stack."
}
```

The slug must be explicit, canonical and non-reserved; description is required; v1 is private-only. Omit preset, platform and external generation engine. No new caller authorization is introduced.

Add the manifest at `.appfactory/requests/<slug>.json` in AppFactory through a reviewed PR. After the capability has been deployed and verified, merge the request into main to trigger the canonical OIDC provisioning workflow.

## Baseline

- README and product documentation index.
- Versioned ownership marker bound to the repository identity.
- Existing pinned Project Automation workflow and project configuration.
- No language runtime, dependencies, cloud resources, application CI or automated releases. Product owners select and qualify the stack.

## Replay and recovery

A completed matching private repository returns its current head without changes. Missing or incompatible markers and public or identity-mismatched repositories fail closed. A new repository must be an untouched README-only initial commit; the materializer checks its exact head before writing and updates the ref without force. A partial failure before the ownership marker is committed leaves an unclaimed repository. Do not automatically adopt or delete it: inspect the repository and the original workflow evidence, then resolve through a separately reviewed recovery procedure. No automatic incomplete-bootstrap recovery is claimed.

The ownership marker is a repository management convention, not a substitute for GitHub permissions or the existing OIDC policy. A bootstrap is not proof of a functioning product, Project synchronization or deployment. Verify those separately.

## Pilot

Statecraft (Rust + Godot candidate, PC/Android) is the intended first consumer after release qualification. No project request is merged as part of this capability change.
