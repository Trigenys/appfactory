import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const source=fs.readFileSync("src/access-token-provider.ts","utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {accessTokenProvider}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const accountId="a".repeat(32);
const target={accountId,tokenName:"fixture-staging",consumerWorker:"consumer-staging",targetWorker:"provider-staging",clientIdBinding:"ACCESS_ID",clientSecretBinding:"ACCESS_SECRET",duration:"720h"};
const record={id:"11111111-2222-4333-8444-555555555555",name:target.tokenName,client_id:"fixture-client-id",enabled:false};
function fixture(responses){
  const calls=[];
  const provider=accessTokenProvider({accountId,apiToken:"fixture-api-key",fetch:async(url,init)=>{
    calls.push({url,init});
    assert.equal(init.redirect,"manual");
    assert.equal(new URL(url).origin,"https://api.cloudflare.com");
    const res=responses.shift();if(res instanceof Error)throw res;
    return res instanceof Response?res:Response.json(res);
  }});
  return {calls,provider};
}
const page=(records,n=1,total=1)=>({success:true,result:records,result_info:{page:n,total_pages:total}});
test("complete paginated exact-name inventory strips provider extras",async()=>{
  const second={...record,id:"22222222-2222-4333-8444-555555555555"};
  const f=fixture([page([{...record,client_secret:"never-in-list"}],1,2),page([second,{...second,name:"other"}],2,2)]);
  const result=await f.provider.listTokens(target);
  assert.equal(result.length,2);
  assert.equal(result[0].enabled,false);
  assert.ok(!JSON.stringify(result).includes("never-in-list"));
  assert.deepEqual(f.calls.map(c=>new URL(c.url).searchParams.get("page")),["1","2"]);
});
test("empty complete inventory is accepted, incomplete inventory fails closed",async()=>{
  assert.deepEqual(await fixture([page([],1,0)]).provider.listTokens(target),[]);
  for(const response of [{success:true,result:[]},page([],1,21),page([{...record,enabled:undefined}]),page([record,record])]){
    await assert.rejects(fixture([response]).provider.listTokens(target),e=>e.code==="ACCESS_PROVIDER_RECOVERY_REQUIRED");
  }
});
test("creation requests disabled token with finite duration and no policy mutation",async()=>{
  const f=fixture([{success:true,result:{...record,client_secret:"fixture-one-time-secret"}}]);
  const token=await f.provider.createDisabledToken(target);
  assert.equal(token.clientSecret,"fixture-one-time-secret");
  assert.equal(f.calls.length,1);
  assert.deepEqual(JSON.parse(f.calls[0].init.body),{name:target.tokenName,duration:"720h",enabled:false});
});
test("ambiguous create results never retry or leak provider response",async()=>{
  for(const response of [new Error("fixture-secret"),new Response("fixture-secret",{status:302}),{success:true,result:{...record,enabled:true,client_secret:"fixture-secret"}},{success:true,result:record}]){
    const f=fixture([response]);
    await assert.rejects(f.provider.createDisabledToken(target),e=>e.code==="ACCESS_PROVIDER_RECOVERY_REQUIRED"&&!e.message.includes("fixture-secret"));
    assert.equal(f.calls.length,1);
  }
});
test("invalid target is rejected before request",async()=>{
  const f=fixture([]);
  for(const t of [{...target,accountId:"b".repeat(32)},{...target,duration:"forever"},{...target,tokenName:"../bad"}])
    await assert.rejects(f.provider.createDisabledToken(t),e=>e.code==="ACCESS_PROVIDER_INVALID_TARGET");
  assert.equal(f.calls.length,0);
});
