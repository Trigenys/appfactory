/**
 * Qualification primitive, not yet an enabled brownfield recipe.
 * The caller must obtain the environment-specific resource identities from
 * trusted AppFactory inventory. Never derive them from caller-supplied config.
 * Strict JSON (a subset of JSONC) deliberately rejects ambiguous syntax.
 */
import { r2BucketName } from "./r2-provisioning";

export type StagingIdentity = Readonly<{
  repository: string;
  worker: string;
  hyperdriveId: string;
  mediaBucket: string;
}>;
export class StagingRecipeError extends Error {
  constructor(readonly code: string) { super(code); this.name = "StagingRecipeError"; }
}
const fail = (): never => { throw new StagingRecipeError("STAGING_CONFIG_NOT_ISOLATED"); };
const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return fail();
  return v as Record<string, unknown>;
};
const allowed = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).every(k => keys.includes(k));

export function qualifyTypeScriptStagingConfig(raw: string, identity: StagingIdentity): string {
  const slug = identity.repository.match(/^Trigenys\/([a-z0-9][a-z0-9-]{0,45})$/)?.[1];
  let expectedBucket: string;
  try { expectedBucket = r2BucketName(identity.repository, "staging"); } catch { return fail(); }
  if (!slug || identity.worker !== slug + "-staging-api" ||
      identity.mediaBucket !== expectedBucket ||
      !/^[0-9a-f]{32}$/.test(identity.hyperdriveId) ||
      /^0+$/.test(identity.hyperdriveId)) return fail();
  let c: Record<string, unknown>;
  try { c = obj(JSON.parse(raw)); } catch { return fail(); }
  if (!allowed(c, ["$schema","name","main","compatibility_date","compatibility_flags",
      "workers_dev","preview_urls","upload_source_maps","observability","assets","vars","hyperdrive","r2_buckets"]) ||
      c.name !== identity.worker || c.main !== "src/index.ts" ||
      c.workers_dev !== false || c.preview_urls !== false) return fail();
  // No routes, cron, service/queue/KV/D1/DO bindings or alternate env overrides
  // in this initial isolated recipe. New capabilities require explicit review.
  const vars = obj(c.vars);
  for (const [key,value] of Object.entries(vars)) {
    if (typeof value !== "string") return fail();
    if (/^INTEGRATION_.*_MODE$/.test(key) && value !== "mock") return fail();
    if (/^(ROADMAP_SYNC_ENABLED|RECONCILIATION_SYNC_ENABLED)$/.test(key) && value !== "false") return fail();
    if (/(TOKEN|SECRET|PASSWORD|API_KEY)/i.test(key)) return fail();
    // Reject external origins until a distinct integration contract is qualified.
    if (/https?:\/\//i.test(value)) return fail();
  }
  for (const key of ["INTEGRATION_PUBLISHER_MODE","INTEGRATION_CMS_MODE","INTEGRATION_RADAR_MODE",
    "INTEGRATION_EMAIL_MODE","INTEGRATION_WHATSAPP_MODE","INTEGRATION_LLM_MODE","INTEGRATION_METRICS_MODE"]) {
    if (vars[key] !== "mock") return fail();
  }
  const hd = c.hyperdrive, r2 = c.r2_buckets;
  if (!Array.isArray(hd) || hd.length !== 1 || !Array.isArray(r2) || r2.length !== 1) return fail();
  const h = obj(hd[0]), b = obj(r2[0]);
  if (!allowed(h, ["binding","id"]) || h.binding !== "HYPERDRIVE" ||
      h.id !== "appfactory-managed-hyperdrive" ||
      !allowed(b, ["binding","bucket_name"]) ||
      !["VISUALS","MEDIA_BUCKET"].includes(String(b.binding)) ||
      b.bucket_name !== identity.mediaBucket) return fail();
  // Serialize only the parsed object; deploy never uses the original raw text.
  return JSON.stringify({...c, hyperdrive:[{binding:"HYPERDRIVE",id:identity.hyperdriveId}]},null,2);
}

export function stagingWranglerCommand(root: "/backend" | "/services/api", worker: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,47}-staging-api$/.test(worker)) return fail();
  if (root !== "/backend" && root !== "/services/api") return fail();
  const invocation = root === "/services/api" ? "npm exec --no -- wrangler" : "./node_modules/.bin/wrangler";
  // This file is the validated, serialized artifact, not a repo-selected config.
  return invocation + " deploy --config .appfactory-qualified-staging.json --name " + worker;
}

/** Studio's first release has no ingress and no live integrations. This is
 * intentionally narrower than the reusable staging primitive above. Any new
 * capability needs a reviewed change to this contract before deployment.
 */
const STUDIO_STAGING_FIXED_CONFIG = {
  "$schema": "../../node_modules/wrangler/config-schema.json",
  "name": "trigenys-studio-staging-api",
  "main": "src/index.ts",
  "compatibility_date": "2026-11-01",
  "compatibility_flags": [
    "nodejs_compat"
  ],
  "workers_dev": false,
  "preview_urls": false,
  "upload_source_maps": true,
  "observability": {
    "enabled": true
  },
  "assets": {
    "directory": "../../apps/web/dist",
    "binding": "ASSETS",
    "not_found_handling": "single-page-application",
    "run_worker_first": [
      "/*",
      "!/assets/*",
      "!/favicon.svg"
    ]
  },
  "vars": {
    "SERVICE_NAME": "trigenys-studio-staging-api",
    "ROADMAP_SYNC_ENABLED": "false",
    "RECONCILIATION_SYNC_ENABLED": "false",
    "INSIGHT_STUDIO_PUBLISHING_ENABLED": "false",
    "ALLOW_DEMO_IMPORTS": "false",
    "INTEGRATION_PUBLISHER_MODE": "mock",
    "INTEGRATION_CMS_MODE": "mock",
    "INTEGRATION_RADAR_MODE": "mock",
    "INTEGRATION_METRICS_MODE": "mock",
    "INTEGRATION_EMAIL_MODE": "mock",
    "INTEGRATION_WHATSAPP_MODE": "mock",
    "INTEGRATION_LLM_MODE": "mock",
    "INTEGRATION_MEDIA_MODE": "mock",
    "WHATSAPP_NOTIFY_EVENTS": "",
    "PASSKEY_RP_NAME": "Trigenys Studio Staging"
  }
} as const;
function sameShape(a:unknown,b:unknown):boolean {
  if(a===b)return true;
  if(Array.isArray(a)||Array.isArray(b))
    return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>sameShape(v,b[i]));
  if(!a||!b||typeof a!=="object"||typeof b!=="object")return false;
  const x=a as Record<string,unknown>,y=b as Record<string,unknown>;
  return Object.keys(x).length===Object.keys(y).length&&Object.keys(x).every(k=>Object.hasOwn(y,k)&&sameShape(x[k],y[k]));
}
export function qualifyStudioStagingRelease(raw:string,identity:StagingIdentity):{config:string;deployCommand:string} {
  if(identity.repository!=="Trigenys/trigenys-studio"||identity.worker!=="trigenys-studio-staging-api"||
     identity.mediaBucket!=="staging-trigenys-studio-media-isolated")return fail();
  const qualified=qualifyTypeScriptStagingConfig(raw,identity);
  const c=obj(JSON.parse(qualified));
  const {hyperdrive,r2_buckets,...rest}=c;
  if(!sameShape(rest,STUDIO_STAGING_FIXED_CONFIG)||
     !sameShape(hyperdrive,[{binding:"HYPERDRIVE",id:identity.hyperdriveId}])||
     !sameShape(r2_buckets,[{binding:"VISUALS",bucket_name:identity.mediaBucket}]))return fail();
  return {config:qualified,deployCommand:stagingWranglerCommand("/services/api",identity.worker)};
}


/** Pure projection for the initial isolated Worker version. The source config
 * is revalidated using the existing Studio-only recipe, and must match the
 * digest already obtained from the independently qualified resource receipt.
 * Worker-level settings are deliberately distinct from version settings.
 * No token, provider mutation, or deployment permission is returned.
 */
export async function planStudioStagingVersion(
  raw:string,identity:StagingIdentity,revision:string,expectedConfigSha256:string
) {
  if(!/^[a-f0-9]{40}$/.test(revision)||! /^[a-f0-9]{64}$/.test(expectedConfigSha256))return fail();
  const qualified=qualifyStudioStagingRelease(raw,identity);
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(qualified.config))),n=>n.toString(16).padStart(2,"0")).join("");
  if(digest!==expectedConfigSha256)return fail();
  const fixed=STUDIO_STAGING_FIXED_CONFIG;
  // Do not copy arbitrary configuration keys into provider metadata.
  const bindings=[
    ...Object.entries(fixed.vars).map(([name,value])=>({type:"plain_text" as const,name,text:value})),
    {type:"hyperdrive" as const,name:"HYPERDRIVE",id:identity.hyperdriveId},
    {type:"r2_bucket" as const,name:"VISUALS",bucket_name:identity.mediaBucket},
    {type:"assets" as const,name:"ASSETS"}
  ];
  return {
    status:"STUDIO_VERSION_PLAN_ONLY" as const,
    repository:identity.repository,worker:identity.worker,revision,configSha256:digest,
    environment:"staging" as const,
    version:{
      main_module:"index.js",
      compatibility_date:fixed.compatibility_date,
      compatibility_flags:[...fixed.compatibility_flags],
      annotations:{"workers/tag":"studio-staging-"+revision,"workers/message":"Studio isolated staging "+revision},
      bindings,
      assets:{config:{base_path:"/",html_handling:"auto-trailing-slash",
        not_found_handling:fixed.assets.not_found_handling,
        run_worker_first:[...fixed.assets.run_worker_first]}}
    },
    moduleParts:[
      {name:"index.js",content_type:"application/javascript+module"},
      {name:"index.js.map",content_type:"application/source-map"}
    ],
    workerSettings:{observability:{enabled:true},workersDev:false,previewsEnabled:false},
    ingress:{routes:[],customDomains:[],schedules:[],buildTriggers:[]},
    deploymentAuthorized:false as const,
    liveBindingsVerified:false as const
  };
}
