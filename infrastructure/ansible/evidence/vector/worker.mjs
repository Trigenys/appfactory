// SEC-04 ingestion only. No public read/list/delete, no real account configuration.
const MAX_BYTES = 131072;
const MAX_EVENTS = 100;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const HEX = /^[a-f0-9]{64}$/;
const TYPES = new Set(["ssh_auth_success", "ssh_auth_success_password", "ssh_auth_success_interactive", "ssh_auth_failure", "ssh_other", "heartbeat"]);
// Only these need an observer. Other batches, such as refused logins, are retained without any queue operation.
const OBSERVED = new Set(["heartbeat", "ssh_auth_success_password", "ssh_auth_success_interactive"]);
const SEND_ATTEMPTS = 3;
const FIELDS = ["source_id", "source_timestamp", "event_id", "event_type", "observed_ip"];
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

function event(value, source) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== FIELDS.length ||
      !FIELDS.every(k => Object.hasOwn(value, k))) throw new Error("schema");
  const { source_id, source_timestamp, event_id, event_type, observed_ip } = value;
  if (source_id !== source || typeof source_timestamp !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(source_timestamp) ||
      !Number.isFinite(Date.parse(source_timestamp)) ||
      typeof event_id !== "string" || !HEX.test(event_id) ||
      !TYPES.has(event_type) || !validIp(observed_ip) ||
      ((event_type === "heartbeat" || event_type === "ssh_other") && observed_ip !== "")) {
    throw new Error("schema");
  }
  // Fixed keys and order; never persist untrusted raw request JSON.
  return { source_id: source, source_timestamp, event_id, event_type, observed_ip };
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
  return {
    body: encoder.encode(events.map(e => JSON.stringify(e)).join("\n") + "\n"),
    observed: events.some(e => OBSERVED.has(e.event_type))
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
    catch (error) { return reply(error instanceof RangeError ? 413 : 400); }
    const { body, observed } = batch;
    const checksum = await digest(body);
    const key = "evidence/v1/" + env.SECOPS_SOURCE_ID + "/" + hex(checksum) + ".jsonl";
    // 204 is emitted only after durable R2 success or verified exact replay.
    // No response discloses object key, content, IP, raw exception or token.
    if (!await retained(env.EVIDENCE, key, body, checksum)) return reply(503);
    // Optional: without the binding, this Worker only retains evidence.
    if (env.OBJECT_QUEUE && observed) context.waitUntil(announce(env.OBJECT_QUEUE, env.SECOPS_BUCKET_NAME, key));
    return reply(204);
  }
};
