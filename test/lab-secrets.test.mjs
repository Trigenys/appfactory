import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

const load = source => import("data:text/javascript;base64," + Buffer.from(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
}).outputText).toString("base64"));
const read = file => fs.readFileSync(file, "utf8");
const { provisionLabSecrets, assertLabScope, LAB_PROFILES } = await load(read("src/lab-secrets.ts"));

const KEY = "fake-healthchecks-key", TOKEN = "fake-r2-token", ACCOUNT = "a".repeat(32), PARENT = "b".repeat(32);
const env = { HEALTHCHECKS_API_KEY: KEY, CLOUDFLARE_R2_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
const NOW = Date.parse("2026-12-31T00:00:00Z");
const code = expected => error => error.code === expected;

/** Stateful fake of both providers and of the Worker secret store. */
function lab({ override, failPut } = {}) {
  const state = { checks: new Map(), secrets: new Map(), calls: [], serial: 0, failPut };
  const reply = (body, status = 200) => Response.json(body, { status });
  state.deps = {
    now: () => NOW,
    listSecretNames: async (_env, worker) => new Set([...state.secrets.keys()]
      .filter(key => key.startsWith(worker + "/")).map(key => key.split("/")[1])),
    putSecret: async (_env, worker, name, value) => {
      if (state.failPut) throw Error("provider detail " + value);
      state.secrets.set(worker + "/" + name, value);
    },
    fetch: async (url, init) => {
      const body = init.body ? JSON.parse(init.body) : undefined;
      state.calls.push({ url, method: init.method, headers: init.headers, body, redirect: init.redirect });
      const forced = await override?.(url, init);
      if (forced) return forced;
      const u = new URL(url);
      if (u.host === "healthchecks.io") {
        assert.equal(init.headers["X-Api-Key"], KEY);
        if (init.method === "GET") return reply({ checks: [...state.checks.values()].filter(c => c.slug === u.searchParams.get("slug")) });
        if (init.method === "DELETE") {
          const found = [...state.checks.values()].find(c => u.pathname.endsWith("/" + c.uuid));
          state.checks.delete(found.slug); return reply(found);
        }
        assert.deepEqual(body.unique, ["slug"]);
        const old = state.checks.get(body.slug);
        const uuid = old?.uuid ?? `00000000-0000-4000-8000-${String(++state.serial).padStart(12, "0")}`;
        const { unique, channels, ...fields } = body;
        state.checks.set(body.slug, { ...fields, uuid, ping_url: "https://hc-ping.com/" + uuid });
        return reply(state.checks.get(body.slug), old ? 200 : 201);
      }
      assert.equal(init.headers.Authorization, "Bearer " + TOKEN);
      if (u.pathname.endsWith("/tokens/verify")) return reply({ success: true, result: { id: PARENT, status: "active" } });
      return reply({ success: true, result: { accessKeyId: PARENT, secretAccessKey: "fake-secret", sessionToken: "fake-session" } });
    }
  };
  state.run = (operation, extra) => provisionLabSecrets({ ...env, ...extra }, { profile: "sec04a", operation }, state.deps);
  state.writes = () => state.calls.filter(call => call.method !== "GET").length;
  return state;
}

test("creates two distinct checks and stores each address in the presence Worker", async () => {
  const l = lab(), result = await l.run("healthchecks");
  assert.deepEqual(result, { status: "PROVISIONED", profile: "sec04a", operation: "healthchecks",
    changed: ["HEARTBEAT_PING_URL", "QUEUE_WATCH_PING_URL"] });
  assert.equal(l.checks.size, 2);
  assert.deepEqual([...l.secrets.keys()], ["sec04a-lab-heartbeat/HEARTBEAT_PING_URL", "sec04a-lab-heartbeat/QUEUE_WATCH_PING_URL"]);
  assert.equal(new Set(l.secrets.values()).size, 2);
  const presence = l.checks.get("sec04a-lab-presence");
  assert.deepEqual([presence.timeout, presence.grace], [60, 150]);
  assert.ok(!JSON.stringify(result).includes("hc-ping") && !JSON.stringify(result).includes(KEY));
});

test("a converged second run writes nothing", async () => {
  const l = lab(); await l.run("healthchecks"); const before = l.writes();
  assert.equal((await l.run("healthchecks")).status, "ALREADY_CONFIGURED");
  assert.equal(l.writes(), before);
});

test("repairs drift without duplicating or changing the address", async () => {
  const l = lab(); await l.run("healthchecks"); const address = l.checks.get("sec04a-lab-presence").ping_url;
  l.checks.get("sec04a-lab-presence").grace = 9999;
  assert.deepEqual((await l.run("healthchecks")).changed, ["HEARTBEAT_PING_URL"]);
  assert.equal(l.checks.size, 2);
  assert.equal(l.checks.get("sec04a-lab-presence").ping_url, address);
  assert.equal(l.checks.get("sec04a-lab-presence").grace, 150);
});

test("replaces a stale address after removal, even when the first write fails", async () => {
  const l = lab(); await l.run("healthchecks");
  assert.equal((await l.run("healthchecks-remove")).status, "REMOVED");
  assert.equal((await l.run("healthchecks-remove")).status, "ALREADY_REMOVED");
  l.failPut = true;
  await assert.rejects(l.run("healthchecks"), code("LAB_SECRET_WRITE_FAILED"));
  l.failPut = false;
  await l.run("healthchecks");
  assert.equal(l.checks.size, 2);
  assert.equal(l.secrets.get("sec04a-lab-heartbeat/HEARTBEAT_PING_URL"), l.checks.get("sec04a-lab-presence").ping_url);
  assert.equal(l.secrets.get("sec04a-lab-heartbeat/QUEUE_WATCH_PING_URL"), l.checks.get("sec04a-lab-queue-watch").ping_url);
});

test("removal never touches an unrelated check", async () => {
  const l = lab(); await l.run("healthchecks");
  l.checks.set("backup", { slug: "backup", uuid: "00000000-0000-4000-8000-999999999999" });
  await l.run("healthchecks-remove");
  assert.deepEqual([...l.checks.keys()], ["backup"]);
});

test("derives one-hour read-only access to one prefix and stores it as one secret", async () => {
  const l = lab(), result = await l.run("r2-read");
  const issue = l.calls.at(-1);
  assert.equal(issue.url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/r2/temp-access-credentials`);
  assert.deepEqual(issue.body, { bucket: "trigenys-secops-lab-sec04", prefixes: ["evidence/v1/lab-a/"],
    permission: "object-read-only", parentAccessKeyId: PARENT, ttlSeconds: 3600 });
  assert.deepEqual([...l.secrets.keys()], ["sec04a-lab-reader/R2_READER_CREDENTIALS"]);
  const stored = JSON.parse([...l.secrets.values()][0]);
  assert.deepEqual([stored.sessionToken, stored.expiresAt], ["fake-session", "2026-12-31T01:00:00.000Z"]);
  assert.ok(!JSON.stringify(stored).includes(TOKEN));
  assert.deepEqual(result, { status: "PROVISIONED", profile: "sec04a", operation: "r2-read",
    changed: ["R2_READER_CREDENTIALS"], expiresAt: "2026-12-31T01:00:00.000Z" });
});

test("never falls back to another Cloudflare token, and each operation needs only its own credential", async () => {
  const l = lab();
  await assert.rejects(l.run("r2-read", { CLOUDFLARE_R2_TOKEN: undefined, CLOUDFLARE_API_TOKEN: "broad" }), code("CLOUDFLARE_R2_TOKEN_NOT_CONFIGURED"));
  await assert.rejects(l.run("healthchecks", { HEALTHCHECKS_API_KEY: undefined }), code("HEALTHCHECKS_API_KEY_NOT_CONFIGURED"));
  assert.equal(l.calls.length, 0);
  assert.equal((await l.run("r2-read", { HEALTHCHECKS_API_KEY: undefined })).status, "PROVISIONED");
});

test("refuses unknown profiles, operations and any caller-supplied target", async () => {
  const l = lab(), run = body => provisionLabSecrets(env, body, l.deps);
  for (const body of [null, [], {}, { profile: "sec04a" }, { profile: "sec04a", operation: "rotate" },
    { profile: "sec04a", operation: "r2-read", workerName: "trigenys-notify" }])
    await assert.rejects(run(body), code("LAB_REQUEST_INVALID"));
  for (const profile of ["prod", "__proto__", "constructor"])
    await assert.rejects(run({ profile, operation: "r2-read" }), code("LAB_PROFILE_NOT_APPROVED"));
  assert.equal(l.calls.length + l.secrets.size, 0);
});

test("every profile stays inside its lab scope", () => {
  for (const profile of Object.values(LAB_PROFILES)) assertLabScope(profile);
  const base = LAB_PROFILES.sec04a;
  for (const bad of [{ ...base, scope: "" }, { ...base, scope: "sec04a-" },
    { ...base, reader: { ...base.reader, workerName: "appfactory-api" } },
    { ...base, reader: { ...base.reader, prefix: "" } },
    { ...base, reader: { ...base.reader, ttlSeconds: 604800 } },
    { ...base, checks: [{ ...base.checks[0], workerName: "trigenys-notify" }] }])
    assert.throws(() => assertLabScope(bad), code("LAB_PROFILE_INVALID"));
});

test("provider failures give a fixed code, no detail and no secret", async () => {
  const cases = [
    ["healthchecks", () => new Response(KEY, { status: 401 }), "HEALTHCHECKS_PERMISSION_DENIED"],
    ["healthchecks", () => new Response(null, { status: 302 }), "HEALTHCHECKS_UNAVAILABLE"],
    ["healthchecks", () => { throw Error(KEY); }, "HEALTHCHECKS_REQUEST_FAILED"],
    ["healthchecks", () => new Response("no json"), "HEALTHCHECKS_RESPONSE_INVALID"],
    ["healthchecks", () => Response.json({ checks: [{ slug: "other" }] }), "HEALTHCHECKS_RESPONSE_INVALID"],
    ["healthchecks", () => Response.json({ checks: Array(2).fill({ slug: "sec04a-lab-presence" }) }), "HEALTHCHECKS_CHECK_AMBIGUOUS"],
    ["healthchecks", (_u, i) => i.method === "POST" && Response.json({ slug: "sec04a-lab-presence", ping_url: "https://example.invalid/" }), "HEALTHCHECKS_RESPONSE_INVALID"],
    ["r2-read", () => new Response(TOKEN, { status: 403 }), "CLOUDFLARE_R2_PERMISSION_DENIED"],
    ["r2-read", () => Response.json({ success: true, result: { id: PARENT, status: "disabled" } }), "CLOUDFLARE_R2_RESPONSE_INVALID"],
    ["r2-read", (_u, i) => i.method === "POST" && Response.json({ success: true, result: { accessKeyId: PARENT } }), "CLOUDFLARE_R2_RESPONSE_INVALID"]
  ];
  for (const [operation, override, expected] of cases) {
    const l = lab({ override });
    await assert.rejects(l.run(operation), error => error.code === expected && error.message === expected);
    assert.equal(l.secrets.size, 0);
    assert.ok(l.calls.every(call => call.redirect === "manual"));
  }
  await assert.rejects(lab({ failPut: true }).run("r2-read"), error => error.message === "LAB_SECRET_WRITE_FAILED");
});

test("only the exact manual workflow on main is authorized", async () => {
  const source = read("src/auth.ts");
  const start = source.indexOf("export function authorizeLabSecretsClaims"), end = source.indexOf("export async function authenticateLabSecrets");
  const { authorizeLabSecretsClaims } = await load(
    "class AuthenticationError extends Error{constructor(s,c){super(c);this.status=s;this.code=c}}\n" + source.slice(start, end));
  const good = { repository: "Trigenys/appfactory", ref: "refs/heads/main", event_name: "workflow_dispatch",
    workflow_ref: "Trigenys/appfactory/.github/workflows/lab-secrets.yml@refs/heads/main" };
  authorizeLabSecretsClaims(good, "refs/heads/main");
  for (const bad of [{ repository: "Trigenys/other" }, { ref: "refs/heads/x" }, { event_name: "push" },
    { event_name: "pull_request" }, { workflow_ref: good.workflow_ref.replace("lab-secrets", "ci") }, { workflow_ref: undefined }])
    assert.throws(() => authorizeLabSecretsClaims({ ...good, ...bad }, "refs/heads/main"), code("LAB_SECRETS_CALLER_FORBIDDEN"));
  assert.throws(() => authorizeLabSecretsClaims(good, "refs/heads/dev"), code("LAB_SECRETS_CALLER_FORBIDDEN"));
});

test("the route authenticates first and the workflow uses the same dedicated audience", () => {
  const index = read("src/index.ts"), workflow = read(".github/workflows/lab-secrets.yml");
  const route = index.slice(index.indexOf('"/infrastructure/lab-secrets"'), index.indexOf('"/infrastructure/neon"'));
  assert.ok(route.indexOf("await authenticateLabSecrets") > 0);
  assert.ok(route.indexOf("await authenticateLabSecrets") < route.indexOf("request.json()"));
  assert.ok(!/console\.|error\.message/.test(route));
  assert.match(read("src/auth.ts"), /ENVIRONMENT:"production",\s+GITHUB_OIDC_AUDIENCE:"appfactory-lab-secrets"/);
  assert.match(workflow, /getIDToken\('appfactory-lab-secrets'\)/);
  assert.doesNotMatch(workflow, /secrets\.|\bpush:|schedule:/);
});
