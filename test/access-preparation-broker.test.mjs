import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const data=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const registry=data(compile(fs.readFileSync("src/interservice-contracts.ts","utf8")));
const denied=data("export const prepareAccessCredential=()=>{throw Error('unexpected prepare')};export const coordinateAccessPreparation=()=>{throw Error('unexpected coordination')};export const accessTokenProvider=()=>{throw Error('unexpected provider')};export const storeAccessPair=()=>{throw Error('unexpected storage')};export const listSecretNames=()=>{throw Error('unexpected secret listing')};");
const source=fs.readFileSync("src/access-preparation-broker.ts","utf8");
const js=compile(source).replace(/from "\.\/([^"]+)"/g,(_,p)=>'from "'+(p==="interservice-contracts"?registry:denied)+'"');
const {prepareInterserviceAccess}=await import(data(js));
const ref="refs/heads/main";
const claims={repository:"Trigenys/trigenys-studio",workflow_ref:"Trigenys/trigenys-studio/.github/workflows/appfactory-interservice-secrets.yml@"+ref,ref,event_name:"workflow_dispatch"};
test("planned radar and shared-key contracts cannot invoke Access broker",async()=>{
  for(const contract of ["studio-editorial-radar:staging-v1","atelier-notify:staging-v1","__proto__","constructor","unknown"]){
    await assert.rejects(prepareInterserviceAccess({},claims,ref,{contract}),e=>e.code==="ACCESS_CONTRACT_FORBIDDEN");
  }
});
test("arbitrary coordinates and credentials cannot be supplied by caller",async()=>{
  for(const body of [null,[],{}, {contract:"studio-editorial-radar:staging-v1",worker:"production"}, {contract:"studio-editorial-radar:staging-v1",token:"fixture"}]){
    await assert.rejects(prepareInterserviceAccess({},claims,ref,body),e=>e.code==="ACCESS_CONTRACT_FORBIDDEN");
  }
});
