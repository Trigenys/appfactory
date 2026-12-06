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
