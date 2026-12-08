import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

const auth=fs.readFileSync("src/auth.ts","utf8");
const router=fs.readFileSync("src/index.ts","utf8");
const leaseSource=fs.readFileSync("src/database-lease.ts","utf8");
const types=fs.readFileSync("src/types.ts","utf8");
const js=ts.transpileModule(leaseSource,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {issueDatabaseLease}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const registry=fs.readFileSync("src/interservice-contracts.ts","utf8");
const registryUrl="data:text/javascript;base64,"+Buffer.from(ts.transpileModule(registry,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString("base64");
const authJs=ts.transpileModule(auth.replace('from "./interservice-contracts"','from "'+registryUrl+'"'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {authorizeDatabaseLeaseClaims,authorizeRoadmapRefreshClaims,authenticateRoadmapRefresh,authorizeStudioStagingMigrationClaims,validateStudioStagingMigrationIntent,authorizeStudioBuildQualificationClaims,authenticateStudioBuildQualification,authorizeStudioFirstVersionClaims,authenticateStudioFirstVersion}=await import("data:text/javascript;base64,"+Buffer.from(authJs).toString("base64"));

const seoClaims={repository:"Trigenys/trigenys-seo-monitor"};
const seoUrl="postgresql://seo_monitor_owner:test-not-a-real-password@ep-demo.c-6.eu-central-1.aws.neon.tech:5432/seo_monitor?sslmode=require";
const seoEnv={APPFACTORY_DATABASE_TRIGENYS_SEO_MONITOR_URL:seoUrl};
const seoRequest={repository:seoClaims.repository};

const editorialClaims={repository:"Trigenys/trigenys-editorial-os"};
const editorialUrl="postgresql://editorial_os_staging:test-not-a-real-password@ep-demo.c-6.eu-central-1.aws.neon.tech:5432/editorial_os_staging?sslmode=require";
const editorialEnv={HYPERDRIVE_DATABASE_URL__TRIGENYS_EDITORIAL_OS_STAGING:editorialUrl};
const editorialRequest={repository:editorialClaims.repository};

test("OIDC database lease trust is pinned to approved collector workflows on main and full events",()=>{
  assert.match(auth,/authenticateDatabaseLease/);
  assert.match(auth,/verifyOidcToken\(request, env\)/);
  assert.match(auth,/Trigenys\/trigenys-seo-monitor/);
  assert.match(auth,/\.github\/workflows\/seo-monitor\.yml@/);
  assert.match(auth,/Trigenys\/trigenys-editorial-os/);
  assert.match(auth,/\.github\/workflows\/news-scout\.yml@/);
  assert.match(auth,/\.github\/workflows\/mukuru-editorial-pilot\.yml@/);
  assert.match(auth,/authorizeDatabaseLeaseClaims/);
  assert.match(auth,/item\.workflow === claims\.workflow_ref/);
  assert.match(auth,/events: \["push", "workflow_dispatch"\]/);
});

test("Mukuru staging OIDC identity accepts only its canonical workflow on main",()=>{
  const ref="refs/heads/main";
  const news="Trigenys/trigenys-editorial-os/.github/workflows/news-scout.yml@"+ref;
  const pilot="Trigenys/trigenys-editorial-os/.github/workflows/mukuru-editorial-pilot.yml@"+ref;
  const seo="Trigenys/trigenys-seo-monitor/.github/workflows/seo-monitor.yml@"+ref;
  const base={iss:"fixture",aud:"appfactory-api",exp:9999999999,repository:"Trigenys/trigenys-editorial-os",ref};
  for(const event_name of ["push","workflow_dispatch"]){
    assert.doesNotThrow(()=>authorizeDatabaseLeaseClaims({...base,workflow_ref:pilot,event_name},ref));
  }
  for(const event_name of ["push","schedule","workflow_dispatch"]){
    assert.doesNotThrow(()=>authorizeDatabaseLeaseClaims({...base,workflow_ref:news,event_name},ref));
  }
  assert.throws(
    ()=>authorizeDatabaseLeaseClaims({...base,workflow_ref:pilot,event_name:"schedule"},ref),
    error=>error.code==="DATABASE_LEASE_EVENT_FORBIDDEN"
  );
  for(const workflow_ref of [
    "Trigenys/trigenys-editorial-os/.github/workflows/random.yml@"+ref,
    pilot.replace("@refs/heads/main","@refs/heads/dev"),
    "Trigenys/other/.github/workflows/mukuru-editorial-pilot.yml@"+ref
  ]){
    assert.throws(
      ()=>authorizeDatabaseLeaseClaims({...base,workflow_ref,event_name:"push"},ref),
      error=>error.code==="DATABASE_LEASE_CALLER_FORBIDDEN"
    );
  }
  assert.throws(
    ()=>authorizeDatabaseLeaseClaims({...base,repository:"Trigenys/other",workflow_ref:pilot,event_name:"push"},ref),
    error=>error.code==="DATABASE_LEASE_CALLER_FORBIDDEN"
  );
  assert.throws(
    ()=>authorizeDatabaseLeaseClaims({...base,workflow_ref:seo,event_name:"push"},ref),
    error=>error.code==="DATABASE_LEASE_CALLER_FORBIDDEN"
  );
  assert.doesNotThrow(()=>authorizeDatabaseLeaseClaims({...base,repository:"Trigenys/trigenys-seo-monitor",workflow_ref:seo,event_name:"schedule"},ref));
  assert.throws(
    ()=>authorizeDatabaseLeaseClaims({...base,repository:"Trigenys/trigenys-seo-monitor",workflow_ref:seo,event_name:"push"},ref),
    error=>error.code==="DATABASE_LEASE_EVENT_FORBIDDEN"
  );
});

test("only exact repository requests allowed and arbitrary profile selectors rejected",()=>{
  assert.throws(()=>issueDatabaseLease(seoEnv,{repository:"Trigenys/other"},seoRequest),e=>e.code==="DATABASE_LEASE_REPOSITORY_FORBIDDEN");
  assert.throws(()=>issueDatabaseLease(seoEnv,seoClaims,{repository:"Trigenys/other"}),e=>e.code==="DATABASE_LEASE_REPOSITORY_MISMATCH");
  assert.throws(()=>issueDatabaseLease(seoEnv,seoClaims,{...seoRequest,profile:"product-identity-production"}),e=>e.code==="DATABASE_LEASE_FIELDS_FORBIDDEN");
  assert.throws(()=>issueDatabaseLease(editorialEnv,editorialClaims,{...editorialRequest,database:"seo_monitor"}),e=>e.code==="DATABASE_LEASE_FIELDS_FORBIDDEN");
  assert.throws(()=>issueDatabaseLease(editorialEnv,seoClaims,editorialRequest),e=>e.code==="DATABASE_LEASE_REPOSITORY_MISMATCH");
});

test("missing or incorrect private Neon profiles fail closed without leaking credentials",()=>{
  assert.throws(()=>issueDatabaseLease({},seoClaims,seoRequest),e=>e.code==="DATABASE_LEASE_NOT_CONFIGURED"&&!e.message.includes("test-not-a-real-password"));
  assert.throws(()=>issueDatabaseLease({},editorialClaims,editorialRequest),e=>e.code==="DATABASE_LEASE_NOT_CONFIGURED"&&!e.message.includes("test-not-a-real-password"));

  for(const badUrl of [
    "postgresql://seo_monitor_owner:demo@server.example.org:5432/seo_monitor",
    "postgresql://neondb_owner:demo@ep-demo.neon.tech:5432/seo_monitor",
    "postgresql://seo_monitor_owner:demo@ep-demo.neon.tech:5432/product_identity",
    "https://seo_monitor_owner:demo@ep-demo.neon.tech/seo_monitor",
    "postgresql://seo_monitor_owner@ep-demo.neon.tech:5432/seo_monitor"
  ]){
    assert.throws(()=>issueDatabaseLease({APPFACTORY_DATABASE_TRIGENYS_SEO_MONITOR_URL:badUrl},seoClaims,seoRequest),e=>e.code==="DATABASE_LEASE_INVALID_PROFILE"&&!e.message.includes("demo"));
  }

  for(const badUrl of [
    "postgresql://editorial_os_staging:demo@server.example.org:5432/editorial_os_staging",
    "postgresql://other_role:demo@ep-demo.neon.tech:5432/editorial_os_staging",
    "postgresql://editorial_os_staging:demo@ep-demo.neon.tech:5432/seo_monitor",
    "https://editorial_os_staging:demo@ep-demo.neon.tech/editorial_os_staging"
  ]){
    assert.throws(()=>issueDatabaseLease({HYPERDRIVE_DATABASE_URL__TRIGENYS_EDITORIAL_OS_STAGING:badUrl},editorialClaims,editorialRequest),e=>e.code==="DATABASE_LEASE_INVALID_PROFILE"&&!e.message.includes("demo"));
  }
});

test("valid leases return only intended db and strip dangerous pg SSL overrides",()=>{
  const seoLease=issueDatabaseLease(seoEnv,seoClaims,seoRequest);
  assert.equal(seoLease.status,"READY");
  assert.equal(seoLease.repository,seoClaims.repository);
  assert.equal(seoLease.database,"seo_monitor");
  assert.equal(seoLease.databaseUrl.includes("sslmode="),false);
  assert.equal(seoLease.databaseUrl.startsWith("postgresql://seo_monitor_owner:"),true);

  const editorialLease=issueDatabaseLease(editorialEnv,editorialClaims,editorialRequest);
  assert.equal(editorialLease.status,"READY");
  assert.equal(editorialLease.repository,editorialClaims.repository);
  assert.equal(editorialLease.database,"editorial_os_staging");
  assert.equal(editorialLease.databaseUrl.includes("sslmode="),false);
  assert.equal(editorialLease.databaseUrl.startsWith("postgresql://editorial_os_staging:"),true);
});

test("router uses OIDC, noncacheable response and sanitized errors",()=>{
  assert.match(router,/url\.pathname === "\/infrastructure\/database-lease"/);
  assert.match(router,/await authenticateDatabaseLease\(request, env\)/);
  assert.match(router,/issueDatabaseLease\(env, claims, body\)/);
  assert.match(router,/"cache-control": "no-store, private"/);
  assert.match(types,/APPFACTORY_DATABASE_TRIGENYS_SEO_MONITOR_URL\?: string/);
  assert.match(types,/HYPERDRIVE_DATABASE_URL__TRIGENYS_EDITORIAL_OS_STAGING\?: string/);
  assert.doesNotMatch(router,/console\.log\(.*databaseUrl/);
  assert.doesNotMatch(leaseSource,/console\.(?:log|warn|error)/);
});

test("SEO broker restricts the repository and uses a bounded permission fallback",async()=>{
  const source=fs.readFileSync("src/seo-github-broker.ts","utf8")
    .replace(/import \{ WorkerEntrypoint \} from "cloudflare:workers";/,'class WorkerEntrypoint { constructor(env){this.env=env;} }')
    .replace(/import \{ createGitHubAppJwt \} from "\.\/github";/,'const createGitHubAppJwt=async()=>"fixture-jwt";');
  const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  const {SeoGitHubBroker}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
  const previous=globalThis.fetch;
  const calls=[];
  try{
    globalThis.fetch=async(url,init)=>{
      calls.push({url,body:JSON.parse(init.body)});
      return calls.length===1 ? Response.json({message:"Permissions unavailable"},{status:422}) : Response.json({token:"fixture-token"},{status:201});
    };
    const broker=new SeoGitHubBroker({GITHUB_INSTALLATION_ID:"fixture-installation"});
    assert.equal(await broker.seoInstallationToken(),"fixture-token");
    assert.equal(calls.length,2);
    for(const call of calls)assert.deepEqual(call.body.repositories,["trigenys-seo-monitor"]);
    assert.deepEqual(calls.map(c=>c.body.permissions),[{actions:"write",contents:"read"},{actions:"read",contents:"write"}]);
  }finally{globalThis.fetch=previous;}
});

test("SEO repository dispatch lease is pinned to its original collector workflow",()=>{
  const ref="refs/heads/main";
  const claims={iss:"fixture",aud:"appfactory-api",exp:9999999999,repository:"Trigenys/trigenys-seo-monitor",ref,workflow_ref:"Trigenys/trigenys-seo-monitor/.github/workflows/seo-monitor.yml@"+ref,event_name:"repository_dispatch"};
  assert.doesNotThrow(()=>authorizeDatabaseLeaseClaims(claims,ref));
  assert.throws(()=>authorizeDatabaseLeaseClaims({...claims,workflow_ref:"Trigenys/trigenys-seo-monitor/.github/workflows/other.yml@"+ref},ref));
});

test("Trigenys Studio leases only its own database to its canonical infrastructure workflow",()=>{
  const ref="refs/heads/main";
  const infra="Trigenys/trigenys-studio/.github/workflows/appfactory-infrastructure.yml@"+ref;
  const base={iss:"fixture",aud:"appfactory-api",exp:9999999999,repository:"Trigenys/trigenys-studio",ref};
  for(const event_name of ["push","workflow_dispatch"]){
    assert.doesNotThrow(()=>authorizeDatabaseLeaseClaims({...base,workflow_ref:infra,event_name},ref));
  }
  assert.throws(()=>authorizeDatabaseLeaseClaims({...base,workflow_ref:infra,event_name:"schedule"},ref),e=>e.code==="DATABASE_LEASE_EVENT_FORBIDDEN");
  for(const workflow_ref of [
    "Trigenys/trigenys-studio/.github/workflows/ci.yml@"+ref,
    infra.replace("@refs/heads/main","@refs/heads/dev"),
    "Trigenys/trigenys-editorial-os/.github/workflows/appfactory-infrastructure.yml@"+ref
  ]){
    assert.throws(()=>authorizeDatabaseLeaseClaims({...base,workflow_ref,event_name:"push"},ref),e=>e.code==="DATABASE_LEASE_CALLER_FORBIDDEN");
  }

  const studioClaims={repository:"Trigenys/trigenys-studio"};
  const studioRequest={repository:studioClaims.repository};
  const studioEnv={HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_PRODUCTION:"postgresql://trigenys_studio_owner:test-not-a-real-password@ep-demo.c-6.eu-central-1.aws.neon.tech:5432/trigenys_studio?sslmode=require"};
  const lease=issueDatabaseLease(studioEnv,studioClaims,studioRequest);
  assert.equal(lease.status,"READY");
  assert.equal(lease.database,"trigenys_studio");
  assert.equal(lease.databaseUrl.includes("sslmode="),false);
  assert.equal(lease.databaseUrl.startsWith("postgresql://trigenys_studio_owner:"),true);
  assert.throws(()=>issueDatabaseLease(studioEnv,studioClaims,{...studioRequest,database:"seo_monitor"}),e=>e.code==="DATABASE_LEASE_FIELDS_FORBIDDEN");
  assert.throws(()=>issueDatabaseLease(studioEnv,editorialClaims,studioRequest),e=>e.code==="DATABASE_LEASE_REPOSITORY_MISMATCH");
  assert.throws(()=>issueDatabaseLease({},studioClaims,studioRequest),e=>e.code==="DATABASE_LEASE_NOT_CONFIGURED");
  assert.match(types,/HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_PRODUCTION\?: string/);
});

test("Studio staging lease is distinct, explicit, and never falls back to production",()=>{
  const ref="refs/heads/main", repository="Trigenys/trigenys-studio";
  const staging={repository,ref,workflow_ref:repository+"/.github/workflows/appfactory-infrastructure-staging.yml@"+ref,event_name:"workflow_dispatch"};
  const production={...staging,workflow_ref:repository+"/.github/workflows/appfactory-infrastructure.yml@"+ref};
  const host="ep-fixture-stage.eu-central-1.aws.neon.tech";
  const config={STUDIO_STAGING_NEON_PROJECT_ID:"fixture-staging-project",STUDIO_STAGING_NEON_BRANCH_ID:"br-fixture-stage",STUDIO_STAGING_NEON_HOST:host,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING:"postgresql://trigenys_studio_staging_owner:fixture@"+host+"/trigenys_studio_staging",HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_PRODUCTION:"postgresql://trigenys_studio_owner:fixture@ep-fixture-prod.eu-central-1.aws.neon.tech/trigenys_studio"};
  assert.doesNotThrow(()=>authorizeDatabaseLeaseClaims(staging,ref));
  assert.throws(()=>authorizeDatabaseLeaseClaims({...staging,event_name:"push"},ref));
  assert.equal(issueDatabaseLease(config,staging,{repository,environment:"staging"}).database,"trigenys_studio_staging");
  for(const body of [{repository},{repository,environment:"production"}])
    assert.throws(()=>issueDatabaseLease(config,staging,body),e=>e.code==="DATABASE_LEASE_ENVIRONMENT_FORBIDDEN");
  assert.throws(()=>issueDatabaseLease(config,production,{repository,environment:"staging"}),e=>e.code==="DATABASE_LEASE_FIELDS_FORBIDDEN");
  assert.equal(issueDatabaseLease(config,production,{repository}).database,"trigenys_studio");
  assert.throws(()=>issueDatabaseLease({...config,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING:undefined},staging,{repository,environment:"staging"}),e=>e.code==="DATABASE_LEASE_NOT_CONFIGURED");
  assert.throws(()=>issueDatabaseLease({...config,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING:config.HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_PRODUCTION},staging,{repository,environment:"staging"}),e=>e.code==="DATABASE_LEASE_INVALID_PROFILE");
  for(const projectId of [undefined,"little-frog-93793324"])assert.throws(()=>issueDatabaseLease({...config,STUDIO_STAGING_NEON_PROJECT_ID:projectId},staging,{repository,environment:"staging"}),e=>e.code==="DATABASE_LEASE_NOT_CONFIGURED");
  assert.throws(()=>issueDatabaseLease({...config,STUDIO_STAGING_NEON_BRANCH_ID:"br-twilight-star-b2orr8hw"},staging,{repository,environment:"staging"}),e=>e.code==="DATABASE_LEASE_NOT_CONFIGURED");
});

test("roadmap refresh binds signed workflow, source, main ref, event and commit",async()=>{
  const sources={schoolos:{repository:"EagleFox31/CamerSchool",branch:"main"},"virtual-learn":{repository:"Trigenys/Virtual-Learn",branch:"main"}};
  const ref="refs/heads/main";
  const base={repository:sources.schoolos.repository,ref,workflow_ref:sources.schoolos.repository+"/.github/workflows/roadmap-refresh.yml@"+ref,event_name:"push",sha:"a".repeat(40)};
  for(const event_name of ["push","workflow_dispatch"])
    assert.deepEqual(authorizeRoadmapRefreshClaims({...base,event_name},ref,sources),{projectId:"schoolos",commit:base.sha});
  const vl={...base,repository:sources["virtual-learn"].repository,workflow_ref:sources["virtual-learn"].repository+"/.github/workflows/roadmap-refresh.yml@"+ref};
  assert.equal(authorizeRoadmapRefreshClaims(vl,ref,sources).projectId,"virtual-learn");
  for(const bad of [{repository:"Trigenys/other"},{repository:vl.repository},{ref:"refs/heads/dev"},{workflow_ref:base.workflow_ref.replace("main","dev")},{event_name:"pull_request"},{event_name:"pull_request_target"},{event_name:"schedule"},{sha:"bad"},{sha:undefined}]){
    assert.throws(()=>authorizeRoadmapRefreshClaims({...base,...bad},ref,sources),e=>e.code==="ROADMAP_REFRESH_CALLER_FORBIDDEN");
  }
  assert.throws(()=>authorizeRoadmapRefreshClaims(base,"refs/heads/dev",sources));
  await assert.rejects(authenticateRoadmapRefresh("",{ENVIRONMENT:"development"},sources),e=>e.code==="AUTH_REQUIRED");
  await assert.rejects(authenticateRoadmapRefresh("x".repeat(16385),{},sources),e=>e.code==="ROADMAP_REFRESH_AUTH_INVALID");
});

test("reviewed staging migration keeps the legacy push denial and cannot select production",()=>{
  const repository="Trigenys/trigenys-studio",ref="refs/heads/main";
  const claims={repository,ref,workflow_ref:repository+"/.github/workflows/appfactory-infrastructure-staging.yml@"+ref,event_name:"push",sha:"a".repeat(40)};
  const host="ep-stage.eu-central-1.aws.neon.tech";
  const env={STUDIO_STAGING_NEON_PROJECT_ID:"stage",STUDIO_STAGING_NEON_BRANCH_ID:"br-stage",STUDIO_STAGING_NEON_HOST:host,HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING:"postgresql://trigenys_studio_staging_owner:fixture@"+host+"/trigenys_studio_staging"};
  const body={repository,environment:"staging"};
  assert.doesNotThrow(()=>authorizeStudioStagingMigrationClaims(claims,ref));
  assert.throws(()=>authorizeDatabaseLeaseClaims(claims,ref));
  assert.throws(()=>issueDatabaseLease(env,claims,body),{code:"DATABASE_LEASE_ENVIRONMENT_FORBIDDEN"});
  assert.equal(issueDatabaseLease(env,claims,body,"reviewed-staging-migration").database,"trigenys_studio_staging");
  for(const patch of [{ref:"refs/heads/dev"},{event_name:"workflow_dispatch"},{sha:undefined},{repository:"Trigenys/other"},{workflow_ref:repository+"/.github/workflows/appfactory-infrastructure.yml@"+ref}]){
    assert.throws(()=>authorizeStudioStagingMigrationClaims({...claims,...patch},ref),{code:"STUDIO_STAGING_MIGRATION_FORBIDDEN"});
    assert.throws(()=>issueDatabaseLease(env,{...claims,...patch},body,"reviewed-staging-migration"),{code:"DATABASE_LEASE_ENVIRONMENT_FORBIDDEN"});
  }
  assert.throws(()=>issueDatabaseLease(env,claims,{...body,environment:"production"},"reviewed-staging-migration"),{code:"DATABASE_LEASE_ENVIRONMENT_FORBIDDEN"});
  const intent={schemaVersion:1,contract:"studio-staging-migration:v1",repository,environment:"staging",database:"trigenys_studio_staging",recipe:"drizzle-migrate"};
  assert.doesNotThrow(()=>validateStudioStagingMigrationIntent(intent));
  for(const bad of [{...intent,database:"trigenys_studio"},{...intent,extra:true},null])assert.throws(()=>validateStudioStagingMigrationIntent(bad),{code:"STUDIO_STAGING_MIGRATION_INTENT_INVALID"});
  const route=router.slice(router.indexOf('url.pathname === "/infrastructure/database-lease/studio-staging/migrate"'),router.indexOf('url.pathname === "/infrastructure/database-lease")'));
  assert.match(route,/getRepositoryHeadSha\(token,repository\)!==claims.sha/);
  assert.ok(route.indexOf("validateStudioStagingMigrationIntent(intent)")<route.indexOf("issueDatabaseLease(env,claims,body"));
  assert.match(auth,/GITHUB_OIDC_AUDIENCE:"appfactory-studio-staging-migration"/);
});


test("Studio read-only qualification is scoped to its exact signed main workflow and cannot use legacy mutation identity",async()=>{
  const repository="Trigenys/trigenys-studio",ref="refs/heads/main";
  const claims={repository,ref,workflow_ref:repository+"/.github/workflows/studio-build-qualification.yml@"+ref,event_name:"push",sha:"a".repeat(40)};
  assert.doesNotThrow(()=>authorizeStudioBuildQualificationClaims(claims,ref));
  assert.doesNotThrow(()=>authorizeStudioBuildQualificationClaims({...claims,event_name:"workflow_dispatch"},ref));
  for(const patch of [{repository:"Trigenys/other"},{ref:"refs/heads/dev"},{workflow_ref:repository+"/.github/workflows/staging-build-evidence.yml@"+ref},{event_name:"pull_request"},{event_name:"pull_request_target"},{sha:undefined},{sha:"HEAD"}])
    assert.throws(()=>authorizeStudioBuildQualificationClaims({...claims,...patch},ref),{code:"STUDIO_BUILD_QUALIFICATION_FORBIDDEN"});
  assert.throws(()=>authorizeStudioStagingMigrationClaims(claims,ref));
  assert.throws(()=>authorizeDatabaseLeaseClaims(claims,ref));
  await assert.rejects(authenticateStudioBuildQualification(new Request("https://fixture.invalid"),{ENVIRONMENT:"development"}),{code:"AUTH_REQUIRED"});
  const route=router.slice(router.indexOf('url.pathname === "/qualification/studio-staging/build"'),router.indexOf('url.pathname === "/infrastructure/database-lease/studio-staging/migrate"'));
  assert.ok(route.indexOf("await authenticateStudioBuildQualification")<route.indexOf("await qualifyStudioStagingBuildFromGitHub"));
  assert.match(route,/!await hasEmptyRequestBody\(request\)/);
  assert.match(route,/qualifyStudioStagingBuildFromGitHub\(claims.sha!,env\)/);
  assert.match(route,/url.pathname === "\/qualification\/studio-staging\/readiness"/);
  assert.match(route,/prepareStudioStagingReadiness\(claims.sha!,env\)/);
  assert.match(route,/prepareStudioStagingReleaseEvidence\(claims.sha!,env\)/);
  assert.ok(route.indexOf("await authenticateStudioBuildQualification")<route.indexOf("await prepareStudioStagingReleaseEvidence"));
  assert.ok(route.indexOf("await hasEmptyRequestBody")<route.indexOf("await prepareStudioStagingReleaseEvidence"));
  assert.ok(route.indexOf("await authenticateStudioBuildQualification")<route.indexOf("await prepareStudioStagingReadiness"));
  assert.ok(route.indexOf("await hasEmptyRequestBody")<route.indexOf("await prepareStudioStagingReadiness"));
  assert.match(route,/no-store, private/);
  assert.doesNotMatch(route,/getInstallationToken|issueDatabaseLease|provisionBrownfieldWorker|putSecret/);
  assert.match(auth,/GITHUB_OIDC_AUDIENCE:"appfactory-studio-build-qualification"/);
});


test("payload-free qualification accepts empty streams, rejects actual payloads and invalid lengths",async()=>{
  const source=fs.readFileSync("src/empty-request-body.ts","utf8");
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  const {hasEmptyRequestBody}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
  const request=(body,headers={})=>new Request("https://fixture.invalid",{method:"POST",body,headers,...(body instanceof ReadableStream?{duplex:"half"}:{})});
  assert.equal(await hasEmptyRequestBody(request(null)),true);
  assert.equal(await hasEmptyRequestBody(request("")),true);
  assert.equal(await hasEmptyRequestBody(request(new ReadableStream({start(c){c.close()}}),{"content-length":"0"})),true);
  assert.equal(await hasEmptyRequestBody(request(new ReadableStream({start(c){c.enqueue(new Uint8Array());c.close()}}))),true);
  for(const body of [" ","{}","null","0"])assert.equal(await hasEmptyRequestBody(request(body)),false);
  assert.equal(await hasEmptyRequestBody(request(null,{"content-length":"1"})),false);
  assert.equal(await hasEmptyRequestBody(request("x",{"content-length":"0"})),false);
  let cancelled=false;
  const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array([1]));},cancel(){cancelled=true}});
  assert.equal(await hasEmptyRequestBody(request(stream)),false);
  assert.equal(cancelled,true);
});

test("first-version release requires distinct fixed AppFactory workflow, signed main and first run attempt",async()=>{
  const claims={repository:"Trigenys/appfactory",ref:"refs/heads/main",workflow_ref:"Trigenys/appfactory/.github/workflows/studio-v3-first-version.yml@refs/heads/main",event_name:"push",sha:"a".repeat(40),run_id:"123",run_attempt:"1"};
  authorizeStudioFirstVersionClaims(claims,"refs/heads/main");
  authorizeStudioFirstVersionClaims({...claims,event_name:"workflow_dispatch"},"refs/heads/main");
  for(const patch of [{repository:"Trigenys/trigenys-studio"},{workflow_ref:"Trigenys/appfactory/.github/workflows/provision-project.yml@refs/heads/main"},{event_name:"pull_request"},{run_attempt:"2"},{sha:"main"},{run_id:""}])
    assert.throws(()=>authorizeStudioFirstVersionClaims({...claims,...patch},"refs/heads/main"),{code:"STUDIO_FIRST_VERSION_CALLER_FORBIDDEN"});
  await assert.rejects(authenticateStudioFirstVersion(new Request("https://example.invalid"),{ENVIRONMENT:"development"}),{code:"AUTH_REQUIRED"});
});
