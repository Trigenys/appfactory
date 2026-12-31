import {test} from "node:test";
import assert from "node:assert/strict";
import {ping} from "./heartbeat-observer.mjs";
import {observe} from "./presence-worker.mjs";
const now=Date.parse("2026-01-01T00:00:00Z"), ts=t=>new Date(t).toISOString();
const event=(kind="heartbeat",time=now)=>({source_id:"fixture",source_timestamp:ts(time),event_id:"a".repeat(64),event_type:kind,observed_ip:""});
async function fixture(events=[event()], opts={}) {
  const bytes=new TextEncoder().encode(events.map(e=>JSON.stringify(e)).join("\n")+"\n");
  const hash=Buffer.from(await crypto.subtle.digest("SHA-256",bytes)).toString("hex");
  const obj={size:bytes.length,uploaded:new Date(opts.uploaded??now),customMetadata:{sha256:hash,received_at:ts(opts.received??now)},arrayBuffer:async()=>bytes.buffer};
  const env={SECOPS_SOURCE_ID:"fixture",SECOPS_BUCKET_NAME:"fixture-bucket",HEARTBEAT_PING_URL:"https://hc-ping.com/00000000-0000-0000-0000-000000000000",EVIDENCE:{get:async()=>obj},LOGIN_ALERTS:{sendBatch:async()=>{}}};
  console.error=()=>{};
  let ack=0,retry=0,pings=0;
  const msg={body:{bucket:"fixture-bucket",action:"PutObject",object:{key:"evidence/v1/fixture/"+hash+".jsonl"}},ack(){ack++},retry(){retry++}};
  const run=async(status=200,body="OK")=>{await observe({messages:[msg]},env,{clock:()=>now,request:async(url,init)=>{pings++;assert.equal(init.body,undefined);assert.equal(init.redirect,"manual");return new Response(body,{status})}});return {ack,retry,pings}};
  return {run,obj,env,msg};
}
test("fresh committed heartbeat only, no evidence sent",async()=>assert.deepEqual(await (await fixture()).run(),{ack:1,retry:0,pings:1}));
test("SSH event alone cannot reset watchdog",async()=>assert.deepEqual(await (await fixture([event("ssh_auth_success_password")])).run(),{ack:1,retry:0,pings:0}));
test("stale source, upload, receipt and future timestamp do not reset watchdog",async()=>{
 for (const f of [await fixture([event("heartbeat",now-91000)]),await fixture([event()],{uploaded:now-91000}),await fixture([event()],{received:now-91000}),await fixture([event("heartbeat",now+11000)])]) assert.deepEqual(await f.run(),{ack:1,retry:0,pings:0});
});
test("hash mismatch or wrong notification source: retry without ping",async()=>{
 for(const tweak of [f=>f.obj.customMetadata.sha256="0".repeat(64),f=>f.msg.body.bucket="other",f=>f.obj.arrayBuffer=async()=>new Uint8Array(f.obj.size).buffer]){
  const f=await fixture();tweak(f);assert.deepEqual(await f.run(),{ack:0,retry:1,pings:0});
 }
});
test("refused ping is not replayed: the next heartbeat carries the signal",async()=>{
 assert.deepEqual(await (await fixture()).run(503),{ack:1,retry:0,pings:1});
 const f=await fixture();f.env.HEARTBEAT_PING_URL="https://example.invalid/";assert.deepEqual(await f.run(),{ack:1,retry:0,pings:0});
});
test("invalid heartbeat field and missing evidence do not ping",async()=>{
 const f=await fixture([{...event(),observed_ip:"192.0.2.1"}]);assert.deepEqual(await f.run(),{ack:0,retry:1,pings:0});
 const g=await fixture();g.env.EVIDENCE.get=async()=>null;assert.deepEqual(await g.run(),{ack:0,retry:1,pings:0});
});
test("deleted or rate-limited check answers 200 but is not a success; redirect refused",async()=>{
  const url="https://hc-ping.com/00000000-0000-0000-0000-000000000000";
  for(const [body,status] of [["OK (not found)",200],["OK (rate limited)",200],["",200],["OK",302]])
    await assert.rejects(ping(url,{request:async()=>new Response(body,{status})}));
  await ping(url,{request:async()=>new Response("OK")});
});
