import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
const compile=p=>ts.transpileModule(fs.readFileSync(p,"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const uri=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const contracts=uri(compile("src/interservice-contracts.ts"));
const {authorizeOpenPageCloudflareClaims}=await import(uri(compile("src/auth.ts").replace('"./interservice-contracts"','"'+contracts+'"')));
const repository="Trigenys/appfactory-openpage-engine";
const claim={repository,ref:"refs/heads/master",workflow_ref:repository+"/.github/workflows/appfactory-infrastructure.yml@refs/heads/master",event_name:"workflow_dispatch"};
test("OpenPage legacy master authorization is exact and rejects foreign callers",()=>{
  assert.doesNotThrow(()=>authorizeOpenPageCloudflareClaims(claim));
  assert.doesNotThrow(()=>authorizeOpenPageCloudflareClaims({...claim,event_name:"push"}));
  for(const override of [{repository:"Trigenys/other"},{ref:"refs/heads/main"},{workflow_ref:repository+"/.github/workflows/other.yml@refs/heads/master"},{event_name:"pull_request"},{event_name:undefined}]){
    assert.throws(()=>authorizeOpenPageCloudflareClaims({...claim,...override}),{code:"OPENPAGE_MIGRATION_CALLER_FORBIDDEN"});
  }
});
test("migration route is fixed, empty-body, server-side-only and never cuts over",()=>{
  const source=fs.readFileSync("src/index.ts","utf8");
  const section=source.slice(source.indexOf('url.pathname === "/infrastructure/openpage-cloudflare"'),source.indexOf('if (request.method === "POST" && url.pathname === "/engines/landing/propose")'));
  assert.match(section,/authenticateOpenPageCloudflare/);
  assert.match(section,/hasEmptyRequestBody/);
  assert.match(section,/repository:"Trigenys\/appfactory-openpage-engine"/);
  assert.match(section,/workerName:"appfactory-openpage-engine-api"/);
  assert.match(section,/if \(!names.has\("APPFACTORY_ENGINE_TOKEN"\)\) await putSecret/);
  assert.match(section,/cutover:false/);
  assert.doesNotMatch(section,/request\.json\(|OPENPAGE_GENERATOR_URL\s*=/);
});
