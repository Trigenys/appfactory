import test from "node:test";
import assert from "node:assert/strict";
import {reconcile,summarize} from "../scripts/finops/ledger.mjs";
const fixture=(record,amount,extra={})=>({version:1,source:"billing",record,provider:"fixture",resource:"node",workload:"job",currency:"XAF",kind:"actual",amount,start:"2026-12-01",end:"2027-01-01",observed:"2026-12-20T00:00:00.000Z",provenance:"fixture",verification:"verified",...extra});
const a=fixture("a","100");
const b=fixture("b","80",{supersedes:"a",observed:"2026-12-21T00:00:00.000Z"});
const c=fixture("c","75",{supersedes:"b",observed:"2026-12-22T00:00:00.000Z"});
test("corrections are order independent, deduplicated, and preserve audit history",()=>{
  const out=reconcile([c,a,b,c]);
  assert.deepEqual(out,reconcile([a,b,c]));
  assert.deepEqual(out.active.map(r=>r.record),["c"]);
  assert.deepEqual(out.history.map(r=>[r.record,r.replacedBy]),[["a","b"],["b","c"]]);
  assert.equal(summarize(out.active)[0].known,"75");
  assert.equal(out.execution_authorized,false);
});
test("reject invalid, ambiguous, or untrusted corrections",()=>{
  for(const entries of [[b],[a,{...b,supersedes:"b"}],[a,b,{...c,supersedes:"a"}],[a,{...b,currency:"USD"}],[a,{...b,source:"other"}],[a,{...b,observed:a.observed}],[a,{...b,verification:"unverified"}],[a,b,{...b,amount:"81"}],[a,{...b,kind:"allocated"}],[a,{...b,start:"2026-12-02"}]]){
    assert.throws(()=>reconcile(entries));
  }
});
test("distinct sources do not collide and unknown allocations remain unknown",()=>{
  const out=reconcile([a,{...a,source:"other",kind:"allocated",amount:null}]);
  assert.equal(out.active.length,2);
  assert.equal(summarize(out.active).find(r=>r.kind==="allocated").unknown,1);
});
