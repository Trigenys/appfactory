import {test} from "node:test";
import assert from "node:assert/strict";
import {watch} from "./queue-watch.mjs";
const now=Date.parse("2026-01-01T00:00:00Z"), url="https://hc-ping.com/00000000-0000-0000-0000-000000000000";
const queue=(backlogCount,age)=>({metrics:async()=>({backlogCount,backlogBytes:0,oldestMessageTimestamp:age===undefined?undefined:new Date(now-age)})});
async function run(dead,live,answer=()=>new Response("OK")) {
  const urls=[];
  const env={QUEUE_WATCH_PING_URL:url,QUEUE_WATCH_DEAD:"A_DLQ,B_DLQ",QUEUE_WATCH_LIVE:"A",A_DLQ:queue(0),B_DLQ:dead,A:live};
  await watch(env,{now,request:async(u,init)=>{urls.push(u);assert.equal(init.body,undefined);return answer();}});
  return urls;
}
test("empty dead-letter queues and recent backlog report success",async()=>{
  assert.deepEqual(await run(queue(0),queue(0)),[url]);
  assert.deepEqual(await run(queue(0),queue(40,60000)),[url]);
});
test("any dead letter or old backlog reports failure, even when another age is unknown",async()=>{
  assert.deepEqual(await run(queue(1,1000),queue(0)),[url+"/fail"]);
  assert.deepEqual(await run(queue(0),queue(1,1800001)),[url+"/fail"]);
  assert.deepEqual(await run(queue(1,1000),queue(99)),[url+"/fail"]);
});
test("messages counted before their age is known send nothing",async()=>{
  // Observed on real queues right after sendBatch: backlogCount 99, no timestamp.
  await assert.rejects(run(queue(0),queue(99)),/age unknown/);
});
test("unreadable metrics or configuration never report success",async()=>{
  await assert.rejects(run({metrics:async()=>{throw Error("down")}},queue(0)));
  await assert.rejects(run({metrics:async()=>({})},queue(0)));
  await assert.rejects(run(undefined,queue(0)));
  await assert.rejects(run(queue(0),queue(0),()=>new Response("OK (not found)")));
});
