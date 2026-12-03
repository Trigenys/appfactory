// Disposable consumer of the exact AppFactory adapter. No deployed route.
import { observeStorageBinding } from "../../src/backup-storage-observation";
import { evaluateBackupReadiness } from "../../src/backup-ops-lifecycle";
const id="virtual-learn-authority:pilot-v1" as const;
export default {
 async fetch(request:Request,env:{OBS:Fetcher;DEFAULT_STORAGE:Fetcher}){
  const url=new URL(request.url);
  if(url.pathname==="/ready")return new Response("ok");
  if(url.pathname==="/public")return env.DEFAULT_STORAGE.fetch("https://storage.internal/v1/internal/backup-grants/virtual-learn/authority");
  if(url.pathname!=="/observe")return new Response(null,{status:404});
  const observation=await observeStorageBinding(id,env.OBS);
  const now=Math.floor(Date.now()/1000);
  const decision=evaluateBackupReadiness(id,{
   observedAt:observation.observedAt,tenant:"virtual-learn",storageRepository:"authority",
   service:"virtual-learn-trust-backup.service",timer:"virtual-learn-trust-backup.timer",
   grant:observation.grant,hostIdentityVerified:false,unitHashesVerified:false,
   cgroupLimitsVerified:false,localDiskBudgetVerified:false,lingerEnabled:false,
   timerEnabled:false,timerActive:false,lastVerifiedServiceBackupAt:null
  },now);
  return Response.json({observation,decision});
 }
};
