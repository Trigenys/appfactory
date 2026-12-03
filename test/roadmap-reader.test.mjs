import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
const source=fs.readFileSync("src/roadmap-reader.ts","utf8");
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {readRoadmap,roadmapIssue,roadmapAppCredentials}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
const sha="a".repeat(40);
const response=(x,headers={})=>new Response(JSON.stringify(x),{headers});
const file=x=>response({type:"file",encoding:"base64",content:Buffer.from(JSON.stringify(x)).toString("base64")});
function mock({deny=false,paginate=false,planning=null,planningError=0,empirical=null,empiricalError=0}={}){
 const calls=[];
 const f=async(url,init)=>{
  calls.push({url,method:init.method,body:init.body});
  if(url.endsWith("/installation"))return deny?new Response(null,{status:404}):response({id:7});
  if(url.endsWith("/access_tokens")) {
   assert.deepEqual(JSON.parse(init.body),{repositories:["CamerSchool"],permissions:{contents:"read",issues:"read"}});
   return response({token:"fixture-token"});
  }
  assert.equal(init.headers.Authorization,"Bearer fixture-token");
  assert.equal(init.method,"GET");
  assert.equal(init.redirect,"manual");
  if(url.includes("/git/ref/"))return response({object:{sha}});
  if(url.includes("/contents/.appfactory/project-planning.json")){assert.ok(url.endsWith(sha));return planningError?new Response(null,{status:planningError}):planning===null?new Response(null,{status:404}):file(planning);}
  if(url.includes("/contents/.appfactory/project-planning-empirical.json")){assert.ok(url.endsWith(sha));return empiricalError?new Response(null,{status:empiricalError}):empirical===null?new Response(null,{status:404}):file(empirical);}
  if(url.includes("/contents/.appfactory/")){assert.ok(url.endsWith(sha));return file({schemaVersion:1,id:"schoolos"});}
  if(url.includes("/contents/.github/")){assert.ok(url.endsWith(sha));return file({project:{title:"SchoolOS Development"},issueOverrides:{"2":{priority:"P1",phase:"MVP"}}});}
  if(url.includes("/issues?"))return response([{number:2,title:"[Epic E00] Cadrage",state:"open",body:"<!-- appfactory-project\npriority: P0\nphase: Cadrage\n-->"},{number:3,title:"PR",state:"closed",pull_request:{}}],paginate?{link:'<https://example.invalid>; rel="next"'}:{});
  throw Error("unexpected URL");
 };
 return {calls,f};
}
test("allowlist rejects arbitrary repositories without minting token",async()=>{
 assert.deepEqual(await readRoadmap("other/repo",async()=>{throw Error("must not mint");}),{status:"denied"});
});
test("scoped read-only token, pinned contents, sanitized issue metadata, no token in response",async()=>{
 const {f,calls}=mock();const r=await readRoadmap("schoolos",async()=>"fixture-jwt",f);
 assert.equal(r.status,"ok");assert.equal(r.commit,sha);assert.equal(r.issues.length,1);
 assert.deepEqual(r.issues[0],{number:2,title:"[Epic E00] Cadrage",state:"open",priority:"P0",phase:"Cadrage",kind:"epic"});
 assert.ok(!JSON.stringify(r).includes("fixture-token"));assert.equal(calls.filter(c=>c.method==="POST").length,1);
});
test("installation denial fails closed and incomplete paging does not publish a snapshot",async()=>{
 assert.deepEqual(await readRoadmap("schoolos",async()=>"jwt",mock({deny:true}).f),{status:"denied"});
 assert.deepEqual(await readRoadmap("schoolos",async()=>"jwt",mock({paginate:true}).f),{status:"unavailable"});
});
test("custom AppFactory marker and explicit metadata precedence",()=>{
 const r=roadmapIssue({number:5,title:"[Story] X",state:"closed",body:"<!-- my.marker\nphase: POC\n-->"},{metadataCommentKey:"my.marker",issueOverrides:{"5":{priority:"P1",phase:"MVP"}}});
 assert.equal(r.phase,"POC");assert.equal(r.priority,"P1");assert.equal(r.kind,"story");
});

test("optional planning is pinned, backward compatible and failure-isolated",async()=>{
 const plan={version:1,projectId:"schoolos",status:"proposed",activities:[]};
 const {f,calls}=mock({planning:plan});const r=await readRoadmap("schoolos",async()=>"jwt",f);
 assert.equal(r.status,"ok");assert.equal(r.planningState,"available");assert.deepEqual(r.planning,plan);
 assert.equal(calls.filter(c=>c.url.includes("project-planning.json")).length,1);
 for(const [options,state] of [[{},"missing"],[{planning:{...plan,projectId:"other"}},"invalid"],[{planningError:503},"unavailable"]]){
  const value=await readRoadmap("schoolos",async()=>"jwt",mock(options).f);
  assert.equal(value.status,"ok");assert.equal(value.planningState,state);assert.ok(!("planning" in value));
 }
 assert.deepEqual(await readRoadmap("schoolos",async()=>"jwt",mock({planningError:401}).f),{status:"denied"});
});

test("bounded diagnostics distinguish installation, token, refs, files and issues",async()=>{
 const stages=[
  ["installation","/installation",404,"denied"],
  ["token","/access_tokens",422,"unavailable"],
  ["ref","/git/ref/",403,"denied"],
  ["manifest","/contents/.appfactory/roadmap.json",404,"denied"],
  ["config","/contents/.github/project-config.json",503,"unavailable"],
  ["issues","/issues?",429,"unavailable"]
 ];
 for(const [stage,pattern,httpStatus,status] of stages){
  const events=[];const {f}=mock();
  const r=await readRoadmap("schoolos",async()=>"jwt-secret",(url,init)=>url.includes(pattern)?Promise.resolve(new Response("private response",{status:httpStatus})):f(url,init),event=>events.push(event));
  assert.deepEqual(r,{status});
  assert.deepEqual(events,[{stage,status,httpStatus}]);
  assert.ok(!JSON.stringify(events).includes("private response"));
 }
});
test("JWT, optional plan and pagination diagnostics never include exception text",async()=>{
 const events=[];
 assert.deepEqual(await readRoadmap("schoolos",async()=>{throw Error("secret");},mock().f,e=>events.push(e)),{status:"unavailable"});
 assert.deepEqual(events.splice(0),[{stage:"jwt",status:"unavailable"}]);
 const r=await readRoadmap("schoolos",async()=>"jwt",mock({planningError:503}).f,e=>events.push(e));
 assert.equal(r.status,"ok");assert.equal(r.planningState,"unavailable");
 assert.deepEqual(events.splice(0),[{stage:"planning",status:"unavailable",httpStatus:503}]);
 assert.deepEqual(await readRoadmap("schoolos",async()=>"jwt",mock({paginate:true}).f,e=>events.push(e)),{status:"unavailable"});
 // Repeated page IDs fail during issue validation; unique pages test exhaustion.
 assert.deepEqual(events.splice(0),[{stage:"issues",status:"unavailable"}]);
 const {f}=mock();
 const uniquePages=(url,init)=>url.includes("/issues?")?Promise.resolve(response([{number:Number(new URL(url).searchParams.get("page")),title:"Fixture",state:"open"}],{link:'<https://example.invalid>; rel="next"'})):f(url,init);
 assert.deepEqual(await readRoadmap("schoolos",async()=>"jwt",uniquePages,e=>events.push(e)),{status:"unavailable"});
 assert.deepEqual(events.splice(0),[{stage:"pagination",status:"unavailable"}]);
 assert.deepEqual(await readRoadmap("schoolos",async()=>"jwt",mock({deny:true}).f,()=>{throw Error("logging failure");}),{status:"denied"});
});

test("dedicated roadmap credentials never inherit the organization signing key", () => {
 const env={GITHUB_APP_ID:"100",GITHUB_PRIVATE_KEY:"org-key",GITHUB_PRIVATE_KEY_PKCS8:"org-fallback",SCHOOLOS_GITHUB_APP_ID:" 200\r\n",SCHOOLOS_GITHUB_PRIVATE_KEY:"school-key"};
 assert.deepEqual(roadmapAppCredentials("schoolos",env),{GITHUB_APP_ID:"200",GITHUB_PRIVATE_KEY:"school-key"});
 assert.deepEqual(roadmapAppCredentials("virtual-learn",env),{GITHUB_APP_ID:"100",GITHUB_PRIVATE_KEY:"org-key",GITHUB_PRIVATE_KEY_PKCS8:"org-fallback"});
 for(const patch of [{SCHOOLOS_GITHUB_APP_ID:undefined},{SCHOOLOS_GITHUB_PRIVATE_KEY:undefined},{SCHOOLOS_GITHUB_PRIVATE_KEY:" "},{SCHOOLOS_GITHUB_APP_ID:"invalid"},{SCHOOLOS_GITHUB_APP_ID:"100"}]){
  assert.throws(()=>roadmapAppCredentials("schoolos",{...env,...patch}),/identity unavailable/);
 }
 assert.throws(()=>roadmapAppCredentials("unknown",env),/Unknown roadmap project/);
});
test("missing SchoolOS identity fails before GitHub calls without leaking credentials",async()=>{
 const events=[];
 const result=await readRoadmap("schoolos",async()=>{roadmapAppCredentials("schoolos",{GITHUB_APP_ID:"100",GITHUB_PRIVATE_KEY:"org-key"});throw Error("unexpected");},()=>{assert.fail("must not call GitHub");},e=>events.push(e));
 assert.deepEqual(result,{status:"unavailable"});
 assert.deepEqual(events,[{stage:"jwt",status:"unavailable"}]);
});

test("empirical plan is optional, pinned and independent of legacy scenario",async()=>{
 const empirical={version:1,projectId:"schoolos",model:"ai-assisted-empirical-delivery",canonicalForForecast:true,packages:[{id:"A"}]};
 const {f,calls}=mock({empirical});
 const r=await readRoadmap("schoolos",async()=>"jwt",f);
 assert.equal(r.status,"ok");assert.equal(r.empiricalPlanningState,"available");assert.deepEqual(r.empiricalPlanning,empirical);
 assert.equal(r.planningState,"missing");assert.ok(!("planning" in r));
 const reads=calls.filter(c=>c.url.includes("project-planning-empirical.json"));
 assert.equal(reads.length,1);assert.ok(reads[0].url.endsWith(sha));
 const legacy={version:1,projectId:"schoolos"};
 for(const [options,state] of [[{},"missing"],[{empirical:{...empirical,projectId:"other"}},"invalid"],[{empirical:{...empirical,version:2}},"invalid"],[{empirical:{...empirical,canonicalForForecast:false}},"invalid"],[{empirical:{...empirical,packages:Array.from({length:201},()=>({}))}},"invalid"],[{empiricalError:503},"unavailable"]]){
  const v=await readRoadmap("schoolos",async()=>"jwt",mock({planning:legacy,...options}).f);
  assert.equal(v.status,"ok");assert.equal(v.empiricalPlanningState,state);assert.ok(!("empiricalPlanning" in v));
  assert.equal(v.planningState,"available");assert.deepEqual(v.planning,legacy);
 }
 for(const status of [401,403])assert.deepEqual(await readRoadmap("schoolos",async()=>"jwt",mock({empiricalError:status}).f),{status:"denied"});
});
