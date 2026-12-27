# TypeScript/Wrangler brownfield Worker runtime

Status: supported reusable AppFactory infrastructure recipe  
Related: #107

For current staging-specific capabilities, scope and maturity, consult the [infrastructure capability registry](../README.md#infrastructure-capability-registry--reuse-before-implementing) before proposing a new recipe. The production commands below are not an authorization to deploy staging. The existing staging qualifier and Studio-specific gate are implemented separately; the actual TypeScript staging release is still subject to qualification.

## Purpose

AppFactory can provision a Cloudflare Worker for an **existing** Trigenys repository without copying Cloudflare credentials into that repository.

Use the `typescript-wrangler` runtime for small TypeScript APIs such as Hono backends that live beside a web application.

This is an infrastructure recipe, not a product-specific Commerce Factory path.

## Request contract

The canonical repository workflow calls:

`POST /infrastructure/worker`

with its GitHub Actions OIDC token and a body such as:

```json
{
  "repository": "Trigenys/example-webapp",
  "runtime": "typescript-wrangler",
  "pagesProject": "example-webapp"
}
```

The caller does **not** supply Cloudflare credentials.

Omitting `runtime` remains backward compatible and selects `python-pywrangler`.

## Reviewed TypeScript recipe

AppFactory owns the deployment recipe:

```text
root:   /backend or /
build:  npm install --ignore-scripts --no-audit --no-fund && npm run check
deploy: ./node_modules/.bin/wrangler deploy --config wrangler.production.jsonc --keep-vars
build environment: NODE_VERSION=24
```

The backend therefore owns:

- `package.json` in the selected root (`backend/` or repository root);
- a committed `backend/package-lock.json` is recommended after the first install, but is not required to bootstrap an existing repository;
- a `check` script that performs the repository's validation gate;
- a local `wrangler` development dependency;
- `wrangler.production.jsonc` in the selected root;
- the Worker source and product tests.

### npm-workspace variant

For a monorepo whose Worker package lives in an npm workspace, AppFactory owns a second recipe, selected only by its root directory:

```text
root:   /services/api
build:  npm install --ignore-scripts --no-audit --no-fund && npm run check
deploy: npm exec --no -- wrangler deploy --config wrangler.production.jsonc --keep-vars
build environment: NODE_VERSION=24
```

`npm install` run from a workspace member installs the whole workspace at the repository root, so Wrangler is hoisted there; `npm exec --no` resolves that local binary and never downloads one. The R2 bootstrap uses the same invocation. Only `/backend`, `/` and `/services/api` are accepted for TypeScript. Python remains restricted to `/backend`. Root builds watch the whole repository (excluding documentation); the D1 recipe also watches workspace-level dependencies and migrations.

AppFactory does not execute an arbitrary build or deploy command supplied by a repository. A request that mixes the TypeScript runtime with another command is rejected.

## What is reused

The TypeScript runtime uses the same AppFactory control plane as existing brownfield Workers:

- GitHub Actions OIDC caller verification;
- repository/branch ownership checks;
- deterministic Worker name (`<repo>-api`, or staging variant);
- bootstrap Worker creation with rollback on partial failure;
- Cloudflare Workers Builds repository connection;
- build-token reuse/refresh;
- generated/runtime secret prefix isolation;
- optional Pages `VITE_API_BASE_URL` wiring;
- idempotent infrastructure ownership marker;
- build failure diagnostics.

No per-project Cloudflare API token is introduced.

## Marker compatibility

Existing markers that do not contain `runtime` are interpreted as `python-pywrangler`.

New TypeScript-managed Workers record:

```json
{
  "runtime": "typescript-wrangler"
}
```

Changing an already-owned Worker from Python to TypeScript (or the reverse) is an infrastructure identity mismatch and fails closed instead of silently replacing the runtime.

## Database boundary

The existing `python-alembic` migration gate is intentionally rejected for `typescript-wrangler`.

A TypeScript product may use the reviewed D1 recipe below. A reusable Node/Postgres migration gate remains a separate capability rather than pretending the Python Alembic recipe applies.

### Managed D1 migrations (production candidate)

Opt in through the same OIDC-protected endpoint. No database name, id, shell command or migration path is accepted from the request:

```json
{
  "repository": "Trigenys/trigenys-commerce",
  "environment": "production",
  "runtime": "typescript-wrangler",
  "workerName": "trigenys-commerce-api",
  "rootDirectory": "/",
  "d1": {"recipe": "migrations"}
}
```

The example repository must provide `wrangler.production.jsonc` at its selected root. The existing Worker identity convention is preserved: its config `name` must be `trigenys-commerce-api`, not `trigenys-commerce`. Copy the existing development config and keep the placeholder; do not commit a provider-generated UUID manually. The local TypeScript dependency used by `npm run check` must also be available to parse JSONC. The reviewed config declares exactly one top-level D1 binding:

```jsonc
{
  "name": "trigenys-commerce-api",
  "main": "src/index.ts",
  "compatibility_date": "2026-10-01",
  "d1_databases": [{
    "binding": "DB",
    "database_name": "trigenys-commerce-db",
    "database_id": "REPLACE_AFTER_WRANGLER_D1_CREATE",
    "migrations_dir": "migrations"
  }]
}
```

AppFactory derives the database name as `<repository-slug>-db` from the authenticated canonical lowercase Trigenys repository. Lossy normalization and truncation are rejected. The existing service D1 helper lists by name, creates if absent and reuses an exact existing name for this explicit brownfield opt-in. The service-blueprint ownership markers prevent competing provisioning paths; the Worker marker records the resolved UUID and refuses missing/replaced databases on replay. A bounded ambiguous name search fails closed. D1 is not deleted on a failed build; a retry can recover a previously created database.

**Option A — provider API plus temporary build config:** reuse the existing resource-token routing (`CLOUDFLARE_PAGES_D1_TOKEN`, otherwise `CLOUDFLARE_API_TOKEN`). The fixed AppFactory deploy command parses the committed JSONC, validates Worker name, account (if declared), DB name, binding, migration directory (at least one top-level SQL file) and placeholder/current UUID, writes a temporary sibling config containing the resolved UUID, then runs the pinned local Wrangler:

```text
wrangler d1 migrations apply <deterministic-name> --remote --config <temporary-config>
wrangler deploy --config <temporary-config> --keep-vars
```

Commands are chained with `&&`, and the temporary config is removed on exit. The migrations must succeed before deploy. No second migration engine, no automatic Wrangler resource provisioning assumption, no source config rewrite. Official references: [Wrangler D1 commands](https://developers.cloudflare.com/workers/wrangler/commands/d1/), [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/), [D1 database list](https://developers.cloudflare.com/api/d1/methods/list/). This avoids relying on features newer than a consumer's pinned Wrangler version.

**Permissions:** resource token D1 Edit; existing control-plane Workers and Workers Builds permissions; centrally registered Workers Builds token with D1 Edit and Workers Scripts Edit (and existing deployment-required grants). Prefer `AppFactory D1 Builds` (or `AppFactory D1 R2 Builds` for combined R2+D1, also requiring Workers R2 Storage Edit). If the dedicated registration is absent, reuse the exact existing `appfactory-api build token` already recognized by the R2 recipe. Ambiguous or invalid registrations fail closed. No unrelated token is selected and no credential is created or copied. A registration is not proof of D1 Edit; the mandatory Wrangler migration must succeed before deployment, and missing grants are reported without provider log details. The [credential inventory](cloudflare-credentials.md) records the 2026-12-09 owner policy export and catalog resolution: the existing shared deployment token declares D1 Write, Workers Scripts Write and Workers R2 Storage Write. No dedicated registration is needed for the current scope. Actual remote migration execution must still be qualified at authorized rollout. No token is stored in the consumer repository. No token creation or hosted provider call is part of this source qualification.

The full reviewed command is carried in the existing non-secret `APPFACTORY_DEPLOY_COMMAND` build variable. The short D1 trigger checks its SHA-256 against a fixed digest in the trigger before executing; missing or changed content fails closed. This binds the database UUID and migration recipe to build metadata without exceeding the documented 256-character Workers build configuration command limit. Successful build evidence must match the exact repository revision and digest-bound trigger. A converged request reuses the recorded D1 identity, matching connection, trigger, non-secret build variables and successful build without provider writes. Existing triggers must identify the same GitHub account and repository, and exactly the default production branch; ambiguous connections or incomplete current build metadata fail closed. Generated secrets retain existing create-if-absent behavior; unconditional runtime secret updates and Pages wiring are not combined with this zero-write recipe. Hyperdrive+D1 and staging require separate reviewed recipes. Omitting an already-recorded D1 gate is refused rather than silently removing migrations.

Result: `d1: { enabled: true, recipe: "migrations", databaseName: "<repo>-db", buildCompleted: true }`; absent gate yields false/null/null/false. D1 build success is a release gate, not application health or hosted binding qualification. Rollback retains the database and migration journal, and requires a separately reviewed release/configuration change; never delete data or reassign a recorded UUID automatically.

## Managed Hyperdrive binding

When the repository carries an AppFactory Hyperdrive marker, the release deploys from a temporary copy of the production config holding the managed Hyperdrive id. The committed config is never rewritten and holds no account-specific id.

- `wrangler.production.toml` (Python recipes): the `[[hyperdrive]]` block is appended to the copy.
- `wrangler.production.jsonc` (TypeScript recipes): the committed config declares the binding with the placeholder id:

  ```jsonc
  "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "appfactory-managed-hyperdrive" }]
  ```

  The deploy fails before calling Wrangler unless the placeholder appears exactly once; it is then replaced in the copy by the validated id, and the copy is removed on exit. The post-deploy check still verifies that the deployed `HYPERDRIVE` binding matches the marker.

Commerce Factory is the first planned consumer of this runtime. Trigenys Studio is the first consumer of the npm-workspace variant.

## First isolated Studio staging release — input preparation

The internal `prepareStudioStagingReleaseInputs` adapter reuses the strict configuration qualifier. It reads the fixed configuration and ownership markers from the exact current Studio main revision, checks the dedicated Hyperdrive origin, role, disabled cache and connection limit without relying on an existing Worker, verifies R2 ownership and private domain state, and produces the qualified configuration plus SHA-256. Main is checked again after provider readback. Missing, stale, replaced or public resources fail closed without provider mutation. This is not a public route, authorization receipt, build attestation or deployment. The existing generic TypeScript staging refusal is deliberately retained. The next reviewed increment must qualify the exact build, migration receipt and release execution before allowing any deployment, then verify the deployed bindings and protected smoke tests.

## Studio offline build evidence verifier

`src/studio-staging-build-evidence.ts` validates the fixed reviewed workflow blob, successful same-repository main run, exact revision and attempt, nonexpired artifact metadata, ZIP wrapper SHA-256, two expected stored ZIP entries, source configuration and lockfile SHA-256, manifest and inner archive digest. It does not extract or execute downloaded files. Independent authority inputs must come from GitHub using an existing read-only grant, never from the artifact itself. This is a pure verifier; no public endpoint or provider mutation is introduced. The first release pipeline still needs the trusted read-only adapter, migration gate and separately reviewed live deployment execution. GitHub artifact evidence is not a signed build attestation.

Pilot evidence: Studio main commit `c1f2b5bc7e849d5c5d9ad3c91f929f93bfbb2490`, [run 47318329315](https://github.com/Trigenys/trigenys-studio/actions/runs/47318329315), artifact 15831812169 (3,676,364 bytes). Independent operator-side download checked ZIP SHA-256 `d49cede6496672d540601e82bdea5ae147f689e8cbd52c7784997db18879dbbb`, inner archive SHA-256 `e7681d5f5148b48fff74adbe14abe16cd309b83354ae6bcc6d2ddc1e91b36797`, CRC, and source configuration and lockfile SHA-256 at that exact commit. No live bindings or deployment verified. Pure verifier fixture tests and real artifact format qualification remain distinct.

## Studio read-only build evidence acquisition

The internal `qualifyStudioStagingBuildFromGitHub` adapter connects the offline verifier to the existing GitHub evidence reader. It checks existing installation grants, narrows the token to Studio with Actions/Contents read, checks exact current main before and after acquisition, reads pinned source files and the approved workflow blob, selects a successful same-repository run for the exact revision and attempt, checks artifact metadata and downloads the bounded archive through the shared approved redirect reader without forwarding authorization. Run identity is rechecked after download. No HTTP route, deployment grant, production mutation or new GitHub App permission is introduced. Unit fixtures exercise denied permissions, stale revision, wrong workflow, missing run, changed attempt, foreign artifact and invalid redirect. Actual execution under the deployed AppFactory identity remains a separate qualification; this evidence does not authorize deployment.

## Studio runtime qualification receipt

The fixed POST /qualification/studio-staging/build route accepts no body. A dedicated OIDC audience and the exact Studio main qualification workflow identity are required, including its signed revision. It calls the read-only reader and returns the verified offline build receipt only; it does not expose the archive, credentials, deploy command, migration lease or authorize a deployment. Errors are fixed classifications without provider details; responses are private/no-store. A separate Studio workflow must obtain its own token after the exact revision has a successful offline build. No new installation grants are requested. This is a qualification entrypoint, not a claim that the deployed AppFactory identity has succeeded.

## Studio release input readiness — joined evidence

Studio main `c12de39e9cb9acfe6ee8196e176ac275e838b33d` passed the real AppFactory build qualification after #253: [run 47330521729](https://github.com/Trigenys/trigenys-studio/actions/runs/47330521729), successful job 145035926665, source build 47330521794, artifact 15839252674. The control-plane reader is now qualified under its deployed identity for offline build evidence. This does not establish a deployed Studio Worker.

The internal `prepareStudioStagingReadiness` joins three independently acquired checks: offline build receipt, historical migration continuity from reviewed main run 47308469787 / job 144957471857 at revision `de68c0baed0fb05d514194cf1f9ba585c2774bfc`, and current provider readback through the existing isolated configuration qualifier. Exact Git tree identities for the migration source, schema directory, migration files, lockfile, manifests and workflow are compared; incomplete trees, source changes or a non-successful job fail closed. The build source config digest must equal the preflight source digest. The final result is `RELEASE_INPUTS_QUALIFIED_ONLY`, not deployment authorization. Historical migration source continuity does not attest current DB state; fresh journal/ACL health and protected smoke tests are still required. The adapter has no new route and no mutation privileges. Any new migration baseline requires reviewed evidence rather than silently accepting changed files.

## Joined readiness receipt route

`POST /qualification/studio-staging/readiness` reuses the already qualified fixed Studio OIDC identity and payload-free request gate. The source revision comes only from signed claims. It returns the read-only joined readiness receipt (build, historical migration continuity, isolated resource readback), not deployment configuration, credentials or authorization. The existing build receipt remains compatible. The route and Studio workflow must be qualified on main before the first release execution; fresh database state is a separate gate. Operator-side Neon readback for Studio `c12de39e9cb9acfe6ee8196e176ac275e838b33d` independently matched all 15 migration timestamps and SHA-256 values against GitHub SQL files, and confirmed 30 tables plus effective audit ACL and runtime restrictions. See Studio #66 comment 7411377403. That observation does not become an automated live database receipt.

## Fresh staging database receipt verifier

Studio #123 introduces a projected JSON receipt following the existing reviewed migration job. AppFactory reuses the bounded single-file ZIP reader with a fixed receipt filename, stored ZIP only, 16 KiB wrapper and 8 KiB JSON limits. The verifier requires independently obtained GitHub metadata (same repository, exact main push revision, reviewed workflow blob, successful migration job and receipt upload, exact run/attempt artifact, digest and expiry) plus independently calculated expected journal digest and migration count. The receipt must contain only the documented keys, declare read-only repeatable read, verified TLS policy, effective runtime grants and audit ACL, and report a timestamp within the successful job and no older than 15 minutes. The freshness window is an initial staging policy, not an availability guarantee. It cannot authorize deployment or prove database state after the observation. The approved candidate workflow blob is `5f895a5be6f722032f433608fe16a54d73495ab0` from Studio #123; do not renew the migration baseline until the reviewed main execution succeeds and the real receipt is independently validated. This is a pure verifier; authority acquisition, live runtime integration and release execution remain separate. Existing reconciliation archive behavior remains compatible.

## Renewed Studio migration baseline and read-only receipt acquisition

Studio #123 main revision `5b90b87b2e6cb23ac5982ad1750e6eb34fb6832e` passed [migration run 47357163693](https://github.com/Trigenys/trigenys-studio/actions/runs/47357163693), job 145124727411, attempt 1. Artifact 15853143264 was independently downloaded: 695 bytes, one stored file, CRC valid, outer SHA-256 `cf18b09e6c8ef29344bcbe35069cb917c255e4a7b63b4d5ec122a104d84f27d9`. Its read-only receipt records 15 migrations, 30 tables, observation 2026-12-04T14:45:05.068Z, journal SHA-256 `cd6d8975a3ba232b05c6ebb7423a011a4ac281236236e3d30145ec594e16c09e`. Independent read-only Neon journal readback reproduced this digest. Git comparison to the former qualified migration baseline confirms the migration SQL, schema tree, manifests and lockfile did not change; the approved workflow and new verifier scripts changed. The new reference includes both verification scripts and uses the immutable first run attempt for historical continuity. This operator observation is distinct from live AppFactory execution of the new verifier.

`readStudioFreshDbReceipt` reuses the scoped Actions/Contents reader, exact source-tree continuity and independently qualified journal digest. It checks the newest exact-revision main push run without falling back to an older success, the exact attempt job and unique named artifact; downloads only the bounded archive through the existing approved downloader, verifies the receipt, then rechecks run attempt and current main. Historical reference and fresh observation remain distinct. The 15-minute window is evaluated at verification; a new observation is required after expiry. This is an internal adapter, not deployment authority. The first release pipeline must coordinate the offline build and fresh DB receipt on the same immutable revision, without giving a generic caller a migration lease. The current reviewed migration and build workflows have different trigger paths; no completed release or continuous freshness is claimed.

Research: [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html), [SLSA v1.2 artifact verification](https://slsa.dev/spec/v1.2/verifying-artifacts), [Torres-Arias et al., in-toto, USENIX Security 2019](https://www.usenix.org/conference/usenixsecurity19/presentation/torres-arias), [GitHub workflow job API](https://docs.github.com/en/rest/actions/workflow-jobs), [Cloudflare versions and deployments](https://developers.cloudflare.com/workers/versions-and-deployments/), [Cloudflare rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/). GitHub native artifact attestations require Enterprise Cloud for private repositories; the current digest/metadata verification is not a signed attestation or a SLSA level claim. Reuse-first: Notify's isolated staging Workers Builds, Editorial OS's deterministic evidence gates, and SEO Monitor's read/plan/apply distinction inform the release design; no runtime dependency on these products is introduced.

## Final release evidence gate (Studio)

The new fixed read-only release-evidence receipt combines the existing qualified build, migration source continuity and provider resource readback with the fresh exact-revision DB receipt. The final gate rechecks the 15-minute observation window after the independent reads. It neither grants release authority nor deploys. Existing build/readiness receipts remain compatible. The migration declaration is a strict JSON contract: a formatting-only change can request a new reviewed run, but both baseline and candidate declarations must match the existing migration intent validator and their exact Git blob identities. Executable files, dependency lock, schema and workflow remain byte-pinned. The fresh DB reader checks the newest run again before returning; a concurrent newer attempt blocks qualification. This enables a single reviewed push to trigger build, migration and the final read-only qualification while preserving existing workflow identities. Actual deployed broker qualification and the Worker release remain separate.

## Qualification synchronisée : budget de lectures

Studio #125, main `ca599140cf9e3c2f135e4c85f043f402457874bd`: [offline build](https://github.com/Trigenys/trigenys-studio/actions/runs/47372776907) and [migration](https://github.com/Trigenys/trigenys-studio/actions/runs/47372776967) succeeded, but [joined qualification](https://github.com/Trigenys/trigenys-studio/actions/runs/47372776920) returned `STUDIO_BUILD_QUALIFICATION_UNAVAILABLE` HTTP 503. Independent download of DB artifact 15858414443: 695 bytes, CRC valid, SHA-256 `1c7213f69789cbd06ba310b26c580b48b96930bc8c116362375c67c306a70d1c`, correct exact revision, 15 migrations, 30 tables, expected journal digest, observation 2026-12-04T16:10:03.152Z. The exact cause of the 503 is not established. Cloudflare documents 50 external subrequests on the Free plan: https://developers.cloudflare.com/workers/platform/limits/. The joined code duplicated migration continuity and issued additional restricted installation tokens. This change uses one request-local read authority and one continuity proof for migration, resource inputs and fresh DB receipt; no process/global cache, no external credential transfer, no skipped final run/head check, no extra privileges. Standalone build/readiness APIs remain compatible. The build reader still independently qualifies its own artifact. Real runtime qualification is required before claiming the 503 fixed. No deployment authority.

## Qualification failure isolation — 2026-12-04

After #259, Studio run 47372776920 job 145267060105 still returned generic HTTP 503 despite successful database receipt (migration run 47372776967 attempt 3) and offline build. The precise root cause remains unconfirmed. Combined qualification now shares one request-local scoped GitHub read authority across build, historical migration, resources and current DB receipt. All source and freshness checks remain. Dependency failures return a fixed phase AUTHORITY/BUILD/MIGRATION/RESOURCES/DATABASE and a safe allowlisted error code; unknown errors become fixed phase-specific UNAVAILABLE codes, never provider messages, URLs, credentials or response bodies. This improves the diagnosis and removes three redundant authority requests without granting release authority. Studio must run the new broker on the exact current revision, including fresh DB evidence, before any staging deployment claim. No new permission, resource mutation or bypass.

## First release package — qualified archive, not a rebuild

Studio main `511e669bd05fcd51ceb987587b1ceae2669c81eb` passed the synchronized qualification (run 47411892451, job 145317300197; all five main workflows green). The observed 503 no longer reproduced after #261, without establishing the historical root cause. DB evidence is time-bound and must be renewed before release execution. Independently downloaded build artifact 15880808630 (run 47411892432 attempt 1): wrapper SHA-256 `2bb08e5045cff8731925bfcba173a4392427389bbbb72eb3b6069e05e3b38fc6`, CRC valid, archive SHA-256 `188605ab0f72c24067258825fee9d23dcc4406f3fb56606ca6b07da18f4ed857`. The real GNU tar contains 16 entries, including the 5904304-byte bundled module and 12686130-byte source map. The new in-memory decoder was exercised against that actual archive under Node 22: exact module SHA-256 `dd0c2668ff6158878ec498156a917a74068892f8bb33dc940eff448d0f8308c8`, ten static assets (645061 bytes total). The existing authority verifier must first validate the original wrapper and manifest. The new internal reader bounds gzip expansion (32 MiB), accepted layout and file sizes; rejects ambiguous paths, unsupported tar types, duplicate entries and invalid checksums. No disk extraction, execution of downloaded JavaScript, or provider call. The original source map is retained separately; deployment must preserve exact module/asset bytes while replacing only the synthetic resource configuration using the existing qualified recipe. No runtime Worker deployment or asset-upload authorization is implied; a provider-side implementation, durable execution claim, renewed database proof and actual readback remain necessary.

## Static asset preparation and transfer

The fixed Studio staging adapter follows Cloudflare's documented direct upload protocol (https://developers.cloudflare.com/workers/static-assets/direct-upload/): register the complete manifest, upload only requested hash buckets, then retain the completion token internally for a separate version-upload operation. The hash follows the documented SHA-256(base64 bytes + extension), truncated to 32 hex characters; upstream full artifact verification is unchanged. Asset counts, paths, extensions, total bytes, provider bucket count and response sizes are bounded. The adapter rejects duplicate/unknown hashes, unsafe paths, redirects and ambiguous completion. It never accepts a caller-selected Worker, sends the account token to a redirect or logs/returns provider tokens in a public receipt. There are no automatic retries. Unit tests use local provider fixtures; no real asset upload or version creation is authorized by this change. The caller must enforce fresh evidence, fixed account, durable claim and absent or proven-owned staging Worker before invoking the adapter. Cloudflare's newer Worker size limits (64 MiB uncompressed on Free and Paid, September 2026: https://developers.cloudflare.com/changelog/post/2026-09-04-increased-worker-size-limit/) do not eliminate startup validation or AppFactory runtime memory/CPU limits. Actual Cloudflare execution remains unqualified.

## First isolated version plan — 2026-12-06

AppFactory #263 and Studio #130 were merged after successful PR CI. The earlier exact-revision DB observation is outside its 15-minute freshness window; Studio main changed to a9ab928704e7840af5c83c7c884350de724d976b and needs renewed evidence before release. Cloudflare account script inventory still shows only Studio production among Studio Workers (23 scripts returned). The pure version planner reuses the strict Studio config recipe and independently qualified config digest, and projects explicit module names/MIME, version bindings and SPA routing without arbitrary provider metadata. Worker-level observability, disabled workers.dev/previews and absence of routes/domains/schedules/build triggers are separate requirements to verify, not properties established by the version plan. The Cloudflare Worker creation and version creation APIs are distinct; a version is not a deployment. References: https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/ ; https://developers.cloudflare.com/workers/static-assets/direct-upload/ ; https://developers.cloudflare.com/api/resources/workers/subresources/beta/subresources/workers/subresources/versions/methods/create/ . Tests cover exact projection and invalid configuration/digest/target. No credential, provider mutation, live version or release authorization. Future execution must confirm the actual fixed Worker identity and isolation, acquire fresh release evidence, associate exact module and asset bytes with the version and read back provider settings before deployment. Cloudflare documents that returned source maps may be normalized rather than byte-identical; retain the original digest independently.

## First-version target observation — 2026-12-06

Studio #134 merged at 48a4c753fa9bd6bd5586bb8814af2d34fd82e051; its reviewed marker records the empty Worker reserved at 12:03:24Z. Independent Cloudflare readback confirms exact ID and timestamp, deployed_on null, workers.dev and previews disabled, observability enabled, all five reference collections empty, zero versions/previews (complete pagination), zero cron/build triggers, zero custom domains, and zero matching routes across all three zones in the returned complete account inventory. The first-version gate checks these observations, using bounded fixed read-only requests, and rechecks the Worker after inventory. It refuses missing or ambiguous observations, replacement Worker, existing version, ingress, triggers, redirects or incomplete inventory. It is an initial-release gate only and cannot adopt an existing version or authorize deployment. The marker must be obtained independently from the reviewed current Studio main revision. The observations are not an atomic provider snapshot; exclusive execution authority and a durable claim remain necessary before mutation. The actual broker credential's read access to all account zones and routes must be verified; the connector observation does not establish that authority. No permission change or live upload in this PR.

## First-version durable execution claim — 2026-12-06

RAIDER: reuse the proven claim/compare-and-set/recovery pattern from access-preparation-coordinator.ts, without mixing release state with Access credentials. The additive dedicated table on COMMAND_CENTER_DB admits one claim for the reserved Studio Worker ID; bind the claim to the exact source SHA, qualified archive digest and qualified configuration digest. Concurrent or changed-intent calls cannot invoke the upload callback again. A successful response records only the matching version UUID and immutable intent; replay is a historical receipt, not proof of the current provider state or permission to activate traffic. Provider effects and ledger persistence cannot be atomic across Cloudflare APIs and D1. A failure, lost response or interrupted persistence leaves a non-expiring running/recovery_required claim, with no automatic retry, deletion or reset. Separate reviewed recovery must inspect actual provider state before any new action. SQLite tests exercise concurrency, receipt loss, failure persistence and mismatched intent; D1 migration and live execution are still unqualified. The caller must enforce authorization, fresh evidence, exact package, current head and target isolation, with readback before recording success. No HTTP endpoint or provider mutation is introduced; migration not applied. See also docs/approved-workflow-dispatch.md for the related distributed RPC failure model.


## Studio editorial-series staging baseline — 2026-12-06

Studio #136 merged at `35f0750acbd68a5d570dd779988ddd5effcfd012`. The existing staging-only workflow [47709669205](https://github.com/Trigenys/trigenys-studio/actions/runs/47709669205), attempt 1, job `146272189988`, succeeded; receipt artifact `16012931521` was published. Independent read-only Neon inspection confirmed 18 journal entries and 34 public tables, including all four editorial-series tables. The SHA-256 of the compact ordered journal recalculated from the exact 18 GitHub SQL files and separately from the database rows is `9d00ed3f776be5ef6fe6052bc31d1615120cd8dd520d75633de4f0735b6286a6`. The 15-entry prefix matches the former pinned digest. The reviewed workflow blob is unchanged. Advance the fixed baseline and corresponding tests without broadening the migration authority, weakening tree continuity, or changing the freshness window. The actual artifact contents have not been independently decoded in this session; the database rows and CI run were independently checked. The historical successful job and receipt do not substitute for a fresh exact-revision build/database qualification after the broker update. No application upload or deployment.


## Studio staging baseline advanced to migration 0018 — 2026-12-08

Studio #159 merged at `b001473a6b42910ea14aedf861c6e18a57862343`. The existing staging-only workflow [47946657636](https://github.com/Trigenys/trigenys-studio/actions/runs/47946657636), job `147073856311`, applied the additive `0018_documents` migration. Independent read-only receipt: 19 migrations, 36 tables, journal SHA-256 `38941c9472be4304df653b310e4cbe87cec7aa83f60ee2e8a3bc3d26ea10f4ef` (recomputed from the git blobs at that revision). Only the reviewed baseline/run/job and digest/count advance, as in #272; no new permissions, no deployment authorization. Closes the `STUDIO_MIGRATION_SOURCE_CHANGED` block tracked in #284.

## First-version release assembly — 2026-12-06

The internal read-only assembly combines the exact authenticated build package with the synchronized evidence and qualified configuration. It checks revision, run/attempt/artifact identity, archive digest, raw configuration digest, resource-specific configuration digest, fixed Studio staging target and DB freshness both before and after preparation. It preserves exact module/source-map/asset bytes and reports only an assembly status, never a deployment authorization. The private in-memory package is not a public receipt. Execution still needs independently checked current head/Worker isolation, actual broker authority, a durable claim and provider version/readback adapter. No endpoint, credentials, migration or provider mutation added. Tests cover original package, mismatched artifact/config, production target and expiry during assembly.


## Isolated first-version provider adapter — 2026-12-06

Use the immutable Worker ID-based Beta Versions API, documented JSON module format with `content_base64` and explicit `deploy=false`; not the script-name upload endpoint. Reuse the assembly and asset completion token, rehash exact module/source-map bytes, explicitly project fields and reject redirects or uncertain responses without retry. Read back the returned version ID, version number, absence of routable URLs, binding inventory, asset-routing metadata, annotations and original JS bytes via `include=modules`. Source maps can be normalized and are not compared on readback; actual served asset contents and runtime binding connectivity remain unqualified. The adapter is internal only; caller must independently obtain fresh release authority, recheck isolation and current head, hold the durable claim and reconcile uncertain effects. JSON/base64 expansion and Worker memory/CPU/subrequest budgets require real qualification before wiring. Tests use synthetic provider fixtures; no live upload, migration, endpoint, deployment, or permission change. References: https://developers.cloudflare.com/api/resources/workers/subresources/beta/subresources/workers/subresources/versions/methods/create/ ; https://developers.cloudflare.com/workers/static-assets/direct-upload/ .


## Coordinated first-version execution and D1 migration

The exact reviewed additive `migrations/studio-release/0001_first_version.sql` was applied to the existing COMMAND_CENTER_DB after verifying its name and immutable database ID. Independent provider readback: all preexisting tables retained, new ledger has nine columns, primary key and unique operation index, zero claims. No row, version or traffic activation was created. The internal execution composition binds assembly to one durable claim, checks freshness/current authority before claim and each mutation boundary, transfers assets, creates version without deployment, checks exact module/metadata, then rereads the complete isolated target inventory for exactly the returned version before marking success. Interrupted/ambiguous effects remain recoverable, not retryable. The internal authority callback is deliberately not exposed or implemented as a public route; real caller scope/current-head verification, provider semantics and runtime budgets must be qualified before enabling. Cloudflare documents 128 MiB memory and plan-dependent CPU/subrequests; 18.6 MB previous raw module+source map would expand to roughly 24.8 MB in base64 alone, excluding TAR, ZIP, copies and JSON. Do not equate fixture success with live capacity; measure real artifact and invocation before enabling. Source: https://developers.cloudflare.com/workers/platform/limits/ . No Studio production changes or additional resources.


## Read-only runtime probe

The protected existing Studio qualification workflow may request the fixed `/qualification/studio-staging/runtime-probe` receipt using its existing signed exact-main identity, with no request body. It exercises the real artifact verifier/decoder, shared module encoder and asset planner, then reads the immutable reserved Worker and its full isolation inventory using the broker's own Cloudflare API token, plus the empty ledger via its D1 binding. Final exact-main check and bounded fetch count. No upload session, version creation, traffic activation, external credential transfer, D1 write or deployment permission. Only bounded metrics and fixed phase failures are returned. This verifies the actual read-only workload and read authority when invoked successfully; CPU/peak isolate memory and complete upload/readback budgets remain unmeasured, write privileges unproven. No conclusion before a real run.


## Independent artifact measurement and encoding optimization

Downloaded Studio artifact 16014645057 for main 91c6cfe, run 47712852530/1. Wrapper SHA-256 `4e9523e15b22b1979fee9b08278fb7e01fa71e654842e7272d12559e075b90ce` matches GitHub metadata; ZIP CRC passed, manifest revision/run and inner archive digest matched. Exact archive 3,729,913 bytes, wrapper 3,730,842; JS 5,992,083 bytes, source map 12,842,048; ten assets 663,497 bytes. Module JSON projection 25,112,360 bytes. The previous encoder builds a raw binary string before btoa. Three isolated Node 22.16 subprocesses per strategy (actual module/map bytes, no execution of code, read/copy and stringify included): original median CPU 884.416 ms, peak RSS 214316 KiB; chunked 6144-byte fallback median CPU 826.196 ms, peak RSS 195432 KiB; Node Buffer native baseline median CPU 165.688 ms, peak RSS 136180 KiB. All nine projections identical SHA-256 `f394a35f95865f0196a4bf0c50f45f81212955f98a5620b0bcc023c16a2d5bc6`. RSS includes Node process overhead and is NOT Cloudflare isolate peak memory. Native Buffer is only a local proxy, not the actual standard native API or a Workers runtime measurement. Cloudflare changelog documents native Uint8Array base64 support (https://developers.cloudflare.com/workers/platform/changelog/); MDN https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Uint8Array/toBase64 . Use standard native methods when available; feature-detected bounded fallback retains exact output, no new nodejs_compat flag, dependency, scope or provider mutation. Tests exercise padding, chunk boundaries and sliced views. Keep baseline #276 deployed until Studio #138 campaign runs; do not merge this optimization ahead of that reference measurement without explicit review. Full runtime and upload capacity still unqualified.


## Runtime reference outcome and target diagnosis (2026-12-07)

Studio f5171b5 qualification run 47770434448 job 146465343507: exact build, fresh DB and combined qualification succeeded; actual read-only runtime probe failed with TARGET HTTP 503 after artifact decode and encoding completed. Independent read-only provider inventory matched the reserved Worker, no versions/previews/schedules/triggers/domains/routes, three zones. This does not prove the broker has equivalent credentials; the earlier generic error obscured the failing check. Classify only fixed target stage and bounded status category (denied, not found, rate limited, invalid response, transport, invariant), never raw provider bodies, URLs or tokens. No guard weakened and no permission changed. The actual broker observability is disabled; no request-level CPU or peak heap claim. #278 optimization merged after the reference observation; comparison remains pending. No live upload authorized.


## Scoped routes read correction (2026-12-07)

Studio 4f1e70c qualification run 47775382730 job 146481292631: combined release evidence succeeded; optimized runtime proceeded through decode, encoding and target API reads, then failed exactly TARGET / ROUTES / DENIED. This is a refusal of the current broker identity, not proof of any public route. The existing AppFactory credential convention separates the resource identity (CLOUDFLARE_PAGES_D1_TOKEN) from the user-scoped Builds identity (CLOUDFLARE_API_TOKEN). Reuse the already configured resource identity exclusively for fixed GET zone route inventory; preserve the observed-working identity for other reads and existing upload path. Require both at preflight, no automatic fallback or permission change. Tests prove token separation, fail closed for absent/denied route credentials, preserve full inventory and post-upload recheck. Actual route-read permission of the existing resource identity must be demonstrated by a fresh live probe; if denied, stop and request a reviewed minimal Workers Routes Read grant on the relevant account zones, not broad write/admin authority. No provider mutation or upload authorized by this patch.


## Successful runtime read qualification and reviewed execution inputs (2026-12-07)

AppFactory #280 merged 09563c1, exact active Cloudflare version af96b3a5-1a6a-4ec5-ba56-76ea5f73e592 at 100%. Studio main 4f1e70c: existing DB run 47775382816 attempt 2, job 146496627421 success; artifact 16042745418 sha256 8ef3cfcbc69f3202316342443f437cd02cd0f771c149fc167ac32dd6c48bb525. Existing qualification run 47775382730 attempt 2 job 146497097901 SUCCESS including runtime probe. Actual receipt archive 7781fd8e2e3944a07f9c4d886df71f012f4db6a97f1fe59587be97474290e906, wrapper 3730842, JS 5992083, map 12842048, JSON 25112360, assets 10 / 663497 bytes, 28 probe fetches, empty target, zero D1 claims. Existing resource identity resolves route denial without permission changes. No CPU/peak isolate memory or upload write permission claim.

Private input adapter joins original artifact bytes, raw source config, independently qualified resource identity, fixed marker, reviewed approval and fresh evidence under the existing scoped reader. Strict approval binds exact revision/archive/config/Worker, forbids activation and public ingress, rejects extra fields before claim. Equality to a declaration is not proof of reviewer identity; no approval manifest is provisioned or activated by this change, no public mutation endpoint. Trusted approval source, actual caller/current-resource checks, write scope and full execution budget remain to qualify. Do not serialize internal inputs or treat a read-only receipt as upload authority.


## Full assembly in the existing read-only qualification gate

#282 merged 42e9e29 after successful CI 47780631336. Extend the existing signed release-evidence qualification route with the full original-artifact assembly and bounded receipt projection, reusing the existing request-local scoped reader, resource identities, original bytes and fresh DB receipt. No new endpoint, OIDC audience, credential scope, workflow, provider mutation or approval. Existing Studio workflow remains compatible: successful combined evidence now requires successful exact assembly. It returns only hashes, byte counts and explicit false authorization flags in the additional firstVersionAssembly object. The workflow currently validates the original envelope and does not display this additional projection; a successful request is evidence that the assembly gate passed, not that an upload or real binding connection occurred. Read-only provider authority was demonstrated, but token policy metadata is unavailable through the current connector, so write permission remains unproven. GitHub protected branch/environment policy also cannot be verified with current access. An operator must establish separately reviewed approval for the exact revision/archive/config before enabling a mutation caller.


## Operator approval and bounded manual activation — 2026-12-08

Studio #165 merged at 6f740f124fe965953d29f15029b2356b04b812d9; full qualification 48011297816 succeeded, all five post-merge workflows green. Operator explicitly approved ONE isolated version only, no traffic, public ingress or production change. Immutable manifest binds archive e084ae44ad3d54edd29f343a1cee0316a2096483c1d08ae81d68a6eba5664391, qualified config 60f83e1aa6c444a7ca68d18bc3cdb40af5a279fbe6ff427a94b04e3e54d4135c, reserved Worker identity. New manual AppFactory workflow and dedicated OIDC audience use the already-reviewed coordinator/executor; no automatic dispatch, no caller body, no arbitrary target, no retries. Re-read isolated target immediately before version creation and current resources before claim/version and after version. This is not a new Studio revision or permission grant.

Activation remains fail-closed: STUDIO_FIRST_VERSION_UPLOAD_ENABLED absent by default. The operator must verify the EXISTING configured upload identity has Workers Scripts Write (or accepted equivalent for both asset session and version API) on this account/target, and verify execution request/CPU/memory budget. Connector cannot inspect token policy (GET user token details unavailable); do not grant broad token administration to inspect it. Do not set enable flag automatically. After green CI and exact broker deployment, verify empty target and ledger, renew Studio DB run 48011297770 for current exact main and requalify as necessary, then dispatch only the dedicated workflow on AppFactory main once. If source/manifest changed, stop for a new approval. Do not re-run a failed/uncertain upload. Inspect D1 and actual Worker; recover by separate reviewed procedure. Disable flag after operation. S2 ingress, actual traffic deployment, authentication origin, binding connectivity and production remain outside approval.


## Studio staging baseline advanced to migration 0021 — 2026-12-17

Studio #203 merged at `cb9251c6221d9aa482429bda5684ffb6a46822b4` to renew exact-main evidence for the isolated first version. The existing staging-only workflow [50013515349](https://github.com/Trigenys/trigenys-studio/actions/runs/50013515349), attempt 1, job `154168891151`, succeeded and published receipt artifact `studio-staging-db-50013515349-1`: 21 migrations, 37 tables, journal SHA-256 `bc74c49e94a182e3d9796d1df1c051b7bb0604a098dd1889a11812c018f00e76`, read-only repeatable read, `deploymentAuthorized: false`. The digest was recomputed independently from the git blobs at that revision (same method reproduces the former `38941c94…` digest at `b001473`). The build qualification of that revision was refused with `STUDIO_MIGRATION_SOURCE_CHANGED` because migrations 0019–0021 postdate the pinned baseline. Only the reviewed baseline/run/job and digest/count advance, as in #285; no new permissions, no deployment authorization, no upload.


## Renewed operator approval for the isolated first version — 2026-12-17

The 6f740f1 candidate was never uploaded. The operator renewed the approval on 2026-12-17 for ONE isolated version of `trigenys-studio-staging-api` (Worker ID `12cc1954c77c42a6abba85783de7922a`), no traffic, no public ingress, no production effect. Studio #203 merged at `cb9251c6221d9aa482429bda5684ffb6a46822b4`. After #317 advanced the migration baseline, DB run 50013515349 (attempt 2) and full qualification 50013515136 (attempt 3, job 155215685789) succeeded on that exact revision: archive `7a19c58765c873a027027546a670e29db7de4c4df2a025289f4576ae42e33090`, qualified config `60f83e1aa6c444a7ca68d18bc3cdb40af5a279fbe6ff427a94b04e3e54d4135c` (unchanged), module `ace4869399cbb40b8c9be977ba7b8fd8f3ced1ab8a9297601663602c63f9a850`, source map `f949c0e2ce7023c6f8fd537d3c4a10da7696e11dce18674c7e414c45b1e3cb13`, `emptyTargetVerified: true`, `ledgerClaims: 0`, `writePermissionVerified: false`, `deploymentAuthorized: false`. Only the pinned revision and archive digest change; executor, workflow logic, audience and refusals are unchanged. The upload identity is `CLOUDFLARE_API_TOKEN` (AppFactory Workers Builds, documented Workers Scripts Edit; effective policy not inspectable by the connector): the operator must confirm it before the flag is set. The Access broker's consumer-secret read against an empty Worker is not exercised by this path (the version is created first). All activation rules of the previous section still apply; Studio main must stay at `cb9251c` until the single run, and the DB receipt must be renewed within its 15-minute freshness window immediately before dispatch.

### Candidate re-pinned to 7745c82 — 2026-12-26

The cb9251c candidate above was never uploaded and is superseded: Studio main advanced before execution. Studio #206 merged at `7745c82a6dd51c7b12ca6f3ce09355bca633f837`. DB run 51983671562 (attempt 2) and full qualification 51983671627 (attempt 3, job 160821408226) succeeded on that exact revision, after #326 admitted the product logo directory: archive `e398d30e443b318430c99d58aaa762162944fb21e12a362b5ed7984ecf599b1e`, config `60f83e1aa6c444a7ca68d18bc3cdb40af5a279fbe6ff427a94b04e3e54d4135c` (unchanged), module and source map digests unchanged, 67 assets / 1,113,618 bytes, `emptyTargetVerified: true`, `ledgerClaims: 0`, `fullUploadCapacityVerified: false`, `writePermissionVerified: false`, `deploymentAuthorized: false`. Studio main must now stay at `7745c82` until the single run. The operator showed a user token holding Workers Scripts Edit, Workers Builds Configuration Edit and Hyperdrive Edit; that it is the value stored as `CLOUDFLARE_API_TOKEN` is not proven. All other rules above are unchanged.

## First-version upload reduced to what creating a version needs — 2026-12-27

Upload run 52014868134 was refused before any claim or provider write. Local reproduction counted 67 outgoing requests before the claim, against 49 for the qualification that passes. The upload now runs in one invocation and reads only what decides whether this version may be created.

Measured in one invocation capped at 50, with provider writes and D1 simulated: 35 outgoing requests with 16 asset buckets, 24 with 5, of which 13 before the claim. Authenticating the caller adds one. The real number of buckets is chosen by Cloudflare.

| Moment | What is checked |
| --- | --- |
| Before the claim | main equals the approved revision; build run, artifact digest, config digest and markers match the approval |
| Before the assets | the target Worker has no version (1 read) |
| Before the version | main SHA again; flag, expiry and approval |
| After the version | the target holds exactly this version (1 read) |

### Required before activation, no longer read by the upload

- Database: migration receipt, its age and the live ledger.
- Hyperdrive and R2: live settings and isolation.
- Target Worker: deployments, workers.dev and preview state, references, schedules, domains and zone routes.

An uploaded version serves no traffic, so these facts protect the activation, not the upload. The receipt keeps `liveBindingsVerified: false` and `deploymentAuthorized: false`.

`POST /qualification/studio-staging/release-evidence` still checks the database, Hyperdrive, R2 and the target inventories except zone routes, but it expects a target without any version. No activation path exists in this code. The change that adds one must run these checks against the uploaded version; `readStudioUploadedVersionTarget` and `assembleStudioFirstVersion` are kept for it. Until then this is a documented requirement, not an enforced gate.

Consequence: if a resource was changed or removed since its qualification, the upload does not detect it. If the target already had a public entry, the upload does not detect it either.

A GitHub run is validated from its list record, and only `push` and `workflow_dispatch` runs are candidates. A refusal returns `error` (unchanged codes) plus `step` and `reason`. An unrecognized cause is reported as `UNCLASSIFIED`, never as provider text.
