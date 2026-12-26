import type { Env } from "./types";

export function requireStudioUploadEnabled(env:Pick<Env,"STUDIO_FIRST_VERSION_UPLOAD_ENABLED"|"CLOUDFLARE_ACCOUNT_ID"|"CLOUDFLARE_API_TOKEN"|"CLOUDFLARE_PAGES_D1_TOKEN"|"COMMAND_CENTER_DB">){
  // Absent by default. Operator must independently verify the existing write
  // token policy and execution budget before enabling; no automatic grant.
  if(env.STUDIO_FIRST_VERSION_UPLOAD_ENABLED!=="true"||!env.COMMAND_CENTER_DB||
    !env.CLOUDFLARE_ACCOUNT_ID||!env.CLOUDFLARE_API_TOKEN?.trim()||!env.CLOUDFLARE_PAGES_D1_TOKEN?.trim())
    throw Error("STUDIO_FIRST_VERSION_UPLOAD_DISABLED");
}
