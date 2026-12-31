import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {classify as sort,deliver,consume,retryDelay} from "./login-observer.mjs";
import {verifyStoredBatch} from "./heartbeat-observer.mjs";
import {observe} from "./presence-worker.mjs";
const classify=async(body,env)=>sort(await verifyStoredBatch(body,env));
const event=(type,id="a")=>({source_id:"fixture",source_timestamp:"2025-01-01T00:00:00Z",event_id:id.repeat(64),event_type:type,observed_ip:type==="heartbeat"?"":"192.0.2.1"});
async function fixture(events) {
  const bytes=new TextEncoder().encode(events.map(e=>JSON.stringify(e)).join("\n")+"\n");
  const hash=Buffer.from(await crypto.subtle.digest("SHA-256",bytes)).toString("hex");
  const obj={size:bytes.length,uploaded:new Date("2025-01-01"),customMetadata:{sha256:hash,received_at:"2025-01-01T00:00:00Z"},arrayBuffer:async()=>bytes.buffer};
  const body={bucket:"fixture-bucket",action:"PutObject",object:{key:"evidence/v1/fixture/"+hash+".jsonl"}};
  const env={SECOPS_SOURCE_ID:"fixture",SECOPS_BUCKET_NAME:"fixture-bucket",EVIDENCE:{get:async()=>obj},
    LOGIN_DISPATCH_QUEUE:"dispatch",NOTIFY_CONFIRMED_RECEIPTS_VERIFIED:"true",
    NOTIFY_CALLER_TOKEN:"x".repeat(40),NOTIFY_ALERT_URL:"https://notify.example.invalid/v1/alerts"};
  return {body,env,obj};
}
const types=["ssh_auth_success_password","ssh_auth_success_interactive"];
const MODE={"x-notify-receipt-mode":"confirmed-group-v1"};
// Fake Notify: answers one state per event of the request.
const receipt=(init,state=()=>"sent",extra={})=>Response.json({events:JSON.parse(init.body).events.map((e,i)=>({dedup_key:e.dedup_key,state:state(e,i)})),...extra},{headers:MODE});
test("delayed password and interactive successes alert; ordinary SSH and heartbeat do not",async()=>{
 const f=await fixture([event(types[0]),event(types[1],"b"),event("ssh_auth_success","c"),event("heartbeat","d"),event("ssh_auth_failure","e")]);
 const a=await classify(f.body,f.env);assert.deepEqual(a.map(x=>x.code),types);
 assert.equal(new Set(a.map(x=>x.id)).size,2);assert.ok(a.every(x=>Object.keys(x).sort().join()==="code,delayed,id,ref,version"));
 assert.deepEqual(a.map(x=>x.ref),["aaaa-aaaa-aaaa","bbbb-bbbb-bbbb"]);assert.ok(a.every(x=>x.delayed===false));
});
test("login received more than five minutes after the event is announced as delayed",async()=>{
 const summary=async source_timestamp=>{
  const f=await fixture([{...event(types[0]),source_timestamp}]);const [a]=await classify(f.body,f.env);let body;
  await deliver([a],f.env,async(_u,init)=>{body=init.body;return receipt(init)});
  assert.match(body,/aaaa-aaaa-aaaa/);assert.doesNotMatch(body,/2024|192\.0/);return body;
 };
 assert.doesNotMatch(await summary("2024-12-31T23:55:00Z"),/retard/);
 assert.match(await summary("2024-12-31T23:54:59Z"),/retard/);
});
test("dispatch refuses any altered or extended alert body",async()=>{
 const f=await fixture([event(types[0])]);const [a]=await classify(f.body,f.env);let n=0;
 for(const bad of [{...a,ip:"x"},{...a,ref:"192.0.2.1"},{...a,ref:undefined},{...a,delayed:"yes"}])
  await assert.rejects(deliver([bad],f.env,async(_u,init)=>{n++;return receipt(init)}));
 assert.equal(n,0);
});
test("retry delay grows to 15 minutes and 90 retries stay inside 24 hours",()=>{
 assert.deepEqual([1,2,3,4,5,90].map(retryDelay),[60,120,240,480,900,900]);
 let total=0;for(let i=1;i<=90;i++) total+=retryDelay(i);
 assert.ok(total>20*3600&&total<23*3600);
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
 const captured=[];const send=async(url,init)=>{captured.push(init);return receipt(init)};
 await deliver([a],f.env,send);await deliver([a,a],f.env,send);
 assert.equal(captured[0].body,captured[1].body.replace("Événements anciens dans ce groupe","Événement ancien"));
 assert.deepEqual(JSON.parse(captured[1].body).events,[{dedup_key:"secops-login-v1:"+a.id,ref:a.ref}]);
 assert.doesNotMatch(captured[0].body,/192\.0\.2\.1|fixture|2025/);
 for(const r of [()=>Response.json({state:"sent"},{status:202,headers:{"x-notify-receipt-mode":"confirmed-v1"}}),()=>Response.json({state:"suppressed"},{status:200}),()=>new Response(null,{status:503}),
  init=>receipt(init,()=>"maybe"),()=>Response.json({events:[]},{headers:MODE}),()=>Response.json(null,{headers:MODE})]) await assert.rejects(deliver([a],f.env,async(_u,init)=>r(init)));
 let n=0;await assert.rejects(deliver([a],{...f.env,NOTIFY_CONFIRMED_RECEIPTS_VERIFIED:"false"},async()=>{n++}));assert.equal(n,0);
});
test("fanout and dispatch use separate queues with failure retry",async()=>{
 const f=await fixture([event(types[0]),event(types[1],"b")]);let ack=0,retry=0,items=[];
 const msg={body:f.body,attempts:3,ack(){ack++},retry(o){retry++;assert.equal(o.delaySeconds,240)}};
 f.env.LOGIN_ALERTS={sendBatch:async a=>{items=a;}};
 await observe({queue:"objects",messages:[msg]},f.env);
 assert.equal(ack,1);assert.equal(items.length,2);
 msg.body=items[0].body;
 await consume({queue:"dispatch",messages:[msg]},f.env,{request:async()=>new Response(null,{status:503})});
 assert.equal(retry,1);assert.equal(ack,1);
 await consume({queue:"dispatch",messages:[msg]},f.env,{request:async(_u,init)=>receipt(init)});assert.equal(ack,2);
});
test("a burst becomes one call per code, and each message follows its own receipt",async()=>{
 const f=await fixture([]);
 const alert=(n,code=types[0])=>({version:1,id:n.toString(16).padStart(64,"0"),code,ref:"0000-0000-"+n.toString(16).padStart(4,"0"),delayed:false});
 const log=[];const msg=(name,body,attempts=1)=>({body,attempts,ack(){log.push(name+" ack")},retry(o){log.push(name+" "+o.delaySeconds)}});
 let calls=[];
 await consume({queue:"dispatch",messages:Array.from({length:100},(_,i)=>msg("m",alert(i)))},f.env,{request:async(_u,init)=>{calls.push(init.body);return receipt(init)}});
 assert.equal(calls.length,1);assert.deepEqual(new Set(log),new Set(["m ack"]));assert.equal(log.length,100);
 assert.ok(calls[0].length<32768);
 log.length=0;
 const states=["sent","waiting","unresolved","conflict"];
 await consume({queue:"dispatch",messages:[msg("a",alert(1)),msg("b",alert(2),4),msg("c",alert(3),2),msg("d",alert(4),3),
  msg("e",{...alert(5),ip:"x"}),msg("f",alert(6,types[1]))]},f.env,
  {request:async(_u,init)=>JSON.parse(init.body).code===types[1]?new Response(null,{status:503}):receipt(init,(_e,i)=>states[i],{retry_after_s:240})});
 assert.deepEqual(log.sort(),["a ack","b 240","c 120","d 240","e 60","f 60"]);
});
test("example configuration can reach a same-account Notify and keeps the qualified retry limits",async()=>{
 const c=JSON.parse(await readFile(new URL("./login-observer.wrangler.example.json",import.meta.url),"utf8"));
 // Without this flag, fetch to workers.dev in the same account answers 404 (error 1042).
 assert.ok(c.compatibility_flags.includes("global_fetch_strictly_public"));
 assert.equal(c.workers_dev,false);assert.equal(c.vars.NOTIFY_CONFIRMED_RECEIPTS_VERIFIED,"false");
 const [dispatch,...others]=c.queues.consumers;
 assert.equal(others.length,0);assert.equal(dispatch.queue,c.vars.LOGIN_DISPATCH_QUEUE);
 // Dispatch holds the Notify token, so it gets no access to the evidence.
 assert.equal(c.r2_buckets,undefined);
 assert.deepEqual([dispatch.max_batch_size,dispatch.max_batch_timeout,dispatch.max_concurrency,dispatch.max_retries],[100,30,1,90]);
 assert.ok(dispatch.dead_letter_queue);
});
