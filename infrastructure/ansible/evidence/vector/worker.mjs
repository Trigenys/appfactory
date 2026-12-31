// SEC-04 ingestion only. No public read/list/delete, no real account configuration.
const MAX_BYTES = 131072;
const MAX_EVENTS = 100;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const HEX = /^[a-f0-9]{64}$/;
const SSH_TYPES = ["ssh_auth_success", "ssh_auth_success_password", "ssh_auth_success_interactive", "ssh_auth_failure", "ssh_other", "heartbeat"];
// Only these need an observer. Other batches, such as refused logins, are retained without any queue operation.
const OBSERVED = new Set(["heartbeat", "ssh_auth_success_password", "ssh_auth_success_interactive"]);
const SEND_ATTEMPTS = 3;
// Optional direct alerts through Trigenys Notify, off unless NOTIFY_ALERTS is "true". CrowdSec and refused logins are
// left out: they are frequent and already handled on the host.
const SILENCE_MS = 10 * 60000;
const REPEAT_MS = 60 * 60000;
const RETRY_MS = 60000;
const GROUP_MS = 15 * 60000;
const ALERTS = {
  ssh_success: ["warning", "successful SSH authentication(s)"],
  change: ["warning", "change(s) on watched accounts, keys, tasks, services or binaries"],
  tamper: ["critical", "change(s) of the audit rules or audit service"],
  falco: ["critical", "Falco runtime alert(s)"]
};
const QUIET_FALCO = new Set(["notice", "informational", "debug"]);
function alertKind(e) {
  if (e.event_type.startsWith("ssh_auth_success")) return "ssh_success";
  if (e.event_type === "auditd_change") return "change";
  if (e.event_type === "auditd_tamper") return "tamper";
  if (e.event_type === "falco_alert" && !QUIET_FALCO.has(e.priority)) return "falco";
}
const FIELDS = ["source_id", "source_timestamp", "event_id", "event_type"];
// Closed vocabularies. A new value is added here, and the Worker deployed, before any sender emits it.
const RULE_KEYS = new Set(["identity", "privilege", "ssh", "authkeys", "persistence", "preload", "profile",
  "modules", "binaries", "audit", "other"].map(key => "trigenys_" + key));
const TAMPER = new Set(["rule_removed", "audit_disabled", "auditd_stopped"]);
const PRIORITIES = new Set(["emergency", "alert", "critical", "error", "warning", "notice", "informational", "debug"]);
const SCENARIO = /^[A-Za-z0-9_.-]{1,64}(?:\/[A-Za-z0-9_.-]{1,64})?$/;
const FALCO_RULE = /^[A-Za-z0-9][A-Za-z0-9 _.,:()\/-]{0,127}$/;
const count = value => Number.isSafeInteger(value) && value >= 1 && value <= 1000000;
const account = value => Number.isSafeInteger(value) && value >= -1 && value < 4294967295; // -1: unset
const result = value => value === "success" || value === "failed";
const text = pattern => value => typeof value === "string" && pattern.test(value);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const reply = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const digest = async (data) => new Uint8Array(await crypto.subtle.digest("SHA-256", data));
const hex = (bytes) => Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");

async function authorized(header, token) {
  if (typeof token !== "string" || !HEX.test(token)) return false;
  const presented = /^Bearer ([a-f0-9]{64})$/.exec(header ?? "")?.[1];
  if (!presented) return false;
  const [a, b] = await Promise.all([digest(encoder.encode(presented)), digest(encoder.encode(token))]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function validIp(ip) {
  if (typeof ip !== "string" || ip.length > 45) return false;
  if (ip === "") return true;
  if (/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(ip)) {
    return ip.split(".").every(part => Number(part) <= 255 && String(Number(part)) === part);
  }
  if (!ip.includes(":") || !/^[A-Fa-f0-9:.]+$/.test(ip)) return false;
  try { return new URL("http://[" + ip + "]/").hostname.startsWith("["); }
  catch { return false; }
}

// Fields after the four common ones, in stored order. SSH records keep their original five-field bytes.
const SHAPES = new Map([
  ...SSH_TYPES.map(type => [type, {
    observed_ip: ip => validIp(ip) && (ip === "" || (type !== "heartbeat" && type !== "ssh_other"))
  }]),
  ["auditd_change", { rule_key: value => RULE_KEYS.has(value), result, uid: account, auid: account, count }],
  ["auditd_tamper", { action: value => TAMPER.has(value), result, auid: account, count }],
  ["crowdsec_alert", { scenario: text(SCENARIO), observed_ip: validIp, count }],
  ["falco_alert", { rule: text(FALCO_RULE), priority: value => PRIORITIES.has(value), count }]
]);

function event(value, source) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("schema");
  const { source_id, source_timestamp, event_id, event_type } = value;
  const shape = SHAPES.get(event_type);
  if (!shape) throw new Error("schema");
  const fields = [...FIELDS, ...Object.keys(shape)];
  if (Object.keys(value).length !== fields.length || !fields.every(k => Object.hasOwn(value, k))) throw new Error("schema");
  if (source_id !== source || typeof source_timestamp !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(source_timestamp) ||
      !Number.isFinite(Date.parse(source_timestamp)) ||
      typeof event_id !== "string" || !HEX.test(event_id) ||
      !Object.entries(shape).every(([name, valid]) => valid(value[name]))) {
    throw new Error("schema");
  }
  // Fixed keys and order; never persist untrusted raw request JSON.
  return Object.fromEntries(fields.map(name => [name, value[name]]));
}

async function boundedBody(request) {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BYTES)) {
    throw new RangeError("size");
  }
  if (!request.body) throw new Error("empty");
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BYTES);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > MAX_BYTES) {
        await reader.cancel();
        throw new RangeError("size");
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally { reader.releaseLock(); }
  if (!offset) throw new Error("empty");
  return decoder.decode(bytes.subarray(0, offset));
}

function canonicalBatch(body, source) {
  const lines = body.split("\n");
  if (lines.at(-1) === "") lines.pop(); // Vector may terminate its last line.
  if (!lines.length || lines.length > MAX_EVENTS) throw new Error("batch");
  const events = lines.map(line => event(JSON.parse(line), source));
  const alerts = {};
  for (const e of events) {
    const kind = alertKind(e);
    if (kind) alerts[kind] = (alerts[kind] ?? 0) + (e.count ?? 1);
  }
  return {
    body: encoder.encode(events.map(e => JSON.stringify(e)).join("\n") + "\n"),
    observed: events.some(e => OBSERVED.has(e.event_type)),
    heartbeat: events.some(e => e.event_type === "heartbeat"),
    alerts
  };
}

/**
 * Same message as an R2 object notification, so the consumer is unchanged. Runs after the evidence is retained and
 * never changes the reply: a queue outage must not stop the evidence. If it lasts, heartbeats are missing too and the
 * external monitor reports it.
 */
async function announce(queue, bucket, key) {
  for (let attempt = 1; attempt <= SEND_ATTEMPTS; attempt++) {
    try { return await queue.send({ bucket, action: "PutObject", object: { key } }); }
    catch { /* retried below; the exception is never logged */ }
  }
  console.error("observed batch not queued");
}

/**
 * Best effort: one message per kind and 15 minutes (Notify suppresses the same key). Never logs the token, the
 * content or the exception; the evidence is already retained when this runs.
 */
async function notify(env, kind, severity, summary) {
  const id = "host." + kind + ":" + env.SECOPS_SOURCE_ID + ":" + Math.floor(Date.now() / GROUP_MS);
  try {
    const response = await env.NOTIFY.fetch("https://notify/v1/alerts", {
      method: "POST",
      headers: { authorization: "Bearer " + env.NOTIFY_CALLER_TOKEN, "content-type": "application/json", "x-request-id": id },
      body: JSON.stringify({ severity, code: "host." + kind, summary, dedup_key: id }),
      signal: AbortSignal.timeout(10000)
    });
    if (response.ok) return true;
  } catch { /* reported below with a fixed text */ }
  console.error("alert not delivered");
  return false;
}

async function report(env, { alerts, heartbeat }) {
  if (heartbeat && env.SILENCE) {
    try { await env.SILENCE.get(env.SILENCE.idFromName(env.SECOPS_SOURCE_ID)).fetch("https://silence/"); }
    catch { console.error("silence watch not armed"); }
  }
  for (const [kind, occurrences] of Object.entries(alerts)) {
    const [severity, label] = ALERTS[kind];
    await notify(env, kind, severity, occurrences + " " + label + ". Later ones are grouped for 15 minutes.");
  }
}

/** Dead-man switch without a cron trigger: each heartbeat pushes the alarm back. Armed by the first heartbeat. */
export class HostSilence {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }
  async fetch() {
    await this.state.storage.setAlarm(Date.now() + SILENCE_MS);
    return reply(204);
  }
  async alarm() {
    if (this.env.NOTIFY_ALERTS !== "true") return;
    const sent = await notify(this.env, "silent", "critical", "No heartbeat from the monitored host for 10 minutes.");
    await this.state.storage.setAlarm(Date.now() + (sent ? REPEAT_MS : RETRY_MS));
  }
}

async function retained(bucket, key, body, checksum) {
  // Lock enforcement may precede conditional-write evaluation, so both null
  // and a thrown lock conflict can represent a successfully committed retry.
  try {
    const committed = await bucket.put(key, body, {
      onlyIf: new Headers({ "If-None-Match": "*" }),
      sha256: checksum.buffer,
      httpMetadata: { contentType: "application/x-ndjson" },
      customMetadata: { sha256: hex(checksum), received_at: new Date().toISOString() }
    });
    if (committed) return true;
  } catch { /* no ACK unless an exact committed object can be verified below */ }
  try {
    const previous = await bucket.get(key);
    if (!previous || previous.size !== body.byteLength ||
        previous.customMetadata?.sha256 !== hex(checksum)) {
      if (previous?.body) await previous.body.cancel();
      return false;
    }
    return hex(await digest(await previous.arrayBuffer())) === hex(checksum);
  } catch { return false; }
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.pathname !== "/v1/ingest" || url.search) return reply(404);
    if (request.method !== "POST") return reply(405);
    if (!env.EVIDENCE || typeof env.SECOPS_SOURCE_ID !== "string" ||
        !ID.test(env.SECOPS_SOURCE_ID) || typeof env.SECOPS_INGEST_TOKEN !== "string" ||
        !HEX.test(env.SECOPS_INGEST_TOKEN) ||
        (env.OBJECT_QUEUE && !env.SECOPS_BUCKET_NAME)) return reply(503);
    if (!await authorized(request.headers.get("authorization"), env.SECOPS_INGEST_TOKEN)) return reply(401);
    const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!["application/json", "application/x-ndjson", "application/ndjson"].includes(type) ||
        !["", "identity"].includes((request.headers.get("content-encoding") ?? "").toLowerCase())) return reply(415);
    let batch;
    try { batch = canonicalBatch(await boundedBody(request), env.SECOPS_SOURCE_ID); }
    catch (error) {
      // A sender ahead of this Worker must be visible to the operator: fixed text, no content.
      console.error("authenticated batch rejected");
      return reply(error instanceof RangeError ? 413 : 400);
    }
    const { body, observed } = batch;
    const checksum = await digest(body);
    const key = "evidence/v1/" + env.SECOPS_SOURCE_ID + "/" + hex(checksum) + ".jsonl";
    // 204 is emitted only after durable R2 success or verified exact replay.
    // No response discloses object key, content, IP, raw exception or token.
    if (!await retained(env.EVIDENCE, key, body, checksum)) return reply(503);
    // Optional: without the binding, this Worker only retains evidence.
    if (env.OBJECT_QUEUE && observed) context.waitUntil(announce(env.OBJECT_QUEUE, env.SECOPS_BUCKET_NAME, key));
    if (env.NOTIFY_ALERTS === "true") context.waitUntil(report(env, batch));
    return reply(204);
  }
};
