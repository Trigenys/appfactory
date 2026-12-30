import type { StudioReleasePackage } from "./studio-staging-release-package";

// Fixed staging pilot, internal use only. An upload completion token is
// NOT a deployment authorization; never return it from a public route.
const WORKER="trigenys-studio-staging-api";
const MAX_TOTAL=8*1024*1024;
const MAX_BUCKETS=16;
const MAX_RESPONSE=128*1024;
const MAX_ENTRIES=256;
const TYPES:Readonly<Record<string,string>>=Object.freeze({
  html:"text/html; charset=utf-8",svg:"image/svg+xml",js:"application/javascript",
  css:"text/css; charset=utf-8",woff2:"font/woff2",png:"image/png",
  webp:"image/webp",jpg:"image/jpeg",jpeg:"image/jpeg",ico:"image/x-icon",
});
const REFUSED="STUDIO_RELEASE_ASSETS_UNQUALIFIED";
const fail=():never=>{throw Error(REFUSED);};
/** Where the exchange stopped: fixed names and numbers only, never a provider value. */
const refuse=(at:string):never=>{throw Error(REFUSED+"_"+at);};
const ensure=(value:unknown)=>{if(!value)fail();};
const record=(v:unknown):Record<string,unknown>=>{
  if(!v||typeof v!=="object"||Array.isArray(v))return fail();
  return v as Record<string,unknown>;
};
const hex=(bytes:ArrayBuffer)=>Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
function base64(bytes:Uint8Array):string{
  let binary="";
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}
const PATH=/^(?:index\.html|favicon\.svg|assets\/[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:js|css|woff2|svg|png|webp|jpg|jpeg|ico)|brand-logos\/[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:svg|png|webp))$/;
type Asset={hash:string;size:number;mime:string;encoded:string};
type Manifest=Record<string,{hash:string;size:number}>;
/** Provider hash convention: SHA-256(base64 bytes + extension), first 32 hex.
 * Keep full artifact digest verification upstream. Same bytes with different
 * MIME types must not be deduplicated as the same served asset.
 */
export async function planStudioAssets(pkg:StudioReleasePackage){
  const manifest:Manifest=Object.create(null);
  const byHash=new Map<string,Asset>();
  ensure(pkg.assets.size>0&&pkg.assets.size<=MAX_ENTRIES&&pkg.assets.has("index.html"));
  let total=0;
  for(const [path,bytes] of [...pkg.assets].sort(([a],[b])=>a<b?-1:a>b?1:0)){
    ensure(PATH.test(path)&&bytes.length>0&&bytes.length<=5*1024*1024);
    total+=bytes.length;ensure(total<=MAX_TOTAL);
    const ext=path.slice(path.lastIndexOf(".")+1),mime=TYPES[ext];
    ensure(typeof mime==="string");
    const encoded=base64(bytes);
    const hash=hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(encoded+ext))).slice(0,32);
    const prior=byHash.get(hash);
    if(prior)ensure(prior.encoded===encoded&&prior.mime===mime&&prior.size===bytes.length);
    else byHash.set(hash,{hash,size:bytes.length,mime:mime!,encoded});
    manifest["/"+path]={hash,size:bytes.length};
  }
  return {manifest,byHash,total};
}

function parseBuckets(raw:unknown,known:ReadonlyMap<string,Asset>):string[][]{
  if(!Array.isArray(raw)||raw.length>MAX_BUCKETS)
    return refuse(Array.isArray(raw)?"BUCKETS_"+raw.length:"BUCKETS_SHAPE");
  const used=new Set<string>();
  const result:string[][]=[];
  for(const bucket of raw){
    if(!Array.isArray(bucket)||bucket.length===0||bucket.length>known.size)return fail();
    const validated:string[]=[];
    for(const hash of bucket){
      if(typeof hash!=="string"||!known.has(hash)||used.has(hash))return fail();
      used.add(hash);validated.push(hash);
    }
    result.push(validated);
  }
  return result;
}
async function responseBody(response:Response,expected:readonly number[],at:string){
  if(!expected.includes(response.status)||response.body===null)return refuse(at+"_HTTP_"+response.status);
  const reader=response.body!.getReader();
  const decoder=new TextDecoder("utf-8",{fatal:true});
  let size=0,raw="";
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.length;ensure(size<=MAX_RESPONSE);
      raw+=decoder.decode(value,{stream:true});
    }
    raw+=decoder.decode();
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  const parsed=record(JSON.parse(raw));
  if(parsed.success!==true)return refuse(at+"_NOT_SUCCESSFUL");
  return parsed;
}
function token(value:unknown):string{
  if(typeof value!=="string"||value.length>16384||
     !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value))return fail();
  return value;
}

/** Requires prior fixed-target release authorization and durable claim in caller.
 * Only uploads the already validated assets, never a Worker version or deployment.
 * No retries after uncertain provider effects. No token, body or URL in errors.
 */
export async function uploadStudioAssets(pkg:StudioReleasePackage,env:{
  accountId:string;apiToken:string;fetcher:typeof fetch;
}){
  let at="PLAN";
  try{
    ensure(/^[a-f0-9]{32}$/.test(env.accountId)&&env.apiToken.length>0);
    const plan=await planStudioAssets(pkg);
    const base="https://api.cloudflare.com/client/v4/accounts/"+env.accountId+"/workers";
    at="SESSION";
    const session=record((await responseBody(await env.fetcher(base+"/scripts/"+WORKER+"/assets-upload-session",{
      method:"POST",headers:{authorization:"Bearer "+env.apiToken,"content-type":"application/json"},
      body:JSON.stringify({manifest:plan.manifest}),redirect:"manual",signal:AbortSignal.timeout(20000)
    }),[200,201],at)).result);
    const buckets=parseBuckets(session.buckets,plan.byHash);
    const uploadJwt=token(session.jwt);
    let completion=buckets.length===0?uploadJwt:undefined;
    for(let i=0;i<buckets.length;i++){
      const body=new FormData();
      for(const hash of buckets[i]!){
        const asset=plan.byHash.get(hash)!;
        body.append(hash,new Blob([asset.encoded],{type:asset.mime}),hash);
      }
      const last=i===buckets.length-1;
      // Provider contract: 202 with an empty result for every bucket but the last,
      // then 201 with the completion token.
      at="BUCKET_"+(i+1)+"_OF_"+buckets.length;
      const uploaded=await responseBody(await env.fetcher(base+"/assets/upload?base64=true",{
        method:"POST",headers:{authorization:"Bearer "+uploadJwt},body,
        redirect:"manual",signal:AbortSignal.timeout(30000)
      }),last?[201]:[200,202],at);
      if(last)completion=token(record(uploaded.result).jwt);
    }
    if(!completion)return fail();
    return {completion,assetCount:Object.keys(plan.manifest).length,bytes:plan.total};
  }catch(error){
    const {name,message}=error as {name?:unknown;message?:unknown};
    if(name==="TimeoutError")return refuse(at+"_TIMEOUT");
    if(typeof message==="string"&&/^STUDIO_RELEASE_ASSETS_UNQUALIFIED_[A-Z0-9_]{1,60}$/.test(message))throw error;
    return refuse(at);
  }
}
