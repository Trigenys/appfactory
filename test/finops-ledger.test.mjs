import test from "node:test";
import assert from "node:assert/strict";
import {summarize,normalize} from "../scripts/finops/ledger.mjs";
const r={version:1,source:"fixture",record:"1",provider:"vps",resource:"node",currency:"XAF",kind:"actual",amount:"0.1",start:"2026-01-01",end:"2027-01-01",observed:"2026-01-01T00:00:00.000Z",provenance:"fixture",verification:"verified"};
test("exact ledger and replay",()=>{
 assert.equal(summarize([r,r,{...r,record:"2",amount:"0.2"}])[0].known,"0.3");
 assert.throws(()=>summarize([r,{...r,amount:"2"}]));
});
test("separate currency and cost kind; unknown is explicit",()=>{
 const groups=summarize([r,{...r,record:"2",currency:"USD"},{...r,record:"3",kind:"allocated",amount:null}]);
 assert.equal(groups.length,3);
 assert.equal(groups[2].unknown,1);
 assert.throws(()=>normalize({...r,amount:null}));
 assert.throws(()=>normalize({...r,end:r.start}));
});
