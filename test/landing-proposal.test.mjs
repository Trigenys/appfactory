import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
const source=ts.transpileModule(fs.readFileSync("src/engines/landing-proposal.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {handleLandingProposal}=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
const payload={version:1,mode:"enhance",brief:"Verified brief",targets:[{screenIndex:0,blockId:"hero",type:"hero",variant:"centered",allowedVariants:["split"],allowedCopyFields:["headline"],copy:{headline:"Real product"}}],findings:[]};
const req=p=>new Request("https://factory.example/engines/landing/propose",{method:"POST",body:JSON.stringify(p)});
const env={OPENPAGE_GENERATOR_URL:"https://openpage.example/api/appfactory-generate",OPENPAGE_API_TOKEN:"fixture-secret"};
test("proposal broker uses configured origin and keeps service secret server-side",async()=>{
  const result=await handleLandingProposal(req(payload),env,async(url,init)=>{
    assert.equal(url.href,"https://openpage.example/api/appfactory-enhance");
    assert.equal(init.redirect,"error");
    assert.equal(init.headers.authorization,"Bearer fixture-secret");
    assert.deepEqual(JSON.parse(init.body),payload);
    return Response.json({edits:[{screenIndex:0,blockId:"hero",variant:"split",copy:{headline:"Clear outcome"}}]});
  });
  assert.equal(result.status,200);
  assert.equal(result.headers.get("cache-control"),"no-store");
  assert.ok(!(await result.text()).includes("fixture-secret"));
});
test("reject malformed or oversized input without provider calls",async()=>{
  const never=()=>{throw Error("unexpected provider call")};
  for(const p of [{...payload,url:"https://other.example"},{...payload,mode:"convert"},{...payload,targets:[...payload.targets,...payload.targets]},{...payload,brief:"a".repeat(100001)}]){
    assert.equal((await handleLandingProposal(req(p),env,never)).status,400);
  }
  assert.equal((await handleLandingProposal(req(payload),{},never)).status,503);
});
test("model output cannot escape the declared targets or edit fields",async()=>{
  for(const edit of [{screenIndex:0,blockId:"pricing",variant:"split"},{screenIndex:0,blockId:"hero",copy:{href:"/evil"}},{screenIndex:0,blockId:"hero",copy:{headline:"<script>"}},{screenIndex:0,blockId:"hero",variant:"gradient"}]){
    assert.equal((await handleLandingProposal(req(payload),env,async()=>Response.json({edits:[edit]}))).status,502);
  }
  assert.equal((await handleLandingProposal(req(payload),env,async()=>new Response("secret",{status:500}))).status,502);
});
test("router authenticates proposals using existing trusted mutation gate",()=>{
  const index=fs.readFileSync("src/index.ts","utf8");
  assert.match(index,/url\.pathname === "\/projects" \|\| url\.pathname === "\/engines\/openpage\/generate" \|\| url\.pathname === "\/engines\/landing\/propose"/);
  assert.match(index,/await authenticateMutation\(request, env\)/);
  assert.match(index,/return handleLandingProposal\(request, env\)/);
});
