import type { StudioBuildAuthority } from "./studio-staging-build-evidence";
import type { StagingIdentity } from "./typescript-staging-recipe";
import type { qualifyStudioStagingReleaseEvidence } from "./studio-staging-readiness";
import { assembleStudioFirstVersion } from "./studio-first-version-assembly";
import { coordinateStudioFirstVersion } from "./studio-first-version-coordinator";
import { qualifyStudioWorkerMarker,readStudioFirstVersionTarget,readStudioUploadedVersionTarget,type StudioTargetProvider } from "./studio-staging-target";
import { uploadStudioAssets } from "./studio-staging-assets";
import { uploadStudioIsolatedVersion } from "./studio-isolated-version-provider";
import { qualifyStudioFirstVersionApproval } from "./studio-first-version-intent";

type Evidence=Awaited<ReturnType<typeof qualifyStudioStagingReleaseEvidence>>;
type Provider=StudioTargetProvider;
type Intent={workerId:string;revision:string;archiveSha256:string;configSha256:string};
type Preconditions=(intent:Readonly<Intent>)=>Promise<void>;
const fail=():never=>{throw Error("STUDIO_FIRST_VERSION_EXECUTION_UNQUALIFIED");};

/** Internal composition only. No HTTP entrypoint. A future trusted caller must
 * establish specific release authority and implement the current-head/resource
 * preconditions using internal readers; a qualification receipt is not authority.
 * Do not enable until the actual runtime and credential scopes are qualified.
 */
export async function executeStudioFirstVersion(input:{
  evidence:Evidence;authority:StudioBuildAuthority;artifact:Uint8Array;
  rawConfig:string;identity:StagingIdentity;marker:unknown;reviewedApproval:unknown;
},deps:{
  db:D1Database|undefined;provider:Provider;writeApiToken:string;assertAuthorizedAndCurrent:Preconditions;
  now?:()=>number;
}){
  if(!deps.db||typeof deps.assertAuthorizedAndCurrent!=="function"||!deps.provider.routesReadToken?.trim()||!deps.writeApiToken?.trim())return fail();
  const now=deps.now??Date.now;
  const evidence=structuredClone(input.evidence),authority=structuredClone(input.authority);
  const marker=structuredClone(input.marker),provider={...deps.provider};
  const approval=structuredClone(input.reviewedApproval);
  const writeProvider={...provider,apiToken:deps.writeApiToken};
  const fixed=qualifyStudioWorkerMarker(marker);
  const assembled=await assembleStudioFirstVersion(evidence,authority,input.artifact,input.rawConfig,{...input.identity},now);
  const intent=Object.freeze({workerId:fixed.workerId,revision:assembled.revision,
    archiveSha256:assembled.archiveSha256,configSha256:assembled.configSha256});
  qualifyStudioFirstVersionApproval(approval,intent);
  const current=async()=>{
    await deps.assertAuthorizedAndCurrent(intent);
    const checked=typeof evidence.database.checkedAt==="string"?Date.parse(evidence.database.checkedAt):NaN;
    const observed=now();
    if(!Number.isFinite(checked)||!Number.isFinite(observed)||checked>observed||observed-checked>15*60*1000)return fail();
  };
  await current();
  // Do not acquire a claim for a preflight that already failed. This checks
  // authority/freshness only; provider isolation is re-read under the claim.
  return coordinateStudioFirstVersion(deps.db,intent,async()=>{
    await current();
    await readStudioFirstVersionTarget(marker,provider);
    await current();
    const assets=await uploadStudioAssets(assembled.package,writeProvider);
    if(assets.assetCount!==assembled.assetCount||assets.bytes!==assembled.assetBytes)return fail();
    // Fresh authority/current revision after the asset transfer, before version creation.
    await current();
    await readStudioFirstVersionTarget(marker,provider);
    await current();
    const receipt=await uploadStudioIsolatedVersion(assembled,assets.completion,writeProvider);
    await readStudioUploadedVersionTarget(marker,receipt.versionId,provider);
    // Do not record success if the reviewed source changed while uploading.
    await current();
    return receipt;
  });
}
