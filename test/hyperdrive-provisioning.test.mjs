import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync("src/hyperdrive.ts", "utf8");
const index = fs.readFileSync("src/index.ts", "utf8");
const types = fs.readFileSync("src/types.ts", "utf8");

test("Hyperdrive provisioning uses AppFactory-owned profiles instead of repository credentials", () => {
  assert.match(types, /HYPERDRIVE_DATABASE_PROFILES\?: string/);
  assert.match(source, /env\.HYPERDRIVE_DATABASE_PROFILES/);
  assert.match(source, /DATABASE_PROFILE_FORBIDDEN/);
  assert.doesNotMatch(source, /input\.password/);
  assert.doesNotMatch(source, /input\.host/);
  assert.doesNotMatch(source, /input\.user/);
});

test("Hyperdrive provisioning uses the documented Cloudflare config API", () => {
  assert.match(source, /\/hyperdrive\/configs\?per_page=100/);
  assert.match(source, /\/hyperdrive\/configs\`/);
  assert.match(source, /method: "POST"/);
  assert.match(source, /method: "PATCH"/);
  assert.match(source, /Hyperdrive Read/);
  assert.match(source, /Hyperdrive Write/);
});

test("Hyperdrive provisioning defers the Worker binding to the release deploy", () => {
  assert.match(source, /deferredToDeploy: true/);
  assert.match(source, /configured: false/);
  assert.doesNotMatch(source, /async function ensureWorkerBinding/);
  assert.doesNotMatch(source, /HYPERDRIVE_BINDING_ROLLBACK_FAILED/);
});

test("Hyperdrive provisioning requires an AppFactory-managed Worker and ownership marker", () => {
  assert.match(source, /WORKER_MARKER_PATH = "\.appfactory\/worker-infrastructure\.json"/);
  assert.match(source, /HYPERDRIVE_MARKER_PATH = "\.appfactory\/hyperdrive\.json"/);
  assert.match(source, /BROWNFIELD_WORKER_UNCLAIMED/);
  assert.match(source, /BROWNFIELD_HYPERDRIVE_UNCLAIMED/);
  assert.match(source, /HYPERDRIVE_MARKER_MISMATCH/);
});

test("OIDC infrastructure router exposes Hyperdrive provisioning", () => {
  assert.match(index, /url\.pathname === "\/infrastructure\/hyperdrive"/);
  assert.match(index, /authenticateInfrastructureMutation/);
  assert.match(index, /provisionExistingHyperdrive/);
  assert.match(index, /provisionHyperdrive/);
});

test("Hyperdrive resource auth falls back only after preferred-token auth failure", () => {
  assert.match(source, /const preferredToken = env\.CLOUDFLARE_PAGES_D1_TOKEN \|\| env\.CLOUDFLARE_API_TOKEN/);
  assert.match(source, /error instanceof CloudflareApiError/);
  assert.match(source, /error\.status === 401 \|\| error\.status === 403/);
  assert.match(source, /fallbackToken !== preferredToken/);
  assert.match(source, /cloudflareRequestWithToken<T>\(fallbackToken, path, init\)/);
});



test("missing Hyperdrive profiles fail closed without exposing credential values", () => {
  assert.match(source, /HYPERDRIVE_DATABASE_PROFILE_NOT_FOUND/);
  assert.match(source, /Object\.keys\(profiles\)\.sort\(\)/);
  assert.match(source, /Available managed profiles/);
  assert.doesNotMatch(source, /JSON\.stringify\(profiles\)/);
});

test("dedicated per-profile secrets extend managed Hyperdrive profiles without replacing the legacy map", () => {
  assert.match(source, /HYPERDRIVE_DATABASE_PROFILE__/);
  assert.match(source, /function dedicatedProfileSecretName/);
  assert.match(source, /function parseDedicatedProfile/);
  assert.match(source, /const dedicated = parseDedicatedProfile\(env, profileName\)/);
  assert.match(source, /if \(dedicated\) return validateProfile\(profileName, dedicated\)/);
  assert.match(source, /const profile = managedProfile\(env, request\.profile\)/);
});


test("dedicated connection URL secret is wired for one managed profile", () => {
  assert.match(source, /HYPERDRIVE_DATABASE_URL__/);
  assert.match(source, /function dedicatedUrlSecretName/);
  assert.match(source, /function parseDedicatedConnectionUrl/);
  assert.match(source, /const dedicatedUrl = parseDedicatedConnectionUrl\(env, profileName\)/);
});

test("Studio staging Hyperdrive requires its dedicated exact origin and never the shared map", async () => {
  const ts = (await import("typescript")).default;
  const js = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  const {managedDatabaseUrl} = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
  const host="ep-fixture-stage.eu-central-1.aws.neon.tech";
  const valid={STUDIO_STAGING_NEON_PROJECT_ID:"fixture-staging-project",STUDIO_STAGING_NEON_BRANCH_ID:"br-fixture-stage",STUDIO_STAGING_NEON_HOST:host,
    HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING_RUNTIME:"postgresql://trigenys_studio_staging_runtime:fixture@"+host+"/trigenys_studio_staging"};
  const profile="trigenys-studio-staging";
  assert.match(managedDatabaseUrl(valid,profile),/^postgresql\+psycopg:\/\/trigenys_studio_staging_runtime:/);
  const shared=JSON.stringify({[profile]:{origin:{scheme:"postgresql",host,database:"trigenys_studio",user:"trigenys_studio_owner",password:"fixture"}}});
  for(const env of [
    {...valid,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING_RUNTIME:undefined,HYPERDRIVE_DATABASE_PROFILES:shared},
    {...valid,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING_RUNTIME:undefined,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING:"postgresql://trigenys_studio_staging_owner:fixture@"+host+"/trigenys_studio_staging"},
    {...valid,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING_RUNTIME:"postgresql://trigenys_studio_staging_owner:fixture@"+host+"/trigenys_studio_staging"},
    {...valid,STUDIO_STAGING_NEON_PROJECT_ID:undefined},
    {...valid,STUDIO_STAGING_NEON_PROJECT_ID:"little-frog-93793324"},
    {...valid,STUDIO_STAGING_NEON_PROJECT_ID:"plain-queen-04303514"},
    {...valid,STUDIO_STAGING_NEON_BRANCH_ID:"br-twilight-star-b2orr8hw"},
    {...valid,STUDIO_STAGING_NEON_BRANCH_ID:"br-noisy-forest-bhb1okfi"},
    {...valid,STUDIO_STAGING_NEON_HOST:"ep-other.neon.tech"},
    {...valid,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING_RUNTIME:"postgresql://trigenys_studio_owner:fixture@"+host+"/trigenys_studio"}
  ])assert.throws(()=>managedDatabaseUrl(env,profile),e=>e.code==="HYPERDRIVE_STAGING_PROFILE_NOT_QUALIFIED"&&!e.message.includes("fixture"));
});

test("staging-only Hyperdrive preparation rejects untrusted calls and never touches production", async () => {
  const ts=(await import("typescript")).default;
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  const {prepareStudioStagingHyperdrive}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
  const repository="Trigenys/trigenys-studio", ref="refs/heads/main", host="ep-fixture-stage.eu-central-1.aws.neon.tech";
  const claims={repository,ref,workflow_ref:repository+"/.github/workflows/appfactory-infrastructure-staging.yml@"+ref,event_name:"workflow_dispatch"};
  const input={repository,environment:"staging"};
  const env={CLOUDFLARE_ACCOUNT_ID:"fixture-account",CLOUDFLARE_API_TOKEN:"fixture-token",STUDIO_STAGING_NEON_PROJECT_ID:"fixture-staging-project",STUDIO_STAGING_NEON_BRANCH_ID:"br-fixture-stage",STUDIO_STAGING_NEON_HOST:host,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING_RUNTIME:"postgresql://trigenys_studio_staging_runtime:fixture@"+host+"/trigenys_studio_staging"};
  const config={id:"a".repeat(32),name:"trigenys-studio-staging",origin:{scheme:"postgresql",host,port:5432,database:"trigenys_studio_staging",user:"trigenys_studio_staging_runtime"},caching:{disabled:true},origin_connection_limit:5};
  let marker,existing=false,full=false;
  const calls=[];
  const original=globalThis.fetch;
  globalThis.fetch=async (url,init={})=>{
    const method=init.method||"GET";calls.push({url:String(url),method});
    if(String(url).includes("api.github.com/repos/Trigenys/trigenys-studio")&&!String(url).includes("/contents/"))
      return Response.json({name:"trigenys-studio",full_name:repository,default_branch:"main"});
    if(String(url).includes("/contents/.appfactory/hyperdrive.staging.json")){
      if(method==="PUT"){
        marker=JSON.parse(Buffer.from(JSON.parse(init.body).content,"base64").toString());
        return Response.json({});
      }
      return marker?Response.json({sha:"fixture-sha",encoding:"base64",content:Buffer.from(JSON.stringify(marker)).toString("base64")}):new Response("",{status:404});
    }
    if(String(url).includes("/hyperdrive/configs")){
      if(method==="POST"){
        const body=JSON.parse(init.body);
        assert.equal(body.origin.user,config.origin.user);
        assert.equal(body.origin.host,host);
        assert.equal(body.caching.disabled,true);
        assert.equal(body.origin_connection_limit,5);
        existing=true;
        return Response.json({success:true,result:config});
      }
      if(method==="GET")return Response.json({success:true,result:full?Array.from({length:10},(_,i)=>({name:"other-"+i})):existing?[config]:[]});
    }
    throw Error("Unexpected provider call");
  };
  try {
    for(const [caller,body] of [[{...claims,event_name:"push"},input],[{...claims,ref:"refs/heads/other"},input],[{...claims,workflow_ref:repository+"/.github/workflows/appfactory-infrastructure.yml@"+ref},input],[claims,{...input,environment:"production"}],[claims,{...input,profile:"other"}]])
      await assert.rejects(prepareStudioStagingHyperdrive("token",env,caller,body),e=>e.code==="STUDIO_STAGING_HYPERDRIVE_FORBIDDEN");
    assert.equal(calls.length,0);
    full=true;
    await assert.rejects(prepareStudioStagingHyperdrive("token",env,claims,input),e=>e.code==="HYPERDRIVE_FREE_LIMIT_REACHED");
    full=false;existing=true;
    await assert.rejects(prepareStudioStagingHyperdrive("token",env,claims,input),e=>e.code==="HYPERDRIVE_STAGING_RECOVERY_REQUIRED");
    existing=false;
    const result=await prepareStudioStagingHyperdrive("token",env,claims,input);
    assert.equal(result.hyperdrive.created,true);
    assert.equal(result.binding.configured,false);
    assert.equal(marker.environment,"staging");
    assert.equal(marker.id,config.id);
    assert.equal(JSON.stringify(result).includes("fixture@"),false);
    const repeated=await prepareStudioStagingHyperdrive("token",env,claims,input);
    assert.equal(repeated.hyperdrive.created,false);
    assert.equal(calls.filter(x=>x.method==="POST").length,1);
    assert.equal(calls.some(x=>x.url.includes("/workers/scripts")||x.method==="PATCH"||x.method==="DELETE"),false);
    assert.match(index,/validateStudioHyperdrivePreparation\(claims, body\)/);
  } finally {globalThis.fetch=original;}
});


test("first release verifies the pinned Hyperdrive marker and actual origin without a Worker or mutations", async()=>{
  const ts=(await import("typescript")).default;
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  const {qualifyStudioStagingHyperdriveBeforeRelease}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
  const repository={name:"trigenys-studio",full_name:"Trigenys/trigenys-studio",default_branch:"main"};
  const revision="b".repeat(40),host="ep-fixture-stage.eu-central-1.aws.neon.tech";
  const env={CLOUDFLARE_ACCOUNT_ID:"fixture-account",CLOUDFLARE_API_TOKEN:"fixture-token",STUDIO_STAGING_NEON_PROJECT_ID:"fixture-staging-project",STUDIO_STAGING_NEON_BRANCH_ID:"br-fixture-stage",STUDIO_STAGING_NEON_HOST:host,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING_RUNTIME:"postgresql://trigenys_studio_staging_runtime:fixture@"+host+"/trigenys_studio_staging"};
  const baseConfig={id:"a".repeat(32),name:"trigenys-studio-staging",origin:{scheme:"postgresql",host,port:5432,database:"trigenys_studio_staging",user:"trigenys_studio_staging_runtime"},caching:{disabled:true},origin_connection_limit:5};
  const baseMarker={schemaVersion:1,provider:"cloudflare-hyperdrive",repository:repository.full_name,workerName:"trigenys-studio-staging-api",profile:"trigenys-studio-staging",hyperdriveName:"trigenys-studio-staging",binding:"HYPERDRIVE",id:baseConfig.id,environment:"staging"};
  let marker=baseMarker,configs=[baseConfig];
  const original=globalThis.fetch,calls=[];
  globalThis.fetch=async (input,init={})=>{
    const url=new URL(String(input)),method=init.method||"GET";calls.push({path:url.pathname,method});
    assert.equal(method,"GET");
    if(url.pathname.endsWith("/contents/.appfactory/hyperdrive.staging.json")){
      assert.equal(url.searchParams.get("ref"),revision);
      return marker?Response.json({sha:"c".repeat(40),encoding:"base64",content:Buffer.from(JSON.stringify(marker)).toString("base64")}):new Response("",{status:404});
    }
    if(url.pathname.endsWith("/hyperdrive/configs"))return Response.json({success:true,result:configs});
    throw Error("Unexpected provider call");
  };
  const qualify=()=>qualifyStudioStagingHyperdriveBeforeRelease("token",env,repository,revision);
  try{
    assert.equal(await qualify(),baseConfig.id);
    for(const invalid of [null,{...baseMarker,id:"d".repeat(32)},{...baseMarker,environment:"production"}]){
      marker=invalid;await assert.rejects(qualify());
    }
    marker=baseMarker;
    for(const invalid of [[],[baseConfig,baseConfig],[{...baseConfig,origin:{...baseConfig.origin,user:"trigenys_studio_owner"}}],[{...baseConfig,caching:{disabled:false}}]]){
      configs=invalid;await assert.rejects(qualify());
    }
    assert.ok(calls.every(c=>c.method==="GET"&&!c.path.includes("/workers/scripts")));
  }finally{globalThis.fetch=original;}
});
