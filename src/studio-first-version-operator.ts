import type { Env } from "./types";
import type { GitHubOidcClaims } from "./auth";
import { createGitHubAppJwt } from "./github";
import { withStudioReadAuthority } from "./roadmap-reader";
import { prepareStudioStagingReleaseInputs } from "./studio-staging-release-preflight";
import { prepareStudioFirstVersionExecutionInputs } from "./studio-first-version-inputs";
import { executeStudioFirstVersion } from "./studio-first-version-execution";
import { qualifyStudioFirstVersionApproval } from "./studio-first-version-intent";
import { STUDIO_APPROVED_FIRST_VERSION as approval } from "./studio-approved-first-version";
import { repositoryByFullName } from "./hyperdrive";
import { getRepositoryHeadSha } from "./idempotency";

export function requireStudioUploadEnabled(env:Pick<Env,"STUDIO_FIRST_VERSION_UPLOAD_ENABLED"|"CLOUDFLARE_ACCOUNT_ID"|"CLOUDFLARE_API_TOKEN"|"CLOUDFLARE_PAGES_D1_TOKEN"|"COMMAND_CENTER_DB">){
  // Absent by default. Operator must independently verify the existing write
  // token policy and execution budget before enabling; no automatic grant.
  if(env.STUDIO_FIRST_VERSION_UPLOAD_ENABLED!=="true"||!env.COMMAND_CENTER_DB||
    !env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN?.trim()||!env.CLOUDFLARE_PAGES_D1_TOKEN?.trim())
    throw Error("STUDIO_FIRST_VERSION_UPLOAD_DISABLED");
}

/** Invoked only by the dedicated manual OIDC authority. No caller-supplied
 * target, revision, archive, credential, provider URL or approval. */
export async function executeApprovedStudioFirstVersion(claims:GitHubOidcClaims,env:Env){
  requireStudioUploadEnabled(env);
  const input=await prepareStudioFirstVersionExecutionInputs(approval.revision,approval,env);
  return withStudioReadAuthority(()=>createGitHubAppJwt(env),async token=>{
    const repository=await repositoryByFullName(token,approval.repository);
    if(repository.full_name!==approval.repository||repository.default_branch!=="main")
      throw Error("STUDIO_FIRST_VERSION_APPROVAL_UNQUALIFIED");
    const assertAuthorizedAndCurrent:Parameters<typeof executeStudioFirstVersion>[1]["assertAuthorizedAndCurrent"]=async(intent,phase)=>{
      requireStudioUploadEnabled(env);
      if(!Number.isFinite(claims.exp)||claims.exp*1000<=Date.now())
        throw Error("STUDIO_FIRST_VERSION_APPROVAL_EXPIRED");
      qualifyStudioFirstVersionApproval(approval,intent);
      if(await getRepositoryHeadSha(token,repository)!==approval.revision)
        throw Error("STUDIO_STAGING_REVISION_STALE");
      if(phase==="before-claim"||phase==="before-version"||phase==="after-version"){
        const current=await prepareStudioStagingReleaseInputs(token,env,approval.revision);
        if(current.configSha256!==approval.configSha256||
          current.sourceConfigSha256!==input.evidence.sourceConfigSha256||
          current.identity.hyperdriveId!==input.identity.hyperdriveId||
          current.identity.mediaBucket!==input.identity.mediaBucket)
          throw Error("STUDIO_FIRST_VERSION_APPROVAL_UNQUALIFIED");
      }
    };
    return executeStudioFirstVersion(input,{db:env.COMMAND_CENTER_DB,provider:{
      accountId:env.CLOUDFLARE_ACCOUNT_ID!,apiToken:env.CLOUDFLARE_API_TOKEN!,
      routesReadToken:env.CLOUDFLARE_PAGES_D1_TOKEN!,fetcher:(...args)=>fetch(...args)
    },assertAuthorizedAndCurrent});
  });
}
