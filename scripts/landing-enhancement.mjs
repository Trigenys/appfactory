// Offline, JSON-first landing audit and bounded enhancement. No network or third-party execution.
import { isDeepStrictEqual } from "node:util";

const VARIANTS = {
  navbar:["default","centered"],hero:["centered","split","gradient","minimal"],
  features:["grid","list","alternating"],pricing:["simple","comparison"],cta:["simple","split"],
  footer:["simple","multi-column","minimal"],testimonials:["cards","carousel","spotlight"],
  stats:["grid","bar","counter"],faq:["accordion"],team:["grid"],contact:["form"],
  newsletter:["simple"],logocloud:["default"],content:["prose","columns","highlight"],
  image:["hero-image","side-by-side","grid"],video:["youtube","vimeo"],gallery:["grid","masonry"],
  divider:["line","space","dots"],banner:["ribbon","bar"]
};
const TEXT = {
  hero:["headline","subheadline"],features:["title","subtitle"],
  cta:["headline","subheadline"],faq:["title"],contact:["title","subtitle"]
};
const RECORD = x => x !== null && typeof x === "object" && !Array.isArray(x);
const text = x => typeof x === "string" && x.trim().length > 0;
const supported = (map,key) => Object.hasOwn(map,key);
const safeText = x => text(x) && x.length <= 500 && !/[<>\u0000-\u001f]/u.test(x);
const finding = (code,severity,blockId,detail) => ({code,severity,blockId,detail});
const screens = config => [{path:"/",blocks:config.blocks},...(config.pages ?? [])];

function validate(config) {
  if (!RECORD(config) || !Array.isArray(config.blocks) || !config.blocks.length ||
      (config.pages !== undefined && !Array.isArray(config.pages))) throw new Error("Invalid OpenPage configuration");
  const pages = config.pages ?? [];
  if (pages.some(p => !RECORD(p) || !text(p.path) || !Array.isArray(p.blocks))) throw new Error("Invalid page");
  for (const screen of screens(config)) {
    const ids = new Set();
    for (const b of screen.blocks) {
      if (!RECORD(b) || !text(b.id) || ids.has(b.id) || !supported(VARIANTS,b.type) ||
          !VARIANTS[b.type].includes(b.variant) || !RECORD(b.props)) throw new Error("Invalid or duplicate block");
      ids.add(b.id);
    }
  }
}

export function auditLanding(config) {
  validate(config);
  const findings = [];
  for (const [screenIndex,screen] of screens(config).entries()) {
    const add = (code,severity,blockId,detail) => findings.push({...finding(code,severity,blockId,detail),screenIndex,path:screen.path});
    const heroes = screen.blocks.filter(b=>b.type==="hero");
    if (heroes.length !== 1) add("hero-count","high",null,"Expected one clear hero per landing route.");
    for (const b of heroes) {
      if (!text(b.props.headline)) add("headline-missing","high",b.id,"Supply a verified product value proposition.");
      else if (b.props.headline.trim().length > 100) add("headline-length","medium",b.id,"Review headline for scanability.");
      if (!text(b.props.subheadline)) add("supporting-copy","medium",b.id,"Explain who the product helps and how.");
      if (!text(b.props.primaryCta) || !text(b.props.primaryCtaUrl)) add("hero-cta","high",b.id,"Verify a visible CTA and its real destination.");
    }
    if (!screen.blocks.some(b=>["cta","contact"].includes(b.type))) add("conversion-section","medium",null,"Review the closing conversion path.");
    for (const b of screen.blocks) {
      if (["stats","pricing","testimonials","logocloud"].includes(b.type)) add("proof-review","review",b.id,"Verify existing claims and permissions; never fabricate evidence.");
      if (b.type==="features" && Array.isArray(b.props.items) && b.props.items.length > 6) add("feature-density","medium",b.id,"Review grouping and visual hierarchy.");
    }
  }
  return {findings,scope:"static-configuration",renderedQA:"NOT RUN",conversionMeasurement:"NOT RUN"};
}

// A candidate is a reviewed list of explicit edits, not arbitrary JSON or executable instructions.
// Text edits require human approval before use; they never alter links, identity, pricing or evidence blocks.
export function enhanceLanding(config, edits, mode="enhance") {
  validate(config);
  if (!["enhance","redesign","convert"].includes(mode) || !Array.isArray(edits) || edits.length > 100) throw new Error("Invalid enhancement request");
  const candidate = structuredClone(config);
  const seen = new Set();
  for (const edit of edits) {
    if (!RECORD(edit) || Object.keys(edit).some(k=>!["screenIndex","blockId","variant","copy"].includes(k)) ||
        !Number.isInteger(edit.screenIndex) || edit.screenIndex < 0 || !text(edit.blockId)) throw new Error("Invalid edit");
    const key = JSON.stringify([edit.screenIndex,edit.blockId]);
    if (seen.has(key)) throw new Error("Duplicate edit");
    seen.add(key);
    const block = screens(candidate)[edit.screenIndex]?.blocks.find(b=>b.id===edit.blockId);
    if (!block) throw new Error("Unknown block");
    if (edit.variant !== undefined) {
      if (mode==="convert" || !VARIANTS[block.type].includes(edit.variant)) throw new Error("Unsupported variant change");
      block.variant=edit.variant;
    }
    if (edit.copy !== undefined) {
      if (!RECORD(edit.copy) || !supported(TEXT,block.type) ||
          Object.entries(edit.copy).some(([k,v])=>!TEXT[block.type].includes(k) || !safeText(v))) throw new Error("Unsupported copy change");
      Object.assign(block.props,edit.copy);
    }
  }
  validate(candidate);
  return {mode,candidate,changed:!isDeepStrictEqual(config,candidate),before:auditLanding(config),
    after:auditLanding(candidate),publicationAllowed:false,requiresReview:true,
    evidence:{renderedQA:"NOT RUN",build:"NOT RUN",accessibility:"NOT RUN",performance:"NOT RUN",conversion:"NOT RUN"}};
}

/** Send only editable text and variant metadata, never complete configs or credentials. */
export function buildProposalRequest(config, brief, mode="enhance") {
  const audit = auditLanding(config);
  if (!["enhance","redesign","convert"].includes(mode) || !text(brief) || brief.length > 8000) throw new Error("Invalid proposal brief or mode");
  const targets = [];
  for (const [screenIndex,screen] of screens(config).entries()) {
    for (const b of screen.blocks) {
      // Proof, forms, navigation and media variants are not delegated to AI.
      if (!supported(TEXT,b.type)) continue;
      const fields = TEXT[b.type];
      targets.push({screenIndex,blockId:b.id,type:b.type,variant:b.variant,
        allowedVariants:mode==="convert" ? [] : VARIANTS[b.type],
        allowedCopyFields:fields,
        copy:Object.fromEntries(fields.filter(k=>typeof b.props[k]==="string").map(k=>[k,b.props[k].slice(0,500)]))});
    }
  }
  const payload = {version:1,mode,brief,targets,findings:audit.findings.map(({code,severity,blockId,screenIndex,detail})=>({code,severity,blockId,screenIndex,detail}))};
  if (targets.length > 100 || JSON.stringify(payload).length > 100000) throw new Error("Proposal exceeds bounded request size");
  return payload;
}

export async function requestLandingEdits(payload,{endpoint,token,fetcher=fetch}={}) {
  const url = new URL(endpoint);
  if (url.protocol!=="https:" || url.username || url.password || url.search || url.hash ||
      !["/api/appfactory-enhance","/engines/landing/propose"].includes(url.pathname) || !text(token)) throw new Error("A trusted HTTPS enhancement endpoint and token are required");
  const response=await fetcher(url,{method:"POST",redirect:"error",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
    body:JSON.stringify(payload),signal:AbortSignal.timeout(65000)});
  if (!response.ok) throw new Error("Landing proposal failed (HTTP "+response.status+")");
  const raw=await response.text();
  if (raw.length>100000) throw new Error("Oversized model proposal");
  const result=JSON.parse(raw);
  if (!RECORD(result) || Object.keys(result).length!==1 || !Array.isArray(result.edits)) throw new Error("Invalid model proposal");
  for (const edit of result.edits) {
    const target=payload.targets.find(t=>t.screenIndex===edit?.screenIndex&&t.blockId===edit?.blockId);
    if (!target || (edit.variant!==undefined&&!target.allowedVariants.includes(edit.variant))) throw new Error("Model proposed unapproved target or variant");
  }
  return result.edits;
}

export async function proposeLanding(config,brief,mode,options) {
  const payload=buildProposalRequest(config,brief,mode);
  const edits=await requestLandingEdits(payload,options);
  return {...enhanceLanding(config,edits,mode),proposalSource:"openpage-ai",proposedEdits:edits};
}
