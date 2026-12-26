import type { Env } from "./types";
import { createGitHubAppJwt } from "./github";
import { withStudioDbEvidenceReader } from "./roadmap-reader";
import { verifyStudioStagingBuildEvidence } from "./studio-staging-build-evidence";
import { prepareStudioStagingReleaseInputs } from "./studio-staging-release-preflight";
import { qualifyStudioStagingReadiness,qualifyStudioStagingReleaseEvidence } from "./studio-staging-readiness";
import { repositoryByFullName,readGitHubFile } from "./hyperdrive";
import { getRepositoryHeadSha } from "./idempotency";
import { qualifyStudioWorkerMarker,STUDIO_WORKER_MARKER_PATH } from "./studio-staging-target";
import { qualifyStudioFirstVersionApproval } from "./studio-first-version-intent";

export type StudioReleaseResources=Awaited<ReturnType<typeof prepareStudioStagingReleaseInputs>>;
const REPOSITORY="Trigenys/trigenys-studio";
const fail=():never=>{throw Error("STUDIO_FIRST_VERSION_INPUTS_UNQUALIFIED");};

/** Private adapter for the existing executor. One scoped authority and one
 * artifact download, no caller-selected provider/target. Approval must already
 * come from a separately trusted and reviewed source; no public route here.
 * Returns original bytes, no credential. The result may cross only the internal
 * StudioFirstVersionReader RPC of this same Worker; never log it or serve it.
 * `isolatedResources` runs the same resource preflight in its own invocation:
 * everything in one invocation needs 51 requests, one more than the budget. */
export async function prepareStudioFirstVersionExecutionInputs(revision:string,reviewedApproval:unknown,env:Env,
  isolatedResources?:()=>Promise<StudioReleaseResources>){
  const approval=structuredClone(reviewedApproval);
  return withStudioDbEvidenceReader(revision,()=>createGitHubAppJwt(env),async reader=>{
    const build=await reader.build();
    const receipt=await verifyStudioStagingBuildEvidence(build.authority,build.bytes);
    const resources=isolatedResources?await isolatedResources():
      await reader.inputs(token=>prepareStudioStagingReleaseInputs(token,env,revision));
    const marker=await reader.inputs(async token=>{
      const repository=await repositoryByFullName(token,REPOSITORY);
      if(repository.full_name!==REPOSITORY||repository.default_branch!=="main")return fail();
      const f=await readGitHubFile(token,repository,STUDIO_WORKER_MARKER_PATH,revision);
      if(!f||f.encoding!=="base64"||typeof f.content!=="string"||f.content.length>8192)return fail();
      const value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(atob(f.content.replace(/\s/g,"")),c=>c.charCodeAt(0))));
      qualifyStudioWorkerMarker(value);
      if(await getRepositoryHeadSha(token,repository)!==revision)return fail();
      return value;
    });
    const approved=qualifyStudioFirstVersionApproval(approval,{workerId:qualifyStudioWorkerMarker(marker).workerId,
      revision,archiveSha256:receipt.archiveSha256,configSha256:resources.configSha256});
    const evidence=await qualifyStudioStagingReleaseEvidence(revision,{
      readiness:sha=>qualifyStudioStagingReadiness(sha,{
        build:async()=>({...receipt,sourceConfigSha256:build.authority.sourceConfigSha256}),
        migration:()=>reader.continuity(),inputs:async()=>resources
      }),database:()=>reader.fresh()
    });
    // Fresh read-only preflight at the end proves the exact current revision.
    // The executor still requires separate authority, current-head/resource
    // assertions and durable claim; this preparation does not grant any of them.
    return {evidence,authority:build.authority,artifact:build.bytes,
      rawConfig:resources.rawConfig,identity:resources.identity,marker,reviewedApproval:approved,
      deploymentAuthorized:false as const};
  });
}
