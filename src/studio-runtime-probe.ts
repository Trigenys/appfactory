import type { Env } from "./types";
import type { StudioReleasePackage } from "./studio-staging-release-package";
import { createGitHubAppJwt } from "./github";
import { withStudioDbEvidenceReader } from "./roadmap-reader";
import { readVerifiedStudioStagingPackage } from "./studio-staging-build-evidence";
import { planStudioAssets } from "./studio-staging-assets";
import { encodeStudioVersionModules } from "./studio-isolated-version-provider";
import { readStudioFirstVersionTarget,STUDIO_WORKER_MARKER_PATH,StudioTargetReadError } from "./studio-staging-target";

type Phase="ARTIFACT"|"ENCODING"|"TARGET"|"LEDGER"|"HEAD";
export class StudioRuntimeProbeError extends Error{
  constructor(readonly phase:Phase,readonly targetCheck?:string,readonly targetFailure?:string){super("STUDIO_RUNTIME_PROBE_"+phase+"_UNQUALIFIED");this.name="StudioRuntimeProbeError";}
}
async function phase<T>(name:Phase,work:()=>Promise<T>){
  try{return await work();}catch(error){
    if(name==="TARGET"&&error instanceof StudioTargetReadError)throw new StudioRuntimeProbeError(name,error.check,error.failure);
    if(error instanceof StudioRuntimeProbeError)throw error;
    throw new StudioRuntimeProbeError(name);
  }
}
function check(v:unknown){if(!v)throw Error("STUDIO_RUNTIME_PROBE_INVALID");}

/** Exercises the exact module encoder and asset planner without upload tokens,
 * provider mutations or execution of the downloaded application. JSON size
 * includes module array only, not the small provider metadata wrapper. */
export async function measureStudioPackageEncoding(pkg:StudioReleasePackage){
  const assets=await planStudioAssets(pkg);
  const modules=encodeStudioVersionModules(Uint8Array.from(pkg.module),Uint8Array.from(pkg.sourceMap));
  const moduleJson=JSON.stringify({modules});
  return {moduleBytes:pkg.module.length,sourceMapBytes:pkg.sourceMap.length,
    moduleBase64Bytes:modules.reduce((n,m)=>n+m.content_base64.length,0),
    moduleJsonBytes:moduleJson.length,assetCount:Object.keys(assets.manifest).length,assetBytes:assets.total};
}

/** Read-only, exact-main probe. Same scoped GitHub reader, actual broker
 * Cloudflare credential, fixed target, and existing D1 binding.
 * Counts outbound fetches inside the probe, not the preceding OIDC exchange
 * or D1 binding; successful encoding is not full upload memory/CPU proof. */
export async function probeStudioRuntime(revision:string,env:Env){
  let requests=0;
  const fetcher:typeof fetch=async (...args)=>{
    if(++requests>40)throw Error("STUDIO_RUNTIME_PROBE_REQUEST_BUDGET");
    return fetch(...args);
  };
  const path="https://api.github.com/repos/Trigenys/trigenys-studio";
  return withStudioDbEvidenceReader(revision,()=>createGitHubAppJwt(env),async reader=>{
    const build=await phase("ARTIFACT",async()=>{
      const e=await reader.build();
      const p=await readVerifiedStudioStagingPackage(e.authority,e.bytes);
      return {...p,wrapperBytes:e.bytes.length};
    });
    const encoding=await phase("ENCODING",()=>measureStudioPackageEncoding(build.package));
    await phase("TARGET",()=>reader.inputs(async token=>{
      if(!env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN||!env.CLOUDFLARE_PAGES_D1_TOKEN)
        throw new StudioRuntimeProbeError("TARGET","CREDENTIAL","INVARIANT");
      const r=await fetcher(path+"/contents/"+STUDIO_WORKER_MARKER_PATH+"?ref="+revision,{
        headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json","User-Agent":"Trigenys-AppFactory"},
        redirect:"manual",signal:AbortSignal.timeout(15000)});
      if(r.status!==200)throw new StudioRuntimeProbeError("TARGET","MARKER",
        [401,403].includes(r.status)?"DENIED":r.status===404?"NOT_FOUND":r.status===429?"RATE_LIMITED":"PROVIDER_STATUS");
      const file=await r.json() as {encoding?:string;content?:string};
      check(file.encoding==="base64"&&typeof file.content==="string"&&file.content.length<=8192);
      const marker=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(atob(file.content!.replace(/\s/g,"")),c=>c.charCodeAt(0))));
      await readStudioFirstVersionTarget(marker,{accountId:env.CLOUDFLARE_ACCOUNT_ID!,apiToken:env.CLOUDFLARE_API_TOKEN!,routesReadToken:env.CLOUDFLARE_PAGES_D1_TOKEN!,fetcher});
    }));
    const claims=await phase("LEDGER",async()=>{
      check(env.COMMAND_CENTER_DB);
      const row=await env.COMMAND_CENTER_DB!.prepare("SELECT count(*) AS claims FROM appfactory_studio_first_version").first<{claims:number}>();
      check(row?.claims===0);return row!.claims;
    });
    await phase("HEAD",()=>reader.inputs(async token=>{
      const r=await fetcher(path+"/git/ref/heads/main",{headers:{Authorization:"Bearer "+token,
        Accept:"application/vnd.github+json","User-Agent":"Trigenys-AppFactory"},redirect:"manual",signal:AbortSignal.timeout(15000)});
      check(r.status===200);const h=await r.json() as {object?:{sha?:string}};check(h.object?.sha===revision);
    }));
    return {status:"STUDIO_READ_ONLY_RUNTIME_PROBE_SUCCEEDED" as const,revision,
      archiveSha256:build.receipt.archiveSha256,wrapperBytes:build.wrapperBytes,...encoding,
      probeFetches:requests,emptyTargetVerified:true as const,ledgerClaims:claims,
      deploymentAuthorized:false as const,liveBindingsVerified:false as const,fullUploadCapacityVerified:false as const};
  },fetcher);
}
