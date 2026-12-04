import type { Env } from "./types";
import { createGitHubAppJwt } from "./github";
import { qualifyStudioStagingBuildFromGitHub } from "./studio-staging-build-reader";
import { prepareStudioStagingReleaseInputs } from "./studio-staging-release-preflight";
import { readStudioMigrationContinuity, withStudioReadAuthority } from "./roadmap-reader";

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
  const build=await deps.build(revision);
  if(build.status!=="VERIFIED_OFFLINE_BUILD_ONLY"||build.revision!==revision||
    build.repository!=="Trigenys/trigenys-studio"||build.deploymentAuthorized!==false||
    build.liveBindingsVerified!==false||!/^[a-f0-9]{64}$/.test(build.sourceConfigSha256))
    throw Error("STUDIO_RELEASE_BUILD_MISMATCH");
  const migration=await deps.migration(revision);
  if(migration.status!=="MIGRATION_SOURCE_CONTINUITY_ONLY"||migration.revision!==revision||migration.liveDatabaseVerified!==false)
    throw Error("STUDIO_RELEASE_MIGRATION_MISMATCH");
  // Live provider readback last; preflight rechecks current main before return.
  const inputs=await deps.inputs(revision);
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
    inputs:sha=>withStudioReadAuthority(jwt,token=>prepareStudioStagingReleaseInputs(token,env,sha))
  });
}
