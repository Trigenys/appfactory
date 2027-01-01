# AppFactory engineering lessons

This file is the AppFactory-level RAIDER failure-memory log. Significant failures and near misses must produce a reusable prevention rule.

## 2026-12-29 — Asset upload refused: an intermediate success status treated as a failure

**Context:** the single approved Studio staging upload (run 52489569685) stopped at step `ASSETS` with `STUDIO_RELEASE_ASSETS_UNQUALIFIED`. No version was created, no traffic moved, and the D1 claim stayed in `recovery_required`.

**Root cause (very likely, not proven):** Cloudflare answers 202 without a token to every asset batch except the last one, which answers 201 with the completion token. The uploader required 200 for the intermediate batches. The test fixture repeated the same wrong assumption, so the tests were green. The refusal carried one generic reason, so the run itself cannot tell this case from a refused session or an unexpected batch count.

**Fix:** intermediate batches accept 200 or 202 and the last batch still requires 201 with its token. Each refusal now names the exchange that stopped (`SESSION_HTTP_403`, `BUCKET_1_OF_2_HTTP_500`, `BUCKETS_17`), with fixed names and numbers only, never provider content.

**Prevention rule:** a fixture that simulates a provider takes its statuses and bodies from the provider specification, not from the code under test. A one-shot remote operation names the exchange that failed before it is allowed to run.

**Generalized lesson:** a mock written from the implementation proves only that the code agrees with itself.

## 2026-12-26 — One-shot Studio version refused without a cause: request budget, again

**Context:** the single approved upload (run 52014868134) returned `STUDIO_FIRST_VERSION_UPLOAD_UNQUALIFIED` about 30 seconds after dispatch. No version, deployment or D1 claim was created. The read-only qualification of the same revision had just passed.

**Root cause:** reproduced with the real code and live GitHub reads: the upload needs 67 outgoing requests before its D1 claim, the qualification 49. With a budget of 50 per invocation the upload stops while reading the database receipt, and the qualification passes. The account plan was not read directly, so the budget itself is inferred from this match and from earlier "Too many subrequests" errors on this Worker. The operator also mapped every unknown error to one generic code, which hid the step.

**Fix:** the complete upload went from 142 requests without the duplicates, to 69 without the redundant checks, to 35 by keeping only the checks that decide whether a version may be created (measured with 16 asset buckets, 13 before the claim). It fits in one invocation, so an intermediate split across invocations was removed. Database, Hyperdrive, R2 and the full target inventory are now required before activation instead. main is compared by SHA at the start and right before the creation. Refusals now return `step` and an allowlisted `reason`.

**Prevention rule:** a green read-only qualification does not prove that the longer execution path fits. Count the requests of the complete path before asking for a one-shot approval. For each check, name the write it protects: if it protects a later step, move it there and document it as required. Do this before splitting work across invocations; splitting alone raised the total to 217. Facts pinned to a commit are read once; a moving reference is compared by SHA at the start and right before the write it protects. A one-shot operation must report the step that refused. Guard: `test/typescript-staging-recipe.test.mjs`.

**Generalized lesson:** measure the path that will really run, not its cheaper rehearsal; a masked error turns one failed attempt into an investigation.

## 2026-11-04 — Stronger control: one shared blueprint materializer

**What happened:** after the desktop fix, `src/service-provisioning.ts` and `src/webapp-provisioning.ts` still posted one blob per file, the same latent Worker subrequest risk. Four copies of the materializer had drifted (inline content, binary lists, whitespace handling).

**Root cause:** each provisioning path owned a copy-pasted materializer, so a fix applied to one copy never reached the others (third occurrence of the same root cause).

**Fix:** `src/blueprint-materializer.ts` is the only materializer. Callers inject source, prefix, preset, path mapping, text renderer and extra files; text files travel inline in one tree request, only binary assets get a blob, base64 whitespace (not the letter `s`) is stripped.

**Prevention rule:** never re-implement Git tree materialization in a provisioning module. Guard: `test/blueprint-materializer-batching.test.mjs` (`npm run test:blueprint-batching`, core CI gate) executes the module against a mocked GitHub API, counts write subrequests, and fails if any provisioning path posts `/git/blobs` or `/git/trees` itself. It supersedes `test/desktop-blueprint-batching.test.mjs`.

**Generalized lesson:** when the same incident recurs across copies, extract the shared capability and guard every caller, instead of patching copies one by one.

## 2026-11-04 — Desktop blueprint provisioning exceeded Worker subrequests (repeat)

**What happened:** provisioning `Trigenys/claude-accounts-manager` (desktop `tauri-react`) created the repository and its recovery marker, then failed twice with "Too many subrequests by single Worker invocation".

**Root cause:** the 2026-09-24 Android fix (inline tree `content`) was applied to the mobile materializer only. `src/desktop-provisioning.ts` still posted one blob per file. A latent bug also stripped the letter `s` instead of whitespace from binary base64 (the regex literal was `/\\s+/g`).

**Fix:** text files are sent inline in the single tree request; only binary assets (icons) get their own blob, with whitespace correctly stripped.

**Prevention rule:** a fix for one materializer must be checked against every sibling materializer (desktop, mobile, service, webapp). Guard: `test/desktop-blueprint-batching.test.mjs` in CI. A repeated failure requires a stronger control: extract a shared materializer in a follow-up.

## 2026-09-24 — Android blueprint provisioning exceeded Worker subrequests

**What happened:** the first OIDC-authenticated GhostCall request created the repository and recovery marker, then AppFactory failed while materializing the Android blueprint because one Worker invocation exceeded the Cloudflare subrequest limit.

**Root cause:** materialization made one GitHub request to read each source blob and a second GitHub request to create each target blob. The per-file write requests doubled network fan-out.

**Why existing controls helped:** brownfield safety left `Trigenys/ghostcall` with `.appfactory/mobile-provisioning.json` marked incomplete, so the next successful invocation can resume the managed repository instead of overwriting or abandoning it.

**Fix:** keep source-blob reads, but send rendered file contents directly in one GitHub `Create a tree` request using each tree entry's `content` field. GitHub creates the blobs as part of that tree operation.

**Prevention rule:** blueprint materializers must batch Git object writes whenever an API supports bulk tree/content operations. Do not spend one external subrequest per target file when a single tree request can create the same blobs.

## 2026-09-24 — Markdown backticks in shell summary triggered command substitution

**What happened:** the provisioning workflow attempted to execute the event name `push` as a shell command while writing the GitHub Actions summary.

**Root cause:** Markdown backticks were embedded inside a double-quoted shell string, where backticks retain command-substitution semantics.

**Fix:** use `printf` with a single-quoted format string.

**Prevention rule:** GitHub Actions shell steps that emit Markdown must not place Markdown backticks inside double-quoted shell strings.


## 2026-10-05 — A configured secret is not proof that a requested profile exists

**What happened:** the first Editorial OS staging reconciliation proved that AppFactory had a non-empty `HYPERDRIVE_DATABASE_PROFILES` secret, but Hyperdrive provisioning still failed because the requested staging profile was absent or malformed. The original error merged both cases.

**Fix:** profile lookup now distinguishes an absent profile key from a malformed configured profile and reports only sorted profile names. Credential fields are never returned.

**Prevention rule:** health checks for structured secret registries must separate “registry configured” from “requested entry valid”. Diagnostics may expose non-sensitive keys, never credential values.

## 2026-10-26 — A product README edit is incomplete without a reusable quality contract

**Category:** architecture · documentation · reuse-first · automation

**What happened:** an attractive, security-focused README was written directly for AgentShield AI, but its structure, evidence rules and capability maturity guarantees were not available to other AppFactory products. Future repositories would still require the same manual fixes.

**Root cause:** product narrative quality had no reusable interface. Local prose editing was mistaken for improvement of the delivery platform.

**Resolution (proposed):** introduce a declarative Product README contract owned by AppFactory: deterministic rendering, a non-destructive plan/apply boundary, brownfield audit, an opt-in secretless workflow with immutable version pinning, and tests. Reuse Trigenys Engineering OS's canonical `technical-documentation` skill for authorship rather than duplicating editorial guidance.

**Prevention rule:** when a product-specific improvement reveals a repeatable cross-product need, create an independently adoptable contract at the owning platform layer. A product-specific README remains consumer-owned and is never silently overwritten. Claims about shipped capabilities require evidence; external security standards are design references, not certifications.

**Release boundary:** this PR adds the capability for review; no consumer is automatically migrated until the workflow is merged, pinned and tested on the existing consumer.


## 2026-10-26 — A content-valid README may still be visually generic

**What happened:** AppFactory passed its product README content contract for AgentShield, Aegis and VeriChain, but only AgentShield had a centered title, memorable one-line proposition, product-specific badges and useful section navigation. The presentation gap was visible directly on the GitHub repository front page.

**Root cause:** the original reusable contract modeled content completeness and maturity but not hero presentation, so the author manually styled one consumer and the others retained a generic Markdown introduction.

**Resolution:** add an optional, declarative presentation specification owned by AppFactory; implement a single renderer, exact audit of the marked hero, anchor validation and bounded updates of marked content only. Apply to different products with different copy and badges. Retain authored body content.

**RAIDER prevention rule:** declare visual documentation contracts when README consistency is a product requirement; validate the **actual output structure**, not just headings or keyword counts. Extend existing consumers through a non-destructive, explicit migration and independently tested shared module. Never equate a visually polished README with production capability or standards certification.


## 2026-11-04 — A blueprint-only runtime pin bypassed the gate that validates it

**Category:** CI · change-scoped execution · supply chain · non-regression

**What happened:** PR #179 moved `blueprints/react-vite/.github/workflows/project-automation.yml` to the reviewed Project Automation runtime v1.4.0 (`0523510a8e42290df3bae5749d034b1637569af5`, serialized bootstrap). AppFactory's own workflow, the other four blueprints and `test/project-automation-blueprints.test.mjs` stayed on `b1deb7b1069739879d7a4acb9cd3521bca835049`. Main looked green, then the next core change (PR #181) failed `typecheck` on an unrelated, pre-existing divergence.

**Root cause:** `.appfactory/ci-impact.json` routed `blueprints/react-vite/**` only to the `webapp` gate, while the shared pin contract runs in the `core` gate. A shared contract file was classified by its folder, not by the tests that consume it. The blueprint list in the contract test was also hard-coded and did not include AppFactory's own workflow.

**Classification:** process / CI routing gap (change-scoped execution too narrow), revealed by a partial runtime upgrade.

**Resolution:** the upgrade was intentional (upstream 1.4.0 adds a serialized bootstrap job with a per-repository concurrency group before item sync; the reusable workflow inputs are unchanged and the broker allows the new ref). AppFactory, all blueprints and the test constant now pin v1.4.0, and the six workflows are byte-identical.

**Prevention (verifiable):** every `project-automation.yml` (root and each blueprint) is listed explicitly in the `core` gate; `test/ci-impact.test.mjs` discovers those files on disk and fails if one is not routed to `core` or only reaches it by fallback; the blueprint contract test discovers blueprints on disk and requires AppFactory's own workflow to be identical to them.

**Generalized lesson:** route a file to every gate whose tests read it, not only to the gate that matches its folder. A runtime pin is a cross-cutting contract: upgrade it everywhere in one change, or not at all.

## 2026-12-01 — Propagate promoted reusable workflow capabilities across all blueprints

The runner-aware Project Automation runtime was already present in the broker's deployed allowlist, but AppFactory templates still pinned the older runtime without `runs_on`. A consumer with hosted-runner restrictions could inherit the same blocker even though the shared capability existed. Correct the source: all product blueprints and the platform caller use immutable `0a855b140187fbfa1e22e5beb8f9b088e8bf413d`, matching `appfactory_ref`, and pass the opt-in `PROJECT_RUNS_ON` JSON variable (hosted fallback unchanged). Keep older broker identities compatible and never relax OIDC verification. The existing blueprint contract tests now require runner propagation as well as identical caller content and pins. Promotion must include source examples, generator templates, tests, documentation and a live canary; migrate existing products incrementally, not with bulk unreviewed rewrites. Read-only live allowlist verification succeeded; actual custom-runner execution remains to be validated. No broker deployment needed.

## 2026-12-01 — ZAP passive canary coverage
Run 46693027546 failed at the passive queue coverage check while Trivy succeeded. Manual accessUrl API traffic did not establish the expected coverage; exact internal cause unconfirmed. Correct the shared helper to exercise real proxied GET requests, verify exact history paths and actual fixture request count, retain queue drain and enabled-rule checks, and add aggregate diagnostics. No skipped check is a successful scan. Retest on synthetic isolated fixture before promotion.

## 2026-12-01 — ZAP history cardinality is not HTTP request cardinality
Second canary run 46693800290 observed 2 history entries for 1 expected request, pending=0 and 62 enabled rules. ZAP v2.17.1 HistoryReference defines TYPE_PROXIED=1 and TYPE_TEMPORARY=0; CoreAPI numberOfMessages counts history records without filtering those types. This is a supported hypothesis for the excess, not confirmed record types from the failed run. Validate exact approved successful proxied paths, permit only matching temporary rows, reject unknown types/extra proxied rows/duplicates, and report type counts if coverage fails. Fixture independently counts server requests. Keep queue drain and all release blocks. Retest before merging.

## ZAP third canary — separate internal records from HTTP evidence
Run 46698011435 confirmed historyTypes 0:1, 1:1, pending=0, enabled=62. The strict validator rejected a record before counting it, but prior logging did not identify the predicate. Temporary history records are not HTTP coverage evidence and need not contain a complete HTTP response. Validate only the actual proxied rows for exact approved path and successful HTTP response; keep unique IDs, reject unexpected types, require exact independent fixture request count and drained queue. Add reason codes for each rejection, without logging raw request/response content. The specific malformed field in the third run remains unconfirmed; require real canary success.

## 2026-10-26 — README migration triggered unrelated platform builds (#159)

A README migration in PR #158 included a change to the CI impact policy, a global invalidation surface; the desktop job therefore ran as designed. Consumer PRs Commerce Factory #78 and Payment Orchestrator #43 also ran unrelated builds during documentation migration (see issue #159). This is a capacity problem, not evidence that required checks should be removed.

Prevention: reuse the existing README contract without editing routing policy for each adoption; separate genuine runtime/CI changes and retain independent README QA. Verify actual provider job conclusions for a documentation-only canary before claiming reduced execution. Consumer policies, required checks and actual billing remain separate qualification gates.


## 2026-12-09 — Brownfield D1 build-token lookup type narrowing

The initial PR #296 typecheck failed with TS2345 at the new build-token resolver ([CI 48336641616](https://github.com/Trigenys/appfactory/actions/runs/48336641616)): an optional account id was passed to `encodeURIComponent` without a local configuration assertion. Reuse the existing `assertCloudflareConfig` at each provider adapter boundary so required configuration is established both in TypeScript and at runtime; do not bypass the type system or weaken the typecheck. The provider was not contacted. Correction and offline tests require exact-head requalification.


## 2026-12-09 — Reuse registered build tokens before requiring a new credential

After #296, a read-only account inspection found no dedicated D1 build token, while the existing central deployment token was registered and used for Workers with D1 bindings. Requiring a new name alone blocked the D1 recipe. Prefer the dedicated registration, then the exact existing centrally managed deployment registration already recognized by R2. Reject duplicates and unrelated credentials. Existing D1-bound deployments do not prove D1 migration permission; keep the migration gate and classified failure intact. Do not request token-management privileges or create a credential to bypass a name mismatch.


## 2026-12-09 — Credential inventory before provisioning changes

The D1 rollout initially required a dedicated registration that did not exist, despite an existing shared Workers Builds token with the required D1, R2 and Worker write grants. The policy was only established after the owner supplied token summaries and a JSON policy export. The read-only group catalog resolved the account permissions without exposing secret values. Prevention: consult and maintain [the credential inventory](cloudflare-credentials.md) before designing or extending provider recipes. Record declared grants separately from live qualification, and update it on credential changes. Do not request new credentials solely because the expected registration name is absent.


## 2026-12-10 — D1 provisioning error localization

Commerce's first infrastructure run created the deterministic D1 and bootstrap Worker before a generic HTTP 502. Owner-approved recovery in Commerce #4 restored the canonical identity and marker without deletion. The replay still returned a generic 502 before any build trigger. AppFactory #299 logged a diagnostic tag, but production observability was not configured and no matching event was retrievable. Report a fixed phase and validated numeric Cloudflare status directly to the authenticated caller for unclassified D1 failures. Do not return provider bodies, raw error paths or speculate that a missing grant caused an unrelated failure. Existing ownership and migration checks remain intact. Live root cause remains to be determined from the next replay.


## 2026-12-10 — Bounded D1 trigger command

Commerce replay 48473749529 returned provider HTTP 400 at build-trigger after successful ownership reconciliation. The original inline command exceeds 256 characters; the Workers build configuration API documents a 256-character deploy-command bound (https://developers.cloudflare.com/api/builds/workers/methods/edit/). The legacy trigger endpoint's error body was withheld, so length is a supported hypothesis rather than a confirmed provider reason. Reuse the non-secret build command variable, pin the exact recipe digest in a short trigger, reject missing/mismatched values before executing, retain exact revision/trigger evidence and migration-before-deploy semantics. Live confirmation remains required.

## 2026-12-10 — Worker-to-Worker fetch on workers.dev answered 404 (Cloudflare 1042, repeat)

**What happened:** Charts hit it first: its calls to Storage on `*.workers.dev` returned 404 until it added the flag (trigenys-charts #4). Later, Commerce #8 pointed production at Entitlement. Its calls to Entitlement, Notify and Charts returned 404 too: the `qa-` account was created with `trial_created: false` and no trial existed in Entitlement. Commerce #9 fixed it.

**Root cause:** a Worker that calls `fetch()` on another Worker of the same account through its `workers.dev` URL gets error 1042 (404) unless it has the `global_fetch_strictly_public` compatibility flag or a service binding. The entitlements blueprint, the base of generated services, set no compatibility flag. Each service rediscovered the error in production.

**Fix:** Charts (#4) and Commerce (#9) now set `global_fetch_strictly_public`. The entitlements blueprint sets it too, so new services get it at generation.

**Prevention rule:** every Worker blueprint `wrangler.jsonc` must set `global_fetch_strictly_public` (or the service must use a service binding). Guard: `test/project-automation-blueprints.test.mjs` (`npm run test:project-blueprints`, CI) fails if a blueprint Worker config lacks the flag. Existing services generated before this change must be checked by hand: Entitlement (`Trigenys/entitlement-service`) has no flag yet.

**Generalized lesson:** a platform behaviour that every service will meet belongs in the blueprint and its guard, not in each service's incident log.

## 2026-12-26 — Studio qualification blocked by a new static directory

**Context:** Studio qualification run [51983671627](https://github.com/Trigenys/trigenys-studio/actions/runs/51983671627) (attempts 1 and 2) failed on revision `7745c82` with `STUDIO_QUALIFICATION_BUILD_UNAVAILABLE` (HTTP 503), although the offline build and staging database evidence were both green.

**Root cause:** Studio now ships `apps/web/dist/brand-logos/`. The archive reader and the asset planner each hold a fixed allowlist that did not include it. The deterministic refusal `STUDIO_RELEASE_PACKAGE_INVALID` is not a published phase code, so it surfaced as an "unavailable" 503 and looked transient.

**Fix:** both allowlists admit `brand-logos/` with flat `svg`, `png` and `webp` files only. The directory is optional, so archives without it stay valid.

**Prevention rule:** the two allowlists change together. Guard: `test/typescript-staging-recipe.test.mjs` runs the same logo archive through both, and refuses scripts, HTML, nested, hidden and traversal paths.

**Generalized lesson:** a repeated `*_UNAVAILABLE` on the same revision is a deterministic refusal until proven otherwise; replay the real artifact locally instead of rerunning. The masked code itself is unchanged here.

## 2026-12-30 — Alerting candidates that passed their tests but could not alert

**What happened:** offline qualification of SEC-04A, before any activation, found alerts that would never arrive. The 85 % buffer alert was computed on the configured size, but Vector blocks the source at 75 % of it. A fixed 60-second retry lost a login alert after about five minutes of Notify outage, in a DLQ nobody watched. The heartbeat accepted a 200 from Healthchecks for a deleted check, and `redirect: "error"` threw before any request on older Workers compatibility dates.

**Root cause:** unit tests used mocks that agreed with the code's assumptions (configured capacity, status 200 = success, short outage) instead of the real program's limits.

**Resolution:** usable capacity as denominator, long capped backoff, strict `OK` body, independent queue watch, recovery messages.

**Prevention:** tests now cover each case (`diagnostics/test_diagnostics.py`, `*-observer.test.mjs`, `queue-watch.test.mjs`). Before activating any alert, make the real condition happen (buffer actually full, receiver down longer than all retries, check deleted) and require the message to arrive.

### Follow-up on disposable cloud queues, same day

**What happened:** the deployed login observer got 404 from a Worker of the same account on `workers.dev` (error 1042, third occurrence), and the queue watch could not get a cron trigger because the account already used the five of the free plan.

**Root cause:** the candidate shipped code without a Worker configuration, so the existing blueprint guard did not cover it. Account limits were not checked.

**Resolution:** with the flag, the waiting alerts were delivered on their third attempt, none lost. The watch now runs inside the presence Worker, after the presence messages are settled, so it needs no cron trigger.

**Prevention:** `login-observer.wrangler.example.json` carries the flag and `login-observer.test.mjs` fails without it. Any candidate Worker ships with a guarded example configuration and is tried once against the real platform.

### Queue operations counted before activation, same day

**What happened:** two consumers each had their own queue for the same stored objects. At the observed rate this would have exceeded the free daily queue operations, after which the provider refuses operations until midnight UTC and alerts stop.

**Root cause:** operations are billed per message, not per batch, and the design was not costed with the real object rate.

**Resolution:** one object queue, read and verified once, with two independent actions. A refused presence ping is no longer retried, because an outage of the monitor alone could have used up the same allowance.

**Prevention:** `presence-worker.test.mjs` requires a single object consumer, a single read per object and isolation in both directions. For any metered alert path, compute the daily operations in the normal case and during an outage before activation, and check what the provider does beyond the limit.

**Found by replaying a burst on the real queues:** the watch, now running right after the alerts are queued, raised a false failure. The provider already counted the messages but did not know their age yet, and the code read "unknown" as "too old". Unknown now sends nothing and the watch runs again on the next batch; `queue-watch.test.mjs` covers it. General rule: an unknown measurement is a third state, never success nor failure.

### Queue messages for objects nobody acts on, 2026-12-31

**What happened:** every stored object cost at least three queue operations, even when it only held refused logins. The daily allowance therefore depended on how hard the server was attacked.

**Root cause:** the storage event rule can filter on a name, not on content.

**Resolution:** the ingestion Worker, which has already parsed the batch, queues only the objects an observer acts on. The evidence is retained first and a queue failure never changes the reply.

**Prevention:** `worker.test.mjs` compares the sorted types with the types the observers really act on, so a new alert type cannot be forgotten. General rule: an attacker must not control the volume of a metered alert path.

### Ownership state written before the helper that reads it, 2026-12-31

**What happened:** in the new in-place upgrade of the owned audit rules, a test that interrupts each write showed an installation that neither the upgrade nor the revert could finish.

**Root cause:** the new state was written first, so the still installed previous helper no longer recognized it.

**Resolution:** the helper that verifies the state is replaced before the state. Found by the test, never on a host.

**Prevention:** `test_auditd_owned_rules.py` interrupts the upgrade at each write and requires both completion and revert. For any owned upgrade, install the reader before the data it checks.

### A backup job that reported success on a partial backup, 2026-12-31

**What happened:** review of the host backup job, before any installation, found three silent gaps: only the container's default database was dumped, a symbolic link listed as a source was stored as a link, and a duplicate database label overwrote the first dump.

**Root cause:** the restore drill only compared what had been configured, with one database and plain directories.

**Resolution and prevention:** every database of a container is dumped, the two other cases are refused; the drill and the playbook check cover them. General rule: a backup test must include something the configuration did not name.

## 2026-12-31 — Falco host lab: a ceiling copied from the container bench killed the native sensor

**What happened:** the native unit was given the 512 MiB limit of the container syscall bench. On the hosted VM the OOM killer stopped it while the probe was loading, although it uses about 50 MiB afterwards (peak 550 MiB). The activation check caught it; nothing was installed on a server.

**Root cause:** the bench loads a few synthetic rules without the packaged plugin and configuration, so its limit said nothing about the packaged service. The start-up peak itself is not explained.

**Resolution:** 1 GiB ceiling; the host lab prints the cgroup peak and breakdown, and runs the real unit with the real limits.

**Prevention:** `lab/falco-host/run-falco-host.sh` asserts the limits, `NRestarts=0` and an active sensor after load. General rule: a resource ceiling is measured on the unit that will run, including its start, not on a smaller rehearsal.

**Near miss in the same work:** `! command` does not trip `set -e`, so negative assertions written that way would have passed silently. The lab uses an explicit `refute` helper.

## 2026-12-31 — Excluding the CI workspace also excluded the runner installation

**What happened:** neither the auditd rules nor the Falco rules watched the installation of a self-hosted runner (listener, service script, environment files, registration). A job could rewrite them and persist, or reach another runner sharing the account. Found in review, before any installation.

**Root cause:** exclusions were expressed as "where the CI account may write", with no list of what the CI account must never change.

**Prevention:** runners are declared (`falco_ci_runners`, `install` refuses an empty list); `lab/falco-host/runners.py` checks detections and the silence of normal jobs and of the real self-update script on the real runner package. General rule: for any broad exclusion, name the protected files inside it and test them.

### Alert forwarded without a durable outbox, 2026-12-31

**What happened:** the first version of the direct host alerts called Notify once and grouped by a 15-minute key, so an alert raised during a Notify outage, or after a refused one in the same interval, was never delivered. Found in review, never activated.

**Root cause:** a sent request was treated as a delivered alert.

**Prevention:** `host-alerts.test.mjs` requires delivery after each kind of outage and a restart. Any path to Notify that must not lose alerts uses `notify-receipts.mjs` and keeps the alert until `sent`.

## 2027-01-01 — A detection rule alerted on the host's own scheduled check

**What happened:** the rule on secret files raised one alert at every run of a service script that reads its own root-only configuration. The lab had every planned attack and the normal CI jobs, but none of the services already scheduled on a host.

**Root cause:** the silent cases were derived from the rule, not from an inventory of what runs on the host (timers, services, the files they read).

**Prevention:** `falco_expected_secret_readers` declares the exact file and script; `lab/falco-host/exercise.py` checks that the declared script is ignored and that another script, the same script outside systemd and another program still alert. General rule: before enabling a detection, list the active timers and services of the host and replay each of them in the lab.

### Host rollout stopped three times before it completed, same day

**What happened:** one step tested the wrong endpoint, one stopped on a 12-second SSH timeout over a slow link, and one waited for a confirmation that an operator-side watcher could never send. The automatic rollback or the stop before any change held each time.

**Root cause:** the scripts on the operator side were not part of the rehearsal, only the playbooks were. Waits had no limit.

**Prevention:** rehearse the exact script that will run, including its watcher, a cut in the middle and the resume; bound every wait; give SSH a long timeout and retries; the script that changes the host checks its own preconditions instead of relying on another terminal.

## 2026-12-31: the newest default is not what the target host can read

**What happened:** the first broker tests refused every host. The `age-encryption` package generates a post-quantum identity by default, and the `age` shipped by Ubuntu 24.04 cannot read it.

**Resolution and prevention:** the catalog accepts classic X25519 recipients only, `host-secrets.test.mjs` refuses a post-quantum one, and the `host-secrets-agent` CI job decrypts with the distribution's own `age`. General rule: for a format crossing two implementations, test with the consumer's real version, not only the producer's library.
