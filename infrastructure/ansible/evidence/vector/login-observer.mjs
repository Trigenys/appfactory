// fanout() runs in presence-worker.mjs; the default export only consumes the sanitized dispatch queue, without R2 access.
import {retryDelay,sendGroup} from "./notify-receipts.mjs";
export {retryDelay};
const TYPES = new Set(["ssh_auth_success_password","ssh_auth_success_interactive"]);
const HEX = /^[a-f0-9]{64}$/;
const REF = /^[a-f0-9]{4}(?:-[a-f0-9]{4}){2}$/;
const DELAYED = 300000;
const PREFIX = "secops-login-v1:";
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
/** Sends the alerts of one code as one message. Returns the durable receipt of each event, never a receipt for the group. */
export async function deliver(alerts,env,request=fetch) {
  if (!alerts.length||!alerts.every(a=>valid(a)&&a.code===alerts[0].code)) throw Error("invalid alert");
  if (env.NOTIFY_CONFIRMED_RECEIPTS_VERIFIED!=="true"||typeof env.NOTIFY_CALLER_TOKEN!=="string"||
      !/^[!-~]{32,256}$/.test(env.NOTIFY_CALLER_TOKEN)) throw Error("Notify not qualified");
  const url=notifyUrl(env.NOTIFY_ALERT_URL);
  const late=alerts.some(a=>a.delayed)?(alerts.length>1?" Événements anciens dans ce groupe, transmis en retard.":" Événement ancien, transmis en retard."):"";
  // The queue can hold the same alert twice: one entry per event.
  const events=[...new Map(alerts.map(a=>[a.id,{dedup_key:PREFIX+a.id,ref:a.ref}])).values()];
  const {states,wait}=await sendGroup({url,token:env.NOTIFY_CALLER_TOKEN,request,
    requestId:"secops-login-group:"+crypto.randomUUID(),
    message:{severity:"critical",code:alerts[0].code,summary:summaries[alerts[0].code]+late,events}});
  return {state:alert=>states.get(PREFIX+alert.id),wait};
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
