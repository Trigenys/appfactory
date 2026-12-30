import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
const source=fs.readFileSync("src/roadmap-reader.ts","utf8");
const moduleUrl=s=>"data:text/javascript;base64,"+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64");
const registryUrl=moduleUrl(fs.readFileSync("src/interservice-contracts.ts","utf8"));
const authUrl=moduleUrl(fs.readFileSync("src/auth.ts","utf8").replace('from "./interservice-contracts"','from "'+registryUrl+'"'));
const code=ts.transpileModule(source.replace('from "./auth"','from "'+authUrl+'"'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {readRoadmap,roadmapIssue,roadmapAppCredentials,probeReconciliationPilot,decodeReconciliationArchive,validateReconciliationSnapshot,readStudioBuildEvidence,readStudioMigrationContinuity,verifyStudioDbReceiptEvidence,decodeStudioDbReceiptArchive,readStudioFreshDbReceipt,withStudioDbEvidenceReader}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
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


function reconciliationMock({permission="read",badScope=false,badArtifact=false,expired=false,missing=false,scheduled=false}={}){
 const calls=[];
 const repo={id:123,full_name:"Trigenys/trigenys-seo-monitor"};
 const run={id:42,run_attempt:1,path:".github/workflows/project-automation.yml",event:"workflow_dispatch",head_branch:"main",status:"completed",conclusion:"success",head_sha:sha,repository:repo,head_repository:repo};
 const artifact={id:43,name:"appfactory-issue-reconciliation-v1",expired,size_in_bytes:1000,digest:"sha256:"+"b".repeat(64),expires_at:"2026-12-10T00:00:00Z",workflow_run:{id:42,repository_id:123,head_repository_id:badArtifact?999:123,head_sha:sha,head_branch:"main"}};
 return {calls,f:async(url,init)=>{
  calls.push({url,method:init.method});
  if(url.endsWith("/installation"))return response({id:7,permissions:permission?{actions:permission}:{}});
  if(url.endsWith("/access_tokens")){
   assert.deepEqual(JSON.parse(init.body),{repositories:["trigenys-seo-monitor"],permissions:{actions:"read"}});
   return response({token:"fixture-token",permissions:{actions:badScope?"write":"read"}});
  }
  assert.equal(init.method,"GET");assert.equal(init.redirect,"manual");
  assert.equal(init.headers.Authorization,"Bearer fixture-token");
  if(url.includes("/actions/workflows/")){const event=new URL(url).searchParams.get("event");return response({workflow_runs:event===(scheduled?"schedule":"workflow_dispatch")?[{...run,event}]:[]});}
  if(url.includes("/artifacts?"))return response({total_count:missing?0:1,artifacts:missing?[]:[artifact]});
  throw Error("unexpected endpoint");
 }};
}
const pilotNow=Date.parse("2026-12-03T12:00:00Z");
test("reconciliation discovery uses only an existing actions grant and read-only scoped token",async()=>{
 const {calls,f}=reconciliationMock();const r=await probeReconciliationPilot(async()=>"jwt",f,pilotNow);
 assert.equal(r.status,"metadata-only");assert.equal(r.runId,42);assert.equal(r.artifactId,43);
 assert.equal(calls.filter(c=>c.method==="POST").length,1);assert.doesNotMatch(JSON.stringify(r),/fixture-token/);
});
test("missing Actions grant never mints token",async()=>{
 const {calls,f}=reconciliationMock({permission:null});
 assert.deepEqual(await probeReconciliationPilot(async()=>"jwt",f,pilotNow),{status:"actions-permission-missing"});
 assert.equal(calls.length,1);
});
test("wrong scope and foreign artifact fail closed",async()=>{
 for(const [options,status] of [[{badScope:true},"denied"],[{badArtifact:true},"invalid"]]){
  assert.deepEqual(await probeReconciliationPilot(async()=>"jwt",reconciliationMock(options).f,pilotNow),{status});
 }
});
test("missing or expired report is not a clean backlog",async()=>{
 for(const options of [{missing:true},{expired:true}]){
  assert.deepEqual(await probeReconciliationPilot(async()=>"jwt",reconciliationMock(options).f,pilotNow),{status:"missing"});
 }
});


const approved="133b6916e7411b5d6af9c28c01a6b613e6d6f7ce";
const authority={repository:"Trigenys/trigenys-seo-monitor",runId:42,runAttempt:1,workflowRevision:sha,artifactId:43,digest:"",expiresAt:"2026-12-10T12:00:00Z"};
function snapshotFixture(){return {schemaVersion:1,repository:authority.repository,runId:42,runAttempt:1,workflowRevision:sha,runtimeRevision:approved,startedAt:"2026-12-03T11:59:00Z",finishedAt:"2026-12-03T12:00:00Z",mode:"read-only",applyEnabled:false,scan:{issues:1,mergedPullRequests:1,candidateCount:1,incomplete:false},candidates:[{issue:3,uncheckedTasks:2,prs:[{number:21,relationship:"text-reference"}],prsTruncated:false}],enrichment:{incomplete:false,rows:[{issue:3,decision:"blocked",reasons:["APPLY_DISABLED"],revision:sha,stable:true,facts:[{pr:21,merged:true,defaultBranch:true,exactRevision:false}],unavailable:[]}]}}}
async function zipFixture(value,name="appfactory-issue-reconciliation-v1.json",method=0){
 const plain=Buffer.from(JSON.stringify(value)),filename=Buffer.from(name);
 const data=method===8?(await import("node:zlib")).deflateRawSync(plain):plain;
 const local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(method,8);local.writeUInt32LE(data.length,18);local.writeUInt32LE(plain.length,22);local.writeUInt16LE(filename.length,26);
 central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,6);central.writeUInt16LE(method,10);central.writeUInt32LE(data.length,20);central.writeUInt32LE(plain.length,24);central.writeUInt16LE(filename.length,28);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(central.length+filename.length,12);end.writeUInt32LE(local.length+filename.length+data.length,16);
 const bytes=Buffer.concat([local,filename,data,central,filename,end]);const digest="sha256:"+(await import("node:crypto")).createHash("sha256").update(bytes).digest("hex");return {bytes,digest};
}
test("bounded ZIP reads stored and deflated JSON; digest and path are strict",async()=>{
 for(const method of [0,8]){
  const fixture=await zipFixture(snapshotFixture(),undefined,method);
  assert.deepEqual(await decodeReconciliationArchive(fixture.bytes,fixture.digest),snapshotFixture());
  await assert.rejects(decodeReconciliationArchive(fixture.bytes,"sha256:"+"0".repeat(64)));
 }
 const bad=await zipFixture(snapshotFixture(),"../appfactory-issue-reconciliation-v1.json");
 await assert.rejects(decodeReconciliationArchive(bad.bytes,bad.digest));
});
test("snapshot verifies immutable runtime, scope, bounded facts and no-write decisions",()=>{
 const valid=validateReconciliationSnapshot({...snapshotFixture(),privateBody:"secret"},authority,pilotNow);
 assert.equal(valid.applyEnabled,false);assert.ok(!JSON.stringify(valid).includes("secret"));
 for(const mutate of [x=>x.runtimeRevision=sha,x=>x.runAttempt=2,x=>x.applyEnabled=true,x=>x.enrichment.rows[0].facts[0].pr=999,x=>x.scan.candidateCount=2]){
  const value=snapshotFixture();mutate(value);assert.throws(()=>validateReconciliationSnapshot(value,authority,pilotNow));
 }
});
test("download follows only approved GitHub runtime and one unauthenticated HTTPS redirect",async()=>{
 const fixture=await zipFixture(snapshotFixture(),undefined,8);
 const {f}=reconciliationMock();
 const fetcher=async(url,init)=>{
  if(url.includes("/artifacts?")){
   const res=await f(url,init),data=await res.json();data.artifacts[0].digest=fixture.digest;return response(data);
  }
  if(url.endsWith("/actions/runs/42"))return response({id:42,run_attempt:1,head_sha:sha,path:".github/workflows/project-automation.yml",event:"workflow_dispatch",head_branch:"main",status:"completed",conclusion:"success",repository:{full_name:authority.repository},head_repository:{full_name:authority.repository},referenced_workflows:[{path:"EagleFox31/appfactory-project-automation/.github/workflows/reusable-issue-reconciliation.yml@"+approved,sha:approved}]});
  if(url.endsWith("/zip"))return new Response(null,{status:302,headers:{location:"https://fixture.blob.core.windows.net/archive?sig=fixture"}});
  if(url.startsWith("https://fixture.blob.core.windows.net/")){assert.equal(init.headers,undefined);assert.equal(init.redirect,"manual");return new Response(fixture.bytes);}
  return f(url,init);
 };
 const result=await probeReconciliationPilot(async()=>"jwt",fetcher,pilotNow,true);
 assert.equal(result.status,"validated");assert.equal(result.snapshot.scan.candidateCount,1);
});


test("scheduled source uses the same immutable runtime, verified archive and read scope",async()=>{
 const fixture=await zipFixture(snapshotFixture(),undefined,8);
 const {f,calls}=reconciliationMock({scheduled:true});
 const fetcher=async(url,init)=>{
  if(url.includes("/artifacts?")){
   const res=await f(url,init),data=await res.json();data.artifacts[0].digest=fixture.digest;return response(data);
  }
  if(url.endsWith("/actions/runs/42"))return response({id:42,run_attempt:1,head_sha:sha,path:".github/workflows/project-automation.yml",event:"schedule",head_branch:"main",status:"completed",conclusion:"success",repository:{full_name:authority.repository},head_repository:{full_name:authority.repository},referenced_workflows:[{path:"EagleFox31/appfactory-project-automation/.github/workflows/reusable-issue-reconciliation.yml@"+approved,sha:approved}]});
  if(url.endsWith("/zip"))return new Response(null,{status:302,headers:{location:"https://fixture.blob.core.windows.net/archive?sig=fixture"}});
  if(url.startsWith("https://fixture.blob.core.windows.net/"))return new Response(fixture.bytes);
  return f(url,init);
 };
 const result=await probeReconciliationPilot(async()=>"jwt",fetcher,pilotNow,true);
 assert.equal(result.status,"validated");assert.equal(result.snapshot.runId,42);
 assert.equal(calls.filter(c=>c.url.includes("/actions/workflows/")).length,2);
});
test("unexpected trigger from workflow listing fails closed",async()=>{
 const {f}=reconciliationMock();
 const fetcher=async(url,init)=>{
   const res=await f(url,init);
   if(url.includes("/actions/workflows/")&&url.includes("event=workflow_dispatch")){
      const data=await res.json();data.workflow_runs[0].event="pull_request_target";return response(data);
   }
   return res;
 };
 assert.deepEqual(await probeReconciliationPilot(async()=>"jwt",fetcher,pilotNow),{status:"invalid"});
});


function studioBuildFixture({grant=true,write=false,drift=false,foreign=false,badRedirect=false,wrongWorkflow=false,foreignRun=false,missing=false,event="push",pullRequest=false}={}){
  const revision="a".repeat(40), repository={id:123,full_name:"Trigenys/trigenys-studio",default_branch:"main"};
  const path="/repos/"+repository.full_name;
  const bytes=new Uint8Array([1,2,3,4]);
  const run={id:44,run_attempt:1,event,head_sha:revision,head_branch:"main",path:".github/workflows/staging-build-evidence.yml",status:"completed",conclusion:"success",repository,head_repository:repository};
  const artifact={id:55,name:"studio-staging-build-44-1",size_in_bytes:bytes.length,expired:false,expires_at:"2026-12-11T00:00:00Z",digest:"sha256:"+"b".repeat(64),workflow_run:{id:44,repository_id:123,head_repository_id:foreign?999:123,head_sha:revision,head_branch:"main"}};
  let heads=0;const calls=[];
  const file=(contents,sha)=>response({type:"file",encoding:"base64",content:Buffer.from(contents).toString("base64"),sha});
  const fetcher=async(input,init={})=>{
    const url=new URL(String(input));calls.push({path:url.pathname,method:init.method??"GET",host:url.hostname});
    if(url.hostname==="fixture.blob.core.windows.net"){
      assert.equal(init.headers,undefined);assert.equal(init.redirect,"manual");
      return new Response(bytes);
    }
    assert.equal(url.hostname,"api.github.com");assert.equal(init.redirect,"manual");
    if(url.pathname===path+"/installation"){
      assert.equal(init.headers.Authorization,"Bearer jwt-fixture");
      return response({id:7,permissions:{actions:grant?"read":"none",contents:"read"}});
    }
    if(url.pathname==="/app/installations/7/access_tokens"){
      assert.deepEqual(JSON.parse(init.body),{repositories:["trigenys-studio"],permissions:{actions:"read",contents:"read"}});
      return response({token:"scoped-fixture",permissions:{actions:"read",contents:write?"write":"read",metadata:"read"}});
    }
    assert.equal(init.headers.Authorization,"Bearer scoped-fixture");assert.equal(init.method??"GET","GET");
    if(url.pathname===path)return response(repository);
    if(url.pathname===path+"/git/ref/heads/main")return response({object:{sha:drift&&heads++>0?"d".repeat(40):revision}});
    if(url.pathname.startsWith(path+"/contents/")){
      assert.equal(url.searchParams.get("ref"),revision);
      if(url.pathname.endsWith("/staging-build-evidence.yml"))return file("reviewed workflow",wrongWorkflow?"c".repeat(40):"b4667e9202095ba8276723be488d62312b2bd0be");
      if(url.pathname.endsWith("/wrangler.staging.jsonc"))return file("staging config","c".repeat(40));
      if(url.pathname.endsWith("/package-lock.json"))return file("lockfile","d".repeat(40));
    }
    if(url.pathname===path+"/actions/workflows/staging-build-evidence.yml/runs"){
      assert.equal(url.searchParams.get("head_sha"),revision);assert.equal(url.searchParams.get("branch"),"main");assert.equal(url.searchParams.get("status"),"success");
      const list=missing?[]:[foreignRun?{...run,head_repository:{...repository,id:999}}:run];
      if(pullRequest)list.unshift({...run,id:99,event:"pull_request"});
      return response({total_count:list.length,workflow_runs:list});
    }
    if(url.pathname===path+"/actions/runs/44/artifacts"){
      assert.equal(url.searchParams.get("name"),artifact.name);
      return response({total_count:1,artifacts:[artifact]});
    }
    if(url.pathname===path+"/actions/artifacts/55/zip")
      return new Response(null,{status:302,headers:{location:badRedirect?"https://unexpected.invalid/archive":"https://fixture.blob.core.windows.net/archive?sig=fixture"}});
    throw Error("Unexpected request");
  };
  return {revision,fetcher,calls,bytes};
}
test("Studio evidence reader pins source revision and shares bounded read-only artifact download",async()=>{
  const f=studioBuildFixture();
  const result=await readStudioBuildEvidence(f.revision,async()=>"jwt-fixture",f.fetcher,Date.parse("2026-12-04T00:00:00Z"));
  const hash=s=>crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)).then(x=>Buffer.from(x).toString("hex"));
  assert.equal(result.authority.sourceConfigSha256,await hash("staging config"));
  assert.equal(result.authority.lockfileSha256,await hash("lockfile"));
  assert.equal(result.authority.repositoryId,123);
  assert.deepEqual(result.bytes,f.bytes);
  assert.equal(f.calls.filter(c=>c.method==="POST").length,1);
  assert.equal(f.calls.filter(c=>c.host==="fixture.blob.core.windows.net").length,1);
});
test("Studio evidence reader lists runs once and never selects a pull request run of the same revision",async()=>{
  const at=Date.parse("2026-12-04T00:00:00Z"),runs=c=>c.path.endsWith("/staging-build-evidence.yml/runs");
  for(const options of [{},{event:"workflow_dispatch"},{pullRequest:true}]){
    const f=studioBuildFixture(options);
    const result=await readStudioBuildEvidence(f.revision,async()=>"jwt-fixture",f.fetcher,at);
    assert.equal(result.authority.run.id,44);
    assert.equal(f.calls.filter(runs).length,1);
  }
  for(const event of ["pull_request","schedule"]){
    const f=studioBuildFixture({event});
    await assert.rejects(readStudioBuildEvidence(f.revision,async()=>"jwt-fixture",f.fetcher,at));
    assert.ok(f.calls.every(c=>c.host==="api.github.com"));
  }
});
test("Studio evidence reader fails closed on missing grants, drift, foreign artifact, foreign run and unapproved workflow",async()=>{
  for(const options of [{grant:false},{write:true},{drift:true},{foreign:true},{badRedirect:true},{wrongWorkflow:true},{foreignRun:true},{missing:true}]){
    const f=studioBuildFixture(options);
    await assert.rejects(readStudioBuildEvidence(f.revision,async()=>"jwt-fixture",f.fetcher,Date.parse("2026-12-04T00:00:00Z")));
    assert.ok(f.calls.every(c=>c.method==="GET"||c.path==="/app/installations/7/access_tokens"));
    if(options.grant===false||options.write||options.foreign||options.badRedirect||options.wrongWorkflow||options.foreignRun||options.missing)
      assert.ok(f.calls.every(c=>c.host==="api.github.com"));
  }
});


function migrationContinuityFixture({changed=false,truncated=false,badJob=false,missing=false,drift=false,intentFormat=false,intentBad=false,intentBlobMismatch=false}={}){
  const revision="a".repeat(40),baseline="cb9251c6221d9aa482429bda5684ffb6a46822b4";
  const repository={id:123,full_name:"Trigenys/trigenys-studio",default_branch:"main"};
  const root="/repos/"+repository.full_name;
  const workflow=".github/workflows/appfactory-infrastructure-staging.yml";
  const paths=["package.json","package-lock.json","services/api/package.json","services/api/drizzle.config.ts","services/api/drizzle","services/api/src/db","services/api/scripts/migrate-staging.ts","services/api/scripts/staging-db-readiness.ts","services/api/scripts/verify-staging-db.ts",workflow,".appfactory/staging-migration-request.json"];
  const run={id:50013515349,run_attempt:1,head_sha:baseline,path:workflow,event:"push",head_branch:"main",status:"completed",conclusion:"success",repository,head_repository:repository};
  let heads=0;
  const fetcher=async(input,init)=>{
    const url=new URL(String(input)),p=url.pathname;
    if(p===root+"/installation")return response({id:7,permissions:{actions:"read",contents:"read"}});
    if(p==="/app/installations/7/access_tokens"){
      assert.deepEqual(JSON.parse(init.body),{repositories:["trigenys-studio"],permissions:{actions:"read",contents:"read"}});
      return response({token:"scoped-fixture",permissions:{actions:"read",contents:"read"}});
    }
    assert.equal(init.headers.Authorization,"Bearer scoped-fixture");
    assert.equal(init.method,"GET");
    if(p===root)return response(repository);
    if(p===root+"/git/ref/heads/main")return response({object:{sha:drift&&heads++>0?"d".repeat(40):revision}});
    if(p===root+"/actions/runs/50013515349/attempts/1")return response(run);
    if(p===root+"/actions/jobs/154168891151")return response({id:154168891151,run_id:run.id,head_sha:baseline,name:"Apply reviewed staging-only schema migrations",status:"completed",conclusion:badJob?"failure":"success",steps:[{name:"Lease, validate, migrate, verify journal and runtime grant metadata",status:"completed",conclusion:"success"}]});
    if(p===root+"/contents/.appfactory/staging-migration-request.json"){
      const candidate=url.searchParams.get("ref")===revision;
      const intent={schemaVersion:1,contract:"studio-staging-migration:v1",repository:repository.full_name,environment:"staging",database:"trigenys_studio_staging",recipe:"drizzle-migrate"};
      const value=candidate&&intentBad?{...intent,extra:true}:candidate?Object.fromEntries(Object.entries(intent).reverse()):intent;
      return response({type:"file",encoding:"base64",content:Buffer.from(JSON.stringify(value)).toString("base64"),sha:(candidate?(intentBlobMismatch?"b":"e"):"f").repeat(40)});
    }
    if(p===root+"/git/commits/"+baseline)return response({sha:baseline,tree:{sha:"b".repeat(40)}});
    if(p===root+"/git/commits/"+revision)return response({sha:revision,tree:{sha:"c".repeat(40)}});
    if(p===root+"/git/trees/"+"b".repeat(40)||p===root+"/git/trees/"+"c".repeat(40)){
      const candidate=p.endsWith("c".repeat(40));
      assert.equal(url.searchParams.get("recursive"),"1");
      return response({sha:(candidate?"c":"b").repeat(40),truncated:candidate&&truncated,tree:paths.filter(path=>!(candidate&&missing&&path==="package-lock.json")).map(path=>{
        const directory=["services/api/drizzle","services/api/src/db"].includes(path);
        return {path,type:directory?"tree":"blob",mode:directory?"040000":"100644",sha:(candidate&&((changed&&path==="services/api/drizzle")||((intentFormat||intentBad||intentBlobMismatch)&&path===".appfactory/staging-migration-request.json"))?"e":"f").repeat(40)};
      })});
    }
    throw Error("Unexpected request");
  };
  return {revision,fetcher,baseline};
}
test("Studio migration source continuity verifies the exact successful migration job and matching source trees",async()=>{
  const f=migrationContinuityFixture();
  const result=await readStudioMigrationContinuity(f.revision,async()=>"jwt",f.fetcher);
  assert.equal(result.status,"MIGRATION_SOURCE_CONTINUITY_ONLY");
  assert.equal(result.baseline,f.baseline);
  assert.equal(result.pathsChecked,11);
  assert.equal(result.liveDatabaseVerified,false);
});
test("Studio migration continuity rejects changed migration tree, missing path, truncated inventory, failed job and changed main",async()=>{
  for(const options of [{changed:true},{truncated:true},{badJob:true},{missing:true},{drift:true}]){
    const f=migrationContinuityFixture(options);
    await assert.rejects(readStudioMigrationContinuity(f.revision,async()=>"jwt",f.fetcher));
  }
});


async function studioDbReceiptFixture({receipt={},run={},job={},artifact={},method=0,filename="studio-staging-db-receipt.json"}={}){
  const revision="a".repeat(40),repository={id:123,full_name:"Trigenys/trigenys-studio"},now=Date.parse("2026-12-04T12:05:00Z");
  const journalSha256="b".repeat(64),value={schemaVersion:1,kind:"STUDIO_STAGING_DB_READ_ONLY",repository:repository.full_name,
    database:"trigenys_studio_staging",revision,runId:"44",runAttempt:"1",migrations:15,tables:30,journalSha256,
    checkedAt:"2026-12-04T12:03:00Z",readOnly:true,isolation:"repeatable read",clientTlsPolicy:"verify-full",runtimeGrants:true,auditAcl:true,deploymentAuthorized:false,...receipt};
  const zip=await zipFixture(value,filename,method);
  return {...zip,now,authority:{revision,repositoryId:123,workflowBlobSha:"5f895a5be6f722032f433608fe16a54d73495ab0",
    expectedJournalSha256:journalSha256,expectedMigrations:15,
    run:{id:44,run_attempt:1,path:".github/workflows/appfactory-infrastructure-staging.yml",event:"push",head_branch:"main",head_sha:revision,status:"completed",conclusion:"success",repository,head_repository:repository,...run},
    job:{id:45,run_id:44,head_sha:revision,name:"Apply reviewed staging-only schema migrations",status:"completed",conclusion:"success",started_at:"2026-12-04T12:00:00Z",completed_at:"2026-12-04T12:04:00Z",
      steps:["Lease, validate, migrate, verify journal and runtime grant metadata","Publish bounded database qualification receipt"].map(name=>({name,status:"completed",conclusion:"success"})),...job},
    artifact:{id:55,size_in_bytes:zip.bytes.length,name:"studio-staging-db-44-1",expired:false,expires_at:"2026-12-11T12:00:00Z",digest:zip.digest,
      workflow_run:{id:44,repository_id:123,head_repository_id:123,head_sha:revision,head_branch:"main"},...artifact}}};
}
test("Studio DB receipt binds exact main migration job, artifact, journal digest and observation time",async()=>{
  const f=await studioDbReceiptFixture();
  const result=await verifyStudioDbReceiptEvidence(f.authority,f.bytes,f.now);
  assert.equal(result.status,"VERIFIED_FRESH_STAGING_DB_RECEIPT");
  assert.equal(result.migrations,15);
  assert.equal(result.tables,30);
  assert.equal(result.liveDatabaseVerifiedAtReceipt,true);
  assert.equal(result.deploymentAuthorized,false);
  await assert.rejects(verifyStudioDbReceiptEvidence(f.authority,f.bytes,f.now+16*60*1000));
  await assert.rejects(verifyStudioDbReceiptEvidence({...f.authority,expectedJournalSha256:"c".repeat(64)},f.bytes,f.now));
  await assert.rejects(verifyStudioDbReceiptEvidence({...f.authority,workflowBlobSha:"c".repeat(40)},f.bytes,f.now));
});
test("Studio DB receipt fails closed on stale or mismatched evidence and unexpected archive contents",async()=>{
  for(const options of [
    {receipt:{revision:"c".repeat(40)}},{receipt:{checkedAt:"2026-12-04T11:59:59Z"}},{receipt:{checkedAt:"2026-12-04T12:05:01Z"}},
    {receipt:{readOnly:false}},{receipt:{deploymentAuthorized:true}},{receipt:{extra:"unexpected"}},{receipt:{journalSha256:"c".repeat(64)}},
    {run:{event:"pull_request"}},{job:{conclusion:"failure"}},{job:{steps:[]}},{artifact:{expired:true}},{artifact:{digest:"sha256:"+"0".repeat(64)}},
    {method:8},{filename:"other.json"}
  ]){
    const f=await studioDbReceiptFixture(options);
    await assert.rejects(verifyStudioDbReceiptEvidence(f.authority,f.bytes,f.now));
  }
});


async function freshDbReaderFixture({pending=false,foreign=false,foreignRun=false,stale=false,wrongWorkflow=false,duplicate=false,oldSchema=false}={}){
  const base=migrationContinuityFixture(),revision=base.revision;
  const journalSha256="bc74c49e94a182e3d9796d1df1c051b7bb0604a098dd1889a11812c018f00e76";
  const f=await studioDbReceiptFixture({receipt:{journalSha256,migrations:oldSchema?19:21,tables:oldSchema?36:37,...(stale?{checkedAt:"2026-12-04T11:40:00Z"}:{})},job:stale?{started_at:"2026-12-04T11:39:00Z",completed_at:"2026-12-04T11:41:00Z"}:{}});
  const run=f.authority.run,job=f.authority.job,artifact=f.authority.artifact;
  if(foreign)artifact.workflow_run.head_repository_id=999;
  let downloads=0,authorityRequests=0,baselineRequests=0,mainReads=0,total=0;
  const fetcher=async(input,init)=>{
    total++;
    const u=new URL(String(input)),p=u.pathname;
    if(u.hostname==="fixture.blob.core.windows.net"){
      assert.equal(init.headers,undefined);downloads++;
      return new Response(f.bytes);
    }
    const root="/repos/Trigenys/trigenys-studio";
    if(p==="/app/installations/7/access_tokens")authorityRequests++;
    if(p===root+"/git/ref/heads/main")mainReads++;
    if(p===root+"/actions/runs/50013515349/attempts/1")baselineRequests++;
    if(p===root+"/contents/.github/workflows/appfactory-infrastructure-staging.yml"){
      assert.equal(u.searchParams.get("ref"),revision);
      return response({type:"file",encoding:"base64",content:Buffer.from("reviewed workflow").toString("base64"),sha:wrongWorkflow?"b".repeat(40):f.authority.workflowBlobSha});
    }
    if(p===root+"/actions/workflows/appfactory-infrastructure-staging.yml/runs"){
      assert.equal(u.searchParams.get("head_sha"),revision);
      const runs=foreignRun?[{...run,head_repository:{...run.head_repository,id:999}}]:pending?[run,{...run,id:45,status:"in_progress",conclusion:null}]:duplicate?[run,run]:[run];
      return response({total_count:runs.length,workflow_runs:runs});
    }
    if(p===root+"/actions/runs/44/attempts/1/jobs")return response({total_count:1,jobs:[job]});
    if(p===root+"/actions/jobs/45")return response(job);
    if(p===root+"/actions/runs/44/artifacts")return response({total_count:1,artifacts:[artifact]});
    if(p===root+"/actions/artifacts/55/zip")return new Response(null,{status:302,headers:{location:"https://fixture.blob.core.windows.net/receipt"}});
    return base.fetcher(input,init);
  };
  return {revision,fetcher,now:f.now,downloads:()=>downloads,counts:()=>({authorityRequests,baselineRequests}),requests:()=>({mainReads,total})};
}
test("Studio fresh DB reader checks source continuity, exact run attempt and independent pinned journal digest",async()=>{
  const f=await freshDbReaderFixture();
  const result=await readStudioFreshDbReceipt(f.revision,async()=>"jwt",f.fetcher,f.now);
  assert.equal(result.status,"VERIFIED_FRESH_STAGING_DB_RECEIPT");
  assert.equal(result.migrations,21);
  assert.equal(result.tables,37);
  assert.equal(result.deploymentAuthorized,false);
  assert.equal(f.downloads(),1);
});
test("Studio fresh DB reader refuses pending newer runs, foreign artifacts, wrong workflow, duplicates, stale receipts and foreign runs",async()=>{
  for(const opts of [{pending:true},{foreign:true},{wrongWorkflow:true},{duplicate:true},{stale:true},{foreignRun:true},{oldSchema:true}]){
    const f=await freshDbReaderFixture(opts);
    await assert.rejects(readStudioFreshDbReceipt(f.revision,async()=>"jwt",f.fetcher,f.now));
    if(opts.pending||opts.foreign||opts.wrongWorkflow||opts.duplicate||opts.foreignRun)assert.equal(f.downloads(),0);
  }
});


test("Studio migration continuity accepts only the same reviewed declaration semantics despite formatting changes",async()=>{
  const f=migrationContinuityFixture({intentFormat:true});
  assert.equal((await readStudioMigrationContinuity(f.revision,async()=>"jwt",f.fetcher)).pathsChecked,11);
  for(const opts of [{intentBad:true},{intentBlobMismatch:true},{intentFormat:true,changed:true}]){
    const fixture=migrationContinuityFixture(opts);
    await assert.rejects(readStudioMigrationContinuity(fixture.revision,async()=>"jwt",fixture.fetcher));
  }
});


test("combined Studio DB evidence uses one restricted identity and checks historical continuity once",async()=>{
  const f=await freshDbReaderFixture();
  const result=await withStudioDbEvidenceReader(f.revision,async()=>"jwt",async reader=>{
    const first=await reader.continuity();
    assert.equal(first.status,"MIGRATION_SOURCE_CONTINUITY_ONLY");
    assert.equal(await reader.inputs(async token=>token),"scoped-fixture");
    const fresh=await reader.fresh(f.now);
    assert.deepEqual(await reader.continuity(),first);
    return fresh;
  },f.fetcher);
  assert.equal(result.status,"VERIFIED_FRESH_STAGING_DB_RECEIPT");
  assert.deepEqual(f.counts(),{authorityRequests:1,baselineRequests:1});
  // main once before and once after the group, whatever the number of reads in it.
  assert.equal(f.requests().mainReads,2);
});
test("combined Studio DB evidence still refuses when main moves during the group",async()=>{
  const f=await freshDbReaderFixture();let heads=0;
  const moved=async(input,init)=>String(input).endsWith("/git/ref/heads/main")&&heads++>0?
    response({object:{sha:"d".repeat(40)}}):f.fetcher(input,init);
  let ran=false;
  await assert.rejects(withStudioDbEvidenceReader(f.revision,async()=>"jwt",async()=>{ran=true;return "unused";},moved));
  assert.equal(ran,true);
  assert.equal(heads,2);
});
test("a caller that rechecks main itself reads it once here, and a stale main is still refused up front",async()=>{
  const f=await freshDbReaderFixture();
  const result=await withStudioDbEvidenceReader(f.revision,async()=>"jwt",reader=>reader.fresh(f.now),f.fetcher,{recheckMain:false});
  assert.equal(result.status,"VERIFIED_FRESH_STAGING_DB_RECEIPT");
  assert.equal(f.requests().mainReads,1);
  const stale=await freshDbReaderFixture();let ran=false;
  const moved=async(input,init)=>String(input).endsWith("/git/ref/heads/main")?
    response({object:{sha:"d".repeat(40)}}):stale.fetcher(input,init);
  await assert.rejects(withStudioDbEvidenceReader(stale.revision,async()=>"jwt",async()=>{ran=true;},moved,{recheckMain:false}));
  assert.equal(ran,false);
});

test("Statecraft uses only its registered organization repository and scoped read token",async()=>{
 const env={GITHUB_APP_ID:"100",GITHUB_PRIVATE_KEY:"org-key",SCHOOLOS_GITHUB_APP_ID:"200",SCHOOLOS_GITHUB_PRIVATE_KEY:"school-key"};
 assert.deepEqual(roadmapAppCredentials("statecraft",env),roadmapAppCredentials("virtual-learn",env));
 const calls=[];
 const r=await readRoadmap("statecraft",async()=>"fixture-jwt",async(url,init)=>{
   calls.push(url);
   if(url.endsWith("/installation")){assert.ok(url.endsWith("/repos/Trigenys/statecraft/installation"));return response({id:9});}
   if(url.endsWith("/access_tokens")){assert.deepEqual(JSON.parse(init.body),{repositories:["statecraft"],permissions:{contents:"read",issues:"read"}});return response({token:"fixture-token"});}
   assert.ok(url.startsWith("https://api.github.com/repos/Trigenys/statecraft/"));
   if(url.includes("/git/ref/heads/main"))return response({object:{sha}});
   if(url.includes("/contents/.appfactory/roadmap.json")){assert.ok(url.endsWith(sha));return file({schemaVersion:1,id:"statecraft"});}
   if(url.includes("/contents/.github/project-config.json"))return file({project:{title:"Statecraft Development"}});
   if(url.includes("/contents/.appfactory/project-planning"))return new Response(null,{status:404});
   if(url.includes("/issues?"))return response([{number:1,title:"[Epic] Product engineering",state:"open"}]);
   throw Error("unexpected request");
 });
 assert.equal(r.status,"ok");assert.equal(r.repository,"Trigenys/statecraft");assert.equal(r.commit,sha);assert.equal(r.issues.length,1);
 assert.equal(calls.filter(x=>x.endsWith("/access_tokens")).length,1);
 assert.deepEqual(await readRoadmap("statecraft",async()=>"jwt",async()=>new Response(null,{status:404})),{status:"denied"});
});
