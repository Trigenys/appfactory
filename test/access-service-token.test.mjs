import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source=fs.readFileSync("src/access-service-token.ts","utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {prepareAccessCredential}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const target={tokenName:"fixture-staging",accountId:"fixture",consumerWorker:"consumer-staging",targetWorker:"target-staging",clientIdBinding:"ACCESS_ID",clientSecretBinding:"ACCESS_SECRET",duration:"720h"};
const secret="fixture-not-a-real-secret";
const token={id:"token-id",clientId:"client-id",name:target.tokenName,enabled:false};
function fixture({tokens=[],names=[],created=token,failStore=false}={}){
  const calls=[];
  const deps={
    listTokens:async()=>tokens,
    listSecretNames:async(worker)=>{assert.equal(worker,target.consumerWorker);return new Set(names)},
    createDisabledToken:async()=>{calls.push("create");return {...created,clientSecret:secret}},
    storeNewPair:async(t,v)=>{assert.equal(t,target);assert.equal(v.clientSecret,secret);calls.push("store");if(failStore)throw new Error(secret)}
  };
  return {calls,deps};
}
test("new identity stays disabled and the secret is never returned",async()=>{
  const f=fixture();
  const result=await prepareAccessCredential(target,f.deps);
  assert.deepEqual(result,{status:"PREPARED",tokenId:token.id,clientId:token.clientId});
  assert.deepEqual(f.calls,["create","store"]);
  assert.ok(!JSON.stringify(result).includes(secret));
});
test("existing disabled identity and pair are reused without writes, not considered proof",async()=>{
  const f=fixture({tokens:[token],names:["ACCESS_ID","ACCESS_SECRET"]});
  assert.equal((await prepareAccessCredential(target,f.deps)).status,"ALREADY_PREPARED");
  assert.deepEqual(f.calls,[]);
});
test("partial, ambiguous and active credentials stop without replacement",async()=>{
  for(const input of [
    {tokens:[token]},
    {names:["ACCESS_ID"]},
    {names:["ACCESS_ID","ACCESS_SECRET"]},
    {tokens:[token,token],names:["ACCESS_ID","ACCESS_SECRET"]},
    {tokens:[{...token,enabled:true}],names:["ACCESS_ID","ACCESS_SECRET"]}
  ]){
    const f=fixture(input);
    await assert.rejects(prepareAccessCredential(target,f.deps),e=>e.code==="ACCESS_RECOVERY_REQUIRED");
    assert.deepEqual(f.calls,[]);
  }
});
test("provider response mismatch and uncertain write never disclose secret or retry",async()=>{
  const f=fixture({created:{...token,enabled:true}});
  await assert.rejects(prepareAccessCredential(target,f.deps),e=>e.code==="ACCESS_RECOVERY_REQUIRED");
  assert.deepEqual(f.calls,["create"]);
  const g=fixture({failStore:true});
  await assert.rejects(prepareAccessCredential(target,g.deps),e=>e.code==="ACCESS_RECOVERY_REQUIRED"&&!e.message.includes(secret));
  assert.deepEqual(g.calls,["create","store"]);
});
test("same worker or binding is rejected before provider operations",async()=>{
  for(const t of [{...target,consumerWorker:target.targetWorker},{...target,clientIdBinding:target.clientSecretBinding}]){
    const f=fixture();
    await assert.rejects(prepareAccessCredential(t,f.deps),e=>e.code==="INVALID_ACCESS_TARGET");
    assert.deepEqual(f.calls,[]);
  }
});
