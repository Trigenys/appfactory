import type { Env } from "./types";
import { INTERSERVICE_CONTRACTS, matchesContractCaller } from "./interservice-contracts";

const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_JWKS_URL = "https://token.actions.githubusercontent.com/.well-known/jwks";
const JWKS_TTL_MS = 10 * 60 * 1000;

export interface GitHubOidcClaims {
  iss: string;
  aud: string | string[];
  exp: number;
  nbf?: number;
  iat?: number;
  repository?: string;
  ref?: string;
  workflow_ref?: string;
  actor?: string;
  event_name?: string;
  sha?: string;
  run_id?: string;
  run_attempt?: string;
  runner_environment?: string;
}

interface GitHubJwk extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

interface TrustedGitHubCaller {
  repository: string;
  workflowRef: string;
}

let jwksCache: { expiresAt: number; keys: GitHubJwk[] } | undefined;

export class AuthenticationError extends Error {
  constructor(
    readonly status: 401 | 403,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer as ArrayBuffer;
}

function decodeJson<T>(segment: string): T {
  const bytes = decodeBase64Url(segment);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

function bearerToken(request: Request): string {
  const authorization = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (!match) {
    throw new AuthenticationError(
      401,
      "AUTH_REQUIRED",
      "A GitHub Actions OIDC bearer token is required."
    );
  }
  return match[1];
}

function audienceMatches(audience: string | string[], expected: string): boolean {
  return Array.isArray(audience) ? audience.includes(expected) : audience === expected;
}

function trustedMutationCallers(env: Env, expectedRef: string): TrustedGitHubCaller[] {
  const owner = env.GITHUB_OWNER || "Trigenys";
  const appFactoryRepository =
    env.GITHUB_OIDC_REPOSITORY || `${owner}/appfactory`;
  const appFactoryWorkflowRef =
    env.GITHUB_OIDC_WORKFLOW_REF ||
    `${appFactoryRepository}/.github/workflows/provision-project.yml@${expectedRef}`;
  const provisionerRepository =
    env.GITHUB_OIDC_PROVISIONER_REPOSITORY || `${owner}/.github`;
  const provisionerWorkflowRef =
    env.GITHUB_OIDC_PROVISIONER_WORKFLOW_REF ||
    `${provisionerRepository}/.github/workflows/provision-appfactory-project.yml@${expectedRef}`;

  return [
    { repository: appFactoryRepository, workflowRef: appFactoryWorkflowRef },
    { repository: provisionerRepository, workflowRef: provisionerWorkflowRef }
  ];
}

async function githubJwks(): Promise<GitHubJwk[]> {
  const now = Date.now();
  if (jwksCache && jwksCache.expiresAt > now) return jwksCache.keys;

  const response = await fetch(GITHUB_JWKS_URL, {
    headers: { Accept: "application/json" }
  });
  if (!response.ok) {
    throw new AuthenticationError(401, "OIDC_JWKS_UNAVAILABLE", "Unable to validate GitHub OIDC token.");
  }

  const body = await response.json() as { keys?: GitHubJwk[] };
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new AuthenticationError(401, "OIDC_JWKS_INVALID", "GitHub OIDC key set is invalid.");
  }

  jwksCache = { expiresAt: now + JWKS_TTL_MS, keys: body.keys };
  return body.keys;
}

async function verifySignature(
  signingInput: string,
  signatureSegment: string,
  kid: string
): Promise<void> {
  const keys = await githubJwks();
  const jwk = keys.find((candidate) => candidate.kid === kid);
  if (!jwk) {
    jwksCache = undefined;
    const refreshed = await githubJwks();
    const refreshedJwk = refreshed.find((candidate) => candidate.kid === kid);
    if (!refreshedJwk) {
      throw new AuthenticationError(401, "OIDC_KEY_NOT_FOUND", "GitHub OIDC signing key was not found.");
    }
    return verifyWithKey(signingInput, signatureSegment, refreshedJwk);
  }
  return verifyWithKey(signingInput, signatureSegment, jwk);
}

async function verifyWithKey(
  signingInput: string,
  signatureSegment: string,
  jwk: GitHubJwk
): Promise<void> {
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    toArrayBuffer(decodeBase64Url(signatureSegment)),
    toArrayBuffer(new TextEncoder().encode(signingInput))
  );
  if (!valid) {
    throw new AuthenticationError(401, "OIDC_SIGNATURE_INVALID", "GitHub OIDC signature is invalid.");
  }
}

async function verifyOidcToken(
  request: Request,
  env: Env
): Promise<{ claims: GitHubOidcClaims; expectedRef: string }> {
  if (env.ENVIRONMENT === "development") {
    return {
      claims: {
        iss: "development",
        aud: "development",
        exp: Math.floor(Date.now() / 1000) + 60,
        repository: env.GITHUB_OIDC_REPOSITORY || "Trigenys/appfactory",
        ref: env.GITHUB_OIDC_REF || "refs/heads/main",
        workflow_ref:
          env.GITHUB_OIDC_WORKFLOW_REF ||
          "Trigenys/appfactory/.github/workflows/provision-project.yml@refs/heads/main"
      },
      expectedRef: env.GITHUB_OIDC_REF || "refs/heads/main"
    };
  }

  const token = bearerToken(request);
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new AuthenticationError(401, "OIDC_TOKEN_INVALID", "GitHub OIDC token is malformed.");
  }

  const [headerSegment, claimsSegment, signatureSegment] = parts;
  const header = decodeJson<{ alg?: string; kid?: string }>(headerSegment);
  if (header.alg !== "RS256" || !header.kid) {
    throw new AuthenticationError(401, "OIDC_HEADER_INVALID", "GitHub OIDC token header is invalid.");
  }

  await verifySignature(`${headerSegment}.${claimsSegment}`, signatureSegment, header.kid);

  const claims = decodeJson<GitHubOidcClaims>(claimsSegment);
  const now = Math.floor(Date.now() / 1000);
  const expectedRef = env.GITHUB_OIDC_REF || "refs/heads/main";
  const expectedAudience = env.GITHUB_OIDC_AUDIENCE || "appfactory-api";

  if (claims.iss !== GITHUB_OIDC_ISSUER) {
    throw new AuthenticationError(401, "OIDC_ISSUER_INVALID", "GitHub OIDC issuer is invalid.");
  }
  if (!audienceMatches(claims.aud, expectedAudience)) {
    throw new AuthenticationError(403, "OIDC_AUDIENCE_FORBIDDEN", "GitHub OIDC audience is not allowed.");
  }
  if (!Number.isFinite(claims.exp) || claims.exp <= now - 30) {
    throw new AuthenticationError(401, "OIDC_TOKEN_EXPIRED", "GitHub OIDC token has expired.");
  }
  if (claims.nbf !== undefined && claims.nbf > now + 30) {
    throw new AuthenticationError(401, "OIDC_TOKEN_NOT_ACTIVE", "GitHub OIDC token is not active yet.");
  }
  if (claims.ref !== expectedRef) {
    throw new AuthenticationError(403, "OIDC_REF_FORBIDDEN", "GitHub ref is not allowed.");
  }

  return { claims, expectedRef };
}

export async function authenticateMutation(
  request: Request,
  env: Env
): Promise<GitHubOidcClaims> {
  if (env.ENVIRONMENT === "development") {
    return {
      iss: "development",
      aud: "development",
      exp: Math.floor(Date.now() / 1000) + 60
    };
  }

  const { claims, expectedRef } = await verifyOidcToken(request, env);
  const trustedCallers = trustedMutationCallers(env, expectedRef);

  const repositoryAllowed = trustedCallers.some(
    (caller) => caller.repository === claims.repository
  );
  if (!repositoryAllowed) {
    throw new AuthenticationError(403, "OIDC_REPOSITORY_FORBIDDEN", "GitHub repository is not allowed.");
  }

  const workflowAllowed = trustedCallers.some(
    (caller) =>
      caller.repository === claims.repository &&
      caller.workflowRef === claims.workflow_ref
  );
  if (!workflowAllowed) {
    throw new AuthenticationError(403, "OIDC_WORKFLOW_FORBIDDEN", "GitHub workflow is not allowed.");
  }

  return claims;
}

export async function authenticateInfrastructureMutation(
  request: Request,
  env: Env
): Promise<GitHubOidcClaims> {
  if (env.ENVIRONMENT === "development") {
    return {
      iss: "development",
      aud: "development",
      exp: Math.floor(Date.now() / 1000) + 60,
      repository: "Trigenys/product-identity",
      ref: "refs/heads/main",
      workflow_ref:
        "Trigenys/product-identity/.github/workflows/appfactory-infrastructure.yml@refs/heads/main"
    };
  }

  const { claims, expectedRef } = await verifyOidcToken(request, env);
  const owner = env.GITHUB_OWNER || "Trigenys";
  const repository = claims.repository || "";

  if (!repository.startsWith(`${owner}/`)) {
    throw new AuthenticationError(
      403,
      "OIDC_INFRA_REPOSITORY_FORBIDDEN",
      "Infrastructure self-service is restricted to repositories owned by the configured GitHub organization."
    );
  }

  const expectedWorkflow =
    `${repository}/.github/workflows/appfactory-infrastructure.yml@${expectedRef}`;
  if (claims.workflow_ref !== expectedWorkflow) {
    throw new AuthenticationError(
      403,
      "OIDC_INFRA_WORKFLOW_FORBIDDEN",
      "Infrastructure self-service requires the canonical AppFactory infrastructure workflow on the protected main ref."
    );
  }

  return claims;
}

/**
 * Narrow GitHub OIDC grant: the Atelier Maître AWS-owned workflow can only
 * reconcile the single dedicated Notify ingest key. It cannot provision
 * arbitrary Workers or call other AppFactory mutation endpoints.
 */
export function authorizeInterserviceSecretClaims(
  claims: GitHubOidcClaims, expectedRef: string
): void {
  const contract = INTERSERVICE_CONTRACTS["atelier-notify:staging-v1"];
  if (claims.repository !== contract.repository ||
      claims.workflow_ref !== contract.repository + "/" + contract.workflow + "@" + expectedRef) {
    throw new AuthenticationError(
      403,"INTERSERVICE_SECRET_CALLER_FORBIDDEN",
      "Only the approved Atelier Maître workflow may reconcile this credential."
    );
  }
  if (!matchesContractCaller(contract, claims, expectedRef)) {
    throw new AuthenticationError(
      403,"INTERSERVICE_SECRET_EVENT_FORBIDDEN",
      "A protected main-branch manual invocation is required."
    );
  }
}

export async function authenticateInterserviceSecret(
  request: Request, env: Env
): Promise<GitHubOidcClaims> {
  // No development-mode bypass: materializing production credentials always
  // requires a signed GitHub JWT.
  const {claims,expectedRef} = await verifyOidcToken(request,{
    ...env, ENVIRONMENT:"production"
  });
  authorizeInterserviceSecretClaims(claims,expectedRef);
  return claims;
}

/**
 * Database access is narrower than generic infrastructure provisioning:
 * only explicitly approved collector workflows on protected main may request
 * their own database lease. Cross-repository credential selection is forbidden.
 */
interface ApprovedDatabaseLeaseCaller {
  workflow: string;
  events: readonly string[];
}

/**
 * An OIDC identity is scoped to an exact workflow file, main ref and event.
 * Mukuru is a bounded staging editorial pilot; it cannot select a DB profile.
 * This pure authorizer is tested against both allowed and denied identities.
 */
export function authorizeDatabaseLeaseClaims(
  claims: GitHubOidcClaims,
  expectedRef: string
): void {
  const approvedWorkflows: Record<string, ApprovedDatabaseLeaseCaller[]> = {
    "Trigenys/trigenys-seo-monitor": [
      {
        workflow: `Trigenys/trigenys-seo-monitor/.github/workflows/seo-monitor.yml@${expectedRef}`,
        events: ["schedule", "workflow_dispatch", "repository_dispatch"]
      }
    ],
    "Trigenys/trigenys-editorial-os": [
      {
        workflow: `Trigenys/trigenys-editorial-os/.github/workflows/news-scout.yml@${expectedRef}`,
        events: ["schedule", "workflow_dispatch", "push"]
      },
      {
        workflow: `Trigenys/trigenys-editorial-os/.github/workflows/mukuru-editorial-pilot.yml@${expectedRef}`,
        events: ["push", "workflow_dispatch"]
      }
    ],
    // Studio schema migrations run from its canonical infrastructure workflow.
    "Trigenys/trigenys-studio": [
      {
        workflow: `Trigenys/trigenys-studio/.github/workflows/appfactory-infrastructure.yml@${expectedRef}`,
        events: ["push", "workflow_dispatch"]
      },
      {
        workflow: "Trigenys/trigenys-studio/.github/workflows/appfactory-infrastructure-staging.yml@refs/heads/main",
        events: ["workflow_dispatch"]
      }
    ]
  };
  const repository = claims.repository || "";
  const allowedWorkflow = (approvedWorkflows[repository] || []).find(
    (item) => item.workflow === claims.workflow_ref
  );
  if (!allowedWorkflow) {
    throw new AuthenticationError(
      403,
      "DATABASE_LEASE_CALLER_FORBIDDEN",
      "Database access is restricted to approved collector workflows on main."
    );
  }
  if (!claims.event_name || !allowedWorkflow.events.includes(claims.event_name)) {
    throw new AuthenticationError(
      403,
      "DATABASE_LEASE_EVENT_FORBIDDEN",
      "Database lease event is not allowed for this collector."
    );
  }
}

export async function authenticateDatabaseLease(
  request: Request,
  env: Env
): Promise<GitHubOidcClaims> {
  const { claims, expectedRef } = await verifyOidcToken(request, env);
  authorizeDatabaseLeaseClaims(claims, expectedRef);
  return claims;
}

/**
 * Stateful Neon provisioning is pinned to protected main and exact workflow
 * identities. Canonical infrastructure workflows may reconcile approved
 * targets on a main push or an explicit dispatch. The exceptional SEO
 * collector identity remains dispatch-only.
 */
export async function authenticateNeonProvisioning(
  request: Request,
  env: Env
): Promise<GitHubOidcClaims> {
  const { claims, expectedRef } = await verifyOidcToken(request, env);
  const repository = claims.repository || "";
  const owner = env.GITHUB_OWNER || "Trigenys";

  if (!repository.startsWith(owner + "/")) {
    throw new AuthenticationError(
      403,
      "NEON_PROVISIONER_FORBIDDEN",
      "Neon provisioning is restricted to repositories owned by the configured organization."
    );
  }

  const canonicalInfra =
    repository + "/.github/workflows/appfactory-infrastructure.yml@" + expectedRef;
  const seoCollector =
    "Trigenys/trigenys-seo-monitor/.github/workflows/seo-monitor.yml@" + expectedRef;
  const canonicalInfrastructureCaller = claims.workflow_ref === canonicalInfra;
  const seoCollectorCaller =
    repository === "Trigenys/trigenys-seo-monitor" &&
    claims.workflow_ref === seoCollector;

  const studioStagingCaller = repository === "Trigenys/trigenys-studio" &&
    expectedRef === "refs/heads/main" && claims.ref === expectedRef &&
    claims.workflow_ref === repository + "/.github/workflows/appfactory-infrastructure-staging.yml@" + expectedRef;
  if (!canonicalInfrastructureCaller && !seoCollectorCaller && !studioStagingCaller) {
    throw new AuthenticationError(
      403,
      "NEON_PROVISIONER_WORKFLOW_FORBIDDEN",
      "Neon provisioning is restricted to canonical workflows on main."
    );
  }

  const canonicalEventAllowed =
    claims.event_name === "workflow_dispatch" || claims.event_name === "push";
  const seoEventAllowed = claims.event_name === "workflow_dispatch";
  if (
    (canonicalInfrastructureCaller && !canonicalEventAllowed) ||
    ((seoCollectorCaller || studioStagingCaller) && !seoEventAllowed)
  ) {
    throw new AuthenticationError(
      403,
      "NEON_PROVISIONER_EVENT_FORBIDDEN",
      "Neon provisioning event is not allowed for this workflow identity."
    );
  }

  return claims;
}

/** Exact GitHub OIDC identity for AppFactory private D1 document access.
 * Business/document grants are evaluated separately in d1-document-broker.ts.
 */
export async function authenticateD1Documents(request: Request, env: Env):
  Promise<{claims: GitHubOidcClaims; expectedRef: string}> {
  // No development shortcut: the private document broker always verifies JWT.
  return verifyOidcToken(request, {...env,ENVIRONMENT:"production"});
}

/** Dedicated audience and exact registered main workflow. No provisioning grant. */
export function authorizeRoadmapRefreshClaims(
  claims: GitHubOidcClaims, expectedRef: string,
  sources: Readonly<Record<string,{repository:string;branch:string}>>
): { projectId: string; commit: string } {
  const match=Object.entries(sources).find(([,source])=>source.repository===claims.repository);
  if (!match || expectedRef!=="refs/heads/main" || claims.ref!==expectedRef ||
      match[1].branch!=="main" ||
      claims.workflow_ref!==match[1].repository+"/.github/workflows/roadmap-refresh.yml@"+expectedRef ||
      !["push","workflow_dispatch"].includes(claims.event_name??"") ||
      typeof claims.sha!=="string" || !/^[a-f0-9]{40}$/.test(claims.sha)) {
    throw new AuthenticationError(403,"ROADMAP_REFRESH_CALLER_FORBIDDEN","Only the registered roadmap workflow on main is allowed.");
  }
  return {projectId:match[0],commit:claims.sha};
}
export async function authenticateRoadmapRefresh(
  authorization: string, env: Env,
  sources: Readonly<Record<string,{repository:string;branch:string}>>
): Promise<{projectId:string;commit:string}> {
  if (typeof authorization!=="string" || authorization.length>16384)
    throw new AuthenticationError(401,"ROADMAP_REFRESH_AUTH_INVALID","Invalid authorization.");
  const request=new Request("https://appfactory.internal/roadmap-refresh",{headers:{authorization}});
  const {claims,expectedRef}=await verifyOidcToken(request,{...env,ENVIRONMENT:"production",
    GITHUB_OIDC_AUDIENCE:"appfactory-roadmap-refresh",GITHUB_OIDC_REF:"refs/heads/main"});
  return authorizeRoadmapRefreshClaims(claims,expectedRef,sources);
}

/** Narrow staging R2 GitOps authorization. Does not grant Neon, Hyperdrive,
 * arbitrary R2, Worker release, or any other infrastructure permission.
 * The route separately verifies the immutable and current reviewed intent.
 */
export function authorizeStudioStagingR2Claims(claims: GitHubOidcClaims, expectedRef:string):void {
  const repository="Trigenys/trigenys-studio";
  if(expectedRef!=="refs/heads/main" || claims.ref!==expectedRef ||
     claims.repository!==repository ||
     claims.workflow_ref!==repository+"/.github/workflows/appfactory-infrastructure-staging.yml@"+expectedRef ||
     !["workflow_dispatch","push"].includes(claims.event_name??"") ||
     (claims.event_name==="push" && (typeof claims.sha!=="string" || !/^[a-f0-9]{40}$/.test(claims.sha))))
    throw new AuthenticationError(403,"STUDIO_STAGING_R2_FORBIDDEN","Only the exact staging workflow on main is allowed.");
}
export async function authenticateStudioStagingR2(request:Request,env:Env):Promise<GitHubOidcClaims>{
  const {claims,expectedRef}=await verifyOidcToken(request,{...env,ENVIRONMENT:"production"});
  authorizeStudioStagingR2Claims(claims,expectedRef);
  return claims;
}
export const STUDIO_R2_INTENT_PATH=".appfactory/staging-r2-request.json";
export function validateStudioStagingR2Intent(value:unknown):void {
  const expected={schemaVersion:1,contract:"studio-staging-r2:v1",repository:"Trigenys/trigenys-studio",environment:"staging",bucket:"staging-trigenys-studio-media-isolated",publicAccess:false};
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==Object.keys(expected).length||
     !Object.entries(expected).every(([key,v])=>(value as Record<string,unknown>)[key]===v))
    throw new AuthenticationError(403,"STUDIO_STAGING_R2_INTENT_INVALID","Reviewed staging R2 intent is missing or invalid.");
}

export const STUDIO_STAGING_MIGRATION_INTENT_PATH=".appfactory/staging-migration-request.json";

/** Dedicated audience and exact signed main push for the staging migration job.
 * Does not authorize the legacy database lease, Neon creation or Worker release.
 */
export function authorizeStudioStagingMigrationClaims(claims:GitHubOidcClaims,expectedRef:string):void {
  const repository="Trigenys/trigenys-studio";
  if(expectedRef!=="refs/heads/main"||claims.ref!==expectedRef||
     claims.repository!==repository||
     claims.workflow_ref!==repository+"/.github/workflows/appfactory-infrastructure-staging.yml@"+expectedRef||
     claims.event_name!=="push"||typeof claims.sha!=="string"||!(/^[a-f0-9]{40}$/).test(claims.sha))
    throw new AuthenticationError(403,"STUDIO_STAGING_MIGRATION_FORBIDDEN","Only the exact staging workflow main push is allowed.");
}
export async function authenticateStudioStagingMigration(request:Request,env:Env):Promise<GitHubOidcClaims>{
  const {claims,expectedRef}=await verifyOidcToken(request,{...env,ENVIRONMENT:"production",
    GITHUB_OIDC_AUDIENCE:"appfactory-studio-staging-migration",GITHUB_OIDC_REF:"refs/heads/main"});
  authorizeStudioStagingMigrationClaims(claims,expectedRef);
  return claims;
}
export function validateStudioStagingMigrationIntent(value:unknown):void {
  const expected={schemaVersion:1,contract:"studio-staging-migration:v1",repository:"Trigenys/trigenys-studio",
    environment:"staging",database:"trigenys_studio_staging",recipe:"drizzle-migrate"};
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==Object.keys(expected).length||
     !Object.entries(expected).every(([key,v])=>(value as Record<string,unknown>)[key]===v))
    throw new AuthenticationError(403,"STUDIO_STAGING_MIGRATION_INTENT_INVALID","Reviewed staging migration declaration is missing or invalid.");
}


/** Read-only Studio build evidence probe. No infrastructure, deployment or
 * database authority is granted by this audience or workflow identity. */
export function authorizeStudioBuildQualificationClaims(claims:GitHubOidcClaims,expectedRef:string):void {
  const repository="Trigenys/trigenys-studio";
  if(expectedRef!=="refs/heads/main"||claims.ref!==expectedRef||
     claims.repository!==repository||
     claims.workflow_ref!==repository+"/.github/workflows/studio-build-qualification.yml@"+expectedRef||
     !["push","workflow_dispatch"].includes(claims.event_name??"")||
     typeof claims.sha!=="string"||!(/^[a-f0-9]{40}$/).test(claims.sha))
    throw new AuthenticationError(403,"STUDIO_BUILD_QUALIFICATION_FORBIDDEN","Only the exact Studio build qualification workflow on main is allowed.");
}
export async function authenticateStudioBuildQualification(request:Request,env:Env):Promise<GitHubOidcClaims>{
  const {claims,expectedRef}=await verifyOidcToken(request,{...env,ENVIRONMENT:"production",
    GITHUB_OIDC_AUDIENCE:"appfactory-studio-build-qualification",GITHUB_OIDC_REF:"refs/heads/main"});
  authorizeStudioBuildQualificationClaims(claims,expectedRef);
  return claims;
}


/** Dedicated audience and exact caller for the Studio-to-Editorial Access
 * contract. No other workflow, ref, event or repository is accepted. */
export function authorizeInterserviceAccessClaims(claims:GitHubOidcClaims,expectedRef:string):void{
  const c=INTERSERVICE_CONTRACTS["studio-editorial-radar:staging-v1"];
  if(!matchesContractCaller(c,claims,expectedRef))
    throw new AuthenticationError(403,"INTERSERVICE_ACCESS_CALLER_FORBIDDEN","Only the exact Studio Access preparation workflow on main is allowed.");
}
export async function authenticateInterserviceAccess(request:Request,env:Env):Promise<GitHubOidcClaims>{
  const {claims,expectedRef}=await verifyOidcToken(request,{...env,ENVIRONMENT:"production",
    GITHUB_OIDC_AUDIENCE:"appfactory-interservice-access",GITHUB_OIDC_REF:"refs/heads/main"});
  authorizeInterserviceAccessClaims(claims,expectedRef);
  return claims;
}

/** One separate manual caller; read-only qualification tokens and retry attempts
 * cannot authorize the fixed approved isolated-version operation. */
export function authorizeStudioFirstVersionUploadClaims(claims:GitHubOidcClaims,expectedRef:string):void{
  const repo="Trigenys/appfactory";
  if(expectedRef!=="refs/heads/main"||claims.ref!==expectedRef||claims.repository!==repo||
     claims.workflow_ref!==repo+"/.github/workflows/studio-first-version-upload.yml@"+expectedRef||
     claims.event_name!=="workflow_dispatch"||claims.run_attempt!=="1"||
     typeof claims.run_id!=="string"||! /^[1-9][0-9]{0,19}$/.test(claims.run_id)||
     typeof claims.sha!=="string"||! /^[a-f0-9]{40}$/.test(claims.sha))
    throw new AuthenticationError(403,"STUDIO_FIRST_VERSION_CALLER_FORBIDDEN","Only the exact first-attempt manual AppFactory workflow is allowed.");
}
export async function authenticateStudioFirstVersionUpload(request:Request,env:Env):Promise<GitHubOidcClaims>{
  const {claims,expectedRef}=await verifyOidcToken(request,{...env,ENVIRONMENT:"production",
    GITHUB_OIDC_AUDIENCE:"appfactory-studio-first-version-upload",GITHUB_OIDC_REF:"refs/heads/main"});
  authorizeStudioFirstVersionUploadClaims(claims,expectedRef);
  return claims;
}

/** Dedicated audience and one manual AppFactory workflow for disposable lab secrets. */
export function authorizeLabSecretsClaims(claims:GitHubOidcClaims,expectedRef:string):void{
  const repo="Trigenys/appfactory";
  if(expectedRef!=="refs/heads/main"||claims.ref!==expectedRef||claims.repository!==repo||
     claims.workflow_ref!==repo+"/.github/workflows/lab-secrets.yml@"+expectedRef||
     claims.event_name!=="workflow_dispatch")
    throw new AuthenticationError(403,"LAB_SECRETS_CALLER_FORBIDDEN","Only the exact manual lab secrets workflow on main is allowed.");
}
export async function authenticateLabSecrets(request:Request,env:Env):Promise<GitHubOidcClaims>{
  const {claims,expectedRef}=await verifyOidcToken(request,{...env,ENVIRONMENT:"production",
    GITHUB_OIDC_AUDIENCE:"appfactory-lab-secrets",GITHUB_OIDC_REF:"refs/heads/main"});
  authorizeLabSecretsClaims(claims,expectedRef);
  return claims;
}

export function authorizeHostSecretsClaims(claims:GitHubOidcClaims,expectedRef:string):void{
  if(claims.repository!=="Trigenys/appfactory"||claims.event_name!=="workflow_dispatch"||
    claims.runner_environment!=="github-hosted"||
    claims.workflow_ref!=="Trigenys/appfactory/.github/workflows/host-secrets.yml@"+expectedRef)
    throw new AuthenticationError(403,"HOST_SECRETS_CALLER_FORBIDDEN","Only the exact manual host secrets workflow on main is allowed.");
}
export async function authenticateHostSecretsOperator(request:Request,env:Env):Promise<GitHubOidcClaims>{
  const {claims,expectedRef}=await verifyOidcToken(request,{...env,ENVIRONMENT:"production",
    GITHUB_OIDC_AUDIENCE:"appfactory-host-secrets",GITHUB_OIDC_REF:"refs/heads/main"});
  authorizeHostSecretsClaims(claims,expectedRef);
  return claims;
}

/** Exact legacy default branch exception, only for the fixed OpenPage migration route. */
export function authorizeOpenPageCloudflareClaims(claims: GitHubOidcClaims): void {
  const repository = "Trigenys/appfactory-openpage-engine";
  if (claims.repository !== repository || claims.ref !== "refs/heads/master" ||
      claims.workflow_ref !== repository + "/.github/workflows/appfactory-infrastructure.yml@refs/heads/master" ||
      !["workflow_dispatch","push"].includes(claims.event_name || "")) {
    throw new AuthenticationError(403,"OPENPAGE_MIGRATION_CALLER_FORBIDDEN","Only the canonical OpenPage migration workflow may provision this Worker.");
  }
}
export async function authenticateOpenPageCloudflare(request: Request, env: Env): Promise<GitHubOidcClaims> {
  const { claims } = await verifyOidcToken(request,{...env,ENVIRONMENT:"production",GITHUB_OIDC_REF:"refs/heads/master"});
  authorizeOpenPageCloudflareClaims(claims);
  return claims;
}
