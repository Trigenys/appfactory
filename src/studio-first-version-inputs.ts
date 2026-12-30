import type { Env } from "./types";
import type { StudioFirstVersionSource } from "./studio-first-version-assembly";
import { createGitHubAppJwt } from "./github";
import { withStudioDbEvidenceReader } from "./roadmap-reader";
import { verifyStudioStagingBuildEvidence } from "./studio-staging-build-evidence";
import { qualifyStudioStagingRelease,type StagingIdentity } from "./typescript-staging-recipe";
import { readGitHubFile,STAGING_HYPERDRIVE_MARKER_PATH } from "./hyperdrive";
import { getRepositoryHeadSha,sha256Hex } from "./idempotency";
import { qualifyStudioWorkerMarker,STUDIO_WORKER_MARKER_PATH } from "./studio-staging-target";
import { qualifyStudioFirstVersionApproval } from "./studio-first-version-intent";

const fail=():never=>{throw Error("STUDIO_FIRST_VERSION_INPUTS_UNQUALIFIED");};
const REPOSITORY="Trigenys/trigenys-studio";
const WORKER="trigenys-studio-staging-api";
const HYPERDRIVE={schemaVersion:1,provider:"cloudflare-hyperdrive",repository:REPOSITORY,workerName:WORKER,
  hyperdriveName:"trigenys-studio-staging",binding:"HYPERDRIVE",environment:"staging"};

/** The Hyperdrive id committed in the reviewed revision. Not a live check: the
 * resource itself is qualified before activation, never by this upload. */
function committedHyperdriveId(value:unknown):string{
  if(!value||typeof value!=="object"||Array.isArray(value))return fail();
  const marker=value as Record<string,unknown>;
  if(!Object.entries(HYPERDRIVE).every(([k,v])=>marker[k]===v)||
    typeof marker.id!=="string"||!/^[a-f0-9]{32}$/.test(marker.id))return fail();
  return marker.id;
}

/** Private adapter for the existing executor. One scoped authority and one
 * artifact download, no caller-selected provider/target. Approval must already
 * come from a separately trusted and reviewed source; no public route here.
 * Reads only what decides the bytes to send: the verified build and the files of
 * the approved revision, bound by the approved archive and configuration digests.
 * Database, Hyperdrive and R2 are not read, and the evidence says so: an inactive
 * version serves nothing. They are mandatory before any activation.
 * main is read once here; `head` reads it again with the same authority, for the
 * comparison right before the version is created. Never log or serve the result. */
export async function prepareStudioFirstVersionExecutionInputs(revision:string,reviewedApproval:unknown,env:Env){
  const approval=structuredClone(reviewedApproval);
  return withStudioDbEvidenceReader(revision,()=>createGitHubAppJwt(env),async reader=>{
    const build=await reader.build();
    const receipt=await verifyStudioStagingBuildEvidence(build.authority,build.bytes);
    const committed=(path:string)=>reader.inputs(async(token,repository):Promise<unknown>=>{
      const f=await readGitHubFile(token,repository,path,revision);
      if(!f||f.encoding!=="base64"||typeof f.content!=="string"||f.content.length>8192)return fail();
      return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(atob(f.content.replace(/\s/g,"")),c=>c.charCodeAt(0))));
    });
    const marker=await committed(STUDIO_WORKER_MARKER_PATH);
    const {workerId}=qualifyStudioWorkerMarker(marker);
    const identity:StagingIdentity={repository:REPOSITORY,worker:WORKER,
      hyperdriveId:committedHyperdriveId(await committed(STAGING_HYPERDRIVE_MARKER_PATH)),
      mediaBucket:"staging-trigenys-studio-media-isolated"};
    const rawConfig=new TextDecoder("utf-8",{fatal:true}).decode(build.sourceConfig.bytes);
    const configSha256=await sha256Hex(qualifyStudioStagingRelease(rawConfig,identity).config);
    const approved=qualifyStudioFirstVersionApproval(approval,{workerId,revision,archiveSha256:receipt.archiveSha256,configSha256});
    const evidence:StudioFirstVersionSource={status:"STUDIO_FIRST_VERSION_SOURCE_QUALIFIED_ONLY",
      revision,repository:REPOSITORY,worker:WORKER,environment:"staging",
      sourceConfigSha256:build.authority.sourceConfigSha256,configSha256,
      build:{runId:receipt.runId,runAttempt:receipt.runAttempt,artifactId:receipt.artifactId,archiveSha256:receipt.archiveSha256},
      resourceReadbackVerified:false,liveDatabaseVerified:false,liveBindingsVerified:false,deploymentAuthorized:false};
    // The executor still requires separate authority, its own comparison of main
    // before the version is created, and a durable claim; this preparation does not grant any of them.
    return {evidence,authority:build.authority,artifact:build.bytes,rawConfig,identity,marker,reviewedApproval:approved,
      head:()=>reader.inputs((token,repository)=>getRepositoryHeadSha(token,repository)),
      deploymentAuthorized:false as const};
  },undefined,{recheckMain:false});
}
