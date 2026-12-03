# Access preparation coordinator — issue #211

Uses the existing native AppFactory D1 binding `COMMAND_CENTER_DB`, with a separate private table `appfactory_interservice_preparation`. No new database, Worker, generic SQL endpoint or Access policy. The migration is explicit and additive; apply and verify it through the existing infrastructure release process before connecting an authorized endpoint. This change does not execute the migration.

A unique contract claim is inserted before any provider mutation. The prepared receipt stores only a provider UUID, state and timestamps, not a client ID, secret, provider payload or request body. Replaying a prepared receipt cannot create another token. A concurrent or interrupted preparation is blocked, including if the provider succeeded but the response was lost. The claim never expires automatically: a time-based lease alone cannot fence a delayed external Cloudflare API request.

A recovery record or stale running claim must be investigated using provider state and consumer binding metadata, then resolved by a separately approved recovery procedure. No automatic token rotation, deletion, or manual unlock is supplied here. A prepared receipt is historical evidence of preparation, not proof of current credential possession or authorization.

Before exposing a route: resolve an enabled server-owned contract, enforce exact OIDC repo/ref/workflow/event, qualify an isolated Studio staging consumer and target vertical, verify the target's deny rules, use atomic conditional pair storage under the claim, and separately qualify policy grant and live read-only proof. The Radar contract remains planned. SQLite tests exercise the actual uniqueness/transition constraints; real D1 migration and runtime qualification remain release gates.
