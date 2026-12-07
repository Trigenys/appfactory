import type { assembleStudioFirstVersion } from "./studio-first-version-assembly";

type Assembly=Awaited<ReturnType<typeof assembleStudioFirstVersion>>;
const WORKER_ID="12cc1954c77c42a6abba85783de7922a";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fail=():never=>{throw Error("STUDIO_VERSION_PROVIDER_UNQUALIFIED");};
const obj=(v:unknown):Record<string,unknown>=>{
  if(!v||typeof v!=="object"||Array.isArray(v))return fail();
  return v as Record<string,unknown>;
};
const ensure=(v:unknown)=>{if(!v)fail();};
const hash=async(bytes:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer)),n=>n.toString(16).padStart(2,"0")).join("");
function b64(bytes:Uint8Array){
  // Standard native byte encoder avoids constructing a binary string the size
  // of the module. Feature detection also keeps older Node fixture runners working.
  const native=(bytes as Uint8Array & {toBase64?:()=>string}).toBase64;
  if(typeof native==="function")return native.call(bytes);
  const parts:string[]=[];
  // Multiple of three: only the last chunk can contain Base64 padding.
  for(let i=0;i<bytes.length;i+=6144)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i,i+6144))));
  return parts.join("");
}
/** Shared encoding for the actual provider payload and read-only runtime probe. */
export function encodeStudioVersionModules(module:Uint8Array,map:Uint8Array){
  ensure(module.length>0&&module.length<=8*1024*1024&&map.length>0&&map.length<=16*1024*1024);
  return [{name:"index.js",content_type:"application/javascript+module",content_base64:b64(module)},
    {name:"index.js.map",content_type:"application/source-map",content_base64:b64(map)}];
}
function decode(value:unknown){
  if(typeof value!=="string"||value.length>12*1024*1024||value.length%4!==0||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value))return fail();
  const native=(Uint8Array as typeof Uint8Array & {fromBase64?:(s:string)=>Uint8Array}).fromBase64;
  if(typeof native==="function")return native.call(Uint8Array,value);
  return Uint8Array.from(atob(value),c=>c.charCodeAt(0));
}
function same(a:unknown,b:unknown):boolean{
  if(a===b)return true;
  if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>same(v,b[i]));
  if(!a||!b||typeof a!=="object"||typeof b!=="object")return false;
  const x=obj(a),y=obj(b);
  return Object.keys(x).length===Object.keys(y).length&&Object.keys(x).every(k=>Object.hasOwn(y,k)&&same(x[k],y[k]));
}
function bindingInventory(expected:Assembly["plan"]["version"]["bindings"],actual:unknown){
  if(!Array.isArray(actual)||actual.length!==expected.length)return fail();
  const byName=new Map<string,Record<string,unknown>>();
  for(const raw of actual){
    const row=obj(raw);
    if(typeof row.name!=="string"||byName.has(row.name))return fail();
    byName.set(row.name,row);
  }
  for(const binding of expected){
    const found=byName.get(binding.name);
    // Compare every expected field; reject unknown bindings and duplicates.
    ensure(found&&Object.entries(binding).every(([key,value])=>same(found[key],value)));
  }
}

/** Internal adapter for the immutable reserved Worker ID. Never call it without
 * separate release authority, a durable claim and freshly rechecked isolation.
 * No route, retry or traffic deployment is provided by this module.
 */
export async function uploadStudioIsolatedVersion(
  assembled:Assembly,completion:string,env:{accountId:string;apiToken:string;fetcher:typeof fetch}
){
  try{
    ensure(assembled.status==="STUDIO_FIRST_VERSION_ASSEMBLED_ONLY"&&
      assembled.repository==="Trigenys/trigenys-studio"&&assembled.worker==="trigenys-studio-staging-api"&&
      assembled.deploymentAuthorized===false&&assembled.publicIngressAuthorized===false&&
      assembled.liveBindingsVerified===false&&/^[a-f0-9]{40}$/.test(assembled.revision)&&
      /^[a-f0-9]{64}$/.test(assembled.archiveSha256)&&/^[a-f0-9]{64}$/.test(assembled.configSha256)&&
      /^[a-f0-9]{32}$/.test(env.accountId)&&env.apiToken.length>0&&
      typeof completion==="string"&&completion.length<=16384&&
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(completion));
    const plan=structuredClone(assembled.plan),revision=assembled.revision;
    const intent={workerId:WORKER_ID,revision,archiveSha256:assembled.archiveSha256,configSha256:assembled.configSha256};
    const module=Uint8Array.from(assembled.package.module),map=Uint8Array.from(assembled.package.sourceMap);
    ensure(plan.status==="STUDIO_VERSION_PLAN_ONLY"&&plan.revision===revision&&
      plan.worker===assembled.worker&&plan.repository===assembled.repository&&plan.environment==="staging"&&
      plan.configSha256===intent.configSha256&&plan.deploymentAuthorized===false&&plan.liveBindingsVerified===false&&
      same(plan.workerSettings,{observability:{enabled:true},workersDev:false,previewsEnabled:false})&&
      same(plan.ingress,{routes:[],customDomains:[],schedules:[],buildTriggers:[]})&&
      module.length>0&&module.length<=8*1024*1024&&map.length>0&&map.length<=16*1024*1024);
    const moduleHash=await hash(module);
    ensure(moduleHash===assembled.moduleSha256&&await hash(map)===assembled.sourceMapSha256);
    const v=plan.version;
    // Explicit projection; the Beta ID-based API uses JSON, not the name-based multipart API.
    const body={main_module:v.main_module,compatibility_date:v.compatibility_date,
      compatibility_flags:v.compatibility_flags,annotations:v.annotations,bindings:v.bindings,
      assets:{config:v.assets.config,jwt:completion},
      modules:encodeStudioVersionModules(module,map)};
    const path="https://api.cloudflare.com/client/v4/accounts/"+env.accountId+"/workers/workers/"+WORKER_ID+"/versions";
    async function request(url:string,method:"POST"|"GET",payload?:unknown){
      const response=await env.fetcher(url,{method,headers:{authorization:"Bearer "+env.apiToken,
        accept:"application/json",...(method==="POST"?{"content-type":"application/json"}:{})},
        ...(payload!==undefined?{body:JSON.stringify(payload)}:{}),redirect:"manual",signal:AbortSignal.timeout(60000)});
      ensure((method==="POST"?[200,201].includes(response.status):response.status===200)&&response.body!==null);
      const reader=response.body!.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
      let size=0,raw="";
      try{
        for(;;){const {done,value}=await reader.read();if(done)break;
          size+=value.length;ensure(size<=16*1024*1024);raw+=decoder.decode(value,{stream:true});}
        raw+=decoder.decode();
      }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
      const envelope=obj(JSON.parse(raw));
      ensure(envelope.success===true);
      return obj(envelope.result);
    }
    const created=await request(path+"?deploy=false","POST",body);
    if(typeof created.id!=="string"||!UUID.test(created.id))return fail();
    const versionId=created.id;
    const observed=await request(path+"/"+versionId+"?include=modules","GET");
    ensure(observed.id===versionId&&observed.number===1&&observed.main_module===v.main_module&&
      observed.compatibility_date===v.compatibility_date&&same(observed.compatibility_flags,v.compatibility_flags)&&
      Array.isArray(observed.urls)&&observed.urls.length===0);
    const annotations=obj(observed.annotations);
    ensure(Object.entries(v.annotations).every(([k,value])=>annotations[k]===value));
    bindingInventory(v.bindings,observed.bindings);
    const assetConfig=obj(obj(observed.assets).config);
    ensure(Object.entries(v.assets.config).every(([k,value])=>same(assetConfig[k],value)));
    if(!Array.isArray(observed.modules)||observed.modules.length!==1)return fail();
    const actual=obj(observed.modules[0]);
    ensure(actual.name==="index.js"&&actual.content_type==="application/javascript+module"&&
      await hash(decode(actual.content_base64))===moduleHash);
    // Source maps can be normalized by Cloudflare; original bytes were hashed before upload.
    // Asset routing metadata is checked here, not served asset contents or live binding connectivity.
    return {...intent,versionId,versionMetadataVerified:true as const,moduleBytesVerified:true as const,
      deploymentAuthorized:false as const,liveBindingsVerified:false as const};
  }catch{return fail();}
}
