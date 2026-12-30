import type { Env } from "./types";
import type { GitHubOidcClaims } from "./auth";
import { prepareStudioFirstVersionExecutionInputs } from "./studio-first-version-inputs";
import { executeStudioFirstVersion } from "./studio-first-version-execution";
import { qualifyStudioFirstVersionApproval } from "./studio-first-version-intent";
import { STUDIO_APPROVED_FIRST_VERSION as approval } from "./studio-approved-first-version";
import { requireStudioUploadEnabled } from "./studio-upload-gate";
import { atStep,StudioFirstVersionRefusal,type StudioFirstVersionTrace } from "./studio-first-version-refusal";

export { requireStudioUploadEnabled };

/** Invoked only by the dedicated manual OIDC authority. No caller-supplied
 * target, revision, archive, credential, provider URL or approval. */
export async function executeApprovedStudioFirstVersion(claims:GitHubOidcClaims,env:Env){
  const trace:StudioFirstVersionTrace={step:"GATE"};
  try{
    requireStudioUploadEnabled(env);
    const {head,...input}=await atStep(trace,"INPUTS",()=>prepareStudioFirstVersionExecutionInputs(approval.revision,approval,env));
    const assertAuthorizedAndCurrent:Parameters<typeof executeStudioFirstVersion>[1]["assertAuthorizedAndCurrent"]=async(intent,phase)=>{
      requireStudioUploadEnabled(env);
      if(!Number.isFinite(claims.exp)||claims.exp*1000<=Date.now())
        throw Error("STUDIO_FIRST_VERSION_APPROVAL_EXPIRED");
      qualifyStudioFirstVersionApproval(approval,intent);
      // main was read once with the inputs. A commit SHA names the
      // whole reviewed tree, so one comparison right before the version is created
      // tells whether the source moved. Every other phase is a local check.
      if(phase==="before-version"&&await head()!==approval.revision)
        throw Error("STUDIO_STAGING_REVISION_STALE");
    };
    return await executeStudioFirstVersion(input,{db:env.COMMAND_CENTER_DB,provider:{
      accountId:env.CLOUDFLARE_ACCOUNT_ID!,apiToken:env.CLOUDFLARE_API_TOKEN!,
      fetcher:(...args)=>fetch(...args)
    },assertAuthorizedAndCurrent,trace});
  }catch(error){throw new StudioFirstVersionRefusal(error,trace);}
}
