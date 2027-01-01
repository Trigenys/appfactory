import test from "node:test";
import assert from "node:assert/strict";
import { createHash, timingSafeEqual } from "node:crypto";
import worker from "./worker.mjs";
import { verifyStoredBatch } from "./heartbeat-observer.mjs";
import { classify } from "./login-observer.mjs";

// Cloudflare extension; Node's native constant-time primitive is used in this
// offline harness. No Cloudflare account, R2 credentials, or network.
if (!crypto.subtle.timingSafeEqual) {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", { value: (a, b) =>
    timingSafeEqual(Buffer.from(a), Buffer.from(b)) });
}
const TOKEN = "a".repeat(64);
const url = "https://collector.invalid/v1/ingest";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const fixture = (changes = {}) => ({
  source_id: "synthetic-ci", source_timestamp: "2026-01-01T00:00:00.123456789Z",
  event_id: "b".repeat(64), event_type: "ssh_auth_failure", observed_ip: "192.0.2.10",
  ...changes
});
class Bucket {
  objects = new Map();
  puts = 0;
  fail = false;
  lockConflict = true;
  commitThenError = false;
  async put(key, value, options) {
    ++this.puts;
    assert.equal(options.onlyIf.get("if-none-match"), "*");
    assert.equal(Buffer.from(options.sha256).toString("hex"), sha(value));
    if (this.fail) throw Error("synthetic failure");
    if (this.objects.has(key)) {
      if (this.lockConflict) throw Error("synthetic locked object");
      return null;
    }
    const bytes = Uint8Array.from(value);
    const object = { size: bytes.length, bytes, customMetadata: options.customMetadata };
    this.objects.set(key, object);
    if (this.commitThenError) throw Error("synthetic lost result");
    return object;
  }
  async get(key) {
    if (this.fail) throw Error("synthetic failure");
    const object = this.objects.get(key);
    if (!object) return null;
    return { ...object, arrayBuffer: async () => object.bytes.buffer };
  }
}
function setup() {
  const bucket = new Bucket();
  const env = { EVIDENCE: bucket, SECOPS_SOURCE_ID: "synthetic-ci", SECOPS_INGEST_TOKEN: TOKEN };
  const send = (body = JSON.stringify(fixture()) + "\n", options = {}) =>
    worker.fetch(new Request(options.url ?? url, {
      method: options.method ?? "POST", headers: {
        "content-type": "application/x-ndjson", authorization: "Bearer " + TOKEN, ...options.headers
      }, ...(options.method === "GET" || options.method === "DELETE" ? {} : { body }),
      ...(body instanceof ReadableStream ? { duplex: "half" } : {})
    }), env);
  return { bucket, env, send };
}
test("write only, canonical redacted events and independent receipt metadata", async () => {
  const { bucket, send } = setup();
  const body = [fixture(), fixture({ event_id: "c".repeat(64), event_type: "heartbeat", observed_ip: "" })].map(x=>JSON.stringify(x)).join("\n");
  assert.equal((await send(body)).status, 204);
  const [[key, stored]] = bucket.objects;
  assert.equal(key, "evidence/v1/synthetic-ci/" + sha(stored.bytes) + ".jsonl");
  assert.equal(stored.customMetadata.sha256, sha(stored.bytes));
  assert.ok(Number.isFinite(Date.parse(stored.customMetadata.received_at)));
  assert.equal(new TextDecoder().decode(stored.bytes), body + "\n");
});
test("duplicate when lock conflict or failed condition: exact object, no overwrite", async () => {
  const { bucket, send } = setup();
  assert.equal((await send()).status, 204);
  const original = [...bucket.objects.values()][0];
  assert.equal((await send()).status, 204);
  bucket.lockConflict = false;
  assert.equal((await send()).status, 204);
  assert.equal(bucket.objects.size, 1);
  assert.equal([...bucket.objects.values()][0], original);
});
test("concurrent duplicate and committed response loss", async () => {
  const { bucket, send } = setup();
  bucket.commitThenError = true;
  const results = await Promise.all([send(), send()]);
  assert.deepEqual(results.map(r => r.status), [204,204]);
  assert.equal(bucket.objects.size, 1);
});
test("outage and corrupt duplicate do not acknowledge", async () => {
  const { bucket, send } = setup();
  bucket.fail = true;
  assert.equal((await send()).status, 503);
  assert.equal(bucket.objects.size, 0);
  bucket.fail = false;
  assert.equal((await send()).status, 204);
  [...bucket.objects.values()][0].bytes[0] = 0;
  assert.equal((await send()).status, 503);
});
test("wrong auth and routes cannot write or read", async () => {
  const { bucket, send, env } = setup();
  assert.equal((await send(undefined, { headers: { authorization: "Bearer " + "f".repeat(64) } })).status, 401);
  assert.equal((await send(undefined, { headers: { authorization: "" } })).status, 401);
  assert.equal((await send(undefined, { method: "GET" })).status, 405);
  assert.equal((await send(undefined, { method: "DELETE" })).status, 405);
  assert.equal((await send(undefined, { url: "http://collector.invalid/v1/ingest" })).status, 404);
  assert.equal((await send(undefined, { url: url + "?key=anything" })).status, 404);
  env.SECOPS_INGEST_TOKEN = "";
  assert.equal((await send()).status, 503);
  assert.equal(bucket.puts, 0);
});
test("schema rejects extra fields, source spoof, bad timestamp/type/IP, heartbeat IP", async () => {
  const { bucket, send } = setup();
  for (const changes of [
    { message: "SYNTHETIC_PASSWORD" }, { source_id: "other" },
    { source_timestamp: "not-a-date" }, { event_id: "bad" },
    { event_type: "unexpected" }, { observed_ip: "999.1.1.1" },
    { observed_ip: "user@example.invalid" }, { event_type: "heartbeat" }
  ]) assert.equal((await send(JSON.stringify(fixture(changes)))).status, 400);
  assert.equal((await send(JSON.stringify(fixture({ observed_ip: "2001:db8::44" })))).status, 204);
  assert.equal(bucket.objects.size, 1);
});
test("batch and body bounds, no partial write on malformed final record", async () => {
  const { bucket, send } = setup();
  const line = JSON.stringify(fixture());
  assert.equal((await send(Array(101).fill(line).join("\n"))).status, 400);
  assert.equal((await send(line + "\n{")).status, 400);
  assert.equal((await send("x".repeat(131073))).status, 413);
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(131073)); c.close(); } });
  assert.equal((await send(stream)).status, 413);
  assert.equal((await send(line, { headers: { "content-encoding": "gzip" } })).status, 415);
  assert.equal(bucket.puts, 0);
});

test("password and interactive successes retain distinct event types", async () => {
  const { bucket, send } = setup();
  const events = [
    fixture({ event_type: "ssh_auth_success_password" }),
    fixture({ event_id: "c".repeat(64), event_type: "ssh_auth_success_interactive", observed_ip: "2001:db8::21" })
  ];
  assert.equal((await send(events.map(x => JSON.stringify(x)).join("\n"))).status, 204);
  const stored = JSON.parse(new TextDecoder().decode([...bucket.objects.values()][0].bytes).split("\n")[0]);
  assert.equal(stored.event_type, "ssh_auth_success_password");
  assert.equal(stored.observed_ip, "192.0.2.10");
  const second = JSON.parse(new TextDecoder().decode([...bucket.objects.values()][0].bytes).split("\n")[1]);
  assert.equal(second.event_type, "ssh_auth_success_interactive");
});

const ALL = ["heartbeat", "ssh_auth_success", "ssh_auth_success_password", "ssh_auth_success_interactive", "ssh_auth_failure", "ssh_other"];
const typed = type => fixture({ event_type: type, ...(["heartbeat", "ssh_other"].includes(type) ? { observed_ip: "" } : {}) });
function sorting(fail = () => false) {
  const bucket = new Bucket(), sent = [], pending = [];
  let attempts = 0;
  const env = { EVIDENCE: bucket, SECOPS_SOURCE_ID: "synthetic-ci", SECOPS_INGEST_TOKEN: TOKEN, SECOPS_BUCKET_NAME: "bucket-ci",
    OBJECT_QUEUE: { send: async message => { if (fail(++attempts)) throw Error("synthetic queue failure"); sent.push(message); } } };
  const send = async (...events) => {
    const response = await worker.fetch(new Request(url, { method: "POST", body: events.map(e => JSON.stringify(e)).join("\n"),
      headers: { "content-type": "application/x-ndjson", authorization: "Bearer " + TOKEN } }), env, { waitUntil: p => pending.push(p) });
    await Promise.all(pending);
    return response.status;
  };
  return { bucket, env, sent, send, attempts: () => attempts };
}
test("sorting: every type an observer acts on is queued, every other type is only retained", async () => {
  for (const type of ALL) {
    const { bucket, sent, send } = sorting();
    assert.equal(await send(typed(type)), 204);
    assert.equal(bucket.objects.size, 1);
    const acts = type === "heartbeat" || (await classify({ events: [typed(type)], received: Date.now() })).length > 0;
    assert.equal(sent.length, acts ? 1 : 0, type);
  }
});
test("sorting: one message per mixed batch, accepted by the unchanged object verifier", async () => {
  const { bucket, env, sent, send } = sorting();
  assert.equal(await send(typed("ssh_auth_failure"), typed("heartbeat"), typed("ssh_auth_success_password")), 204);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { bucket: "bucket-ci", action: "PutObject", object: { key: [...bucket.objects.keys()][0] } });
  const stored = [...bucket.objects.values()][0];
  stored.uploaded = new Date();
  assert.equal((await verifyStoredBatch(sent[0], env)).events.length, 3);
});
test("sorting: a replay is queued again, so a lost reply cannot lose an alert", async () => {
  const { bucket, sent, send } = sorting();
  await send(typed("ssh_auth_success_password"));
  await send(typed("ssh_auth_success_password"));
  assert.equal(bucket.objects.size, 1);
  assert.equal(sent.length, 2);
});
test("sorting: nothing is queued when the evidence is refused or not retained", async () => {
  const { bucket, sent, send } = sorting();
  bucket.fail = true;
  assert.equal(await send(typed("ssh_auth_success_password")), 503);
  assert.equal(await send({ ...typed("heartbeat"), source_id: "other" }), 400);
  assert.equal(sent.length, 0);
});
test("sorting: a queue failure is retried and never stops the evidence", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const brief = sorting(n => n < 3);
  assert.equal(await brief.send(typed("ssh_auth_success_password")), 204);
  assert.equal(brief.sent.length, 1);
  assert.equal(logged.mock.callCount(), 0);
  const lasting = sorting(() => true);
  assert.equal(await lasting.send(typed("ssh_auth_success_password")), 204);
  assert.equal(lasting.bucket.objects.size, 1);
  assert.equal(lasting.attempts(), 3);
  assert.deepEqual(logged.mock.calls.map(c => c.arguments), [["observed batch not queued"]]);
});
test("sorting: a queue without a bucket name is refused before any write", async () => {
  const { bucket, env, send } = sorting();
  delete env.SECOPS_BUCKET_NAME;
  assert.equal(await send(typed("heartbeat")), 503);
  assert.equal(bucket.puts, 0);
});

const host = (type, fields, changes = {}) => ({
  source_id: "synthetic-ci", source_timestamp: "2026-01-01T00:00:00.123456789Z",
  event_id: "d".repeat(64), event_type: type, ...fields, ...changes
});
const HOST = {
  auditd_change: { rule_key: "trigenys_runner", result: "success", uid: 0, auid: 1000, count: 3 },
  auditd_tamper: { action: "rule_removed", result: "success", auid: -1, count: 1 },
  crowdsec_alert: { scenario: "crowdsecurity/ssh-bf", observed_ip: "192.0.2.10", count: 2 },
  falco_alert: { rule: "Terminal shell in container", priority: "warning", count: 1 },
  agent_health: { agent: "falco", state: "ok" }
};
const stored = bucket => new TextDecoder().decode([...bucket.objects.values()][0].bytes);

test("host events: closed shapes are stored in canonical field order", async () => {
  for (const [type, fields] of Object.entries(HOST)) {
    const { bucket, send } = setup();
    const shuffled = Object.fromEntries(Object.entries(host(type, fields)).reverse());
    assert.equal((await send(JSON.stringify(shuffled))).status, 204, type);
    assert.equal(stored(bucket), JSON.stringify(host(type, fields)) + "\n");
  }
});

test("host events: anything outside the closed vocabulary is refused without a write", async t => {
  t.mock.method(console, "error", () => {});
  const refused = [
    ["auditd_change", { cmdline: "cat /etc/shadow" }], ["auditd_change", { user: "someone" }],
    ["auditd_change", { observed_ip: "" }], ["auditd_change", { rule_key: "trigenys_unknown" }],
    ["auditd_change", { rule_key: "identity" }], ["auditd_change", { result: "yes" }],
    ["auditd_change", { uid: "0" }], ["auditd_change", { uid: -2 }], ["auditd_change", { auid: 4294967295 }],
    ["auditd_change", { auid: 1.5 }], ["auditd_change", { count: 0 }], ["auditd_change", { count: 1000001 }],
    ["auditd_change", { count: "1" }], ["auditd_tamper", { action: "rule_added" }],
    ["auditd_tamper", { uid: 0 }], ["crowdsec_alert", { scenario: "a b" }],
    ["crowdsec_alert", { scenario: "a/b/c" }], ["crowdsec_alert", { scenario: ["crowdsecurity/ssh-bf"] }],
    ["crowdsec_alert", { observed_ip: "not-an-address" }], ["falco_alert", { priority: "Warning" }],
    ["falco_alert", { rule: "x\ny" }], ["falco_alert", { rule: "a".repeat(129) }],
    ["falco_alert", { output: "proc.cmdline=..." }],
    ["agent_health", { agent: "sshd" }], ["agent_health", { agent: ["falco"] }],
    ["agent_health", { state: "broken" }], ["agent_health", { count: 1 }], ["agent_health", { detail: "/etc" }]
  ];
  for (const [type, changes] of refused) {
    const { bucket, send } = setup();
    assert.equal((await send(JSON.stringify(host(type, HOST[type], changes)))).status, 400, type + JSON.stringify(changes));
    assert.equal(bucket.puts, 0);
  }
  for (const type of Object.keys(HOST)) {
    for (const field of Object.keys(HOST[type])) {
      const { bucket, send } = setup();
      const event = host(type, HOST[type]);
      delete event[field];
      assert.equal((await send(JSON.stringify(event))).status, 400, type + " without " + field);
      assert.equal(bucket.puts, 0);
    }
  }
  const ssh = setup();
  assert.equal((await ssh.send(JSON.stringify(fixture({ count: 1 })))).status, 400);
  assert.equal(ssh.bucket.puts, 0);
});

test("a refused authenticated batch leaves a fixed, content-free trace", async t => {
  const logged = t.mock.method(console, "error", () => {});
  const { send } = setup();
  assert.equal((await send(JSON.stringify(host("auditd_change", HOST.auditd_change, { cmdline: "secret" })))).status, 400);
  assert.deepEqual(logged.mock.calls.map(c => c.arguments), [["authenticated batch rejected"]]);
});

test("host batches are retained and never queued for the SSH observers", async () => {
  const { bucket, sent, send } = sorting();
  assert.equal(await send(...Object.entries(HOST).map(([type, fields]) => host(type, fields))), 204);
  assert.equal(bucket.objects.size, 1);
  assert.equal(sent.length, 0);
});
