import test from "node:test";
import assert from "node:assert/strict";
import {compileEnvelope} from "../scripts/finops/envelope.mjs";
const observed="2026-12-26T00:00:00.000Z",now=Date.parse(observed);
const s={scope:"trigenys-fixture",provenance:"reconciliation-fixture",currency:"XAF",start:"2026-12-01",end:"2027-01-01",
  observed,maxAgeMs:1000,reconciled:true,limit:"100000",paid:"78715",unpaidCommitments:"1000",pendingReservations:"285"};
const r={version:1,source:"test",record:"1",provider:"fixture",resource:"node-a",workload:"job-a",currency:"XAF",kind:"marginal-estimate",
  amount:"12000",start:s.start,end:s.end,observed,provenance:"fixture",verification:"verified"};
test("one remaining cap, integer costs, explicit node and evidence expiry",()=>{
  const b={...r,record:"2",workload:"job-b",amount:"12000"};
  const out=compileEnvelope(s,[r,b],now,0);
  const [id]=Object.keys(out.budget_caps);
  assert.equal(out.budget_caps[id].cap_minor,20000);
  assert.equal(out.costs["job-a"].cost_minor,12000);
  assert.equal(out.costs["job-b"].budget_id,id); // joint ledger will enforce aggregate scarcity
  assert.equal(out.costs["job-a"].node_id,"node-a");
  assert.equal(out.costs["job-a"].expires_ms,now+1001);
  assert.equal(out.execution_authorized,false);
  assert.deepEqual(out,compileEnvelope(s,[b,r,r],now,0));
});
test("fail closed on stale/unverified and wrong currency; zero is never inferred",()=>{
  const out=compileEnvelope(s,[{...r,verification:"unverified"},{...r,record:"2",workload:"job-b",currency:"USD"},
    {...r,record:"3",workload:"job-c",amount:"20001"}],now,0);
  assert.deepEqual(out.costs,{});
  assert.deepEqual(out.rejected,{"job-a":"unverified-evidence","job-b":"currency-mismatch","job-c":"budget-exceeded"});
  assert.throws(()=>compileEnvelope(s,[r],now+1001,0));
  assert.throws(()=>compileEnvelope({...s,paid:"100001"},[],now,0));
});
test("reject precision loss or ambiguous estimates; permit exact configured precision",()=>{
  assert.throws(()=>compileEnvelope(s,[{...r,amount:"0.1"}],now,0));
  assert.throws(()=>compileEnvelope(s,[r,{...r,record:"2",resource:"node-b"}],now,0));
  assert.throws(()=>compileEnvelope(s,[{...r,workload:null}],now,0));
  const out=compileEnvelope(s,[{...r,amount:"0.1"}],now,2);
  assert.equal(out.costs["job-a"].cost_minor,10);
});
test("active correction only; budget identity stable across snapshots",()=>{
  const b={...r,record:"2",supersedes:"1",amount:"1",observed:"2026-12-26T00:00:00.001Z"};
  const out=compileEnvelope(s,[r,b],now+1,0),other=compileEnvelope({...s,limit:"100001"},[r],now+1,0);
  assert.equal(out.costs["job-a"].cost_minor,1);
  assert.equal(out.costs["job-a"].budget_id,other.costs["job-a"].budget_id);
  assert.notEqual(Object.values(out.budget_caps)[0].evidence_id,Object.values(other.budget_caps)[0].evidence_id);
});
