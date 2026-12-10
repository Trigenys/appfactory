import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import test from "node:test";
import ts from "typescript";

// Compile the actual reviewed modules into an isolated fixture. All provider
// calls are intercepted; unexpected URLs fail instead of reaching a network.
const compiled=fs.mkdtempSync(path.join(os.tmpdir(),"af-d1-modules-"));
for(const name of ["brownfield-worker","service-cloudflare","d1-worker","hyperdrive","worker-readiness","wrangler-deploy-command","r2-provisioning"]){
 const source=fs.readFileSync("src/"+name+".ts","utf8");
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/from "(\.\/[^"]+)"/g,'from "$1.mjs"');
 fs.writeFileSync(path.join(compiled,name+".mjs"),js);
}
const {provisionBrownfieldWorker}=await import(pathToFileURL(path.join(compiled,"brownfield-worker.mjs")).href);
const {d1DatabaseName,validateD1Gate,d1DeployCommand,d1TriggerCommand}=await import(pathToFileURL(path.join(compiled,"d1-worker.mjs")).href);
test.after(()=>fs.rmSync(compiled,{recursive:true,force:true}));
const repo={id:123,name:"example",full_name:"Trigenys/example",html_url:"https://github.example.test/Trigenys/example",default_branch:"trunk",owner:{id:42,login:"Trigenys"}};
const account="a".repeat(32), id="11111111-2222-4333-8444-555555555555";
const env={CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_PAGES_D1_TOKEN:"synthetic-resource-only",CLOUDFLARE_API_TOKEN:"synthetic-build-only",CLOUDFLARE_BUILD_TOKEN_UUID:"normal-build"};
const request={repository:repo.full_name,runtime:"typescript-wrangler",environment:"production",rootDirectory:"/",d1:{recipe:"migrations"}};
const expected={enabled:true,recipe:"migrations",databaseName:"example-db",buildCompleted:true};
function fake({existing=false,missingToken=false,failList=false,failBuild=false,changedIdentity=false,staleBuild=false,unclaimedWorker=false,incompleteEvidence=false,sharedToken=false,duplicateShared=false,duplicateDedicated=false,failSubdomain=false,failHead=false}={}){
 const writes=[],reads=[];
 let marker=null,sha="initial",worker=unclaimedWorker,trigger=null,variables={},builds=[];
 let databases=existing?[{name:"example-db",uuid:id}]:[];
 const cloud=result=>Response.json({success:true,result});
 const notFound=()=>new Response("not found",{status:404});
 const mock=async(input,init={})=>{
  const u=new URL(String(input)), method=init.method??"GET", key=method+" "+u.pathname;
  const body=typeof init.body==="string"?JSON.parse(init.body):null;
  if(method==="GET")reads.push(key);else writes.push(key);
  if(u.hostname==="api.github.com"){
   if(u.pathname==="/repos/Trigenys/example")return Response.json(repo);
   if(u.pathname.endsWith("/contents/.appfactory/worker-infrastructure.json")){
    if(method==="GET")return marker?Response.json({sha:"marker-sha",encoding:"base64",content:Buffer.from(JSON.stringify(marker)).toString("base64")}):notFound();
    assert.equal(body.branch,"trunk");marker=JSON.parse(Buffer.from(body.content,"base64").toString("utf8"));sha="marked";
    return Response.json({commit:{sha}});
   }
   if(u.pathname.endsWith("/git/ref/heads/trunk"))return failHead&&marker?new Response("synthetic-sensitive-github-body",{status:500}):Response.json({object:{sha}});
   if(u.pathname.includes("/contents/"))return notFound();
   assert.fail("unexpected fake GitHub operation "+key);
  }
  assert.equal(u.hostname,"api.cloudflare.com","network disabled");
  const p=u.pathname.replace("/client/v4/accounts/"+account,"");
  const auth=new Headers(init.headers).get("authorization");
  // Boolean assertions avoid including even fixture credentials in failure text.
  assert.ok(auth==="Bearer "+(p.startsWith("/builds/")?env.CLOUDFLARE_API_TOKEN:env.CLOUDFLARE_PAGES_D1_TOKEN),"credential routing");
  if(p==="/d1/database"){
   if(method==="GET"){
    assert.equal(u.searchParams.get("name"),"example-db");
    if(failList)return Response.json({success:false,errors:[{code:1,message:env.CLOUDFLARE_PAGES_D1_TOKEN}]},{status:403});
    return cloud(changedIdentity&&marker?[{name:"example-db",uuid:"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}]:databases);
   }
   assert.deepEqual(body,{name:"example-db"});
   assert.equal(databases.length,0);databases=[{name:body.name,uuid:id}];return cloud(databases[0]);
  }
  if(p==="/workers/scripts"&&method==="GET")return cloud(worker?[{id:"example-api",tag:"tag"}]:[]);
  if(p==="/workers/workers"&&method==="POST"){worker=true;return cloud({id:"worker-id",name:body.name});}
  if(p==="/workers/scripts/example-api"&&method==="PUT")return cloud({});
  if(p==="/workers/subdomain")return failSubdomain?Response.json({success:false,errors:[{code:1,message:"synthetic-sensitive-provider-body"}]},{status:403}):cloud({subdomain:"example"});
  if(p==="/workers/scripts/example-api/secrets")return cloud([]);
  if(p==="/builds/tokens")return cloud([
   ...(missingToken?[]:[{build_token_name:"AppFactory D1 Builds",build_token_uuid:"d1-build"},{build_token_name:"AppFactory D1 R2 Builds",build_token_uuid:"combined-build"}]),
   {build_token_name:"AppFactory R2 Builds",build_token_uuid:"r2-build"},
   ...(sharedToken?[{build_token_name:"appfactory-api build token",build_token_uuid:"shared-build"}]:[]),
   ...(duplicateShared?[{build_token_name:"appfactory-api build token",build_token_uuid:"another-shared"}]:[]),
   ...(duplicateDedicated?[{build_token_name:"AppFactory D1 Builds",build_token_uuid:"another-dedicated"}]:[])
  ]);
  if(p==="/builds/workers/tag/triggers")return cloud(trigger?[trigger]:[]);
  if(p==="/builds/repos/connections"&&method==="PUT")return cloud({repo_connection_uuid:"connection"});
  if(p==="/builds/triggers"&&method==="POST"){
   if(body.deploy_command.length>256)return Response.json({success:false,errors:[{code:1,message:"synthetic command length limit"}]},{status:400});
   trigger={...body,trigger_uuid:"trigger",repo_connection:{repo_connection_uuid:"connection",provider_type:"github",provider_account_id:"42",repo_id:"123"}};
   if(staleBuild)builds=[{build_uuid:"stale",build_outcome:"success",build_trigger_metadata:{commit_hash:sha,branch:"trunk",build_token_uuid:"normal-build",deploy_command:"old"}}];
   if(incompleteEvidence)builds=[{build_uuid:"incomplete",build_outcome:"success",build_trigger_metadata:{commit_hash:sha,branch:"trunk",build_token_uuid:"d1-build"}}];
   return cloud(trigger);
  }
  if(p==="/builds/triggers/trigger"&&method==="PATCH"){trigger={...trigger,...body};return cloud(trigger);}
  if(p==="/builds/triggers/trigger/environment_variables"){
   if(method==="GET")return cloud(variables);
   variables={...variables,...body};return cloud(variables);
  }
  if(p==="/builds/workers/tag/builds")return cloud(builds);
  if(p==="/builds/triggers/trigger/builds"&&method==="POST"){
   const build={build_uuid:"build-"+(builds.length+1),build_outcome:failBuild?"fail":"success",build_trigger_metadata:{commit_hash:body.commit_hash,branch:body.branch,build_token_uuid:trigger.build_token_uuid,build_command:trigger.build_command,deploy_command:trigger.deploy_command,root_directory:trigger.root_directory}};
   builds.unshift(build);return cloud(build);
  }
  // D1 must never fetch potentially sensitive provider log excerpts.
  assert.fail("unexpected fake Cloudflare operation "+key);
 };
 return {writes,reads, mock, state:()=>({marker,sha,worker,trigger,variables,builds,databases})};
}
async function withFake(options,fn){
 const fixture=fake(options),saved=globalThis.fetch;
 globalThis.fetch=fixture.mock;
 try{return await fn(fixture);}finally{globalThis.fetch=saved;}
}
const provision=(overrides={})=>provisionBrownfieldWorker("synthetic-github-only",env,repo.full_name,{...request,...overrides});
const code=(error,name)=>error.code===name;

test("deterministic D1 name uses canonical repository slug without collisions",()=>{
 assert.equal(d1DatabaseName("Trigenys/trigenys-commerce"),"trigenys-commerce-db");
 assert.notEqual(d1DatabaseName("Trigenys/a-b"),d1DatabaseName("Trigenys/ab"));
 for(const bad of ["Trigenys/A","Other/a","Trigenys/a.b","Trigenys/a_b","Trigenys/a/../b","Trigenys/"+("x".repeat(61))])assert.throws(()=>d1DatabaseName(bad),e=>code(e,"D1_DATABASE_NAME_INVALID"));
});
test("D1 request creates once, records identity and second converged call performs zero writes",async()=>{
 await withFake({},async f=>{
  const first=await provision();assert.deepEqual(first.d1,expected);
  assert.equal(first.builds.reused,false);assert.equal(f.state().marker.d1DatabaseId,id);
  assert.equal(f.state().trigger.root_directory,"/");assert.deepEqual(f.state().trigger.path_includes,["**"]);
  const recipe=f.state().variables.APPFACTORY_DEPLOY_COMMAND.value;
  assert.match(recipe,/d1 migrations apply example-db --remote/);
  assert.ok(recipe.indexOf("d1 migrations apply")<recipe.indexOf(" deploy --config"));
  assert.equal(f.state().trigger.deploy_command,await d1TriggerCommand(recipe));
  assert.ok(f.state().trigger.deploy_command.length<=256);
  assert.equal(f.writes.filter(x=>x.includes("/d1/database")).length,1);
  const count=f.writes.length;
  const replay=await provision();assert.deepEqual(replay.d1,expected);assert.equal(replay.builds.reused,true);
  assert.equal(f.writes.length,count,"converged call must perform zero writes");
 });
});
test("D1 reuses an exact existing database and /backend is accepted",async()=>{
 await withFake({existing:true},async f=>{
  assert.deepEqual((await provision({rootDirectory:"/backend"})).d1,expected);
  assert.equal(f.writes.filter(x=>x.includes("/d1/database")).length,0);
  assert.equal(f.state().trigger.root_directory,"/backend");
 });
});
test("D1 accepts reviewed npm workspace and resolves pinned Wrangler",async()=>{
 await withFake({},async f=>{
  assert.deepEqual((await provision({rootDirectory:"/services/api"})).d1,expected);
  assert.match(f.state().variables.APPFACTORY_DEPLOY_COMMAND.value,/npm exec --no -- wrangler d1 migrations apply/);
 });
});
test("D1 invalid recipe, extra fields, runtime and roots fail before provider writes",async()=>{
 for(const [overrides,error] of [
  [{d1:{recipe:"other"}},"D1_RECIPE_FORBIDDEN"],
  [{d1:{recipe:"migrations",databaseName:"foreign"}},"D1_GATE_INVALID"],
  [{d1:null},"D1_GATE_INVALID"],
  [{runtime:"python-pywrangler",rootDirectory:"/backend"},"D1_RUNTIME_FORBIDDEN"],
  [{rootDirectory:"/../backend"},"ROOT_DIRECTORY_FORBIDDEN"],
  [{rootDirectory:"/src"},"ROOT_DIRECTORY_FORBIDDEN"],
  [{rootDirectory:""},"ROOT_DIRECTORY_FORBIDDEN"],
  [{deployCommand:"echo unsafe"},"BUILD_COMMAND_FORBIDDEN"],
  [{workerName:"foreign"},"WORKER_NAME_FORBIDDEN"],
  [{environment:"staging"},"TYPESCRIPT_STAGING_RECIPE_NOT_QUALIFIED"],
  [{runtimeSecrets:{EXAMPLE_TEST:"synthetic"}},"D1_RECIPE_COMBINATION_FORBIDDEN"]
 ])await withFake({},async f=>{
  await assert.rejects(provision(overrides),e=>code(e,error));assert.deepEqual(f.writes,[]);
 });
});
test("D1 missing build permission fails before provider mutation",async()=>{
 await withFake({missingToken:true},async f=>{
  await assert.rejects(provision(),e=>code(e,"D1_BUILD_TOKEN_REQUIRED")&&e.requiredPermissions.includes("D1 Edit"));assert.deepEqual(f.writes,[]);
 });
});
test("D1 resource denial does not reflect provider secret",async()=>{
 await withFake({failList:true},async f=>{
  await assert.rejects(provision(),e=>{
   assert.ok(!e.message.includes(env.CLOUDFLARE_PAGES_D1_TOKEN),"redaction");
   return e.requiredPermissions.includes("D1 Edit");
  });assert.deepEqual(f.writes,[]);
 });
});
test("failed D1 build is not reported as deployed and raw provider logs are not fetched",async()=>{
 await withFake({failBuild:true},async f=>{
  await assert.rejects(provision(),e=>code(e,"CLOUDFLARE_WORKERS_BUILD_FAILED"));
  assert.ok(!f.reads.some(x=>x.endsWith("/logs")));
 });
});
test("D1 marker cannot silently rebind or lose migration gate",async()=>{
 await withFake({changedIdentity:true},async f=>{
  await provision();const count=f.writes.length;
  await assert.rejects(provision(),e=>code(e,"D1_DATABASE_IDENTITY_MISMATCH"));
  await assert.rejects(provision({d1:undefined}),e=>code(e,"D1_GATE_REMOVAL_FORBIDDEN"));
  assert.equal(f.writes.length,count);
 });
});
test("D1 successful old-recipe build cannot substitute for exact migration evidence",async()=>{
 await withFake({staleBuild:true},async f=>{
  const result=await provision();
  assert.equal(result.builds.reused,false);assert.notEqual(result.builds.buildUuid,"stale");
 });
});
test("R2-only and Python retain legacy commands and absent D1 result",async()=>{
 for(const input of [{d1:undefined,r2:{recipe:"private-media"},rootDirectory:"/backend"},{d1:undefined,runtime:"python-pywrangler",rootDirectory:"/backend"}]){
  await withFake({},async f=>{
   const result=await provision(input);
   assert.deepEqual(result.d1,{enabled:false,recipe:null,databaseName:null,buildCompleted:false});
   assert.equal(f.writes.filter(x=>x.includes("/d1/database")).length,0);
   if(input.r2){assert.equal(result.r2.buildCompleted,true);assert.match(f.state().variables.APPFACTORY_DEPLOY_COMMAND.value,/r2 bucket info/);}
   else{assert.equal(result.worker.runtime,"python-pywrangler");assert.match(f.state().trigger.deploy_command,/pywrangler deploy/);}
  });
 }
});
test("combined D1 and R2 selects dedicated registered token and preserves order",async()=>{
 await withFake({},async f=>{
  const result=await provision({r2:{recipe:"private-media"}});
  assert.equal(result.r2.buildCompleted,true);assert.deepEqual(result.d1,expected);
  const t=f.state().trigger;assert.equal(t.build_token_uuid,"combined-build");
  const recipe=f.state().variables.APPFACTORY_DEPLOY_COMMAND.value;
  assert.ok(recipe.indexOf("r2 bucket info")<recipe.indexOf("d1 migrations apply"));
  assert.equal(t.deploy_command,await d1TriggerCommand(recipe));
  const count=f.writes.length;await provision({r2:{recipe:"private-media"}});assert.equal(f.writes.length,count);
 });
});

const base="./node_modules/.bin/wrangler deploy --config wrangler.production.jsonc --keep-vars";
const identity={databaseName:"example-db",databaseId:id,workerName:"example-api",accountId:account};
const original=JSON.stringify({name:"example-api",main:"src/index.ts",d1_databases:[{binding:"DB",database_name:"example-db",database_id:"REPLACE_AFTER_WRANGLER_D1_CREATE",migrations_dir:"migrations"}]},null,2).replace('"main":','// comment\n  "main":');
function shellFixture(source,fail=false){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"af-d1-shell-"));
 try{
  fs.mkdirSync(path.join(dir,"node_modules/.bin"),{recursive:true});
  fs.mkdirSync(path.join(dir,"migrations"));
  fs.writeFileSync(path.join(dir,"migrations/0001_init.sql"),"CREATE TABLE sample(id INTEGER);");
  fs.writeFileSync(path.join(dir,"wrangler.production.jsonc"),source);
  fs.writeFileSync(path.join(dir,"node_modules/.bin/wrangler"),[
    "#!/usr/bin/env node",
    'const fs=require("node:fs");const args=process.argv.slice(2);',
    'const config=JSON.parse(fs.readFileSync(args[args.indexOf("--config")+1],"utf8"));',
    'fs.appendFileSync("calls.jsonl",JSON.stringify({args,config})+"\\n");',
    'if(args[0]==="d1"&&process.env.FAIL_MIGRATION==="1")process.exit(17);'
  ].join("\n"),{mode:0o700});
  const result=spawnSync("bash",["-c",d1DeployCommand(base,"./node_modules/.bin/wrangler",identity)],{cwd:dir,encoding:"utf8",env:{PATH:process.env.PATH,NODE_PATH:path.resolve("node_modules"),FAIL_MIGRATION:fail?"1":"0"}});
  const calls=fs.existsSync(path.join(dir,"calls.jsonl"))?fs.readFileSync(path.join(dir,"calls.jsonl"),"utf8").trim().split("\n").map(JSON.parse):[];
  return {status:result.status,calls,unchanged:fs.readFileSync(path.join(dir,"wrangler.production.jsonc"),"utf8")===source,temps:fs.readdirSync(dir).filter(x=>x.startsWith(".appfactory-d1."))};
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
test("real generated shell uses one temporary config for migrations then deploy, preserves source",()=>{
 const r=shellFixture(original);assert.equal(r.status,0);assert.equal(r.calls.length,2);
 assert.deepEqual(r.calls[0].args.slice(0,5),["d1","migrations","apply","example-db","--remote"]);
 assert.equal(r.calls[1].args[0],"deploy");assert.ok(r.calls[1].args.includes("--keep-vars"));
 assert.deepEqual(r.calls[0].config,r.calls[1].config);assert.equal(r.calls[0].config.d1_databases[0].database_id,id);
 assert.equal(r.unchanged,true);assert.deepEqual(r.temps,[]);
});
test("migration failure prevents deploy and removes temporary config",()=>{
 const r=shellFixture(original,true);assert.equal(r.status,17);assert.equal(r.calls.length,1);assert.equal(r.unchanged,true);assert.deepEqual(r.temps,[]);
});
test("config with foreign database, worker, account or extra binding fails closed",()=>{
 for(const source of [
  original.replace("REPLACE_AFTER_WRANGLER_D1_CREATE","aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"),
  original.replace("example-api","foreign-api"),
  original.replace("example-db","foreign-db"),
  original.replace('"binding": "DB"','"binding": "OTHER"'),
  original.replace('"migrations_dir": "migrations"','"migrations_dir": "../other"'),
  original.replace('"name":','"account_id":"foreign","name":'),
  original.replace('"d1_databases": [','"d1_databases": [{},')
 ]){
  const r=shellFixture(source);assert.notEqual(r.status,0);assert.deepEqual(r.calls,[]);assert.equal(r.unchanged,true);assert.deepEqual(r.temps,[]);
 }
 assert.throws(()=>d1DeployCommand(base,"./node_modules/.bin/wrangler",{...identity,databaseId:"bad; echo bad"}),e=>code(e,"D1_IDENTITY_INVALID"));
});
test("gate helper is strict and CI includes the offline suite",()=>{
 validateD1Gate("typescript-wrangler",{recipe:"migrations"});
 assert.throws(()=>validateD1Gate("typescript-wrangler",[]),e=>code(e,"D1_GATE_INVALID"));
 const pkg=JSON.parse(fs.readFileSync("package.json","utf8"));
 assert.equal(pkg.scripts["test:d1-worker-build"],"node --test test/d1-worker-build.test.mjs");
 assert.match(fs.readFileSync(".github/workflows/ci.yml","utf8"),/npm run test:d1-worker-build/);
});

test("D1 refuses an unclaimed existing Worker before database creation",async()=>{
 await withFake({unclaimedWorker:true},async f=>{
  await assert.rejects(provision(),e=>code(e,"BROWNFIELD_WORKER_UNCLAIMED"));
  assert.deepEqual(f.writes,[]);
 });
});
test("incomplete current build evidence fails closed without starting another build",async()=>{
 await withFake({incompleteEvidence:true},async f=>{
  await assert.rejects(provision(),e=>code(e,"D1_BUILD_EVIDENCE_MISMATCH"));
  assert.ok(!f.writes.some(x=>x.endsWith("/builds/triggers/trigger/builds")));
 });
});

test("D1 reuses the established AppFactory deployment token without creating credentials",async()=>{
 for(const r2 of [undefined,{recipe:"private-media"}]){
  await withFake({missingToken:true,sharedToken:true},async f=>{
   const result=await provision({r2});
   assert.deepEqual(result.d1,expected);
   assert.equal(f.state().trigger.build_token_uuid,"shared-build");
   assert.match(f.state().variables.APPFACTORY_DEPLOY_COMMAND.value,/d1 migrations apply example-db --remote/);
   assert.ok(!f.writes.some(x=>x.includes("/builds/tokens")));
   const count=f.writes.length;
   assert.equal((await provision({r2})).builds.reused,true);
   assert.equal(f.writes.length,count);
  });
 }
});
test("dedicated D1 build token takes precedence over shared registered token",async()=>{
 await withFake({sharedToken:true},async f=>{
  await provision();
  assert.equal(f.state().trigger.build_token_uuid,"d1-build");
 });
});
test("ambiguous token registration fails closed without falling back or writing",async()=>{
 for(const options of [{missingToken:true,sharedToken:true,duplicateShared:true},{sharedToken:true,duplicateDedicated:true}]){
  await withFake(options,async f=>{
   await assert.rejects(provision(),e=>code(e,"D1_BUILD_TOKEN_REQUIRED"));
   assert.deepEqual(f.writes,[]);
  });
 }
});
test("a reused central token still cannot bypass failed D1 migration gate",async()=>{
 await withFake({missingToken:true,sharedToken:true,failBuild:true},async f=>{
  await assert.rejects(provision(),e=>code(e,"CLOUDFLARE_WORKERS_BUILD_FAILED")&&e.requiredPermissions.includes("D1 Edit"));
  assert.equal(f.state().trigger.build_token_uuid,"shared-build");
  assert.ok(!f.reads.some(x=>x.endsWith("/logs")));
 });
});
test("unclassified D1 failure is logged as a body-free tag while the response stays generic",async()=>{
 const {unclassifiedFailureTag}=await import(pathToFileURL(path.join(compiled,"brownfield-worker.mjs")).href);
 assert.equal(unclassifiedFailureTag(new Error("GitHub API 500 on /repos/o/r/contents/x: secret-body")),"Error: GitHub API 500 on /repos/o/r/contents/x");
 assert.equal(unclassifiedFailureTag(new TypeError("x is undefined")),"TypeError: x is undefined");
 assert.equal(unclassifiedFailureTag("boom"),"string");
 const logged=[],saved=console.error;console.error=(...a)=>logged.push(a.join(" "));
 try{await withFake({},async f=>{f.mock=undefined;globalThis.fetch=async()=>{throw new TypeError("network down: leaked-token");};
  await assert.rejects(provision(),e=>code(e,"D1_PROVISIONING_FAILED"));});}finally{console.error=saved;}
 assert.ok(logged.some(l=>l.includes("TypeError: network down")));
 assert.ok(!logged.some(l=>l.includes("leaked-token")));
});

test("unclassified provider failures identify the fixed phase and status without provider details",async()=>{
 await withFake({failSubdomain:true},async f=>{
  await assert.rejects(provision(),e=>code(e,"D1_PROVISIONING_FAILED")&&e.message==="Managed D1 Worker provisioning failed at worker-subdomain (provider HTTP 403)."&&!e.message.includes("synthetic-sensitive")&&e.requiredPermissions.length===0);
  assert.ok(!f.writes.some(x=>x.includes("/builds/triggers")));
 });
});
test("existing ownership marker replay reports a scoped GitHub read failure without body",async()=>{
 await withFake({failHead:true},async f=>{
  await provision();
  const writes=f.writes.length;
  await assert.rejects(provision(),e=>code(e,"D1_PROVISIONING_FAILED")&&e.message==="Managed D1 Worker provisioning failed at ownership-marker-write."&&!e.message.includes("synthetic-sensitive"));
  assert.equal(f.writes.length,writes);
 });
});

test("bounded trigger binds exact recipe and refuses missing or altered command before execution",async()=>{
 const recipe="printf reviewed";
 const trigger=await d1TriggerCommand(recipe);
 assert.ok(trigger.length<=256);
 assert.notEqual(trigger,await d1TriggerCommand(recipe+" "));
 for(const value of [undefined,"printf foreign",recipe+" "]){
  const result=spawnSync("bash",["-c",trigger],{encoding:"utf8",env:{PATH:process.env.PATH,...(value===undefined?{}:{APPFACTORY_DEPLOY_COMMAND:value})}});
  assert.notEqual(result.status,0);assert.equal(result.stdout,"");
 }
 const ok=spawnSync("bash",["-c",trigger],{encoding:"utf8",env:{PATH:process.env.PATH,APPFACTORY_DEPLOY_COMMAND:recipe}});
 assert.equal(ok.status,0);assert.equal(ok.stdout,"reviewed");
});
