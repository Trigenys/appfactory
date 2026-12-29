import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
const source=fs.readFileSync("src/typescript-staging-recipe.ts","utf8");
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const data=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const r2=data(compile(fs.readFileSync("src/r2-provisioning.ts","utf8")));
const {qualifyTypeScriptStagingConfig,stagingWranglerCommand,qualifyStudioStagingRelease,planStudioStagingVersion}=await import(data(compile(source).replace('from "./r2-provisioning"','from "'+r2+'"')));
const identity={repository:"Trigenys/trigenys-studio",worker:"trigenys-studio-staging-api",mediaBucket:"staging-trigenys-studio-media-isolated",hyperdriveId:"a".repeat(32)};
const vars=Object.fromEntries(["PUBLISHER","CMS","RADAR","EMAIL","WHATSAPP","LLM","METRICS","MEDIA"].map(key=>["INTEGRATION_"+key+"_MODE","mock"]));
const fixture=()=>({name:identity.worker,main:"src/index.ts",compatibility_date:"2026-11-01",workers_dev:false,preview_urls:false,vars:{...vars,ROADMAP_SYNC_ENABLED:"false",RECONCILIATION_SYNC_ENABLED:"false"},hyperdrive:[{binding:"HYPERDRIVE",id:"appfactory-managed-hyperdrive"}],r2_buckets:[{binding:"VISUALS",bucket_name:identity.mediaBucket}]});
const qualify=(c,i=identity)=>qualifyTypeScriptStagingConfig(JSON.stringify(c),i);
test("qualified artifact injects only independently supplied staging identity",()=>{
  const raw=fixture();const output=JSON.parse(qualify(raw));
  assert.equal(output.name,identity.worker);
  assert.equal(output.hyperdrive[0].id,identity.hyperdriveId);
  assert.equal(output.r2_buckets[0].bucket_name,identity.mediaBucket);
  assert.equal(raw.hyperdrive[0].id,"appfactory-managed-hyperdrive");
});
test("production configuration and non-isolated identities are denied",()=>{
  const changes=[{name:"trigenys-studio-api"},{workers_dev:true},{preview_urls:true},{r2_buckets:[{binding:"VISUALS",bucket_name:"trigenys-studio-media"}]},{hyperdrive:[{binding:"HYPERDRIVE",id:"b".repeat(32)}]}];
  for(const change of changes)assert.throws(()=>qualify({...fixture(),...change}),/STAGING_CONFIG_NOT_ISOLATED/);
  for(const i of [{...identity,worker:"trigenys-studio-api"},{...identity,mediaBucket:"trigenys-studio-media"},{...identity,hyperdriveId:"0".repeat(32)}])assert.throws(()=>qualify(fixture(),i),/STAGING_CONFIG_NOT_ISOLATED/);
});
test("deny hidden environment overrides, external routes and shared resource bindings",()=>{
  for(const key of ["env","routes","triggers","services","queues","kv_namespaces","d1_databases","durable_objects","unsafe"]){
    assert.throws(()=>qualify({...fixture(),[key]:{}}),/STAGING_CONFIG_NOT_ISOLATED/);
  }
});
test("deny live integrations, external origins and credentials in vars",()=>{
  for(const change of [{INTEGRATION_RADAR_MODE:"live"},{INTEGRATION_PUBLISHER_MODE:"live"},{ROADMAP_SYNC_ENABLED:"true"},{RECONCILIATION_SYNC_ENABLED:"probe"},{INSIGHT_BASE_URL:"https://insight.trigenys.com"},{API_TOKEN:"fixture"}]){
    const c=fixture();Object.assign(c.vars,change);assert.throws(()=>qualify(c),/STAGING_CONFIG_NOT_ISOLATED/);
  }
});
test("deployment command pins staging name and validated file, not production config",()=>{
  for(const root of ["/backend","/services/api"]){
    const command=stagingWranglerCommand(root,identity.worker);
    assert.match(command,/--config \.appfactory-qualified-staging\.json --name trigenys-studio-staging-api$/);
    assert.doesNotMatch(command,/production|--keep-vars/);
  }
  assert.throws(()=>stagingWranglerCommand("/backend","trigenys-studio-api"),/STAGING_CONFIG_NOT_ISOLATED/);
  assert.throws(()=>stagingWranglerCommand("/backend","bad;evil-staging-api"),/STAGING_CONFIG_NOT_ISOLATED/);
});

const studioConfig=()=>({
  "$schema": "../../node_modules/wrangler/config-schema.json",
  "name": "trigenys-studio-staging-api",
  "main": "src/index.ts",
  "compatibility_date": "2026-11-01",
  "compatibility_flags": [
    "nodejs_compat"
  ],
  "workers_dev": false,
  "preview_urls": false,
  "upload_source_maps": true,
  "observability": {
    "enabled": true
  },
  "assets": {
    "directory": "../../apps/web/dist",
    "binding": "ASSETS",
    "not_found_handling": "single-page-application",
    "run_worker_first": [
      "/*",
      "!/assets/*",
      "!/favicon.svg"
    ]
  },
  "vars": {
    "SERVICE_NAME": "trigenys-studio-staging-api",
    "ROADMAP_SYNC_ENABLED": "false",
    "RECONCILIATION_SYNC_ENABLED": "false",
    "INSIGHT_STUDIO_PUBLISHING_ENABLED": "false",
    "ALLOW_DEMO_IMPORTS": "false",
    "INTEGRATION_PUBLISHER_MODE": "mock",
    "INTEGRATION_CMS_MODE": "mock",
    "INTEGRATION_RADAR_MODE": "mock",
    "INTEGRATION_METRICS_MODE": "mock",
    "INTEGRATION_EMAIL_MODE": "mock",
    "INTEGRATION_WHATSAPP_MODE": "mock",
    "INTEGRATION_LLM_MODE": "mock",
    "INTEGRATION_MEDIA_MODE": "mock",
    "WHATSAPP_NOTIFY_EVENTS": "",
    "PASSKEY_RP_NAME": "Trigenys Studio Staging"
  },
  "hyperdrive": [
    {
      "binding": "HYPERDRIVE",
      "id": "appfactory-managed-hyperdrive"
    }
  ],
  "r2_buckets": [
    {
      "binding": "VISUALS",
      "bucket_name": "staging-trigenys-studio-media-isolated"
    }
  ]
});
test("Studio release candidate matches the actual reviewed configuration and fixes output target",()=>{
  const artifact=qualifyStudioStagingRelease(JSON.stringify(studioConfig()),identity);
  assert.deepEqual(JSON.parse(artifact.config).hyperdrive,[{binding:"HYPERDRIVE",id:identity.hyperdriveId}]);
  assert.match(artifact.deployCommand,/--config \.appfactory-qualified-staging\.json --name trigenys-studio-staging-api$/);
  assert.doesNotMatch(artifact.deployCommand,/production|--keep-vars/);
  assert.throws(()=>qualifyStudioStagingRelease(JSON.stringify(studioConfig()),{...identity,repository:"Trigenys/other"}),/STAGING_CONFIG_NOT_ISOLATED/);
});
test("Studio denies unknown variables, asset drift and privilege-enabling config",()=>{
  for(const [key,value] of [
    ["INSIGHT_STUDIO_PUBLISHING_ENABLED","true"],["ALLOW_DEMO_IMPORTS","true"],
    ["WORKFLOW_DISPATCH_ENABLED","true"],["ROADMAP_EVENT_REFRESH_ENABLED","true"],
    ["INTEGRATION_MEDIA_MODE","live"],["WHATSAPP_NOTIFY_EVENTS","task_assigned"],
    ["SERVICE_NAME","trigenys-studio-api"],["AUTH_BASE_URL","https://prod.invalid"],
    ["OIDC_APP","production"],["UNRECOGNIZED_FLAG","true"]
  ]){
    const c=studioConfig();c.vars[key]=value;
    assert.throws(()=>qualifyStudioStagingRelease(JSON.stringify(c),identity),/STAGING_CONFIG_NOT_ISOLATED/);
  }
  for(const patch of [
    {assets:{...studioConfig().assets,directory:"../../.."}},
    {assets:{...studioConfig().assets,binding:"OTHER"}},
    {assets:{...studioConfig().assets,run_worker_first:false}},
    {compatibility_flags:["nodejs_compat","allow_eval"]},
    {observability:{enabled:false}},{upload_source_maps:false},
    {r2_buckets:[{binding:"MEDIA_BUCKET",bucket_name:identity.mediaBucket}]}
  ])assert.throws(()=>qualifyStudioStagingRelease(JSON.stringify({...studioConfig(),...patch}),identity),/STAGING_CONFIG_NOT_ISOLATED/);
  const missing=studioConfig();delete missing.vars.INTEGRATION_MEDIA_MODE;
  assert.throws(()=>qualifyStudioStagingRelease(JSON.stringify(missing),identity),/STAGING_CONFIG_NOT_ISOLATED/);
});


const stagingRecipeModule = data(compile(source).replace('from "./r2-provisioning"','from "'+r2+'"'));
const hyperdriveModule = data(compile(fs.readFileSync("src/hyperdrive.ts","utf8")));
const idempotencyModule = data(compile(fs.readFileSync("src/idempotency.ts","utf8")));
const preflightSource = fs.readFileSync("src/studio-staging-release-preflight.ts","utf8");
const {qualifyStudioStagingReleaseInputs} = await import(data(compile(preflightSource)
  .replace('from "./idempotency"','from "'+idempotencyModule+'"')
  .replace('from "./hyperdrive"','from "'+hyperdriveModule+'"')
  .replace('from "./r2-provisioning"','from "'+r2+'"')
  .replace('from "./typescript-staging-recipe"','from "'+stagingRecipeModule+'"')));
const releaseRevision = "c".repeat(40);
function releaseFixture({config=studioConfig(), heads=[releaseRevision,releaseRevision], repository=identity.repository, branch="main", missingConfig=false, marker={fixture:true}, hd=identity.hyperdriveId, bucket=identity.mediaBucket}={}){
  const calls=[];
  const file=value=>({encoding:"base64",content:Buffer.from(JSON.stringify(value)).toString("base64"),sha:"b".repeat(40)});
  let cursor=0;
  const deps={
    repository:async()=>({full_name:repository,default_branch:branch}),
    head:async()=>heads[Math.min(cursor++,heads.length-1)],
    read:async(path,revision)=>{calls.push([path,revision]);return path.endsWith("wrangler.staging.jsonc")?(missingConfig?null:file(config)):file(marker);},
    hyperdrive:async revision=>{calls.push(["hyperdrive",revision]);return hd;},
    r2:async actual=>{assert.deepEqual(actual,marker);return bucket;}
  };
  return {deps,calls};
}
test("read-only first release preparation pins exact main and produces deterministic artifact",async()=>{
  const {deps,calls}=releaseFixture();
  const result=await qualifyStudioStagingReleaseInputs(releaseRevision,deps);
  assert.equal(result.status,"QUALIFIED_INPUTS_ONLY");
  assert.equal(result.revision,releaseRevision);
  assert.equal(result.configBlobSha,"b".repeat(40));
  assert.equal(result.worker,identity.worker);
  assert.equal(result.environment,"staging");
  assert.equal(result.configSha256,(await import("node:crypto")).createHash("sha256").update(result.config).digest("hex"));
  assert.equal(JSON.parse(result.config).hyperdrive[0].id,identity.hyperdriveId);
  assert.ok(calls.every(([,revision])=>revision===releaseRevision));
});
test("first release preparation rejects stale main before reads and after provider qualification",async()=>{
  const stale=releaseFixture({heads:["d".repeat(40)]});
  await assert.rejects(qualifyStudioStagingReleaseInputs(releaseRevision,stale.deps),{code:"STUDIO_STAGING_REVISION_STALE"});
  assert.equal(stale.calls.length,0);
  const drift=releaseFixture({heads:[releaseRevision,"d".repeat(40)]});
  await assert.rejects(qualifyStudioStagingReleaseInputs(releaseRevision,drift.deps),{code:"STUDIO_STAGING_REVISION_STALE"});
  assert.ok(drift.calls.length>0);
});
test("first release preparation rejects wrong repository, config or resource identities",async()=>{
  for(const opts of [{repository:"Trigenys/other"},{branch:"dev"},{missingConfig:true},{hd:"0".repeat(32)},{bucket:"trigenys-studio-media"},{config:{...studioConfig(),workers_dev:true}}]){
    const f=releaseFixture(opts);
    await assert.rejects(qualifyStudioStagingReleaseInputs(releaseRevision,f.deps));
  }
});


const evidenceSource=fs.readFileSync("src/studio-staging-build-evidence.ts","utf8");
const packageUrl=data(compile(fs.readFileSync("src/studio-staging-release-package.ts","utf8")));
const {decodeStudioReleasePackage}=await import(packageUrl);
const {validateStudioBuildMetadata,verifyStudioStagingBuildEvidence,readVerifiedStudioStagingPackage}=await import(data(compile(evidenceSource).replace('from "./studio-staging-release-package"','from "'+packageUrl+'"')));
const buildHash=async b=>(await import("node:crypto")).createHash("sha256").update(b).digest("hex");
// Minimal two-entry stored ZIP fixture, never extracted or executed.
function evidenceZip(files,{descriptor=false,reverse=false}={}){
  let offset=0;const local=[],central=[];
  for(const [name,value] of (reverse?[...files].reverse():files)){
    const filename=Buffer.from(name),bytes=Buffer.from(value);
    const l=Buffer.alloc(30),c=Buffer.alloc(46),d=descriptor?Buffer.alloc(16):Buffer.alloc(0);
    l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(descriptor?8:0,6);l.writeUInt32LE(descriptor?0:bytes.length,18);l.writeUInt32LE(descriptor?0:bytes.length,22);l.writeUInt16LE(filename.length,26);
    c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(descriptor?8:0,8);c.writeUInt32LE(bytes.length,20);c.writeUInt32LE(bytes.length,24);c.writeUInt16LE(filename.length,28);c.writeUInt32LE(offset,42);
    if(descriptor){d.writeUInt32LE(0x08074b50);d.writeUInt32LE(bytes.length,8);d.writeUInt32LE(bytes.length,12);}
    local.push(l,filename,bytes,d);central.push(c,filename);offset+=l.length+filename.length+bytes.length+d.length;
  }
  const directory=Buffer.concat(central),end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,directory,end]);
}
async function evidenceFixture(patch={},filename="staging-build.tar.gz",zipOptions={},packageBytes){
  const now=Date.parse("2026-12-04T10:00:00Z");
  const repository={id:123,full_name:"Trigenys/trigenys-studio"};
  const archive=packageBytes??(await import("node:zlib")).gzipSync(Buffer.from("synthetic build fixture"));
  const manifest={schemaVersion:1,kind:"OFFLINE_STAGING_BUILD_ONLY",repository:repository.full_name,revision:releaseRevision,event:"push",runId:"44",runAttempt:"1",nodeVersion:"v24.1.0",worker:identity.worker,sourceConfigSha256:"a".repeat(64),lockfileSha256:"b".repeat(64),archiveSha256:await buildHash(archive),syntheticHyperdrive:true,liveBindingsVerified:false,deployed:false,...patch};
  const bytes=evidenceZip([["manifest.json",JSON.stringify(manifest)],[filename,archive]],zipOptions);
  const authority={revision:releaseRevision,repositoryId:repository.id,workflowBlobSha:"b4667e9202095ba8276723be488d62312b2bd0be",sourceConfigSha256:"a".repeat(64),lockfileSha256:"b".repeat(64),
    run:{id:44,run_attempt:1,path:".github/workflows/staging-build-evidence.yml",head_sha:releaseRevision,head_branch:"main",event:"push",status:"completed",conclusion:"success",repository,head_repository:repository},
    artifact:{id:55,name:"studio-staging-build-44-1",size_in_bytes:bytes.length,expired:false,expires_at:"2026-12-11T10:00:00Z",digest:"sha256:"+await buildHash(bytes),workflow_run:{id:44,repository_id:repository.id,head_repository_id:repository.id,head_sha:releaseRevision,head_branch:"main"}}};
  return {authority,bytes,now,manifest};
}
test("offline build evidence verifies exact independent metadata and archive bytes",async()=>{
  const {authority,bytes,now,manifest}=await evidenceFixture();
  const result=await verifyStudioStagingBuildEvidence(authority,bytes,now);
  assert.equal(result.status,"VERIFIED_OFFLINE_BUILD_ONLY");
  assert.equal(result.archiveSha256,manifest.archiveSha256);
  assert.equal(result.deploymentAuthorized,false);
  assert.equal(result.liveBindingsVerified,false);
});
test("rejects unsuccessful or wrong-branch runs, wrong approved workflow, stale artifact and mismatched identity",async()=>{
  const {authority:a,now}=await evidenceFixture();
  for(const patch of [{event:"pull_request"},{head_branch:"dev"},{conclusion:"failure"},{head_sha:"d".repeat(40)},{run_attempt:2}]){
    assert.throws(()=>validateStudioBuildMetadata({...a,run:{...a.run,...patch}},now));
  }
  for(const patch of [{expired:true},{expires_at:"2026-12-03T10:00:00Z"},{name:"other"},{size_in_bytes:99_000_000}]){
    assert.throws(()=>validateStudioBuildMetadata({...a,artifact:{...a.artifact,...patch}},now));
  }
  assert.throws(()=>validateStudioBuildMetadata({...a,workflowBlobSha:"e".repeat(40)},now));
});
test("rejects altered wrapper, wrong manifest assertions, unexpected ZIP names and inner digest mismatch",async()=>{
  const {authority,bytes,now}=await evidenceFixture();
  const changed=Buffer.from(bytes);changed[35]^=1;
  await assert.rejects(verifyStudioStagingBuildEvidence(authority,changed,now),/STUDIO_BUILD_WRAPPER_MISMATCH/);
  for(const patch of [{revision:"f".repeat(40)},{runAttempt:"2"},{sourceConfigSha256:"c".repeat(64)},{lockfileSha256:"d".repeat(64)},{syntheticHyperdrive:false},{deployed:true},{archiveSha256:"e".repeat(64)}]){
    const f=await evidenceFixture(patch);
    await assert.rejects(verifyStudioStagingBuildEvidence(f.authority,f.bytes,f.now));
  }
  const bad=await evidenceFixture({},"unexpected.tar.gz");
  await assert.rejects(verifyStudioStagingBuildEvidence(bad.authority,bad.bytes,bad.now));
});

test("accepts GitHub upload-artifact stored ZIP order and signed data descriptors",async()=>{
  const {authority,bytes,now,manifest}=await evidenceFixture({},"staging-build.tar.gz",{descriptor:true,reverse:true});
  const result=await verifyStudioStagingBuildEvidence(authority,bytes,now);
  assert.equal(result.archiveSha256,manifest.archiveSha256);
});


const readinessSource=fs.readFileSync("src/studio-staging-readiness.ts","utf8");
const never= data("export const createGitHubAppJwt=()=>{throw Error('fixture only')};export const qualifyStudioStagingBuildFromGitHub=createGitHubAppJwt;export const prepareStudioStagingReleaseInputs=createGitHubAppJwt;export const readStudioMigrationContinuity=createGitHubAppJwt;export const readStudioFreshDbReceipt=createGitHubAppJwt;export const withStudioDbEvidenceReader=createGitHubAppJwt;export const withStudioReadAuthority=createGitHubAppJwt;");
const {qualifyStudioStagingReadiness,qualifyStudioStagingReleaseEvidence}=await import(data(compile(readinessSource)
  .replaceAll('from "./github"','from "'+never+'"')
  .replaceAll('from "./studio-staging-build-reader"','from "'+never+'"')
  .replaceAll('from "./studio-staging-build-evidence"','from "'+data("export const verifyStudioStagingBuildEvidence=()=>{throw Error('fixture only')}")+'"')
  .replaceAll('from "./studio-first-version-assembly"','from "'+data("export const qualifyStudioFirstVersionAssembly=()=>{throw Error('fixture only')}")+'"')
  .replaceAll('from "./studio-staging-release-preflight"','from "'+never+'"')
  .replaceAll('from "./roadmap-reader"','from "'+never+'"')));
function readinessFixture({build={},migration={},inputs={}}={}){
  const calls=[],sourceConfigSha256="a".repeat(64),repo="Trigenys/trigenys-studio";
  return {calls,deps:{
    build:async sha=>{calls.push(["build",sha]);return {status:"VERIFIED_OFFLINE_BUILD_ONLY",revision:sha,repository:repo,runId:1,runAttempt:1,artifactId:2,archiveSha256:"b".repeat(64),sourceConfigSha256,liveBindingsVerified:false,deploymentAuthorized:false,...build}},
    migration:async sha=>{calls.push(["migration",sha]);return {status:"MIGRATION_SOURCE_CONTINUITY_ONLY",revision:sha,baseline:"c".repeat(40),runId:3,jobId:4,pathsChecked:9,liveDatabaseVerified:false,...migration}},
    inputs:async sha=>{calls.push(["inputs",sha]);return {status:"QUALIFIED_INPUTS_ONLY",revision:sha,repository:repo,environment:"staging",worker:"trigenys-studio-staging-api",sourceConfigSha256,configBlobSha:"d".repeat(40),configSha256:"e".repeat(64),config:"fixture",deployCommand:"fixture",...inputs}}
  }};
}
test("Studio release readiness binds build, historical migration continuity and live resource readback without deployment authority",async()=>{
  const {deps,calls}=readinessFixture();
  const result=await qualifyStudioStagingReadiness(releaseRevision,deps);
  assert.deepEqual(calls.map(x=>x[0]),["build","migration","inputs"]);
  assert.ok(calls.every(x=>x[1]===releaseRevision));
  assert.equal(result.status,"RELEASE_INPUTS_QUALIFIED_ONLY");
  assert.equal(result.resourceReadbackVerified,true);
  assert.equal(result.liveDatabaseVerified,false);
  assert.equal(result.liveBindingsVerified,false);
  assert.equal(result.deploymentAuthorized,false);
  assert.equal("config" in result,false);
  assert.equal("deployCommand" in result,false);
});
test("Studio release readiness rejects cross-revision receipts and config substitution",async()=>{
  for(const opts of [{build:{revision:"f".repeat(40)}},{build:{deploymentAuthorized:true}},{migration:{revision:"f".repeat(40)}},{migration:{liveDatabaseVerified:true}},{inputs:{environment:"production"}},{inputs:{sourceConfigSha256:"f".repeat(64)}}]){
    const f=readinessFixture(opts);
    await assert.rejects(qualifyStudioStagingReadiness(releaseRevision,f.deps));
  }
});


test("final release evidence joins independently qualified database observation without authorizing deployment",async()=>{
  const ready=await qualifyStudioStagingReadiness(releaseRevision,readinessFixture().deps);
  const now=Date.parse("2026-12-04T12:05:00Z");
  const database={status:"VERIFIED_FRESH_STAGING_DB_RECEIPT",revision:releaseRevision,checkedAt:"2026-12-04T12:04:00Z",liveDatabaseVerifiedAtReceipt:true,deploymentAuthorized:false};
  const deps={readiness:async()=>ready,database:async()=>database};
  const result=await qualifyStudioStagingReleaseEvidence(releaseRevision,deps,()=>now);
  assert.equal(result.status,"STUDIO_RELEASE_EVIDENCE_QUALIFIED_ONLY");
  assert.equal(result.deploymentAuthorized,false);
  assert.equal(result.liveBindingsVerified,false);
  for(const patch of [{revision:"f".repeat(40)},{checkedAt:"2026-12-04T11:49:00Z"},{checkedAt:"2026-12-04T12:06:00Z"},{liveDatabaseVerifiedAtReceipt:false},{deploymentAuthorized:true}]){
    await assert.rejects(qualifyStudioStagingReleaseEvidence(releaseRevision,{...deps,database:async()=>({...database,...patch})},()=>now));
  }
  await assert.rejects(qualifyStudioStagingReleaseEvidence(releaseRevision,{...deps,readiness:async()=>({...ready,revision:"f".repeat(40)})},()=>now));
});


test("qualification dependency failure returns fixed phase and never provider details",async()=>{
  for(const [key,phase] of [["build","BUILD"],["migration","MIGRATION"],["inputs","RESOURCES"]]){
    const {deps}=readinessFixture();
    deps[key]=async()=>{throw Error("fixture-private-provider-message")};
    await assert.rejects(qualifyStudioStagingReadiness(releaseRevision,deps),e=>e.phase===phase&&e.message==="STUDIO_QUALIFICATION_"+phase+"_UNAVAILABLE"&&!String(e).includes("fixture-private"));
  }
  const ready=await qualifyStudioStagingReadiness(releaseRevision,readinessFixture().deps);
  await assert.rejects(qualifyStudioStagingReleaseEvidence(releaseRevision,{readiness:async()=>ready,database:async()=>{throw Error("ROADMAP_DENIED")}}),e=>e.phase==="DATABASE"&&e.message==="ROADMAP_DENIED");
});


// Canonical GNU tar fixture: no filesystem extraction and no executable payload.
function releaseTar(extra=[],omit=[]){
  const entries=[
    ["worker/","5",""],["worker/index.js","0","fixture module"],
    ["worker/index.js.map","0","fixture map"],["worker/README.md","0","fixture readme"],
    ["apps/web/dist/","5",""],["apps/web/dist/assets/","5",""],
    ["apps/web/dist/index.html","0","fixture HTML"],["apps/web/dist/assets/index-fixture.js","0","fixture JS"],
  ].filter(([name])=>!omit.includes(name)).concat(extra);
  const chunks=[];
  for(const [name,type,value] of entries){
    const header=Buffer.alloc(512),body=Buffer.from(value);
    header.write(name,0,100,"utf8");
    header.write(body.length.toString(8).padStart(11,"0")+"\0",124,12,"ascii");
    header.fill(32,148,156);
    header.write(type,156,1,"ascii");
    header.write("ustar  \0",257,8,"ascii");
    const checksum=header.reduce((a,b)=>a+b,0);
    header.write(checksum.toString(8).padStart(6,"0")+"\0 ",148,8,"ascii");
    chunks.push(header,body,Buffer.alloc((512-body.length%512)%512));
  }
  return Buffer.concat([...chunks,Buffer.alloc(1024)]);
}
test("verified release package returns only exact module, source map and bounded static assets",async()=>{
  const {gzipSync}=await import("node:zlib");
  const f=await evidenceFixture({},"staging-build.tar.gz",{},gzipSync(releaseTar()));
  const result=await readVerifiedStudioStagingPackage(f.authority,f.bytes,f.now);
  assert.equal(result.receipt.deploymentAuthorized,false);
  assert.equal(Buffer.from(result.package.module).toString(),"fixture module");
  assert.deepEqual([...result.package.assets.keys()],["index.html","assets/index-fixture.js"]);
});
test("release package refuses unsupported layout, duplicate names, missing files and malformed or oversized archives",async()=>{
  const {gzipSync}=await import("node:zlib");
  for(const tar of [
    releaseTar([["worker/extra.js","0","unexpected"]]),
    releaseTar([["apps/web/dist/assets/index-fixture.js","0","duplicate"]]),
    releaseTar([["apps/web/dist/assets/other.js","2",""]]),
    releaseTar([["apps/web/dist/assets/../other.js","0","unexpected"]]),
    releaseTar([],["worker/index.js"]),
    releaseTar([],["apps/web/dist/index.html"]),
    releaseTar().subarray(0,-512),
    Buffer.alloc(33*1024*1024)
  ])await assert.rejects(decodeStudioReleasePackage(gzipSync(tar)),/STUDIO_RELEASE_PACKAGE_INVALID/);
  const malformed=releaseTar();malformed[0]^=1;
  await assert.rejects(decodeStudioReleasePackage(gzipSync(malformed)),/STUDIO_RELEASE_PACKAGE_INVALID/);
});


const {planStudioAssets,uploadStudioAssets}=await import(data(compile(fs.readFileSync("src/studio-staging-assets.ts","utf8"))));
const assetPackage=()=>({module:new Uint8Array([1]),sourceMap:new Uint8Array([2]),assets:new Map([
  ["index.html",Buffer.from("identical")],["assets/index-fixture.js",Buffer.from("identical")],
  ["assets/other.js",Buffer.from("identical")]
])});
const fixtureJwt="fixture.upload.token",completionJwt="fixture.complete.token";
test("Studio asset manifest uses documented hash convention and MIME-safe deduplication",async()=>{
  const plan=await planStudioAssets(assetPackage());
  const expected=(await buildHash(Buffer.from(Buffer.from("identical").toString("base64")+"js"))).slice(0,32);
  assert.equal(plan.manifest["/assets/index-fixture.js"].hash,expected);
  assert.equal(plan.manifest["/assets/other.js"].hash,expected);
  assert.notEqual(plan.manifest["/index.html"].hash,expected);
  assert.equal(plan.byHash.size,2);
  assert.equal(Object.keys(plan.manifest).length,3);
  assert.equal(plan.total,27);
});
test("Studio asset uploader follows fixed target, known buckets and final completion receipt",async()=>{
  const pkg=assetPackage(),plan=await planStudioAssets(pkg),hashes=[...plan.byHash.keys()],calls=[];
  const fetcher=async(url,init)=>{
    calls.push({url,init});
    assert.equal(init.redirect,"manual");
    if(calls.length===1){
      assert.ok(url.endsWith("/scripts/trigenys-studio-staging-api/assets-upload-session"));
      assert.deepEqual(JSON.parse(init.body).manifest,JSON.parse(JSON.stringify(plan.manifest)));
      assert.equal(init.headers.authorization,"Bearer fixture-api");
      return Response.json({success:true,result:{jwt:fixtureJwt,buckets:hashes.map(h=>[h])}});
    }
    assert.ok(url.endsWith("/workers/assets/upload?base64=true"));
    assert.equal(init.headers.authorization,"Bearer "+fixtureJwt);
    const hash=hashes[calls.length-2],part=init.body.get(hash);
    assert.equal(await part.text(),plan.byHash.get(hash).encoded);
    assert.equal(part.type,plan.byHash.get(hash).mime);
    return Response.json({success:true,result:calls.length===3?{jwt:completionJwt}:{}},{status:calls.length===3?201:202});
  };
  const result=await uploadStudioAssets(pkg,{accountId:"a".repeat(32),apiToken:"fixture-api",fetcher});
  assert.equal(result.completion,completionJwt);
  assert.equal(result.assetCount,3);
  assert.equal(calls.length,3);
});
test("asset uploader fails closed before content uploads for duplicate or foreign bucket hashes",async()=>{
  const pkg=assetPackage(),plan=await planStudioAssets(pkg),hash=[...plan.byHash.keys()][0];
  for(const buckets of [[[hash],[hash]],[["unknown"]],[[]]]){
    let calls=0;
    await assert.rejects(uploadStudioAssets(pkg,{accountId:"a".repeat(32),apiToken:"fixture",fetcher:async()=>{
      calls++;return Response.json({success:true,result:{jwt:fixtureJwt,buckets}});
    }}),/STUDIO_RELEASE_ASSETS_UNQUALIFIED/);
    assert.equal(calls,1);
  }
  const result=await uploadStudioAssets(pkg,{accountId:"a".repeat(32),apiToken:"fixture",fetcher:async()=>Response.json({success:true,result:{jwt:completionJwt,buckets:[]}})});
  assert.equal(result.completion,completionJwt);
});
test("asset uploader names the exchange that failed without exposing provider content",async()=>{
  const pkg=assetPackage(),plan=await planStudioAssets(pkg),hashes=[...plan.byHash.keys()];
  const env={accountId:"a".repeat(32),apiToken:"fixture"},secret="provider-secret-detail";
  const session=buckets=>Response.json({success:true,result:{jwt:fixtureJwt,buckets}});
  const timeout=()=>{throw new DOMException(secret,"TimeoutError");};
  const cases=[
    [[()=>Response.json({errors:[{message:secret}]},{status:403})],"SESSION_HTTP_403"],
    [[()=>Response.json({success:false,errors:[{message:secret}]})],"SESSION_NOT_SUCCESSFUL"],
    [[timeout],"SESSION_TIMEOUT"],
    [[()=>session(Array.from({length:17},()=>[hashes[0]]))],"BUCKETS_17"],
    [[()=>session([[hashes[0]],[hashes[1]]]),()=>Response.json({message:secret},{status:500})],"BUCKET_1_OF_2_HTTP_500"],
    // The last bucket must carry the completion token: "accepted" is not complete.
    [[()=>session([[hashes[0]]]),()=>Response.json({success:true,result:{}},{status:202})],"BUCKET_1_OF_1_HTTP_202"],
    [[()=>session([[hashes[0]]]),()=>{throw Error(secret);}],"BUCKET_1_OF_1"],
  ];
  for(const [replies,at] of cases){
    let calls=0;
    await assert.rejects(uploadStudioAssets(pkg,{...env,fetcher:async()=>replies[calls++]()}),
      error=>error.message==="STUDIO_RELEASE_ASSETS_UNQUALIFIED_"+at);
    assert.equal(calls,replies.length);
  }
});
test("asset uploader rejects redirects, uncertain completion and unsafe paths without retry",async()=>{
  const pkg=assetPackage(),plan=await planStudioAssets(pkg),hash=[...plan.byHash.keys()][0];
  let calls=0;
  await assert.rejects(uploadStudioAssets(pkg,{accountId:"a".repeat(32),apiToken:"fixture",fetcher:async()=>{
    calls++;return calls===1?Response.json({success:true,result:{jwt:fixtureJwt,buckets:[[hash]]}}):new Response(null,{status:302,headers:{location:"https://example.invalid"}});
  }}),/STUDIO_RELEASE_ASSETS_UNQUALIFIED/);
  assert.equal(calls,2);
  pkg.assets.set("assets/../escape.js",Buffer.from("invalid"));
  await assert.rejects(planStudioAssets(pkg),/STUDIO_RELEASE_ASSETS_UNQUALIFIED/);
});


test("version plan projects only the qualified Studio staging bindings and routing",async()=>{
  const raw=JSON.stringify(studioConfig());
  const digest=await buildHash(Buffer.from(qualifyStudioStagingRelease(raw,identity).config));
  const result=await planStudioStagingVersion(raw,identity,releaseRevision,digest);
  assert.equal(result.status,"STUDIO_VERSION_PLAN_ONLY");
  assert.equal(result.deploymentAuthorized,false);
  assert.equal(result.liveBindingsVerified,false);
  assert.equal(result.configSha256,digest);
  assert.equal(result.worker,identity.worker);
  assert.equal(result.version.main_module,"index.js");
  assert.deepEqual(result.version.assets.config.run_worker_first,["/*","!/assets/*","!/favicon.svg"]);
  assert.equal(result.version.assets.config.not_found_handling,"single-page-application");
  assert.deepEqual(result.version.bindings.filter(b=>b.type!=="plain_text"),[
    {type:"hyperdrive",name:"HYPERDRIVE",id:identity.hyperdriveId},
    {type:"r2_bucket",name:"VISUALS",bucket_name:identity.mediaBucket},
    {type:"assets",name:"ASSETS"}
  ]);
  assert.deepEqual(Object.fromEntries(result.version.bindings.filter(b=>b.type==="plain_text").map(b=>[b.name,b.text])),studioConfig().vars);
  assert.deepEqual(result.workerSettings,{observability:{enabled:true},workersDev:false,previewsEnabled:false});
  assert.deepEqual(result.ingress,{routes:[],customDomains:[],schedules:[],buildTriggers:[]});
  assert.ok(!("jwt" in result.version.assets));
  assert.ok(!("keep_assets" in result.version));
  assert.deepEqual(result.moduleParts.map(p=>p.name),["index.js","index.js.map"]);
});
test("version plan rejects digest drift, production target and source config modifications",async()=>{
  const c=studioConfig(),raw=JSON.stringify(c);
  const digest=await buildHash(Buffer.from(qualifyStudioStagingRelease(raw,identity).config));
  for(const [source,target,revision,expected] of [
    [raw,identity,releaseRevision,"0".repeat(64)],
    [raw,{...identity,worker:"trigenys-studio-api"},releaseRevision,digest],
    [raw,{...identity,hyperdriveId:"b".repeat(32)},releaseRevision,digest],
    [raw,identity,"main",digest],
    [JSON.stringify({...c,workers_dev:true}),identity,releaseRevision,digest],
    [JSON.stringify({...c,vars:{...c.vars,INTEGRATION_RADAR_MODE:"live"}}),identity,releaseRevision,digest],
    [JSON.stringify({...c,assets:{...c.assets,run_worker_first:["/assets/*"]}}),identity,releaseRevision,digest]
  ])await assert.rejects(planStudioStagingVersion(source,target,revision,expected),/STAGING_CONFIG_NOT_ISOLATED/);
});


const targetUrl=data(compile(fs.readFileSync("src/studio-staging-target.ts","utf8")));
const {qualifyStudioWorkerMarker,qualifyStudioFirstVersionTarget,readStudioFirstVersionTarget,qualifyStudioUploadedVersionTarget,readStudioUploadedVersionTarget}=await import(targetUrl);
const reservedMarker=()=>({
  schemaVersion:1,provider:"cloudflare-workers",repository:"Trigenys/trigenys-studio",
  environment:"staging",workerName:"trigenys-studio-staging-api",workerId:"12cc1954c77c42a6abba85783de7922a",
  createdOn:"2026-12-06T12:03:24.520465Z",state:"created-no-version-deployed",workersDev:false,previewsEnabled:false
});
function targetObservation(){
  const m=reservedMarker(),page={success:true,result:[],result_info:{page:1,count:0,total_count:0}};
  return {worker:{id:m.workerId,name:m.workerName,created_on:m.createdOn,deployed_on:null,
      subdomain:{enabled:false,previews_enabled:false},observability:{enabled:true},
      references:{workers:[],domains:[],dispatch_namespace_outbounds:[],durable_objects:[],queues:[]}},
    versions:structuredClone(page),previews:structuredClone(page),
    schedules:{success:true,result:{schedules:[]}},triggers:{success:true,result:[]},
    domains:{success:true,result:[]}};
}
test("first-version gate verifies the exact reservation and all empty ingress observations",()=>{
  const result=qualifyStudioFirstVersionTarget(reservedMarker(),targetObservation());
  assert.equal(result.workerId,reservedMarker().workerId);
  assert.equal(result.zoneRoutesChecked,false);
  assert.equal(result.deploymentAuthorized,false);
  assert.equal(result.versions,0);
});
test("first-version gate refuses marker replacement, production and undocumented fields",()=>{
  for(const patch of [{workerId:"a".repeat(32)},{workerName:"trigenys-studio-api"},
    {createdOn:"2026-12-06T12:03:25Z"},{previewsEnabled:true},{extra:true}]){
    assert.throws(()=>qualifyStudioWorkerMarker({...reservedMarker(),...patch}),/STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED/);
  }
});
test("first-version gate refuses version, ingress, identity and incomplete inventory drift",()=>{
  for(const change of [
    o=>o.worker.id="a".repeat(32),
    o=>o.worker.deployed_on="2026-12-06T12:04:00Z",
    o=>o.worker.subdomain.enabled=true,
    o=>o.worker.subdomain.previews_enabled=true,
    o=>o.worker.references.domains.push("domain"),
    o=>o.worker.references.unexpected=[],
    o=>o.versions.result_info.total_count=1,
    o=>o.versions.result.push({id:"version"}),
    o=>o.previews.result_info.page=2,
    o=>o.schedules.result.schedules.push({cron:"* * * * *"}),
    o=>o.triggers.result.push({id:"trigger"}),
    o=>o.domains.result.push({id:"domain"}),
  ]){
    const o=targetObservation();change(o);
    assert.throws(()=>qualifyStudioFirstVersionTarget(reservedMarker(),o),/STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED/);
  }
});


function firstTargetProvider(o=targetObservation(),options={}){
  const calls=[];
  const fetcher=async(url,init)=>{
    calls.push(url);
    assert.equal(init.method,"GET");
    assert.equal(init.redirect,"manual");
    assert.equal(init.headers.authorization,"Bearer fixture");
    assert.equal(new URL(url).origin,"https://api.cloudflare.com");
    if(options.redirect&&calls.length===1)return new Response(null,{status:302,headers:{location:"https://example.invalid"}});
    if(url.endsWith("/workers/workers/"+reservedMarker().workerId))
      return Response.json({success:true,result:o.worker});
    if(url.includes("/versions?"))return Response.json(o.versions);
    if(url.includes("/previews?"))return Response.json(o.previews);
    if(url.endsWith("/schedules"))return Response.json(o.schedules);
    if(url.endsWith("/triggers"))return Response.json(o.triggers);
    if(url.includes("/workers/domains?"))return Response.json(o.domains);
    throw Error("Unexpected request");
  };
  return {calls,env:{accountId:"a".repeat(32),apiToken:"fixture",fetcher}};
}
test("read-only target adapter reads each Worker inventory exactly once, zone routes never",async()=>{
  const f=firstTargetProvider();
  const r=await readStudioFirstVersionTarget(reservedMarker(),f.env);
  assert.equal(r.zoneRoutesChecked,false);
  assert.equal(f.calls.length,6);
  assert.equal(new Set(f.calls).size,6);
  assert.ok(f.calls.every(url=>!url.includes("/zones")));
});
test("target adapter refuses ingress drift, existing versions and redirects",async()=>{
  await assert.rejects(readStudioFirstVersionTarget(reservedMarker(),firstTargetProvider(targetObservation(),{redirect:true}).env),
    /STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED/);
  for(const change of [o=>o.versions.result=[{id:"version"}],o=>o.worker.subdomain.previews_enabled=true,
    o=>o.worker.deployed_on="changed",o=>o.domains.result=[{}],o=>o.schedules.result={schedules:[{}]}]){
    const o=targetObservation();change(o);
    await assert.rejects(readStudioFirstVersionTarget(reservedMarker(),firstTargetProvider(o).env),/STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED/);
  }
  const f=firstTargetProvider();
  await assert.rejects(readStudioFirstVersionTarget({...reservedMarker(),workerId:"a".repeat(32)},f.env),/STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED/);
  assert.equal(f.calls.length,0);
});


const {coordinateStudioFirstVersion}=await import(data(compile(fs.readFileSync("src/studio-first-version-coordinator.ts","utf8"))));
const {DatabaseSync:StudioLedgerSqlite}=await import("node:sqlite");
const firstVersionSchema=fs.readFileSync("migrations/studio-release/0001_first_version.sql","utf8");
const firstVersionIntent=()=>({workerId:reservedMarker().workerId,revision:"a".repeat(40),
  archiveSha256:"b".repeat(64),configSha256:"c".repeat(64)});
const firstVersionId="11111111-2222-4333-8444-555555555555";
function releaseLedger({migrate=true,failFinish=false,failRecovery=false}={}){
  const sqlite=new StudioLedgerSqlite(":memory:");
  if(migrate)sqlite.exec(firstVersionSchema);
  const db={prepare(sql){return {bind(...args){return {
    async run(){
      if(sql.startsWith("UPDATE")&&((failFinish&&args[0]==="version_uploaded")||
          (failRecovery&&args[0]==="recovery_required")))throw Error("fixture-private-error");
      const result=sqlite.prepare(sql).run(...args);
      return {success:true,meta:{changes:Number(result.changes)}};
    },
    async first(){return sqlite.prepare(sql).get(...args)??null;}
  }}}}};
  return {db,sqlite,rows:()=>sqlite.prepare("SELECT * FROM appfactory_studio_first_version").all()};
}
test("first-version ledger serializes one mutation and replays only the identical completed intent",async()=>{
  const f=releaseLedger(),intent=firstVersionIntent();
  let calls=0,release;
  const gate=new Promise(r=>{release=r});
  const upload=async()=>{calls++;await gate;return {...intent,versionId:firstVersionId,completion:"fixture-private-token"}};
  try{
    const pending=coordinateStudioFirstVersion(f.db,intent,upload);
    await new Promise(r=>setImmediate(r));
    await assert.rejects(coordinateStudioFirstVersion(f.db,intent,upload),/STUDIO_VERSION_RECOVERY_REQUIRED/);
    await assert.rejects(coordinateStudioFirstVersion(f.db,{...intent,revision:"d".repeat(40)},upload),/STUDIO_VERSION_INTENT_CONFLICT/);
    release();
    const recorded=await pending;
    assert.equal(recorded.status,"VERSION_UPLOAD_RECORDED");
    assert.equal(recorded.deploymentAuthorized,false);
    assert.equal(recorded.liveBindingsVerified,false);
    const replay=await coordinateStudioFirstVersion(f.db,intent,upload);
    assert.equal(replay.status,"ALREADY_RECORDED_VERSION");
    assert.equal(replay.versionId,firstVersionId);
    assert.equal(calls,1);
    assert.equal(f.rows()[0].state,"version_uploaded");
    assert.ok(!JSON.stringify(f.rows()).includes("fixture-private-token"));
    assert.ok(!JSON.stringify(recorded).includes("fixture-private-token"));
  }finally{release();f.sqlite.close();}
});
test("first-version failures preserve claims and never retry ambiguous effects",async()=>{
  for(const options of [{},{failFinish:true},{failFinish:true,failRecovery:true}]){
    const f=releaseLedger(options),intent=firstVersionIntent();
    let calls=0;
    try{
      const upload=async()=>{calls++;if(!options.failFinish)throw Error("fixture-private-token");return {...intent,versionId:firstVersionId};};
      await assert.rejects(coordinateStudioFirstVersion(f.db,intent,upload),/STUDIO_VERSION_RECOVERY_REQUIRED/);
      assert.equal(f.rows()[0].state,options.failRecovery?"running":"recovery_required");
      await assert.rejects(coordinateStudioFirstVersion(f.db,intent,upload),/STUDIO_VERSION_RECOVERY_REQUIRED/);
      assert.equal(calls,1);
      assert.ok(!JSON.stringify(f.rows()).includes("fixture-private-token"));
    }finally{f.sqlite.close();}
  }
});
test("first-version ledger rejects missing schema, wrong target and mismatched provider receipt",async()=>{
  const missing=releaseLedger({migrate:false}),f=releaseLedger(),intent=firstVersionIntent();
  try{
    for(const db of [undefined,missing.db])
      await assert.rejects(coordinateStudioFirstVersion(db,intent,async()=>assert.fail("no upload")),/STUDIO_VERSION_COORDINATION_UNAVAILABLE/);
    await assert.rejects(coordinateStudioFirstVersion(f.db,{...intent,workerId:"d".repeat(32)},async()=>assert.fail("no upload")),/STUDIO_VERSION_INTENT_INVALID/);
    assert.equal(f.rows().length,0);
    await assert.rejects(coordinateStudioFirstVersion(f.db,intent,async()=>({...intent,archiveSha256:"e".repeat(64),versionId:firstVersionId})),/STUDIO_VERSION_RECOVERY_REQUIRED/);
    assert.equal(f.rows()[0].version_id,null);
  }finally{missing.sqlite.close();f.sqlite.close();}
});

const assemblyRecipeUrl=data(compile(source).replace('from "./r2-provisioning"','from "'+r2+'"'));
const assemblyEvidenceUrl=data(compile(evidenceSource).replace('from "./studio-staging-release-package"','from "'+packageUrl+'"'));
const assemblyAssetsUrl=data(compile(fs.readFileSync("src/studio-staging-assets.ts","utf8")));
const {assembleStudioFirstVersion,qualifyStudioFirstVersionAssembly}=await import(data(compile(fs.readFileSync("src/studio-first-version-assembly.ts","utf8"))
  .replace('from "./studio-staging-build-evidence"','from "'+assemblyEvidenceUrl+'"')
  .replace('from "./typescript-staging-recipe"','from "'+assemblyRecipeUrl+'"')
  .replace('from "./studio-staging-assets"','from "'+assemblyAssetsUrl+'"')));
async function assemblyFixture(){
  const raw=JSON.stringify(studioConfig()),sourceConfigSha256=await buildHash(Buffer.from(raw));
  const {gzipSync}=await import("node:zlib");
  const f=await evidenceFixture({sourceConfigSha256},"staging-build.tar.gz",{},gzipSync(releaseTar()));
  f.authority.sourceConfigSha256=sourceConfigSha256;
  const evidence={status:"STUDIO_RELEASE_EVIDENCE_QUALIFIED_ONLY",revision:releaseRevision,
    repository:identity.repository,worker:identity.worker,environment:"staging",resourceReadbackVerified:true,
    liveBindingsVerified:false,deploymentAuthorized:false,sourceConfigSha256,
    configSha256:await buildHash(Buffer.from(qualifyStudioStagingRelease(raw,identity).config)),
    build:{runId:44,runAttempt:1,artifactId:55,archiveSha256:f.manifest.archiveSha256},
    migration:{status:"MIGRATION_SOURCE_CONTINUITY_ONLY",revision:releaseRevision,liveDatabaseVerified:false},
    database:{status:"VERIFIED_FRESH_STAGING_DB_RECEIPT",revision:releaseRevision,
      checkedAt:new Date(f.now-1000).toISOString(),liveDatabaseVerifiedAtReceipt:true,deploymentAuthorized:false}};
  return {...f,evidence,raw};
}
test("first-version assembly binds original artifact bytes, source configuration, fresh evidence and isolated resources",async()=>{
  const f=await assemblyFixture();
  const r=await assembleStudioFirstVersion(f.evidence,f.authority,f.bytes,f.raw,identity,()=>f.now);
  assert.equal(r.status,"STUDIO_FIRST_VERSION_ASSEMBLED_ONLY");
  assert.equal(r.archiveSha256,f.manifest.archiveSha256);
  assert.equal(r.moduleSha256,await buildHash(Buffer.from("fixture module")));
  assert.equal(r.sourceMapSha256,await buildHash(Buffer.from("fixture map")));
  assert.equal(r.assetCount,2);
  assert.equal(r.deploymentAuthorized,false);
  assert.equal(r.publicIngressAuthorized,false);
  assert.equal(r.liveBindingsVerified,false);
});
test("first-version assembly refuses cross-artifact/config substitution and stale database evidence",async()=>{
  const f=await assemblyFixture(),e=f.evidence;
  for(const changed of [{...e,build:{...e.build,artifactId:56}},{...e,build:{...e.build,archiveSha256:"f".repeat(64)}},
    {...e,migration:{...e.migration,revision:"f".repeat(40)}},{...e,configSha256:"f".repeat(64)},
    {...e,database:{...e.database,checkedAt:new Date(f.now-16*60*1000).toISOString()}}]){
    await assert.rejects(assembleStudioFirstVersion(changed,f.authority,f.bytes,f.raw,identity,()=>f.now));
  }
  await assert.rejects(assembleStudioFirstVersion(e,f.authority,f.bytes,f.raw+" ",identity,()=>f.now));
  await assert.rejects(assembleStudioFirstVersion(e,f.authority,f.bytes,f.raw,{...identity,worker:"trigenys-studio-api"},()=>f.now));
  let reads=0;
  await assert.rejects(assembleStudioFirstVersion(e,f.authority,f.bytes,f.raw,identity,()=>++reads<3?f.now:f.now+16*60*1000));
});

const {uploadStudioIsolatedVersion}=await import(data(compile(fs.readFileSync("src/studio-isolated-version-provider.ts","utf8"))));
async function providerFixture(){
  const f=await assemblyFixture();
  const a=await assembleStudioFirstVersion(f.evidence,f.authority,f.bytes,f.raw,identity,()=>f.now);
  const v=a.plan.version;
  const observed={id:firstVersionId,number:1,urls:[],main_module:v.main_module,
    compatibility_date:v.compatibility_date,compatibility_flags:v.compatibility_flags,
    annotations:v.annotations,bindings:[...v.bindings].reverse(),assets:{config:v.assets.config},
    modules:[{name:"index.js",content_type:"application/javascript+module",content_base64:Buffer.from(a.package.module).toString("base64")}]};
  return {a,observed};
}
test("isolated version provider uses immutable Worker ID and explicit no-deploy and reads exact module",async()=>{
  const {a,observed}=await providerFixture(),calls=[];
  const receipt=await uploadStudioIsolatedVersion(a,completionJwt,{accountId:"a".repeat(32),apiToken:"fixture",fetcher:async(url,init)=>{
    calls.push({url,method:init.method,body:init.body?JSON.parse(init.body):undefined});
    return Response.json({success:true,result:init.method==="POST"?{id:firstVersionId}:observed});
  }});
  assert.equal(calls.length,2);
  assert.match(calls[0].url,new RegExp("/workers/workers/"+reservedMarker().workerId+"/versions\\?deploy=false$"));
  assert.equal(calls[0].body.assets.jwt,completionJwt);
  assert.equal(calls[0].body.modules[0].content_base64,observed.modules[0].content_base64);
  assert.equal(calls[1].method,"GET");
  assert.equal(receipt.moduleBytesVerified,true);
  assert.equal(receipt.deploymentAuthorized,false);
  assert.equal(receipt.liveBindingsVerified,false);
  assert.ok(!JSON.stringify(receipt).includes(completionJwt));
});
test("isolated version provider rejects ambiguous responses, wrong module, extra binding and ingress without retry",async()=>{
  for(const patch of [{id:"bad"},{number:2},{urls:["https://example.invalid"]},
    {modules:[{name:"index.js",content_type:"application/javascript+module",content_base64:"YQ=="}]},
    {bindings:[]},{assets:{config:{run_worker_first:true}}}]){
    const {a,observed}=await providerFixture();let calls=0;
    await assert.rejects(uploadStudioIsolatedVersion(a,completionJwt,{accountId:"a".repeat(32),apiToken:"fixture",fetcher:async()=>{
      calls++;return Response.json({success:true,result:calls===1?{id:firstVersionId}:{...observed,...patch}});
    }}),/STUDIO_VERSION_PROVIDER_UNQUALIFIED/);
    assert.equal(calls,2);
  }
  const {a}=await providerFixture();let calls=0;
  await assert.rejects(uploadStudioIsolatedVersion(a,completionJwt,{accountId:"a".repeat(32),apiToken:"fixture",fetcher:async()=>{
    calls++;return new Response(null,{status:302,headers:{location:"https://example.invalid"}});
  }}),/STUDIO_VERSION_PROVIDER_UNQUALIFIED/);
  assert.equal(calls,1);
  a.package.module[0]^=1;
  await assert.rejects(uploadStudioIsolatedVersion(a,completionJwt,{accountId:"a".repeat(32),apiToken:"fixture",fetcher:async()=>assert.fail("no upload")}));
});

test("post-upload gate confirms exactly one matching version without ingress or deployment",async()=>{
  const o=targetObservation();o.versions={success:true,result:[{id:firstVersionId,number:1}],result_info:{page:1,count:1,total_count:1}};
  assert.equal(qualifyStudioUploadedVersionTarget(reservedMarker(),o,firstVersionId).versions,1);
  const f=firstTargetProvider(o);
  assert.equal((await readStudioUploadedVersionTarget(reservedMarker(),firstVersionId,f.env)).versionId,firstVersionId);
  for(const change of [x=>x.worker.deployed_on="changed",x=>x.versions.result[0].id="other",
    x=>x.versions.result_info.total_count=2,x=>x.worker.subdomain.previews_enabled=true,x=>x.domains.result=[{}]]){
    const altered=structuredClone(o);change(altered);
    assert.throws(()=>qualifyStudioUploadedVersionTarget(reservedMarker(),altered,firstVersionId));
  }
});
const executionAssemblyUrl=data(compile(fs.readFileSync("src/studio-first-version-assembly.ts","utf8"))
  .replace('from "./studio-staging-build-evidence"','from "'+assemblyEvidenceUrl+'"')
  .replace('from "./typescript-staging-recipe"','from "'+assemblyRecipeUrl+'"')
  .replace('from "./studio-staging-assets"','from "'+assemblyAssetsUrl+'"'));
const executionLedgerUrl=data(compile(fs.readFileSync("src/studio-first-version-coordinator.ts","utf8")));
const executionProviderUrl=data(compile(fs.readFileSync("src/studio-isolated-version-provider.ts","utf8")));
const intentUrl=data(compile(fs.readFileSync("src/studio-first-version-intent.ts","utf8")));
const {qualifyStudioFirstVersionApproval}=await import(intentUrl);
const refusalUrl=data(compile(fs.readFileSync("src/studio-first-version-refusal.ts","utf8")));
const uploadGateUrl=data(compile(fs.readFileSync("src/studio-upload-gate.ts","utf8")));
const approvedUrl=data(compile(fs.readFileSync("src/studio-approved-first-version.ts","utf8")));
const {executeStudioFirstVersion}=await import(data(compile(fs.readFileSync("src/studio-first-version-execution.ts","utf8"))
  .replace('from "./studio-first-version-assembly"','from "'+executionAssemblyUrl+'"')
  .replace('from "./studio-first-version-coordinator"','from "'+executionLedgerUrl+'"')
  .replace('from "./studio-staging-target"','from "'+targetUrl+'"')
  .replace('from "./studio-staging-assets"','from "'+assemblyAssetsUrl+'"')
  .replace('from "./studio-isolated-version-provider"','from "'+executionProviderUrl+'"')
  .replace('from "./studio-first-version-intent"','from "'+intentUrl+'"')
  .replace('from "./studio-first-version-refusal"','from "'+refusalUrl+'"')));
async function executionFixture({badReadback=false,denyAt=0}={}){
  const f=await assemblyFixture(),ledger=releaseLedger(),obs=targetObservation();
  const v=await planStudioStagingVersion(f.raw,identity,releaseRevision,f.evidence.configSha256);
  const reviewedApproval={schemaVersion:1,contract:"studio-first-version-upload:v1",repository:identity.repository,
    environment:"staging",worker:identity.worker,workerId:reservedMarker().workerId,revision:releaseRevision,
    archiveSha256:f.evidence.build.archiveSha256,configSha256:f.evidence.configSha256,
    operation:"create-isolated-version",activateTraffic:false,publicIngress:false};
  // What the upload holds: build and committed source, no live check claimed.
  const {resourceReadbackVerified,database,migration,...source}=f.evidence;
  const evidence={...source,status:"STUDIO_FIRST_VERSION_SOURCE_QUALIFIED_ONLY",resourceReadbackVerified:false,liveDatabaseVerified:false};
  const input={evidence,authority:f.authority,artifact:f.bytes,rawConfig:f.raw,identity,marker:reservedMarker(),reviewedApproval};
  let uploads=0,assets=0,checks=0,recorded=false;
  const target=firstTargetProvider(obs);
  const fetcher=async(url,init)=>{
    if(init.method==="POST"&&url.endsWith("/assets-upload-session")){
      assets++;assert.equal(ledger.rows()[0].state,"running");
      return Response.json({success:true,result:{jwt:completionJwt,buckets:[]}});
    }
    if(init.method==="POST"&&url.endsWith("/versions?deploy=false")){
      uploads++;assert.equal(ledger.rows()[0].state,"running");
      recorded=true;obs.versions={success:true,result:[{id:firstVersionId,number:1}],result_info:{page:1,count:1,total_count:1}};
      if(badReadback)obs.versions.result[0].number=2;
      return Response.json({success:true,result:{id:firstVersionId}});
    }
    if(init.method==="GET"&&url.includes("/versions/"+firstVersionId+"?")){
      assert.ok(recorded);
      const p=v.version;
      return Response.json({success:true,result:{id:firstVersionId,number:1,urls:[],main_module:p.main_module,
        compatibility_date:p.compatibility_date,compatibility_flags:p.compatibility_flags,annotations:p.annotations,
        bindings:p.bindings,assets:{config:p.assets.config},modules:[{name:"index.js",content_type:"application/javascript+module",
        content_base64:Buffer.from("fixture module").toString("base64")}]}});
    }
    // The target fixture holds the same observation object.
    return target.env.fetcher(url,init);
  };
  return {input,ledger,deps:{db:ledger.db,provider:{...target.env,fetcher},now:()=>f.now,
    assertAuthorizedAndCurrent:async intent=>{checks++;assert.equal(intent.revision,releaseRevision);if(checks===denyAt)throw Error("denied");}},
    full:f.evidence,observation:obs,targetCalls:target.calls,counts:()=>({uploads,assets,checks})};
}
test("coordinated execution persists success only after provider metadata and isolation readback; replay is historical",async()=>{
  const f=await executionFixture();
  try{
    const r=await executeStudioFirstVersion(f.input,f.deps);
    assert.equal(r.status,"VERSION_UPLOAD_RECORDED");
    assert.equal(f.ledger.rows()[0].state,"version_uploaded");
    assert.equal(f.counts().uploads,1);
    assert.equal(f.counts().assets,1);
    const replay=await executeStudioFirstVersion(f.input,f.deps);
    assert.equal(replay.status,"ALREADY_RECORDED_VERSION");
    assert.equal(f.counts().uploads,1);
  }finally{f.ledger.sqlite.close();}
});
test("coordinated execution fails closed before claim or after an ambiguous provider effect",async()=>{
  for(const options of [{denyAt:1},{denyAt:4},{badReadback:true}]){
    const f=await executionFixture(options);
    try{
      await assert.rejects(executeStudioFirstVersion(f.input,f.deps));
      if(options.denyAt===1){assert.equal(f.ledger.rows().length,0);assert.equal(f.counts().assets,0);}
      else{
        assert.equal(f.ledger.rows()[0].state,"recovery_required");
        const count=f.counts().uploads;
        await assert.rejects(executeStudioFirstVersion(f.input,f.deps));
        assert.equal(f.counts().uploads,count);
      }
    }finally{f.ledger.sqlite.close();}
  }
});

const probeModuleUrl=data(compile(fs.readFileSync("src/studio-isolated-version-provider.ts","utf8")));
const probeStubUrl=data("export const createGitHubAppJwt=()=>{throw Error('fixture only')};export const withStudioDbEvidenceReader=createGitHubAppJwt;");
const {measureStudioPackageEncoding}=await import(data(compile(fs.readFileSync("src/studio-runtime-probe.ts","utf8"))
  .replace('from "./github"','from "'+probeStubUrl+'"')
  .replace('from "./roadmap-reader"','from "'+probeStubUrl+'"')
  .replace('from "./studio-staging-build-evidence"','from "'+assemblyEvidenceUrl+'"')
  .replace('from "./studio-staging-assets"','from "'+assemblyAssetsUrl+'"')
  .replace('from "./studio-isolated-version-provider"','from "'+probeModuleUrl+'"')
  .replace('from "./studio-staging-target"','from "'+targetUrl+'"')));
test("runtime probe measures exact encoder and asset bytes without provider effects",async()=>{
  const {a}=await providerFixture();
  const r=await measureStudioPackageEncoding(a.package);
  assert.equal(r.moduleBytes,Buffer.byteLength("fixture module"));
  assert.equal(r.sourceMapBytes,Buffer.byteLength("fixture map"));
  assert.equal(r.moduleBase64Bytes,Buffer.from("fixture module").toString("base64").length+Buffer.from("fixture map").toString("base64").length);
  assert.equal(r.assetCount,2);
  assert.ok(r.moduleJsonBytes>r.moduleBase64Bytes);
  await assert.rejects(measureStudioPackageEncoding({...a.package,module:new Uint8Array(0)}));
});

test("native or bounded fallback module encoding preserves exact bytes and padding across boundaries",async()=>{
  const {encodeStudioVersionModules}=await import(data(compile(fs.readFileSync("src/studio-isolated-version-provider.ts","utf8"))));
  for(const size of [1,2,3,6143,6144,6145,8191,8192,8193,18435]){
    const backing=Uint8Array.from({length:size+7},(_,i)=>(i*31+17)%256);
    const bytes=backing.subarray(3,3+size);
    const expected=Buffer.from(bytes).toString("base64");
    assert.equal(encodeStudioVersionModules(bytes,bytes)[0].content_base64,expected);
    Object.defineProperty(bytes,"toBase64",{value:undefined});
    assert.equal(encodeStudioVersionModules(bytes,bytes)[1].content_base64,expected);
  }
});

test("target diagnostics classify denial and invalid response without leaking provider data",async()=>{
  for(const [status,expected] of [[403,"DENIED"],[404,"NOT_FOUND"],[429,"RATE_LIMITED"],[500,"PROVIDER_STATUS"],[200,"RESPONSE_INVALID"]]){
    const f=firstTargetProvider();
    const env={...f.env,fetcher:async(url,init)=>url.endsWith("/triggers")?
      new Response("private provider details",{status}):f.env.fetcher(url,init)};
    await assert.rejects(readStudioFirstVersionTarget(reservedMarker(),env),e=>
      e.message==="STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED"&&e.check==="TRIGGERS"&&e.failure===expected&&
      !JSON.stringify(e).includes("private provider details"));
  }
  const f=firstTargetProvider();
  await assert.rejects(readStudioFirstVersionTarget(reservedMarker(),{...f.env,fetcher:async()=>{throw Error("private provider details");}}),
    e=>e.check==="WORKER"&&e.failure==="TRANSPORT"&&!JSON.stringify(e).includes("private provider details"));
});

test("target reads use one credential, without fallback on refusal",async()=>{
  const requests=[];
  await assert.rejects(readStudioFirstVersionTarget(reservedMarker(),{...firstTargetProvider().env,fetcher:async(url,init)=>{
    requests.push(init.headers.authorization);return new Response(null,{status:403});
  }}),e=>e.check==="WORKER"&&e.failure==="DENIED");
  assert.deepEqual(requests,["Bearer fixture"]);
  const absent=firstTargetProvider();
  await assert.rejects(readStudioFirstVersionTarget(reservedMarker(),{...absent.env,apiToken:""}),
    e=>e.check==="CREDENTIAL"&&e.failure==="INVARIANT");
  assert.equal(absent.calls.length,0);
});

test("reviewed first-version approval binds exact bytes and rejects activation or additional authority",async()=>{
  const f=await executionFixture();
  try{
    const approval=f.input.reviewedApproval;
    const expected={workerId:approval.workerId,revision:approval.revision,archiveSha256:approval.archiveSha256,configSha256:approval.configSha256};
    assert.equal(qualifyStudioFirstVersionApproval(approval,expected).activateTraffic,false);
    for(const patch of [{activateTraffic:true},{publicIngress:true},{revision:"f".repeat(40)},
      {archiveSha256:"f".repeat(64)},{configSha256:"f".repeat(64)},{environment:"production"},{extra:true}]){
      assert.throws(()=>qualifyStudioFirstVersionApproval({...approval,...patch},expected));
      await assert.rejects(executeStudioFirstVersion({...f.input,reviewedApproval:{...approval,...patch}},f.deps));
    }
    assert.equal(f.ledger.rows().length,0);
    assert.equal(f.counts().uploads,0);
    assert.equal(f.counts().assets,0);
  }finally{f.ledger.sqlite.close();}
});
test("private release input adapter retains exact source and independently qualified identities",async()=>{
  const f=releaseFixture();
  const r=await qualifyStudioStagingReleaseInputs(releaseRevision,f.deps);
  assert.deepEqual(r.identity,identity);
  assert.deepEqual(JSON.parse(r.rawConfig),studioConfig());
});

test("real assembly receipt projects only bounded hashes and counts, never private bytes or authority",async()=>{
  const f=await assemblyFixture();
  const r=await qualifyStudioFirstVersionAssembly(f.evidence,f.authority,f.bytes,f.raw,identity,()=>f.now);
  assert.equal(r.status,"STUDIO_FIRST_VERSION_ASSEMBLED_ONLY");
  assert.equal(r.revision,releaseRevision);
  assert.equal(r.archiveSha256,f.evidence.build.archiveSha256);
  assert.equal(r.configSha256,f.evidence.configSha256);
  assert.ok(/^[a-f0-9]{64}$/.test(r.moduleSha256)&&/^[a-f0-9]{64}$/.test(r.sourceMapSha256));
  assert.equal(r.moduleBytes,Buffer.byteLength("fixture module"));
  assert.equal(r.sourceMapBytes,Buffer.byteLength("fixture map"));
  assert.equal(r.assetCount,2);
  assert.equal(r.deploymentAuthorized,false);
  assert.equal(r.publicIngressAuthorized,false);
  assert.equal(r.writePermissionVerified,false);
  assert.equal(r.liveBindingsVerified,false);
  assert.deepEqual(Object.keys(r).sort(),["status","revision","repository","worker","archiveSha256","configSha256",
    "moduleSha256","sourceMapSha256","moduleBytes","sourceMapBytes","assetCount","assetBytes",
    "publicIngressAuthorized","deploymentAuthorized","liveBindingsVerified","writePermissionVerified"].sort());
  await assert.rejects(qualifyStudioFirstVersionAssembly(f.evidence,f.authority,f.bytes,f.raw,identity,()=>f.now+16*60*1000));
});

test("operator gate remains disabled without explicit scoped activation and preserves exact approval",async()=>{
  const {STUDIO_APPROVED_FIRST_VERSION:a}=await import(approvedUrl);
  const {requireStudioUploadEnabled}=await import(uploadGateUrl);
  const e={CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),CLOUDFLARE_API_TOKEN:"fixture",COMMAND_CENTER_DB:{}};
  for(const value of [undefined,"false","TRUE","1"])
    assert.throws(()=>requireStudioUploadEnabled({...e,STUDIO_FIRST_VERSION_UPLOAD_ENABLED:value}));
  assert.doesNotThrow(()=>requireStudioUploadEnabled({...e,STUDIO_FIRST_VERSION_UPLOAD_ENABLED:"true"}));
  assert.throws(()=>requireStudioUploadEnabled({...e,STUDIO_FIRST_VERSION_UPLOAD_ENABLED:"true",CLOUDFLARE_API_TOKEN:""}));
  assert.equal(a.revision,"7745c82a6dd51c7b12ca6f3ce09355bca633f837");
  assert.equal(a.archiveSha256,"e398d30e443b318430c99d58aaa762162944fb21e12a362b5ed7984ecf599b1e");
  assert.equal(a.configSha256,"60f83e1aa6c444a7ca68d18bc3cdb40af5a279fbe6ff427a94b04e3e54d4135c");
  assert.equal(a.activateTraffic,false);
  assert.equal(a.publicIngress,false);
  assert.ok(Object.isFrozen(a));
});

test("product logos are admitted by both the archive reader and the asset planner, and nothing else in that directory",async()=>{
  const {decodeStudioReleasePackage}=await import(packageUrl);
  const {gzipSync}=await import("node:zlib");
  const dir=["apps/web/dist/brand-logos/","5",""],logo=name=>["apps/web/dist/brand-logos/"+name,"0","fixture logo"];
  const pkg=await decodeStudioReleasePackage(gzipSync(releaseTar([dir,logo("precis.png"),logo("atelier.svg")])));
  const plan=await planStudioAssets(pkg);
  assert.ok(plan.manifest["/brand-logos/precis.png"]);
  assert.ok(plan.manifest["/brand-logos/atelier.svg"]);
  for(const name of ["run.js","page.html","../escape.svg","nested/logo.svg",".hidden.svg"]){
    await assert.rejects(decodeStudioReleasePackage(gzipSync(releaseTar([dir,logo(name)]))),/STUDIO_RELEASE_PACKAGE_INVALID/);
    const assets=new Map([["index.html",Buffer.from("fixture")],["brand-logos/"+name,Buffer.from("fixture")]]);
    await assert.rejects(planStudioAssets({assets}),/STUDIO_RELEASE_ASSETS_UNQUALIFIED/);
  }
});

const APPROVED=(await import(approvedUrl)).STUDIO_APPROVED_FIRST_VERSION;
const uploadEnv={STUDIO_FIRST_VERSION_UPLOAD_ENABLED:"true",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),
  CLOUDFLARE_API_TOKEN:"fixture",COMMAND_CENTER_DB:{}};
async function operatorWith(execute,inputs){
  globalThis.__studioExecute=execute;globalThis.__studioInputs=inputs;
  const stub=data("export const executeStudioFirstVersion=(...a)=>globalThis.__studioExecute(...a);");
  const inputsStub=data("export const prepareStudioFirstVersionExecutionInputs=(...a)=>globalThis.__studioInputs(...a);");
  return (await import(data(compile(fs.readFileSync("src/studio-first-version-operator.ts","utf8"))
    .replace('from "./studio-first-version-execution"','from "'+stub+'"')
    .replace('from "./studio-first-version-inputs"','from "'+inputsStub+'"')
    .replace('from "./studio-first-version-intent"','from "'+intentUrl+'"')
    .replace('from "./studio-approved-first-version"','from "'+approvedUrl+'"')
    .replaceAll('from "./studio-upload-gate"','from "'+uploadGateUrl+'"')
    .replace('from "./studio-first-version-refusal"','from "'+refusalUrl+'"')))).executeApprovedStudioFirstVersion;
}
const uploadInputs={evidence:{sourceConfigSha256:"s"},identity:{hyperdriveId:"h",mediaBucket:"b"}};
const uploadIntent={workerId:APPROVED.workerId,revision:APPROVED.revision,
  archiveSha256:APPROVED.archiveSha256,configSha256:APPROVED.configSha256};
function fakeInputs({fail,head=APPROVED.revision}={}){
  const calls=[];
  return {calls,prepare:async(revision,approval)=>{
    calls.push("inputs");assert.equal(revision,APPROVED.revision);assert.equal(approval.archiveSha256,APPROVED.archiveSha256);
    if(fail)throw Error(fail);
    return {...uploadInputs,head:async()=>{calls.push("head");return head;}};
  }};
}
const claims=()=>({exp:Date.now()/1000+600});

test("one upload prepares its inputs once and compares main once, right before the version",async()=>{
  const f=fakeInputs();
  const run=await operatorWith(async(input,deps)=>{
    assert.ok(!("head" in input));
    for(const phase of ["before-claim","after-claim","before-assets"])await deps.assertAuthorizedAndCurrent(uploadIntent,phase);
    assert.deepEqual(f.calls,["inputs"]);
    await deps.assertAuthorizedAndCurrent(uploadIntent,"before-version");
    await deps.assertAuthorizedAndCurrent(uploadIntent,"after-version");
    return "done";
  },f.prepare);
  assert.equal(await run(claims(),uploadEnv),"done");
  assert.deepEqual(f.calls,["inputs","head"]);
});

test("the upload asks the target one question before and one after: which versions exist",async()=>{
  const f=await executionFixture();
  try{
    // Settings the upload cannot change are not its business; activation checks them.
    f.observation.worker.subdomain={enabled:true,previews_enabled:true};
    await executeStudioFirstVersion(f.input,f.deps);
    assert.equal(f.targetCalls.length,2);
    assert.ok(f.targetCalls.every(url=>url.endsWith("/workers/workers/"+reservedMarker().workerId+"/versions?page=1&per_page=100")));
  }finally{f.ledger.sqlite.close();}
});

test("the upload refuses an existing version, and evidence that claims a live check it did not make",async()=>{
  const used=await executionFixture();
  try{
    used.observation.versions={success:true,result:[{id:firstVersionId,number:1}],result_info:{page:1,count:1,total_count:1}};
    await assert.rejects(executeStudioFirstVersion(used.input,used.deps),/STUDIO_VERSION_RECOVERY_REQUIRED/);
    assert.equal(used.counts().assets,0);assert.equal(used.counts().uploads,0);
  }finally{used.ledger.sqlite.close();}
  for(const change of [{resourceReadbackVerified:true},{liveDatabaseVerified:true},{liveBindingsVerified:true},
    {deploymentAuthorized:true},{status:"STUDIO_RELEASE_EVIDENCE_QUALIFIED_ONLY"},"full"]){
    const f=await executionFixture();
    try{
      const evidence=change==="full"?f.full:{...f.input.evidence,...change};
      await assert.rejects(executeStudioFirstVersion({...f.input,evidence},f.deps));
      assert.equal(f.ledger.rows().length,0);assert.equal(f.counts().assets,0);assert.equal(f.targetCalls.length,0);
    }finally{f.ledger.sqlite.close();}
  }
});

test("upload inputs come from the build and two committed files: no database, Hyperdrive or R2 read",async()=>{
  const rawConfig=JSON.stringify(studioConfig()),revision=releaseRevision,archiveSha256="e".repeat(64),read=[];
  const real=await import(idempotencyModule),recipe=await import(stagingRecipeModule);
  const configSha256=await real.sha256Hex(recipe.qualifyStudioStagingRelease(rawConfig,identity).config);
  const hyperdrive={schemaVersion:1,provider:"cloudflare-hyperdrive",repository:identity.repository,workerName:identity.worker,
    profile:"trigenys-studio-staging",hyperdriveName:"trigenys-studio-staging",binding:"HYPERDRIVE",id:identity.hyperdriveId,environment:"staging"};
  const files={"worker.json":reservedMarker(),"hyperdrive.json":hyperdrive};
  const g=globalThis.__uploadInputs={real,read,files,revision,receipt:{runId:1,runAttempt:1,artifactId:2,archiveSha256},
    // Only these two members exist: continuity() or fresh() would throw.
    reader:{build:async()=>({authority:{revision,sourceConfigSha256:"c".repeat(64)},bytes:new Uint8Array([1]),sourceConfig:{bytes:Buffer.from(rawConfig)}}),
      inputs:use=>use("scoped",{full_name:identity.repository})}};
  // Each stub exports the names below and nothing else: any other import fails to link.
  const {prepareStudioFirstVersionExecutionInputs:prepare}=await import(data(compile(fs.readFileSync("src/studio-first-version-inputs.ts","utf8"))
    .replace('from "./github"','from "'+data("export const createGitHubAppJwt=async()=>'jwt';")+'"')
    .replace('from "./roadmap-reader"','from "'+data("export const withStudioDbEvidenceReader=(sha,_jwt,use,_f,options)=>{if(sha!==globalThis.__uploadInputs.revision||options.recheckMain!==false)throw Error('scope');return use(globalThis.__uploadInputs.reader);};")+'"')
    .replace('from "./studio-staging-build-evidence"','from "'+data("export const verifyStudioStagingBuildEvidence=async()=>globalThis.__uploadInputs.receipt;")+'"')
    .replace('from "./hyperdrive"','from "'+data("export const STAGING_HYPERDRIVE_MARKER_PATH='hyperdrive.json';export const readGitHubFile=async(_t,_r,path,ref)=>{const g=globalThis.__uploadInputs;const name=path==='hyperdrive.json'?path:'worker.json';g.read.push([name,ref]);return {encoding:'base64',content:Buffer.from(JSON.stringify(g.files[name])).toString('base64')};};")+'"')
    .replace('from "./idempotency"','from "'+data("export const sha256Hex=(...a)=>globalThis.__uploadInputs.real.sha256Hex(...a);export const getRepositoryHeadSha=async()=>{globalThis.__uploadInputs.read.push(['head']);return 'f'.repeat(40);};")+'"')
    .replace('from "./typescript-staging-recipe"','from "'+stagingRecipeModule+'"')
    .replace('from "./studio-staging-target"','from "'+targetUrl+'"')
    .replace('from "./studio-first-version-intent"','from "'+intentUrl+'"')));
  const approval={schemaVersion:1,contract:"studio-first-version-upload:v1",repository:identity.repository,environment:"staging",
    worker:identity.worker,workerId:reservedMarker().workerId,revision,archiveSha256,configSha256,
    operation:"create-isolated-version",activateTraffic:false,publicIngress:false};
  const r=await prepare(revision,approval,{});
  assert.deepEqual(read,[["worker.json",revision],["hyperdrive.json",revision]]);
  assert.equal(r.evidence.status,"STUDIO_FIRST_VERSION_SOURCE_QUALIFIED_ONLY");
  for(const claim of ["resourceReadbackVerified","liveDatabaseVerified","liveBindingsVerified","deploymentAuthorized"])assert.equal(r.evidence[claim],false);
  assert.equal(r.evidence.configSha256,configSha256);
  assert.deepEqual(r.identity,identity);
  assert.equal(await r.head(),"f".repeat(40));
  // Another database binding or another archive is not what was reviewed.
  for(const change of [{id:"0".repeat(32)},{id:"not-an-id"},{environment:"production"},{workerName:"other"}]){
    files["hyperdrive.json"]={...hyperdrive,...change};
    await assert.rejects(prepare(revision,approval,{}));
  }
  files["hyperdrive.json"]=hyperdrive;
  g.receipt={...g.receipt,archiveSha256:"0".repeat(64)};
  await assert.rejects(prepare(revision,approval,{}));
});

test("a denied target read is reported at its exact step through recovery",async()=>{
  const f=await executionFixture(),trace={step:"GATE"},fetcher=f.deps.provider.fetcher;
  const provider={...f.deps.provider,fetcher:async(url,init)=>init.method==="GET"&&url.includes("/versions?")?new Response(null,{status:403}):fetcher(url,init)};
  try{
    await assert.rejects(executeStudioFirstVersion(f.input,{...f.deps,provider,trace}),/STUDIO_VERSION_RECOVERY_REQUIRED/);
    assert.deepEqual(trace,{step:"TARGET",reason:"STUDIO_TARGET_VERSIONS_DENIED"});
    assert.equal(f.counts().assets,0);
  }finally{f.ledger.sqlite.close();}
});

test("refusals name step and broker constant, never free text, and a moved main still blocks",async()=>{
  const refuse=async(over,execute=async(_i,d)=>d.assertAuthorizedAndCurrent(uploadIntent,"before-version"),env=uploadEnv)=>{
    const run=await operatorWith(execute,fakeInputs(over).prepare);
    try{await run(claims(),env);}catch(e){return [e.message,e.step,e.reason];}
    assert.fail("must refuse");
  };
  assert.deepEqual(await refuse({fail:"STUDIO_FIRST_VERSION_INPUTS_UNQUALIFIED"}),
    ["STUDIO_FIRST_VERSION_UPLOAD_UNQUALIFIED","INPUTS","STUDIO_FIRST_VERSION_INPUTS_UNQUALIFIED"]);
  assert.equal((await refuse({head:"0".repeat(40)}))[0],"STUDIO_STAGING_REVISION_STALE");
  assert.equal((await refuse({},async(_i,d)=>d.assertAuthorizedAndCurrent({...uploadIntent,configSha256:"0".repeat(64)},"before-version")))[0],
    "STUDIO_FIRST_VERSION_APPROVAL_UNQUALIFIED");
  assert.equal((await refuse({},undefined,{...uploadEnv,STUDIO_FIRST_VERSION_UPLOAD_ENABLED:undefined}))[0],"STUDIO_FIRST_VERSION_UPLOAD_DISABLED");
  assert.deepEqual(await refuse({},async()=>{throw Error("Bearer secret-value https://provider.example");}),
    ["STUDIO_FIRST_VERSION_UPLOAD_UNQUALIFIED","INPUTS","UNCLASSIFIED"]);
  const {safeStudioReason}=await import(refusalUrl);
  assert.equal(safeStudioReason(Error("Too many subrequests by single Worker invocation.")),"STUDIO_REQUEST_BUDGET_EXCEEDED");
  assert.equal(safeStudioReason(new DOMException("private detail","TimeoutError")),"STUDIO_REQUEST_TIMEOUT");
});

test("reads already done at the same revision are handed over, never requested twice",async()=>{
  const calls=globalThis.__preflightCalls=[],config=studioConfig(),bytes=Buffer.from(JSON.stringify(config));
  const names=(list)=>list.map(n=>"export const "+n+"=(...a)=>globalThis.__preflight."+n+"(...a);").join("");
  const real=await import(idempotencyModule);
  const file=value=>({encoding:"base64",content:Buffer.from(JSON.stringify(value)).toString("base64"),sha:"b".repeat(40)});
  const repository={name:"trigenys-studio",full_name:identity.repository,html_url:"",default_branch:"main"};
  globalThis.__preflight={sha256Hex:real.sha256Hex,
    getRepositoryHeadSha:async()=>{calls.push("head");return releaseRevision;},
    repositoryByFullName:async()=>{calls.push("repository");return repository;},
    readGitHubFile:async(_t,_r,path)=>{const isConfig=path.endsWith("wrangler.staging.jsonc");calls.push(isConfig?"config":"marker");return file(isConfig?config:{});},
    qualifyStudioStagingHyperdriveBeforeRelease:async()=>{calls.push("hyperdrive");return identity.hyperdriveId;},
    qualifyOwnedStudioStagingR2BeforeRelease:async()=>{calls.push("r2");return identity.mediaBucket;}};
  try{
    const {prepareStudioStagingReleaseInputs}=await import(data(compile(preflightSource)
      .replace('from "./idempotency"','from "'+data(names(["getRepositoryHeadSha","sha256Hex"]))+'"')
      .replace('from "./hyperdrive"','from "'+data(names(["repositoryByFullName","readGitHubFile","qualifyStudioStagingHyperdriveBeforeRelease"]))+'"')
      .replace('from "./r2-provisioning"','from "'+data(names(["qualifyOwnedStudioStagingR2BeforeRelease"])+'export const STUDIO_R2_MARKER_PATH="marker.json";')+'"')
      .replace('from "./typescript-staging-recipe"','from "'+stagingRecipeModule+'"')));
    const alone=await prepareStudioStagingReleaseInputs("t",{},releaseRevision);
    assert.deepEqual(calls.splice(0),["repository","head","config","marker","hyperdrive","r2","head"]);
    const known=await prepareStudioStagingReleaseInputs("t",{},releaseRevision,
      {repository,mainPinned:true,config:{sha:"b".repeat(40),bytes:new Uint8Array(bytes)}});
    assert.deepEqual(calls.splice(0),["marker","hyperdrive","r2"]);
    assert.deepEqual(known,alone);
    // A known repository alone never removes the checks of main.
    await prepareStudioStagingReleaseInputs("t",{},releaseRevision,{repository});
    assert.deepEqual(calls,["head","config","marker","hyperdrive","r2","head"]);
  }finally{delete globalThis.__preflight;delete globalThis.__preflightCalls;}
});
