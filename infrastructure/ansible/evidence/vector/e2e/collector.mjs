// Offline stand-in for the deployed collector: the real worker.mjs over plain HTTP
// with an in-memory bucket. Exits 0 once exactly the expected events are retained.
// Usage: collector.mjs <worker.mjs> [previous-worker.mjs]
// With a previous Worker, it answers first and is replaced after two refusals.
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

if (!crypto.subtle.timingSafeEqual) {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", { value: (a, b) =>
    timingSafeEqual(Buffer.from(a), Buffer.from(b)) });
}
const load = async path => (await import(pathToFileURL(resolve(path)))).default;
const [currentPath, previousPath] = process.argv.slice(2);
const current = await load(currentPath);
let active = previousPath ? await load(previousPath) : current;
let refused = 0;
const objects = new Map(), events = [];
const env = {
  SECOPS_SOURCE_ID: "synthetic-e2e", SECOPS_INGEST_TOKEN: "a".repeat(64),
  EVIDENCE: {
    async put(key, value, options) {
      if (objects.has(key)) return null;
      const bytes = Uint8Array.from(value);
      const object = { size: bytes.length, bytes, customMetadata: options.customMetadata };
      objects.set(key, object);
      for (const line of new TextDecoder().decode(bytes).trim().split("\n")) {
        if (!required) console.log("stored " + line);
        events.push(JSON.parse(line));
      }
      return object;
    },
    async get(key) {
      const object = objects.get(key);
      return object ? { ...object, arrayBuffer: async () => object.bytes.buffer } : null;
    }
  }
};

// Everything except the event identity and time, one line per retained event.
const summary = ({ source_id, source_timestamp, event_id, ...rest }) => JSON.stringify(rest);
const SSH = [
  { event_type: "ssh_auth_success_password", observed_ip: "192.0.2.21" },
  { event_type: "ssh_auth_failure", observed_ip: "192.0.2.22" }
];
const HOST = [
  { event_type: "auditd_change", rule_key: "trigenys_identity", result: "success", uid: 0, auid: 1000, count: 3 },
  { event_type: "auditd_change", rule_key: "trigenys_authkeys", result: "failed", uid: 1001, auid: -1, count: 1 },
  { event_type: "auditd_tamper", action: "rule_removed", result: "success", auid: 1000, count: 1 },
  { event_type: "crowdsec_alert", scenario: "crowdsecurity/ssh-bf", observed_ip: "203.0.113.5", count: 1 },
  { event_type: "falco_alert", rule: "Terminal shell in container", priority: "warning", count: 1 }
];
const AGENT = [{ event_type: "agent_health", agent: "falco", state: "rules_changed" }];
// SOURCES=ssh is used with a sender that has no host channel, AGENTS=no with one
// that does not forward agent health. REQUIRE replaces the synthetic expectation on
// a live journal: a list of "type:rule_key|action".
const required = process.env.REQUIRE?.split(",");
const expected = [...SSH, ...(process.env.SOURCES === "ssh" ? [] : HOST),
  ...(process.env.AGENTS === "no" ? [] : AGENT)].map(summary).sort();

const label = e => `${e.event_type}:${e.rule_key ?? e.action ?? ""}`;
const missing = () => required.filter(name => !events.some(e => label(e) === name));
function finish() {
  if (required) {
    if (missing().length) return;
    console.log(`passed: ${required.join(" ")} retained from the live journal`);
    process.exit(0);
  }
  const observed = events.filter(e => e.event_type !== "heartbeat");
  if (observed.length < expected.length || !events.some(e => e.event_type === "heartbeat")) return;
  assert.deepEqual(observed.map(summary).sort(), expected);
  assert.ok(!JSON.stringify(events).includes("SYNTHETIC"), "raw content left the host");
  assert.ok(events.every(e => e.source_id === "synthetic-e2e"));
  if (previousPath) assert.ok(refused >= 2, "the previous Worker never refused a host batch");
  console.log(`passed: ${observed.length} events, ${refused} refusals before the upgrade`);
  process.exit(0);
}

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const answer = await active.fetch(new Request("https://collector.invalid" + request.url, {
    method: request.method, headers: request.headers,
    body: chunks.length ? Buffer.concat(chunks) : undefined
  }), env, { waitUntil() {} });
  if (answer.status !== 204) console.log("answered " + answer.status);
  if (answer.status === 400 && previousPath && ++refused >= 2) active = current;
  response.writeHead(answer.status).end();
  response.on("finish", () => setTimeout(finish, 500));
}).listen(8787, process.env.LISTEN ?? "0.0.0.0", () => console.log("listening"));
setTimeout(() => {
  console.log(`timeout: ${events.length} events retained` +
    (required ? `, missing ${missing().join(" ")}, seen ${[...new Set(events.map(label))].join(" ")}` : ""));
  process.exit(1);
}, Number(process.env.TIMEOUT_MS ?? 240000));
