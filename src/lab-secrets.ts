import type { Env } from "./types";

const HEALTHCHECKS_API = "https://healthchecks.io/api/v3";
const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const PING_URL = /^https:\/\/hc-ping\.com\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const CHECK_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export interface LabCheck {
  /** Both the check name and its slug: the reconciliation identity. */
  slug: string;
  timeoutSeconds: number;
  graceSeconds: number;
  workerName: string;
  secretName: string;
}

export interface LabReader {
  bucket: string;
  prefix: string;
  ttlSeconds: number;
  workerName: string;
  secretName: string;
}

export interface LabProfile {
  /** Every Worker and check of the profile must start with this prefix. */
  scope: string;
  checks: LabCheck[];
  reader: LabReader;
}

/** Reviewed server-side allowlist. A caller names a profile; it never supplies a target. */
export const LAB_PROFILES: Readonly<Record<string, LabProfile>> = {
  sec04a: {
    scope: "sec04a-lab-",
    checks: [
      { slug: "sec04a-lab-presence", timeoutSeconds: 60, graceSeconds: 150,
        workerName: "sec04a-lab-heartbeat", secretName: "HEARTBEAT_PING_URL" },
      { slug: "sec04a-lab-queue-watch", timeoutSeconds: 300, graceSeconds: 600,
        workerName: "sec04a-lab-heartbeat", secretName: "QUEUE_WATCH_PING_URL" }
    ],
    reader: {
      bucket: "trigenys-secops-lab-sec04", prefix: "evidence/v1/lab-a/", ttlSeconds: 3600,
      workerName: "sec04a-lab-reader", secretName: "R2_READER_CREDENTIALS"
    }
  }
};

const OPERATIONS = ["healthchecks", "healthchecks-remove", "r2-read"] as const;
export type LabOperation = typeof OPERATIONS[number];

export interface LabSecretsDependencies {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  listSecretNames: (env: Env, workerName: string) => Promise<Set<string>>;
  putSecret: (env: Env, workerName: string, name: string, value: string) => Promise<void>;
  now?: () => number;
}

export type LabSecretsResult = {
  status: "ALREADY_CONFIGURED" | "PROVISIONED" | "ALREADY_REMOVED" | "REMOVED";
  profile: string;
  operation: LabOperation;
  /** Names only. Never a URL, an identifier or a key. */
  changed: string[];
  expiresAt?: string;
};

export class LabSecretsError extends Error {
  constructor(readonly status: 400 | 403 | 409 | 502 | 503, readonly code: string) {
    super(code);
  }
}

/** Set on a check once its address is stored in the Worker; the secret itself cannot be read back. */
const STORED_TAG = "secret-stored";

type Check = { slug?: unknown; name?: unknown; tags?: unknown; timeout?: unknown; grace?: unknown; uuid?: unknown; ping_url?: unknown };

export function assertLabScope(profile: LabProfile): void {
  const names = [profile.reader.workerName, ...profile.checks.flatMap(check => [check.workerName, check.slug])];
  if (!/^[a-z0-9]+-lab-$/.test(profile.scope) ||
      names.some(name => !name.startsWith(profile.scope) || !/^[a-z0-9-]{1,63}$/.test(name)) ||
      !profile.reader.prefix.endsWith("/") || profile.reader.ttlSeconds > 3600) {
    throw new LabSecretsError(503, "LAB_PROFILE_INVALID");
  }
}

function parseRequest(input: unknown): { name: string; profile: LabProfile; operation: LabOperation } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new LabSecretsError(400, "LAB_REQUEST_INVALID");
  }
  const body = input as Record<string, unknown>;
  if (Object.keys(body).sort().join(",") !== "operation,profile" || typeof body.profile !== "string" ||
      !OPERATIONS.includes(body.operation as LabOperation)) {
    throw new LabSecretsError(400, "LAB_REQUEST_INVALID");
  }
  if (!Object.hasOwn(LAB_PROFILES, body.profile)) throw new LabSecretsError(403, "LAB_PROFILE_NOT_APPROVED");
  const profile = LAB_PROFILES[body.profile];
  assertLabScope(profile);
  return { name: body.profile, profile, operation: body.operation as LabOperation };
}

/** Provider bodies may hold credentials: only the reviewed code leaves this function. */
async function requestJson(
  deps: LabSecretsDependencies, url: string, init: RequestInit, provider: "HEALTHCHECKS" | "CLOUDFLARE_R2"
): Promise<{ status: number; body: unknown }> {
  let response: Response;
  try {
    response = await deps.fetch(url, { ...init, redirect: "manual" });
  } catch {
    throw new LabSecretsError(502, `${provider}_REQUEST_FAILED`);
  }
  if (!response.ok) {
    throw new LabSecretsError(502, response.status === 401 || response.status === 403
      ? `${provider}_PERMISSION_DENIED` : `${provider}_UNAVAILABLE`);
  }
  try {
    return { status: response.status, body: await response.json() };
  } catch {
    throw new LabSecretsError(502, `${provider}_RESPONSE_INVALID`);
  }
}

function healthchecksHeaders(env: Env): Record<string, string> {
  if (!env.HEALTHCHECKS_API_KEY) throw new LabSecretsError(503, "HEALTHCHECKS_API_KEY_NOT_CONFIGURED");
  return { "X-Api-Key": env.HEALTHCHECKS_API_KEY, "Content-Type": "application/json" };
}

async function findCheck(env: Env, deps: LabSecretsDependencies, slug: string): Promise<Check | undefined> {
  const { body } = await requestJson(deps, `${HEALTHCHECKS_API}/checks/?slug=${encodeURIComponent(slug)}`,
    { method: "GET", headers: healthchecksHeaders(env) }, "HEALTHCHECKS");
  const checks = (body as { checks?: unknown } | null)?.checks;
  if (!Array.isArray(checks) || checks.some(check => check?.slug !== slug)) {
    throw new LabSecretsError(502, "HEALTHCHECKS_RESPONSE_INVALID");
  }
  if (checks.length > 1) throw new LabSecretsError(409, "HEALTHCHECKS_CHECK_AMBIGUOUS");
  return checks[0] as Check | undefined;
}

async function workerSecrets(env: Env, deps: LabSecretsDependencies, workerName: string): Promise<Set<string>> {
  try {
    return await deps.listSecretNames(env, workerName);
  } catch {
    throw new LabSecretsError(502, "LAB_WORKER_LOOKUP_FAILED");
  }
}

async function writeSecret(
  env: Env, deps: LabSecretsDependencies, workerName: string, secretName: string, value: string
): Promise<void> {
  try {
    await deps.putSecret(env, workerName, secretName, value);
  } catch {
    throw new LabSecretsError(502, "LAB_SECRET_WRITE_FAILED");
  }
}

async function ensureChecks(env: Env, deps: LabSecretsDependencies, profile: LabProfile): Promise<string[]> {
  const headers = healthchecksHeaders(env);
  const changed: string[] = [];
  for (const target of profile.checks) {
    const secrets = await workerSecrets(env, deps, target.workerName);
    const existing = await findCheck(env, deps, target.slug);
    if (existing && existing.name === target.slug && existing.timeout === target.timeoutSeconds &&
        existing.grace === target.graceSeconds && existing.tags === STORED_TAG && secrets.has(target.secretName)) {
      continue;
    }
    // `unique` makes a retry after a lost response update the same check, never add one.
    const upsert = async (tags: string): Promise<string> => {
      const check = (await requestJson(deps, `${HEALTHCHECKS_API}/checks/`, {
        method: "POST", headers,
        body: JSON.stringify({ name: target.slug, slug: target.slug, tags, timeout: target.timeoutSeconds,
          grace: target.graceSeconds, channels: "*", unique: ["slug"] })
      }, "HEALTHCHECKS")).body as Check | null;
      if (typeof check?.ping_url !== "string" || !PING_URL.test(check.ping_url) || check.slug !== target.slug) {
        throw new LabSecretsError(502, "HEALTHCHECKS_RESPONSE_INVALID");
      }
      return check.ping_url;
    };
    // The tag is set only after the write: a stale secret from a removed check, or an
    // interrupted run, is therefore always repaired by the next run.
    await writeSecret(env, deps, target.workerName, target.secretName, await upsert(""));
    await upsert(STORED_TAG);
    changed.push(target.secretName);
  }
  return changed;
}

async function removeChecks(env: Env, deps: LabSecretsDependencies, profile: LabProfile): Promise<string[]> {
  const headers = healthchecksHeaders(env);
  const removed: string[] = [];
  for (const target of profile.checks) {
    const check = await findCheck(env, deps, target.slug);
    if (!check) continue;
    if (typeof check.uuid !== "string" || !CHECK_ID.test(check.uuid)) {
      throw new LabSecretsError(502, "HEALTHCHECKS_RESPONSE_INVALID");
    }
    await requestJson(deps, `${HEALTHCHECKS_API}/checks/${check.uuid}`, { method: "DELETE", headers }, "HEALTHCHECKS");
    removed.push(target.slug);
  }
  return removed;
}

/**
 * Derives short-lived, read-only, single-prefix R2 access from the R2 token AppFactory
 * already holds. All parts go in one secret, so a renewal can never mix two credentials.
 */
async function issueReader(env: Env, deps: LabSecretsDependencies, reader: LabReader): Promise<string> {
  const token = env.CLOUDFLARE_R2_TOKEN;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  // No fallback to a broader token: the parent sets the ceiling of what is derived.
  if (!token || !account || !/^[a-f0-9]{32}$/.test(account)) {
    throw new LabSecretsError(503, "CLOUDFLARE_R2_TOKEN_NOT_CONFIGURED");
  }
  await workerSecrets(env, deps, reader.workerName);
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const base = `${CLOUDFLARE_API}/accounts/${account}`;
  const verified = (await requestJson(deps, `${base}/tokens/verify`, { method: "GET", headers }, "CLOUDFLARE_R2"))
    .body as { result?: { id?: unknown; status?: unknown } } | null;
  const parentAccessKeyId = verified?.result?.id;
  if (verified?.result?.status !== "active" || typeof parentAccessKeyId !== "string" ||
      !/^[a-f0-9]{32}$/.test(parentAccessKeyId)) {
    throw new LabSecretsError(502, "CLOUDFLARE_R2_RESPONSE_INVALID");
  }
  const expiresAt = new Date((deps.now ?? Date.now)() + reader.ttlSeconds * 1000).toISOString();
  const issued = (await requestJson(deps, `${base}/r2/temp-access-credentials`, {
    method: "POST", headers,
    body: JSON.stringify({ bucket: reader.bucket, prefixes: [reader.prefix], permission: "object-read-only",
      parentAccessKeyId, ttlSeconds: reader.ttlSeconds })
  }, "CLOUDFLARE_R2")).body as { success?: unknown; result?: Record<string, unknown> } | null;
  const { accessKeyId, secretAccessKey, sessionToken } = issued?.result ?? {};
  if (issued?.success !== true ||
      [accessKeyId, secretAccessKey, sessionToken].some(value => typeof value !== "string" || !value)) {
    throw new LabSecretsError(502, "CLOUDFLARE_R2_RESPONSE_INVALID");
  }
  await writeSecret(env, deps, reader.workerName, reader.secretName, JSON.stringify({
    endpoint: `https://${account}.r2.cloudflarestorage.com`, bucket: reader.bucket, prefix: reader.prefix,
    accessKeyId, secretAccessKey, sessionToken, expiresAt
  }));
  return expiresAt;
}

/** Writes provider-derived lab secrets into approved lab Workers. The receipt holds names only. */
export async function provisionLabSecrets(
  env: Env, input: unknown, deps: LabSecretsDependencies
): Promise<LabSecretsResult> {
  const { name, profile, operation } = parseRequest(input);
  if (operation === "r2-read") {
    const expiresAt = await issueReader(env, deps, profile.reader);
    return { status: "PROVISIONED", profile: name, operation, changed: [profile.reader.secretName], expiresAt };
  }
  if (operation === "healthchecks-remove") {
    const changed = await removeChecks(env, deps, profile);
    return { status: changed.length ? "REMOVED" : "ALREADY_REMOVED", profile: name, operation, changed };
  }
  const changed = await ensureChecks(env, deps, profile);
  return { status: changed.length ? "PROVISIONED" : "ALREADY_CONFIGURED", profile: name, operation, changed };
}
