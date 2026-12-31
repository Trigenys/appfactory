// Confirmed receipts of Trigenys Notify (POST /v1/alerts, one durable receipt per event), shared by the SSH login
// observer and the host alerts of the ingestion Worker.
const MODE = "confirmed-group-v1";
const STATES = new Set(["sent","waiting","unresolved","conflict"]);
/** 1, 2, 4, 8, then 15 minutes: 90 retries cover about 21 h 45, inside the 24 h retention of the free plan. */
export const retryDelay = attempts => Math.min(900, 60 * 2 ** (Math.max(1, attempts || 1) - 1));
/**
 * message: {severity, code, summary, events: [{dedup_key, ref}]}. Returns the state of each event, never of the group.
 * Throws when there is no usable receipt; the error carries the HTTP status and Retry-After of a reply that was not one.
 */
export async function sendGroup({url,token,requestId,message,request=fetch}) {
  const response=await request(url,{
    method:"POST",redirect:"manual",signal:AbortSignal.timeout(15000),
    headers:{"content-type":"application/json",authorization:"Bearer "+token,"x-request-id":requestId,"x-notify-receipt-mode":MODE},
    body:JSON.stringify(message)
  });
  // Only the opt-in versioned durable receipts count, not a legacy 202 or a suppressed 200.
  if(response.status!==200||response.headers.get("x-notify-receipt-mode")!==MODE){
    if(response.body) await response.body.cancel();
    throw Object.assign(Error("confirmed alert receipt unavailable"),
      {status:response.status,retryAfter:Number(response.headers.get("retry-after"))});
  }
  const receipt=await response.json();
  const states=new Map((Array.isArray(receipt?.events)?receipt.events:[]).map(e=>[e?.dedup_key,e?.state]));
  if(!message.events.every(e=>STATES.has(states.get(e.dedup_key)))) throw Error("invalid alert receipt");
  const wait=receipt.retry_after_s;
  return {states,wait:Number.isSafeInteger(wait)&&wait>0?Math.min(wait,900):null};
}
