import type { Env } from "./types";
import { createGitHubAppJwt } from "./github";
import { qualifyStudioStagingBuildFromGitHub } from "./studio-staging-build-reader";
import { verifyStudioStagingBuildEvidence } from "./studio-staging-build-evidence";
import { qualifyStudioFirstVersionAssembly } from "./studio-first-version-assembly";
import { prepareStudioStagingReleaseInputs } from "./studio-staging-release-preflight";
import { readStudioMigrationContinuity, readStudioFreshDbReceipt, withStudioReadAuthority, withStudioDbEvidenceReader } from "./roadmap-reader";

type QualificationPhase = "AUTHORITY" | "BUILD" | "MIGRATION" | "RESOURCES" | "DATABASE";
const SAFE_PHASE_CODES = new Set([
  "STUDIO_BUILD_AUTHORITY_INVALID", "STUDIO_BUILD_RUN_UNQUALIFIED", "STUDIO_BUILD_ARTIFACT_UNQUALIFIED",
  "STUDIO_BUILD_WRAPPER_MISMATCH", "STUDIO_BUILD_MANIFEST_MISMATCH", "STUDIO_BUILD_ARCHIVE_MISMATCH",
  "STUDIO_BUILD_EVIDENCE_INVALID", "ROADMAP_DENIED", "ROADMAP_INVALID", "ROADMAP_UNAVAILABLE",
  "STUDIO_RELEASE_REVISION_INVALID", "STUDIO_RELEASE_BUILD_MISMATCH", "STUDIO_RELEASE_MIGRATION_MISMATCH",
  "STUDIO_RELEASE_CONFIG_MISMATCH", "STUDIO_MIGRATION_SOURCE_CHANGED", "STUDIO_STAGING_FILE_UNQUALIFIED",
  "STUDIO_STAGING_REVISION_INVALID", "STUDIO_STAGING_REVISION_STALE", "STUDIO_STAGING_REPOSITORY_INVALID",
  "STUDIO_STAGING_R2_MARKER_INVALID", "STAGING_CONFIG_NOT_ISOLATED", "STUDIO_DB_RECEIPT_UNQUALIFIED",
  "STUDIO_RELEASE_INPUTS_MISMATCH", "HYPERDRIVE_STAGING_RECOVERY_REQUIRED",
  "HYPERDRIVE_STAGING_PROFILE_NOT_QUALIFIED", "HYPERDRIVE_DATABASE_PROFILE_NOT_FOUND",
  "HYPERDRIVE_MARKER_INVALID", "HYPERDRIVE_MARKER_MISMATCH", "HYPERDRIVE_NAME_AMBIGUOUS",
  "R2_STAGING_RECOVERY_REQUIRED", "R2_STAGING_OWNERSHIP_REQUIRED", "R2_STAGING_BUCKET_NOT_QUALIFIED",
  "R2_STAGING_PUBLIC_ACCESS_UNQUALIFIED", "CLOUDFLARE_R2_ACCESS_DENIED", "CLOUDFLARE_R2_API_ERROR",
  "CLOUDFLARE_R2_TOKEN_REQUIRED", "CLOUDFLARE_RESOURCE_TOKEN_REQUIRED", "CLOUDFLARE_ACCOUNT_ID_REQUIRED"
]);
export class StudioQualificationPhaseError extends Error {
  constructor(readonly phase:QualificationPhase, error:unknown) {
    const candidate=error instanceof Error?error.message:"";
    const typedCode=error instanceof Error?(error as Error & {code?:unknown}).code:undefined;
    super(typeof typedCode==="string"&&SAFE_PHASE_CODES.has(typedCode)?typedCode:
      SAFE_PHASE_CODES.has(candidate)?candidate:"STUDIO_QUALIFICATION_"+phase+"_UNAVAILABLE");
    this.name="StudioQualificationPhaseError";
  }
}
async function inPhase<T>(phase:QualificationPhase, work:()=>Promise<T>):Promise<T>{
  try{return await work();}
  catch(error){
    if(error instanceof StudioQualificationPhaseError)throw error;
    throw new StudioQualificationPhaseError(phase,error);
  }
}
type Build=Awaited<ReturnType<typeof qualifyStudioStagingBuildFromGitHub>>;
type Migration=Awaited<ReturnType<typeof readStudioMigrationContinuity>>;
type Inputs=Awaited<ReturnType<typeof prepareStudioStagingReleaseInputs>>;
interface ReadinessDependencies {
  build(revision:string):Promise<Build>;
  migration(revision:string):Promise<Migration>;
  inputs(revision:string):Promise<Inputs>;
}

/** Join independently verified receipts for one immutable source revision.
 * This is intentionally not an authorization to deploy: migration continuity
 * is historical source evidence, not a fresh database health observation.
 */
export async function qualifyStudioStagingReadiness(revision:string,deps:ReadinessDependencies){
  if(!/^[a-f0-9]{40}$/.test(revision))throw Error("STUDIO_RELEASE_REVISION_INVALID");
  const build=await inPhase("BUILD",()=>deps.build(revision));
  if(build.status!=="VERIFIED_OFFLINE_BUILD_ONLY"||build.revision!==revision||
    build.repository!=="Trigenys/trigenys-studio"||build.deploymentAuthorized!==false||
    build.liveBindingsVerified!==false||!/^[a-f0-9]{64}$/.test(build.sourceConfigSha256))
    throw Error("STUDIO_RELEASE_BUILD_MISMATCH");
  const migration=await inPhase("MIGRATION",()=>deps.migration(revision));
  if(migration.status!=="MIGRATION_SOURCE_CONTINUITY_ONLY"||migration.revision!==revision||migration.liveDatabaseVerified!==false)
    throw Error("STUDIO_RELEASE_MIGRATION_MISMATCH");
  // Live provider readback last; preflight rechecks current main before return.
  const inputs=await inPhase("RESOURCES",()=>deps.inputs(revision));
  if(inputs.status!=="QUALIFIED_INPUTS_ONLY"||inputs.revision!==revision||inputs.repository!==build.repository||
    inputs.environment!=="staging"||inputs.worker!=="trigenys-studio-staging-api"||
    inputs.sourceConfigSha256!==build.sourceConfigSha256||!/^[a-f0-9]{64}$/.test(inputs.configSha256))
    throw Error("STUDIO_RELEASE_CONFIG_MISMATCH");
  return {status:"RELEASE_INPUTS_QUALIFIED_ONLY" as const,revision,repository:build.repository,
    environment:"staging" as const,worker:inputs.worker,
    build:{runId:build.runId,runAttempt:build.runAttempt,artifactId:build.artifactId,archiveSha256:build.archiveSha256},
    migration,configBlobSha:inputs.configBlobSha,configSha256:inputs.configSha256,
    sourceConfigSha256:inputs.sourceConfigSha256,resourceReadbackVerified:true as const,
    liveBindingsVerified:false as const,liveDatabaseVerified:false as const,deploymentAuthorized:false as const};
}

/** Internal adapter; no new API permission or provider mutation. */
export async function prepareStudioStagingReadiness(revision:string,env:Env){
  const jwt=()=>createGitHubAppJwt(env);
  return qualifyStudioStagingReadiness(revision,{
    build:sha=>qualifyStudioStagingBuildFromGitHub(sha,env),
    migration:sha=>readStudioMigrationContinuity(sha,jwt),
    inputs:sha=>withStudioReadAuthority(jwt,(token,repository)=>prepareStudioStagingReleaseInputs(token,env,sha,{repository}))
  });
}


/** Keep the existing readiness API compatible. Fresh DB evidence is a separate
 * final gate, with a second freshness check after all other inputs are verified.
 * No release authority or deployment action is issued by this function.
 */
type Readiness=Awaited<ReturnType<typeof prepareStudioStagingReadiness>>;
type FreshDb=Awaited<ReturnType<typeof readStudioFreshDbReceipt>>;
export async function qualifyStudioStagingReleaseEvidence(revision:string,deps:{
  readiness(revision:string):Promise<Readiness>;
  database(revision:string):Promise<FreshDb>;
},now:()=>number=Date.now){
  if(!/^[a-f0-9]{40}$/.test(revision))throw Error("STUDIO_RELEASE_REVISION_INVALID");
  const ready=await deps.readiness(revision);
  if(ready.status!=="RELEASE_INPUTS_QUALIFIED_ONLY"||ready.revision!==revision||
    ready.repository!=="Trigenys/trigenys-studio"||ready.environment!=="staging"||
    ready.worker!=="trigenys-studio-staging-api"||ready.resourceReadbackVerified!==true||
    ready.liveBindingsVerified!==false||ready.deploymentAuthorized!==false)
    throw Error("STUDIO_RELEASE_INPUTS_MISMATCH");
  const database=await inPhase("DATABASE",()=>deps.database(revision));
  const checked=typeof database.checkedAt==="string"?Date.parse(database.checkedAt):NaN;
  const observed=now();
  if(database.status!=="VERIFIED_FRESH_STAGING_DB_RECEIPT"||database.revision!==revision||
    database.liveDatabaseVerifiedAtReceipt!==true||database.deploymentAuthorized!==false||
    !Number.isFinite(checked)||checked>observed||observed-checked>15*60*1000)
    throw Error("STUDIO_DB_RECEIPT_UNQUALIFIED");
  return {status:"STUDIO_RELEASE_EVIDENCE_QUALIFIED_ONLY" as const,revision,
    repository:ready.repository,environment:ready.environment,worker:ready.worker,
    build:ready.build,migration:ready.migration,database,configSha256:ready.configSha256,
    sourceConfigSha256:ready.sourceConfigSha256,resourceReadbackVerified:true as const,
    liveBindingsVerified:false as const,deploymentAuthorized:false as const};
}
/** Existing signed read-only route now exercises the exact private assembly,
 * without downloading a second artifact or exposing its bytes. Preserve the
 * established evidence envelope for existing Studio qualification workflows. */
export async function prepareStudioStagingReleaseEvidence(revision:string,env:Env){
  return inPhase("AUTHORITY",()=>withStudioDbEvidenceReader(revision,()=>createGitHubAppJwt(env),async reader=>{
    let artifact:Awaited<ReturnType<typeof reader.build>>|undefined;
    let resources:Inputs|undefined;
    const evidence=await qualifyStudioStagingReleaseEvidence(revision,{
      readiness:sha=>qualifyStudioStagingReadiness(sha,{
        build:async()=>{
          artifact=await reader.build();
          const receipt=await verifyStudioStagingBuildEvidence(artifact.authority,artifact.bytes);
          return {...receipt,sourceConfigSha256:artifact.authority.sourceConfigSha256};
        },
        migration:()=>reader.continuity(),
        inputs:ref=>reader.inputs(async (token,repository)=>{
          resources=await prepareStudioStagingReleaseInputs(token,env,ref,{repository,mainPinned:true,config:artifact?.sourceConfig});
          return resources;
        })
      }),
      database:()=>reader.fresh()
    });
    if(!artifact||!resources)throw Error("STUDIO_RELEASE_INPUTS_MISMATCH");
    const a=artifact as Awaited<ReturnType<typeof reader.build>>,r=resources as Inputs;
    const firstVersionAssembly=await inPhase("BUILD",()=>qualifyStudioFirstVersionAssembly(
      evidence,a.authority,a.bytes,r.rawConfig,r.identity));
    return {...evidence,firstVersionAssembly};
  }));
}
