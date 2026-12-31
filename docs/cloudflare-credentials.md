# Cloudflare credential and permission inventory

Status: observed policy snapshot — 2026-12-09
Owner: AppFactory infrastructure maintainers
Scope: AppFactory-controlled Cloudflare provisioning and Workers Builds credentials. Not an account-wide token inventory.

Read this document before proposing a new credential, permission, resource adapter or build recipe. The existing credentials are reusable within their reviewed purpose; a provider grant is not authorization for an arbitrary operation.

## 1. Credential routing

| Credential / registration | Ownership | Intended route |
|---|---|---|
| AppFactory Resource Provisioner | Account-owned API token | Resource APIs: `CLOUDFLARE_PAGES_D1_TOKEN` (intended mapping; secret value/identity not inspected) |
| AppFactory R2 Provisioner | Account-owned API token | Dedicated R2 resource operations: `CLOUDFLARE_R2_TOKEN` (intended mapping; secret value/identity not inspected) |
| AppFactory Workers Builds | User-owned API token; registered in Workers Builds | Builds control plane: `CLOUDFLARE_API_TOKEN` (intended mapping; secret value/identity not inspected) |
| appfactory-api build token | Registered user-owned Workers Builds deployment token | Existing central deployment registration; reused by R2 and D1 build recipes |

The brownfield and service adapters route Builds API calls to the user-scoped `CLOUDFLARE_API_TOKEN`; other resource calls prefer `CLOUDFLARE_PAGES_D1_TOKEN`, falling back to the former. The R2 resource adapter prefers `CLOUDFLARE_R2_TOKEN`, then Pages/D1 and legacy credentials under its existing fallback rules. A Workers Builds registration is separate from the Worker runtime secret used for control-plane API calls. Do not equate the names or substitute credentials merely because a permission is present.

Code: [brownfield-worker.ts](../src/brownfield-worker.ts), [service-cloudflare.ts](../src/service-cloudflare.ts), [r2-provisioning.ts](../src/r2-provisioning.ts).

## 2. Observed permission policies

### AppFactory Resource Provisioner

Source: owner-provided Cloudflare Token Summary, 2026-12-09.
Scope: entire designated AppFactory account. No expiration; all IP addresses allowed.

- Workers Admin
- D1 Read
- D1 Write
- Pages Read
- Pages Write
- Access: Service Tokens Read
- Access: Service Tokens Write (added 2026-12-17 by the owner, existing permissions unchanged)

### AppFactory R2 Provisioner

Source: owner-provided Cloudflare Token Summary, 2026-12-09.
Scope: entire designated AppFactory account. No expiration; all IP addresses allowed.

- Workers R2 Storage Write

Also the parent of the one-hour, read-only, single-prefix credentials issued to [lab Workers](lab-secrets.md); no other token is used for that.

### AppFactory Workers Builds

Source: owner-provided Cloudflare Token Summary, 2026-12-09.
Scope: all accounts. No expiration; all IP addresses allowed.

- Workers Builds Configuration: Edit
- Hyperdrive: Edit
- Workers Scripts: Edit

D1 Write and R2 Storage Write are not present in the supplied policy for this token. Do not assume the control-plane token also authorizes migrations.

### appfactory-api build token

Source: owner-provided JSON policy export, 2026-12-09. Three allow policies, no conditions in the supplied export. Account policy applies to the designated AppFactory account; zone policy has wildcard zone scope; user policy targets the designated owner. Expiration and current underlying-token status were not included in the export.

26 group names were resolved from the Cloudflare permission-group catalog using read-only requests. The two user-level groups are mapped using published reference data because the user permission-group endpoint returned 403. These IDs are permission-group identifiers, not credentials. Raw account/user identifiers, token IDs, secret values and unredacted dashboard exports are deliberately excluded.

| Scope | Permission group | Group ID |
|---|---|---|
| Zone | Email Routing Rules Write | `79b3ec0d10ce4148a8f8bdc0cc5f97f2` |
| Zone | Workers Routes Write | `28f4b596e7d643029c524985477ae49a` |
| Zone | SSL and Certificates Write | `c03055bc037c4ea9afb9a9f104b7b721` |
| User | Memberships Read (published reference) | `3518d0f75557482e952c6762d3e64903` |
| User | User Details Read (published reference) | `8acbe5bb0d54464ab867149d7f7cf8ac` |
| Account | Workers Admin | `98d78cd2433d4c3687191bc0244ef948` |
| Account | Email Routing Account Rules Read | `4eeea447c0b34f34b33b2481f4187e7e` |
| Account | AI Search Write | `384a77ea7c2e47d898715dc6a064f3f4` |
| Account | Connectivity Directory Read | `8764961c1edb4274be129d630b0b2671` |
| Account | Connectivity Directory Bind | `95fa65ba51fd49c4a6ac4c8c78ebac93` |
| Account | Workers Containers Write | `bdbcd690c763475a985e8641dddc09f7` |
| Account | Secrets Store Write | `adc8fa2bc6124928a8b3314dc63a1235` |
| Account | Browser Run Write | `adddda876faa4a0590f1b23a038976e4` |
| Account | AI Gateway Run | `644535f4ed854494a59cb289d634b257` |
| Account | Pipelines Write | `e34111af393449539859485aa5ddd5bd` |
| Account | AI Gateway Write | `6c8a3737f07f46369c1ea1f22138daaf` |
| Account | AI Gateway Read | `4dc8917b4b40457d88d3035d5dadb054` |
| Account | Workers AI Write | `bacc64e0f6c34fc0883a1223f938a104` |
| Account | Queues Write | `366f57075ffc42689627bcf8242a1b6d` |
| Account | Vectorize Write | `64156ba5be47441096c83c7fc17c488b` |
| Account | Hyperdrive Write | `721b2f51fba74871bd361de65aeb7e03` |
| Account | Cloudchamber Write | `26ce6c7d18a346528e7b905d5e269866` |
| Account | **D1 Write** | `09b2857d1c31407795e75e3fed8617a1` |
| Account | Pages Write | `8d28297797f24fb8a0c332fe0866ec89` |
| Account | **Workers R2 Storage Write** | `bf7481a1826f439697cb59a20b22293e` |
| Account | Workers KV Storage Write | `f7f0eda5697f475c90846e879bab8666` |
| Account | **Workers Scripts Write** | `e086da7e2179491d91ee5f35b3ca210a` |
| Account | Account Settings Read | `c1fde68c7bcc44588cbb6ddbc16d6480` |

References for group resolution: [Cloudflare permission catalog](https://developers.cloudflare.com/api/), [Terraform Cloudflare provider permission-group reference](https://registry.terraform.io/providers/cloudflare/cloudflare/4.51.0/docs/data-sources/api_token_permission_groups) (Memberships Read), [published group mapping](https://gist.github.com/f3l1x/13d3e43933e6d770aabee95410f8ee1d) (User Details Read, secondary source). Cloudflare Write/Edit labels in these sources refer to the same relevant write capabilities; preserve the observed names.

## 3. Capability decisions

| Capability | Existing credential route | Evidence / qualification |
|---|---|---|
| Worker creation and bootstrap | Resource Provisioner | Workers Admin declared; existing bootstrap implementation |
| D1 creation/list | Resource Provisioner | D1 Read/Write declared; brownfield creation tested with fakes |
| D1 remote migrations | appfactory-api build token | D1 Write + Workers Scripts Write declared; fixed migration gate tested offline; first live D1 recipe not yet attested |
| R2 creation and delivery setup | R2 Provisioner | R2 Write declared; existing resource adapter |
| R2 and Worker deploy in Builds | appfactory-api build token | R2 Write + Workers Scripts Write declared; existing Storage build history observed successful |
| Combined R2 + D1 | appfactory-api build token | All three relevant write groups declared; offline fixture qualified, live combination not yet attested |
| Pages | Resource Provisioner | Pages Read/Write declared |
| Access service tokens (create/rotate/delete scoped service tokens) | Resource Provisioner (`CLOUDFLARE_PAGES_D1_TOKEN`), or the dedicated override `CLOUDFLARE_ACCESS_SERVICE_TOKEN` when configured | Access: Service Tokens Read/Write declared 2026-12-17; reused by the interservice Access broker, no second secret. Documented exception to least privilege: the credential also holds Workers/D1/Pages write, so the broker only ever calls the contract-fixed Access endpoints. Effective permissions are not yet attested live; first call is the qualification. Other projects reuse this through the broker contracts, not by calling Access directly. |
| Workers Builds configuration | AppFactory Workers Builds | Workers Builds Configuration Edit declared; existing registered control-plane token |
| Other groups in deployment token | See inventory | Grant observed only; no new recipe, operation authorization or operational qualification implied |

## 4. Operational evidence and boundaries

- Workers Builds readback found `AppFactory Workers Builds` and `appfactory-api build token` registered; no `AppFactory D1 Builds` or `AppFactory D1 R2 Builds` registration was observed. There is no need to create either for the current recipe.
- Read-only provider inspection showed the shared deployment token used in successful builds for AppFactory and Storage; both deployed Workers have D1 bindings. This proves prior deployment use, not execution of remote D1 migrations.
- The D1 recipe was implemented in [#296](https://github.com/Trigenys/appfactory/pull/296); existing token reuse was qualified in [#297](https://github.com/Trigenys/appfactory/pull/297) (425/425 core tests, 22/22 D1 tests). Production build for AppFactory main commit `5731563e69c154989512ca3f39c67246d903f9bf` succeeded.
- The current policy export resolves the D1 permission uncertainty: the shared token declares the required D1 and Worker write groups, plus R2 Write. No additional permission or credential is required by the observed policy. The first authorized consumer run still supplies live migration and binding evidence.
- The direct user-token-details read returned HTTP 403; we do not claim independent readback of its active underlying policy or inspect the secret value. A copied policy can become stale, and the registration name alone is not a cryptographic identity attestation.
- No production database was created, migrated or deleted for this inventory; no token, grant or secret changed.

## 5. Maintenance rule

1. Consult this inventory and the relevant capability registry entry before requesting any new permission or token. Reuse an existing appropriate credential rather than multiplying registrations.
2. On any credential creation, rotation, scope/grant change, failed permission check or new capability, update this file with the observed policy, source/date, intended runtime binding/registration, and qualification status in the same reviewed change.
3. Distinguish declared grants, observed registered identity, offline contract and live operation. Never mark a live capability qualified only because a policy lists a grant.
4. Refresh policy evidence via read-only provider metadata or owner-approved sanitized exports when needed; never require raw token values or widen token-management rights merely to inventory grants.
5. Keep exact source evidence and all values in their authorized systems. Never commit bearer values, raw account/user identifiers, underlying token IDs, or secret exports. Do not propagate this internal inventory into product blueprints or public repositories.
6. Existing broad grants and no-expiration/all-IP settings are recorded facts, not a recommendation to broaden access. Review least privilege and credential lifecycle separately without disrupting current provisioning.
