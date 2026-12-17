import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const data=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const registrySource=fs.readFileSync("src/interservice-contracts.ts","utf8");
const registry=data(compile(registrySource));
const {authorizeInterserviceAccessClaims}=await import(data(compile(fs.readFileSync("src/auth.ts","utf8")).replace(/from "\.\/interservice-contracts"/,'from "'+registry+'"')));
const router=fs.readFileSync("src/index.ts","utf8");

const ref="refs/heads/main";
const repo="Trigenys/trigenys-studio";
const wf=repo+"/.github/workflows/appfactory-interservice-access.yml@"+ref;
const good={repository:repo,workflow_ref:wf,ref,event_name:"workflow_dispatch"};

test("only the exact Studio Access workflow on main may call the route",()=>{
  assert.doesNotThrow(()=>authorizeInterserviceAccessClaims(good,ref));
  const refused=[
    {...good,repository:"Trigenys/appfactory"},
    {...good,workflow_ref:repo+"/.github/workflows/studio-build-qualification.yml@"+ref},
    {...good,workflow_ref:"EagleFox31/atelier2026/.github/workflows/appfactory-interservice-secrets.yml@"+ref},
    {...good,ref:"refs/heads/feature"},
    {...good,ref:"refs/tags/v1"},
    {...good,event_name:"push"},
    {...good,event_name:"pull_request"},
  ];
  for(const claims of refused)
    assert.throws(()=>authorizeInterserviceAccessClaims(claims,claims.ref),e=>e.status===403&&e.code==="INTERSERVICE_ACCESS_CALLER_FORBIDDEN");
  assert.throws(()=>authorizeInterserviceAccessClaims(good,"refs/heads/feature"),e=>e.status===403);
});

test("the radar contract stays planned: route is inert until a separate approval",()=>{
  assert.match(registrySource,/"studio-editorial-radar:staging-v1":\s*\{\s*state: "planned"/);
});

test("route is flag-gated, bounded and never logs or echoes provider data",()=>{
  const block=router.slice(router.indexOf('"/infrastructure/interservice-access/prepare"'));
  const body=block.slice(0,block.indexOf("/infrastructure/r2/studio-staging/prepare"));
  assert.ok(body.indexOf("authenticateInterserviceAccess")<body.indexOf("ACCESS_PREPARATION_DISABLED"));
  assert.ok(body.indexOf("ACCESS_PREPARATION_DISABLED")<body.indexOf("prepareInterserviceAccess("));
  for(const needle of ["JSON_REQUIRED","PAYLOAD_TOO_LARGE","INVALID_JSON","no-store, private"]) assert.match(body,new RegExp(needle));
  assert.doesNotMatch(body,/console\./);
  assert.doesNotMatch(body,/client_?secret/i);
});

test("an absent consumer Worker fails before any claim or provider call",async()=>{
  const enabled=registry.length&&data(compile(registrySource.replace('state: "planned"','state: "enabled"')));
  const trap=data("const t=()=>{throw Error('unexpected')};export const prepareAccessCredential=t;export const coordinateAccessPreparation=t;export const accessTokenProvider=t;export const storeAccessPair=t;export const listSecretNames=t;");
  const js=compile(fs.readFileSync("src/access-preparation-broker.ts","utf8")).replace(/from "\.\/([^"]+)"/g,(_,p)=>'from "'+(p==="interservice-contracts"?enabled:trap)+'"');
  const {prepareInterserviceAccess}=await import(data(js));
  const env={COMMAND_CENTER_DB:{},CLOUDFLARE_ACCOUNT_ID:"28007ba3301ed34cfeb04c2a19b68e9f",CLOUDFLARE_ACCESS_SERVICE_TOKEN:"fixture",CLOUDFLARE_API_TOKEN:"fixture"};
  const claims={repository:repo,workflow_ref:wf,ref,event_name:"workflow_dispatch"};
  await assert.rejects(
    prepareInterserviceAccess(env,claims,ref,{contract:"studio-editorial-radar:staging-v1"},{fetch:()=>{throw Error("unexpected")},listSecretNames:async()=>{throw new Error("absent")}}),
    e=>e.code==="ACCESS_CONSUMER_NOT_READY");
  for(const extra of [{worker:"x"},{policy:"x"},{secret:"x"},{targetWorker:"x"}])
    await assert.rejects(prepareInterserviceAccess(env,claims,ref,{contract:"studio-editorial-radar:staging-v1",...extra},{fetch,listSecretNames:async()=>new Set()}),e=>e.code==="ACCESS_CONTRACT_FORBIDDEN");
});

test("Access credential: dedicated override wins, Resource Provisioner is the fallback, none is refused",async()=>{
  const enabled=data(compile(registrySource.replace('state: "planned"','state: "enabled"')));
  const trap=data("const t=()=>{throw Error('unexpected')};export const prepareAccessCredential=t;export const coordinateAccessPreparation=t;export const storeAccessPair=t;export const listSecretNames=t;export const accessTokenProvider=o=>{globalThis.__seen=o.apiToken;throw Error('stop')};");
  const js=compile(fs.readFileSync("src/access-preparation-broker.ts","utf8")).replace(/from "\.\/([^"]+)"/g,(_,p)=>'from "'+(p==="interservice-contracts"?enabled:trap)+'"');
  const {prepareInterserviceAccess}=await import(data(js));
  const base={COMMAND_CENTER_DB:{},CLOUDFLARE_ACCOUNT_ID:"28007ba3301ed34cfeb04c2a19b68e9f"};
  const claims={repository:repo,workflow_ref:wf,ref,event_name:"workflow_dispatch"};
  const deps={fetch,listSecretNames:async()=>new Set()};
  const body={contract:"studio-editorial-radar:staging-v1"};
  await assert.rejects(prepareInterserviceAccess(base,claims,ref,body,deps),e=>e.code==="ACCESS_BROKER_NOT_CONFIGURED");
  await assert.rejects(prepareInterserviceAccess({...base,CLOUDFLARE_PAGES_D1_TOKEN:"resource"},claims,ref,body,deps),/stop/);
  assert.equal(globalThis.__seen,"resource");
  await assert.rejects(prepareInterserviceAccess({...base,CLOUDFLARE_PAGES_D1_TOKEN:"resource",CLOUDFLARE_ACCESS_SERVICE_TOKEN:"dedicated"},claims,ref,body,deps),/stop/);
  assert.equal(globalThis.__seen,"dedicated");
});
