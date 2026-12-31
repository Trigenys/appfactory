// fanout() runs in presence-worker.mjs; the default export only consumes the sanitized dispatch queue, without R2 access.
const TYPES = new Set(["ssh_auth_success_password","ssh_auth_success_interactive"]);
const HEX = /^[a-f0-9]{64}$/;
const REF = /^[a-f0-9]{4}(?:-[a-f0-9]{4}){2}$/;
const DELAYED = 300000;
const PREFIX = "secops-login-v1:";
const MODE = "confirmed-group-v1";
/** 1, 2, 4, 8, then 15 minutes: 90 retries cover about 21 h 45, inside the 24 h retention of the free plan. */
export const retryDelay = attempts => Math.min(900, 60 * 2 ** (Math.max(1, attempts || 1) - 1));
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,"0")).join("");
const hash = async text=>hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text)));
const summaries = {
  ssh_auth_success_password:"Connexion SSH par mot de passe réussie. Vérifier immédiatement les preuves et la politique SSH.",
  ssh_auth_success_interactive:"Connexion SSH interactive réussie. Vérifier immédiatement les preuves et la politique SSH."
};
export async function classify({events, received}) {
  const alerts = new Map();
  for(const e of events) {
    if (!TYPES.has(e.event_type)) continue;
    if (typeof e.event_id!=="string"||!HEX.test(e.event_id)) throw Error("invalid event id");
    const id = await hash(JSON.stringify(["secops-login-v1", e.source_id, e.event_id]));
    if (alerts.has(id)&&alerts.get(id).code!==e.event_type) throw Error("conflicting event type");
    // Opaque journal hash, grouped so that Notify's phone masking never alters it.
    const ref = e.event_id.slice(0,12).match(/.{4}/g).join("-");
    alerts.set(id,{version:1,id,code:e.event_type,ref,delayed:!(received-Date.parse(e.source_timestamp)<=DELAYED)});
  }
  return [...alerts.values()];
}
function notifyUrl(value) {
  const u=new URL(value);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash||u.pathname!=="/v1/alerts") throw Error("invalid Notify endpoint");
  return u.href;
}
function valid(alert) {
  return Boolean(alert)&&Object.keys(alert).length===5&&alert.version===1&&
    typeof alert.id==="string"&&HEX.test(alert.id)&&TYPES.has(alert.code)&&
    typeof alert.ref==="string"&&REF.test(alert.ref)&&typeof alert.delayed==="boolean";
}
const STATES = new Set(["sent","waiting","unresolved","conflict"]);
/** Sends the alerts of one code as one message. Returns the durable receipt of each event, never a receipt for the group. */
export async function deliver(alerts,env,request=fetch) {
  if (!alerts.length||!alerts.every(a=>valid(a)&&a.code===alerts[0].code)) throw Error("invalid alert");
  if (env.NOTIFY_CONFIRMED_RECEIPTS_VERIFIED!=="true"||typeof env.NOTIFY_CALLER_TOKEN!=="string"||
      !/^[!-~]{32,256}$/.test(env.NOTIFY_CALLER_TOKEN)) throw Error("Notify not qualified");
  const url=notifyUrl(env.NOTIFY_ALERT_URL);
  const late=alerts.some(a=>a.delayed)?(alerts.length>1?" Événements anciens dans ce groupe, transmis en retard.":" Événement ancien, transmis en retard."):"";
  // The queue can hold the same alert twice: one entry per event.
  const events=[...new Map(alerts.map(a=>[a.id,{dedup_key:PREFIX+a.id,ref:a.ref}])).values()];
  const response=await request(url,{
    method:"POST",redirect:"manual",signal:AbortSignal.timeout(15000),
    headers:{"content-type":"application/json",authorization:"Bearer "+env.NOTIFY_CALLER_TOKEN,
      "x-request-id":"secops-login-group:"+crypto.randomUUID(),"x-notify-receipt-mode":MODE},
    body:JSON.stringify({severity:"critical",code:alerts[0].code,summary:summaries[alerts[0].code]+late,events})
  });
  // Only the opt-in versioned durable receipts count, not a legacy 202 or a suppressed 200.
  if(response.status!==200||response.headers.get("x-notify-receipt-mode")!==MODE){
    if(response.body) await response.body.cancel();
    throw Error("confirmed alert receipt unavailable");
  }
  const receipt=await response.json();
  const states=new Map((Array.isArray(receipt?.events)?receipt.events:[]).map(e=>[e?.dedup_key,e?.state]));
  if(!events.every(e=>STATES.has(states.get(e.dedup_key)))) throw Error("invalid alert receipt");
  const wait=receipt.retry_after_s;
  return {state:alert=>states.get(PREFIX+alert.id),wait:Number.isSafeInteger(wait)&&wait>0?Math.min(wait,900):null};
}
/** Input: the result of verifyStoredBatch. A replay sends the same IDs again; Notify removes the duplicates. */
export async function fanout(stored,env) {
  const alerts=await classify(stored);
  if(alerts.length) await env.LOGIN_ALERTS.sendBatch(alerts.map(body=>({body,contentType:"json"})));
}
export async function consume(batch,env,{request=fetch}={}) {
  if (!env.LOGIN_DISPATCH_QUEUE||batch.queue!==env.LOGIN_DISPATCH_QUEUE) throw Error("unexpected queue");
  const later=(msg,delaySeconds=retryDelay(msg.attempts))=>msg.retry({delaySeconds});
  const groups=new Map();
  for(const msg of batch.messages) {
    if(!valid(msg.body)) { later(msg); continue; }
    if(!groups.has(msg.body.code)) groups.set(msg.body.code,[]);
    groups.get(msg.body.code).push(msg);
  }
  for(const group of groups.values()) {
    let result;
    try { result=await deliver(group.map(m=>m.body),env,request); }
    catch { group.forEach(m=>later(m)); continue; }
    for(const msg of group) {
      const state=result.state(msg.body);
      if(state==="sent") msg.ack();
      // Waiting = the five-minute interval or a Telegram backoff: come back when Notify says so.
      else if(state==="waiting"&&result.wait) later(msg,result.wait);
      else later(msg);
    }
  }
}
export default {async queue(batch,env){await consume(batch,env);}};
