// Compare complete, operator-attested billing windows. No network or raw row output.
import {analyze,decimal,render,validDate} from './usage.mjs';
const DAY=86400000;
const positive=x=>Number.isSafeInteger(x)&&x>0;
const day=x=>Date.parse(x+'T00:00:00Z');
const ratio=(numerator,denominator,precision=4)=>{
  if(denominator<=0n)return null;
  const scale=10n**BigInt(precision);
  const negative=numerator<0n;
  const magnitude=negative?-numerator:numerator;
  const rounded=(magnitude*scale*2n+denominator)/(2n*denominator);
  const digits=rounded.toString().padStart(precision+1,'0');
  return (negative&&rounded!==0n?'-':'')+digits.slice(0,-precision)+'.'+digits.slice(-precision);
};
const metrics=['quantity','gross','discount','net','delta'];
function window(w){
  if(!w||!validDate(w.start)||!validDate(w.end)||day(w.end)<day(w.start)||w.complete!==true||!w.events||typeof w.events!=='object'||Array.isArray(w.events))throw Error('complete attested window and event inventory required');
  const keys=Object.keys(w.events).sort();
  if(!keys.length||keys.length>100)throw Error('invalid event inventory');
  let events=0;
  for(const key of keys){
    if(!/^[a-zA-Z0-9_.-]{1,80}$/.test(key))throw Error('invalid event label');
    const r=w.events[key];
    if(!r||!positive(r.total)||!Number.isSafeInteger(r.completed)||r.completed<0||r.completed>r.total)throw Error('invalid event outcomes');
    events+=r.total;
  }
  if(!positive(events))throw Error('invalid event total');
  return {keys,events,days:(day(w.end)-day(w.start))/DAY+1};
}
function rollup(csv,scope,w){
  const report=analyze(csv,{redact:false});
  if(report.first_date!==w.start||report.last_date!==w.end)throw Error('CSV dates do not match complete declared window');
  const map=new Map();
  for(const row of report.groups.workflow){
    const [repo,workflow,sku,unit]=row.keys;
    if(repo!==scope.repository||!scope.workflows.includes(workflow)||unit!=='minutes')continue;
    const key=JSON.stringify([sku,unit]);
    if(!map.has(key))map.set(key,{sku,unit,...Object.fromEntries(metrics.map(k=>[k,0n]))});
    const dest=map.get(key);
    for(const k of metrics)dest[k]+=decimal(row[k]);
  }
  if(!map.size)throw Error('no matching compute billing rows');
  for(const row of map.values()){
    if(row.quantity<0n||row.gross<0n||row.delta!==0n)throw Error('unreconciled or negative compute totals');
  }
  return map;
}
function compareRow(before,after,bEvents,aEvents){
  const b=before??Object.fromEntries(metrics.map(k=>[k,0n])),a=after??Object.fromEntries(metrics.map(k=>[k,0n]));
  const be=BigInt(bEvents),ae=BigInt(aEvents);
  const amounts=Object.fromEntries(metrics.map(k=>[k,{before:render(b[k]),after:render(a[k])}]));
  // Compare per event using exact cross multiplication. No float division.
  return {...amounts,
    minutes_reduction_percent:ratio((b.quantity*ae-a.quantity*be)*100n,b.quantity*ae),
    gross_reduction_percent:ratio((b.gross*ae-a.gross*be)*100n,b.gross*ae)};
}
export function compareBillingWindows({beforeCsv,afterCsv,manifest}={}){
  const scope=manifest?.scope;
  if(manifest?.version!==1||manifest.equivalentWorkload!==true||!scope||typeof scope.repository!=='string'||!/^[-\w.]+\/[-\w.]+$/.test(scope.repository)||!Array.isArray(scope.workflows)||!scope.workflows.length||new Set(scope.workflows).size!==scope.workflows.length||scope.workflows.some(x=>typeof x!=='string'||!x.startsWith('.github/workflows/')||x.length>512))throw Error('explicit equivalent workload and exact scope required');
  const b=window(manifest.before),a=window(manifest.after);
  if(day(manifest.before.end)>=day(manifest.after.start)||b.days!==a.days||JSON.stringify(b.keys)!==JSON.stringify(a.keys))throw Error('nonoverlapping equal windows and matched event categories required');
  for(const key of b.keys){
    const x=manifest.before.events[key],y=manifest.after.events[key];
    if(BigInt(x.total)*BigInt(a.events)!==BigInt(y.total)*BigInt(b.events))throw Error('event mix differs');
    if(BigInt(y.completed)*BigInt(x.total)<BigInt(x.completed)*BigInt(y.total))throw Error('completion rate regressed');
  }
  const bm=rollup(beforeCsv,scope,manifest.before),am=rollup(afterCsv,scope,manifest.after);
  const keys=[...new Set([...bm.keys(),...am.keys()])].sort();
  const sum=map=>{const out=Object.fromEntries(metrics.map(k=>[k,0n]));for(const row of map.values())for(const k of metrics)out[k]+=row[k];return out;};
  const bsum=sum(bm),asum=sum(am);
  if(bsum.quantity<=0n||bsum.gross<=0n)throw Error('positive baseline required');
  const totals=compareRow(bsum,asum,b.events,a.events);
  const matchedSku=JSON.stringify([...bm.keys()].sort())===JSON.stringify([...am.keys()].sort());
  // A rounded display percentage is not a budget-gate decision.
  const comparableReasons=[];
  if(!matchedSku)comparableReasons.push('SKU_SET_DIFFERS');
  const matchedSkuMix=matchedSku&&asum.quantity>0n&&keys.every(key=>
    bm.get(key).quantity*asum.quantity===am.get(key).quantity*bsum.quantity);
  if(matchedSku&&!matchedSkuMix)comparableReasons.push('SKU_QUANTITY_MIX_UNCONFIRMED');
  if(b.keys.some(key=>manifest.before.events[key].completed===0||manifest.after.events[key].completed===0))
    comparableReasons.push('NO_VERIFIED_COMPLETIONS_IN_CATEGORY');
  const exactTarget=(before,after)=>after*BigInt(b.events)*5n<=before*BigInt(a.events);
  const targetStatus=(before,after)=>comparableReasons.length?'INCONCLUSIVE':exactTarget(before,after)?'MET':'NOT_MET';
  const targetEvidence={threshold_percent:80,basis:'operator-attested-normalized-cohort',sku_quantity_mix_matched:matchedSkuMix,
    minutes:targetStatus(bsum.quantity,asum.quantity),gross:targetStatus(bsum.gross,asum.gross),
    limitations:comparableReasons,production_verified:false};
  return {version:1,scope:'declared-compute-cohort',currency:'USD',before_events:b.events,after_events:a.events,days_per_window:b.days,
    event_mix_matched:true,completion_rate_not_regressed:true,sku_set_matched:matchedSku,
    target_evidence:targetEvidence,totals,by_sku:keys.map(key=>{const [sku,unit]=JSON.parse(key);return {sku,unit,...compareRow(bm.get(key),am.get(key),b.events,a.events)};}),
    caveats:['Scope, completeness, equivalence and event counts are operator attestations, not independently verified by the CSV.','Compute minutes only; include observation/repair/fallback workflows in the declared scope.','Gross and net amounts are distinct; net can vary with credits and discounts.','Runner SKU changes or price changes can affect gross cost; inspect SKU-level results.','No organization, repository, workflow names or raw billing rows in output; keep aggregates private.']};
}
