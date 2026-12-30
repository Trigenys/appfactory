import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createHandler,observe} from "./presence-worker.mjs";
import {watch} from "./queue-watch.mjs";
const now=Date.parse("2026-01-01T00:00:00Z"), iso=new Date(now).toISOString();
const PRESENCE="https://hc-ping.com/00000000-0000-0000-0000-000000000001", WATCH="https://hc-ping.com/00000000-0000-0000-0000-000000000002";
const queue=(backlogCount=0)=>({metrics:async()=>({backlogCount})});
const event=(event_type,id)=>JSON.stringify({source_id:"fixture",source_timestamp:iso,event_id:id.repeat(64),event_type,observed_ip:event_type==="heartbeat"?"":"192.0.2.1"})+"\n";
const HEART=event("heartbeat","a"), LOGIN=event("ssh_auth_success_password","b");
async function fixture({tweak=()=>{},answer=()=>new Response("OK"),limit=50,events=HEART}={}) {
  const bytes=new TextEncoder().encode(events);
  const hash=Buffer.from(await crypto.subtle.digest("SHA-256",bytes)).toString("hex");
  const obj={size:bytes.length,uploaded:new Date(now),customMetadata:{sha256:hash,received_at:iso},arrayBuffer:async()=>bytes.buffer};
  const env={SECOPS_SOURCE_ID:"fixture",SECOPS_BUCKET_NAME:"b",HEARTBEAT_PING_URL:PRESENCE,EVIDENCE:{get:async()=>obj},
    QUEUE_WATCH_PING_URL:WATCH,QUEUE_WATCH_DEAD:"DLQ",QUEUE_WATCH_LIVE:"Q",DLQ:queue(),Q:queue(),
    LOGIN_ALERTS:{sendBatch:async a=>{log.push("alerts:"+a.length)}}};
  const log=[],time={now};
  tweak(env);
  const request=async url=>{log.push(url.replace(PRESENCE,"presence").replace(WATCH,"watch"));return answer(url);};
  const handler=createHandler({settle:(b,e)=>observe(b,e,{clock:()=>now,request,limit}),check:e=>watch(e,{now,request}),clock:()=>time.now,limit});
  const msg={body:{bucket:"b",action:"PutObject",object:{key:"evidence/v1/fixture/"+hash+".jsonl"}},ack(){log.push("ack")},retry(){log.push("retry")}};
  const errors=[];
  const run=async()=>{const original=console.error;console.error=(...a)=>errors.push(a.join(" "));
    try{await handler({messages:[msg]},env);}finally{console.error=original;}return log.splice(0);};
  return {run,time,errors,env};
}
test("presence is pinged and acknowledged before the queue watch runs",async()=>{
  assert.deepEqual(await (await fixture()).run(),["presence","ack","watch"]);
});
test("a dead letter fails only the watch check",async()=>{
  assert.deepEqual(await (await fixture({tweak:e=>e.DLQ=queue(1)})).run(),["presence","ack","watch/fail"]);
});
test("broken, slow or unconfigured watch never blocks or replays presence",async()=>{
  for(const tweak of [e=>e.DLQ={metrics:async()=>{throw Error("secret detail")}},e=>e.DLQ={metrics:()=>new Promise(()=>{})},
    e=>delete e.DLQ,e=>delete e.QUEUE_WATCH_DEAD,e=>delete e.QUEUE_WATCH_PING_URL,e=>e.QUEUE_WATCH_PING_URL=PRESENCE]){
    const f=await fixture({tweak});
    assert.deepEqual(await f.run(),["presence","ack"]);
    assert.deepEqual(f.errors,["queue watch failed"]);
  }
});
test("a refused watch ping leaves presence acknowledged",async()=>{
  const f=await fixture({answer:url=>url.startsWith(WATCH)?new Response("",{status:503}):new Response("OK")});
  assert.deepEqual(await f.run(),["presence","ack","watch"]);
});
test("a refused presence ping does not stop the watch",async()=>{
  const f=await fixture({answer:url=>url===PRESENCE?new Response("",{status:503}):new Response("OK")});
  assert.deepEqual(await f.run(),["presence","ack","watch"]);
  assert.deepEqual(f.errors,["presence ping failed"]);
});
test("one object carries both signals and is read once",async()=>{
  let reads=0;
  const f=await fixture({events:HEART+LOGIN,tweak:e=>{const get=e.EVIDENCE.get;e.EVIDENCE={get:k=>{reads++;return get(k);}};}});
  const seen=await f.run();
  assert.deepEqual(seen.slice(0,2).sort(),["alerts:1","presence"]);assert.deepEqual(seen.slice(2),["ack","watch"]);
  assert.equal(reads,1);
  assert.deepEqual(await (await fixture({events:LOGIN})).run(),["alerts:1","ack","watch"]);
});
test("refused, slow or invalid presence ping never blocks or replays a login alert",async()=>{
  for(const o of [{answer:u=>u===PRESENCE?new Response("",{status:503}):new Response("OK")},
    {answer:u=>u===PRESENCE?new Promise(()=>{}):new Response("OK")},{tweak:e=>e.HEARTBEAT_PING_URL="https://example.invalid/"}]){
    const seen=await (await fixture({events:HEART+LOGIN,...o})).run();
    assert.ok(seen.includes("alerts:1")&&seen.includes("ack")&&!seen.includes("retry"));
  }
});
test("refused, slow or missing dispatch queue retries the object and still signals presence",async()=>{
  for(const tweak of [e=>e.LOGIN_ALERTS={sendBatch:async()=>{throw Error("secret detail")}},e=>e.LOGIN_ALERTS={sendBatch:()=>new Promise(()=>{})},e=>delete e.LOGIN_ALERTS]){
    const f=await fixture({events:HEART+LOGIN,tweak});
    assert.deepEqual(await f.run(),["presence","retry","watch"]);assert.deepEqual(f.errors,[]);
  }
});
test("evidence read that hangs is retried and does not stop the watch",async()=>{
  const f=await fixture({events:HEART+LOGIN,tweak:e=>e.EVIDENCE={get:()=>new Promise(()=>{})}});
  assert.deepEqual(await f.run(),["retry","watch"]);
});
test("watch runs at most every four minutes, but retries on the next batch after a failure",async()=>{
  const f=await fixture();
  assert.deepEqual(await f.run(),["presence","ack","watch"]);
  f.time.now+=239999;assert.deepEqual(await f.run(),["presence","ack"]);
  f.time.now+=1;assert.deepEqual(await f.run(),["presence","ack","watch"]);
  const good=f.env.DLQ;f.time.now+=240000;f.env.DLQ={metrics:async()=>{throw Error()}};
  assert.deepEqual(await f.run(),["presence","ack"]);
  f.env.DLQ=good;assert.deepEqual(await f.run(),["presence","ack","watch"]);
});
test("example configuration has no cron or route and watches every queue of the login example",async()=>{
  const read=async n=>JSON.parse(await readFile(new URL(n,import.meta.url),"utf8"));
  const c=await read("./presence-worker.wrangler.example.json"),login=await read("./login-observer.wrangler.example.json");
  assert.equal(c.main,"presence-worker.mjs");assert.equal(c.triggers,undefined);
  assert.equal(c.workers_dev,false);assert.equal(c.observability.enabled,false);
  const bound=list=>list.split(",").map(b=>c.queues.producers.find(p=>p.binding===b).queue).sort();
  const consumers=[...c.queues.consumers,...login.queues.consumers];
  assert.deepEqual(bound(c.vars.QUEUE_WATCH_LIVE),consumers.map(x=>x.queue).sort());
  assert.deepEqual(bound(c.vars.QUEUE_WATCH_DEAD),consumers.map(x=>x.dead_letter_queue).sort());
  assert.equal(c.queues.consumers.length,1);assert.equal(c.queues.consumers[0].max_retries,5);
  // One full object per wake-up stays inside the 10 ms CPU limit of the free plan; five do not.
  assert.equal(c.queues.consumers[0].max_batch_size,1);
  assert.equal(c.queues.producers.find(p=>p.binding==="LOGIN_ALERTS").queue,login.vars.LOGIN_DISPATCH_QUEUE);
  // Ping URLs are encrypted secrets, never plain variables.
  assert.ok(!("HEARTBEAT_PING_URL" in c.vars)&&!("QUEUE_WATCH_PING_URL" in c.vars));
});
