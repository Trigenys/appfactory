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
  worker:unknown;versions:unknown;previews:unknown;schedules:unknown;triggers:unknown;
  domains:unknown;zoneInventoryComplete:boolean;matchingRoutes:unknown;
};
function emptyPage(v:unknown){
  const page=obj(v),info=obj(page.result_info);
  return page.success===true&&empty(page.result)&&info.page===1&&info.count===0&&info.total_count===0;
}
function emptyEnvelope(v:unknown){
  const e=obj(v);
  return e.success===true&&empty(e.result);
}
export function qualifyStudioFirstVersionTarget(marker:unknown,observation:TargetObservation){
  qualifyStudioWorkerMarker(marker);
  const w=obj(observation.worker),subdomain=obj(w.subdomain),refs=obj(w.references),obs=obj(w.observability);
  ensure(w.id===WORKER_ID&&w.name===WORKER&&w.created_on===CREATED&&w.deployed_on===null);
  ensure(subdomain.enabled===false&&subdomain.previews_enabled===false&&obs.enabled===true);
  const referenceKinds=["workers","domains","dispatch_namespace_outbounds","durable_objects","queues"];
  ensure(Object.keys(refs).length===referenceKinds.length&&referenceKinds.every(k=>empty(refs[k])));
  ensure(emptyPage(observation.versions)&&emptyPage(observation.previews));
  const schedules=obj(observation.schedules);
  ensure(schedules.success===true&&empty(obj(schedules.result).schedules));
  ensure(emptyEnvelope(observation.triggers)&&emptyEnvelope(observation.domains));
  ensure(observation.zoneInventoryComplete===true&&observation.matchingRoutes===0);
  return {status:"STUDIO_EMPTY_TARGET_VERIFIED_ONLY" as const,worker:WORKER,workerId:WORKER_ID,
    repository:REPOSITORY,environment:"staging" as const,versions:0 as const,
    publicIngressVerifiedAbsent:true as const,deploymentAuthorized:false as const};
}


/** Fixed read-only provider adapter. Marker must be independently read from
 * the reviewed current Studio main revision. No implicit pagination fallback,
 * no credential forwarding on redirects and no mutation.
 */
export async function readStudioFirstVersionTarget(marker:unknown,env:{
  accountId:string;apiToken:string;fetcher:typeof fetch;
}){
  try{
    qualifyStudioWorkerMarker(marker);
    ensure(/^[a-f0-9]{32}$/.test(env.accountId)&&env.apiToken.length>0);
    const base="https://api.cloudflare.com/client/v4";
    const account="/accounts/"+env.accountId;
    async function read(path:string){
      const res=await env.fetcher(base+path,{method:"GET",headers:{authorization:"Bearer "+env.apiToken,
        accept:"application/json"},redirect:"manual",signal:AbortSignal.timeout(15000)});
      ensure(res.status===200&&res.body!==null);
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
      }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
      const envelope=obj(JSON.parse(raw));ensure(envelope.success===true);return envelope;
    }
    const workerPath=account+"/workers/workers/"+WORKER_ID;
    const worker=(await read(workerPath)).result;
    const versions=await read(workerPath+"/versions?page=1&per_page=100");
    const previews=await read(workerPath+"/previews?page=1&per_page=100");
    const schedules=await read(account+"/workers/scripts/"+WORKER+"/schedules");
    const triggers=await read(account+"/builds/workers/"+WORKER_ID+"/triggers");
    const domains=await read(account+"/workers/domains?service="+WORKER);
    const zones=await read("/zones?account.id="+env.accountId+"&page=1&per_page=50");
    const zi=obj(zones.result_info);
    if(!Array.isArray(zones.result)||zones.result.length>20||
        zi.page!==1||zi.count!==zones.result.length||zi.total_count!==zones.result.length)return fail();
    const seen=new Set<string>();
    let matchingRoutes=0;
    for(const entry of zones.result){
      const zone=obj(entry);
      if(typeof zone.id!=="string"||!/^[a-f0-9]{32}$/.test(zone.id)||seen.has(zone.id))return fail();
      seen.add(zone.id);
      const result=await read("/zones/"+zone.id+"/workers/routes");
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
    const observation={worker,versions,previews,schedules,triggers,domains,
      zoneInventoryComplete:true,matchingRoutes};
    qualifyStudioFirstVersionTarget(marker,observation);
    // Re-read Worker identity/exposure after the independent inventory reads.
    const last=(await read(workerPath)).result;
    return qualifyStudioFirstVersionTarget(marker,{...observation,worker:last});
  }catch{throw Error("STUDIO_FIRST_VERSION_TARGET_UNQUALIFIED");}
}
