import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const source=fs.readFileSync("src/access-secret-pair.ts","utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {storeAccessPair}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const target={accountId:"a".repeat(32),tokenName:"fixture",consumerWorker:"consumer-staging",targetWorker:"provider-staging",clientIdBinding:"ACCESS_ID",clientSecretBinding:"ACCESS_SECRET",duration:"720h"};
const token={id:"fixture-id",clientId:"fixture-client",clientSecret:"fixture-not-real-secret",name:"fixture",enabled:false};
function fixture({initial=["UNRELATED"],patchStatus=200,missingAfter=false,loseResponse=false}={}){
  let names=[...initial];const calls=[];
  const deps={accountId:target.accountId,apiToken:"fixture-api-key",fetch:async(url,init)=>{
    calls.push({url,method:init.method,body:init.body});
    assert.equal(init.redirect,"manual");
    assert.match(url,/\/workers\/scripts\/consumer-staging\/secrets(?:-bulk)?$/);
    if(init.method==="PATCH"){
      const payload=JSON.parse(init.body);
      assert.deepEqual(Object.keys(payload.secrets).sort(),["ACCESS_ID","ACCESS_SECRET"]);
      assert.equal(payload.secrets.ACCESS_ID.text,token.clientId);
      assert.equal(payload.secrets.ACCESS_SECRET.text,token.clientSecret);
      if(patchStatus!==200)return new Response(token.clientSecret,{status:patchStatus});
      names.push("ACCESS_ID");if(!missingAfter)names.push("ACCESS_SECRET");
      if(loseResponse)throw Error(token.clientSecret);
      return Response.json({success:true,result:{}});
    }
    return Response.json({success:true,result:names.map(name=>({name,type:"secret_text"}))});
  }};
  return {deps,calls,names:()=>names};
}
test("both reserved bindings are patched once, unrelated bindings omitted",async()=>{
  const f=fixture();
  assert.equal(await storeAccessPair(target,token,f.deps),undefined);
  assert.deepEqual(f.calls.map(x=>x.method),["GET","PATCH","GET"]);
  assert.deepEqual(f.names(),["UNRELATED","ACCESS_ID","ACCESS_SECRET"]);
});
test("any preexisting member prevents all writes",async()=>{
  for(const initial of [["ACCESS_ID"],["ACCESS_SECRET"],["ACCESS_ID","ACCESS_SECRET"]]){
    const f=fixture({initial});
    await assert.rejects(storeAccessPair(target,token,f.deps),e=>e.code==="ACCESS_PAIR_ALREADY_EXISTS");
    assert.deepEqual(f.calls.map(x=>x.method),["GET"]);
  }
});
test("redirect, provider error, lost reply or missing binding never trigger retry",async()=>{
  for(const opts of [{patchStatus:302},{patchStatus:403},{patchStatus:500},{loseResponse:true},{missingAfter:true}]){
    const f=fixture(opts);
    await assert.rejects(storeAccessPair(target,token,f.deps),e=>e.code==="ACCESS_PAIR_RECOVERY_REQUIRED"&&!e.message.includes(token.clientSecret));
    assert.equal(f.calls.filter(x=>x.method==="PATCH").length,1);
  }
});
test("wrong account, same worker, invalid names and enabled token fail before network",async()=>{
  for(const [t,k] of [[{...target,accountId:"b".repeat(32)},token],[{...target,consumerWorker:target.targetWorker},token],[{...target,clientIdBinding:"../bad"},token],[target,{...token,enabled:true}]]){
    const f=fixture();
    await assert.rejects(storeAccessPair(t,k,f.deps),e=>e.code==="ACCESS_PAIR_INVALID_TARGET");
    assert.equal(f.calls.length,0);
  }
});
