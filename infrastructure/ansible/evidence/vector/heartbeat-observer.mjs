// Queue-only observer. No ingress, evidence mutation, or notification payload.
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const HEX = /^[a-f0-9]{64}$/;
const MAX_BYTES = 131072;
const MAX_AGE = 90000;
const FUTURE = 10000;
const TYPES = new Set(["heartbeat","ssh_auth_success","ssh_auth_success_password","ssh_auth_success_interactive","ssh_auth_failure","ssh_other"]);
const FIELDS = ["source_id","source_timestamp","event_id","event_type","observed_ip"];
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/;
const PING = /^https:\/\/hc-ping\.com\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fresh = (value, now) => Number.isFinite(value) && value >= now - MAX_AGE && value <= now + FUTURE;
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("");
const invalid = () => { throw Error("invalid evidence or configuration"); };
/**
 * Healthchecks also answers 200 for a deleted or rate-limited check: only the exact body "OK" counts.
 * redirect "error" throws before any network I/O on Workers compatibility dates before 2026-12-22;
 * "manual" works on all of them, and a redirect status is refused below without being followed.
 */
export async function ping(url, {fail=false, request=fetch}={}) {
  if (!PING.test(url ?? "")) invalid();
  const response = await request(fail ? url + "/fail" : url, {
    method:"POST", redirect:"manual", signal:AbortSignal.timeout(5000)
  });
  if (response.status !== 200) { await response.body?.cancel(); throw Error("ping refused"); }
  if ((await response.text()).trim() !== "OK") throw Error("ping not accounted for");
}
export async function verifyStoredBatch(message, env) {
  if (typeof env.SECOPS_SOURCE_ID !== "string" || !ID.test(env.SECOPS_SOURCE_ID) ||
      !env.SECOPS_BUCKET_NAME || !env.EVIDENCE) invalid();
  const source = env.SECOPS_SOURCE_ID;
  const prefix = "evidence/v1/" + source + "/";
  const key = message?.object?.key;
  if (message?.bucket !== env.SECOPS_BUCKET_NAME || message.action !== "PutObject" ||
      typeof key !== "string" || !key.startsWith(prefix) ||
      !HEX.test(key.slice(prefix.length, -6)) || !key.endsWith(".jsonl")) invalid();
  const expected = key.slice(prefix.length, -6);
  const obj = await env.EVIDENCE.get(key);
  if (!obj || !Number.isInteger(obj.size) || obj.size < 1 || obj.size > MAX_BYTES ||
      obj.customMetadata?.sha256 !== expected) invalid();
  const bytes = await obj.arrayBuffer();
  if (bytes.byteLength !== obj.size || hex(await crypto.subtle.digest("SHA-256", bytes)) !== expected) invalid();
  const received = Date.parse(obj.customMetadata.received_at);
  const uploaded = new Date(obj.uploaded).getTime();
  const raw = new TextDecoder("utf-8",{fatal:true}).decode(bytes);
  if (!raw.endsWith("\n")) invalid();
  const lines = raw.slice(0,-1).split("\n");
  if (!lines.length || lines.length > 100) invalid();
  const events = [];
  for (const line of lines) {
    const e = JSON.parse(line);
    if (!e || Object.keys(e).length !== FIELDS.length || !FIELDS.every(k=>Object.hasOwn(e,k)) ||
        e.source_id !== source || !HEX.test(e.event_id ?? "") || !TYPES.has(e.event_type) ||
        typeof e.observed_ip !== "string" || typeof e.source_timestamp !== "string" ||
        !TIME.test(e.source_timestamp) || !Number.isFinite(Date.parse(e.source_timestamp))) invalid();
    if (e.event_type === "heartbeat") {
      if (e.observed_ip !== "") invalid();

    }
    events.push(e);
  }
  return {events, received, uploaded};
}
export async function inspect(message, env, clock = Date.now) {
  if (!PING.test(env.HEARTBEAT_PING_URL ?? "")) invalid();
  const {events, received, uploaded} = await verifyStoredBatch(message, env);
  const now = clock();
  let newest = -Infinity;
  for (const e of events) {
    const ts = Date.parse(e.source_timestamp);
    if (e.event_type === "heartbeat" && fresh(ts, now)) newest = Math.max(newest, ts);
  }
  // Delayed/replayed objects never extend health beyond the bounded freshness window.
  return { eligible: fresh(received,now) && fresh(uploaded,now) && fresh(newest,now),
    expires: Math.min(received, uploaded, newest) + MAX_AGE };
}
export async function consume(batch, env, {clock=Date.now, request=fetch}={}) {
  for (const msg of batch.messages) {
    try {
      const info = await inspect(msg.body,env,clock);
      if (info.eligible && clock() <= info.expires) {
        await ping(env.HEARTBEAT_PING_URL, {request});
      }
      msg.ack();
    } catch {
      // No object key, event, URL, secret or exception is logged.
      msg.retry({delaySeconds:15});
    }
  }
}
export default { async queue(batch,env) { await consume(batch,env); } };
