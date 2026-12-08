import type { Env } from "./types";
import { createGitHubAppJwt } from "./github";
import { withStudioReadAuthority } from "./roadmap-reader";
import { prepareStudioFirstVersionExecutionInputs } from "./studio-first-version-inputs";
import { executeStudioFirstVersion } from "./studio-first-version-execution";
import { qualifyStudioFirstVersionApproval } from "./studio-first-version-intent";
import { prepareStudioStagingReleaseInputs } from "./studio-staging-release-preflight";
import { readStudioFirstVersionTarget } from "./studio-staging-target";
import { STUDIO_V3_APPROVAL } from "./studio-v3-first-version-approval";

const fail=():never=>{throw Error("STUDIO_FIRST_VERSION_PREFLIGHT_UNQUALIFIED");};

/** Fixed reviewed approval; caller has no body or target selection. No token
 * policy introspection claim: the approved attempt may be denied by provider.
 * Never mint, widen or switch credentials after a failure. */
export async function executeApprovedStudioV3FirstVersion(env:Env){
  const approval=STUDIO_V3_APPROVAL;
  if(!env.COMMAND_CENTER_DB||!env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN||!env.CLOUDFLARE_PAGES_D1_TOKEN)return fail();
  const provider={accountId:env.CLOUDFLARE_ACCOUNT_ID,apiToken:env.CLOUDFLARE_API_TOKEN,
    routesReadToken:env.CLOUDFLARE_PAGES_D1_TOKEN,fetcher:fetch};
  const claims=await env.COMMAND_CENTER_DB.prepare("SELECT count(*) AS claims FROM appfactory_studio_first_version").first<{claims:number}>();
  if(claims?.claims!==0)throw Error("STUDIO_VERSION_RECOVERY_REQUIRED");
  const input=await prepareStudioFirstVersionExecutionInputs(approval.revision,approval,env);
  await readStudioFirstVersionTarget(input.marker,provider);
  return withStudioReadAuthority(()=>createGitHubAppJwt(env),token=>executeStudioFirstVersion(input,{
    db:env.COMMAND_CENTER_DB,provider,writeApiToken:provider.routesReadToken,
    assertAuthorizedAndCurrent:async intent=>{
      qualifyStudioFirstVersionApproval(approval,intent);
      const r=await prepareStudioStagingReleaseInputs(token,env,approval.revision);
      if(r.configSha256!==approval.configSha256||r.sourceConfigSha256!==input.evidence.sourceConfigSha256||
        r.identity.hyperdriveId!==input.identity.hyperdriveId||r.identity.mediaBucket!==input.identity.mediaBucket)return fail();
    }
  }));
}
