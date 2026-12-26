// Shadow-only bridge from reconciled decimal FinOps records to integer reservations.
import {createHash} from "node:crypto";
import {decimal,validDate} from "./usage.mjs";
import {reconcile} from "./ledger.mjs";
import {assess} from "./budget.mjs";

const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const identity=(s,max=128)=>typeof s==="string"&&s.trim()===s&&s.length>0&&s.length<=max;
const timestamp=s=>{
  const t=Date.parse(s);
  if(typeof s!=="string"||!Number.isSafeInteger(t)||new Date(t).toISOString()!==s||t<0)throw new Error("invalid observation");
  return t;
};
const SCALE=12;
function minor(value,digits){
  const d=10n**BigInt(SCALE-digits);
  if(value<0n||value%d!==0n||value/d>BigInt(Number.MAX_SAFE_INTEGER))throw new Error("unrepresentable minor amount");
  return Number(value/d);
}
function expiry(observed,maxAge,end){
  const t=observed+maxAge+1; // assess accepts age <= maxAge
  if(!Number.isSafeInteger(t))throw new Error("invalid expiry");
  return Math.min(t,Date.parse(end+"T00:00:00Z"));
}

/**
 * Produce a fresh, isolated simulation envelope. The caller supplies a trusted
 * reconciliation snapshot and configured currency precision. No authenticity,
 * external balances, FX, or spending authority is implied by this adapter.
 * Exactly one active marginal estimate per workload (bound to one node).
 */
export function compileEnvelope(snapshot,records,now,minorUnitDigits){
  return compile(snapshot,records,now,minorUnitDigits,false);
}

// v2 permits multiple independently verified node estimates in the same envelope.
export function compileAlternatives(snapshot,records,now,minorUnitDigits){
  return compile(snapshot,records,now,minorUnitDigits,true);
}

function compile(snapshot,records,now,minorUnitDigits,alternatives){
  if(!Number.isSafeInteger(now)||now<0||!Number.isInteger(minorUnitDigits)||minorUnitDigits<0||minorUnitDigits>SCALE||
     !identity(snapshot.scope)||!identity(snapshot.provenance,256)||!(/^[A-Z]{3}$/.test(snapshot.currency))||
     !validDate(snapshot.start)||!validDate(snapshot.end)||snapshot.start>=snapshot.end||
     snapshot.reconciled!==true||!Number.isSafeInteger(snapshot.maxAgeMs)||snapshot.maxAgeMs<=0){
    throw new Error("invalid budget snapshot");
  }
  const observed=timestamp(snapshot.observed),maxAge=snapshot.maxAgeMs;
  const capExpires=expiry(observed,maxAge,snapshot.end);
  if(now<observed||now>=capExpires||now<Date.parse(snapshot.start+"T00:00:00Z"))throw new Error("stale budget snapshot");
  const amounts=[snapshot.limit,snapshot.paid,snapshot.unpaidCommitments,snapshot.pendingReservations].map(decimal);
  for(const n of amounts)minor(n,minorUnitDigits);
  const cap=minor(amounts[0]-amounts[1]-amounts[2]-amounts[3],minorUnitDigits);
  const budgetId="budget-"+hash([snapshot.scope,snapshot.currency,snapshot.start,snapshot.end,minorUnitDigits]);
  const budgetEvidence=hash([budgetId,snapshot.provenance,snapshot.observed,maxAge,...amounts.map(String)]);
  const costs=new Map(),rejected=new Map(),seen=new Set();
  for(const r of reconcile(records).active){
    if(r.kind!=="marginal-estimate"||!identity(r.workload)||!identity(r.resource))throw new Error("invalid workload estimate");
    const key=alternatives?JSON.stringify([r.workload,r.resource]):r.workload;
    if(seen.has(key))throw new Error("ambiguous workload estimate");
    seen.add(key);
    const verdict=assess(snapshot,r,now);
    if(!verdict.eligible){
      if(alternatives){if(!rejected.has(r.workload))rejected.set(r.workload,new Map());rejected.get(r.workload).set(r.resource,verdict.reason);}
      else rejected.set(r.workload,verdict.reason);
      continue;
    }
    const cost=minor(decimal(r.amount),minorUnitDigits),t=timestamp(r.observed);
    const entry={budget_id:budgetId,node_id:r.resource,cost_minor:cost,evidence_id:hash(r),
      observed_ms:Math.max(observed,t),expires_ms:Math.min(capExpires,expiry(t,maxAge,r.end))};
    if(alternatives){if(!costs.has(r.workload))costs.set(r.workload,[]);costs.get(r.workload).push(entry);}
    else costs.set(r.workload,entry);
  }
  const entries=Object.fromEntries(costs);
  const result=alternatives?{version:2,cost_options:entries,rejected:Object.fromEntries([...rejected].map(([job,nodes])=>[job,Object.fromEntries(nodes)]))}:
    {version:1,costs:entries,rejected:Object.fromEntries(rejected)};
  if(alternatives)for(const options of costs.values())options.sort((a,b)=>a.cost_minor-b.cost_minor||(a.node_id<b.node_id?-1:a.node_id>b.node_id?1:0));
  return {...result,mode:"shadow",execution_authorized:false,
    budget_caps:{[budgetId]:{cap_minor:cap,evidence_id:budgetEvidence,observed_ms:observed,expires_ms:capExpires}}};
}
