import type { Env } from "../types";

const LIMIT = 100_000;
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const keys = (v: Record<string,unknown>, allowed: string[]) => Object.keys(v).every(k=>allowed.includes(k));
const tokenList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 20 && v.every(x=>typeof x==="string" && /^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(x)) && new Set(v).size===v.length;

async function boundedJson(message: Request | Response): Promise<unknown> {
  const reader=message.body?.getReader();
  if(!reader) throw new Error("Missing body");
  let size=0;
  let raw="";
  const decoder=new TextDecoder("utf-8",{fatal:true});
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.byteLength;
      if(size>LIMIT){await reader.cancel();throw new Error("Oversized body");}
      raw+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(raw+decoder.decode());
  } finally {reader.releaseLock();}
}

interface Target {screenIndex:number;blockId:string;allowedVariants:string[];allowedCopyFields:string[]}
function validateProposal(raw: unknown): Map<string,Target> {
  if(!record(raw)||!keys(raw,["version","mode","brief","targets","findings"])||raw.version!==1||
    typeof raw.mode!=="string"||!["enhance","redesign","convert"].includes(raw.mode)||!text(raw.brief,8000)||
    !Array.isArray(raw.targets)||raw.targets.length>100||!Array.isArray(raw.findings)||raw.findings.length>300)
    throw new Error("Invalid proposal");
  const targets=new Map<string,Target>();
  for(const t of raw.targets){
    if(!record(t)||!keys(t,["screenIndex","blockId","type","variant","allowedVariants","allowedCopyFields","copy"])||
       typeof t.screenIndex!=="number"||!Number.isInteger(t.screenIndex)||t.screenIndex<0||t.screenIndex>100||
       !text(t.blockId,200)||!text(t.type,50)||!tokenList(t.allowedVariants)||!tokenList(t.allowedCopyFields)||
       (raw.mode==="convert"&&t.allowedVariants.length!==0)||!record(t.copy)||
       !keys(t.copy,t.allowedCopyFields)||Object.values(t.copy).some(v=>typeof v!=="string"||v.length>500))
      throw new Error("Invalid target");
    const id=JSON.stringify([t.screenIndex,t.blockId]);
    if(targets.has(id))throw new Error("Duplicate target");
    targets.set(id,{screenIndex:t.screenIndex,blockId:t.blockId,allowedVariants:t.allowedVariants,allowedCopyFields:t.allowedCopyFields});
  }
  for(const f of raw.findings){
    if(!record(f)||!keys(f,["code","severity","blockId","screenIndex","detail"])||
       !text(f.code,100)||!text(f.severity,20)||!text(f.detail,1000)||
       (f.blockId!==undefined&&f.blockId!==null&&!text(f.blockId,200))||
       (f.screenIndex!==undefined&&(typeof f.screenIndex!=="number"||!Number.isInteger(f.screenIndex))))
      throw new Error("Invalid finding");
  }
  return targets;
}
function validateEdits(raw:unknown,targets:Map<string,Target>):unknown[] {
  if(!record(raw)||!keys(raw,["edits"])||!Array.isArray(raw.edits)||raw.edits.length>100)throw new Error("Invalid response");
  const seen=new Set<string>();
  for(const e of raw.edits){
    if(!record(e)||!keys(e,["screenIndex","blockId","variant","copy"]))throw new Error("Invalid edit");
    const id=JSON.stringify([e.screenIndex,e.blockId]),t=targets.get(id);
    if(!t||seen.has(id))throw new Error("Unknown or duplicate edit");
    seen.add(id);
    if(e.variant!==undefined&&(typeof e.variant!=="string"||!t.allowedVariants.includes(e.variant)))throw new Error("Invalid variant");
    if(e.copy!==undefined&&(!record(e.copy)||!keys(e.copy,t.allowedCopyFields)||Object.values(e.copy).some(v=>!text(v,500)||/[<>\u0000-\u001f]/u.test(v))))throw new Error("Invalid copy");
    if(e.variant===undefined&&e.copy===undefined)throw new Error("Empty edit");
  }
  return raw.edits;
}
function response(body:unknown,status:number):Response{
  return new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
}

/** Authenticated by the central OIDC router before invocation; never publishes or writes. */
export async function handleLandingProposal(request:Request,env:Env,fetcher:typeof fetch=fetch):Promise<Response>{
  let payload:unknown,targets:Map<string,Target>;
  try{payload=await boundedJson(request);targets=validateProposal(payload);}
  catch{return response({error:"INVALID_LANDING_PROPOSAL"},400);}
  let endpoint:URL;
  const secret=env.OPENPAGE_API_TOKEN?.trim();
  try{
    if(!secret||!env.OPENPAGE_GENERATOR_URL?.trim())throw new Error("Not configured");
    const configured=new URL(env.OPENPAGE_GENERATOR_URL);
    if(configured.protocol!=="https:"||configured.username||configured.password||configured.search||configured.hash)throw new Error("Invalid endpoint");
    endpoint=new URL("/api/appfactory-enhance",configured.origin);
  }catch{return response({error:"LANDING_PROPOSAL_NOT_CONFIGURED"},503);}
  try{
    const upstream=await fetcher(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(65000),headers:{"content-type":"application/json",authorization:"Bearer "+secret},body:JSON.stringify(payload)});
    if(!upstream.ok)return response({error:"LANDING_PROPOSAL_UPSTREAM_FAILED"},502);
    return response({edits:validateEdits(await boundedJson(upstream),targets)},200);
  }catch{return response({error:"LANDING_PROPOSAL_UPSTREAM_FAILED"},502);}
}
