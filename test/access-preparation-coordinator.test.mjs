import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";

const source=fs.readFileSync("src/access-preparation-coordinator.ts","utf8");
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {coordinateAccessPreparation}=await import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
const schema=fs.readFileSync("migrations/interservice/0001_access_preparation.sql","utf8");
const contract="studio-editorial-radar:staging-v1";
const tokenId="11111111-2222-4333-8444-555555555555";
const result={status:"PREPARED",tokenId,clientId:"not-stored-client-id"};

function fixture({migrate=true,failRecovery=false}={}){
  const sqlite=new DatabaseSync(":memory:");
  if(migrate)sqlite.exec(schema);
  const db={
    prepare(sql){
      return {bind(...params){return {
        async run(){
          if(failRecovery&&sql.startsWith("UPDATE")&&params[0]==="recovery_required")throw Error("fixture failure");
          const r=sqlite.prepare(sql).run(...params);
          return {success:true,meta:{changes:Number(r.changes)}};
        },
        async first(){return sqlite.prepare(sql).get(...params)??null}
      }}}
    }
  };
  return {db,sqlite,rows:()=>sqlite.prepare("SELECT * FROM appfactory_interservice_preparation").all()};
}

test("concurrent preparation claims serialize provider side effects and replay completed receipt",async()=>{
  const f=fixture();
  let calls=0,release;
  const gate=new Promise(r=>{release=r});
  const first=coordinateAccessPreparation(f.db,contract,async()=>{calls++;await gate;return result});
  await new Promise(r=>setImmediate(r));
  await assert.rejects(coordinateAccessPreparation(f.db,contract,async()=>{calls++;return result}),e=>e.code==="ACCESS_RECOVERY_REQUIRED");
  release();
  assert.deepEqual(await first,{status:"PREPARED",tokenId});
  assert.deepEqual(await coordinateAccessPreparation(f.db,contract,async()=>{calls++;return result}),{status:"ALREADY_PREPARED",tokenId});
  assert.equal(calls,1);
  assert.equal(f.rows()[0].state,"prepared");
  assert.ok(!JSON.stringify(f.rows()).includes(result.clientId));
  f.sqlite.close();
});

test("provider failure leaves a permanent recovery record and strips error details",async()=>{
  const f=fixture();
  let calls=0;
  await assert.rejects(coordinateAccessPreparation(f.db,contract,async()=>{calls++;throw Error("fixture-secret")}),e=>e.code==="ACCESS_RECOVERY_REQUIRED"&&!e.message.includes("fixture-secret"));
  assert.equal(f.rows()[0].state,"recovery_required");
  await assert.rejects(coordinateAccessPreparation(f.db,contract,async()=>{calls++;return result}),e=>e.code==="ACCESS_RECOVERY_REQUIRED");
  assert.equal(calls,1);
  assert.ok(!JSON.stringify(f.rows()).includes("fixture-secret"));
  f.sqlite.close();
});

test("crash or failed recovery update does not release the running claim",async()=>{
  const f=fixture({failRecovery:true});
  await assert.rejects(coordinateAccessPreparation(f.db,contract,async()=>{throw Error("fixture")}),e=>e.code==="ACCESS_RECOVERY_REQUIRED");
  assert.equal(f.rows()[0].state,"running");
  await assert.rejects(coordinateAccessPreparation(f.db,contract,async()=>assert.fail("must not execute")),e=>e.code==="ACCESS_RECOVERY_REQUIRED");
  f.sqlite.close();
});

test("missing binding or schema fails before provider operation",async()=>{
  const f=fixture({migrate:false});
  for(const db of [undefined,f.db])await assert.rejects(coordinateAccessPreparation(db,contract,async()=>assert.fail("must not execute")),e=>e.code==="ACCESS_COORDINATION_UNAVAILABLE");
  f.sqlite.close();
});

test("invalid provider ID is not stored and a second operation is blocked",async()=>{
  const f=fixture();
  await assert.rejects(coordinateAccessPreparation(f.db,contract,async()=>({...result,tokenId:"fixture-secret"})),e=>e.code==="ACCESS_RECOVERY_REQUIRED");
  assert.equal(f.rows()[0].token_id,null);
  assert.equal(f.rows()[0].state,"recovery_required");
  f.sqlite.close();
});
