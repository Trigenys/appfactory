import {decimal,render,validDate} from "./usage.mjs";
const kinds=new Set(["actual","committed","allocated","marginal-estimate"]);
function id(s){if(typeof s!=="string"||!s.trim()||s.length>256)throw new Error("invalid identity");return s;}
export function normalize(r){
  if(r.version!==1||!kinds.has(r.kind)||typeof r.currency!=="string"||!(/^[A-Z]{3}$/.test(r.currency)))throw new Error("invalid cost contract");
  if(!validDate(r.start)||!validDate(r.end)||r.start>=r.end)throw new Error("invalid period");
  if(typeof r.observed!=="string"||!Number.isFinite(Date.parse(r.observed))||new Date(r.observed).toISOString()!==r.observed)throw new Error("invalid observation");
  if(!["verified","unverified"].includes(r.verification))throw new Error("invalid verification");
  if(r.amount===null&&r.kind!=="allocated")throw new Error("unknown amount");
  return {version:1,source:id(r.source),record:id(r.record),provider:id(r.provider),resource:id(r.resource),workload:r.workload==null?null:id(r.workload),currency:r.currency,kind:r.kind,amount:r.amount===null?null:render(decimal(r.amount)),start:r.start,end:r.end,observed:r.observed,provenance:id(r.provenance),verification:r.verification};
}
export function summarize(records){
  const seen=new Map(),groups=new Map();
  for(const raw of records){
    const r=normalize(raw),key=JSON.stringify([r.source,r.record]);
    if(seen.has(key)){if(JSON.stringify(seen.get(key))!==JSON.stringify(r))throw new Error("conflicting cost evidence");continue;}
    seen.set(key,r);
    const group=JSON.stringify([r.currency,r.kind,r.verification]);
    const g=groups.get(group)||{currency:r.currency,kind:r.kind,verification:r.verification,known:0n,unknown:0};
    if(r.amount===null)g.unknown++;else g.known+=decimal(r.amount);
    groups.set(group,g);
  }
  return [...groups.values()].map(g=>({...g,known:render(g.known)}));
}

/**
 * Resolve corrections without deleting their audit history. A correction is a
 * new source record with supersedes=<old record ID> in the same source.
 * Fail closed for incomplete or ambiguous chains; no budget authority.
 */
export function reconcile(records){
  if(!Array.isArray(records))throw new Error("invalid cost records");
  const all=new Map(), successors=new Map();
  const key=(source,record)=>JSON.stringify([source,record]);
  for(const raw of records){
    const r={...normalize(raw),supersedes:raw.supersedes==null?null:id(raw.supersedes)};
    const k=key(r.source,r.record);
    if(all.has(k)){
      if(JSON.stringify(all.get(k))!==JSON.stringify(r))throw new Error("conflicting cost evidence");
      continue;
    }
    all.set(k,r);
  }
  const scope=["provider","resource","workload","currency","kind","start","end"];
  for(const [k,r] of all){
    if(r.supersedes===null)continue;
    const parentKey=key(r.source,r.supersedes),parent=all.get(parentKey);
    if(!parent||parentKey===k)throw new Error("missing or self correction");
    if(scope.some(f=>r[f]!==parent[f]))throw new Error("correction scope mismatch");
    if(r.observed<=parent.observed)throw new Error("correction chronology");
    if(parent.verification==="verified"&&r.verification!=="verified")throw new Error("unverified correction");
    if(successors.has(parentKey))throw new Error("ambiguous correction");
    successors.set(parentKey,k);
  }
  // Strictly increasing canonical UTC observations rule out cycles.
  const ordered=[...all.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0);
  const active=[],history=[];
  for(const [k,r] of ordered){
    if(successors.has(k))history.push({...r,replacedBy:all.get(successors.get(k)).record});
    else active.push(r);
  }
  return {active,history,execution_authorized:false};
}
