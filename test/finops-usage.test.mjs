import test from "node:test";
import {analyze,csvRows} from "../scripts/finops/usage.mjs";
const header="date,product,sku,quantity,unit_type,gross_amount,discount_amount,net_amount,organization,repository,workflow_path,username";
const fixture="date,product,sku,quantity,unit_type,gross_amount,discount_amount,net_amount,organization,repository,workflow_path,username\r\n2026-12-01,actions,actions_linux,2,minutes,0.012,0.012,0,example,secret,\".github/workflows/a,b.yml\",alice\r\n2026-12-02,actions,actions_storage,3.125,gigabyte-hours,0.000000001,0,0.000000001,example,secret,,bob\r\n2026-12-02,actions,actions_linux,1,minutes,0.006,0.007,0,example,public,ci.yml,bob\r\n2026-12-02,other,test,2,units,1,0,1,example,secret,,bob\r\n";
function checks(){
  const v=analyze(fixture,{visibility:{"example/secret":"private","example/public":"public"},asOf:"2026-12-02"});
  const yes=(x,m)=>{if(!x)throw Error(m);};
  yes(v.total.gross==="0.018000001"&&v.total.discount==="0.019"&&v.total.net==="0.000000001"&&v.total.delta==="-0.001","exact totals");
  yes(v.ignored_rows===1&&v.total.rows===3&&v.groups.sku.length===2,"SKU isolation");
  yes(v.groups.sku.find(x=>x.keys[1]==="minutes").quantity==="3","minutes");
  yes(v.groups.sku.find(x=>x.keys[1]==="gigabyte-hours").quantity==="3.125","storage");
  yes(!/alice|bob|example|secret|a,b\.yml/.test(JSON.stringify(v)),"redaction");
  yes(analyze(fixture,{redact:false}).groups.workflow.some(x=>x.keys[1]===".github/workflows/a,b.yml"),"quoted comma");
  yes(csvRows('\uFEFFa,b\r\n"x""y","z\nq"\r\n')[1][0]==='x"y',"escaped quotes");
  yes(csvRows('a,"b\nc"')[0][1]==="b\nc","multiline");
  yes(analyze(header+"\n2026-12-02,actions,actions_linux,-1,minutes,-0.006,0,-0.006,example,repo,,u").total.net==="-0.006","adjustment");
  yes(analyze(header).total.rows===0,"empty report");
  const bad=[()=>csvRows('a,"x'),()=>csvRows('a,"x"y'),()=>csvRows('a,b"'),()=>analyze(fixture.replace("2026-12-01","2026-02-30")),()=>analyze(fixture.replace("0.012","NaN")),()=>analyze(fixture.replace("0.012","0.0000000000001")),()=>analyze(fixture.replace(",alice\r\n","\r\n")),()=>analyze(fixture,{visibility:{"example/secret":"private"}}),()=>analyze(fixture,{visibility:{x:"bogus"},asOf:"2026-12-02"}),()=>analyze("date,date\nx,y")];
  for(const test of bad){let rejected=false;try{test();}catch{rejected=true;}yes(rejected,"negative control accepted");}
  return {nominal:10,negative:bad.length};
}
test("FinOps accounting, redaction and invalid inputs",()=>checks());
