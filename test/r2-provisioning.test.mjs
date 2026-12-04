import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync("src/r2-provisioning.ts", "utf8");
const index = fs.readFileSync("src/index.ts", "utf8");

test("R2 provisioning is deterministic and repository-scoped", () => {
  assert.match(source, /const PRIVATE_MEDIA_RECIPE = "private-media"/);
  assert.match(source, /request\.repository !== oidcRepository/);
  assert.match(source, /REPOSITORY_MISMATCH/);
  assert.match(source, /repositorySlug\(repository\)/);
  assert.match(source, /const suffix = "-media"/);
  assert.match(source, /workerBinding:[\s\S]*binding: "MEDIA_BUCKET"/);
});

test("R2 provisioning creates or reuses the same private bucket", () => {
  assert.match(source, /async function getBucket/);
  assert.match(source, /if \(existing\) return \{ bucket: existing, created: false \}/);
  assert.match(source, /method: "POST"/);
  assert.match(source, /storageClass: "Standard"/);
  assert.match(source, /error\.status === 409/);
  assert.match(source, /concurrent[\s\S]*created: false/);
});

test("managed r2.dev delivery is forced off", () => {
  assert.match(source, /domains\/managed/);
  assert.match(source, /JSON\.stringify\(\{ enabled: false \}\)/);
  assert.match(source, /R2_PUBLIC_ACCESS_NOT_DISABLED/);
  assert.match(source, /publicManagedDomainEnabled: false/);
});

test("R2 recipe and request surface fail closed", () => {
  assert.match(source, /UNSUPPORTED_R2_RECIPE/);
  assert.match(source, /INVALID_R2_REQUEST/);
  assert.match(source, /Object\.keys\(request\)\.sort\(\)/);
  assert.match(source, /keys\.join\(","\) !== \["recipe", "repository"\]\.sort\(\)\.join\(","\)/);
});

test("R2 permission errors do not expose credentials", () => {
  assert.match(source, /CLOUDFLARE_R2_ACCESS_DENIED/);
  assert.match(source, /Workers R2 Storage Edit/);
  assert.doesNotMatch(source, /console\.(?:log|error|warn)/);
  assert.doesNotMatch(source, /resourceToken\(env\).*message/);
});

test("OIDC infrastructure router exposes reusable R2 provisioning", () => {
  assert.match(index, /url\.pathname === "\/infrastructure\/r2"/);
  assert.match(index, /authenticateInfrastructureMutation/);
  assert.match(index, /provisionExistingR2/);
  assert.match(index, /provisionR2/);
});


test("default R2 fetch preserves the Cloudflare Worker runtime binding", () => {
  assert.match(
    source,
    /deps: R2Dependencies = \{[\s\S]*fetch: \(input, init\) => fetch\(input, init\)[\s\S]*\}/
  );
});


test("R2 prefers a dedicated token and can fall back on auth failures", () => {
  assert.match(source, /env\.CLOUDFLARE_R2_TOKEN/);
  assert.match(source, /env\.CLOUDFLARE_PAGES_D1_TOKEN/);
  assert.match(source, /env\.CLOUDFLARE_API_TOKEN/);
  assert.match(source, /const unique = \[\.\.\.new Set\(tokens\)\]/);
  assert.match(source, /for \(let index = 0; index < tokens\.length; index \+= 1\)/);
  assert.match(source, /error instanceof CloudflareR2ApiError/);
  assert.match(source, /error\.status === 401 \|\| error\.status === 403/);
  assert.match(source, /index < tokens\.length - 1/);
});


test("R2 authorization errors preserve safe provider detail for diagnosis", () => {
  assert.match(source, /error\.detail\.slice\(0, 240\)/);
  assert.match(source, /HTTP \$\{error\.status\}/);
});

const ts=(await import("typescript")).default;
const {r2BucketName,qualifyPrivateStagingR2,prepareStudioStagingR2}=await import("data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64"));
const repository="Trigenys/trigenys-studio";
const stagingName="staging-trigenys-studio-media-isolated";

test("staging names cannot collide with legacy production bucket suffixes",()=>{
  assert.equal(r2BucketName(repository),"trigenys-studio-media");
  assert.equal(r2BucketName(repository,"production"),"trigenys-studio-media");
  assert.equal(r2BucketName(repository,"staging"),stagingName);
  assert.notEqual(r2BucketName(repository,"staging"),r2BucketName("Trigenys/trigenys-studio-staging"));
  assert.ok(!stagingName.endsWith("-media"));
  assert.equal(r2BucketName("Trigenys/"+"a".repeat(41),"staging").length,64);
  for(const repo of ["Trigenys/Studio","Trigenys/studio_qa","Trigenys/studio-","Trigenys/"+"a".repeat(42),"Other/studio"])
    assert.throws(()=>r2BucketName(repo,"staging"));
  assert.throws(()=>r2BucketName(repository,"preview"),e=>e.code==="R2_ENVIRONMENT_FORBIDDEN");
});
function stagingFixture({missing=false,managed=false,custom=[],badName=false}={}){
  const calls=[];
  const env={CLOUDFLARE_ACCOUNT_ID:"a".repeat(32),CLOUDFLARE_R2_TOKEN:"fixture-token"};
  const deps={fetch:async(url,init)=>{
    calls.push({url,method:init.method||"GET"});
    assert.ok(url.includes("/r2/buckets/"+stagingName));
    if(url.endsWith("/domains/managed"))return Response.json({success:true,result:{enabled:managed}});
    if(url.endsWith("/domains/custom"))return Response.json({success:true,result:{domains:custom}});
    if(missing)return Response.json({success:false,errors:[]},{status:404});
    return Response.json({success:true,result:{name:badName?"trigenys-studio-media":stagingName}});
  }};
  return {env,deps,calls};
}
test("qualified owned staging bucket is checked read-only",async()=>{
  const f=stagingFixture();
  assert.deepEqual(await qualifyPrivateStagingR2(f.env,repository,stagingName,f.deps),{bucketName:stagingName,publicManagedDomainEnabled:false});
  assert.equal(f.calls.length,3);
  assert.ok(f.calls.every(c=>c.method==="GET"));
});
test("missing ownership, public domains and provider mismatch fail without mutations",async()=>{
  const f=stagingFixture();
  await assert.rejects(qualifyPrivateStagingR2(f.env,repository,"trigenys-studio-media",f.deps),e=>e.code==="R2_STAGING_OWNERSHIP_REQUIRED");
  assert.equal(f.calls.length,0);
  for(const opts of [{missing:true},{badName:true},{managed:true},{custom:[{enabled:true}]},{custom:[{enabled:false}]}]){
    const g=stagingFixture(opts);
    await assert.rejects(qualifyPrivateStagingR2(g.env,repository,stagingName,g.deps));
    assert.ok(g.calls.every(c=>c.method==="GET"));
  }
});

test("staging R2 preparation creates once, checks both domain types and refuses unclaimed or replaced buckets",async()=>{
  const env={CLOUDFLARE_ACCOUNT_ID:"fixture",CLOUDFLARE_API_TOKEN:"fixture-token"};
  const bucket={name:stagingName,creation_date:"2026-12-03T00:00:00Z",storage_class:"Standard"};
  let actual=null,marker=null,publicManaged=false,custom=[],claimFails=false;
  const calls=[];
  const store={read:async()=>marker,claim:async(value)=>{if(claimFails)throw Error("claim failed");marker=value;}};
  const deps={fetch:async(input,init={})=>{
    const url=new URL(String(input));const method=init.method||"GET";calls.push({path:url.pathname,method});
    const base="/client/v4/accounts/fixture/r2/buckets";
    const ok=result=>Response.json({success:true,result});
    if(url.pathname===base&&method==="POST"){
      assert.deepEqual(JSON.parse(init.body),{name:stagingName,storageClass:"Standard"});
      actual={...bucket};return ok({name:stagingName});
    }
    if(url.pathname===base+"/"+stagingName&&method==="GET")
      return actual?ok(actual):Response.json({success:false,errors:[]},{status:404});
    if(url.pathname===base+"/"+stagingName+"/domains/managed"&&method==="GET")return ok({enabled:publicManaged});
    if(url.pathname===base+"/"+stagingName+"/domains/custom"&&method==="GET")return ok({domains:custom});
    throw Error("Unexpected provider request "+method+" "+url.pathname);
  }};
  const prepare=()=>prepareStudioStagingR2(env,store,deps);
  actual={...bucket};
  await assert.rejects(prepare(),e=>e.code==="R2_STAGING_RECOVERY_REQUIRED");
  actual=null;
  const first=await prepare();
  assert.equal(first.bucket.created,true);
  assert.equal(first.bucket.customDomains,0);
  assert.equal(first.workerBinding.binding,"VISUALS");
  assert.equal(marker.creationDate,bucket.creation_date);
  const replay=await prepare();
  assert.equal(replay.bucket.created,false);
  publicManaged=true;
  await assert.rejects(prepare(),e=>e.code==="R2_STAGING_PUBLIC_ACCESS_UNQUALIFIED");
  publicManaged=false;custom=[{enabled:false}];
  await assert.rejects(prepare(),e=>e.code==="R2_STAGING_PUBLIC_ACCESS_UNQUALIFIED");
  custom=[];actual={...bucket,creation_date:"2026-12-04T00:00:00Z"};
  await assert.rejects(prepare(),e=>e.code==="R2_STAGING_RECOVERY_REQUIRED");
  actual=null;
  await assert.rejects(prepare(),e=>e.code==="R2_STAGING_RECOVERY_REQUIRED");
  assert.equal(calls.filter(x=>x.method==="POST").length,1);
  marker=null;claimFails=true;
  await assert.rejects(prepare(),/claim failed/);
  claimFails=false;
  await assert.rejects(prepare(),e=>e.code==="R2_STAGING_RECOVERY_REQUIRED");
  assert.equal(calls.filter(x=>x.method==="POST").length,2);
  assert.ok(calls.every(x=>["GET","POST"].includes(x.method)));
  assert.ok(calls.every(x=>!x.path.includes("/trigenys-studio-media")));
  assert.match(index,/validateStudioHyperdrivePreparation\(\{\.\.\.claims,event_name:"workflow_dispatch"\}, body\)/);
});

test("push R2 requires exact signed revision and current main intent; no other infrastructure grant", async()=>{
  const asModule=source=>"data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64");
  const contracts=asModule(fs.readFileSync("src/interservice-contracts.ts","utf8"));
  const authSource=fs.readFileSync("src/auth.ts","utf8").replace('"./interservice-contracts"',JSON.stringify(contracts));
  const auth=await import("data:text/javascript;base64,"+Buffer.from(ts.transpileModule(authSource,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64"));
  const ref="refs/heads/main",claims={repository,ref,workflow_ref:repository+"/.github/workflows/appfactory-infrastructure-staging.yml@"+ref,event_name:"push",sha:"a".repeat(40)};
  assert.doesNotThrow(()=>auth.authorizeStudioStagingR2Claims(claims,ref));
  assert.doesNotThrow(()=>auth.authorizeStudioStagingR2Claims({...claims,event_name:"workflow_dispatch"},ref));
  for(const patch of [{repository:"Trigenys/other"},{ref:"refs/heads/dev"},{workflow_ref:"other"},{event_name:"pull_request"},{sha:undefined}])
    assert.throws(()=>auth.authorizeStudioStagingR2Claims({...claims,...patch},ref),{code:"STUDIO_STAGING_R2_FORBIDDEN"});
  const intent={schemaVersion:1,contract:"studio-staging-r2:v1",repository,environment:"staging",bucket:stagingName,publicAccess:false};
  assert.doesNotThrow(()=>auth.validateStudioStagingR2Intent(intent));
  for(const value of [null,{...intent,environment:"production"},{...intent,publicAccess:true},{...intent,bucket:"other"},{...intent,extra:true}])
    assert.throws(()=>auth.validateStudioStagingR2Intent(value),{code:"STUDIO_STAGING_R2_INTENT_INVALID"});
  const route=index.slice(index.indexOf('url.pathname === "/infrastructure/r2/studio-staging/prepare"'),index.indexOf('url.pathname === "/infrastructure/hyperdrive/studio-staging/prepare"'));
  assert.match(route,/\[claims\.sha!, "main"\]/);
  assert.ok(route.indexOf("validateStudioStagingR2Intent(intent)")<route.indexOf("await prepareStudioStagingR2"));
  assert.match(index.slice(index.indexOf('url.pathname === "/infrastructure/hyperdrive/studio-staging/prepare"')),/authenticateNeonProvisioning/);
});


test("first-release R2 readback rejects replacement and public access without mutations",async()=>{
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  const {qualifyOwnedStudioStagingR2BeforeRelease}=await import("data:text/javascript;base64,"+Buffer.from(compiled).toString("base64"));
  const env={CLOUDFLARE_ACCOUNT_ID:"fixture",CLOUDFLARE_R2_TOKEN:"fixture-token"};
  const bucket={name:stagingName,creation_date:"2026-12-03T00:00:00Z",storage_class:"Standard"};
  const marker={schemaVersion:1,provider:"cloudflare-r2",repository,environment:"staging",accountId:"fixture",bucketName:stagingName,creationDate:bucket.creation_date};
  let actual=bucket,managed=false,custom=[];
  const calls=[];
  const deps={fetch:async(input,init={})=>{
    const url=String(input),method=init.method||"GET";calls.push(method);
    assert.equal(method,"GET");
    if(url.endsWith("/domains/managed"))return Response.json({success:true,result:{enabled:managed}});
    if(url.endsWith("/domains/custom"))return Response.json({success:true,result:{domains:custom}});
    return actual?Response.json({success:true,result:actual}):new Response("",{status:404});
  }};
  assert.equal(await qualifyOwnedStudioStagingR2BeforeRelease(env,marker,deps),stagingName);
  for(const value of [null,{...marker,accountId:"other"},{...marker,environment:"production"}])
    await assert.rejects(qualifyOwnedStudioStagingR2BeforeRelease(env,value,deps));
  actual={...bucket,creation_date:"2026-12-04T00:00:00Z"};
  await assert.rejects(qualifyOwnedStudioStagingR2BeforeRelease(env,marker,deps));
  actual=bucket;managed=true;
  await assert.rejects(qualifyOwnedStudioStagingR2BeforeRelease(env,marker,deps));
  managed=false;custom=[{enabled:false}];
  await assert.rejects(qualifyOwnedStudioStagingR2BeforeRelease(env,marker,deps));
  assert.ok(calls.every(method=>method==="GET"));
});
