import type { Env } from "./types";
import type { GitHubOidcClaims } from "./auth";
import type { StudioFirstVersionReads,StudioRead } from "./studio-first-version-reader";
import { executeStudioFirstVersion } from "./studio-first-version-execution";
import { qualifyStudioFirstVersionApproval } from "./studio-first-version-intent";
import { STUDIO_APPROVED_FIRST_VERSION as approval } from "./studio-approved-first-version";
import { requireStudioUploadEnabled } from "./studio-upload-gate";
import { atStep,StudioFirstVersionRefusal,type StudioFirstVersionTrace } from "./studio-first-version-refusal";

export { requireStudioUploadEnabled };

async function unwrap<T>(result:Promise<StudioRead<T>>):Promise<T>{
  const value=await result;
  if(!value.ok)throw Error(value.code);
  return value.value;
}

/** Invoked only by the dedicated manual OIDC authority. No caller-supplied
 * target, revision, archive, credential, provider URL or approval. Heavy reads
 * run through `reads`, one invocation each; every decision and every write
 * stays here. */
export async function executeApprovedStudioFirstVersion(claims:GitHubOidcClaims,env:Env,reads:StudioFirstVersionReads){
  const trace:StudioFirstVersionTrace={step:"GATE"};
  try{
    requireStudioUploadEnabled(env);
    const input=await atStep(trace,"INPUTS",()=>unwrap(reads.inputs()));
    const assertAuthorizedAndCurrent:Parameters<typeof executeStudioFirstVersion>[1]["assertAuthorizedAndCurrent"]=async(intent,phase)=>{
      requireStudioUploadEnabled(env);
      if(!Number.isFinite(claims.exp)||claims.exp*1000<=Date.now())
        throw Error("STUDIO_FIRST_VERSION_APPROVAL_EXPIRED");
      qualifyStudioFirstVersionApproval(approval,intent);
      // Claim phases: inputs() ended milliseconds earlier on the same evidence, so
      // only local checks run. Everything is read again right before the version
      // is created. Afterwards a changed resource could no longer be prevented:
      // only a moved main still matters for the record.
      if(phase==="before-version"){
        const {head,resources}=await unwrap(reads.current());
        if(head!==approval.revision)throw Error("STUDIO_STAGING_REVISION_STALE");
        if(resources.configSha256!==approval.configSha256||
          resources.sourceConfigSha256!==input.evidence.sourceConfigSha256||
          resources.hyperdriveId!==input.identity.hyperdriveId||
          resources.mediaBucket!==input.identity.mediaBucket)
          throw Error("STUDIO_FIRST_VERSION_APPROVAL_UNQUALIFIED");
      }else if((phase==="before-assets"||phase==="after-version")&&
        await unwrap(reads.head())!==approval.revision)throw Error("STUDIO_STAGING_REVISION_STALE");
    };
    return await executeStudioFirstVersion(input,{db:env.COMMAND_CENTER_DB,provider:{
      accountId:env.CLOUDFLARE_ACCOUNT_ID!,apiToken:env.CLOUDFLARE_API_TOKEN!,
      routesReadToken:env.CLOUDFLARE_PAGES_D1_TOKEN!,fetcher:(...args)=>fetch(...args)
    },assertAuthorizedAndCurrent,trace,target:{
      empty:marker=>unwrap(reads.emptyTarget(marker)),
      recheck:marker=>unwrap(reads.recheckTarget(marker)),
      uploaded:(marker,versionId)=>unwrap(reads.uploadedTarget(marker,versionId))
    }});
  }catch(error){throw new StudioFirstVersionRefusal(error,trace);}
}
