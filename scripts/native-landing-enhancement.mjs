// Native AppFactory manifest v2 adapter. The manifest stays the source of truth.
import { isDeepStrictEqual } from "node:util";
import { requestLandingEdits } from "./landing-enhancement.mjs";
const record=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const text=x=>typeof x==="string"&&x.trim().length>0;
const allowed={
  hero:["eyebrow","title","subtitle"],
  features:["eyebrow","title"],services:["eyebrow","title"],process:["eyebrow","title"],
  faq:["eyebrow","title"],contact:["eyebrow","title","description"],
  finalCta:["title","subtitle"]
};
const RECIPES=["corporate","luxury","saas"];
const DENSITIES=["airy","balanced"];
const forbidden= x=>/[<>\u0000-\u001f]/u.test(x);
function validate(m){
  if(!record(m)||m.schemaVersion!==2||!record(m.project)||!record(m.content)||
     !record(m.seo)||!record(m.design)||!record(m.brand)||!record(m.motion)||!Array.isArray(m.sections)||
     !record(m.content.hero)||!record(m.content.finalCta)||!record(m.content.features)||
     !isDeepStrictEqual(m.hero,m.content.hero)||!isDeepStrictEqual(m.finalCta,m.content.finalCta)||
     !isDeepStrictEqual(m.features,m.content.features.items)) throw new Error("Invalid native v2 manifest or inconsistent legacy aliases");
}
export function auditNativeLanding(manifest){
  validate(manifest);
  const findings=[];
  const add=(code,severity,detail)=>findings.push({code,severity,detail});
  if(!text(manifest.content.hero.title))add("headline-missing","high","Supply a product-specific headline.");
  else if(manifest.content.hero.title.length>100)add("headline-length","medium","Review headline length.");
  if(!text(manifest.content.hero.subtitle))add("supporting-copy","medium","Clarify audience and outcome.");
  if(/appfactory|generated with|généré avec/i.test(manifest.content.hero.eyebrow??""))add("tooling-copy","medium","Remove generation tooling from customer-facing copy if unrelated to product.");
  if(!text(manifest.content.hero.primaryCta?.href)||manifest.content.hero.primaryCta.href==="#")add("hero-cta","high","Verify primary CTA destination.");
  if(!text(manifest.content.finalCta.href)||manifest.content.finalCta.href==="#")add("final-cta","high","Verify final CTA destination.");
  for(const [field,max] of [["title",70],["description",160]])if(!text(manifest.seo[field])||manifest.seo[field].length>max)add("seo-"+field,"medium","Review SEO "+field+" length.");
  if(manifest.motion.respectReducedMotion!==true)add("reduced-motion","high","Reduced-motion handling must be enabled and verified.");
  return {findings,scope:"static-native-manifest",renderedQA:"NOT RUN",conversionMeasurement:"NOT RUN"};
}
export function enhanceNativeLanding(manifest,edits,mode="enhance"){
  validate(manifest);
  if(!["enhance","redesign","convert"].includes(mode)||!Array.isArray(edits)||edits.length>100)throw new Error("Invalid native edit request");
  const candidate=structuredClone(manifest),seen=new Set();
  for(const edit of edits){
    if(record(edit)&&edit.section==="design"){
      if(mode!=="redesign"||seen.has("design")||Object.keys(edit).some(k=>!["section","recipe","density"].includes(k))||
         (edit.recipe===undefined&&edit.density===undefined)||
         (edit.recipe!==undefined&&!RECIPES.includes(edit.recipe))||(edit.density!==undefined&&!DENSITIES.includes(edit.density)))
        throw new Error("Unsupported native redesign");
      seen.add("design");
      if(edit.recipe!==undefined)candidate.design.recipe=edit.recipe;
      if(edit.density!==undefined)candidate.design.density=edit.density;
      continue;
    }
    if(!record(edit)||Object.keys(edit).some(k=>!["section","copy"].includes(k))||
       !Object.hasOwn(allowed,edit.section)||seen.has(edit.section)||!record(edit.copy)||!record(candidate.content[edit.section]))
      throw new Error("Invalid or duplicate native edit");
    seen.add(edit.section);
    for(const [key,value] of Object.entries(edit.copy)){
      if(!allowed[edit.section].includes(key)||!text(value)||value.length>500||forbidden(value))throw new Error("Unsupported native copy");
      candidate.content[edit.section][key]=value;
    }
  }
  candidate.hero=structuredClone(candidate.content.hero);
  candidate.finalCta=structuredClone(candidate.content.finalCta);
  validate(candidate);
  return {mode,candidate,changed:!isDeepStrictEqual(manifest,candidate),before:auditNativeLanding(manifest),after:auditNativeLanding(candidate),
    requiresReview:true,publicationAllowed:false,evidence:{renderedQA:"NOT RUN",build:"NOT RUN",accessibility:"NOT RUN",performance:"NOT RUN",conversion:"NOT RUN"}};
}

export function buildNativeProposalRequest(manifest,brief,mode="enhance"){
  const audit=auditNativeLanding(manifest);
  if(!["enhance","redesign","convert"].includes(mode)||!text(brief)||brief.length>8000)throw new Error("Invalid proposal brief or mode");
  const targets=Object.entries(allowed).filter(([section])=>record(manifest.content[section])&&manifest.sections.includes(section==="finalCta"?"final-cta":section))
    .map(([section,fields])=>({screenIndex:0,blockId:section,type:section,allowedVariants:[],allowedCopyFields:fields,
      copy:Object.fromEntries(fields.filter(key=>typeof manifest.content[section][key]==="string").map(key=>[key,manifest.content[section][key].slice(0,500)]))}));
  if(mode==="redesign")targets.push({screenIndex:0,blockId:"design",type:"design",variant:manifest.design.recipe,allowedVariants:RECIPES,allowedCopyFields:[],copy:{}});
  const payload={version:1,mode,brief,targets,findings:audit.findings};
  if(JSON.stringify(payload).length>100000)throw new Error("Proposal exceeds bounded request size");
  return payload;
}
export async function proposeNativeLanding(manifest,brief,mode,options){
  const payload=buildNativeProposalRequest(manifest,brief,mode);
  const proposed=await requestLandingEdits(payload,options);
  const edits=proposed.map(edit=>{
    if(record(edit)&&edit.blockId==="design"){
      if(mode!=="redesign"||edit.screenIndex!==0||Object.keys(edit).some(k=>!["screenIndex","blockId","variant"].includes(k))||!RECIPES.includes(edit.variant))throw new Error("Invalid native design proposal");
      return {section:"design",recipe:edit.variant};
    }
    if(!record(edit)||Object.keys(edit).some(k=>!["screenIndex","blockId","copy"].includes(k))||edit.screenIndex!==0||!record(edit.copy))throw new Error("Invalid native model edit");
    return {section:edit.blockId,copy:edit.copy};
  });
  return {...enhanceNativeLanding(manifest,edits,mode),proposalSource:"openpage-ai",proposedEdits:edits};
}
