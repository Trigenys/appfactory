import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const data=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const registry=data(compile(fs.readFileSync("src/interservice-contracts.ts","utf8")));
const js=compile(fs.readFileSync("src/backup-ops-lifecycle.ts","utf8")).replace(/from "\.\/interservice-contracts"/g,'from "'+registry+'"');
const {evaluateBackupReadiness:evaluate,authorizeBackupOperation:authorize,assessInsightOneShotBudget:assess}=await import(data(js));
const id="virtual-learn-authority:pilot-v1",now=1800000000,ref="refs/heads/main";
const fixture=()=>({observedAt:now,tenant:"virtual-learn",storageRepository:"authority",
  service:"virtual-learn-trust-backup.service",timer:"virtual-learn-trust-backup.timer",
  grant:{status:"active",expiresAt:now+10*86400,mode:"append-only",maxBytes:64*1024**2,maxObjects:256,maxObjectBytes:8*1024**2,
    maxRequestsPerMinute:120,maxRequestsPerDay:5000,usedBytes:15201,usedObjects:10},
  hostIdentityVerified:true,unitHashesVerified:true,cgroupLimitsVerified:true,localDiskBudgetVerified:true,
  lingerEnabled:true,timerEnabled:true,timerActive:true,lastVerifiedServiceBackupAt:now-100});
const run=mutate=>{const e=fixture();mutate(e);return evaluate(id,e,now);};
test("verified synthetic evidence qualifies readiness, not execution",()=>{
  assert.deepEqual(evaluate(id,fixture(),now),{status:"QUALIFIED",blockers:[],next:"MONITOR"});
});
test("unknown, expired, too short or excessive grants stop at review",()=>{
  for(const patch of [{status:"unknown"},{status:"expired"},{expiresAt:now},{expiresAt:now+3600},{expiresAt:now+31*86400},{expiresAt:undefined}]){
    assert.equal(run(e=>Object.assign(e.grant,patch)).next,"REVIEW_GRANT");
  }
});
test("nonwriter or excessive and malformed quotas refused",()=>{
  for(const patch of [{mode:"maintenance"},{mode:"read-only"},{maxBytes:65*1024**2},{maxObjects:257},{maxObjectBytes:9*1024**2},{maxRequestsPerDay:5001},{maxRequestsPerMinute:121},{maxBytes:-1},{maxObjects:NaN}]){
    assert.deepEqual(run(e=>Object.assign(e.grant,patch)).blockers,["GRANT_POLICY_MISMATCH"]);
  }
});
test("near-full or missing usage blocks activation",()=>{
  for(const patch of [{usedBytes:64*1024**2},{usedObjects:205},{usedBytes:undefined},{usedObjects:-1}]){
    assert.deepEqual(run(e=>Object.assign(e.grant,patch)).blockers,["QUOTA_REVIEW_REQUIRED"]);
  }
});
test("stale or future observations and cross-tenant, cross-unit scope refused",()=>{
  for(const patch of [{observedAt:now-301},{observedAt:now+1}])
    assert.deepEqual(run(e=>Object.assign(e,patch)).blockers,["STALE_OR_INVALID_EVIDENCE"]);
  for(const patch of [{tenant:"insight"},{storageRepository:"postgres17"},{service:"ssh.service"},{timer:"unrelated.timer"}])
    assert.deepEqual(run(e=>Object.assign(e,patch)).blockers,["SCOPE_MISMATCH"]);
});
test("host qualification and operational proof are independent gates",()=>{
  for(const k of ["hostIdentityVerified","unitHashesVerified","cgroupLimitsVerified","localDiskBudgetVerified"])
    assert.equal(run(e=>e[k]=false).next,"QUALIFY_HOST");
  for(const k of ["lingerEnabled","timerEnabled","timerActive"])
    assert.equal(run(e=>e[k]=false).next,"REVIEW_ENABLEMENT");
  for(const t of [null,now-27*3600,now+1])
    assert.equal(run(e=>e.lastVerifiedServiceBackupAt=t).next,"VERIFY_SERVICE_BACKUP");
});
test("exact caller and planned contract still confer no authorization",()=>{
  const claims={repository:"Trigenys/Virtual-Learn",ref,workflow_ref:"Trigenys/Virtual-Learn/.github/workflows/appfactory-backup-ops.yml@"+ref,event_name:"workflow_dispatch"};
  assert.throws(()=>authorize(claims,ref,{contract:id}),{code:"BACKUP_CONTRACT_NOT_ENABLED"});
  for(const patch of [{repository:"Trigenys/trigenys-studio"},{ref:"refs/heads/feature"},{event_name:"push"},{workflow_ref:"other"}])
    assert.throws(()=>authorize({...claims,...patch},ref,{contract:id}),{code:"BACKUP_CALLER_FORBIDDEN"});
  for(const body of [null,[],{}, {contract:"__proto__"},{contract:"constructor"},{contract:id,worker:"other"},{contract:id,command:"anything"},{contract:id,secret:"fixture"}])
    assert.throws(()=>authorize(claims,ref,body),{code:"BACKUP_CONTRACT_FORBIDDEN"});
});

test("Insight one-shot scope is registered without qualifying scheduled evidence",()=>{
  const insight="insight-postgres17:pilot-v1";
  assert.deepEqual(evaluate(insight,fixture(),now).blockers,["SCOPE_MISMATCH"]);
  const e={...fixture(),tenant:"insight",storageRepository:"postgres17"};
  assert.deepEqual(evaluate(insight,e,now).blockers,["ONE_SHOT_POLICY_NOT_QUALIFIED"]);
  assert.deepEqual(evaluate(insight,{...e,observedAt:now-301},now).blockers,["STALE_OR_INVALID_EVIDENCE"]);
  for(const grant of [{status:"unknown"},{status:"expired"},{status:"active",expiresAt:now}]){
    assert.deepEqual(evaluate(insight,{...e,grant},now).blockers,["GRANT_REVIEW_REQUIRED"]);
  }
  assert.deepEqual(evaluate(id,e,now).blockers,["SCOPE_MISMATCH"]);
});
test("planned Insight one-shot cannot authorize any caller",()=>{
  const insight="insight-postgres17:pilot-v1";
  for(const repository of ["EagleFox31/Trigenys-Insight","Trigenys/Virtual-Learn","Trigenys/trigenys-studio"]){
    const claims={repository,ref,workflow_ref:repository+"/.github/workflows/appfactory-backup-ops.yml@"+ref,event_name:"workflow_dispatch"};
    assert.throws(()=>authorize(claims,ref,{contract:insight}),{code:"BACKUP_CONTRACT_NOT_ENABLED"});
  }
});

const budget=()=>({observedAt:now,tenant:"insight",storageRepository:"postgres17",
 workspaceFreeBytes:2*1024**3,archiveBudgetBytes:32*1024**2,
 addedStorageBytes:40*1024**2,addedStorageObjects:20,largestStorageObjectBytes:4*1024**2,
 requestsPerMinute:60,requestsPerDay:300,executionWindowSeconds:1200,grant:fixture().grant});
test("Insight candidate capacity fits but never authorizes or qualifies readiness",()=>{
 const e=budget();
 assert.deepEqual(assess(e,now),{status:"FITS",reason:"CAPACITY_ONLY_LIVE_GATES_REQUIRED",authorized:false});
 assert.equal(evaluate("insight-postgres17:pilot-v1",{...fixture(),...e},now).status,"BLOCKED");
});
test("Insight capacity rejects foreign and stale evidence and consumer limit violations",()=>{
 for(const patch of [{tenant:"virtual-learn"},{storageRepository:"authority"}])
   assert.equal(assess({...budget(),...patch},now).reason,"SCOPE_MISMATCH");
 for(const observedAt of [now-301,now+1,NaN])
   assert.equal(assess({...budget(),observedAt},now).reason,"STALE_OR_INVALID_EVIDENCE");
 for(const patch of [{archiveBudgetBytes:0},{archiveBudgetBytes:256*1024**2+1},{workspaceFreeBytes:2*1024**3-1}])
   assert.equal(assess({...budget(),...patch},now).reason,"CONSUMER_BUDGET_MISMATCH");
});
test("Insight capacity rejects invalid and exhausted grants or insufficient expiry",()=>{
 for(const patch of [{status:"unknown"},{mode:"maintenance"},{expiresAt:now+1200}])
   assert.equal(assess({...budget(),grant:{...budget().grant,...patch}},now).reason,"GRANT_REVIEW_REQUIRED");
 for(const patch of [{usedBytes:undefined},{maxObjects:0},{maxObjectBytes:NaN}])
   assert.equal(assess({...budget(),grant:{...budget().grant,...patch}},now).reason,"STORAGE_BUDGET_UNKNOWN_OR_INVALID");
 for(const patch of [{usedBytes:32*1024**2},{usedObjects:250},{maxObjectBytes:1024},{maxRequestsPerMinute:59},{maxRequestsPerDay:299}])
   assert.equal(assess({...budget(),grant:{...budget().grant,...patch}},now).reason,"STORAGE_BUDGET_EXCEEDS_GRANT");
});
test("Insight capacity rejects unknown and contradictory incremental bounds",()=>{
 for(const patch of [{addedStorageBytes:undefined},{addedStorageObjects:0},{largestStorageObjectBytes:41*1024**2},{requestsPerDay:59},{requestsPerMinute:1.5}])
   assert.equal(assess({...budget(),...patch},now).reason,"STORAGE_BUDGET_UNKNOWN_OR_INVALID");
});


// Replay the retained-state measurements from Storage #49 CI 48259878931.
// This exercises arithmetic only, not transient peak bounds or live readiness.
test("Insight measured single-archive replay is non-authorizing and unknown peaks block",()=>{
 const e={...budget(),archiveBudgetBytes:38539784,addedStorageBytes:38545015,addedStorageObjects:6,
 largestStorageObjectBytes:17791433,requestsPerMinute:126,requestsPerDay:126,
 grant:{...budget().grant,maxBytes:64*1024**2,maxObjects:1000,maxObjectBytes:32*1024**2,
 maxRequestsPerMinute:240,maxRequestsPerDay:5000,usedBytes:607,usedObjects:2}};
 assert.deepEqual(assess(e,now),{status:"FITS",reason:"CAPACITY_ONLY_LIVE_GATES_REQUIRED",authorized:false});
 assert.equal(evaluate("insight-postgres17:pilot-v1",{...fixture(),...e},now).status,"BLOCKED");
 assert.equal(assess({...e,addedStorageBytes:undefined},now).reason,"STORAGE_BUDGET_UNKNOWN_OR_INVALID");
 assert.equal(assess({...e,addedStorageObjects:undefined},now).reason,"STORAGE_BUDGET_UNKNOWN_OR_INVALID");
 assert.equal(assess({...e,grant:{...e.grant,maxRequestsPerMinute:120}},now).reason,"STORAGE_BUDGET_EXCEEDS_GRANT");
});
