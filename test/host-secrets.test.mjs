import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { auth, broker, database, host, HOST_SECRETS_CATALOG, signedRequest, workers } from "./host-secrets/harness.mjs";
import { generateIdentity, identityToRecipient } from "age-encryption";

const postQuantum = await identityToRecipient(await generateIdentity());

const logs = [];
for (const level of ["log", "warn", "error", "info", "debug"]) console[level] = (...args) => logs.push(args.join(" "));

const alpha = await host("alpha"), beta = await host("beta"), outsider = await host("outsider");

const catalog = () => ({
  hosts: [alpha.definition, beta.definition, outsider.definition],
  secrets: [
    { id: "notify-token", source: { kind: "random" }, hosts: ["alpha"], service: "health.service",
      workers: [{ worker: "client", bindings: ["PRESENTED_TOKEN"] }, { worker: "verifier", bindings: ["TOKEN_A", "TOKEN_B"] }] },
    { id: "restic-password", source: { kind: "random" }, hosts: ["alpha", "beta"], service: "backup.service",
      workers: [], minimumHosts: 2 }
  ]
});

function lab(definition = catalog(), extra = {}) {
  const db = database(), cloud = workers(), replies = [];
  const state = { now: 1_800_000_000_000, ts: 1_800_000_000_000, db, cloud, replies, catalog: definition };
  const env = { HOST_SECRETS_ENABLED: "true", COMMAND_CENTER_DB: db.d1, ...extra };
  const deps = { ...cloud, now: () => state.now, authenticateOperator: async () => ({ actor: "operator" }),
    fetch: async () => { throw Error("no network expected"); } };
  state.deps = deps;
  state.send = async (request, environment = env) => {
    const response = await broker.handleHostSecrets(request, environment, state.catalog, deps);
    const text = await response.text();
    replies.push(text);
    return { status: response.status, body: JSON.parse(text) };
  };
  state.operate = async (operation, args) => (await state.send(new Request("https://api.test/infrastructure/host-secrets/operate",
    { method: "POST", body: JSON.stringify({ operation, ...args }) }))).body;
  state.call = (who, action, body, options) => state.send(signedRequest(who, action,
    { host: who.definition.id, ts: ++state.ts, ...body }, options));
  state.pull = async (who, installed = {}) => (await state.call(who, "pull", { installed })).body.secrets;
  state.secret = async (who, id) => (await state.pull(who)).find((entry) => entry.id === id);
  state.ack = async (who, id) => {
    const entry = await state.secret(who, id);
    return state.call(who, "ack", { secret: id, version: entry.version, fingerprint: entry.fingerprint });
  };
  return state;
}

const slots = (l) => [l.cloud.secrets.get("verifier/TOKEN_A"), l.cloud.secrets.get("verifier/TOKEN_B")];
const results = (reply) => Object.fromEntries(reply.results.map((r) => [r.secret, r.result]));

/** Nothing that left the broker or was persisted by it may contain a value it ever produced. */
function assertNoValueLeaked(l, ...values) {
  const everything = l.replies.join("\n") + l.db.dump() + logs.join("\n");
  for (const value of [...l.cloud.everWritten, ...values]) assert.ok(!everything.includes(value), "a secret value leaked");
}

test("ships disabled and with an empty, valid catalog", async () => {
  assert.deepEqual(HOST_SECRETS_CATALOG, { hosts: [], secrets: [] });
  broker.validateCatalog(HOST_SECRETS_CATALOG);
  const l = lab();
  for (const environment of [{}, { HOST_SECRETS_ENABLED: "true" }, { COMMAND_CENTER_DB: l.db.d1 }]) {
    for (const action of ["operate", "pull", "ack"]) {
      const reply = await l.send(new Request("https://api.test/infrastructure/host-secrets/" + action, { method: "POST", body: "{}" }), environment);
      assert.deepEqual([reply.status, reply.body.error], [503, "HOST_SECRETS_DISABLED"]);
    }
  }
  assert.ok(!fs.readFileSync("wrangler.jsonc", "utf8").includes("HOST_SECRETS_ENABLED"));
});

test("only the manual workflow on main, on a GitHub-hosted runner, may operate", () => {
  const ref = "refs/heads/main";
  const good = { repository: "Trigenys/appfactory", event_name: "workflow_dispatch", runner_environment: "github-hosted",
    workflow_ref: "Trigenys/appfactory/.github/workflows/host-secrets.yml@" + ref };
  auth.authorizeHostSecretsClaims(good, ref);
  for (const bad of [
    { ...good, repository: "Trigenys/other" }, { ...good, event_name: "pull_request" },
    { ...good, runner_environment: "self-hosted" }, { ...good, runner_environment: undefined },
    { ...good, workflow_ref: "Trigenys/appfactory/.github/workflows/lab-secrets.yml@" + ref },
    { ...good, workflow_ref: "Trigenys/appfactory/.github/workflows/host-secrets.yml@refs/heads/feature" }
  ]) assert.throws(() => auth.authorizeHostSecretsClaims(bad, ref), { code: "HOST_SECRETS_CALLER_FORBIDDEN" });
});

test("an operator request without a valid identity changes nothing", async () => {
  const l = lab();
  l.deps.authenticateOperator = async () => { throw new auth.AuthenticationError(401, "OIDC_REQUIRED", "no"); };
  assert.deepEqual(await l.operate("reconcile"), { error: "OIDC_REQUIRED" });
  assert.equal(l.cloud.secrets.size, 0);
});

test("issues once, seals to the allowed hosts only, and a converged run writes nothing", async () => {
  const l = lab();
  assert.deepEqual(results(await l.operate("reconcile")), { "notify-token": "ISSUED", "restic-password": "ISSUED" });
  const [current] = slots(l);
  assert.match(current, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(l.cloud.secrets.get("client/PRESENTED_TOKEN"), current);

  const token = await l.secret(alpha, "notify-token");
  assert.equal(await alpha.open(token.sealed), current);
  assert.equal(token.service, "health.service");
  await assert.rejects(beta.open(token.sealed));
  assert.deepEqual((await l.pull(beta)).map((s) => s.id), ["restic-password"]);
  assert.deepEqual(await l.pull(outsider), []);
  const shared = (await l.secret(alpha, "restic-password")).sealed;
  const password = await alpha.open(shared);
  assert.equal(await beta.open(shared), password);

  const writes = l.cloud.everWritten.length;
  assert.deepEqual(results(await l.operate("reconcile")), { "notify-token": "UNCHANGED", "restic-password": "UNCHANGED" });
  assert.equal(l.cloud.everWritten.length, writes);
  assertNoValueLeaked(l, password);
});

test("refuses unknown hosts, forged signatures and secrets outside the allow list", async () => {
  const l = lab(); await l.operate("reconcile");
  const stranger = await host("alpha");
  for (const request of [
    signedRequest(stranger, "pull", { host: "alpha", ts: l.now }),
    signedRequest(beta, "pull", { host: "alpha", ts: l.now }),
    signedRequest(alpha, "pull", { host: "nobody", ts: l.now }),
    signedRequest(alpha, "pull", { host: "alpha", ts: l.now }, { signedPath: "/infrastructure/host-secrets/ack" }),
    new Request("https://api.test/infrastructure/host-secrets/pull", { method: "POST", body: JSON.stringify({ host: "alpha", ts: l.now }) })
  ]) {
    const reply = await l.send(request);
    assert.deepEqual([reply.status, reply.body], [401, { error: "HOST_AUTHENTICATION_FAILED" }]);
  }
  for (const reply of [
    await l.call(beta, "ack", { secret: "notify-token", version: 1, fingerprint: "x" }),
    await l.call(beta, "pull", { history: { secret: "notify-token", version: 1 } }),
    await l.call(outsider, "pull", { history: { secret: "restic-password", version: 1 } })
  ]) assert.deepEqual([reply.status, reply.body], [403, { error: "SECRET_NOT_ALLOWED" }]);
  assert.equal((await l.operate("status")).events.filter((e) => e.action === "denied").length, 3);
  assert.deepEqual((await l.call(alpha, "ack", { secret: "notify-token", version: 1, fingerprint: "0000000000000000" })).body,
    { error: "ACKNOWLEDGEMENT_MISMATCH" });
});

test("refuses replayed and stale requests", async () => {
  const l = lab(); await l.operate("reconcile");
  const body = { host: "alpha", ts: l.now + 10 };
  assert.equal((await l.send(signedRequest(alpha, "pull", body))).status, 200);
  assert.equal((await l.send(signedRequest(alpha, "pull", body))).body.error, "HOST_REQUEST_REPLAYED");
  assert.equal((await l.send(signedRequest(alpha, "pull", { ...body, ts: l.now }))).body.error, "HOST_REQUEST_REPLAYED");
  for (const ts of [l.now - 600_000, l.now + 600_000, "now"]) {
    assert.equal((await l.send(signedRequest(alpha, "pull", { ...body, ts }))).body.error, "HOST_REQUEST_EXPIRED");
  }
});

test("rotation keeps the previous verifier slot until the host confirms the new value", async () => {
  const l = lab(); await l.operate("reconcile"); await l.ack(alpha, "notify-token");
  const [first] = slots(l);
  assert.equal((await l.operate("rotate", { secret: "notify-token" })).version, 2);
  const [a, second] = slots(l);
  assert.equal(a, first);
  assert.notEqual(second, first);
  assert.equal(l.cloud.secrets.get("client/PRESENTED_TOKEN"), second);
  assert.equal((await l.operate("rotate", { secret: "notify-token" })).error, "ROTATION_IN_PROGRESS");

  assert.equal((await l.ack(alpha, "notify-token")).status, 200);
  assert.deepEqual(slots(l), [undefined, second]);
  assert.equal((await l.operate("rotate", { secret: "notify-token" })).version, 3);
  assert.equal(slots(l)[1], second);
  assert.equal(await alpha.open((await l.secret(alpha, "notify-token")).sealed), slots(l)[0]);
  assertNoValueLeaked(l);
});

test("revoking a secret cuts it off at once and only an explicit rotation restores it", async () => {
  const l = lab(); await l.operate("reconcile");
  await l.operate("revoke-secret", { secret: "notify-token" });
  assert.deepEqual([...l.cloud.secrets.keys()], []);
  assert.deepEqual((await l.pull(alpha)).map((s) => s.id), ["restic-password"]);
  assert.equal((await l.call(alpha, "pull", { history: { secret: "notify-token", version: 1 } })).status, 403);
  assert.equal(results(await l.operate("reconcile"))["notify-token"], "REVOKED");
  assert.equal(slots(l)[0], undefined);
  assert.equal((await l.operate("rotate", { secret: "notify-token" })).version, 2);
  assert.ok((await l.secret(alpha, "notify-token")).sealed);
  assert.equal((await l.call(alpha, "pull", { history: { secret: "notify-token", version: 1 } })).body.error, "VERSION_UNAVAILABLE");
});

test("a revoked host is refused and its values are replaced for the others", async () => {
  const definition = catalog();
  delete definition.secrets[1].minimumHosts;
  const l = lab(definition); await l.operate("reconcile");
  const before = await l.secret(beta, "restic-password");
  assert.deepEqual((await l.operate("revoke-host", { host: "alpha" })).reconcileRequired, ["notify-token", "restic-password"]);
  assert.equal(slots(l)[0], undefined);
  assert.equal((await l.call(alpha, "pull", {})).body.error, "HOST_REVOKED");
  // Still listed while waiting for the new value, so the remaining host keeps what it has installed.
  assert.equal((await l.secret(beta, "restic-password")).version, 0);
  assert.deepEqual(results(await l.operate("reconcile")), { "notify-token": "NO_LIVE_HOST", "restic-password": "ISSUED" });
  const after = await l.secret(beta, "restic-password");
  await assert.rejects(alpha.open(after.sealed));
  assert.notEqual(await beta.open(after.sealed), await beta.open(before.sealed));
  // The previous version stays recoverable by a remaining recipient.
  const old = (await l.call(beta, "pull", { history: { secret: "restic-password", version: 1 } })).body;
  assert.equal(await beta.open(old.sealed), await beta.open(before.sealed));
  // The same machine re-enrolled with new keys is a new identity.
  const reinstalled = await host("alpha");
  l.catalog.hosts[0] = reinstalled.definition;
  assert.equal(results(await l.operate("reconcile"))["notify-token"], "ISSUED");
  assert.equal(await reinstalled.open((await l.secret(reinstalled, "notify-token")).sealed), l.cloud.secrets.get("client/PRESENTED_TOKEN"));
});

test("a value that must survive a lost host needs its two recipients", async () => {
  const l = lab(); await l.operate("revoke-host", { host: "beta" });
  assert.equal(results(await l.operate("reconcile"))["restic-password"], "NOT_ENOUGH_HOSTS");
});

test("a secret consumed by Workers only rotates with a grace period", async () => {
  const l = lab({ hosts: [], secrets: [{ id: "evidence-token", source: { kind: "random" }, hosts: [],
    workers: [{ worker: "verifier", bindings: ["TOKEN_A", "TOKEN_B"] }, { worker: "client", bindings: ["PRESENTED_TOKEN"] }] }] });
  await l.operate("reconcile");
  const [first] = slots(l);
  await l.operate("rotate", { secret: "evidence-token" });
  await l.operate("reconcile");
  assert.equal(slots(l)[0], first);
  l.now += 16 * 60_000;
  await l.operate("reconcile");
  assert.deepEqual(slots(l), [undefined, l.cloud.secrets.get("client/PRESENTED_TOKEN")]);
  l.cloud.secrets.delete("client/PRESENTED_TOKEN");
  assert.equal(results(await l.operate("reconcile"))["evidence-token"], "ISSUED");
});

test("a provider failure exposes only a code and can be retried immediately", async () => {
  const l = lab(); const put = l.deps.putSecret; let value;
  l.deps.putSecret = async (_env, worker, name, secret) => {
    if (worker === "client") { value = secret; throw Error("provider echoed " + secret); }
    return put(_env, worker, name, secret);
  };
  assert.equal(results(await l.operate("reconcile"))["notify-token"], "HOST_SECRET_PROVIDER_FAILED");
  const rotate = await l.operate("rotate", { secret: "notify-token" });
  assert.deepEqual(rotate, { error: "HOST_SECRETS_FAILED" });
  assert.equal((await l.secret(alpha, "notify-token")).sealed, null);
  l.deps.putSecret = put;
  assert.equal(results(await l.operate("reconcile"))["notify-token"], "ISSUED");
  assertNoValueLeaked(l, value);
});

test("a rotation interrupted after a Worker received the new value is finished by reconcile", async () => {
  const l = lab();
  await l.operate("reconcile");
  await l.ack(alpha, "notify-token");
  const put = l.deps.putSecret;
  l.deps.putSecret = async (env, worker, name, value) => {
    await put(env, worker, name, value);
    if (worker === "client") throw Error("reply lost");
  };
  assert.deepEqual(await l.operate("rotate", { secret: "notify-token" }), { error: "HOST_SECRETS_FAILED" });
  l.deps.putSecret = put;
  assert.equal(results(await l.operate("reconcile"))["notify-token"], "ISSUED");
  const value = await alpha.open((await l.secret(alpha, "notify-token")).sealed);
  assert.equal(l.cloud.secrets.get("client/PRESENTED_TOKEN"), value);
  assert.ok(slots(l).includes(value));
  assert.equal(results(await l.operate("reconcile"))["notify-token"], "UNCHANGED");
  assertNoValueLeaked(l, value);
});

test("a concurrent issue is refused while the first one holds its claim", async () => {
  const l = lab(); const put = l.deps.putSecret; let nested;
  l.deps.putSecret = async (...args) => {
    nested ??= await l.operate("rotate", { secret: "notify-token" });
    return put(...args);
  };
  assert.equal(results(await l.operate("reconcile"))["notify-token"], "ISSUED");
  assert.equal(nested.error, "ISSUE_IN_PROGRESS");
});

test("destination credentials are derived from the R2 parent token and renewed on pull", async () => {
  const definition = catalog();
  definition.secrets = [{ id: "backup-destination", hosts: ["alpha"], service: "backup.service", workers: [],
    source: { kind: "r2-temporary", bucket: "b", prefix: "p/", ttlSeconds: 86_400, permission: "object-read-write" } }];
  const l = lab(definition, { CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_R2_TOKEN: "parent-token" });
  let serial = 0; const bodies = [];
  l.deps.fetch = async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer parent-token");
    if (url.endsWith("/tokens/verify")) return Response.json({ success: true, result: { id: "parent", status: "active" } });
    bodies.push(JSON.parse(init.body)); serial++;
    return Response.json({ success: true, result: { accessKeyId: "key" + serial,
      secretAccessKey: "temporary-secret-" + serial, sessionToken: "temporary-session-" + serial } });
  };
  await l.operate("reconcile");
  const first = await l.secret(alpha, "backup-destination");
  assert.equal(await alpha.open(first.sealed),
    "AWS_ACCESS_KEY_ID=key1\nAWS_SECRET_ACCESS_KEY=temporary-secret-1\nAWS_SESSION_TOKEN=temporary-session-1\n");
  assert.deepEqual(bodies[0], { bucket: "b", prefixes: ["p/"], permission: "object-read-write", parentAccessKeyId: "parent", ttlSeconds: 86_400 });
  assert.equal((await l.secret(alpha, "backup-destination")).version, 1);
  l.now += 13 * 3_600_000; l.ts = l.now;
  assert.equal((await l.secret(alpha, "backup-destination")).version, 2);
  assertNoValueLeaked(l, "temporary-secret", "temporary-session");
});

test("an inconsistent catalog fails closed", async () => {
  for (const break_ of [
    (c) => { c.secrets[1].id = "notify-token"; },
    (c) => { c.secrets[0].hosts = ["ghost"]; },
    (c) => { c.secrets[0].service = "health.service; rm"; },
    (c) => { c.secrets[1].workers = [{ worker: "client", bindings: ["PRESENTED_TOKEN"] }]; },
    (c) => { c.secrets[1].minimumHosts = 3; },
    (c) => { c.hosts[0].recipient = "not-a-recipient"; },
    // The library's default identity is post-quantum, which the age of Ubuntu 24.04 cannot read.
    (c) => { c.hosts[0].recipient = postQuantum; }
  ]) {
    const definition = structuredClone(catalog()); break_(definition);
    const l = lab(definition);
    assert.deepEqual(await l.operate("reconcile"), { error: "HOST_SECRETS_CATALOG_INVALID" });
    assert.equal(l.cloud.secrets.size, 0);
  }
});
