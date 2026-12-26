import type { StudioBuildAuthority } from "./studio-staging-build-evidence";
import type { StagingIdentity } from "./typescript-staging-recipe";
import type { qualifyStudioStagingReleaseEvidence } from "./studio-staging-readiness";
import { assembleStudioFirstVersion } from "./studio-first-version-assembly";
import { coordinateStudioFirstVersion } from "./studio-first-version-coordinator";
import { qualifyStudioWorkerMarker,readStudioFirstVersionTarget,readStudioUploadedVersionTarget,type StudioTargetProvider } from "./studio-staging-target";
import { uploadStudioAssets } from "./studio-staging-assets";
import { uploadStudioIsolatedVersion } from "./studio-isolated-version-provider";
import { qualifyStudioFirstVersionApproval } from "./studio-first-version-intent";
import { atStep,type StudioFirstVersionTrace } from "./studio-first-version-refusal";

type Evidence=Awaited<ReturnType<typeof qualifyStudioStagingReleaseEvidence>>;
type Provider=StudioTargetProvider;
type Intent={workerId:string;revision:string;archiveSha256:string;configSha256:string};
type Phase="before-claim"|"after-claim"|"before-assets"|"before-version"|"after-version";
type Preconditions=(intent:Readonly<Intent>,phase:Phase)=>Promise<void>;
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
  db:D1Database|undefined;provider:Provider;assertAuthorizedAndCurrent:Preconditions;
  now?:()=>number;
  /** Receives the exact step and the first safe failure reason. */
  trace?:StudioFirstVersionTrace;
  /** Same target reads, run elsewhere to stay within the request budget. */
  target?:{empty(marker:unknown):Promise<unknown>;uploaded(marker:unknown,versionId:string):Promise<unknown>};
}){
  if(!deps.db||typeof deps.assertAuthorizedAndCurrent!=="function")return fail();
  const now=deps.now??Date.now;
  const trace=deps.trace??{step:"GATE"};
  const evidence=structuredClone(input.evidence),authority=structuredClone(input.authority);
  const marker=structuredClone(input.marker),provider={...deps.provider};
  const approval=structuredClone(input.reviewedApproval);
  const target=deps.target??{empty:(value:unknown)=>readStudioFirstVersionTarget(value,provider),
    uploaded:(value:unknown,versionId:string)=>readStudioUploadedVersionTarget(value,versionId,provider)};
  const fixed=qualifyStudioWorkerMarker(marker);
  const assembled=await atStep(trace,"ASSEMBLY",()=>
    assembleStudioFirstVersion(evidence,authority,input.artifact,input.rawConfig,{...input.identity},now));
  const intent=Object.freeze({workerId:fixed.workerId,revision:assembled.revision,
    archiveSha256:assembled.archiveSha256,configSha256:assembled.configSha256});
  qualifyStudioFirstVersionApproval(approval,intent);
  const current=async(phase:Phase)=>{
    await deps.assertAuthorizedAndCurrent(intent,phase);
    const checked=typeof evidence.database.checkedAt==="string"?Date.parse(evidence.database.checkedAt):NaN;
    const observed=now();
    if(!Number.isFinite(checked)||!Number.isFinite(observed)||checked>observed||observed-checked>15*60*1000)return fail();
  };
  await atStep(trace,"BEFORE_CLAIM",()=>current("before-claim"));
  // Do not acquire a claim for a preflight that already failed. This checks
  // authority/freshness only; provider isolation is re-read under the claim.
  trace.step="CLAIM";
  return coordinateStudioFirstVersion(deps.db,intent,async()=>{
    await atStep(trace,"AFTER_CLAIM",()=>current("after-claim"));
    await atStep(trace,"TARGET",()=>target.empty(marker));
    await atStep(trace,"BEFORE_ASSETS",()=>current("before-assets"));
    const assets=await atStep(trace,"ASSETS",async()=>{
      const uploaded=await uploadStudioAssets(assembled.package,provider);
      return uploaded.assetCount!==assembled.assetCount||uploaded.bytes!==assembled.assetBytes?fail():uploaded;
    });
    // Last check before the only write that matters: approval still valid and main
    // unmoved. The claim excludes a second upload, and the target is read again
    // on the created version, where exactly one version must exist.
    await atStep(trace,"BEFORE_VERSION",()=>current("before-version"));
    const receipt=await atStep(trace,"VERSION",()=>uploadStudioIsolatedVersion(assembled,assets.completion,provider));
    await atStep(trace,"UPLOADED_TARGET",()=>target.uploaded(marker,receipt.versionId));
    // Do not record success past the approval, its token or the receipt lifetime.
    await atStep(trace,"AFTER_VERSION",()=>current("after-version"));
    trace.step="RECORD";
    return receipt;
  });
}
