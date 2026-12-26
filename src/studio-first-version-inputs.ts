import type { Env } from "./types";
import { createGitHubAppJwt } from "./github";
import { withStudioDbEvidenceReader } from "./roadmap-reader";
import { verifyStudioStagingBuildEvidence } from "./studio-staging-build-evidence";
import { prepareStudioStagingReleaseInputs } from "./studio-staging-release-preflight";
import { qualifyStudioStagingReadiness,qualifyStudioStagingReleaseEvidence } from "./studio-staging-readiness";
import { readGitHubFile } from "./hyperdrive";
import { qualifyStudioWorkerMarker,STUDIO_WORKER_MARKER_PATH } from "./studio-staging-target";
import { qualifyStudioFirstVersionApproval } from "./studio-first-version-intent";

const fail=():never=>{throw Error("STUDIO_FIRST_VERSION_INPUTS_UNQUALIFIED");};

/** Private adapter for the existing executor. One scoped authority and one
 * artifact download, no caller-selected provider/target. Approval must already
 * come from a separately trusted and reviewed source; no public route here.
 * Returns original bytes, no credential. The result may cross only the internal
 * StudioFirstVersionReader RPC of this same Worker; never log it or serve it.
 * main is read once, before everything below; the operator compares it again
 * right before the version is created. */
export async function prepareStudioFirstVersionExecutionInputs(revision:string,reviewedApproval:unknown,env:Env){
  const approval=structuredClone(reviewedApproval);
  return withStudioDbEvidenceReader(revision,()=>createGitHubAppJwt(env),async reader=>{
    const build=await reader.build();
    const receipt=await verifyStudioStagingBuildEvidence(build.authority,build.bytes);
    const resources=await reader.inputs((token,repository)=>prepareStudioStagingReleaseInputs(token,env,revision,
      {repository,mainPinned:true,config:build.sourceConfig}));
    const marker=await reader.inputs(async(token,repository)=>{
      const f=await readGitHubFile(token,repository,STUDIO_WORKER_MARKER_PATH,revision);
      if(!f||f.encoding!=="base64"||typeof f.content!=="string"||f.content.length>8192)return fail();
      const value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(atob(f.content.replace(/\s/g,"")),c=>c.charCodeAt(0))));
      qualifyStudioWorkerMarker(value);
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
    // The executor still requires separate authority, its own comparison of main
    // before the version is created, and a durable claim; this preparation does not grant any of them.
    return {evidence,authority:build.authority,artifact:build.bytes,
      rawConfig:resources.rawConfig,identity:resources.identity,marker,reviewedApproval:approved,
      deploymentAuthorized:false as const};
  },undefined,{recheckMain:false});
}
