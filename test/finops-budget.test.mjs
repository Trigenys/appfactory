import test from "node:test";
import assert from "node:assert/strict";
import {assess} from "../scripts/finops/budget.mjs";
const observed="2026-12-26T00:00:00.000Z",now=Date.parse(observed);
const s={currency:"XAF",start:"2026-12-01",end:"2027-12-01",observed,maxAgeMs:1000,reconciled:true,limit:"100000",paid:"78715",unpaidCommitments:"1000",pendingReservations:"285"};
const r={version:1,source:"fixture",record:"1",provider:"fixture",resource:"node",currency:"XAF",kind:"marginal-estimate",amount:"20000",start:s.start,end:s.end,observed,provenance:"fixture",verification:"verified"};
test("exact budget boundary",()=>{
 assert.equal(assess(s,r,now).remaining,"0");
 assert.equal(assess(s,r,now).execution_authorized,false);
 assert.equal(assess(s,{...r,amount:"20000.01"},now).reason,"budget-exceeded");
});
test("fail closed",()=>{
 for(const [snapshot,evidence,time] of [[s,r,now+1001],[s,r,now-1],[s,{...r,currency:"USD"},now],[s,{...r,verification:"unverified"},now],[{...s,reconciled:false},r,now],[s,{...r,amount:"-1"},now]])assert.equal(assess(snapshot,evidence,time).eligible,false);
});
