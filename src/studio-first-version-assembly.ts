import type { StudioBuildAuthority } from "./studio-staging-build-evidence";
import type { StagingIdentity } from "./typescript-staging-recipe";
import type { qualifyStudioStagingReleaseEvidence } from "./studio-staging-readiness";
import { readVerifiedStudioStagingPackage } from "./studio-staging-build-evidence";
import { planStudioStagingVersion } from "./typescript-staging-recipe";
import { planStudioAssets } from "./studio-staging-assets";

type Evidence = Awaited<ReturnType<typeof qualifyStudioStagingReleaseEvidence>>;
type BuildReference = {runId:number;runAttempt:number;artifactId:number;archiveSha256:string};
/** Build and committed source only. Enough to create an inactive version, never
 * to activate one: the three live checks are stated as not done. */
export type StudioFirstVersionSource = {
  status:"STUDIO_FIRST_VERSION_SOURCE_QUALIFIED_ONLY";
  revision:string;repository:string;worker:string;environment:"staging";
  sourceConfigSha256:string;configSha256:string;build:BuildReference;
  resourceReadbackVerified:false;liveDatabaseVerified:false;liveBindingsVerified:false;deploymentAuthorized:false;
};
type SourceEvidence = Evidence|StudioFirstVersionSource;
const fail=():never=>{throw Error("STUDIO_FIRST_VERSION_ASSEMBLY_UNQUALIFIED");};
const hash=async (bytes:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer)),n=>n.toString(16).padStart(2,"0")).join("");
function fresh(e:Evidence,now:number){
  const time=typeof e.database.checkedAt==="string"?Date.parse(e.database.checkedAt):NaN;
  return e.database.status==="VERIFIED_FRESH_STAGING_DB_RECEIPT"&&
    e.database.revision===e.revision&&e.database.liveDatabaseVerifiedAtReceipt===true&&
    e.database.deploymentAuthorized===false&&Number.isFinite(time)&&Number.isFinite(now)&&time<=now&&now-time<=15*60*1000;
}

/** Common to both assemblies: the exact source, archive, configuration and assets. */
async function assembleSource(
  evidence:SourceEvidence, authority:StudioBuildAuthority, artifact:Uint8Array,
  rawConfig:string, identity:StagingIdentity, now:()=>number
){
  if(evidence.repository!=="Trigenys/trigenys-studio"||evidence.worker!=="trigenys-studio-staging-api"||
    evidence.environment!=="staging"||evidence.deploymentAuthorized!==false||evidence.liveBindingsVerified!==false||
    authority.revision!==evidence.revision||identity.repository!==evidence.repository||
    identity.worker!==evidence.worker)return fail();
  // Snapshot mutable caller buffers before any asynchronous work.
  const bytes=Uint8Array.from(artifact), target={...identity};
  const sourceDigest=await hash(new TextEncoder().encode(rawConfig));
  if(sourceDigest!==evidence.sourceConfigSha256||sourceDigest!==authority.sourceConfigSha256)return fail();
  const {receipt,package:pkg}=await readVerifiedStudioStagingPackage(authority,bytes,now());
  if(receipt.revision!==evidence.revision||receipt.runId!==evidence.build.runId||
    receipt.runAttempt!==evidence.build.runAttempt||receipt.artifactId!==evidence.build.artifactId||
    receipt.archiveSha256!==evidence.build.archiveSha256)return fail();
  const plan=await planStudioStagingVersion(rawConfig,target,evidence.revision,evidence.configSha256);
  const assets=await planStudioAssets(pkg);
  const moduleSha256=await hash(pkg.module),sourceMapSha256=await hash(pkg.sourceMap);
  return {status:"STUDIO_FIRST_VERSION_ASSEMBLED_ONLY" as const,revision:evidence.revision,
    repository:evidence.repository,worker:evidence.worker,archiveSha256:receipt.archiveSha256,
    configSha256:plan.configSha256,moduleSha256,sourceMapSha256,assetCount:Object.keys(assets.manifest).length,
    assetBytes:assets.total,plan,package:pkg,publicIngressAuthorized:false as const,
    deploymentAuthorized:false as const,liveBindingsVerified:false as const};
}

/** Assembly for the inactive upload. Refuses any evidence that claims a live
 * check this path did not make. */
export async function assembleStudioFirstVersionSource(
  evidence:StudioFirstVersionSource, authority:StudioBuildAuthority, artifact:Uint8Array,
  rawConfig:string, identity:StagingIdentity, now:()=>number=Date.now
){
  if(evidence.status!=="STUDIO_FIRST_VERSION_SOURCE_QUALIFIED_ONLY"||
    evidence.resourceReadbackVerified!==false||evidence.liveDatabaseVerified!==false)return fail();
  return assembleSource(evidence,authority,artifact,rawConfig,identity,now);
}

/** Internal read-only assembly. All inputs are obtained by trusted broker readers,
 * never an HTTP caller. Reverify the original artifact, not a second build.
 * The result carries exact bytes in memory and is not a public receipt or
 * authorization to upload or activate. Requires live resources and a database
 * receipt under 15 minutes old: the level any activation must start from. */
export async function assembleStudioFirstVersion(
  evidence:Evidence, authority:StudioBuildAuthority, artifact:Uint8Array,
  rawConfig:string, identity:StagingIdentity, now:()=>number=Date.now
){
  if(evidence.status!=="STUDIO_RELEASE_EVIDENCE_QUALIFIED_ONLY"||
    evidence.resourceReadbackVerified!==true||
    evidence.migration.status!=="MIGRATION_SOURCE_CONTINUITY_ONLY"||
    evidence.migration.revision!==evidence.revision||evidence.migration.liveDatabaseVerified!==false||
    !fresh(evidence,now()))return fail();
  const assembled=await assembleSource(evidence,authority,artifact,rawConfig,identity,now);
  return fresh(evidence,now())?assembled:fail();
}


/** Explicit receipt projection: never serialize the private plan, bindings,
 * raw config, modules, maps, assets, credentials or provider requests. */
export async function qualifyStudioFirstVersionAssembly(
  evidence:Evidence, authority:StudioBuildAuthority, artifact:Uint8Array,
  rawConfig:string, identity:StagingIdentity, now:()=>number=Date.now
){
  const a=await assembleStudioFirstVersion(evidence,authority,artifact,rawConfig,identity,now);
  return {status:a.status,revision:a.revision,repository:a.repository,worker:a.worker,
    archiveSha256:a.archiveSha256,configSha256:a.configSha256,
    moduleSha256:a.moduleSha256,sourceMapSha256:a.sourceMapSha256,
    moduleBytes:a.package.module.length,sourceMapBytes:a.package.sourceMap.length,
    assetCount:a.assetCount,assetBytes:a.assetBytes,
    publicIngressAuthorized:false as const,deploymentAuthorized:false as const,
    liveBindingsVerified:false as const,writePermissionVerified:false as const};
}
