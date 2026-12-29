import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

const moduleUrl = (s) => "data:text/javascript;base64," + Buffer.from(ts.transpileModule(s, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText).toString("base64");
const load = (file, deps = {}) => {
  let source = fs.readFileSync(file, "utf8");
  for (const [name, url] of Object.entries(deps)) source = source.replace(`from "${name}"`, `from "${url}"`);
  return moduleUrl(source);
};
const auth = load("src/auth.ts", { "./interservice-contracts": load("src/interservice-contracts.ts") });
const { readPullRequestCi } = await import(load("src/pull-request-ci.ts", { "./roadmap-reader": load("src/roadmap-reader.ts", { "./auth": auth }) }));

const REPO = "Trigenys/trigenys-studio";
const sha = "a".repeat(40);
const json = (x, init) => new Response(JSON.stringify(x), init);
const done = (conclusion) => ({ head_sha: sha, status: "completed", conclusion });
const running = { head_sha: sha, status: "in_progress", conclusion: null };

function github({ pages = [[done("success")]], status = { sha, state: "pending", total_count: 0 }, granted = { contents: "write" }, issued = { metadata: "read" }, pull = { number: 7, head: { sha } }, fail = {} } = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ pathname, method: init.method, body: init.body && JSON.parse(init.body), authorization: init.headers.Authorization });
    for (const [end, code] of Object.entries(fail)) if (pathname.endsWith(end)) return new Response(null, { status: code });
    if (pathname === `/repos/${REPO}/installation`) return json({ id: 5, permissions: granted });
    if (pathname === "/app/installations/5/access_tokens") return json({ token: "scoped-token", permissions: issued }, { status: 201 });
    if (pathname === `/repos/${REPO}/pulls/7`) return json(pull);
    if (pathname === `/repos/${REPO}/commits/${sha}/check-runs`) {
      const page = Number(searchParams.get("page"));
      return json({ check_runs: pages[page - 1] ?? [] }, { headers: page < pages.length ? { link: '<https://api.github.com/x>; rel="next"' } : {} });
    }
    if (pathname === `/repos/${REPO}/commits/${sha}/status`) return json(status);
    throw new Error("unexpected " + pathname);
  };
  return { calls, fetcher };
}
const read = (options, report) => readPullRequestCi(REPO, 7, async () => "app-jwt", github(options).fetcher, report);
const ci = async (options) => { const r = await read(options); assert.equal(r.status, "ok"); return r.ci; };

test("repositories outside the list and bad numbers are refused before any credential is minted", async () => {
  const mint = async () => { throw new Error("must not mint"); };
  for (const [repo, number] of [["other/repo", 7], ["EagleFox31/CamerSchool", 7], [REPO + "/../x", 7], [null, 7], [REPO, 0], [REPO, 1.5], [REPO, "7"]]) {
    assert.deepEqual(await readPullRequestCi(repo, number, mint), { status: "denied" });
  }
});

test("answers the exact contract, without token or raw content, whatever the case of the name", async () => {
  const { calls, fetcher } = github({ granted: { contents: "write", checks: "write", statuses: "read" } });
  const result = await readPullRequestCi(REPO.toUpperCase(), 7, async () => "app-jwt", fetcher);
  assert.deepEqual(result, { status: "ok", repository: REPO, number: 7, headSha: sha, ci: "success" });
  assert.deepEqual(calls.find((c) => c.method === "POST").body, { repositories: ["trigenys-studio"], permissions: { metadata: "read", checks: "read", statuses: "read" } });
  assert.equal(calls.filter((c) => c.method === "POST").length, 1);
  assert.ok(calls.slice(2).every((c) => c.authorization === "Bearer scoped-token"));
});

test("a permission the App does not hold is never requested", async () => {
  const { calls, fetcher } = github();
  await readPullRequestCi(REPO, 7, async () => "app-jwt", fetcher);
  assert.deepEqual(calls.find((c) => c.method === "POST").body.permissions, { metadata: "read" });
});

test("a token wider than read-only is not used", async () => {
  assert.deepEqual(await read({ issued: { metadata: "read", contents: "write" } }), { status: "denied" });
});

test("green needs one success and nothing failed, running or unknown", async () => {
  assert.equal(await ci({ pages: [[done("success"), done("skipped"), done("neutral")]] }), "success");
  assert.equal(await ci({ pages: [[]] }), "pending");
  assert.equal(await ci({ pages: [[done("skipped")]] }), "pending");
  assert.equal(await ci({ pages: [[done("success"), running]] }), "pending");
  assert.equal(await ci({ pages: [[done("success"), done("stale")]] }), "pending");
  for (const c of ["failure", "cancelled", "timed_out", "action_required", "startup_failure"]) {
    assert.equal(await ci({ pages: [[done("success"), running, done(c)]] }), "failure");
  }
});

test("commit statuses count, and an empty combined status says nothing", async () => {
  const status = (state, total_count = 1) => ({ status: { sha, state, total_count } });
  assert.equal(await ci({ pages: [[]], ...status("success") }), "success");
  assert.equal(await ci(status("failure")), "failure");
  assert.equal(await ci(status("error")), "failure");
  assert.equal(await ci(status("pending")), "pending");
  assert.equal(await ci(status("pending", 0)), "success");
});

test("every page counts and a list too long to read is never green", async () => {
  const ok = [done("success")];
  assert.equal(await ci({ pages: [ok, [done("failure")]] }), "failure");
  assert.equal(await ci({ pages: [ok, ok, ok] }), "success");
  assert.equal(await ci({ pages: [ok, ok, ok, ok] }), "pending");
});

test("answers about another commit or pull request are invalid", async () => {
  assert.deepEqual(await read({ pages: [[{ ...done("success"), head_sha: "b".repeat(40) }]] }), { status: "invalid" });
  assert.deepEqual(await read({ status: { sha: "b".repeat(40), state: "success", total_count: 1 } }), { status: "invalid" });
  assert.deepEqual(await read({ pull: { number: 8, head: { sha } } }), { status: "invalid" });
});

test("a refused or failing read never yields a state, and logs only fixed facts", async () => {
  const events = [];
  assert.deepEqual(await read({ fail: { "/check-runs": 403 } }, (e) => events.push(e)), { status: "denied" });
  assert.deepEqual(await read({ fail: { "/status": 502 } }, (e) => events.push(e)), { status: "unavailable" });
  assert.deepEqual(events, [
    { repository: REPO, stage: "checks", status: "denied", httpStatus: 403 },
    { repository: REPO, stage: "statuses", status: "unavailable", httpStatus: 502 },
  ]);
  assert.deepEqual(await readPullRequestCi(REPO, 7, async () => { throw new Error("key"); }), { status: "unavailable" });
});
