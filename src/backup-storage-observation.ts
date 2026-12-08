import { BACKUP_OPS_CONTRACTS, BackupOpsError, type BackupContractId, type GrantObservation } from "./backup-ops-lifecycle";

/** Fixed internal service-binding request. No public origin, redirect, caller
 * coordinates, arbitrary SQL, raw provider token, or credential export.
 * This is an unmounted adapter: production binding and identity qualification
 * are separate prerequisites, not implicitly enabled by this module. */
type StorageBinding = Pick<Fetcher,"fetch">;
export type StorageObservation = {
 observedAt:number; version:number|null; grant:GrantObservation;
};
const fields=["schema","tenant","repository","observedAt","version","state","expiresAt","mode","maxBytes","maxObjects","maxObjectBytes","maxRequestsPerMinute","maxRequestsPerDay","usedBytes","usedObjects"];
const isUInt=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const isPositive=(n:unknown):n is number=>isUInt(n)&&n>0;
const fail=()=>new BackupOpsError("STORAGE_OBSERVATION_INVALID");
export function validateStorageObservation(id:BackupContractId,input:unknown,now:number):StorageObservation{
 if(!Object.hasOwn(BACKUP_OPS_CONTRACTS,id)||!input||typeof input!=="object"||Array.isArray(input))throw fail();
 const c=BACKUP_OPS_CONTRACTS[id],v=input as Record<string,unknown>;
 if(Object.keys(v).some(k=>!fields.includes(k))||v.schema!==1||v.tenant!==c.tenant||v.repository!==c.storageRepository||
    !isUInt(now)||!isUInt(v.observedAt)||v.observedAt>now||now-v.observedAt>c.maxEvidenceAgeSeconds)throw fail();
 if(v.state==="unknown"||v.state==="absent"){
   if(Object.keys(v).some(k=>!["schema","tenant","repository","observedAt","version","state"].includes(k))||v.version!==null)throw fail();
   return {observedAt:v.observedAt,version:null,grant:{status:v.state}};
 }
 if(!["active","expired","revoked"].includes(String(v.state))||!isPositive(v.version)||!isPositive(v.expiresAt)||
    v.mode!=="append-only"||!isPositive(v.maxBytes)||!isPositive(v.maxObjects)||!isPositive(v.maxObjectBytes)||
    !isPositive(v.maxRequestsPerMinute)||!isPositive(v.maxRequestsPerDay)||!isUInt(v.usedBytes)||!isUInt(v.usedObjects))throw fail();
 if(v.state==="active"&&v.expiresAt<=v.observedAt||v.state==="expired"&&v.expiresAt>v.observedAt)throw fail();
 // Revoked is deliberately mapped to unknown, never absent or renewable.
 const status=v.state==="revoked"?"unknown":v.expiresAt<=now?"expired":v.state==="active"?"active":"expired";
 return {observedAt:v.observedAt,version:v.version,grant:{status,expiresAt:v.expiresAt,mode:v.mode,
   maxBytes:v.maxBytes,maxObjects:v.maxObjects,maxObjectBytes:v.maxObjectBytes,
   maxRequestsPerMinute:v.maxRequestsPerMinute,maxRequestsPerDay:v.maxRequestsPerDay,
   usedBytes:v.usedBytes,usedObjects:v.usedObjects}};
}
export async function observeStorageBinding(id:BackupContractId,binding:StorageBinding|undefined,now?:number):Promise<StorageObservation>{
 if(!Object.hasOwn(BACKUP_OPS_CONTRACTS,id)||!binding)throw new BackupOpsError("STORAGE_BINDING_NOT_QUALIFIED");
 const c=BACKUP_OPS_CONTRACTS[id];
 // The one-shot scope is registered for validation only; the live binding
 // identity and scope remain unqualified. Never issue a request for it.
 if(c.execution==="one-shot")throw new BackupOpsError("STORAGE_BINDING_NOT_QUALIFIED");
 let response:Response;
 try{
  response=await binding.fetch("https://storage.internal/v1/internal/backup-grants/"+c.tenant+"/"+c.storageRepository,{
   method:"GET",redirect:"manual",headers:{accept:"application/json","cache-control":"no-store"},signal:AbortSignal.timeout(5000)});
 }catch{throw new BackupOpsError("STORAGE_OBSERVATION_UNAVAILABLE");}
 if(response.status!==200||!response.headers.get("content-type")?.startsWith("application/json")||
    response.headers.get("cache-control")!=="private, no-store"||!response.body)throw fail();
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 try{
  for(;;){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;if(size>4096){await reader.cancel().catch(()=>{});throw fail();}chunks.push(r.value);}
  const bytes=new Uint8Array(size);let off=0;for(const chunk of chunks){bytes.set(chunk,off);off+=chunk.length;}
  return validateStorageObservation(id,JSON.parse(new TextDecoder().decode(bytes)),now??Math.floor(Date.now()/1000));
 }catch{throw fail();}finally{reader.releaseLock();}
}
