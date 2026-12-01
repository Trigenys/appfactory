import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialize, assess, evaluateRelease as release, expectedRequirements } from '../security-assurance/assurance.mjs';
const rev='a'.repeat(40), other='b'.repeat(40), today='2026-12-01';
const evaluateRelease=(r,f,revision,options={})=>release(r,f,revision,{asOf:today,...options});
const fresh=(level=2)=>initialize({level,scope:'fixture API',initializedOn:today});
const reviewed=()=>{const r=fresh();for(const row of r.requirements)Object.assign(row,{status:'PASS',applicability:'APPLICABLE',owner:'engineer',reviewer:'reviewer',reviewedOn:today,reviewedRevision:rev,evidence:[{commit:rev,environment:'isolated fixture',date:today,check:'test',reference:'test/fixture',reviewer:'reviewer'}]});return r};
const findings=()=>({schemaVersion:1,revision:rev,status:'REVIEWED',scope:'fixture API',reviewer:'reviewer',reviewedOn:today,evidenceReference:'fixture report',findings:[]});
test('official counts and unassessed defaults',()=>{assert.equal(expectedRequirements(1).length,70);assert.equal(expectedRequirements(2).length,253);assert.equal(expectedRequirements(3).length,345);assert.equal(assess(fresh()).counts.NOT_ASSESSED,253)});
test('select L3 without replacing base',()=>{const l3=expectedRequirements(3).find(x=>x.level===3).id;assert.equal(expectedRequirements(2,[l3]).length,254);assert.throws(()=>expectedRequirements(2,[l3,l3]));assert.throws(()=>expectedRequirements(2,['bogus']))});
test('missing, duplicate, fake IDs and altered source fail',()=>{let r=fresh();r.requirements.pop();assert.throws(()=>assess(r));r=fresh();r.requirements[1]=r.requirements[0];assert.throws(()=>assess(r));r=fresh();r.requirements[0].id='v5.0.0-99.1.1';assert.throws(()=>assess(r));r=fresh();r.sourceGitBlob=other;assert.throws(()=>assess(r))});
test('unverified register is valid but blocks release',()=>assert.equal(evaluateRelease(fresh(),findings(),rev).eligible,false));
test('PASS without evidence or reviewer fails validation',()=>{let r=reviewed();r.requirements[0].evidence=[];assert.throws(()=>assess(r));r=reviewed();r.requirements[0].reviewer=null;assert.throws(()=>assess(r))});
test('N/A needs documented reviewed reason, all N/A cannot pass',()=>{const r=reviewed();const x=r.requirements[0];Object.assign(x,{status:'NOT_APPLICABLE',applicability:'NOT_APPLICABLE',reason:''});assert.throws(()=>assess(r));for(const row of r.requirements)Object.assign(row,{status:'NOT_APPLICABLE',applicability:'NOT_APPLICABLE',reason:'fixture rationale',evidence:[]});assert.equal(evaluateRelease(r,findings(),rev).eligible,false)});
test('stale review and wrong findings candidate are not eligible',()=>{const r=reviewed();r.requirements[0].reviewedRevision=other;assert.equal(evaluateRelease(r,findings(),rev).eligible,false);assert.throws(()=>evaluateRelease(reviewed(),{...findings(),revision:other},rev))});
test('unresolved high/critical findings block, even accepted',()=>{for(const severity of ['HIGH','CRITICAL']){const f=findings();f.findings=[{id:'fixture',severity,status:'ACCEPTED',owner:'owner',reason:'fixture',expiresOn:'2027-01-01'}];assert.equal(evaluateRelease(reviewed(),f,rev).eligible,false)}});
test('resolved finding requires retest and reviewed inventory',()=>{const f=findings();f.findings=[{id:'fixture',severity:'HIGH',status:'RESOLVED'}];assert.throws(()=>evaluateRelease(reviewed(),f,rev));f.findings[0].retestReference='fixture retest';assert.equal(evaluateRelease(reviewed(),f,rev).eligible,true);assert.throws(()=>evaluateRelease(reviewed(),null,rev))});
test('complete synthetic reviewed fixture is eligible, never certified',()=>{const r=evaluateRelease(reviewed(),findings(),rev);assert.equal(r.eligible,true);assert.equal(r.certification,false)});

test('expired exceptions, future evidence and policy downgrade fail',()=>{const f=findings();f.findings=[{id:'expired',severity:'MEDIUM',status:'ACCEPTED',owner:'owner',reason:'fixture',expiresOn:'2026-12-02'}];assert.equal(evaluateRelease(reviewed(),f,rev,{asOf:'2026-12-03'}).eligible,false);assert.throws(()=>evaluateRelease(reviewed(),findings(),rev,{asOf:'2026-11-30'}));assert.throws(()=>evaluateRelease(reviewed(),findings(),rev,{minimumLevel:3}))});

import { secretResult,dependencyResult,summarizeDependencies,sourceGate } from '../security-assurance/scanner-results.mjs';
const pkg={package:{name:'fixture',version:'1.0.0'},vulnerabilities:[]};
const osv=(packages)=>({results:[{source:{type:'lockfile',path:'package-lock.json'},packages}]});
test('secret findings require consistent dedicated exit code and parseable report',()=>{
 assert.equal(secretResult(0,[]).status,'CLEAN');
 assert.equal(secretResult(42,[{RuleID:'test',Secret:'never emit me'}]).status,'FINDINGS');
 for(const [code,data] of [[0,null],[0,[{RuleID:'test'}]],[42,[]],[1,[]],[0,[{}]]]) assert.equal(secretResult(code,data).status,'ERROR');
 assert.equal(JSON.stringify(secretResult(42,[{RuleID:'test',Secret:'never emit me'}])).includes('never emit me'),false);
});
test('dependency scan cannot pass empty package coverage or errors',()=>{
 assert.equal(dependencyResult(128,{}).status,'NO_COVERAGE');
 assert.equal(dependencyResult(0,osv([])).status,'NO_COVERAGE');
 assert.equal(dependencyResult(127,osv([pkg])).status,'ERROR');
 assert.equal(dependencyResult(0,null).status,'ERROR');
 assert.equal(dependencyResult(0,osv([pkg])).status,'CLEAN');
});
test('OSV findings cannot be hidden by exit code disagreement',()=>{
 const vulnerable={...pkg,vulnerabilities:[{id:'CVE-fixture'}]};
 assert.equal(dependencyResult(1,osv([vulnerable])).status,'FINDINGS');
 assert.equal(dependencyResult(0,osv([vulnerable])).status,'ERROR');
 assert.equal(dependencyResult(1,osv([pkg])).status,'ERROR');
});
test('every scoped lockfile must have coverage; never infer release eligibility',()=>{
 const clean=dependencyResult(0,osv([pkg]));
 const bad=dependencyResult(127,null);
 assert.equal(summarizeDependencies([]).status,'NO_COVERAGE');
 assert.equal(summarizeDependencies([clean,bad]).status,'ERROR');
 assert.equal(summarizeDependencies([clean,dependencyResult(128,null)]).status,'NO_COVERAGE');
 assert.equal(sourceGate({secrets:{status:'CLEAN'},dependencies:{status:'NOT_RUN'}}),false);
 assert.equal(sourceGate({secrets:{status:'CLEAN'},dependencies:clean}),true);
});

import { sastResult, componentBom, bomSummary } from '../security-assurance/sast-sbom.mjs';
test('SAST rejects parse errors, missing paths and suppressed coverage',()=>{
 const clean={results:[],errors:[],paths:{scanned:['/src/a.js']}};
 assert.equal(sastResult(0,clean,['a.js']).status,'CLEAN');
 assert.equal(sastResult(0,clean,['a.js','b.js']).status,'NO_COVERAGE');
 assert.equal(sastResult(0,{...clean,errors:[{}]},['a.js']).status,'ERROR');
 assert.equal(sastResult(1,{...clean,results:[{check_id:'rule',path:'a.js'}]},['a.js']).status,'FINDINGS');
 assert.equal(sastResult(0,{...clean,results:[{check_id:'rule',path:'a.js'}]},['a.js']).status,'ERROR');
});
test('CycloneDX inventory includes clean and vulnerable npm components without fabricating a graph',()=>{
 const fixture={results:[{packages:[{package:{ecosystem:'npm',name:'a',version:'1.0.0'}},{package:{ecosystem:'npm',name:'b',version:'2.0.0'},vulnerabilities:[{id:'fixture'}]}]}]};
 const b=componentBom(rev,[fixture,fixture]);assert.equal(b.bomFormat,'CycloneDX');assert.equal(b.specVersion,'1.5');
 assert.equal(b.components.length,2);assert.equal(b.dependencies,undefined);
 assert.deepEqual(componentBom(rev,[fixture]),b);
 assert.equal(bomSummary(rev,[fixture],'FINDINGS').status,'GENERATED');
 assert.equal(bomSummary(rev,[fixture],'ERROR').status,'NO_COVERAGE');
 assert.throws(()=>componentBom(rev,[{results:[{packages:[]}]}]));
 assert.equal(bomSummary(rev,[{results:[{packages:[{package:{name:'x',version:'1',ecosystem:'Go'}}]}]}],'CLEAN').status,'ERROR');
});

import {trivyResult,passiveResult} from '../security-assurance/runtime-results.mjs';
test('container coverage, image identity and result/exit consistency',()=>{
 const fixture={ArtifactType:'container_image',Metadata:{ImageID:'sha256:'+'a'.repeat(64)},Results:[{Class:'lang-pkgs',Target:'fixture',Packages:[{Name:'fixture',Version:'1'}],Vulnerabilities:[{VulnerabilityID:'CVE-fixture',Severity:'HIGH'}]}]};
 assert.equal(trivyResult(42,fixture).status,'FINDINGS');
 assert.equal(trivyResult(0,fixture).status,'ERROR');
 assert.equal(trivyResult(1,fixture).status,'ERROR');
 assert.equal(trivyResult(0,{...fixture,Results:[]}).status,'NO_COVERAGE');
 assert.equal(trivyResult(0,{...fixture,Metadata:{}}).status,'ERROR');
 assert.equal(trivyResult(0,{...fixture,Results:[{...fixture.Results[0],Vulnerabilities:[]}]}).status,'CLEAN');
});
test('passive scan needs real request coverage, enabled scanners and drained queue',()=>{
 const fixture={alerts:[{pluginId:'10020',risk:'Medium',url:'http://127.0.0.1:9000/'}],expectedRequests:1,observedRequests:1,pending:0,scannerCount:1,baseUrl:'http://127.0.0.1:9000'};
 assert.equal(passiveResult(fixture).status,'FINDINGS');
 assert.equal(passiveResult({...fixture,alerts:[]}).status,'CLEAN');
 assert.equal(passiveResult({...fixture,pending:1}).status,'ERROR');
 assert.equal(passiveResult({...fixture,scannerCount:0}).status,'ERROR');
 assert.equal(passiveResult({...fixture,observedRequests:0}).status,'NO_COVERAGE');
 assert.equal(passiveResult({...fixture,alerts:[{...fixture.alerts[0],url:'https://external.invalid/'}]}).status,'ERROR');
});

import {proxyCoverage} from '../security-assurance/runtime-results.mjs';
test('ZAP temporary records are not completed HTTP transactions',()=>{
 const base='http://127.0.0.1:9000',row={id:'1',type:'1',requestHeader:'GET '+base+'/ HTTP/1.1\r\nHost: 127.0.0.1:9000\r\n',responseHeader:'HTTP/1.1 200 OK\r\n'};
 const tmp={id:'2',type:'0',requestHeader:'',responseHeader:''};
 assert.deepEqual(proxyCoverage([tmp,row],base,['/']),{valid:true,observed:1,temporary:1,reason:'COMPLETE'});
 assert.equal(proxyCoverage([tmp],base,['/']).reason,'MISSING_PROXY_PATH');
 for(const h of [[row,{...row,id:'2'}],[row,{...tmp,type:'3'}],[row,{...tmp,id:'1'}],[tmp,{...row,requestHeader:'GET /unexpected HTTP/1.1\r\n'}],[tmp,{...row,responseHeader:'HTTP/1.1 500 Error\r\n'}]])assert.equal(proxyCoverage(h,base,['/']).valid,false);
 assert.equal(proxyCoverage([row,tmp],base,['/','/missing']).valid,false);
});
