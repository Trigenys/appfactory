import test from "node:test";
import assert from "node:assert/strict";
import { auditLanding, enhanceLanding, buildProposalRequest, proposeLanding } from "../scripts/landing-enhancement.mjs";

const fixture = () => ({name:"Real product",theme:{accent:"#008800"},blocks:[
  {id:"hero",type:"hero",variant:"centered",props:{headline:"Real product",subheadline:"",primaryCta:"Contact",primaryCtaUrl:"/contact"}},
  {id:"features",type:"features",variant:"grid",props:{items:Array.from({length:7},(_,i)=>({title:"Feature "+i}))}},
  {id:"pricing",type:"pricing",variant:"simple",props:{items:[{price:"1000 XAF"}]}},
  {id:"cta",type:"cta",variant:"simple",props:{buttonUrl:"/contact",buttonText:"Contact"}}
],pages:[{id:"extra",path:"/other",name:"Other",blocks:[{id:"hero",type:"hero",variant:"minimal",props:{headline:"Other"}}]}]});
const edits = [{screenIndex:0,blockId:"hero",variant:"split",copy:{subheadline:"Manage real customer orders."}}];

test("audit is non-mutating and never claims browser or conversion evidence",()=>{
  const config=fixture(), before=structuredClone(config), result=auditLanding(config);
  assert.deepEqual(config,before);
  assert.ok(result.findings.some(x=>x.code==="supporting-copy"));
  assert.ok(result.findings.some(x=>x.code==="feature-density"));
  assert.ok(result.findings.some(x=>x.code==="proof-review"));
  assert.ok(result.findings.some(x=>x.path==="/other"));
  assert.equal(result.renderedQA,"NOT RUN");
});
test("enhance changes only requested fields, preserves identity, routes, links and proof",()=>{
  const config=fixture(), before=structuredClone(config), result=enhanceLanding(config,edits);
  assert.deepEqual(config,before);
  assert.equal(result.candidate.blocks[0].variant,"split");
  assert.equal(result.candidate.blocks[0].props.subheadline,"Manage real customer orders.");
  assert.equal(result.candidate.blocks[0].props.primaryCtaUrl,"/contact");
  assert.deepEqual(result.candidate.blocks.slice(1),config.blocks.slice(1));
  assert.deepEqual(result.candidate.pages,config.pages);
  assert.deepEqual(result.candidate.theme,config.theme);
  assert.equal(result.publicationAllowed,false);
  assert.equal(result.changed,true);
  assert.equal(enhanceLanding(result.candidate,edits).changed,false);
  assert.ok(!result.after.findings.some(x=>x.code==="supporting-copy"&&x.screenIndex===0));
});
test("convert permits copy only and rejects unsupported edits",()=>{
  assert.throws(()=>enhanceLanding(fixture(),edits,"convert"),/variant/);
  const out=enhanceLanding(fixture(),[{screenIndex:0,blockId:"hero",copy:{headline:"Real offer"}}],"convert");
  assert.equal(out.candidate.blocks[0].variant,"centered");
  assert.throws(()=>enhanceLanding(fixture(),[{screenIndex:0,blockId:"hero",copy:{primaryCtaUrl:"https://evil.test"}}]),/copy/);
  assert.throws(()=>enhanceLanding(fixture(),[{screenIndex:0,blockId:"pricing",copy:{price:"0"}}]),/copy/);
  assert.throws(()=>enhanceLanding(fixture(),[{screenIndex:0,blockId:"hero",copy:{headline:"<script>"}}]),/copy/);
  assert.throws(()=>enhanceLanding(fixture(),[{screenIndex:0,blockId:"hero",variant:"invalid"}]),/variant/);
  assert.throws(()=>enhanceLanding(fixture(),[...edits,...edits]),/Duplicate/);
  assert.throws(()=>enhanceLanding(fixture(),[{screenIndex:99,blockId:"hero"}]),/Unknown/);
  assert.throws(()=>enhanceLanding(fixture(),[{screenIndex:0,blockId:"hero",command:"install"}]),/Invalid/);
});
test("malformed and duplicate block identities fail closed",()=>{
  assert.throws(()=>auditLanding({blocks:[]}),/Invalid/);
  const config=fixture(); config.blocks.push(config.blocks[0]);
  assert.throws(()=>auditLanding(config),/duplicate/);
});
test("redesign can update a specific secondary route without affecting the root",()=>{
  const config=fixture();
  const result=enhanceLanding(config,[{screenIndex:1,blockId:"hero",variant:"centered"}],"redesign");
  assert.deepEqual(result.candidate.blocks,config.blocks);
  assert.equal(result.candidate.pages[0].blocks[0].variant,"centered");
});

test("AI request projects only permitted metadata, excluding links, proof and assets",()=>{
  const config=fixture(); config.blocks[0].props.heroImage="private-asset";
  const request=buildProposalRequest(config,"Verified product brief","convert");
  assert.ok(request.targets.every(x=>x.allowedVariants.length===0));
  const serialized=JSON.stringify(request);
  for(const secret of ["/contact","private-asset","1000 XAF"]) assert.ok(!serialized.includes(secret));
});
test("AI response is applied through the bounded validator and never publishes",async()=>{
  const options={endpoint:"https://openpage.example/api/appfactory-enhance",token:"test-token",
    fetcher:async(url,request)=>{
      assert.equal(request.redirect,"error");
      assert.equal(request.headers.Authorization,"Bearer test-token");
      return new Response(JSON.stringify({edits}),{status:200});
    }};
  const result=await proposeLanding(fixture(),"Verified brief","enhance",options);
  assert.equal(result.proposalSource,"openpage-ai");
  assert.equal(result.candidate.blocks[0].variant,"split");
  assert.equal(result.publicationAllowed,false);
  await assert.rejects(proposeLanding(fixture(),"Verified brief","convert",options),/unapproved/);
  await assert.rejects(proposeLanding(fixture(),"Verified brief","enhance",{...options,endpoint:"http://unsafe.test/api/appfactory-enhance"}),/HTTPS/);
  await assert.rejects(proposeLanding(fixture(),"Verified brief","enhance",{...options,fetcher:async()=>new Response(JSON.stringify({edits:[{screenIndex:0,blockId:"pricing",variant:"comparison"}]}))}),/unapproved/);
  await assert.rejects(proposeLanding(fixture(),"Verified brief","enhance",{...options,fetcher:async()=>new Response("unavailable",{status:502})}),/HTTP 502/);
});
