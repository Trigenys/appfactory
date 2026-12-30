import {test} from "node:test";
import assert from "node:assert/strict";
import {classify,deliver,consume} from "./login-observer.mjs";
const event=(type,id="a")=>({source_id:"fixture",source_timestamp:"2025-01-01T00:00:00Z",event_id:id.repeat(64),event_type:type,observed_ip:type==="heartbeat"?"":"192.0.2.1"});
async function fixture(events) {
  const bytes=new TextEncoder().encode(events.map(e=>JSON.stringify(e)).join("\n")+"\n");
  const hash=Buffer.from(await crypto.subtle.digest("SHA-256",bytes)).toString("hex");
  const obj={size:bytes.length,uploaded:new Date("2025-01-01"),customMetadata:{sha256:hash,received_at:"2025-01-01T00:00:00Z"},arrayBuffer:async()=>bytes.buffer};
  const body={bucket:"fixture-bucket",action:"PutObject",object:{key:"evidence/v1/fixture/"+hash+".jsonl"}};
  const env={SECOPS_SOURCE_ID:"fixture",SECOPS_BUCKET_NAME:"fixture-bucket",EVIDENCE:{get:async()=>obj},
    LOGIN_OBJECT_QUEUE:"objects",LOGIN_DISPATCH_QUEUE:"dispatch",NOTIFY_CONFIRMED_RECEIPTS_VERIFIED:"true",
    NOTIFY_CALLER_TOKEN:"x".repeat(40),NOTIFY_ALERT_URL:"https://notify.example.invalid/v1/alerts"};
  return {body,env,obj};
}
const types=["ssh_auth_success_password","ssh_auth_success_interactive"];
const receipt=()=>Response.json({state:"sent"},{status:202,headers:{"x-notify-receipt-mode":"confirmed-v1"}});
test("delayed password and interactive successes alert; ordinary SSH and heartbeat do not",async()=>{
 const f=await fixture([event(types[0]),event(types[1],"b"),event("ssh_auth_success","c"),event("heartbeat","d"),event("ssh_auth_failure","e")]);
 const a=await classify(f.body,f.env);assert.deepEqual(a.map(x=>x.code),types);
 assert.equal(new Set(a.map(x=>x.id)).size,2);assert.ok(a.every(x=>Object.keys(x).length===3));
});
test("same source/event across different batches has identical alert key; conflict refused",async()=>{
 const a=await fixture([event(types[0]),event(types[0])]),b=await fixture([event("heartbeat","b"),event(types[0])]);
 assert.deepEqual(await classify(a.body,a.env),await classify(b.body,b.env));
 const c=await fixture([event(types[0]),event(types[1])]);await assert.rejects(classify(c.body,c.env));
});
test("proof tamper never reaches dispatch",async()=>{
 const f=await fixture([event(types[0])]);f.obj.customMetadata.sha256="0".repeat(64);
 await assert.rejects(classify(f.body,f.env));
});
test("dispatch sends only sanitized body and stable id, accepts only strict receipt",async()=>{
 const f=await fixture([event(types[0])]);const [a]=await classify(f.body,f.env);
 const captured=[];const send=async(url,init)=>{captured.push({url,init});return receipt()};
 await deliver(a,f.env,send);await deliver(a,f.env,send);
 assert.deepEqual(captured[0].init.body,captured[1].init.body);
 assert.equal(captured[0].init.headers["x-request-id"],captured[1].init.headers["x-request-id"]);
 assert.doesNotMatch(captured[0].init.body,/192\.0\.2\.1|fixture|2025/);
 for(const r of [()=>Response.json({state:"sent"},{status:202}),()=>Response.json({state:"suppressed"},{status:200}),()=>new Response(null,{status:503}),()=>Response.json({state:"pending"},{status:202,headers:{"x-notify-receipt-mode":"confirmed-v1"}})]) await assert.rejects(deliver(a,f.env,async()=>r()));
 let n=0;await assert.rejects(deliver(a,{...f.env,NOTIFY_CONFIRMED_RECEIPTS_VERIFIED:"false"},async()=>{n++;return receipt()}));assert.equal(n,0);
});
test("fanout and dispatch use separate queues with failure retry",async()=>{
 const f=await fixture([event(types[0]),event(types[1],"b")]);let ack=0,retry=0,items=[];
 const msg={body:f.body,ack(){ack++},retry(){retry++}};
 f.env.LOGIN_ALERTS={sendBatch:async a=>{items=a;}};
 await consume({queue:"objects",messages:[msg]},f.env);
 assert.equal(ack,1);assert.equal(items.length,2);
 msg.body=items[0].body;
 await consume({queue:"dispatch",messages:[msg]},f.env,{request:async()=>new Response(null,{status:503})});
 assert.equal(retry,1);assert.equal(ack,1);
 await consume({queue:"dispatch",messages:[msg]},f.env,{request:async()=>receipt()});assert.equal(ack,2);
});
