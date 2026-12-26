import {decimal,render,validDate} from "./usage.mjs";
import {normalize} from "./ledger.mjs";

// Inputs are an independently reconciled budget snapshot, not raw ledger sums.
// This is a pure shadow check, not an atomic reservation or payment authority.
export function assess(snapshot, evidence, now){
  const denied=reason=>({eligible:false,reason,execution_authorized:false});
  try {
    const r=normalize(evidence);
    if(!Number.isSafeInteger(now)||!Number.isSafeInteger(snapshot.maxAgeMs)||snapshot.maxAgeMs<=0)return denied("invalid-clock");
    if(snapshot.reconciled!==true||r.verification!=="verified"||r.kind!=="marginal-estimate")return denied("unverified-evidence");
    if(r.currency!==snapshot.currency)return denied("currency-mismatch");
    if(!validDate(snapshot.start)||!validDate(snapshot.end)||snapshot.start>=snapshot.end||r.start<snapshot.start||r.end>snapshot.end)return denied("period-mismatch");
    const day=new Date(now).toISOString().slice(0,10);
    if(day<snapshot.start||day>=snapshot.end||day<r.start||day>=r.end)return denied("outside-period");
    for(const observed of [snapshot.observed,r.observed]){
      const t=Date.parse(observed);
      if(!Number.isFinite(t)||new Date(t).toISOString()!==observed||t>now||now-t>snapshot.maxAgeMs)return denied("stale-evidence");
    }
    const [limit,paid,unpaid,reserved,amount]=[snapshot.limit,snapshot.paid,snapshot.unpaidCommitments,snapshot.pendingReservations,r.amount].map(decimal);
    if([limit,paid,unpaid,reserved,amount].some(x=>x<0n))return denied("negative-budget-input");
    const remaining=limit-paid-unpaid-reserved;
    if(amount>remaining)return denied("budget-exceeded");
    return {eligible:true,reason:"within-budget",remaining:render(remaining-amount),currency:r.currency,execution_authorized:false};
  }catch{return denied("invalid-input");}
}
