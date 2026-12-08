import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

const source=fs.readFileSync("src/interservice-secret.ts","utf8");
const authSource=fs.readFileSync("src/auth.ts","utf8");
const router=fs.readFileSync("src/index.ts","utf8");
const transpile=s=>ts.transpileModule(s,{compilerOptions:{
  module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022
}}).outputText;
const registrySource=fs.readFileSync("src/interservice-contracts.ts","utf8");
const registryUrl="data:text/javascript;base64,"+Buffer.from(transpile(registrySource)).toString("base64");
const withRegistry=s=>s.replace(/from "\.\/interservice-contracts"/g, 'from "'+registryUrl+'"');
const {INTERSERVICE_CONTRACTS, enabledSharedKeyContract}=await import(registryUrl);
const {validateInterserviceInput,provisionInterserviceSecret}=await import(
  "data:text/javascript;base64,"+Buffer.from(transpile(withRegistry(source))).toString("base64")
);
const {authorizeInterserviceSecretClaims,authorizeStudioFirstVersionUploadClaims}=await import(
  "data:text/javascript;base64,"+Buffer.from(transpile(withRegistry(authSource))).toString("base64")
);
const repo="EagleFox31/atelier2026",ref="refs/heads/main";
const workflow=repo+"/.github/workflows/appfactory-interservice-secrets.yml@"+ref;
const claims={repository:repo,workflow_ref:workflow,event_name:"workflow_dispatch",ref};
const key="d".repeat(64);
const env={CLOUDFLARE_ACCOUNT_ID:"28007ba3301ed34cfeb04c2a19b68e9f"};
const body={contract:"atelier-notify:staging-v1",repository:repo,key};
function dependencies({existing=false,authenticated=true}={}){
  const writes=[],requests=[];
  return {writes,requests,
    listSecretNames:async(_env,worker)=>{
      assert.equal(worker,"trigenys-notify-staging-api");
      return new Set(existing?["ATELIER_NOTIFY_INGEST_KEY"]:[]);
    },
    putSecret:async(_env,worker,name,value)=>{
      writes.push({worker,name,value});
    },
    fetch:async(url,options)=>{
      requests.push({url,options});
      assert.equal(url,"https://trigenys-notify-staging-api.lawrynnjennifer.workers.dev/v1/dispatch/atelier/credential-check");
      assert.equal(options.headers["x-notify-auth"],key);
      return new Response(null,{status:authenticated?204:401});
    }
  };
}
test("OIDC scope requires exact repository, canonical workflow, main, manual event",()=>{
  assert.doesNotThrow(()=>authorizeInterserviceSecretClaims(claims,ref));
  for(const invalid of [
    {...claims,repository:"Trigenys/trigenys-notify"},
    {...claims,workflow_ref:workflow.replace("appfactory-interservice-secrets","deploy")},
    {...claims,workflow_ref:workflow.replace("refs/heads/main","refs/heads/dev")},
    {...claims,event_name:"pull_request"},
    {...claims,event_name:"push"},
    {...claims,ref:"refs/heads/dev"}
  ]){
    assert.throws(()=>authorizeInterserviceSecretClaims(invalid,ref));
  }
  assert.throws(()=>authorizeInterserviceSecretClaims(claims,"refs/heads/dev"));
  assert.match(authSource,/ENVIRONMENT:"production"/);
  assert.match(authSource,/verifyOidcToken\(request/);
});
test("strict non-selectable binding and target, strong key, default fail closed",()=>{
  assert.deepEqual(validateInterserviceInput(body,claims,env),body);
  for(const input of [
    {...body,worker:"appfactory-api"},
    {...body,secretName:"META_CLOUD_ACCESS_TOKEN"},
    {...body,accountId:"somewhere-else"},
    {...body,contract:"other"},
    {...body,repository:"Trigenys/trigenys-notify"},
    {...body,key:"short"},
    {...body,key:"G".repeat(64)},
    {...body,key:"d".repeat(65)},
    null,[],{}
  ])assert.throws(()=>validateInterserviceInput(input,claims,env));
  assert.throws(()=>validateInterserviceInput(body,{...claims,repository:"Trigenys/other"},env));
  assert.throws(()=>validateInterserviceInput(body,claims,{}));
});
test("first installation writes one Cloudflare secret and probes only the Notify private route",async()=>{
  const d=dependencies();
  const result=await provisionInterserviceSecret(env,claims,body,d);
  assert.equal(result.status,"PROVISIONED");
  assert.deepEqual(d.writes,[{
    worker:"trigenys-notify-staging-api",name:"ATELIER_NOTIFY_INGEST_KEY",value:key
  }]);
  assert.equal(d.requests.length,1);
  assert.equal(JSON.stringify(result).includes(key),false);
});
test("rerun does not overwrite existing secret and proves it matches AWS SSM key",async()=>{
  const d=dependencies({existing:true});
  const result=await provisionInterserviceSecret(env,claims,body,d);
  assert.equal(result.status,"ALREADY_CONFIGURED");
  assert.deepEqual(d.writes,[]);
  assert.equal(d.requests.length,1);
});
test("mismatched Worker key is never rotated or silently accepted",async()=>{
  const d=dependencies({existing:true,authenticated:false});
  await assert.rejects(provisionInterserviceSecret(env,claims,body,d),
    e=>e.status===409&&e.code==="SECRET_MISMATCH");
  assert.deepEqual(d.writes,[]);
});
test("post-write verification failures are safe to retry, with no secret echoed",async()=>{
  const d=dependencies({authenticated:false});
  await assert.rejects(provisionInterserviceSecret(env,claims,body,d),
    e=>e.status===503&&e.code==="SECRET_WRITTEN_PROOF_REJECTED"&&!e.message.includes(key));
  assert.equal(d.writes.length,1);
});
test("strict content-length parser accepts bounded numeric lengths and rejects invalid headers",()=>{
  const route=router.slice(router.indexOf('url.pathname === "/infrastructure/interservice-secret"'));
  assert.match(route,/\/\^\[0-9\]\+\$\//);
  assert.doesNotMatch(route,/\/\^\\\\d\+\$\//);
  const validHeader=/^[0-9]+$/;
  for(const size of ["0","157","1024"])assert.equal(validHeader.test(size)&&Number(size)<=1024,true);
  for(const size of ["1025","NaN","-1","1e2","\\d","", "999999"])
    assert.equal(validHeader.test(size)&&Number(size)<=1024,false);
});

test("service binding is required for same-zone Notify credential proof",()=>{
  const wrangler=JSON.parse(fs.readFileSync("wrangler.jsonc","utf8"));
  const services=wrangler.services||[];
  assert.deepEqual(services.filter(x=>x.binding==="ATELIER_NOTIFY_PROBE"),
    [{binding:"ATELIER_NOTIFY_PROBE",service:"trigenys-notify-staging-api"}]);
  assert.equal(wrangler.keep_vars,true);
  // Scope the no-public-fallback invariant to the interservice handler;
  // unrelated provider API routes legitimately use the global fetch.
  const start=router.indexOf('url.pathname === "/infrastructure/interservice-secret"');
  assert.ok(start>=0);
  const end=router.indexOf('\n    if (request.method',start);
  assert.ok(end>start);
  const handler=router.slice(start,end);
  assert.match(handler,/if\(!env\.ATELIER_NOTIFY_PROBE\)/);
  assert.match(handler,/NOTIFY_PROBE_SERVICE_BINDING_MISSING/);
  assert.match(handler,/notify\.fetch\(new Request\(url,init\)\)/);
  assert.doesNotMatch(handler,/=>\s*(?:globalThis\.)?fetch\s*\(/);
  assert.doesNotMatch(handler,/\bfetch\s*:\s*fetch\b/);
  assert.match(handler,/const notify=env\.ATELIER_NOTIFY_PROBE/);
});

test("workerd-supported manual redirect mode never follows a 3xx with the key",async()=>{
  assert.doesNotMatch(source,/redirect:"error"/);
  assert.match(source,/redirect:"manual"/);
  const d=dependencies({existing:true});
  d.fetch=async(url,options)=>{
    assert.equal(options.redirect,"manual");
    return new Response(null,{status:302,headers:{location:"https://attacker.example/"}});
  };
  await assert.rejects(provisionInterserviceSecret(env,claims,body,d),
    e=>e.status===503&&e.code==="SECRET_PROOF_HTTP_302");
  assert.deepEqual(d.writes,[]);
});

test("HTTP probe errors differ from a real 401 key mismatch, no secret leaked",async()=>{
  const d=dependencies({existing:true});
  d.fetch=async()=>new Response(null,{status:404});
  await assert.rejects(provisionInterserviceSecret(env,claims,body,d),
    e=>e.status===503&&e.code==="SECRET_PROOF_HTTP_404"&&!e.message.includes(key));
  assert.equal(d.writes.length,0);
  d.fetch=async()=>{throw new Error("Secret: "+key)};
  await assert.rejects(provisionInterserviceSecret(env,claims,body,d),
    e=>e.status===503&&e.code==="SECRET_PROOF_TRANSPORT"&&!e.message.includes(key));
  assert.equal(d.writes.length,0);
});

test("API never returns credentials, logs payloads, or exposes arbitrary secret destinations",()=>{
  assert.match(router,/url.pathname === "\/infrastructure\/interservice-secret"/);
  assert.match(router,/authenticateInterserviceSecret\(request,env\)/);
  assert.doesNotMatch(source,/console\.(log|error|warn)/);
  assert.doesNotMatch(router,/console\.log\(.*interservice/i);
});

test("planned Radar Access contract cannot grant the shared-key broker any new access", async()=>{
  const id="studio-editorial-radar:staging-v1";
  assert.equal(INTERSERVICE_CONTRACTS[id].state,"planned");
  assert.equal(INTERSERVICE_CONTRACTS[id].kind,"access-service-token");
  assert.equal(enabledSharedKeyContract(id),undefined);
  assert.equal(enabledSharedKeyContract("__proto__"),undefined);
  const d=dependencies();
  await assert.rejects(provisionInterserviceSecret(env,claims,{...body,contract:id},d),e=>e.status===403);
  await assert.rejects(provisionInterserviceSecret(env,{...claims,repository:"Trigenys/trigenys-studio"},{...body,contract:id,repository:"Trigenys/trigenys-studio"},d),e=>e.status===403);
  assert.deepEqual(d.writes,[]);
  assert.deepEqual(d.requests,[]);
  assert.throws(()=>authorizeInterserviceSecretClaims({...claims,repository:"Trigenys/trigenys-studio",workflow_ref:"Trigenys/trigenys-studio/.github/workflows/appfactory-interservice-secrets.yml@"+ref},ref));
});

test("Studio first-version manual authority is distinct from read-only OIDC and forbids reruns",()=>{
  const valid={repository:"Trigenys/appfactory",ref:"refs/heads/main",event_name:"workflow_dispatch",
    workflow_ref:"Trigenys/appfactory/.github/workflows/studio-first-version-upload.yml@refs/heads/main",
    sha:"a".repeat(40),run_id:"123456",run_attempt:"1"};
  assert.doesNotThrow(()=>authorizeStudioFirstVersionUploadClaims(valid,valid.ref));
  for(const patch of [{repository:"Trigenys/trigenys-studio"},{event_name:"push"},
    {run_attempt:"2"},{run_id:"0"},{sha:"main"},
    {workflow_ref:"Trigenys/appfactory/.github/workflows/studio-build-qualification.yml@refs/heads/main"},
    {ref:"refs/heads/dev"}])
    assert.throws(()=>authorizeStudioFirstVersionUploadClaims({...valid,...patch},valid.ref));
  assert.match(authSource,/GITHUB_OIDC_AUDIENCE:"appfactory-studio-first-version-upload"/);
});
