import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./types";
import { createGitHubAppJwt } from "./github";
import { withStudioReadAuthority } from "./roadmap-reader";
import { prepareStudioStagingReleaseInputs } from "./studio-staging-release-preflight";
import { prepareStudioFirstVersionExecutionInputs } from "./studio-first-version-inputs";
import { STUDIO_APPROVED_FIRST_VERSION as approval } from "./studio-approved-first-version";
import { readStudioFirstVersionTarget,readStudioTargetRecheck,readStudioUploadedVersionTarget } from "./studio-staging-target";
import { getRepositoryHeadSha } from "./idempotency";
import { requireStudioUploadEnabled } from "./studio-upload-gate";
import { safeStudioReason } from "./studio-first-version-refusal";

export type StudioRead<T>={ok:true;value:T}|{ok:false;code:string};
type Inputs=Awaited<ReturnType<typeof prepareStudioFirstVersionExecutionInputs>>;
export type StudioCurrentResources={configSha256:string;sourceConfigSha256:string;hyperdriveId:string;mediaBucket:string};
export interface StudioFirstVersionReads{
  inputs():Promise<StudioRead<Inputs>>;
  head():Promise<StudioRead<string>>;
  current():Promise<StudioRead<{head:string;resources:StudioCurrentResources}>>;
  emptyTarget(marker:unknown):Promise<StudioRead<unknown>>;
  recheckTarget(marker:unknown):Promise<StudioRead<unknown>>;
  uploadedTarget(marker:unknown,versionId:string):Promise<StudioRead<unknown>>;
}
// Error classes do not survive the RPC boundary; a fixed code does.
async function read<T>(work:()=>Promise<T>):Promise<StudioRead<T>>{
  try{return {ok:true,value:await work()};}
  catch(error){return {ok:false,code:safeStudioReason(error)};}
}

/** Read-only groups of the one-shot upload, each in its own invocation because
 * outgoing requests are budgeted per invocation. Reached through ctx.exports
 * only: no public route. Methods take no repository, revision, URL or
 * credential, never write, never return a token, and re-check the operator
 * gate themselves. */
export class StudioFirstVersionReader extends WorkerEntrypoint<Env> implements StudioFirstVersionReads{
  inputs(){
    return read(async()=>{
      requireStudioUploadEnabled(this.env);
      return prepareStudioFirstVersionExecutionInputs(approval.revision,approval,this.env);
    });
  }
  head(){return read(()=>this.#authority(getRepositoryHeadSha));}
  /** The preflight itself checks main before and after the resource reads. */
  current(){
    return read(()=>this.#authority(async(token,repository)=>{
      const value=await prepareStudioStagingReleaseInputs(token,this.env,approval.revision,{repository});
      return {head:value.revision,resources:{configSha256:value.configSha256,sourceConfigSha256:value.sourceConfigSha256,
        hyperdriveId:value.identity.hyperdriveId,mediaBucket:value.identity.mediaBucket}};
    }));
  }
  emptyTarget(marker:unknown){return read(()=>readStudioFirstVersionTarget(marker,this.#provider()));}
  recheckTarget(marker:unknown){return read(()=>readStudioTargetRecheck(marker,this.#provider()));}
  uploadedTarget(marker:unknown,versionId:string){
    return read(()=>readStudioUploadedVersionTarget(marker,versionId,this.#provider()));
  }
  #provider(){
    requireStudioUploadEnabled(this.env);
    return {accountId:this.env.CLOUDFLARE_ACCOUNT_ID!,apiToken:this.env.CLOUDFLARE_API_TOKEN!,
      routesReadToken:this.env.CLOUDFLARE_PAGES_D1_TOKEN!,fetcher:((...args)=>fetch(...args)) as typeof fetch};
  }
  #authority<T>(work:Parameters<typeof withStudioReadAuthority<T>>[1]){
    requireStudioUploadEnabled(this.env);
    return withStudioReadAuthority(()=>createGitHubAppJwt(this.env),work);
  }
}
