import test from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import worker, { HostAlerts } from "./worker.mjs";

if (!crypto.subtle.timingSafeEqual) {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", { value: (a, b) =>
    timingSafeEqual(Buffer.from(a), Buffer.from(b)) });
}
const TOKEN = "a".repeat(64);
const MINUTE = 60000, HOUR = 60 * MINUTE, START = Date.parse("2026-01-01T00:00:00Z");
let serial = 0;
const event = (event_type, fields = {}) => ({ source_id: "synthetic-ci", source_timestamp: "2026-01-01T00:00:00Z",
  event_id: (++serial).toString(16).padStart(64, "0"), event_type, ...fields });
const login = () => event("ssh_auth_success", { observed_ip: "192.0.2.10" });
const heartbeat = () => event("heartbeat", { observed_ip: "" });
const tamper = () => event("auditd_tamper", { action: "audit_disabled", result: "success", auid: 1000, count: 1 });

const receipt = (events, state, more = {}) => new Response(JSON.stringify({ events: events.map(e => ({ dedup_key: e.dedup_key, state })), ...more }),
  { status: 200, headers: { "x-notify-receipt-mode": "confirmed-group-v1" } });
const reply = (status, headers) => () => new Response(null, { status, headers });
/** Ways Notify can fail to give a receipt. Each one must keep the alert. */
const OUTAGES = {
  "timeout": () => { throw new DOMException("secret detail", "TimeoutError"); },
  "network": () => { throw new TypeError("secret detail"); },
  "500": reply(500), "503": reply(503), "429": reply(429, { "retry-after": "120" }),
  "unreadable": () => new Response("{", { status: 200, headers: { "x-notify-receipt-mode": "confirmed-group-v1" } }),
  "no state for the event": () => receipt([], "sent"),
  "202 without receipt": () => new Response('{"state":"sent"}', { status: 202 }),
  "200 suppressed": () => new Response('{"state":"suppressed"}', { status: 200 })
};

/** A Worker, its outbox storage and a Notify that keeps receipts by idempotency key, on a simulated clock. */
function rig(t) {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const data = new Map(), ledger = new Set();
  const r = { calls: [], delivered: [], answer: null, objects: 0, logged: [] };
  t.mock.method(console, "error", (...args) => r.logged.push(args.join(" ")));
  r.storage = { alarm: null,
    get: async key => structuredClone(data.get(key)),
    put: async (key, value) => { data.set(key, structuredClone(value)); },
    setAlarm: async at => { r.storage.alarm = at; } };
  r.state = () => data.get("state");
  r.accept = body => {
    for (const e of body.events) if (!ledger.has(e.dedup_key)) { ledger.add(e.dedup_key); r.delivered.push(body); }
    return receipt(body.events, "sent");
  };
  r.env = {
    SECOPS_SOURCE_ID: "synthetic-ci", SECOPS_INGEST_TOKEN: TOKEN, NOTIFY_ALERTS: "true", NOTIFY_CALLER_TOKEN: "t".repeat(48),
    EVIDENCE: { put: async () => { ++r.objects; return {}; } },
    NOTIFY: { fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      r.calls.push({ url, ...init, alert: body, at: Date.now() });
      return (r.answer ?? r.accept)(body);
    } },
    HOST_ALERTS: { idFromName: name => name, get: () => ({ fetch: (url, init) => r.outbox().fetch(new Request(url, init)) }) }
  };
  // A new instance every time: nothing survives outside the storage, as after a restart or an eviction.
  r.outbox = () => new HostAlerts({ storage: r.storage }, r.env);
  r.send = async (...events) => (await worker.fetch(new Request("https://collector.invalid/v1/ingest", { method: "POST",
    headers: { "content-type": "application/x-ndjson", authorization: "Bearer " + TOKEN },
    body: events.map(e => JSON.stringify(e)).join("\n") }), r.env, { waitUntil: () => {} })).status;
  /** Fires every alarm due within the duration, then moves the clock to its end. */
  r.run = async duration => {
    const end = Date.now() + duration;
    for (let fired = 0; r.storage.alarm !== null && r.storage.alarm <= end; fired++) {
      assert.ok(fired < 5000, "alarm loop");
      t.mock.timers.setTime(Math.max(Date.now(), r.storage.alarm));
      r.storage.alarm = null;
      await r.outbox().alarm();
    }
    t.mock.timers.setTime(end);
  };
  return r;
}
const occurrences = body => Number(body.summary.split(" ")[0]);

test("alerts are off unless explicitly enabled", async t => {
  const r = rig(t);
  for (const value of [undefined, "false", "TRUE"]) {
    r.env.NOTIFY_ALERTS = value;
    assert.equal(await r.send(login(), heartbeat()), 204);
  }
  await r.run(HOUR);
  assert.deepEqual([r.calls.length, r.state(), r.storage.alarm], [0, undefined, null]);
});

test("one message per kind in the confirmed-group contract, without event content", async t => {
  const r = rig(t);
  assert.equal(await r.send(login(), event("ssh_auth_success_password", { observed_ip: "192.0.2.10" }),
    event("auditd_change", { rule_key: "trigenys_ssh", result: "success", uid: 0, auid: 1000, count: 4 }), tamper(),
    event("falco_alert", { rule: "Terminal shell in container", priority: "warning", count: 3 }),
    event("falco_alert", { rule: "Quiet", priority: "notice", count: 9 }),
    event("crowdsec_alert", { scenario: "crowdsecurity/ssh-bf", observed_ip: "192.0.2.10", count: 5 }),
    event("ssh_auth_failure", { observed_ip: "192.0.2.10" })), 204);
  assert.equal(r.calls.length, 0, "Notify is never called while the sender waits");
  await r.run(MINUTE);
  assert.deepEqual(r.calls.map(c => [c.alert.code, c.alert.severity, occurrences(c.alert)]), [
    ["host.ssh_success", "warning", 2], ["host.change", "warning", 4], ["host.tamper", "critical", 1], ["host.falco", "critical", 3],
    ["host.crowdsec", "warning", 5]]);
  for (const call of r.calls) {
    assert.equal(call.method, "POST");
    assert.equal(call.redirect, "manual");
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(new URL(call.url).pathname, "/v1/alerts");
    assert.equal(call.headers["x-notify-receipt-mode"], "confirmed-group-v1");
    assert.match(call.headers["x-request-id"], /^[!-~]{1,128}$/);
    assert.deepEqual(Object.keys(call.alert), ["severity", "code", "summary", "events"]);
    assert.ok(call.alert.summary.length <= 500);
    assert.deepEqual(Object.keys(call.alert.events[0]), ["dedup_key", "ref"]);
    assert.match(call.alert.events[0].dedup_key, /^[A-Za-z0-9_.:@-]{1,160}$/);
    assert.match(call.alert.events[0].ref, /^[A-Za-z0-9-]{1,40}$/);
    assert.doesNotMatch(call.body, /192\.0\.2|trigenys_|Terminal shell|ssh-bf/);
  }
});

test("quiet batches are not even recorded", async t => {
  const r = rig(t);
  assert.equal(await r.send(event("ssh_auth_failure", { observed_ip: "192.0.2.10" })), 204);
  assert.equal(r.state(), undefined);
});

test("evidence is retained and acknowledged whatever Notify or the outbox do", async t => {
  const r = rig(t);
  r.answer = () => new Promise(() => {});
  assert.equal(await r.send(login(), heartbeat()), 204);
  assert.deepEqual([r.objects, r.calls.length], [1, 0]);
  for (const outbox of [undefined, { idFromName: () => { throw Error("secret detail"); } },
    { idFromName: n => n, get: () => ({ fetch: async () => new Response(null, { status: 500 }) }) }]) {
    r.env.HOST_ALERTS = outbox;
    assert.equal(await r.send(login()), 204);
  }
  assert.equal(r.objects, 4);
  assert.deepEqual(r.logged, Array(3).fill("alert not recorded"));
});

for (const [name, answer] of Object.entries(OUTAGES)) {
  test("Notify outage (" + name + "): kept, retried further apart, delivered once on return", async t => {
    const r = rig(t);
    r.answer = answer;
    await r.send(login());
    await r.run(HOUR);
    assert.equal(r.delivered.length, 0);
    assert.ok(r.calls.length >= 5 && r.calls.length <= 8, String(r.calls.length));
    assert.equal(new Set(r.calls.map(c => c.body)).size, 1, "same key and same bytes on every attempt");
    const gaps = r.calls.slice(1).map((c, i) => c.at - r.calls[i].at);
    assert.deepEqual(gaps, [...gaps].sort((a, b) => a - b));
    assert.ok(gaps[0] >= MINUTE && gaps.at(-1) <= 15 * MINUTE);
    r.answer = null;
    await r.run(HOUR);
    assert.equal(r.delivered.length, 1);
    assert.equal(r.state().kinds.ssh_success.sealed, null);
    assert.ok(r.logged.every(line => line === "alert not delivered, will retry"), r.logged.join());
  });
}

test("a reply lost after delivery does not send twice", async t => {
  const r = rig(t);
  r.answer = body => { r.accept(body); throw new TypeError("connection reset"); };
  await r.send(login());
  await r.run(0);
  r.answer = null;
  await r.run(HOUR);
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[0].body, r.calls[1].body);
  assert.equal(r.delivered.length, 1);
});

test("a send interrupted by a restart is repeated with the same key", async t => {
  const r = rig(t);
  r.answer = () => new Promise(() => {});
  await r.send(tamper());
  r.outbox().alarm(); // never returns: the object is evicted while waiting for Notify
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(r.calls.length, 1);
  r.answer = null;
  await r.outbox().alarm(); // the platform retries an alarm that did not complete
  assert.equal(r.calls[1].body, r.calls[0].body);
  assert.equal(r.delivered.length, 1);
});

test("a two-day outage keeps two messages per kind and loses no occurrence", async t => {
  const r = rig(t);
  r.answer = OUTAGES["503"];
  for (let i = 0; i < 150; i++) {
    await r.send(login());
    await r.run(20 * MINUTE);
  }
  assert.ok(JSON.stringify(r.state()).length < 8000);
  assert.ok(r.calls.length <= 4 * 50 + 5, String(r.calls.length));
  r.answer = null;
  await r.run(HOUR);
  assert.equal(r.delivered.length, 2);
  assert.equal(r.delivered.reduce((sum, body) => sum + occurrences(body), 0), 150);
});

test("events arriving while one is unconfirmed, even during the request, go in the next message", async t => {
  const r = rig(t);
  r.answer = async body => { r.answer = null; await r.send(login()); return r.accept(body); };
  await r.send(login());
  await r.run(HOUR);
  assert.deepEqual(r.delivered.map(occurrences), [1, 1]);
});

test("after a delivery, later events wait for the grouping interval instead of being dropped", async t => {
  const r = rig(t);
  await r.send(login());
  await r.run(MINUTE);
  await r.send(login());
  await r.send(login());
  await r.run(13 * MINUTE);
  assert.equal(r.delivered.length, 1);
  await r.run(2 * MINUTE);
  assert.deepEqual(r.delivered.map(occurrences), [1, 2]);
});

test("CrowdSec detections: the first is sent at once, the next ones hourly in one message, none lost in an outage", async t => {
  const r = rig(t);
  const scan = () => event("crowdsec_alert", { scenario: "crowdsecurity/ssh-bf", observed_ip: "192.0.2.10", count: 1 });
  await r.send(scan());
  await r.run(MINUTE);
  assert.deepEqual(r.delivered.map(occurrences), [1]);
  for (let i = 0; i < 40; i++) await r.send(scan());
  await r.run(58 * MINUTE);
  assert.equal(r.delivered.length, 1);
  await r.run(2 * MINUTE);
  assert.deepEqual(r.delivered.map(occurrences), [1, 40]);
  r.answer = OUTAGES["503"];
  await r.send(scan());
  await r.run(5 * HOUR);
  assert.equal(r.delivered.length, 2);
  r.answer = null;
  await r.run(HOUR);
  assert.deepEqual(r.delivered.map(occurrences), [1, 40, 1]);
});

test("a batch sent again by its sender is counted once", async t => {
  const r = rig(t);
  const batch = login();
  await r.send(batch);
  await r.send(batch);
  await r.run(HOUR);
  assert.deepEqual(r.delivered.map(occurrences), [1]);
});

test("Notify asking to wait is obeyed with the same message", async t => {
  const r = rig(t);
  r.answer = body => { r.answer = null; return receipt(body.events, "waiting", { retry_after_s: 240 }); };
  await r.send(login());
  await r.run(HOUR);
  assert.equal(r.calls[1].at - r.calls[0].at, 4 * MINUTE);
  assert.equal(r.calls[1].body, r.calls[0].body);
  assert.deepEqual([r.delivered.length, r.logged.length], [1, 0]);
});

for (const status of [400, 401, 403, 404]) {
  test("refusal " + status + " is visible, not retried in a loop, and the alert is kept", async t => {
    const r = rig(t);
    r.answer = reply(status);
    await r.send(login());
    await r.run(24 * HOUR);
    assert.equal(r.calls.length, 5);
    assert.deepEqual(r.logged, Array(5).fill("alert refused by Notify, kept"));
    r.answer = null;
    await r.run(6 * HOUR);
    assert.deepEqual(r.delivered.map(occurrences), [1]);
  });
}

test("without a usable caller token nothing is requested and the alert is kept", async t => {
  const r = rig(t);
  delete r.env.NOTIFY_CALLER_TOKEN;
  await r.send(login());
  await r.run(HOUR);
  assert.equal(r.calls.length, 0);
  r.env.NOTIFY_CALLER_TOKEN = "t".repeat(48);
  await r.run(6 * HOUR);
  assert.equal(r.delivered.length, 1);
});

for (const state of ["unresolved", "conflict"]) {
  test("a receipt stuck as " + state + " is released, announced, and does not swallow later events", async t => {
    const r = rig(t);
    let stuck;
    r.answer = body => {
      stuck ??= body.events[0].dedup_key;
      return body.events[0].dedup_key === stuck ? receipt(body.events, state) : r.accept(body);
    };
    await r.send(login());
    await r.run(10 * MINUTE);
    await r.send(login());
    await r.run(2 * HOUR);
    assert.ok(r.logged.includes("alert outcome unknown, not resent"));
    assert.equal(r.delivered.length, 1);
    assert.match(r.delivered[0].summary, /^1 successful .*1 earlier .* without confirmed delivery\.$/);
    assert.notEqual(r.delivered[0].events[0].dedup_key, stuck);
    assert.equal(r.state().kinds.ssh_success.unconfirmed, 0);
    assert.ok(r.calls.filter(c => c.alert.events[0].dedup_key === stuck).length <= 7);
  });
}

test("Telegram outcomes that stay unknown do not produce endless follow-ups", async t => {
  const r = rig(t);
  r.answer = body => receipt(body.events, "unresolved");
  await r.send(login());
  await r.run(24 * HOUR);
  assert.equal(new Set(r.calls.map(c => c.alert.events[0].dedup_key)).size, 2);
  assert.equal(r.storage.alarm, null);
  assert.equal(r.state().kinds.ssh_success.unconfirmed, 1);
});

test("silence: after ten minutes without heartbeat, repeated hourly, quiet while heartbeats arrive", async t => {
  const r = rig(t);
  for (let i = 0; i < 30; i++) {
    await r.send(heartbeat());
    await r.run(MINUTE);
  }
  assert.equal(r.calls.length, 0);
  await r.run(8 * MINUTE);
  assert.equal(r.calls.length, 0);
  await r.run(MINUTE);
  assert.deepEqual(r.calls.map(c => [c.alert.code, c.alert.severity]), [["host.silent", "critical"]]);
  await r.run(2 * HOUR);
  assert.equal(r.delivered.length, 3);
});

test("silence during a Notify outage gives one message on return", async t => {
  const r = rig(t);
  r.answer = OUTAGES.network;
  await r.send(heartbeat());
  await r.run(5 * HOUR);
  await r.send(heartbeat());
  r.answer = null;
  await r.run(15 * MINUTE);
  assert.deepEqual(r.delivered.map(b => [b.code, occurrences(b)]), [["host.silent", 1]]);
});

test("disabled with alerts pending: kept and unsent, silence disarmed, sent after reactivation", async t => {
  const r = rig(t);
  r.answer = OUTAGES["503"];
  await r.send(login(), heartbeat());
  await r.run(MINUTE);
  r.env.NOTIFY_ALERTS = "false";
  await r.run(24 * HOUR);
  assert.deepEqual([r.delivered.length, r.storage.alarm, r.state().silenceAt], [0, null, null]);
  r.env.NOTIFY_ALERTS = "true";
  r.answer = null;
  await r.send(heartbeat());
  await r.run(MINUTE);
  assert.deepEqual(r.delivered.map(b => b.code), ["host.ssh_success"]);
});

const health = (agent, state = "ok", at = Date.now()) =>
  event("agent_health", { source_timestamp: new Date(at).toISOString(), agent, state });
const codes = bodies => bodies.map(b => b.code);

/** The host as it lives: a heartbeat every minute and, every five, one report per agent that still reports. */
async function live(r, minutes, states = { auditd: "ok", crowdsec: "ok", vector: "ok", falco: "ok" }) {
  for (let i = 0; i < minutes; i++) {
    const reports = i % 5 ? [] : Object.entries(states).map(([agent, state]) => health(agent, state));
    assert.equal(await r.send(heartbeat(), ...reports), 204);
    await r.run(MINUTE);
  }
}

for (const state of ["stopped", "disabled", "rules_changed", "events_lost", "no_activity", "unknown"]) {
  test("agent " + state + ": one alert for the outage, one for the recovery, that agent only", async t => {
    const r = rig(t);
    await live(r, 30);
    assert.equal(r.calls.length, 0);
    await live(r, 120, { auditd: "ok", crowdsec: "ok", vector: "ok", falco: state });
    assert.deepEqual(r.delivered.map(b => [b.code, b.severity]), [["host.agent_falco", "critical"]]);
    assert.match(r.delivered[0].summary,
      new RegExp("^1 falco failure\\(s\\): stopped, neutralised or no report since [0-9T:.-]+Z\\. Last state: " + state + "\\.$"));
    await live(r, 120);
    assert.deepEqual(r.delivered.map(b => [b.code, b.severity]),
      [["host.agent_falco", "critical"], ["host.agent_falco_restored", "warning"]]);
    assert.ok(!Object.keys(r.state().kinds).some(kind => kind.startsWith("agent_")), "unknown to a previous version");
  });
}

test("agent whose reports stop while the host is heard: one alert after fifteen minutes, then its recovery", async t => {
  const r = rig(t);
  await live(r, 11);
  await live(r, 5, { auditd: "ok", crowdsec: "ok", vector: "ok" });
  assert.equal(r.calls.length, 0);
  await live(r, 120, { auditd: "ok", crowdsec: "ok", vector: "ok" });
  assert.deepEqual(codes(r.delivered), ["host.agent_falco"]);
  assert.match(r.delivered[0].summary, /Last state: no report\.$/);
  await live(r, 30);
  assert.deepEqual(codes(r.delivered), ["host.agent_falco", "host.agent_falco_restored"]);
});

test("a silent host is told once for the host, never once per agent", async t => {
  const r = rig(t);
  await live(r, 30);
  await r.run(3 * HOUR);
  assert.deepEqual([...new Set(codes(r.delivered))], ["host.silent"]);
  const silences = r.delivered.length;
  // Back again, the agents a little later than the heartbeat: still nothing about them.
  await live(r, 10, {});
  await live(r, 60);
  assert.equal(r.delivered.length, silences);
  await r.run(HOUR);
  await live(r, 30, { auditd: "ok" });
  assert.deepEqual([...new Set(codes(r.delivered))].sort(),
    ["host.agent_crowdsec", "host.agent_falco", "host.agent_vector", "host.silent"]);
});

test("a report delivered late does not contradict a newer one, and a batch is judged in time order", async t => {
  const r = rig(t);
  await r.send(heartbeat(), health("auditd"));
  await r.run(5 * MINUTE);
  await r.send(heartbeat(), health("auditd"));
  await r.send(health("auditd", "stopped", START + 2 * MINUTE));
  await r.run(MINUTE);
  assert.equal(r.calls.length, 0);
  await r.send(heartbeat(), health("auditd", "ok"), health("auditd", "disabled", Date.now() - 1000));
  await r.run(MINUTE);
  assert.deepEqual(codes(r.delivered), ["host.agent_auditd", "host.agent_auditd_restored"]);
});

test("agent watch: off by default, disarmed when disabled, armed again by the next report", async t => {
  const r = rig(t);
  r.env.NOTIFY_ALERTS = undefined;
  await r.send(heartbeat(), health("falco", "stopped"));
  assert.deepEqual([r.state(), r.storage.alarm], [undefined, null]);
  r.env.NOTIFY_ALERTS = "true";
  await live(r, 6);
  r.env.NOTIFY_ALERTS = "false";
  await r.run(HOUR);
  assert.deepEqual([r.calls.length, r.state().agents, r.storage.alarm], [0, {}, null]);
  r.env.NOTIFY_ALERTS = "true";
  await live(r, 1, { falco: "stopped" });
  assert.deepEqual(codes(r.delivered), ["host.agent_falco"]);
});

test("a record stored by the previous version gains the agent watch and keeps its pending alerts", async t => {
  const r = rig(t);
  await r.storage.put("state", { silenceAt: null, seen: [], kinds: { tamper:
    { pending: { count: 2, since: START }, sealed: null, attempts: 0, due: 0, unconfirmed: 0 } } });
  await r.send(heartbeat(), health("vector", "rules_changed"));
  await r.run(MINUTE);
  assert.deepEqual(codes(r.delivered), ["host.tamper", "host.agent_vector"]);
});
