// Read-only first-version target gate. Fixed Studio staging reservation.
// No mutation or release authorization. No automatic adoption of a namesake.
const REPOSITORY="Trigenys/trigenys-studio";
const WORKER="trigenys-studio-staging-api";
const WORKER_ID="12cc1954c77c42a6abba85783de7922a";
const CREATED="2026-12-06T12:03:24.520465Z";
export const STUDIO_WORKER_MARKER_PATH=".appfactory/staging-worker-identity.json";
const fail=():never=>{throw Error("STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED");};
const obj=(v:unknown):Record<string,unknown>=>{
  if(!v||typeof v!=="object"||Array.isArray(v))return fail();
  return v as Record<string,unknown>;
};
const empty=(v:unknown)=>Array.isArray(v)&&v.length===0;
const ensure=(v:unknown)=>{if(!v)fail();};
const expectedMarker={
  schemaVersion:1,provider:"cloudflare-workers",repository:REPOSITORY,
  environment:"staging",workerName:WORKER,workerId:WORKER_ID,createdOn:CREATED,
  state:"created-no-version-deployed",workersDev:false,previewsEnabled:false
};
export function qualifyStudioWorkerMarker(value:unknown){
  const marker=obj(value);
  ensure(Object.keys(marker).length===Object.keys(expectedMarker).length&&
    Object.entries(expectedMarker).every(([k,v])=>Object.hasOwn(marker,k)&&marker[k]===v));
  return {workerId:WORKER_ID,workerName:WORKER};
}
type TargetObservation={
  worker:unknown;versions:unknown;previews:unknown;schedules:unknown;triggers:unknown;domains:unknown;
};
function emptyPage(v:unknown){
  const page=obj(v),info=obj(page.result_info);
  return page.success===true&&empty(page.result)&&info.page===1&&info.count===0&&info.total_count===0;
}
function emptyEnvelope(v:unknown){
  const e=obj(v);
  return e.success===true&&empty(e.result);
}
function onlyVersion(v:unknown,expectedVersionId:string){
  ensure(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(expectedVersionId));
  const page=obj(v),info=obj(page.result_info);
  ensure(page.success===true&&Array.isArray(page.result)&&page.result.length===1&&
    info.page===1&&info.count===1&&info.total_count===1);
  const version=obj((page.result as unknown[])[0]);
  ensure(version.id===expectedVersionId&&version.number===1);
}
function qualifyIsolatedTarget(marker:unknown,observation:TargetObservation,expectedVersionId?:string){
  qualifyStudioWorkerMarker(marker);
  const w=obj(observation.worker),subdomain=obj(w.subdomain),refs=obj(w.references),obs=obj(w.observability);
  ensure(w.id===WORKER_ID&&w.name===WORKER&&w.created_on===CREATED&&w.deployed_on===null);
  ensure(subdomain.enabled===false&&subdomain.previews_enabled===false&&obs.enabled===true);
  const referenceKinds=["workers","domains","dispatch_namespace_outbounds","durable_objects","queues"];
  ensure(Object.keys(refs).length===referenceKinds.length&&referenceKinds.every(k=>empty(refs[k])));
  ensure(emptyPage(observation.previews));
  if(expectedVersionId===undefined)ensure(emptyPage(observation.versions));
  else onlyVersion(observation.versions,expectedVersionId);
  const schedules=obj(observation.schedules);
  ensure(schedules.success===true&&empty(obj(schedules.result).schedules));
  ensure(emptyEnvelope(observation.triggers)&&emptyEnvelope(observation.domains));
  // Zone routes are not read: creating a version attaches none, and a Worker
  // without any deployment serves nothing through one. Stated, never implied.
  return {worker:WORKER,workerId:WORKER_ID,repository:REPOSITORY,environment:"staging" as const,
    zoneRoutesChecked:false as const,deploymentAuthorized:false as const};
}
export function qualifyStudioFirstVersionTarget(marker:unknown,observation:TargetObservation){
  return {...qualifyIsolatedTarget(marker,observation),status:"STUDIO_EMPTY_TARGET_VERIFIED_ONLY" as const,versions:0 as const};
}
export function qualifyStudioUploadedVersionTarget(marker:unknown,observation:TargetObservation,versionId:string){
  return {...qualifyIsolatedTarget(marker,observation,versionId),status:"STUDIO_SINGLE_VERSION_ISOLATED_ONLY" as const,
    versions:1 as const,versionId};
}


/** Fixed read-only provider adapter. Marker must be independently read from
 * the reviewed current Studio main revision. No implicit pagination fallback,
 * no credential forwarding on redirects and no mutation.
 */
export type StudioTargetProvider={accountId:string;apiToken:string;fetcher:typeof fetch;};
export type StudioTargetCheck="MARKER"|"CREDENTIAL"|"WORKER"|"VERSIONS"|"PREVIEWS"|"SCHEDULES"|"TRIGGERS"|"DOMAINS"|"INVENTORY";
export type StudioTargetFailure="DENIED"|"NOT_FOUND"|"RATE_LIMITED"|"PROVIDER_STATUS"|"RESPONSE_INVALID"|"TRANSPORT"|"INVARIANT";
export class StudioTargetReadError extends Error{
  constructor(readonly check:StudioTargetCheck,readonly failure:StudioTargetFailure){
    super("STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED");this.name="StudioTargetReadError";
  }
}
type TargetRead=(check:StudioTargetCheck,path:string)=>Promise<Record<string,unknown>>;
const VERSIONS_PATH="/workers/workers/"+WORKER_ID+"/versions?page=1&per_page=100";
async function withTarget<T>(marker:unknown,env:StudioTargetProvider,use:(read:TargetRead,account:string,inventory:()=>void)=>Promise<T>):Promise<T>{
  let stage:StudioTargetCheck="MARKER";
  try{
    qualifyStudioWorkerMarker(marker);
    stage="CREDENTIAL";
    ensure(/^[a-f0-9]{32}$/.test(env.accountId)&&typeof env.apiToken==="string"&&env.apiToken.trim().length>0);
    const base="https://api.cloudflare.com/client/v4";
    const account="/accounts/"+env.accountId;
    const read:TargetRead=async(check,path)=>{
      stage=check;
      // No fallback or retry with another credential after a refusal.
      let res:Response;
      try{res=await env.fetcher(base+path,{method:"GET",headers:{authorization:"Bearer "+env.apiToken,
        accept:"application/json"},redirect:"manual",signal:AbortSignal.timeout(15000)});}
      catch{throw new StudioTargetReadError(check,"TRANSPORT");}
      if(res.status!==200)throw new StudioTargetReadError(check,
        [401,403].includes(res.status)?"DENIED":res.status===404?"NOT_FOUND":res.status===429?"RATE_LIMITED":"PROVIDER_STATUS");
      if(!res.body)throw new StudioTargetReadError(check,"RESPONSE_INVALID");
      const reader=res.body!.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
      let raw="",size=0;
      try{
        for(;;){
          const {done,value}=await reader.read();
          if(done)break;
          size+=value.length;ensure(size<=1024*1024);
          raw+=decoder.decode(value,{stream:true});
        }
        raw+=decoder.decode();
        const envelope=obj(JSON.parse(raw));ensure(envelope.success===true);return envelope;
      }catch{throw new StudioTargetReadError(check,"RESPONSE_INVALID");}
      finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    };
    return await use(read,account,()=>{stage="INVENTORY";});
  }catch(error){if(error instanceof StudioTargetReadError)throw error;throw new StudioTargetReadError(stage,"INVARIANT");}
}

async function readTarget<T>(marker:unknown,env:StudioTargetProvider,qualify:(observation:TargetObservation)=>T):Promise<T>{
  return withTarget(marker,env,async(read,account,inventory)=>{
    const workerPath=account+"/workers/workers/"+WORKER_ID;
    const worker=(await read("WORKER",workerPath)).result;
    const versions=await read("VERSIONS",account+VERSIONS_PATH);
    const previews=await read("PREVIEWS",workerPath+"/previews?page=1&per_page=100");
    const schedules=await read("SCHEDULES",account+"/workers/scripts/"+WORKER+"/schedules");
    const triggers=await read("TRIGGERS",account+"/builds/workers/"+WORKER_ID+"/triggers");
    const domains=await read("DOMAINS",account+"/workers/domains?service="+WORKER);
    inventory();
    return qualify({worker,versions,previews,schedules,triggers,domains});
  });
}

/** One read each, for the inactive upload only. A Worker without any version has
 * nothing deployed, and creating one with deploy=false changes no route, domain,
 * schedule or subdomain. Neither reads those settings, so neither replaces the
 * complete readers below, which any activation must run first. */
export async function readStudioNoVersion(marker:unknown,env:StudioTargetProvider){
  return withTarget(marker,env,async(read,account)=>{ensure(emptyPage(await read("VERSIONS",account+VERSIONS_PATH)));});
}
export async function readStudioOnlyVersion(marker:unknown,versionId:string,env:StudioTargetProvider){
  return withTarget(marker,env,async(read,account)=>onlyVersion(await read("VERSIONS",account+VERSIONS_PATH),versionId));
}

export async function readStudioFirstVersionTarget(marker:unknown,env:StudioTargetProvider){
  return readTarget(marker,env,observation=>qualifyStudioFirstVersionTarget(marker,observation));
}
export async function readStudioUploadedVersionTarget(marker:unknown,versionId:string,env:StudioTargetProvider){
  return readTarget(marker,env,observation=>qualifyStudioUploadedVersionTarget(marker,observation,versionId));
}
