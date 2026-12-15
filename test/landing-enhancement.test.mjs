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

import { auditNativeLanding, enhanceNativeLanding, buildNativeProposalRequest, proposeNativeLanding } from "../scripts/native-landing-enhancement.mjs";
const nativeFixture=()=>{
  const hero={eyebrow:"Generated with AppFactory",title:"A product",subtitle:"Description",primaryCta:{label:"Start",href:"/start"}};
  const finalCta={title:"Start today",label:"Start",href:"/start"};
  const features=[{title:"Real feature",description:"Description"}];
  return {schemaVersion:2,project:{name:"Product"},design:{recipe:"saas"},brand:{palette:"electric-indigo"},motion:{respectReducedMotion:true},sections:["hero","features","final-cta"],
    seo:{title:"Product",description:"Description"},content:{hero,features:{items:features},finalCta},hero:structuredClone(hero),features:structuredClone(features),finalCta:structuredClone(finalCta)};
};
test("native adapter keeps aliases synchronized and protects brand, CTA and input",()=>{
  const original=nativeFixture(),before=structuredClone(original);
  assert.ok(auditNativeLanding(original).findings.some(x=>x.code==="tooling-copy"));
  const out=enhanceNativeLanding(original,[{section:"hero",copy:{eyebrow:"For small teams",title:"Manage orders"}}]);
  assert.deepEqual(original,before);
  assert.deepEqual(out.candidate.hero,out.candidate.content.hero);
  assert.deepEqual(out.candidate.hero.primaryCta,original.hero.primaryCta);
  assert.deepEqual(out.candidate.brand,original.brand);
  assert.deepEqual(out.candidate.sections,original.sections);
  assert.ok(!out.after.findings.some(x=>x.code==="tooling-copy"));
  assert.equal(out.publicationAllowed,false);
  assert.equal(enhanceNativeLanding(out.candidate,[{section:"hero",copy:{title:"Manage orders"}}]).changed,false);
});
test("native adapter rejects inconsistent aliases and protected modifications",()=>{
  const original=nativeFixture();
  assert.throws(()=>enhanceNativeLanding(original,[{section:"hero",copy:{primaryCta:"bad"}}]),/Unsupported/);
  assert.throws(()=>enhanceNativeLanding(original,[{section:"__proto__",copy:{title:"bad"}}]),/Invalid/);
  original.hero.title="Different";
  assert.throws(()=>auditNativeLanding(original),/inconsistent/);
});

test("native AI uses the shared transport and cannot alter identity, CTA or design",async()=>{
  const config=nativeFixture();
  const request=buildNativeProposalRequest(config,"Verified brief","enhance");
  assert.ok(request.targets.every(t=>t.allowedVariants.length===0));
  assert.ok(!JSON.stringify(request).includes("/start"));
  const options={endpoint:"https://openpage.example/api/appfactory-enhance",token:"test-token",
    fetcher:async()=>new Response(JSON.stringify({edits:[{screenIndex:0,blockId:"hero",copy:{title:"Manage orders"}}]}))};
  const result=await proposeNativeLanding(config,"Verified brief","enhance",options);
  assert.equal(result.candidate.hero.title,"Manage orders");
  assert.deepEqual(result.candidate.hero, result.candidate.content.hero);
  assert.deepEqual(result.candidate.hero.primaryCta,config.hero.primaryCta);
  assert.equal(result.publicationAllowed,false);
  await assert.rejects(proposeNativeLanding(config,"Verified brief","redesign",{...options,fetcher:async()=>new Response(JSON.stringify({edits:[{screenIndex:0,blockId:"hero",variant:"split"}]}))}),/unapproved/);
});

test("native redesign permits only explicit design recipe or density changes",async()=>{
  const config=nativeFixture();
  const out=enhanceNativeLanding(config,[{section:"design",recipe:"luxury",density:"airy"}],"redesign");
  assert.equal(out.candidate.design.recipe,"luxury");
  assert.equal(out.candidate.design.density,"airy");
  assert.deepEqual(out.candidate.brand,config.brand);
  assert.deepEqual(out.candidate.content,config.content);
  assert.deepEqual(out.candidate.motion,config.motion);
  for(const mode of ["enhance","convert"])assert.throws(()=>enhanceNativeLanding(config,[{section:"design",recipe:"luxury"}],mode),/redesign/);
  assert.throws(()=>enhanceNativeLanding(config,[{section:"design",recipe:"custom"}],"redesign"),/redesign/);
  const opts={endpoint:"https://openpage.example/api/appfactory-enhance",token:"fixture",fetcher:async()=>Response.json({edits:[{screenIndex:0,blockId:"design",variant:"corporate"}]})};
  const proposed=await proposeNativeLanding(config,"Verified brief","redesign",opts);
  assert.equal(proposed.candidate.design.recipe,"corporate");
  assert.deepEqual(proposed.candidate.brand,config.brand);
  assert.equal(proposed.publicationAllowed,false);
});
