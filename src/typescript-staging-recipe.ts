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
