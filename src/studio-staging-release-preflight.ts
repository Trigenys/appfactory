import type { Env, GitHubRepository } from "./types";
import { getRepositoryHeadSha, sha256Hex } from "./idempotency";
import { repositoryByFullName, readGitHubFile, qualifyStudioStagingHyperdriveBeforeRelease } from "./hyperdrive";
import { qualifyOwnedStudioStagingR2BeforeRelease, STUDIO_R2_MARKER_PATH } from "./r2-provisioning";
import { qualifyStudioStagingRelease } from "./typescript-staging-recipe";

const REPOSITORY = "Trigenys/trigenys-studio";
const WORKER = "trigenys-studio-staging-api";
const CONFIG_PATH = "services/api/wrangler.staging.jsonc";

export class StudioStagingReleasePreflightError extends Error {
  constructor(readonly code: string) { super(code); this.name = "StudioStagingReleasePreflightError"; }
}
type File = { encoding: string; content: string; sha: string };
export interface StudioStagingPreflightDependencies {
  repository(): Promise<Pick<GitHubRepository, "full_name" | "default_branch">>;
  head(): Promise<string>;
  read(path: string, revision: string): Promise<File | null>;
  hyperdrive(revision: string): Promise<string>;
  r2(marker: unknown): Promise<string>;
}

function decode(file: File | null, max: number): string {
  if (!file || file.encoding !== "base64" || typeof file.content !== "string" ||
      file.content.length > max || !/^[a-f0-9]{40}$/.test(file.sha))
    throw new StudioStagingReleasePreflightError("STUDIO_STAGING_FILE_UNQUALIFIED");
  try {
    return new TextDecoder("utf-8", {fatal:true}).decode(Uint8Array.from(atob(file.content.replace(/\s/g,"")), c => c.charCodeAt(0)));
  } catch { throw new StudioStagingReleasePreflightError("STUDIO_STAGING_FILE_UNQUALIFIED"); }
}

/** Internal read-only gate. Dependencies belong to AppFactory, never to an HTTP caller.
 * A result qualifies inputs only: it is not permission to deploy, nor evidence of a deployed Worker.
 */
export async function qualifyStudioStagingReleaseInputs(revision: string, deps: StudioStagingPreflightDependencies) {
  if (!/^[a-f0-9]{40}$/.test(revision))
    throw new StudioStagingReleasePreflightError("STUDIO_STAGING_REVISION_INVALID");
  const repository = await deps.repository();
  if (repository.full_name !== REPOSITORY || repository.default_branch !== "main")
    throw new StudioStagingReleasePreflightError("STUDIO_STAGING_REPOSITORY_INVALID");
  const requireCurrent = async () => {
    if (await deps.head() !== revision)
      throw new StudioStagingReleasePreflightError("STUDIO_STAGING_REVISION_STALE");
  };
  await requireCurrent();
  const configFile = await deps.read(CONFIG_PATH, revision);
  const raw = decode(configFile, 65536);
  const markerFile = await deps.read(STUDIO_R2_MARKER_PATH, revision);
  let marker: unknown;
  try { marker = JSON.parse(decode(markerFile, 8192)); }
  catch { throw new StudioStagingReleasePreflightError("STUDIO_STAGING_R2_MARKER_INVALID"); }
  const hyperdriveId = await deps.hyperdrive(revision);
  const mediaBucket = await deps.r2(marker);
  const identity = {repository: REPOSITORY, worker: WORKER, hyperdriveId, mediaBucket};
  const qualified = qualifyStudioStagingRelease(raw, identity);
  const configSha256 = await sha256Hex(qualified.config);
  await requireCurrent();
  return {
    status: "QUALIFIED_INPUTS_ONLY" as const, repository: REPOSITORY, environment: "staging" as const,
    worker: WORKER, revision, configBlobSha: configFile!.sha, configSha256,
    sourceConfigSha256: await sha256Hex(raw),
    config: qualified.config, deployCommand: qualified.deployCommand,
    // Internal source bytes and independently verified identity; public readiness projects only digests.
    rawConfig: raw, identity
  };
}

/** What the calling adapter already verified for this same revision, so that it
 * is not requested twice. Only internal adapters fill it, never an HTTP caller. */
export interface KnownStudioSource {
  repository?: GitHubRepository;
  /** The caller itself compares main before this preflight and right before the creation. */
  mainPinned?: true;
  /** CONFIG_PATH as read at `revision`. */
  config?: {sha: string; bytes: Uint8Array};
}

/** Production adapter: all resource checks are read-only and use fixed identities.
 * Not exported as a public route; no credentials or deployment authorization returned.
 */
export async function prepareStudioStagingReleaseInputs(token: string, env: Env, revision: string, known: KnownStudioSource = {}) {
  const repository = known.repository ?? await repositoryByFullName(token, REPOSITORY);
  const config = known.config;
  return qualifyStudioStagingReleaseInputs(revision, {
    repository: async () => repository,
    head: async () => known.mainPinned ? revision : getRepositoryHeadSha(token, repository),
    read: async (path, sha) => config && path === CONFIG_PATH && sha === revision
      ? {encoding: "base64", content: btoa(Array.from(config.bytes, b => String.fromCharCode(b)).join("")), sha: config.sha}
      : readGitHubFile(token, repository, path, sha),
    hyperdrive: sha => qualifyStudioStagingHyperdriveBeforeRelease(token, env, repository, sha),
    r2: marker => qualifyOwnedStudioStagingR2BeforeRelease(env, marker, {fetch: (input, init) => fetch(input, init)})
  });
}
