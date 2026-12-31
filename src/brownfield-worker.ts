import type { CloudflareApiResponse, Env, GitHubRepository } from "./types";
import {
  managedDatabaseUrl,
  managedHyperdriveEvidence,
  verifyManagedHyperdriveBinding,
  type InfrastructureEnvironment,
  type ManagedHyperdriveEvidence
} from "./hyperdrive";
import {
  deploymentOnlyReadiness,
  probeWorkerReadiness,
  type WorkerReadinessEvidence
} from "./worker-readiness";
import { r2BucketName } from "./r2-provisioning";
import { injectHyperdriveBinding } from "./wrangler-deploy-command";
import { ensureD1Database, ServiceCloudflareProvisioningError } from "./service-cloudflare";
import { d1DatabaseName, d1DeployCommand, d1TriggerCommand, validateD1Gate, D1_UUID, D1RecipeError } from "./d1-worker";

const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const GITHUB_API = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const MARKER_PATH = ".appfactory/worker-infrastructure.json";
const STAGING_MARKER_PATH = ".appfactory/worker-infrastructure.staging.json";
const SCHEMA_VERSION = 1;

const LEGACY_BUILD_COMMAND =
  "python -m pip install --user uv && uvx --from workers-py pywrangler deploy --config wrangler.production.toml --dry-run";
const LEGACY_DEPLOY_COMMAND =
  "python -m pip install --user uv && uvx --from workers-py pywrangler deploy --config wrangler.production.toml --keep-vars";
const RUNTIME_ONLY_BUILD_COMMAND =
  "bash scripts/package_worker.sh dry-run wrangler.production.toml ../worker-dist-production";
const RUNTIME_ONLY_DEPLOY_COMMAND =
  "bash scripts/package_worker.sh deploy wrangler.production.toml";
const TYPESCRIPT_WRANGLER_BUILD_COMMAND =
  "npm install --ignore-scripts --no-audit --no-fund && npm run check";
const TYPESCRIPT_WRANGLER_DEPLOY_COMMAND =
  "./node_modules/.bin/wrangler deploy --config wrangler.production.jsonc --keep-vars";
// npm-workspace monorepo: the Worker package lives in /services/api and its
// dependencies (Wrangler included) are hoisted to the workspace root.
const TYPESCRIPT_WORKSPACE_ROOT_DIRECTORY = "/services/api";
const TYPESCRIPT_WORKSPACE_DEPLOY_COMMAND =
  "npm exec --no -- wrangler deploy --config wrangler.production.jsonc --keep-vars";
const ALEMBIC_MIGRATION_COMMAND =
  'python -m pip install --user uv && export PATH="$HOME/.local/bin:$PATH" && MIGRATION_VENV="$(mktemp -d)" && trap \'rm -rf "$MIGRATION_VENV"\' EXIT && uv venv --python 3.13 "$MIGRATION_VENV" && uv pip install --python "$MIGRATION_VENV/bin/python" --no-deps . && uv pip install --python "$MIGRATION_VENV/bin/python" "psycopg[binary]>=3.2,<4" "alembic>=1.13,<2" "sqlalchemy>=2,<2.1" "pydantic-settings>=2,<3" && "$MIGRATION_VENV/bin/alembic" upgrade head';

interface WorkerScript {
  id: string;
  tag: string;
}

interface CloudflareWorkerResource {
  id: string;
  name: string;
}

interface RepositoryConnection {
  repo_connection_uuid: string;
}

interface BuildToken {
  build_token_uuid: string;
  build_token_name?: string;
  cloudflare_token_id?: string;
}

interface TokenVerification {
  id: string;
  status: "active" | "disabled" | "expired";
}

interface BuildTrigger {
  trigger_uuid: string;
  build_token_uuid?: string;
  branch_includes?: string[];
  branch_excludes?: string[];
  build_command?: string;
  deploy_command?: string;
  root_directory?: string;
  path_includes?: string[];
  path_excludes?: string[];
  repo_connection?: {
    repo_connection_uuid?: string;
    provider_type?: string;
    provider_account_id?: string;
    repo_id?: string;
  };
}

interface WorkerBuild {
  build_uuid: string;
  build_outcome?: string;
  build_trigger_metadata?: {
    commit_hash?: string;
    branch?: string;
    build_token_uuid?: string;
    build_command?: string;
    deploy_command?: string;
    root_directory?: string;
  };
}

interface WorkerBuildLogs {
  cursor?: string;
  lines?: Array<Array<number | string>>;
  truncated?: boolean;
}

interface GitHubFile {
  sha: string;
  content: string;
  encoding: string;
}

export type BrownfieldWorkerRuntime =
  | "python-pywrangler"
  | "typescript-wrangler";

interface WorkerMarker {
  schemaVersion: number;
  provider: "cloudflare-workers-builds";
  repository: string;
  workerName: string;
  runtime?: BrownfieldWorkerRuntime;
  rootDirectory: string;
  buildCommand: string;
  deployCommand: string;
  r2Recipe?: "private-media";
  d1Recipe?: "migrations";
  d1DatabaseId?: string;
  migrationRecipe?: "python-alembic";
  migrationProfile?: string;
  databaseUrlEnv?: string;
  environment?: InfrastructureEnvironment;
}

export interface GeneratedWorkerSecret {
  name: string;
  kind: "token" | "fernet";
}

export interface WorkerMigrationGate {
  recipe: "python-alembic";
  profile?: string;
  databaseUrlEnv?: string;
}

export interface WorkerR2Gate {
  recipe: "private-media";
}

export interface WorkerD1Gate {
  recipe: "migrations";
}

export interface BrownfieldWorkerRequest {
  repository: string;
  environment?: InfrastructureEnvironment;
  runtime?: BrownfieldWorkerRuntime;
  workerName?: string;
  rootDirectory?: string;
  buildCommand?: string;
  deployCommand?: string;
  runtimeSecrets?: Record<string, string>;
  generatedSecrets?: GeneratedWorkerSecret[];
  pagesProject?: string;
  r2?: WorkerR2Gate;
  d1?: WorkerD1Gate;
  migration?: WorkerMigrationGate;
}

export interface BrownfieldWorkerResult {
  repository: string;
  worker: {
    name: string;
    runtime: BrownfieldWorkerRuntime;
    tag: string;
    created: boolean;
    url: string;
  };
  pages: {
    project: string | null;
    url: string | null;
    apiBaseUrlConfigured: boolean;
  };
  builds: {
    repositoryConnectionUuid: string;
    triggerUuid: string;
    triggerCreated: boolean;
    buildUuid: string;
    buildOutcome: string | null;
    reused: boolean;
  };
  secrets: {
    upserted: string[];
    generated: string[];
    preserved: string[];
  };
  migration: {
    enabled: boolean;
    recipe: "python-alembic" | null;
    profile: string | null;
    databaseUrlEnv: string | null;
    buildSecretConfigured: boolean;
    buildCompleted: boolean;
  };
  r2: {
    enabled: boolean;
    recipe: "private-media" | null;
    bucketName: string | null;
    buildCompleted: boolean;
  };
  d1: {
    enabled: boolean;
    recipe: "migrations" | null;
    databaseName: string | null;
    buildCompleted: boolean;
  };
  release: {
    state: WorkerReadinessEvidence["state"];
    databaseRequired: boolean;
    hyperdrive: ManagedHyperdriveEvidence;
    hyperdriveReconciled: boolean;
    readiness: WorkerReadinessEvidence;
  };
}

export class BrownfieldWorkerProvisioningError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly requiredPermissions: string[] = [],
    readonly evidence?: Record<string, unknown>
  ) {
    super(message);
  }
}

class CloudflareApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly detail: string
  ) {
    super(`Cloudflare API ${status} on ${path}: ${detail}`);
  }
}

function assertCloudflareConfig(env: Env): asserts env is Env & {
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_API_TOKEN: string;
} {
  if (!env.CLOUDFLARE_ACCOUNT_ID) {
    throw new BrownfieldWorkerProvisioningError(
      "CLOUDFLARE_ACCOUNT_ID_REQUIRED",
      "AppFactory runtime is missing CLOUDFLARE_ACCOUNT_ID."
    );
  }
  if (!env.CLOUDFLARE_API_TOKEN) {
    throw new BrownfieldWorkerProvisioningError(
      "CLOUDFLARE_API_TOKEN_REQUIRED",
      "AppFactory runtime is missing its existing CLOUDFLARE_API_TOKEN."
    );
  }
}

async function cloudflareRequest<T>(
  env: Env,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  assertCloudflareConfig(env);
  const isBuildsApi =
    path.includes("/builds/") ||
    path.endsWith("/builds") ||
    path === "/user/tokens/verify";
  const apiToken = isBuildsApi
    ? env.CLOUDFLARE_API_TOKEN
    : env.CLOUDFLARE_PAGES_D1_TOKEN || env.CLOUDFLARE_API_TOKEN;
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${apiToken}`);
  if (!(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${CLOUDFLARE_API}${path}`, { ...init, headers });
  const raw = await response.text();
  let payload: CloudflareApiResponse<T> | null = null;
  try {
    payload = raw ? JSON.parse(raw) as CloudflareApiResponse<T> : null;
  } catch {
    throw new CloudflareApiError(response.status, path, `Malformed response: ${raw.slice(0, 240)}`);
  }

  if (!response.ok || !payload?.success) {
    const detail = payload?.errors?.map((item) => `${item.code}: ${item.message}`).join("; ") ||
      `HTTP ${response.status}`;
    throw new CloudflareApiError(response.status, path, detail);
  }
  return payload.result;
}

function permissionError(
  error: unknown,
  operation: string,
  permissions: string[]
): never {
  if (error instanceof CloudflareApiError && (error.status === 401 || error.status === 403)) {
    throw new BrownfieldWorkerProvisioningError(
      "CLOUDFLARE_TOKEN_PERMISSION_REQUIRED",
      `Cloudflare denied ${operation} on ${error.path} (HTTP ${error.status}; ${error.detail.slice(0, 200)}). Resource APIs use CLOUDFLARE_PAGES_D1_TOKEN when configured; Workers Builds uses the user-scoped CLOUDFLARE_API_TOKEN.`,
      permissions
    );
  }
  throw error;
}

async function githubRequest<T>(
  token: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const response = await fetch(`${GITHUB_API}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": "Trigenys-AppFactory",
      ...(init.headers || {})
    }
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} on ${path}: ${(await response.text()).slice(0, 500)}`);
  }
  return await response.json() as T;
}

function decodeBase64(value: string): string {
  const binary = atob(value.replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder().decode(bytes);
}

function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function repositoryByFullName(
  token: string,
  fullName: string
): Promise<GitHubRepository> {
  const [owner, repo] = fullName.split("/");
  if (!owner || !repo) throw new Error("Repository must use owner/name format.");
  return githubRequest<GitHubRepository>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  );
}

async function readGitHubFile(
  token: string,
  repository: GitHubRepository,
  path: string
): Promise<GitHubFile | null> {
  const [owner, repo] = repository.full_name.split("/");
  const url = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}`;
  const response = await fetch(`${GITHUB_API}${url}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": "Trigenys-AppFactory"
    }
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub API ${response.status} on ${url}: ${await response.text()}`);
  return await response.json() as GitHubFile;
}

function workerMarkerPath(environment: InfrastructureEnvironment): string {
  return environment === "staging" ? STAGING_MARKER_PATH : MARKER_PATH;
}

async function readMarker(
  token: string,
  repository: GitHubRepository,
  environment: InfrastructureEnvironment
): Promise<{ marker: WorkerMarker; sha: string } | null> {
  const file = await readGitHubFile(
    token,
    repository,
    workerMarkerPath(environment)
  );
  if (!file) return null;
  if (file.encoding !== "base64") throw new Error("Unsupported GitHub marker encoding.");
  return {
    marker: JSON.parse(decodeBase64(file.content)) as WorkerMarker,
    sha: file.sha
  };
}

async function writeMarker(
  token: string,
  repository: GitHubRepository,
  marker: WorkerMarker,
  markerPath: string,
  currentSha?: string
): Promise<string> {
  const [owner, repo] = repository.full_name.split("/");
  const result = await githubRequest<{ commit: { sha: string } }>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${markerPath}`,
    {
      method: "PUT",
      body: JSON.stringify({
        message: "chore(appfactory): claim Worker infrastructure",
        content: encodeBase64(`${JSON.stringify(marker, null, 2)}\n`),
        branch: repository.default_branch || "main",
        ...(currentSha ? { sha: currentSha } : {})
      })
    }
  );
  return result.commit.sha;
}

async function headSha(
  token: string,
  repository: GitHubRepository
): Promise<string> {
  const [owner, repo] = repository.full_name.split("/");
  const ref = await githubRequest<{ object: { sha: string } }>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(repository.default_branch || "main")}`
  );
  return ref.object.sha;
}

function expectedWorkerName(
  repository: GitHubRepository,
  environment: InfrastructureEnvironment
): string {
  return environment === "staging"
    ? `${repository.name}-staging-api`.slice(0, 63)
    : `${repository.name}-api`.slice(0, 63);
}

function databaseSecretPrefix(repository: GitHubRepository): string {
  return repository.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_") + "_";
}

function validateMigrationGate(
  repository: GitHubRepository,
  environment: InfrastructureEnvironment,
  migration: WorkerMigrationGate | undefined
): {
  recipe: "python-alembic";
  profile: string;
  databaseUrlEnv: string;
} | null {
  if (!migration) return null;
  if (migration.recipe !== "python-alembic") {
    throw new BrownfieldWorkerProvisioningError(
      "MIGRATION_RECIPE_FORBIDDEN",
      "Managed Worker migrations must use the reviewed python-alembic recipe."
    );
  }

  const expectedProfile =
    environment === "staging"
      ? `${repository.name}-staging`
      : `${repository.name}-production`;
  const profile = migration.profile || expectedProfile;
  if (profile !== expectedProfile) {
    throw new BrownfieldWorkerProvisioningError(
      "MIGRATION_PROFILE_FORBIDDEN",
      `Migration profile must be ${expectedProfile}.`
    );
  }

  const databaseUrlEnv =
    migration.databaseUrlEnv || `${databaseSecretPrefix(repository)}DATABASE_URL`;
  if (databaseUrlEnv !== `${databaseSecretPrefix(repository)}DATABASE_URL`) {
    throw new BrownfieldWorkerProvisioningError(
      "MIGRATION_DATABASE_ENV_FORBIDDEN",
      `Migration database URL variable must be ${databaseSecretPrefix(repository)}DATABASE_URL.`
    );
  }

  return { recipe: "python-alembic", profile, databaseUrlEnv };
}

function wranglerInvocation(rootDirectory: string): string {
  return rootDirectory === TYPESCRIPT_WORKSPACE_ROOT_DIRECTORY
    ? "npm exec --no -- wrangler"
    : "./node_modules/.bin/wrangler";
}

function r2DeployCommand(
  baseDeployCommand: string,
  repository: GitHubRepository,
  gate: WorkerR2Gate | undefined,
  wrangler: string
): string {
  if (!gate) return baseDeployCommand;
  if (gate.recipe !== "private-media") {
    throw new BrownfieldWorkerProvisioningError(
      "R2_RECIPE_FORBIDDEN",
      "Managed R2 must use the reviewed private-media recipe."
    );
  }

  const bucketName = r2BucketName(repository.full_name);
  const ensureBucket =
    `${wrangler} r2 bucket info ${bucketName} --json >/dev/null 2>&1 || ` +
    `${wrangler} r2 bucket create ${bucketName} --storage-class Standard`;
  return `${ensureBucket} && ${baseDeployCommand}`;
}

function migrationDeployCommand(
  baseDeployCommand: string,
  gate: ReturnType<typeof validateMigrationGate>
): string {
  if (!gate) return baseDeployCommand;
  return `export ${gate.databaseUrlEnv}="$APPFACTORY_DATABASE_URL" && ${ALEMBIC_MIGRATION_COMMAND} && ${baseDeployCommand}`;
}

function hyperdriveDeployCommand(
  baseDeployCommand: string,
  hyperdrive: ManagedHyperdriveEvidence
): string {
  if (!hyperdrive.declared) return baseDeployCommand;
  const result = injectHyperdriveBinding(baseDeployCommand, {
    binding: hyperdrive.binding || "",
    id: hyperdrive.id || ""
  });
  if (!result.ok) {
    throw new BrownfieldWorkerProvisioningError(result.code, result.message);
  }
  return result.command;
}

type ValidatedWorkerMigrationGate = {
  recipe: "python-alembic";
  profile: string;
  databaseUrlEnv: string;
};

type ValidatedBrownfieldWorkerRequest =
  Required<Pick<BrownfieldWorkerRequest, "repository" | "environment" | "runtime" | "workerName" | "rootDirectory" | "buildCommand" | "deployCommand">> &
  Omit<BrownfieldWorkerRequest, "migration"> & {
    migration?: ValidatedWorkerMigrationGate;
  };

function validateRequest(
  repository: GitHubRepository,
  input: BrownfieldWorkerRequest
): ValidatedBrownfieldWorkerRequest {
  if (input.repository !== repository.full_name) {
    throw new BrownfieldWorkerProvisioningError(
      "REPOSITORY_MISMATCH",
      "OIDC caller may provision only its own repository."
    );
  }

  const environment = input.environment || "production";
  if (environment !== "production" && environment !== "staging") {
    throw new BrownfieldWorkerProvisioningError(
      "INFRASTRUCTURE_ENVIRONMENT_FORBIDDEN",
      "Infrastructure environment must be production or staging."
    );
  }

  const runtime = input.runtime || "python-pywrangler";
  if (runtime !== "python-pywrangler" && runtime !== "typescript-wrangler") {
    throw new BrownfieldWorkerProvisioningError(
      "WORKER_RUNTIME_FORBIDDEN",
      "Brownfield Worker runtime must use an AppFactory-reviewed recipe."
    );
  }

  // The reviewed TypeScript recipes still deploy wrangler.production.jsonc.
  // Refuse staging before any provider mutation until a distinct config,
  // target identity and environment-scoped resource bindings are qualified.
  // A staging Worker name alone does not constrain Wrangler's deploy target.
  if (environment === "staging" && runtime === "typescript-wrangler") {
    throw new BrownfieldWorkerProvisioningError(
      "TYPESCRIPT_STAGING_RECIPE_NOT_QUALIFIED",
      "TypeScript staging requires a reviewed isolated deployment recipe."
    );
  }

  const workerName = input.workerName || expectedWorkerName(repository, environment);
  if (workerName !== expectedWorkerName(repository, environment)) {
    throw new BrownfieldWorkerProvisioningError(
      "WORKER_NAME_FORBIDDEN",
      `Worker name must be ${expectedWorkerName(repository, environment)}.`
    );
  }

  if (input.rootDirectory !== undefined && (typeof input.rootDirectory !== "string" || !input.rootDirectory)) {
    throw new BrownfieldWorkerProvisioningError("ROOT_DIRECTORY_FORBIDDEN", "Root directory must be an explicit reviewed path.");
  }
  const rootDirectory = input.rootDirectory || "/backend";
  const workspaceRecipe =
    runtime === "typescript-wrangler" &&
    rootDirectory === TYPESCRIPT_WORKSPACE_ROOT_DIRECTORY;
  const rootRecipe = runtime === "typescript-wrangler" && rootDirectory === "/";
  if (rootDirectory !== "/backend" && !workspaceRecipe && !rootRecipe) {
    throw new BrownfieldWorkerProvisioningError(
      "ROOT_DIRECTORY_FORBIDDEN",
      `Brownfield Worker self-service allows /backend, or / and ${TYPESCRIPT_WORKSPACE_ROOT_DIRECTORY} for typescript-wrangler.`
    );
  }

  const typescriptDeployCommand = workspaceRecipe
    ? TYPESCRIPT_WORKSPACE_DEPLOY_COMMAND
    : TYPESCRIPT_WRANGLER_DEPLOY_COMMAND;
  const defaultBuildCommand =
    runtime === "typescript-wrangler"
      ? TYPESCRIPT_WRANGLER_BUILD_COMMAND
      : LEGACY_BUILD_COMMAND;
  const defaultDeployCommand =
    runtime === "typescript-wrangler"
      ? typescriptDeployCommand
      : LEGACY_DEPLOY_COMMAND;
  const buildCommand = input.buildCommand || defaultBuildCommand;
  const deployCommand = input.deployCommand || defaultDeployCommand;

  const allowedRecipes =
    runtime === "typescript-wrangler"
      ? new Set([
          `${TYPESCRIPT_WRANGLER_BUILD_COMMAND}\n${typescriptDeployCommand}`
        ])
      : new Set([
          `${LEGACY_BUILD_COMMAND}\n${LEGACY_DEPLOY_COMMAND}`,
          `${RUNTIME_ONLY_BUILD_COMMAND}\n${RUNTIME_ONLY_DEPLOY_COMMAND}`
        ]);
  if (!allowedRecipes.has(`${buildCommand}\n${deployCommand}`)) {
    throw new BrownfieldWorkerProvisioningError(
      "BUILD_COMMAND_FORBIDDEN",
      `Brownfield Worker commands must use a reviewed ${runtime} deployment recipe without mixing build and deploy commands.`
    );
  }

  if (runtime === "typescript-wrangler" && input.migration) {
    throw new BrownfieldWorkerProvisioningError(
      "MIGRATION_RUNTIME_FORBIDDEN",
      "The python-alembic migration gate is not valid for the TypeScript/Wrangler runtime."
    );
  }

  if (input.r2) {
    if (runtime !== "typescript-wrangler") {
      throw new BrownfieldWorkerProvisioningError(
        "R2_RUNTIME_FORBIDDEN",
        "Managed R2 currently requires the reviewed TypeScript/Wrangler runtime."
      );
    }
    if (input.r2.recipe !== "private-media") {
      throw new BrownfieldWorkerProvisioningError(
        "R2_RECIPE_FORBIDDEN",
        "Managed R2 must use the reviewed private-media recipe."
      );
    }
  }

  validateD1Gate(runtime, input.d1);
  if (input.d1) {
    d1DatabaseName(repository.full_name);
    // Raw secret values and Pages wiring are write-on-request legacy operations.
    // Keep the new zero-write convergence contract explicit.
    if (Object.keys(input.runtimeSecrets || {}).length || input.pagesProject) {
      throw new D1RecipeError("D1_RECIPE_COMBINATION_FORBIDDEN", "Managed D1 cannot combine with unconditional runtime secret updates or Pages wiring; reconcile them separately.");
    }
  }

  const secretPrefix = databaseSecretPrefix(repository);
  for (const name of Object.keys(input.runtimeSecrets || {})) {
    if (!name.startsWith(secretPrefix)) {
      throw new BrownfieldWorkerProvisioningError(
        "SECRET_NAME_FORBIDDEN",
        `Worker secret ${name} must start with ${secretPrefix}.`
      );
    }
  }
  for (const spec of input.generatedSecrets || []) {
    if (!spec.name.startsWith(secretPrefix)) {
      throw new BrownfieldWorkerProvisioningError(
        "SECRET_NAME_FORBIDDEN",
        `Generated Worker secret ${spec.name} must start with ${secretPrefix}.`
      );
    }
  }

  const migration = validateMigrationGate(
    repository,
    environment,
    input.migration
  );
  const { migration: _unvalidatedMigration, ...baseInput } = input;

  return {
    ...baseInput,
    repository: input.repository,
    environment,
    runtime,
    workerName,
    rootDirectory,
    buildCommand,
    deployCommand,
    ...(migration ? { migration } : {})
  };
}

async function listWorkerScripts(env: Env): Promise<WorkerScript[]> {
  assertCloudflareConfig(env);
  try {
    return await cloudflareRequest<WorkerScript[]>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/scripts`
    );
  } catch (error) {
    permissionError(error, "list Workers", ["Workers Scripts Read"]);
  }
}

async function createWorkerResource(
  env: Env,
  workerName: string
): Promise<CloudflareWorkerResource> {
  assertCloudflareConfig(env);
  try {
    return await cloudflareRequest<CloudflareWorkerResource>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/workers`,
      {
        method: "POST",
        body: JSON.stringify({ name: workerName })
      }
    );
  } catch (error) {
    permissionError(error, "create Workers", ["Workers product Admin (create Worker)"]);
  }
}

async function uploadBootstrapWorker(env: Env, workerName: string): Promise<void> {
  assertCloudflareConfig(env);
  const form = new FormData();
  form.set(
    "metadata",
    new Blob([
      JSON.stringify({
        main_module: "bootstrap.mjs",
        compatibility_date: "2026-09-27"
      })
    ], { type: "application/json" })
  );
  form.set(
    "bootstrap.mjs",
    new Blob([
      'export default { async fetch() { return new Response(JSON.stringify({status:"bootstrapping"}), {status:503, headers:{"content-type":"application/json"}}); } };'
    ], { type: "application/javascript+module" }),
    "bootstrap.mjs"
  );

  try {
    await cloudflareRequest<unknown>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/scripts/${encodeURIComponent(workerName)}`,
      { method: "PUT", body: form }
    );
  } catch (error) {
    permissionError(error, "upload Worker bootstrap code", [
      "Workers product Editor (deploy existing Worker)"
    ]);
  }
}

async function createBootstrapWorker(env: Env, workerName: string): Promise<void> {
  assertCloudflareConfig(env);
  const worker = await createWorkerResource(env, workerName);
  try {
    await uploadBootstrapWorker(env, workerName);
  } catch (error) {
    try {
      await cloudflareRequest<unknown>(
        env,
        `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/workers/${encodeURIComponent(worker.id)}`,
        { method: "DELETE" }
      );
    } catch (rollbackError) {
      throw new BrownfieldWorkerProvisioningError(
        "WORKER_BOOTSTRAP_ROLLBACK_FAILED",
        `Worker ${workerName} was created, but bootstrap upload failed and the empty Worker could not be removed. Original error: ${error instanceof Error ? error.message : String(error)}. Rollback error: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`
      );
    }
    throw error;
  }
}

async function ensureWorker(
  env: Env,
  workerName: string,
  marker: WorkerMarker | null
): Promise<{ script: WorkerScript; created: boolean }> {
  let scripts = await listWorkerScripts(env);
  let script = scripts.find((item) => item.id === workerName);
  if (script) {
    if (!marker) {
      throw new BrownfieldWorkerProvisioningError(
        "BROWNFIELD_WORKER_UNCLAIMED",
        `Worker ${workerName} already exists without an AppFactory marker; refusing silent adoption.`
      );
    }
    return { script, created: false };
  }

  await createBootstrapWorker(env, workerName);
  scripts = await listWorkerScripts(env);
  script = scripts.find((item) => item.id === workerName);
  if (!script?.tag) throw new Error(`Worker ${workerName} was created but its tag could not be resolved.`);
  return { script, created: true };
}

async function ensureRepositoryConnection(
  env: Env,
  repository: GitHubRepository
): Promise<RepositoryConnection> {
  assertCloudflareConfig(env);
  if (!repository.id || !repository.owner?.id || !repository.owner.login) {
    throw new Error(`Repository ${repository.full_name} is missing GitHub IDs required by Workers Builds.`);
  }
  try {
    return await cloudflareRequest<RepositoryConnection>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/repos/connections`,
      {
        method: "PUT",
        body: JSON.stringify({
          provider_type: "github",
          provider_account_id: String(repository.owner.id),
          provider_account_name: repository.owner.login,
          repo_id: String(repository.id),
          repo_name: repository.name
        })
      }
    );
  } catch (error) {
    permissionError(error, "connect GitHub repositories to Workers Builds", [
      "Workers Builds Configuration Edit"
    ]);
  }
}

async function listTriggers(env: Env, workerTag: string): Promise<BuildTrigger[]> {
  assertCloudflareConfig(env);
  try {
    return await cloudflareRequest<BuildTrigger[]>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/workers/${encodeURIComponent(workerTag)}/triggers`
    );
  } catch (error) {
    permissionError(error, "read Workers Builds triggers", ["Workers Builds Configuration Edit"]);
  }
}

async function resolveBuildTokenUuid(env: Env): Promise<string> {
  if (env.CLOUDFLARE_BUILD_TOKEN_UUID?.trim()) return env.CLOUDFLARE_BUILD_TOKEN_UUID.trim();

  assertCloudflareConfig(env);

  let verification: TokenVerification;
  try {
    verification = await cloudflareRequest<TokenVerification>(env, "/user/tokens/verify");
  } catch (error) {
    permissionError(error, "verify the Workers Builds API token", [
      "Workers Builds Configuration Edit"
    ]);
  }

  if (verification.status !== "active") {
    throw new BrownfieldWorkerProvisioningError(
      "CLOUDFLARE_BUILD_API_TOKEN_INACTIVE",
      `The AppFactory Workers Builds API token is ${verification.status}; replace CLOUDFLARE_API_TOKEN with an active user-scoped token.`
    );
  }

  let tokens: BuildToken[];
  try {
    tokens = await cloudflareRequest<BuildToken[]>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/tokens`
    );
  } catch (error) {
    permissionError(error, "read Workers Builds tokens", [
      "Workers Builds Configuration Edit"
    ]);
  }

  const registered = tokens.find((token) =>
    token.cloudflare_token_id === verification.id && Boolean(token.build_token_uuid)
  );
  if (registered?.build_token_uuid) return registered.build_token_uuid;

  try {
    const created = await cloudflareRequest<BuildToken>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/tokens`,
      {
        method: "POST",
        body: JSON.stringify({
          build_token_name: "AppFactory Workers Builds",
          build_token_secret: env.CLOUDFLARE_API_TOKEN,
          cloudflare_token_id: verification.id
        })
      }
    );
    if (!created.build_token_uuid) {
      throw new Error("Cloudflare created a build token without returning its UUID.");
    }
    return created.build_token_uuid;
  } catch (error) {
    permissionError(error, "register the current API token as a Workers build token", [
      "Workers Builds Configuration Edit",
      "Workers CI Edit (legacy UI, if Cloudflare requires it for build-token registration)"
    ]);
  }
}

async function resolveR2BuildTokenUuid(env: Env): Promise<string> {
  assertCloudflareConfig(env);
  let tokens: BuildToken[];
  try {
    tokens = await cloudflareRequest<BuildToken[]>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/tokens`
    );
  } catch (error) {
    permissionError(error, "read Workers Builds tokens for R2", [
      "Workers Builds Configuration Edit"
    ]);
  }

  const preferredNames = [
    "AppFactory R2 Builds",
    "appfactory-api build token"
  ];
  for (const name of preferredNames) {
    const match = tokens.find(
      (token) => token.build_token_name === name && Boolean(token.build_token_uuid)
    );
    if (match?.build_token_uuid) return match.build_token_uuid;
  }

  throw new BrownfieldWorkerProvisioningError(
    "R2_BUILD_TOKEN_REQUIRED",
    "Managed R2 requires a registered Cloudflare Workers Builds token with R2 access."
  );
}

async function resolveD1BuildTokenUuid(env: Env, r2: boolean): Promise<string> {
  assertCloudflareConfig(env);
  const name = r2 ? "AppFactory D1 R2 Builds" : "AppFactory D1 Builds";
  const permissions = ["D1 Edit", "Workers Scripts Edit", ...(r2 ? ["Workers R2 Storage Edit"] : [])];
  let tokens: BuildToken[];
  try {
    tokens = await cloudflareRequest<BuildToken[]>(env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/tokens`);
  } catch {
    throw new D1RecipeError("D1_BUILD_TOKEN_LOOKUP_FAILED", "Cannot read registered Workers Builds tokens.", ["Workers Builds Configuration Edit"]);
  }
  // Prefer a dedicated least-privilege token. Reuse the exact central
  // deployment token already recognized by the R2 recipe when none exists.
  // Registration is not proof of D1 Edit: Wrangler's migration gate remains
  // mandatory and any permission failure blocks deployment.
  for (const candidate of [name, "appfactory-api build token"]) {
    const matches = tokens.filter(token => token.build_token_name === candidate);
    if (!matches.length) continue;
    if (matches.length !== 1 || !matches[0].build_token_uuid) {
      throw new D1RecipeError("D1_BUILD_TOKEN_REQUIRED", "Managed D1 build-token registration is ambiguous or invalid; review the centrally managed token.", permissions);
    }
    return matches[0].build_token_uuid;
  }
  throw new D1RecipeError("D1_BUILD_TOKEN_REQUIRED", `No approved Workers Builds token is registered. Use ${name} or the existing appfactory-api build token with the required permissions.`, permissions);
}

async function ensureD1RepositoryConnection(env: Env, worker: WorkerScript, repository: GitHubRepository): Promise<RepositoryConnection> {
  const triggers = await listTriggers(env, worker.tag);
  const production = triggers.filter(t => (t.branch_includes || []).includes(repository.default_branch || "main"));
  if (!triggers.length) return ensureRepositoryConnection(env, repository);
  const link = production[0]?.repo_connection;
  if (triggers.length !== 1 || production.length !== 1 || production[0].branch_includes?.length !== 1 ||
      (production[0].branch_excludes || []).length || !link?.repo_connection_uuid ||
      link.provider_type !== "github" || link.repo_id !== String(repository.id) ||
      link.provider_account_id !== String(repository.owner?.id)) {
    throw new D1RecipeError("D1_BUILD_CONNECTION_MISMATCH", "Existing production build connection does not identify this repository.");
  }
  return { repo_connection_uuid: link.repo_connection_uuid };
}

async function ensureProductionTrigger(
  env: Env,
  worker: WorkerScript,
  connection: RepositoryConnection,
  branch: string,
  config: {
    rootDirectory: string;
    buildCommand: string;
    deployCommand: string;
    buildTokenUuid?: string;
    reconcilePaths?: boolean;
  }
): Promise<{ trigger: BuildTrigger; created: boolean }> {
  const buildTokenUuid = config.buildTokenUuid || await resolveBuildTokenUuid(env);
  const pathIncludes = config.reconcilePaths ? ["**"] : ["backend/**", "shopify.app.production.toml.template"];
  const pathExcludes = ["docs/**"];
  const triggers = await listTriggers(env, worker.tag);
  const existing = triggers.find((trigger) =>
    trigger.repo_connection?.repo_connection_uuid === connection.repo_connection_uuid &&
    (trigger.branch_includes || []).includes(branch)
  );

  if (existing) {
    const needsUpdate =
      existing.build_token_uuid !== buildTokenUuid ||
      existing.root_directory !== config.rootDirectory ||
      existing.build_command !== config.buildCommand ||
      existing.deploy_command !== config.deployCommand ||
      (config.reconcilePaths && (JSON.stringify(existing.path_includes) !== JSON.stringify(pathIncludes) || JSON.stringify(existing.path_excludes) !== JSON.stringify(pathExcludes)));

    if (!needsUpdate) return { trigger: existing, created: false };

    assertCloudflareConfig(env);
    try {
      const updated = await cloudflareRequest<BuildTrigger>(
        env,
        `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/triggers/${encodeURIComponent(existing.trigger_uuid)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            build_token_uuid: buildTokenUuid,
            root_directory: config.rootDirectory,
            build_command: config.buildCommand,
            deploy_command: config.deployCommand,
            path_includes: pathIncludes,
            path_excludes: pathExcludes
          })
        }
      );
      return { trigger: updated, created: false };
    } catch (error) {
      permissionError(error, "update Workers Builds triggers", ["Workers Builds Configuration Edit"]);
    }
  }

  assertCloudflareConfig(env);
  try {
    const trigger = await cloudflareRequest<BuildTrigger>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/triggers`,
      {
        method: "POST",
        body: JSON.stringify({
          external_script_id: worker.tag,
          repo_connection_uuid: connection.repo_connection_uuid,
          build_token_uuid: buildTokenUuid,
          trigger_name: "Deploy production",
          build_command: config.buildCommand,
          deploy_command: config.deployCommand,
          root_directory: config.rootDirectory,
          branch_includes: [branch],
          branch_excludes: [],
          path_includes: pathIncludes,
          path_excludes: pathExcludes,
          build_caching_enabled: true
        })
      }
    );
    return { trigger, created: true };
  } catch (error) {
    permissionError(error, "create Workers Builds triggers", ["Workers Builds Configuration Edit"]);
  }
}

type BuildEnvironmentVariable = {
  value: string;
  is_secret: boolean;
};

async function configureBuildEnvironment(
  env: Env,
  triggerUuid: string,
  variables: Record<string, BuildEnvironmentVariable>,
  reconcile = false
): Promise<void> {
  if (Object.keys(variables).length === 0) return;
  assertCloudflareConfig(env);
  try {
    const path = `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/triggers/${encodeURIComponent(triggerUuid)}/environment_variables`;
    if (reconcile) {
      const current = await cloudflareRequest<Record<string, BuildEnvironmentVariable>>(env, path);
      variables = Object.fromEntries(Object.entries(variables).filter(([key, desired]) =>
        desired.is_secret || current[key]?.is_secret !== desired.is_secret || current[key]?.value !== desired.value));
      if (!Object.keys(variables).length) return;
    }
    await cloudflareRequest<unknown>(
      env,
      path,
      {
        method: "PATCH",
        body: JSON.stringify(variables)
      }
    );
  } catch (error) {
    permissionError(error, "configure Workers Builds environment variables", [
      "Workers Builds Configuration Edit"
    ]);
  }
}

const WORKER_BUILD_POLL_INTERVAL_MS = 60_000;
const WORKER_BUILD_MAX_POLLS = 12;

async function waitForWorkerBuild(
  env: Env,
  workerTag: string,
  buildUuid: string,
  suppressProviderLogs = false
): Promise<WorkerBuild> {
  const terminal = new Set(["success", "fail", "cancelled", "terminated"]);
  for (let attempt = 0; attempt < WORKER_BUILD_MAX_POLLS; attempt += 1) {
    const builds = await listWorkerBuilds(env, workerTag);
    const build = builds.find((item) => item.build_uuid === buildUuid);
    if (build && terminal.has(build.build_outcome || "")) {
      if (build.build_outcome !== "success") {
        const excerpt = suppressProviderLogs ? "Check the scoped build and D1 Edit permission; provider log details are withheld." : await buildFailureExcerpt(env, build.build_uuid);
        throw new BrownfieldWorkerProvisioningError(
          "CLOUDFLARE_WORKERS_BUILD_FAILED",
          `Cloudflare Workers Build ${build.build_uuid} failed the release gate. ${excerpt}`
        );
      }
      return build;
    }
    await new Promise((resolve) => setTimeout(resolve, WORKER_BUILD_POLL_INTERVAL_MS));
  }

  throw new BrownfieldWorkerProvisioningError(
    "CLOUDFLARE_WORKERS_BUILD_TIMEOUT",
    `Cloudflare Workers Build ${buildUuid} did not reach a terminal state within 12 minutes.`
  );
}

async function listWorkerBuilds(env: Env, workerTag: string): Promise<WorkerBuild[]> {
  assertCloudflareConfig(env);
  try {
    return await cloudflareRequest<WorkerBuild[]>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/workers/${encodeURIComponent(workerTag)}/builds`
    );
  } catch (error) {
    permissionError(error, "read Workers Builds", ["Workers Builds Configuration Edit"]);
  }
}

function buildMatchesCurrentTrigger(
  build: WorkerBuild,
  trigger: BuildTrigger,
  branch: string,
  commitSha: string
): boolean {
  const metadata = build.build_trigger_metadata;
  if (
    metadata?.commit_hash !== commitSha ||
    metadata?.branch !== branch ||
    !trigger.build_token_uuid ||
    metadata.build_token_uuid !== trigger.build_token_uuid
  ) {
    return false;
  }

  if (
    metadata.build_command &&
    trigger.build_command &&
    metadata.build_command !== trigger.build_command
  ) {
    return false;
  }
  if (
    metadata.deploy_command &&
    trigger.deploy_command &&
    metadata.deploy_command !== trigger.deploy_command
  ) {
    return false;
  }
  if (
    metadata.root_directory &&
    trigger.root_directory &&
    metadata.root_directory !== trigger.root_directory
  ) {
    return false;
  }
  return true;
}

async function buildFailureExcerpt(env: Env, buildUuid: string): Promise<string> {
  assertCloudflareConfig(env);
  try {
    const logs = await cloudflareRequest<WorkerBuildLogs>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/builds/${encodeURIComponent(buildUuid)}/logs`
    );
    const rendered = (logs.lines || [])
      .map((line) => line.map((part) => String(part)).join(" "))
      .filter(Boolean);

    const useful = rendered.filter((line) =>
      /error|fail|authentication|unauthori|permission|wrangler|deploy|token/i.test(line)
    );
    const excerpt = (useful.length > 0 ? useful : rendered).slice(-12).join(" | ");
    return excerpt.slice(0, 2400);
  } catch (error) {
    return `Build logs unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function ensureBuild(
  env: Env,
  worker: WorkerScript,
  trigger: BuildTrigger,
  branch: string,
  commitSha: string,
  strict = false
): Promise<{ build: WorkerBuild; reused: boolean }> {
  const builds = await listWorkerBuilds(env, worker.tag);
  const exact = (build: WorkerBuild) => buildMatchesCurrentTrigger(build, trigger, branch, commitSha) &&
    build.build_trigger_metadata?.deploy_command === trigger.deploy_command &&
    build.build_trigger_metadata?.build_command === trigger.build_command &&
    build.build_trigger_metadata?.root_directory === trigger.root_directory;
  const existing = builds.find((build) =>
    build.build_trigger_metadata?.commit_hash === commitSha &&
    build.build_trigger_metadata?.branch === branch &&
    !["fail", "cancelled", "terminated"].includes(build.build_outcome || "") &&
    (!strict || exact(build))
  );
  if (existing) return { build: existing, reused: true };
  if (strict && builds.some(build => {
    const meta = build.build_trigger_metadata;
    return meta?.commit_hash === commitSha && meta.branch === branch &&
      !["fail", "cancelled", "terminated"].includes(build.build_outcome || "") &&
      (!meta.build_token_uuid || meta.build_token_uuid === trigger.build_token_uuid) &&
      (!meta.deploy_command || !meta.build_command || !meta.root_directory || !meta.build_token_uuid);
  })) throw new D1RecipeError("D1_BUILD_EVIDENCE_MISMATCH", "Current revision has a build with incomplete recipe evidence; refusing duplicate build.");

  const failedCurrentBuild = builds.find((build) =>
    build.build_outcome === "fail" &&
    (strict ? exact(build) : buildMatchesCurrentTrigger(build, trigger, branch, commitSha))
  );
  if (failedCurrentBuild) {
    const excerpt = strict ? "Check the scoped build and D1 Edit permission; provider log details are withheld." : await buildFailureExcerpt(env, failedCurrentBuild.build_uuid);
    throw new BrownfieldWorkerProvisioningError(
      "CLOUDFLARE_WORKERS_BUILD_FAILED",
      `Cloudflare Workers Build ${failedCurrentBuild.build_uuid} failed before deployment. ${excerpt}`
    );
  }

  assertCloudflareConfig(env);
  try {
    const build = await cloudflareRequest<WorkerBuild>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/builds/triggers/${encodeURIComponent(trigger.trigger_uuid)}/builds`,
      {
        method: "POST",
        body: JSON.stringify({ branch, commit_hash: commitSha })
      }
    );
    return { build, reused: false };
  } catch (error) {
    permissionError(error, "start Workers Builds", ["Workers Builds Configuration Edit"]);
  }
}

export async function listSecretNames(env: Env, workerName: string): Promise<Set<string>> {
  assertCloudflareConfig(env);
  try {
    const secrets = await cloudflareRequest<Array<{ name: string }>>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/scripts/${encodeURIComponent(workerName)}/secrets`
    );
    return new Set(secrets.map((item) => item.name));
  } catch (error) {
    permissionError(error, "list Worker secrets", ["Workers Scripts Read"]);
  }
}

export async function putSecret(
  env: Env,
  workerName: string,
  name: string,
  value: string
): Promise<void> {
  assertCloudflareConfig(env);
  try {
    await cloudflareRequest<unknown>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/scripts/${encodeURIComponent(workerName)}/secrets`,
      {
        method: "PUT",
        body: JSON.stringify({ name, text: value, type: "secret_text" })
      }
    );
  } catch (error) {
    permissionError(error, "write Worker secrets", ["Workers Scripts Edit"]);
  }
}

export async function deleteSecret(
  env: Env,
  workerName: string,
  name: string
): Promise<void> {
  assertCloudflareConfig(env);
  try {
    await cloudflareRequest<unknown>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/scripts/${encodeURIComponent(workerName)}/secrets/${encodeURIComponent(name)}`,
      { method: "DELETE" }
    );
  } catch (error) {
    permissionError(error, "delete Worker secrets", ["Workers Scripts Edit"]);
  }
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function base64Url(bytes: Uint8Array, padded = false): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  let encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_");
  if (!padded) encoded = encoded.replace(/=+$/g, "");
  return encoded;
}

function generateSecret(kind: GeneratedWorkerSecret["kind"]): string {
  if (kind === "fernet") return base64Url(randomBytes(32), true);
  return base64Url(randomBytes(48), false);
}

async function workerSubdomain(env: Env): Promise<string> {
  assertCloudflareConfig(env);
  const result = await cloudflareRequest<{ subdomain?: string }>(
    env,
    `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/workers/subdomain`
  );
  const subdomain = result.subdomain?.trim();
  if (!subdomain) {
    throw new BrownfieldWorkerProvisioningError(
      "WORKERS_DEV_SUBDOMAIN_REQUIRED",
      "Cloudflare account has no workers.dev subdomain configured."
    );
  }
  return subdomain;
}

async function configurePagesApiBase(
  env: Env,
  pagesProject: string | undefined,
  apiUrl: string
): Promise<{ project: string | null; url: string | null; configured: boolean }> {
  if (!pagesProject) return { project: null, url: null, configured: false };
  assertCloudflareConfig(env);
  try {
    const project = await cloudflareRequest<{ name: string; subdomain?: string }>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/pages/projects/${encodeURIComponent(pagesProject)}`
    );
    await cloudflareRequest<unknown>(
      env,
      `/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/pages/projects/${encodeURIComponent(pagesProject)}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          deployment_configs: {
            production: {
              env_vars: {
                VITE_API_BASE_URL: { type: "plain_text", value: apiUrl }
              }
            },
            preview: {
              env_vars: {
                VITE_API_BASE_URL: { type: "plain_text", value: apiUrl }
              }
            }
          }
        })
      }
    );
    return {
      project: project.name,
      url: project.subdomain ? `https://${project.subdomain}` : null,
      configured: true
    };
  } catch (error) {
    permissionError(error, "configure Cloudflare Pages variables", ["Cloudflare Pages Edit"]);
  }
}

function expandRuntimeValue(value: string, urls: { workerUrl: string; webUrl: string | null }): string {
  return value
    .replaceAll("__WORKER_URL__", urls.workerUrl)
    .replaceAll("__WEB_URL__", urls.webUrl || "");
}

export async function provisionBrownfieldWorker(
  githubToken: string,
  env: Env,
  callerRepository: string,
  input: BrownfieldWorkerRequest
): Promise<BrownfieldWorkerResult> {
  let phase = "repository";
  try {
    return await provisionBrownfieldWorkerInternal(githubToken, env, callerRepository, input, next => { phase = next; });
  } catch (error) {
    if (input.d1 === undefined && !(error instanceof D1RecipeError)) throw error;
    if (error instanceof D1RecipeError) {
      throw new BrownfieldWorkerProvisioningError(error.code, error.message, error.requiredPermissions);
    }
    // Never return raw provider bodies or build logs from the D1 path.
    if (error instanceof ServiceCloudflareProvisioningError) {
      throw new BrownfieldWorkerProvisioningError(error.code, "Managed D1 resource reconciliation failed. Check the recorded identity and resource token permissions.", error.requiredPermissions);
    }
    if (error instanceof BrownfieldWorkerProvisioningError) {
      const safe = new Set(["REPOSITORY_MISMATCH","INFRASTRUCTURE_ENVIRONMENT_FORBIDDEN","WORKER_RUNTIME_FORBIDDEN","TYPESCRIPT_STAGING_RECIPE_NOT_QUALIFIED","WORKER_NAME_FORBIDDEN","ROOT_DIRECTORY_FORBIDDEN","BUILD_COMMAND_FORBIDDEN","MIGRATION_RUNTIME_FORBIDDEN","R2_RUNTIME_FORBIDDEN","R2_RECIPE_FORBIDDEN","INFRASTRUCTURE_MARKER_MISMATCH","BROWNFIELD_WORKER_UNCLAIMED","CLOUDFLARE_WORKERS_BUILD_FAILED","CLOUDFLARE_WORKERS_BUILD_TIMEOUT"]);
      const buildError = error.code === "CLOUDFLARE_WORKERS_BUILD_FAILED" || error.code === "CLOUDFLARE_WORKERS_BUILD_TIMEOUT";
      throw new BrownfieldWorkerProvisioningError(error.code, buildError ? "Managed D1 build did not complete successfully. Check the scoped build and D1 Edit permission; provider log details withheld." : safe.has(error.code) ? error.message : "Managed D1 Worker provisioning failed. Check the classified error and required permissions.", buildError ? ["D1 Edit", "Workers Scripts Edit"] : error.requiredPermissions);
    }
    // Report only a fixed operation phase and a validated numeric provider status.
    // Never expose arbitrary provider messages, paths, request bodies or credentials.
    const status = error instanceof CloudflareApiError && Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 ? error.status : null;
    console.error("Managed D1 provisioning: unclassified failure", phase, status, unclassifiedFailureTag(error));
    throw new BrownfieldWorkerProvisioningError("D1_PROVISIONING_FAILED", `Managed D1 Worker provisioning failed at ${phase}${status === null ? "" : ` (provider HTTP ${status})`}.`, []);
  }
}

// Provider bodies follow the first ": " in thrown messages, so only the head is kept.
export function unclassifiedFailureTag(error: unknown): string {
  if (error instanceof CloudflareApiError) {
    return `CloudflareApiError ${error.status} ${error.path.replace(/\/accounts\/[^/]+/, "/accounts/:id")}`.slice(0, 200);
  }
  if (error instanceof Error) return `${error.name}: ${error.message.split(": ")[0]}`.slice(0, 200);
  return typeof error;
}

async function provisionBrownfieldWorkerInternal(githubToken: string, env: Env, callerRepository: string, input: BrownfieldWorkerRequest, phase: (value: string) => void): Promise<BrownfieldWorkerResult> {
  assertCloudflareConfig(env);
  const repository = await repositoryByFullName(githubToken, callerRepository);
  const request = validateRequest(repository, input);

  phase("ownership-marker");
  const markerFile = await readMarker(
    githubToken,
    repository,
    request.environment
  );
  const marker = markerFile?.marker || null;
  const expectedMarker: WorkerMarker = {
    schemaVersion: SCHEMA_VERSION,
    provider: "cloudflare-workers-builds",
    repository: repository.full_name,
    workerName: request.workerName,
    ...(request.runtime === "python-pywrangler" ? {} : { runtime: request.runtime }),
    rootDirectory: request.rootDirectory,
    buildCommand: request.buildCommand,
    deployCommand: request.deployCommand,
    ...(request.environment === "staging"
      ? { environment: request.environment }
      : {}),
    ...(request.r2 ? {
      r2Recipe: request.r2.recipe
    } : {}),
    ...(request.d1 ? { d1Recipe: request.d1.recipe } : {}),
    ...(request.migration ? {
      migrationRecipe: request.migration.recipe,
      migrationProfile: request.migration.profile,
      databaseUrlEnv: request.migration.databaseUrlEnv
    } : {})
  };

  if (
    marker &&
    (
      marker.schemaVersion !== expectedMarker.schemaVersion ||
      marker.provider !== expectedMarker.provider ||
      marker.repository !== expectedMarker.repository ||
      marker.workerName !== expectedMarker.workerName ||
      (marker.runtime || "python-pywrangler") !== request.runtime ||
      (marker.environment || "production") !== request.environment ||
      marker.rootDirectory !== expectedMarker.rootDirectory
    )
  ) {
    throw new BrownfieldWorkerProvisioningError(
      "INFRASTRUCTURE_MARKER_MISMATCH",
      "Existing AppFactory Worker marker does not match the requested infrastructure identity."
    );
  }

  if (marker?.d1Recipe && !request.d1) {
    throw new D1RecipeError("D1_GATE_REMOVAL_FORBIDDEN", "An existing D1 recipe cannot be removed by omission.");
  }
  let d1Name: string | null = null;
  let d1BuildTokenUuid: string | undefined;
  let d1Command: string | undefined;
  if (request.d1) {
    d1Name = d1DatabaseName(repository.full_name);
    if (marker?.d1Recipe && (!marker.d1DatabaseId || !D1_UUID.test(marker.d1DatabaseId))) {
      throw new D1RecipeError("D1_DATABASE_IDENTITY_MISMATCH", "Existing D1 marker lacks a valid database identity.");
    }
    phase("blueprint-ownership");
    if (await readGitHubFile(githubToken, repository, ".appfactory/cloudflare.json") ||
        await readGitHubFile(githubToken, repository, ".appfactory/cloudflare-provisioning.json")) {
      throw new D1RecipeError("D1_BLUEPRINT_OWNERSHIP_CONFLICT", "The existing service blueprint owns database provisioning for this repository.");
    }
    phase("hyperdrive-preflight");
    const hyperdrive = await managedHyperdriveEvidence(githubToken, env, repository, request.workerName, request.environment);
    if (hyperdrive.declared) throw new D1RecipeError("D1_HYPERDRIVE_COMBINATION_FORBIDDEN", "Combined D1 and Hyperdrive deployment requires a separately reviewed recipe.");
    phase("build-token");
    d1BuildTokenUuid = await resolveD1BuildTokenUuid(env, Boolean(request.r2));
    phase("worker-ownership");
    if (!marker && (await listWorkerScripts(env)).some(script => script.id === request.workerName)) {
      throw new BrownfieldWorkerProvisioningError("BROWNFIELD_WORKER_UNCLAIMED", "Existing Worker has no AppFactory marker; refusing D1 provisioning.");
    }
    phase("d1-resource");
    const { database } = await ensureD1Database(env, d1Name, { startedAt: new Date(0).toISOString() },
      marker?.d1DatabaseId ? { databaseId: marker.d1DatabaseId } : null, { exactIdentity: true });
    if (database.name !== d1Name || !D1_UUID.test(database.uuid)) {
      throw new D1RecipeError("D1_DATABASE_IDENTITY_MISMATCH", "Cloudflare returned an unexpected database identity.");
    }
    expectedMarker.d1DatabaseId = database.uuid;
    phase("d1-command");
    d1Command = d1DeployCommand(request.deployCommand, wranglerInvocation(request.rootDirectory), {
      databaseName: d1Name, databaseId: database.uuid, workerName: request.workerName, accountId: env.CLOUDFLARE_ACCOUNT_ID!
    });
  }

  const recipeChanged = Boolean(
    marker &&
    (
      marker.buildCommand !== expectedMarker.buildCommand ||
      marker.deployCommand !== expectedMarker.deployCommand ||
      marker.r2Recipe !== expectedMarker.r2Recipe ||
      marker.d1Recipe !== expectedMarker.d1Recipe ||
      marker.d1DatabaseId !== expectedMarker.d1DatabaseId ||
      marker.migrationRecipe !== expectedMarker.migrationRecipe ||
      marker.migrationProfile !== expectedMarker.migrationProfile ||
      marker.databaseUrlEnv !== expectedMarker.databaseUrlEnv
    )
  );

  phase("worker-resource");
  const { script, created } = await ensureWorker(env, request.workerName, marker);
  phase("worker-subdomain");
  const subdomain = await workerSubdomain(env);
  const workerUrl = `https://${request.workerName}.${subdomain}.workers.dev`;
  phase("pages");
  const pages = await configurePagesApiBase(env, request.pagesProject, workerUrl);
  const webUrl = pages.url;

  phase("runtime-secrets");
  const existingSecretNames = await listSecretNames(env, request.workerName);
  const upserted: string[] = [];
  const generated: string[] = [];
  const preserved: string[] = [];

  for (const [name, rawValue] of Object.entries(request.runtimeSecrets || {})) {
    const value = expandRuntimeValue(rawValue, { workerUrl, webUrl });
    if (!value) {
      throw new BrownfieldWorkerProvisioningError(
        "RUNTIME_SECRET_EMPTY",
        `Runtime value for ${name} resolved to an empty string.`
      );
    }
    await putSecret(env, request.workerName, name, value);
    upserted.push(name);
    existingSecretNames.add(name);
  }

  for (const spec of request.generatedSecrets || []) {
    if (existingSecretNames.has(spec.name)) {
      preserved.push(spec.name);
      continue;
    }
    await putSecret(env, request.workerName, spec.name, generateSecret(spec.kind));
    generated.push(spec.name);
    existingSecretNames.add(spec.name);
  }

  phase("ownership-marker-write");
  const configCommitSha = !marker
    ? await writeMarker(
        githubToken,
        repository,
        expectedMarker,
        workerMarkerPath(request.environment)
      )
    : recipeChanged
      ? await writeMarker(
          githubToken,
          repository,
          expectedMarker,
          workerMarkerPath(request.environment),
          markerFile?.sha
        )
      : await headSha(githubToken, repository);

  phase("hyperdrive-readback");
  const preBuildHyperdrive = await managedHyperdriveEvidence(
    githubToken,
    env,
    repository,
    request.workerName,
    request.environment
  );
  const databaseRequired = preBuildHyperdrive.declared;
  if (request.d1 && databaseRequired) throw new D1RecipeError("D1_HYPERDRIVE_COMBINATION_FORBIDDEN", "Combined D1 and Hyperdrive deployment requires a separately reviewed recipe.");
  const releaseDeployCommand = migrationDeployCommand(
    r2DeployCommand(
      d1Command || hyperdriveDeployCommand(request.deployCommand, preBuildHyperdrive),
      repository,
      request.r2,
      wranglerInvocation(request.rootDirectory)
    ),
    request.migration || null
  );

  // Keep the command within provider limits, while binding the exact recipe
  // (including database identity) to the trigger metadata by SHA-256.
  const deployCommandRequiresBuildEnv = Boolean(request.d1) || releaseDeployCommand !== request.deployCommand;
  const triggerDeployCommand = request.d1 ? await d1TriggerCommand(releaseDeployCommand) : deployCommandRequiresBuildEnv
    ? 'bash -lc "$APPFACTORY_DEPLOY_COMMAND"'
    : request.deployCommand;

  phase("repository-connection");
  const connection = request.d1 ? await ensureD1RepositoryConnection(env, script, repository) : await ensureRepositoryConnection(env, repository);
  const r2BuildTokenUuid = request.r2 && !request.d1
    ? await resolveR2BuildTokenUuid(env)
    : undefined;
  phase("build-trigger");
  const { trigger, created: triggerCreated } = await ensureProductionTrigger(
    env,
    script,
    connection,
    repository.default_branch || "main",
    {
      rootDirectory: request.rootDirectory,
      buildCommand: request.buildCommand,
      deployCommand: triggerDeployCommand,
      ...((d1BuildTokenUuid || r2BuildTokenUuid) ? { buildTokenUuid: d1BuildTokenUuid || r2BuildTokenUuid } : {}),
      reconcilePaths: Boolean(request.d1 || request.rootDirectory === "/" ||
        (repository.full_name === "Trigenys/appfactory-openpage-engine" && request.runtime === "typescript-wrangler" && request.rootDirectory === "/backend"))
    }
  );

  const buildVariables: Record<string, BuildEnvironmentVariable> = {};
  if (request.runtime === "typescript-wrangler") {
    buildVariables.NODE_VERSION = {
      value: "24",
      is_secret: false
    };
  }
  if (deployCommandRequiresBuildEnv) {
    buildVariables.APPFACTORY_DEPLOY_COMMAND = {
      value: releaseDeployCommand,
      is_secret: false
    };
  }

  let migrationBuildSecretConfigured = false;
  if (request.migration) {
    const databaseUrl = managedDatabaseUrl(env, request.migration.profile);
    buildVariables.APPFACTORY_DATABASE_URL = {
      value: databaseUrl,
      is_secret: true
    };
    migrationBuildSecretConfigured = true;
  }
  phase("build-environment");
  if (request.d1) await configureBuildEnvironment(env, trigger.trigger_uuid, buildVariables, true);
  else await configureBuildEnvironment(env, trigger.trigger_uuid, buildVariables);

  phase("build-start");
  const { build, reused } = await ensureBuild(
    env,
    script,
    trigger,
    repository.default_branch || "main",
    configCommitSha,
    Boolean(request.d1)
  );

  phase("build-completion");
  const completedBuild = request.migration || databaseRequired || request.r2 || request.d1
    ? await waitForWorkerBuild(env, script.tag, build.build_uuid, Boolean(request.d1))
    : build;

  if (request.d1 && (!buildMatchesCurrentTrigger(completedBuild, trigger, repository.default_branch || "main", configCommitSha) ||
      completedBuild.build_trigger_metadata?.deploy_command !== triggerDeployCommand ||
      completedBuild.build_trigger_metadata?.build_command !== request.buildCommand ||
      completedBuild.build_trigger_metadata?.root_directory !== request.rootDirectory)) {
    throw new D1RecipeError("D1_BUILD_EVIDENCE_MISMATCH", "Successful build does not attest the exact reviewed D1 recipe.");
  }

  phase("release-readback");
  const hyperdrive = databaseRequired
    ? await verifyManagedHyperdriveBinding(
        githubToken,
        env,
        repository,
        request.workerName,
        request.environment
      )
    : preBuildHyperdrive;

  if (databaseRequired && !hyperdrive.configured) {
    const readiness = {
      ...deploymentOnlyReadiness(),
      state: "degraded" as const
    };
    throw new BrownfieldWorkerProvisioningError(
      "HYPERDRIVE_BINDING_NOT_READY",
      `Worker ${request.workerName} declares Hyperdrive binding ${hyperdrive.binding || "HYPERDRIVE"}, but the release deploy did not produce the expected binding identity.`,
      [],
      {
        release: {
          state: readiness.state,
          databaseRequired,
          hyperdrive,
          hyperdriveReconciled: false,
          readiness
        }
      }
    );
  }

  const readiness = databaseRequired
    ? await probeWorkerReadiness(workerUrl, true)
    : deploymentOnlyReadiness();

  if (databaseRequired && readiness.state !== "ready") {
    throw new BrownfieldWorkerProvisioningError(
      "WORKER_DATABASE_NOT_READY",
      `Worker ${request.workerName} deployed but did not reach database-ready health. state=${readiness.state}; health=${readiness.healthStatus || "unknown"}; database_configured=${String(readiness.databaseConfigured)}; probe_http=${readiness.httpStatus ?? "unknown"}; probe_error=${readiness.probeError || "none"}.`,
      [],
      {
        release: {
          state: readiness.state,
          databaseRequired,
          hyperdrive,
          hyperdriveReconciled: false,
          readiness
        }
      }
    );
  }

  return {
    repository: repository.full_name,
    worker: {
      name: request.workerName,
      runtime: request.runtime,
      tag: script.tag,
      created,
      url: workerUrl
    },
    pages: {
      project: pages.project,
      url: pages.url,
      apiBaseUrlConfigured: pages.configured
    },
    builds: {
      repositoryConnectionUuid: connection.repo_connection_uuid,
      triggerUuid: trigger.trigger_uuid,
      triggerCreated,
      buildUuid: completedBuild.build_uuid,
      buildOutcome: completedBuild.build_outcome || null,
      reused
    },
    secrets: {
      upserted: upserted.sort(),
      generated: generated.sort(),
      preserved: preserved.sort()
    },
    migration: {
      enabled: Boolean(request.migration),
      recipe: request.migration?.recipe || null,
      profile: request.migration?.profile || null,
      databaseUrlEnv: request.migration?.databaseUrlEnv || null,
      buildSecretConfigured: migrationBuildSecretConfigured,
      buildCompleted: request.migration ? completedBuild.build_outcome === "success" : false
    },
    r2: {
      enabled: Boolean(request.r2),
      recipe: request.r2?.recipe || null,
      bucketName: request.r2 ? r2BucketName(repository.full_name) : null,
      buildCompleted: request.r2 ? completedBuild.build_outcome === "success" : false
    },
    d1: {
      enabled: Boolean(request.d1),
      recipe: request.d1?.recipe || null,
      databaseName: d1Name,
      buildCompleted: request.d1 ? completedBuild.build_outcome === "success" : false
    },
    release: {
      state: readiness.state,
      databaseRequired,
      hyperdrive,
      hyperdriveReconciled: false,
      readiness
    }
  };
}
