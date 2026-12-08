import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const data=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const registry=data(compile(fs.readFileSync("src/interservice-contracts.ts","utf8")));
const lifecycle=data(compile(fs.readFileSync("src/backup-ops-lifecycle.ts","utf8")).replace(/from "\.\/interservice-contracts"/g,'from "'+registry+'"'));
const js=compile(fs.readFileSync("src/backup-storage-observation.ts","utf8")).replace(/from "\.\/backup-ops-lifecycle"/g,'from "'+lifecycle+'"');
const {validateStorageObservation:validate,observeStorageBinding:observe}=await import(data(js));
const id="virtual-learn-authority:pilot-v1",now=1800000000;
const fixture=()=>({schema:1,tenant:"virtual-learn",repository:"authority",observedAt:now,version:1,state:"active",expiresAt:now+864000,mode:"append-only",maxBytes:64*1024**2,maxObjects:256,maxObjectBytes:8*1024**2,maxRequestsPerMinute:120,maxRequestsPerDay:5000,usedBytes:15201,usedObjects:10});
const response=x=>new Response(JSON.stringify(x),{headers:{"content-type":"application/json","cache-control":"private, no-store"}});
test("fixed binding target and validated redacted receipt",async()=>{
 const f=fixture();
 const r=await observe(id,{async fetch(url,init){assert.equal(url,"https://storage.internal/v1/internal/backup-grants/virtual-learn/authority");assert.equal(init.method,"GET");assert.equal(init.redirect,"manual");return response(f);}},now);
 assert.equal(r.version,1);assert.equal(r.grant.status,"active");assert.equal(r.grant.usedBytes,15201);
});
test("stale, foreign and secret-bearing receipts rejected",()=>{
 for(const patch of [{tenant:"insight"},{repository:"other"},{schema:2},{observedAt:now-301},{observedAt:now+1},{transportSecretSha256:"fixture"},{version:0},{usedObjects:-1},{mode:"maintenance"},{expiresAt:now-1}]){
  assert.throws(()=>validate(id,{...fixture(),...patch},now),{code:"STORAGE_OBSERVATION_INVALID"});
 }
});
test("revoked or expired is never reported active",()=>{
 assert.equal(validate(id,{...fixture(),state:"revoked"},now).grant.status,"unknown");
 assert.equal(validate(id,{...fixture(),state:"expired",expiresAt:now-1},now).grant.status,"expired");
 const f={schema:1,tenant:"virtual-learn",repository:"authority",observedAt:now,version:null,state:"absent"};
 assert.equal(validate(id,f,now).grant.status,"absent");
 assert.throws(()=>validate(id,{...f,expiresAt:now+100},now));
});
test("no binding, redirects, provider errors and overlarge bodies fail closed",async()=>{
 await assert.rejects(observe(id,undefined,now),{code:"STORAGE_BINDING_NOT_QUALIFIED"});
 for(const r of [new Response(null,{status:302,headers:{location:"https://other.test"}}),new Response(null,{status:503}),new Response(JSON.stringify(fixture())),response({padding:"x".repeat(5000)})]){
  await assert.rejects(observe(id,{fetch:async()=>r},now),{code:"STORAGE_OBSERVATION_INVALID"});
 }
 await assert.rejects(observe(id,{fetch:async()=>{throw Error("private upstream");}},now),{code:"STORAGE_OBSERVATION_UNAVAILABLE"});
});

test("Insight redacted fixture scope is distinct; unqualified binding never called",async()=>{
 const insight="insight-postgres17:pilot-v1";
 assert.throws(()=>validate(insight,fixture(),now),{code:"STORAGE_OBSERVATION_INVALID"});
 const f={...fixture(),tenant:"insight",repository:"postgres17"};
 assert.equal(validate(insight,f,now).grant.status,"active");
 assert.throws(()=>validate(id,f,now),{code:"STORAGE_OBSERVATION_INVALID"});
 let calls=0;
 await assert.rejects(observe(insight,{fetch:async()=>{calls++;return response(f);}},now),{code:"STORAGE_BINDING_NOT_QUALIFIED"});
 assert.equal(calls,0);
});
