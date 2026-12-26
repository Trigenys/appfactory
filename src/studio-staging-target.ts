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
type WorkerObservation={
  worker:unknown;versions:unknown;previews:unknown;schedules:unknown;triggers:unknown;domains:unknown;
};
type TargetObservation=WorkerObservation&{
  zoneInventoryComplete:boolean;matchingRoutes:unknown;
};
function emptyPage(v:unknown){
  const page=obj(v),info=obj(page.result_info);
  return page.success===true&&empty(page.result)&&info.page===1&&info.count===0&&info.total_count===0;
}
function emptyEnvelope(v:unknown){
  const e=obj(v);
  return e.success===true&&empty(e.result);
}
function qualifyUnexposedWorker(marker:unknown,observation:WorkerObservation,expectedVersionId?:string){
  qualifyStudioWorkerMarker(marker);
  const w=obj(observation.worker),subdomain=obj(w.subdomain),refs=obj(w.references),obs=obj(w.observability);
  ensure(w.id===WORKER_ID&&w.name===WORKER&&w.created_on===CREATED&&w.deployed_on===null);
  ensure(subdomain.enabled===false&&subdomain.previews_enabled===false&&obs.enabled===true);
  const referenceKinds=["workers","domains","dispatch_namespace_outbounds","durable_objects","queues"];
  ensure(Object.keys(refs).length===referenceKinds.length&&referenceKinds.every(k=>empty(refs[k])));
  ensure(emptyPage(observation.previews));
  if(expectedVersionId===undefined)ensure(emptyPage(observation.versions));
  else{
    ensure(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(expectedVersionId));
    const page=obj(observation.versions),info=obj(page.result_info);
    ensure(page.success===true&&Array.isArray(page.result)&&page.result.length===1&&
      info.page===1&&info.count===1&&info.total_count===1);
    const version=obj((page.result as unknown[])[0]);
    ensure(version.id===expectedVersionId&&version.number===1);
  }
  const schedules=obj(observation.schedules);
  ensure(schedules.success===true&&empty(obj(schedules.result).schedules));
  ensure(emptyEnvelope(observation.triggers)&&emptyEnvelope(observation.domains));
}
function qualifyIsolatedTarget(marker:unknown,observation:TargetObservation,expectedVersionId?:string){
  qualifyUnexposedWorker(marker,observation,expectedVersionId);
  ensure(observation.zoneInventoryComplete===true&&observation.matchingRoutes===0);
  return {worker:WORKER,workerId:WORKER_ID,repository:REPOSITORY,environment:"staging" as const,
    publicIngressVerifiedAbsent:true as const,deploymentAuthorized:false as const};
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
export type StudioTargetProvider={accountId:string;apiToken:string;routesReadToken:string;fetcher:typeof fetch;};
export type StudioTargetCheck="MARKER"|"CREDENTIAL"|"WORKER"|"VERSIONS"|"PREVIEWS"|"SCHEDULES"|"TRIGGERS"|"DOMAINS"|"ZONES"|"ROUTES"|"INVENTORY"|"RECHECK";
export type StudioTargetFailure="DENIED"|"NOT_FOUND"|"RATE_LIMITED"|"PROVIDER_STATUS"|"RESPONSE_INVALID"|"TRANSPORT"|"INVARIANT";
export class StudioTargetReadError extends Error{
  constructor(readonly check:StudioTargetCheck,readonly failure:StudioTargetFailure){
    super("STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED");this.name="StudioTargetReadError";
  }
}
async function readTarget<T>(marker:unknown,env:StudioTargetProvider,routes:boolean,qualify:(observation:TargetObservation)=>T):Promise<T>{
  let stage:StudioTargetCheck="MARKER";
  try{
    qualifyStudioWorkerMarker(marker);
    stage="CREDENTIAL";
    ensure(/^[a-f0-9]{32}$/.test(env.accountId)&&typeof env.apiToken==="string"&&env.apiToken.trim().length>0&&typeof env.routesReadToken==="string"&&env.routesReadToken.trim().length>0);
    const base="https://api.cloudflare.com/client/v4";
    const account="/accounts/"+env.accountId;
    async function read(check:StudioTargetCheck,path:string){
      stage=check;
      // Only fixed, read-only zone route inventory uses the configured resource identity.
      // No fallback or retry with another credential after a refusal.
      const credential=check==="ROUTES"?env.routesReadToken:env.apiToken;
      let res:Response;
      try{res=await env.fetcher(base+path,{method:"GET",headers:{authorization:"Bearer "+credential,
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
    }
    const workerPath=account+"/workers/workers/"+WORKER_ID;
    const worker=(await read("WORKER",workerPath)).result;
    const versions=await read("VERSIONS",workerPath+"/versions?page=1&per_page=100");
    const previews=await read("PREVIEWS",workerPath+"/previews?page=1&per_page=100");
    const schedules=await read("SCHEDULES",account+"/workers/scripts/"+WORKER+"/schedules");
    const triggers=await read("TRIGGERS",account+"/builds/workers/"+WORKER_ID+"/triggers");
    const domains=await read("DOMAINS",account+"/workers/domains?service="+WORKER);
    let matchingRoutes=0;
    if(routes){
    const zones=await read("ZONES","/zones?account.id="+env.accountId+"&page=1&per_page=50");
    const zi=obj(zones.result_info);
    if(!Array.isArray(zones.result)||zones.result.length>20||
        zi.page!==1||zi.count!==zones.result.length||zi.total_count!==zones.result.length)return fail();
    const seen=new Set<string>();
    for(const entry of zones.result){
      const zone=obj(entry);
      if(typeof zone.id!=="string"||!/^[a-f0-9]{32}$/.test(zone.id)||seen.has(zone.id))return fail();
      seen.add(zone.id);
      const result=await read("ROUTES","/zones/"+zone.id+"/workers/routes");
      if(!Array.isArray(result.result))return fail();
      if(result.result_info!==undefined){
        const info=obj(result.result_info);
        ensure(info.page===1&&info.count===result.result.length&&info.total_count===result.result.length);
      }
      for(const row of result.result){
        const route=obj(row);
        if(route.script===WORKER)matchingRoutes++;
      }
    }
    }
    const observation={worker,versions,previews,schedules,triggers,domains,
      zoneInventoryComplete:routes,matchingRoutes};
    stage="INVENTORY";
    qualify(observation);
    // Re-read Worker identity/exposure after the independent inventory reads.
    const last=(await read("RECHECK",workerPath)).result;
    return qualify({...observation,worker:last});
  }catch(error){if(error instanceof StudioTargetReadError)throw error;throw new StudioTargetReadError(stage,"INVARIANT");}
}

export async function readStudioFirstVersionTarget(marker:unknown,env:StudioTargetProvider){
  return readTarget(marker,env,true,observation=>qualifyStudioFirstVersionTarget(marker,observation));
}
/** Short second look at a target that already passed the full gate in this same
 * upload: Worker, versions, previews, schedules, triggers and domains, without
 * the per-zone route inventory. It therefore never states that public ingress
 * is absent, and cannot stand in for the full gate. */
export async function readStudioTargetRecheck(marker:unknown,env:StudioTargetProvider){
  return readTarget(marker,env,false,observation=>{
    qualifyUnexposedWorker(marker,observation);
    return {status:"STUDIO_EMPTY_WORKER_RECHECKED_ONLY" as const,worker:WORKER,workerId:WORKER_ID,versions:0 as const,
      zoneRoutesChecked:false as const,deploymentAuthorized:false as const};
  });
}
export async function readStudioUploadedVersionTarget(marker:unknown,versionId:string,env:StudioTargetProvider){
  return readTarget(marker,env,true,observation=>qualifyStudioUploadedVersionTarget(marker,observation,versionId));
}
