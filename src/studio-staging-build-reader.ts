import type { Env } from "./types";
import { createGitHubAppJwt } from "./github";
import { readStudioBuildEvidence } from "./roadmap-reader";
import { verifyStudioStagingBuildEvidence } from "./studio-staging-build-evidence";

/** Internal, read-only qualification; no route, release permission, or deployment. */
export async function qualifyStudioStagingBuildFromGitHub(
  revision:string, env:Env, fetcher:typeof fetch=(...args)=>fetch(...args)
){
  const evidence=await readStudioBuildEvidence(revision,()=>createGitHubAppJwt(env),fetcher);
  const receipt=await verifyStudioStagingBuildEvidence(evidence.authority,evidence.bytes);
  return {...receipt,sourceConfigSha256:evidence.authority.sourceConfigSha256};
}
