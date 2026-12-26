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
