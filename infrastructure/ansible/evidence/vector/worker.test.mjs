import test from "node:test";
import assert from "node:assert/strict";
import { createHash, timingSafeEqual } from "node:crypto";
import worker from "./worker.mjs";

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
