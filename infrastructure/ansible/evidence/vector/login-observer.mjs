// Separate R2 notification + sanitized dispatch queues; no heartbeat coupling.
import {verifyStoredBatch} from "./heartbeat-observer.mjs";
const TYPES = new Set(["ssh_auth_success_password","ssh_auth_success_interactive"]);
const HEX = /^[a-f0-9]{64}$/;
const REF = /^[a-f0-9]{4}(?:-[a-f0-9]{4}){2}$/;
const DELAYED = 300000;
/** 1, 2, 4, 8, then 15 minutes: 90 retries cover about 21 h 45, inside the 24 h retention of the free plan. */
export const retryDelay = attempts => Math.min(900, 60 * 2 ** (Math.max(1, attempts || 1) - 1));
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,"0")).join("");
const hash = async text=>hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text)));
const summaries = {
  ssh_auth_success_password:"Connexion SSH par mot de passe réussie. Vérifier immédiatement les preuves et la politique SSH.",
  ssh_auth_success_interactive:"Connexion SSH interactive réussie. Vérifier immédiatement les preuves et la politique SSH."
};
export async function classify(message, env) {
  const {events, received} = await verifyStoredBatch(message,env);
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
export async function deliver(alert,env,request=fetch) {
  if (!alert||Object.keys(alert).length!==5||alert.version!==1||
      typeof alert.id!=="string"||!HEX.test(alert.id)||!TYPES.has(alert.code)||
      typeof alert.ref!=="string"||!REF.test(alert.ref)||typeof alert.delayed!=="boolean") throw Error("invalid alert");
  if (env.NOTIFY_CONFIRMED_RECEIPTS_VERIFIED!=="true"||typeof env.NOTIFY_CALLER_TOKEN!=="string"||
      !/^[!-~]{32,256}$/.test(env.NOTIFY_CALLER_TOKEN)) throw Error("Notify not qualified");
  const url=notifyUrl(env.NOTIFY_ALERT_URL);
  const id="secops-login-v1:"+alert.id;
  const response=await request(url,{
    method:"POST",redirect:"manual",signal:AbortSignal.timeout(15000),
    headers:{"content-type":"application/json",authorization:"Bearer "+env.NOTIFY_CALLER_TOKEN,
      "x-request-id":id,"x-notify-receipt-mode":"confirmed-v1"},
    body:JSON.stringify({severity:"critical",code:alert.code,summary:summaries[alert.code]+(alert.delayed?" Événement ancien, transmis en retard.":"")+" Référence "+alert.ref+".",dedup_key:id})
  });
  // Only the opt-in versioned durable receipt counts, not a legacy 202 or a suppressed 200.
  if(response.status!==202||response.headers.get("x-notify-receipt-mode")!=="confirmed-v1"){
    if(response.body) await response.body.cancel();
    throw Error("confirmed alert receipt unavailable");
  }
  const receipt=await response.json();
  if(receipt?.state!=="sent") throw Error("invalid alert receipt");
}
export async function consume(batch,env,{request=fetch}={}) {
  if (!env.LOGIN_OBJECT_QUEUE||!env.LOGIN_DISPATCH_QUEUE||env.LOGIN_OBJECT_QUEUE===env.LOGIN_DISPATCH_QUEUE||
      ![env.LOGIN_OBJECT_QUEUE,env.LOGIN_DISPATCH_QUEUE].includes(batch.queue)) throw Error("unexpected queue");
  for(const msg of batch.messages) {
    try {
      if(batch.queue===env.LOGIN_OBJECT_QUEUE) {
        const alerts=await classify(msg.body,env);
        if(alerts.length) await env.LOGIN_ALERTS.sendBatch(alerts.map(body=>({body,contentType:"json"})));
      } else { await deliver(msg.body,env,request); }
      msg.ack();
    } catch {msg.retry({delaySeconds:retryDelay(msg.attempts)});}
  }
}
export default {async queue(batch,env){await consume(batch,env);}};
