import type { CloudflareApiResponse, Env } from "./types";

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const PRIVATE_MEDIA_RECIPE = "private-media";

interface R2Bucket {
  name: string;
  creation_date?: string;
  jurisdiction?: string;
  location?: string;
  storage_class?: string;
}

interface ManagedDomain {
  bucketId: string;
  domain: string;
  enabled: boolean;
}

export interface R2ProvisioningRequest {
  repository: string;
  recipe: typeof PRIVATE_MEDIA_RECIPE;
}

export interface R2ProvisioningResult {
  repository: string;
  recipe: typeof PRIVATE_MEDIA_RECIPE;
  bucket: {
    name: string;
    created: boolean;
    publicManagedDomainEnabled: false;
  };
  workerBinding: {
    binding: "MEDIA_BUCKET";
    bucketName: string;
  };
}

export interface R2Dependencies {
  fetch: typeof fetch;
}

export class R2ProvisioningError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly requiredPermissions: string[] = []
  ) {
    super(message);
  }
}

class CloudflareR2ApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly detail: string
  ) {
    super(`Cloudflare API ${status} on ${path}: ${detail}`);
  }
}

function resourceTokens(env: Env): string[] {
  const tokens = [
    env.CLOUDFLARE_R2_TOKEN,
    env.CLOUDFLARE_PAGES_D1_TOKEN,
    env.CLOUDFLARE_API_TOKEN
  ].filter((token): token is string => Boolean(token));

  const unique = [...new Set(tokens)];
  if (unique.length === 0) {
    throw new R2ProvisioningError(
      "CLOUDFLARE_R2_TOKEN_REQUIRED",
      "R2 provisioning requires an AppFactory Cloudflare resource token.",
      ["Workers R2 Storage Edit"]
    );
  }
  return unique;
}

function assertConfig(env: Env): asserts env is Env & {
  CLOUDFLARE_ACCOUNT_ID: string;
} {
  if (!env.CLOUDFLARE_ACCOUNT_ID) {
    throw new R2ProvisioningError(
      "CLOUDFLARE_ACCOUNT_ID_REQUIRED",
      "R2 provisioning requires CLOUDFLARE_ACCOUNT_ID."
    );
  }
  resourceTokens(env);
}

async function cloudflareRequestWithToken<T>(
  token: string,
  deps: R2Dependencies,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", "Bearer " + token);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await deps.fetch(CLOUDFLARE_API + path, {
      ...init,
      headers
    });
  } catch {
    throw new R2ProvisioningError(
      "CLOUDFLARE_R2_REQUEST_FAILED",
      "Cloudflare R2 API request failed."
    );
  }

  const raw = await response.text();
  let payload: CloudflareApiResponse<T> | null = null;
  try {
    payload = raw ? JSON.parse(raw) as CloudflareApiResponse<T> : null;
  } catch {
    throw new R2ProvisioningError(
      "CLOUDFLARE_R2_RESPONSE_INVALID",
      "Cloudflare R2 returned malformed JSON."
    );
  }

  if (!response.ok || !payload?.success) {
    const detail =
      payload?.errors
        ?.map((item) => String(item.code) + ": " + item.message)
        .join("; ") ||
      "HTTP " + response.status;
    throw new CloudflareR2ApiError(response.status, path, detail);
  }

  return payload.result;
}

async function cloudflareRequest<T>(
  env: Env,
  deps: R2Dependencies,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  assertConfig(env);

  const tokens = resourceTokens(env);
  let lastError: unknown;

  for (let index = 0; index < tokens.length; index += 1) {
    try {
      return await cloudflareRequestWithToken<T>(
        tokens[index],
        deps,
        path,
        init
      );
    } catch (error) {
      lastError = error;
      const mayRetry =
        error instanceof CloudflareR2ApiError &&
        (error.status === 401 || error.status === 403) &&
        index < tokens.length - 1;
      if (!mayRetry) throw error;
    }
  }

  throw lastError;
}

function mapCloudflareError(error: unknown, operation: string): never {
  if (
    error instanceof CloudflareR2ApiError &&
    (error.status === 401 || error.status === 403)
  ) {
    throw new R2ProvisioningError(
      "CLOUDFLARE_R2_ACCESS_DENIED",
      `Cloudflare rejected ${operation} (HTTP ${error.status}; ${error.detail.slice(0, 240)}).`,
      ["Workers R2 Storage Edit"]
    );
  }
  if (error instanceof CloudflareR2ApiError) {
    throw new R2ProvisioningError(
      "CLOUDFLARE_R2_API_ERROR",
      `Cloudflare could not ${operation}.`
    );
  }
  throw error;
}

function repositorySlug(repository: string): string {
  const [owner, name, ...extra] = repository.split("/");
  if (
    !owner ||
    !name ||
    extra.length > 0 ||
    !/^Trigenys\/[A-Za-z0-9_.-]{1,90}$/.test(repository)
  ) {
    throw new R2ProvisioningError(
      "INVALID_REPOSITORY",
      "Repository must be a Trigenys owner/name repository."
    );
  }

  return name;
}

export function r2BucketName(repository: string, environment: "production" | "staging" = "production"): string {
  if (environment === "staging") {
    // Reserve a namespace outside the legacy <repository>-media suffix.
    // Avoid lossy normalization/truncation for staging identities.
    const slug = repositorySlug(repository);
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(slug) || slug.endsWith("-")) {
      throw new R2ProvisioningError("R2_STAGING_NAME_INVALID", "Staging requires a canonical repository slug.");
    }
    return "staging-" + slug + "-media-isolated";
  }
  if (environment !== "production") {
    throw new R2ProvisioningError("R2_ENVIRONMENT_FORBIDDEN", "Unknown R2 environment.");
  }
  const raw = repositorySlug(repository)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  const suffix = "-media";
  const base = raw.slice(0, 64 - suffix.length).replace(/-$/g, "");
  const name = base + suffix;

  if (
    name.length < 3 ||
    name.length > 64 ||
    !/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(name)
  ) {
    throw new R2ProvisioningError(
      "R2_BUCKET_NAME_INVALID",
      "Repository cannot be mapped to a valid deterministic R2 bucket name."
    );
  }

  return name;
}

async function getBucket(
  env: Env,
  deps: R2Dependencies,
  bucketName: string
): Promise<R2Bucket | null> {
  assertConfig(env);
  const path =
    `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/r2/buckets/${encodeURIComponent(bucketName)}`;

  try {
    return await cloudflareRequest<R2Bucket>(env, deps, path);
  } catch (error) {
    if (error instanceof CloudflareR2ApiError && error.status === 404) {
      return null;
    }
    mapCloudflareError(error, "read the R2 bucket");
  }
}

async function ensureBucket(
  env: Env,
  deps: R2Dependencies,
  bucketName: string
): Promise<{ bucket: R2Bucket; created: boolean }> {
  const existing = await getBucket(env, deps, bucketName);
  if (existing) return { bucket: existing, created: false };

  assertConfig(env);
  const collection =
    `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/r2/buckets`;

  try {
    const bucket = await cloudflareRequest<R2Bucket>(
      env,
      deps,
      collection,
      {
        method: "POST",
        body: JSON.stringify({
          name: bucketName,
          storageClass: "Standard"
        })
      }
    );
    return { bucket, created: true };
  } catch (error) {
    if (error instanceof CloudflareR2ApiError && error.status === 409) {
      const concurrent = await getBucket(env, deps, bucketName);
      if (concurrent) return { bucket: concurrent, created: false };
    }
    mapCloudflareError(error, "create the R2 bucket");
  }
}

async function ensureManagedDomainDisabled(
  env: Env,
  deps: R2Dependencies,
  bucketName: string
): Promise<void> {
  assertConfig(env);
  const path =
    `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/r2/buckets/${encodeURIComponent(bucketName)}/domains/managed`;

  try {
    const current = await cloudflareRequest<ManagedDomain>(env, deps, path);
    if (!current.enabled) return;

    const updated = await cloudflareRequest<ManagedDomain>(
      env,
      deps,
      path,
      {
        method: "PUT",
        body: JSON.stringify({ enabled: false })
      }
    );
    if (updated.enabled) {
      throw new R2ProvisioningError(
        "R2_PUBLIC_ACCESS_NOT_DISABLED",
        "AppFactory could not verify that the R2 managed public domain is disabled."
      );
    }
  } catch (error) {
    if (error instanceof R2ProvisioningError) throw error;
    mapCloudflareError(error, "verify private R2 bucket delivery");
  }
}

export async function provisionR2(
  env: Env,
  oidcRepository: string,
  request: R2ProvisioningRequest,
  deps: R2Dependencies = {
    fetch: (input, init) => fetch(input, init)
  }
): Promise<R2ProvisioningResult> {
  if (!request || typeof request !== "object") {
    throw new R2ProvisioningError(
      "INVALID_R2_REQUEST",
      "R2 request must be an object."
    );
  }

  const keys = Object.keys(request).sort();
  if (
    keys.join(",") !== ["recipe", "repository"].sort().join(",") ||
    typeof request.repository !== "string" ||
    typeof request.recipe !== "string"
  ) {
    throw new R2ProvisioningError(
      "INVALID_R2_REQUEST",
      "R2 request must include only repository and recipe."
    );
  }

  if (request.repository !== oidcRepository) {
    throw new R2ProvisioningError(
      "REPOSITORY_MISMATCH",
      "OIDC repository does not match the requested R2 repository."
    );
  }

  if (request.recipe !== PRIVATE_MEDIA_RECIPE) {
    throw new R2ProvisioningError(
      "UNSUPPORTED_R2_RECIPE",
      "Only the private-media R2 recipe is supported."
    );
  }

  const bucketName = r2BucketName(request.repository);
  const { bucket, created } = await ensureBucket(env, deps, bucketName);
  if (bucket.name !== bucketName) {
    throw new R2ProvisioningError(
      "R2_BUCKET_MISMATCH",
      "Cloudflare returned an unexpected R2 bucket."
    );
  }

  await ensureManagedDomainDisabled(env, deps, bucketName);

  return {
    repository: request.repository,
    recipe: PRIVATE_MEDIA_RECIPE,
    bucket: {
      name: bucketName,
      created,
      publicManagedDomainEnabled: false
    },
    workerBinding: {
      binding: "MEDIA_BUCKET",
      bucketName
    }
  };
}


/**
 * Internal, staging-only reconciliation. No HTTP route or new caller grant.
 * Requires an independently approved staging identity before calling.
 * Never adopts a pre-existing bucket without ownership evidence and never
 * changes its public settings: unexpected state is a qualification blocker.
 */
export async function qualifyPrivateStagingR2(
  env: Env,
  repository: string,
  ownedBucketName: string,
  deps: R2Dependencies
): Promise<{ bucketName: string; publicManagedDomainEnabled: false }> {
  const bucketName = r2BucketName(repository, "staging");
  if (ownedBucketName !== bucketName) {
    throw new R2ProvisioningError("R2_STAGING_OWNERSHIP_REQUIRED", "Staging bucket ownership evidence is required.");
  }
  const bucket = await getBucket(env, deps, bucketName);
  if (!bucket || bucket.name !== bucketName) {
    throw new R2ProvisioningError("R2_STAGING_BUCKET_NOT_QUALIFIED", "The dedicated staging bucket is not qualified.");
  }
  const base = `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID!)}/r2/buckets/${encodeURIComponent(bucketName)}/domains`;
  const managed = await cloudflareRequest<ManagedDomain>(env, deps, base + "/managed");
  const custom = await cloudflareRequest<{domains: Array<{enabled: boolean}>}>(env, deps, base + "/custom");
  if (managed.enabled !== false || !Array.isArray(custom.domains) || custom.domains.length !== 0) {
    throw new R2ProvisioningError("R2_STAGING_PUBLIC_ACCESS_UNQUALIFIED", "Staging must have no public managed or custom domains.");
  }
  return { bucketName, publicManagedDomainEnabled: false };
}

export const STUDIO_R2_MARKER_PATH = ".appfactory/r2.staging.json";

export interface StagingR2Ownership {
  schemaVersion: 1;
  provider: "cloudflare-r2";
  repository: string;
  environment: "staging";
  accountId: string;
  bucketName: string;
  creationDate: string;
}

interface StagingR2OwnershipStore {
  read(): Promise<unknown>;
  claim(marker: StagingR2Ownership): Promise<void>;
}

/** Strict preparation; callers must authenticate the exact staging workflow.
 * Never adopt a bucket by name alone, change its domains or delete it.
 */
export async function prepareStudioStagingR2(
  env: Env, store: StagingR2OwnershipStore, deps: R2Dependencies
) {
  const repository = "Trigenys/trigenys-studio";
  const bucketName = r2BucketName(repository, "staging");
  assertConfig(env);
  const marker = await store.read();
  const existing = await getBucket(env, deps, bucketName);
  const identity = (bucket: R2Bucket): StagingR2Ownership => {
    if (bucket.name !== bucketName || !bucket.creation_date ||
        !Number.isFinite(Date.parse(bucket.creation_date)) ||
        bucket.storage_class?.toLowerCase() !== "standard") {
      throw new R2ProvisioningError("R2_STAGING_RECOVERY_REQUIRED", "Unexpected bucket identity or storage class.");
    }
    return {schemaVersion:1, provider:"cloudflare-r2", repository, environment:"staging",
      accountId:env.CLOUDFLARE_ACCOUNT_ID, bucketName, creationDate:bucket.creation_date};
  };
  let created = false;
  if (existing) {
    const expected = identity(existing);
    if (!marker || typeof marker !== "object" ||
        Object.keys(marker).length !== Object.keys(expected).length ||
        !Object.entries(expected).every(([key,value]) => (marker as Record<string,unknown>)[key] === value)) {
      throw new R2ProvisioningError("R2_STAGING_RECOVERY_REQUIRED", "Unclaimed or changed staging bucket; review required.");
    }
    await qualifyPrivateStagingR2(env, repository, bucketName, deps);
  } else {
    if (marker !== null) throw new R2ProvisioningError("R2_STAGING_RECOVERY_REQUIRED", "Staging marker exists without its bucket.");
    const result = await ensureBucket(env, deps, bucketName);
    if (!result.created) throw new R2ProvisioningError("R2_STAGING_RECOVERY_REQUIRED", "Concurrent bucket creation; review required.");
    // Re-read provider metadata; POST may omit creation date.
    const actual = await getBucket(env, deps, bucketName);
    if (!actual) throw new R2ProvisioningError("R2_STAGING_RECOVERY_REQUIRED", "Created bucket not found.");
    const claim = identity(actual);
    await qualifyPrivateStagingR2(env, repository, bucketName, deps);
    await store.claim(claim);
    created = true;
  }
  return {repository, environment:"staging", bucket:{name:bucketName, created, publicManagedDomainEnabled:false, customDomains:0},
    workerBinding:{binding:"VISUALS", bucketName, deferredToDeploy:true}, marker:{path:STUDIO_R2_MARKER_PATH, updated:created}};
}


/** Read-only release preflight: verify marker ownership and live privacy.
 * Never creates a bucket or alters public domain settings.
 */
export async function qualifyOwnedStudioStagingR2BeforeRelease(
  env: Env, marker: unknown, deps: R2Dependencies
): Promise<string> {
  assertConfig(env);
  const repository = "Trigenys/trigenys-studio";
  const bucketName = r2BucketName(repository, "staging");
  const existing = await getBucket(env, deps, bucketName);
  if (!existing || existing.name !== bucketName || !existing.creation_date ||
      !Number.isFinite(Date.parse(existing.creation_date)) ||
      existing.storage_class?.toLowerCase() !== "standard")
    throw new R2ProvisioningError("R2_STAGING_RECOVERY_REQUIRED", "Missing or unexpected staging bucket.");
  const expected: StagingR2Ownership = {
    schemaVersion: 1, provider: "cloudflare-r2", repository, environment: "staging",
    accountId: env.CLOUDFLARE_ACCOUNT_ID, bucketName, creationDate: existing.creation_date
  };
  if (!marker || typeof marker !== "object" || Array.isArray(marker) ||
      Object.keys(marker).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key, value]) => (marker as Record<string, unknown>)[key] === value))
    throw new R2ProvisioningError("R2_STAGING_RECOVERY_REQUIRED", "Staging R2 ownership mismatch.");
  await qualifyPrivateStagingR2(env, repository, bucketName, deps);
  return bucketName;
}
