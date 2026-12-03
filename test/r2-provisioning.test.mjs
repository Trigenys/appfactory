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
const {r2BucketName,qualifyPrivateStagingR2}=await import("data:text/javascript;base64,"+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64"));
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
