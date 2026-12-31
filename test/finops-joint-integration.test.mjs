import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {compileEnvelope,compileAlternatives} from "../scripts/finops/envelope.mjs";
const root=fileURLToPath(new URL("../",import.meta.url));
const observed="2026-12-26T00:00:00.000Z",now=Date.parse(observed);
const s={scope:"fixture",provenance:"fixture",currency:"XAF",start:"2026-12-01",end:"2027-01-01",
  observed,maxAgeMs:1000,reconciled:true,limit:"20000",paid:"0",unpaidCommitments:"0",pendingReservations:"0"};
const estimate=(workload,resource)=>({version:1,source:"fixture",record:workload,provider:"fixture",resource,workload,
  currency:"XAF",kind:"marginal-estimate",amount:"12000",start:s.start,end:s.end,observed,provenance:"fixture",verification:"verified"});
const py=`
import json,sys
sys.path.insert(0,"infrastructure/ansible/tools")
from resource_joint_shadow import simulate,simulate_alternatives
data=json.load(sys.stdin)
when=data["now"]*1000000
sample=dict(observed_ns=when,available_bytes=100,disk_free_bytes=100,memory_psi=1,cpu_psi=1,io_psi=1)
policy=dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
jobs=[dict(id="a",memory=30,priority=10,eligible=["n1","n2"]),
      dict(id="b",memory=30,priority=9,eligible=["n1","n2"]),
      dict(id="c",memory=30,priority=8,eligible=["n1"]),
      dict(id="d",memory=30,priority=7,eligible=["n1"])]
envelope=data["envelope"]
func=simulate_alternatives if envelope["version"]==2 else simulate
key="cost_options" if envelope["version"]==2 else "costs"
out=func({"n1":sample,"n2":sample},{"n1":policy,"n2":policy},jobs,now_ns=when,
    budget_caps=envelope["budget_caps"],**{key:envelope[key]})
print(json.dumps(out))
`;
function simulate(envelope,time){
  const p=spawnSync("python3",["-c",py],{cwd:root,input:JSON.stringify({now:time,envelope}),encoding:"utf8",timeout:5000});
  assert.equal(p.status,0,p.stderr||String(p.error||""));
  return JSON.parse(p.stdout);
}
test("JS evidence to Python joint ledger: shared cap, bound node, missing and stale evidence",()=>{
  const envelope=compileEnvelope(s,[estimate("a","n1"),estimate("b","n2"),estimate("d","n2")],now,0);
  const out=simulate(envelope,now);
  assert.deepEqual(out.placement,{a:"n1"});
  assert.deepEqual(out.reasons,{b:"budget-denied",c:"cost-evidence-missing",d:"cost-node-ineligible"});
  assert.equal(Object.values(out.reserved_cost_minor)[0],12000);
  assert.equal(out.evidence.a.cost_evidence_id,envelope.costs.a.evidence_id);
  assert.equal(out.execution_authorized,false);
  const stale=simulate(envelope,now+1001);
  assert.deepEqual(stale.placement,{});
  assert.equal(stale.reasons.a,"cost-evidence-not-current");
});

test("v2: alternatives compare only verified node prices, reserve one job once",()=>{
  const quote=(job,node,amount,extra={})=>({...estimate(job,node),record:job+"-"+node,amount,...extra});
  const records=[quote("a","n1","9000"),quote("a","n2","3000"),quote("b","n1","4000"),
    quote("b","n2","1000",{verification:"unverified"}),quote("d","n1","6000"),quote("d","n2","5000")];
  const envelope=compileAlternatives(s,records,now,0);
  assert.equal(envelope.version,2);
  assert.equal(envelope.rejected.b.n2,"unverified-evidence");
  assert.deepEqual(envelope,compileAlternatives(s,[...records].reverse(),now,0));
  const out=simulate(envelope,now);
  assert.deepEqual(out.placement,{a:"n2",b:"n1",d:"n1"});
  assert.equal(Object.values(out.reserved_cost_minor)[0],13000);
  assert.equal(out.rejected_options.d.n2,"cost-node-ineligible");
  assert.throws(()=>compileAlternatives(s,[...records,{...records[0],record:"conflicting"}],now,0));
});
