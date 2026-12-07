import type { StudioBuildAuthority } from "./studio-staging-build-evidence";
import type { StagingIdentity } from "./typescript-staging-recipe";
import type { qualifyStudioStagingReleaseEvidence } from "./studio-staging-readiness";
import { readVerifiedStudioStagingPackage } from "./studio-staging-build-evidence";
import { planStudioStagingVersion } from "./typescript-staging-recipe";
import { planStudioAssets } from "./studio-staging-assets";

type Evidence = Awaited<ReturnType<typeof qualifyStudioStagingReleaseEvidence>>;
const fail=():never=>{throw Error("STUDIO_FIRST_VERSION_ASSEMBLY_UNQUALIFIED");};
const hash=async (bytes:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer)),n=>n.toString(16).padStart(2,"0")).join("");
function fresh(e:Evidence,now:number){
  const time=typeof e.database.checkedAt==="string"?Date.parse(e.database.checkedAt):NaN;
  return e.database.status==="VERIFIED_FRESH_STAGING_DB_RECEIPT"&&
    e.database.revision===e.revision&&e.database.liveDatabaseVerifiedAtReceipt===true&&
    e.database.deploymentAuthorized===false&&Number.isFinite(time)&&Number.isFinite(now)&&time<=now&&now-time<=15*60*1000;
}

/** Internal read-only assembly. All inputs are obtained by trusted broker readers,
 * never an HTTP caller. Reverify the original artifact, not a second build.
 * The result carries exact bytes in memory and is not a public receipt or
 * authorization to upload. A later execution must recheck head, target,
 * credentials, fresh evidence, and acquire the existing durable claim. */
export async function assembleStudioFirstVersion(
  evidence:Evidence, authority:StudioBuildAuthority, artifact:Uint8Array,
  rawConfig:string, identity:StagingIdentity, now:()=>number=Date.now
){
  if(evidence.status!=="STUDIO_RELEASE_EVIDENCE_QUALIFIED_ONLY"||
    evidence.repository!=="Trigenys/trigenys-studio"||evidence.worker!=="trigenys-studio-staging-api"||
    evidence.environment!=="staging"||evidence.deploymentAuthorized!==false||
    evidence.liveBindingsVerified!==false||evidence.resourceReadbackVerified!==true||
    evidence.migration.status!=="MIGRATION_SOURCE_CONTINUITY_ONLY"||
    evidence.migration.revision!==evidence.revision||evidence.migration.liveDatabaseVerified!==false||
    authority.revision!==evidence.revision||identity.repository!==evidence.repository||
    identity.worker!==evidence.worker||!fresh(evidence,now()))return fail();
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
  if(!fresh(evidence,now()))return fail();
  return {status:"STUDIO_FIRST_VERSION_ASSEMBLED_ONLY" as const,revision:evidence.revision,
    repository:evidence.repository,worker:evidence.worker,archiveSha256:receipt.archiveSha256,
    configSha256:plan.configSha256,moduleSha256,sourceMapSha256,assetCount:Object.keys(assets.manifest).length,
    assetBytes:assets.total,plan,package:pkg,publicIngressAuthorized:false as const,
    deploymentAuthorized:false as const,liveBindingsVerified:false as const};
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
