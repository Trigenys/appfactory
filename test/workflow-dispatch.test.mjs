import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import {DatabaseSync} from "node:sqlite";
const moduleURL=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const compile=p=>ts.transpileModule(fs.readFileSync(p,"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const transportUrl=moduleURL(compile("src/workflow-dispatch.ts"));
const {inspectWorkflowInstallation,resolveWorkflowContract,scopedWorkflowToken,workflowPreflight,dispatchWorkflow,readWorkflowRun}=await import(transportUrl);
const {coordinateWorkflowDispatch,recordedWorkflowRun}=await import(moduleURL(compile("src/workflow-dispatch-coordinator.ts").replace('"./workflow-dispatch"','"'+transportUrl+'"')));
const id="studio-staging-r2:v1",repo="Trigenys/trigenys-studio",workflow="appfactory-infrastructure-staging.yml";
const base="https://api.github.com/repos/"+repo+"/actions";
const runId=123456,html="https://github.com/"+repo+"/actions/runs/"+runId;
const receipt={workflow_run_id:runId,run_url:base+"/runs/"+runId,html_url:html};
const tokenData={token:"fixture-token",permissions:{actions:"write",contents:"read",metadata:"read"},repositories:[{full_name:repo}]};
test("contract rejects any caller supplied repository, ref, inputs or prototype name",()=>{
  for(const v of ["__proto__","constructor","production",{},null,{contract:id,ref:"other"}])assert.throws(()=>resolveWorkflowContract(v),{code:"WORKFLOW_CONTRACT_FORBIDDEN"});
  assert.deepEqual(resolveWorkflowContract(id).inputs,{prepare_r2:"true",prepare_hyperdrive:"false"});
});
test("least-privilege token mint, preflight, exact dispatch and scoped status",async()=>{
  const calls=[];
  const transport=async(url,init)=>{
    calls.push({url,init});
    if(url.includes("/access_tokens"))return Response.json(tokenData);
    if(url.endsWith("/dispatches"))return Response.json(receipt);
    if(url.endsWith("/runs/"+runId))return Response.json({id:runId,path:".github/workflows/"+workflow,head_branch:"main",event:"workflow_dispatch",repository:{full_name:repo},status:"completed",conclusion:"success"});
    return Response.json({path:".github/workflows/"+workflow,state:"active"});
  };
  const token=await scopedWorkflowToken(id,"123","fixture-jwt",transport);
  assert.equal(token,"fixture-token");
  assert.deepEqual(JSON.parse(calls[0].init.body),{repositories:["trigenys-studio"],permissions:{actions:"write",contents:"read"}});
  await workflowPreflight(id,token,transport);
  assert.equal(await dispatchWorkflow(id,token,transport),runId);
  assert.equal(calls[2].url,base+"/workflows/"+workflow+"/dispatches");
  assert.deepEqual(JSON.parse(calls[2].init.body),{ref:"main",inputs:{prepare_r2:"true",prepare_hyperdrive:"false"}});
  assert.equal((await readWorkflowRun(id,runId,token,transport)).conclusion,"success");
  assert.ok(calls.every(x=>x.init.redirect==="manual"&&x.init.headers["X-GitHub-Api-Version"]==="2026-03-10"));
});
test("refuse missing permission, unexpected repositories, ambiguous response and foreign run",async()=>{
  let calls=0;
  const transport=async()=>{calls++;return new Response(null,{status:422})};
  await assert.rejects(scopedWorkflowToken(id,"123","jwt",transport),{code:"WORKFLOW_TOKEN_HTTP_422"});
  assert.equal(calls,1);
  await assert.rejects(scopedWorkflowToken(id,"123","jwt",async()=>Response.json({...tokenData,repositories:[{full_name:"Trigenys/other"}]})),{code:"WORKFLOW_TOKEN_SCOPE_INVALID"});
  await assert.rejects(scopedWorkflowToken(id,"123","jwt",async()=>Response.json({...tokenData,permissions:{actions:"read"}})),{code:"WORKFLOW_TOKEN_SCOPE_INVALID"});
  for(const status of [204,403,429,500])await assert.rejects(dispatchWorkflow(id,"token",async()=>new Response(null,{status})),{code:"WORKFLOW_DISPATCH_HTTP_"+status});
  await assert.rejects(dispatchWorkflow(id,"token",async()=>Response.json({...receipt,html_url:"https://other.example"})),{code:"WORKFLOW_RECEIPT_INVALID"});
  await assert.rejects(workflowPreflight(id,"token",async()=>Response.json({path:".github/workflows/"+workflow,state:"disabled_manually"})),{code:"WORKFLOW_NOT_ACTIVE"});
  await assert.rejects(readWorkflowRun(id,runId,"token",async()=>Response.json({id:runId,path:".github/workflows/other.yml",head_branch:"main",event:"workflow_dispatch",repository:{full_name:repo},status:"completed",conclusion:"success"})),{code:"WORKFLOW_RUN_SCOPE_INVALID"});
});
function database(){
  const sql=new DatabaseSync(":memory:");
  sql.exec(fs.readFileSync("migrations/workflow-dispatch/0001_dispatch.sql","utf8"));
  return {sql,prepare(q){return {bind(...args){return {async run(){return {success:true,meta:{changes:Number(sql.prepare(q).run(...args).changes)}}},async first(){return sql.prepare(q).get(...args)??null}}}}}};
}
test("durable one-shot claim blocks concurrency and replays recorded run",async()=>{
  const db=database();
  let release;const hold=new Promise(r=>{release=r});
  let calls=0;
  const first=coordinateWorkflowDispatch(db,id,"actor-1",async()=>{calls++;await hold;return runId});
  await assert.rejects(coordinateWorkflowDispatch(db,id,"actor-2",async()=>{calls++;return runId}),{code:"WORKFLOW_RECOVERY_REQUIRED"});
  release();
  assert.deepEqual(await first,{status:"DISPATCHED",runId});
  assert.deepEqual(await coordinateWorkflowDispatch(db,id,"actor-2",async()=>{calls++;return 9}),{status:"ALREADY_DISPATCHED",runId});
  assert.equal(await recordedWorkflowRun(db,id),runId);
  assert.equal(calls,1);
  assert.equal(db.sql.prepare("SELECT actor_id FROM appfactory_workflow_dispatch").get().actor_id,"actor-1");
});
test("ambiguous provider outcome cannot be retried",async()=>{
  const db=database();let calls=0;
  await assert.rejects(coordinateWorkflowDispatch(db,id,"actor",async()=>{calls++;throw Error("lost response")}),{code:"WORKFLOW_RECOVERY_REQUIRED"});
  await assert.rejects(coordinateWorkflowDispatch(db,id,"actor",async()=>{calls++;return runId}),{code:"WORKFLOW_RECOVERY_REQUIRED"});
  assert.equal(calls,1);
  await assert.rejects(recordedWorkflowRun(db,id),{code:"WORKFLOW_RECEIPT_UNAVAILABLE"});
  assert.equal(db.sql.prepare("SELECT state FROM appfactory_workflow_dispatch").get().state,"recovery_required");
});
test("RPC remains disabled by default and is not exposed through public HTTP",()=>{
  const broker=fs.readFileSync("src/workflow-broker.ts","utf8");
  const index=fs.readFileSync("src/index.ts","utf8");
  assert.match(broker,/WORKFLOW_DISPATCH_ENABLED!=="true"/);
  assert.match(broker,/createGitHubAppJwt/);
  assert.doesNotMatch(index,/url\.pathname[^\n]*workflow-dispatch/);
  assert.doesNotMatch(broker,/return token|console\./);
});

test("RPC private helper is hidden and qualification cannot dispatch or claim",()=>{
  const broker=fs.readFileSync("src/workflow-broker.ts","utf8");
  assert.match(broker,/#requireEnabled\(\)/);
  assert.doesNotMatch(broker,/private requireEnabled/);
  const probe=broker.slice(broker.indexOf("async probeApprovedWorkflow"),broker.indexOf("async dispatchApprovedWorkflow"));
  assert.match(probe,/scopedWorkflowToken/);
  assert.match(probe,/workflowPreflight/);
  assert.doesNotMatch(probe,/coordinateWorkflowDispatch|dispatchWorkflow\(|return token|COMMAND_CENTER_DB/);
});

test("status accepts only documented exact workflow paths, including the main suffix",async()=>{
  const run={id:runId,path:".github/workflows/"+workflow+"@main",head_branch:"main",event:"workflow_dispatch",repository:{full_name:repo},status:"completed",conclusion:"success"};
  assert.equal((await readWorkflowRun(id,runId,"token",async()=>Response.json(run))).conclusion,"success");
  for(const suffix of ["@other","@refs/heads/other","@main/extra"]){
    await assert.rejects(readWorkflowRun(id,runId,"token",async()=>Response.json({...run,path:".github/workflows/"+workflow+suffix})),{code:"WORKFLOW_RUN_SCOPE_INVALID"});
  }
  await assert.rejects(readWorkflowRun(id,runId,"token",async()=>Response.json({...run,head_branch:"other"})),{code:"WORKFLOW_RUN_SCOPE_INVALID"});
});
test("status token requests Actions read, rejects broader grants",async()=>{
  const transport=async(_url,init)=>{
    assert.deepEqual(JSON.parse(init.body),{repositories:["trigenys-studio"],permissions:{actions:"read",contents:"read"}});
    return Response.json({...tokenData,permissions:{...tokenData.permissions,actions:"read"}});
  };
  assert.equal(await scopedWorkflowToken(id,"123","jwt",transport,"read"),"fixture-token");
  await assert.rejects(scopedWorkflowToken(id,"123","jwt",async()=>Response.json(tokenData),"read"),{code:"WORKFLOW_TOKEN_SCOPE_INVALID"});
  await assert.rejects(scopedWorkflowToken(id,"123","jwt",async()=>Response.json({...tokenData,permissions:{actions:"write",contents:"write"}})),{code:"WORKFLOW_TOKEN_SCOPE_INVALID"});
});

test("read-only installation diagnosis distinguishes absent Actions grant from repository or app mismatch",async()=>{
  const installation={id:123,app_id:456,account:{login:"Trigenys"},suspended_at:null,permissions:{actions:"write",contents:"write"}};
  let calls=0;
  await inspectWorkflowInstallation(id,"123","456","jwt",async(url,init)=>{
    calls++;
    assert.equal(url,"https://api.github.com/repos/"+repo+"/installation");
    assert.equal(init.method,undefined);
    assert.equal(init.redirect,"manual");
    return Response.json(installation);
  });
  assert.equal(calls,1);
  for(const [patch,code] of [
    [{permissions:{actions:"read",contents:"write"}},"WORKFLOW_ACTIONS_WRITE_NOT_GRANTED"],
    [{permissions:{contents:"write"}},"WORKFLOW_ACTIONS_WRITE_NOT_GRANTED"],
    [{permissions:{actions:"write"}},"WORKFLOW_CONTENTS_READ_NOT_GRANTED"],
    [{id:987},"WORKFLOW_INSTALLATION_MISMATCH"],
    [{app_id:987},"WORKFLOW_INSTALLATION_MISMATCH"],
    [{account:{login:"other"}},"WORKFLOW_INSTALLATION_MISMATCH"],
    [{suspended_at:"2026-12-03"},"WORKFLOW_INSTALLATION_UNAVAILABLE"],
  ])await assert.rejects(inspectWorkflowInstallation(id,"123","456","jwt",async()=>Response.json({...installation,...patch})),{code});
  await assert.rejects(inspectWorkflowInstallation(id,"123","456","jwt",async()=>new Response(null,{status:404})),{code:"WORKFLOW_INSTALLATION_HTTP_404"});
});
