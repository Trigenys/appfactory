import { AccessBrokerError, prepareInterserviceAccess } from "./access-preparation-broker";
import { AccessCoordinationError } from "./access-preparation-coordinator";
import { AccessLifecycleError } from "./access-service-token";
import { AccessPairError } from "./access-secret-pair";
import { AccessProviderError } from "./access-token-provider";
import { AuthenticationError, authenticateInterserviceAccess, authenticateInterserviceSecret, authenticateDatabaseLease, authenticateNeonProvisioning, authenticateInfrastructureMutation, authenticateMutation, type GitHubOidcClaims } from "./auth";
import { authenticateD1Documents, authenticateStudioStagingR2, validateStudioStagingR2Intent, STUDIO_R2_INTENT_PATH } from "./auth";
import { handleD1DocumentRequest, D1BrokerError } from "./d1-document-broker";
import { authenticateStudioStagingMigration, validateStudioStagingMigrationIntent, STUDIO_STAGING_MIGRATION_INTENT_PATH } from "./auth";
import { issueDatabaseLease, DatabaseLeaseError } from "./database-lease";
import { authenticateStudioBuildQualification,authenticateStudioFirstVersionUpload } from "./auth";
import { executeApprovedStudioFirstVersion } from "./studio-first-version-operator";
import { StudioFirstVersionRefusal } from "./studio-first-version-refusal";
import { qualifyStudioStagingBuildFromGitHub } from "./studio-staging-build-reader";
import { StudioQualificationPhaseError, prepareStudioStagingReadiness, prepareStudioStagingReleaseEvidence } from "./studio-staging-readiness";
import { hasEmptyRequestBody } from "./empty-request-body";
import { probeStudioRuntime,StudioRuntimeProbeError } from "./studio-runtime-probe";
import { provisionApprovedNeon, NeonProvisioningError } from "./neon-provisioning";
import { listSecretNames, putSecret, deleteSecret } from "./brownfield-worker";
import { authenticateLabSecrets } from "./auth";
import { provisionLabSecrets, LabSecretsError } from "./lab-secrets";
import { authenticateHostSecretsOperator } from "./auth";
import { handleHostSecrets, isHostSecretsPath } from "./host-secrets";
import { HOST_SECRETS_CATALOG } from "./host-secrets-catalog";
import {provisionInterserviceSecret,InterserviceSecretError} from "./interservice-secret";
import { ensurePagesProject, pagesProjectUrl, triggerPagesDeployment } from "./cloudflare";
import { findReusablePagesDeployment } from "./deployment-idempotency";
import {
  exportWithOpenPage,
  generateWithOpenPage,
  openPageConfigured
} from "./engines/openpage";
import { createRepositoryFromTemplate, getInstallationToken, provisionOrganizationProfileRepository, replaceManifest } from "./github";
import {
  getRepositoryHeadSha,
  projectContentHash,
  projectRequestHash,
  readProjectState,
  saveProjectState
} from "./idempotency";
import { buildLandingManifest } from "./manifest";
import { handleLandingProposal } from "./engines/landing-proposal";
import { authenticateOpenPageCloudflare } from "./auth";
import { provisionNeutralRepository } from "./repository-provisioning";
import { provisionDesktopRepository } from "./desktop-provisioning";
import { provisionWebAppRepository } from "./webapp-provisioning";
import { provisionMobileRepository } from "./mobile-provisioning";
import { provisionServiceRepository } from "./service-provisioning";
import { provisionServiceCloudflare, ServiceCloudflareProvisioningError } from "./service-cloudflare";
import { commitOpenPageSite, createOpenPageRepository } from "./openpage-repository";
import type { Env, GitHubRepository } from "./types";
import { validateCreateProject } from "./validation";
import { buildOrganizationProfileReadme } from "./profile";
import {
  BrownfieldWorkerProvisioningError,
  provisionBrownfieldWorker,
  type BrownfieldWorkerRequest
} from "./brownfield-worker";
import {
  BrownfieldPagesProvisioningError,
  provisionBrownfieldPages,
  type BrownfieldPagesRequest
} from "./brownfield-pages";
import {
  PagesD1ProvisioningError,
  provisionPagesD1,
  type PagesD1Request
} from "./pages-d1";
import {
  HyperdriveProvisioningError,
  provisionHyperdrive,
  prepareStudioStagingHyperdrive,
  validateStudioHyperdrivePreparation,
  repositoryByFullName,
  readGitHubFile,
  writeMarker,
  type HyperdriveProvisioningRequest
} from "./hyperdrive";
import {
  R2ProvisioningError,
  provisionR2,
  prepareStudioStagingR2,
  STUDIO_R2_MARKER_PATH,
  type R2ProvisioningRequest
} from "./r2-provisioning";

type ValidatedProjectInput = ReturnType<typeof validateCreateProject>;
type ProjectInputResult =
  | { input: ValidatedProjectInput }
  | { response: Response };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

function runtimeConfig(env: Env) {
  return {
    github: {
      appId: Boolean(env.GITHUB_APP_ID),
      installationId: Boolean(env.GITHUB_INSTALLATION_ID),
      privateKey: Boolean(env.GITHUB_PRIVATE_KEY || env.GITHUB_PRIVATE_KEY_PKCS8)
    },
    cloudflare: {
      accountId: Boolean(env.CLOUDFLARE_ACCOUNT_ID),
      apiToken: Boolean(env.CLOUDFLARE_API_TOKEN),
      buildsApiToken: Boolean(env.CLOUDFLARE_API_TOKEN),
      resourceApiToken: Boolean(env.CLOUDFLARE_PAGES_D1_TOKEN),
      resourceApiTokenFallback: !env.CLOUDFLARE_PAGES_D1_TOKEN && Boolean(env.CLOUDFLARE_API_TOKEN),
      hyperdriveDatabaseProfiles: Boolean(env.HYPERDRIVE_DATABASE_PROFILES)
    },
    engines: {
      native: { configured: true },
      openpage: {
        configured: openPageConfigured(env),
        generatorUrl: Boolean(env.OPENPAGE_GENERATOR_URL),
        exportUrl: Boolean(env.OPENPAGE_EXPORT_URL),
        apiToken: Boolean(env.OPENPAGE_API_TOKEN)
      }
    }
  };
}

function assertRuntimeConfig(env: Env): void {
  const config = runtimeConfig(env);
  const missing: string[] = [];

  if (!config.github.appId) missing.push("GITHUB_APP_ID");
  if (!config.github.installationId) missing.push("GITHUB_INSTALLATION_ID");
  if (!config.github.privateKey) missing.push("GITHUB_PRIVATE_KEY");
  if (!config.cloudflare.accountId) missing.push("CLOUDFLARE_ACCOUNT_ID");
  if (!config.cloudflare.apiToken) missing.push("CLOUDFLARE_API_TOKEN");

  if (missing.length > 0) {
    throw new Error(`Missing Worker runtime configuration: ${missing.join(", ")}.`);
  }
}

function runtimeReady(env: Env): boolean {
  const config = runtimeConfig(env);
  return (
    config.github.appId &&
    config.github.installationId &&
    config.github.privateKey &&
    config.cloudflare.accountId &&
    config.cloudflare.apiToken
  );
}

async function readProjectInput(request: Request): Promise<ProjectInputResult> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return {
      response: json({ error: "INVALID_JSON", message: "Request body must contain valid JSON." }, 400)
    };
  }

  try {
    return { input: validateCreateProject(payload) };
  } catch (error) {
    return {
      response: json(
        {
          error: "INVALID_PROJECT",
          message: error instanceof Error ? error.message : "Invalid project request."
        },
        400
      )
    };
  }
}

async function provisionDeployment(
  env: Env,
  repository: GitHubRepository,
  commitSha: string
) {
  const pagesProject = await ensurePagesProject(env, repository);
  const productionBranch = repository.default_branch || pagesProject.production_branch || "main";
  const existing = await findReusablePagesDeployment(env, pagesProject, commitSha, true);
  const deployment = existing || await triggerPagesDeployment(env, pagesProject, productionBranch);

  return {
    provider: "cloudflare-pages" as const,
    project: pagesProject.name,
    siteUrl: pagesProjectUrl(pagesProject),
    productionBranch,
    deploymentId: deployment.id,
    deploymentUrl: deployment.url || null,
    stage: deployment.latest_stage?.name || "queued",
    state: deployment.latest_stage?.status || "active",
    skipped: Boolean(deployment.is_skipped),
    reused: Boolean(existing)
  };
}

async function createNativeProject(
  env: Env,
  token: string,
  input: ValidatedProjectInput
): Promise<Response> {
  const normalizedInput = { ...input, engine: "native" as const };
  const repository = await createRepositoryFromTemplate(token, env, normalizedInput);
  const requestHash = await projectRequestHash(normalizedInput);
  const previousState = await readProjectState(token, repository);

  if (previousState?.engine === "native" && previousState.requestHash === requestHash) {
    const siteCommitSha = await getRepositoryHeadSha(token, repository);
    const deployment = await provisionDeployment(env, repository, siteCommitSha);
    return json(
      {
        status: "PROVISIONED",
        generationEngine: "native",
        repository: repository.full_name,
        repositoryUrl: repository.html_url,
        defaultBranch: repository.default_branch,
        siteCommitSha,
        manifestVersion: 2,
        idempotency: {
          key: requestHash,
          replay: true,
          contentChanged: false
        },
        deployment
      },
      200
    );
  }

  const manifest = buildLandingManifest(normalizedInput);
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const contentHash = await projectContentHash([manifestText]);

  let manifestCommitSha: string;
  let contentChanged = true;
  if (previousState?.engine === "native" && previousState.contentHash === contentHash) {
    manifestCommitSha = await getRepositoryHeadSha(token, repository);
    contentChanged = false;
  } else {
    manifestCommitSha = await replaceManifest(token, env, repository, manifest);
  }

  const checkpoint = await saveProjectState(token, env, repository, {
    schemaVersion: 1,
    engine: "native",
    requestHash,
    contentHash,
    complete: true
  });
  const siteCommitSha = checkpoint.commitSha;
  const deployment = await provisionDeployment(env, repository, siteCommitSha);

  return json(
    {
      status: "PROVISIONED",
      generationEngine: "native",
      repository: repository.full_name,
      repositoryUrl: repository.html_url,
      defaultBranch: repository.default_branch,
      manifestCommitSha,
      siteCommitSha,
      manifestVersion: 2,
      idempotency: {
        key: requestHash,
        replay: false,
        contentChanged,
        checkpointChanged: checkpoint.changed
      },
      deployment
    },
    201
  );
}

async function createOpenPageProject(
  env: Env,
  token: string,
  input: ValidatedProjectInput
): Promise<Response> {
  if (!openPageConfigured(env)) {
    throw new Error(
      "OpenPage is not fully configured. Set OPENPAGE_GENERATOR_URL, OPENPAGE_EXPORT_URL and the OPENPAGE_API_TOKEN Worker secret."
    );
  }

  const normalizedInput = { ...input, engine: "openpage" as const };
  const { repository, created } = await createOpenPageRepository(token, env, normalizedInput);
  const requestHash = await projectRequestHash(normalizedInput);
  const previousState = await readProjectState(token, repository);

  if (previousState?.engine === "openpage" && previousState.requestHash === requestHash) {
    const siteCommitSha = await getRepositoryHeadSha(token, repository);
    const deployment = await provisionDeployment(env, repository, siteCommitSha);
    return json(
      {
        status: "PROVISIONED",
        generationEngine: "openpage",
        engineRepository: "Trigenys/appfactory-openpage-engine",
        repository: repository.full_name,
        repositoryUrl: repository.html_url,
        defaultBranch: repository.default_branch,
        siteCommitSha,
        openPageConfigVersion: 1,
        idempotency: {
          key: requestHash,
          replay: true,
          contentChanged: false
        },
        deployment
      },
      200
    );
  }

  const generation = await generateWithOpenPage(env, normalizedInput);
  const html = await exportWithOpenPage(env, normalizedInput, generation.config);
  const configText = `${JSON.stringify(generation.config, null, 2)}\n`;
  const contentHash = await projectContentHash([configText, html]);

  let siteContentCommitSha: string;
  let contentChanged = true;
  if (previousState?.engine === "openpage" && previousState.contentHash === contentHash) {
    siteContentCommitSha = await getRepositoryHeadSha(token, repository);
    contentChanged = false;
  } else {
    siteContentCommitSha = await commitOpenPageSite(
      token,
      env,
      repository,
      created,
      normalizedInput,
      generation.config,
      html
    );
  }

  const checkpoint = await saveProjectState(token, env, repository, {
    schemaVersion: 1,
    engine: "openpage",
    requestHash,
    contentHash,
    complete: true
  });
  const siteCommitSha = checkpoint.commitSha;
  const deployment = await provisionDeployment(env, repository, siteCommitSha);

  return json(
    {
      status: "PROVISIONED",
      generationEngine: "openpage",
      engineRepository: "Trigenys/appfactory-openpage-engine",
      repository: repository.full_name,
      repositoryUrl: repository.html_url,
      defaultBranch: repository.default_branch,
      siteContentCommitSha,
      siteCommitSha,
      openPageConfigVersion: 1,
      quality: generation.quality,
      idempotency: {
        key: requestHash,
        replay: false,
        contentChanged,
        checkpointChanged: checkpoint.changed
      },
      deployment
    },
    201
  );
}

async function createProject(request: Request, env: Env): Promise<Response> {
  const parsed = await readProjectInput(request);
  if ("response" in parsed) return parsed.response;
  const { input } = parsed;

  try {
    const token = await getInstallationToken(env);

    if (input.projectType === "repository") {
      const provisioned = await provisionNeutralRepository(token, env, input);
      return json({
        status: "PROVISIONED",
        projectType: "repository",
        repository: provisioned.repository.full_name,
        repositoryUrl: provisioned.repository.html_url,
        defaultBranch: provisioned.repository.default_branch,
        commitSha: provisioned.commitSha,
        blueprintVersion: 1,
        idempotency: { repositoryReplay: provisioned.replay },
        nextSteps: {
          projectAutomation: "Project Automation is preconfigured through GitHub Actions OIDC.",
          productBootstrap: "Select and qualify the product stack before adding build or deployment workflows."
        }
      }, provisioned.replay ? 200 : 201);
    }

    if (input.projectType === "profile") {
      const provisioned = await provisionOrganizationProfileRepository(
        token,
        env,
        input,
        buildOrganizationProfileReadme()
      );
      return json(
        {
          status: "PROVISIONED",
          projectType: "profile",
          repository: provisioned.repository.full_name,
          repositoryUrl: provisioned.repository.html_url,
          defaultBranch: provisioned.repository.default_branch,
          commitSha: provisioned.commitSha,
          idempotency: {
            repositoryReplay: provisioned.replay
          }
        },
        provisioned.replay ? 200 : 201
      );
    }

    if (input.projectType === "webapp") {
      if (input.preset !== "react-vite") {
        throw new Error("Webapp preset is required after validation.");
      }
      const provisioned = await provisionWebAppRepository(token, env, {
        ...input,
        projectType: "webapp",
        preset: input.preset
      });
      return json(
        {
          status: "PROVISIONED",
          projectType: "webapp",
          preset: input.preset,
          repository: provisioned.repository.full_name,
          repositoryUrl: provisioned.repository.html_url,
          defaultBranch: provisioned.repository.default_branch,
          commitSha: provisioned.commitSha,
          idempotency: {
            repositoryReplay: provisioned.replay
          },
          quality: {
            frontend: "React + TypeScript + Vite",
            node: "24",
            projectAutomation: "AppFactory OIDC broker"
          },
          nextSteps: {
            projectAutomation: "Project Automation is preconfigured through GitHub Actions OIDC and the AppFactory broker; no repository PROJECT_TOKEN is required.",
            productBootstrap: "Add domain features and choose runtime/deployment infrastructure according to the product workload."
          }
        },
        provisioned.replay ? 200 : 201
      );
    }

    if (input.projectType === "desktop") {
      if (input.platform !== "windows" || input.preset !== "tauri-react") {
        throw new Error("Desktop platform and preset are required after validation.");
      }
      const provisioned = await provisionDesktopRepository(token, env, {
        ...input,
        projectType: "desktop",
        platform: input.platform,
        preset: input.preset
      });
      return json(
        {
          status: "PROVISIONED",
          projectType: "desktop",
          platform: input.platform,
          preset: input.preset,
          repository: provisioned.repository.full_name,
          repositoryUrl: provisioned.repository.html_url,
          defaultBranch: provisioned.repository.default_branch,
          commitSha: provisioned.commitSha,
          idempotency: {
            repositoryReplay: provisioned.replay
          },
          quality: {
            shell: "Tauri 2",
            frontend: "React + TypeScript + Vite",
            nativeBoundary: "Rust",
            filesystemPolicy: "privileged access stays behind narrow Rust commands"
          },
          nextSteps: {
            projectAutomation: "Project Automation is preconfigured through GitHub Actions OIDC and the AppFactory broker; no repository PROJECT_TOKEN is required.",
            productBootstrap: "Implement product-specific scanner, registry and health-engine features behind the generated native boundary."
          }
        },
        provisioned.replay ? 200 : 201
      );
    }

    if (input.projectType === "mobile") {
      if (input.platform !== "android" || input.preset !== "android-compose") {
        throw new Error("Mobile platform and preset are required after validation.");
      }
      const provisioned = await provisionMobileRepository(token, env, {
        ...input,
        projectType: "mobile",
        platform: input.platform,
        preset: input.preset
      });
      return json(
        {
          status: "PROVISIONED",
          projectType: "mobile",
          platform: input.platform,
          preset: input.preset,
          repository: provisioned.repository.full_name,
          repositoryUrl: provisioned.repository.html_url,
          defaultBranch: provisioned.repository.default_branch,
          commitSha: provisioned.commitSha,
          idempotency: {
            repositoryReplay: provisioned.replay,
            blueprintUpgrade: provisioned.upgraded
              ? {
                  from: provisioned.previousBlueprintVersion,
                  to: provisioned.blueprintVersion
                }
              : null
          },
          quality: {
            architectureReference: "android/nowinandroid",
            visualRegression: "Roborazzi",
            composePreviews: true
          },
          nextSteps: {
            projectAutomation: "Project Automation is preconfigured through GitHub Actions OIDC and the AppFactory broker; no repository PROJECT_TOKEN is required.",
            productBootstrap: "Add product-specific features behind the generated design-system and feature boundaries."
          }
        },
        provisioned.replay ? 200 : 201
      );
    }

    if (input.projectType === "service") {
      if (input.preset !== "entitlements" && input.preset !== "typescript-api") {
        throw new Error("Service preset is required after validation.");
      }
      const provisioned = await provisionServiceRepository(token, env, {
        ...input,
        projectType: "service",
        preset: input.preset
      });

      if (input.preset === "typescript-api") {
        return json(
          {
            status: "PROVISIONED",
            projectType: "service",
            preset: input.preset,
            repository: provisioned.repository.full_name,
            repositoryUrl: provisioned.repository.html_url,
            defaultBranch: provisioned.repository.default_branch,
            commitSha: provisioned.commitSha,
            idempotency: {
              repositoryReplay: provisioned.replay,
              blueprintUpgrade: provisioned.upgraded
                ? {
                    from: provisioned.previousBlueprintVersion,
                    to: provisioned.blueprintVersion
                  }
                : null
            },
            infrastructure: {
              provider: null,
              managedByAppFactory: false
            },
            quality: {
              runtime: "Node.js 24",
              language: "TypeScript",
              projectAutomation: "AppFactory OIDC broker",
              hosting: "consumer-selected"
            },
            nextSteps: {
              projectAutomation: "Project Automation is preconfigured through GitHub Actions OIDC and the AppFactory broker; no repository PROJECT_TOKEN is required.",
              infrastructure: "Choose deployment, persistence and secret storage according to the service workload; the generic preset intentionally makes no cloud or database assumption."
            }
          },
          provisioned.replay ? 200 : 201
        );
      }

      const infrastructure = await provisionServiceCloudflare(token, env, provisioned.repository);
      return json(
        {
          status: "PROVISIONED",
          projectType: "service",
          preset: input.preset,
          repository: provisioned.repository.full_name,
          repositoryUrl: provisioned.repository.html_url,
          defaultBranch: provisioned.repository.default_branch,
          commitSha: infrastructure.configCommitSha,
          idempotency: {
            repositoryReplay: provisioned.replay,
            infrastructureReplay: infrastructure.replay,
            blueprintUpgrade: provisioned.upgraded
              ? {
                  from: provisioned.previousBlueprintVersion,
                  to: provisioned.blueprintVersion
                }
              : null
          },
          infrastructure: {
            provider: "cloudflare-workers",
            database: infrastructure.database,
            worker: infrastructure.worker,
            builds: infrastructure.builds
          },
          nextSteps: {
            projectAutomation: "Project Automation is preconfigured through GitHub Actions OIDC and the AppFactory broker; no repository PROJECT_TOKEN is required.",
            runtimeSecrets: [
              "ADMIN_API_KEY",
              "SERVICE_API_KEY",
              "LICENSE_PRIVATE_KEY_PKCS8_B64",
              "LICENSE_PUBLIC_KEY_SPKI_B64"
            ]
          }
        },
        provisioned.replay && infrastructure.replay ? 200 : 201
      );
    }

    assertRuntimeConfig(env);
    return input.engine === "openpage"
      ? await createOpenPageProject(env, token, input)
      : await createNativeProject(env, token, input);
  } catch (error) {
    console.error("Project creation failed", error);
    if (error instanceof ServiceCloudflareProvisioningError) {
      return json(
        {
          error: error.code,
          message: error.message,
          requiredPermissions: error.requiredPermissions
        },
        error.code === "CLOUDFLARE_TOKEN_PERMISSION_REQUIRED" ? 502 : 500
      );
    }
    const message =
      env.ENVIRONMENT === "production"
        ? "Project creation failed. Check AppFactory logs for details."
        : error instanceof Error
          ? error.message
          : "Project creation failed.";

    return json({ error: "PROJECT_CREATION_FAILED", message }, 500);
  }
}

async function provisionExistingPages(
  request: Request,
  env: Env,
  claims: GitHubOidcClaims
): Promise<Response> {
  if (!claims.repository) {
    return json(
      {
        error: "OIDC_REPOSITORY_REQUIRED",
        message: "GitHub OIDC token does not identify a repository."
      },
      403
    );
  }

  let payload: BrownfieldPagesRequest;
  try {
    payload = await request.json() as BrownfieldPagesRequest;
  } catch {
    return json(
      {
        error: "INVALID_JSON",
        message: "Request body must contain valid JSON."
      },
      400
    );
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    typeof payload.repository !== "string" ||
    typeof payload.buildCommand !== "string"
  ) {
    return json(
      {
        error: "INVALID_INFRASTRUCTURE_REQUEST",
        message: "Pages request must include repository and buildCommand."
      },
      400
    );
  }

  try {
    const token = await getInstallationToken(env);
    const result = await provisionBrownfieldPages(
      token,
      env,
      claims.repository,
      payload
    );
    return json(
      {
        status: "PROVISIONED",
        infrastructure: result
      },
      200
    );
  } catch (error) {
    console.error(
      "Brownfield Pages provisioning failed",
      error instanceof Error ? error.message : "unknown error"
    );

    if (error instanceof BrownfieldPagesProvisioningError) {
      const conflictCodes = new Set([
        "REPOSITORY_MISMATCH",
        "PAGES_PROJECT_NAME_FORBIDDEN",
        "INFRASTRUCTURE_MARKER_MISMATCH",
        "CLOUDFLARE_PAGES_CONFLICT"
      ]);

      return json(
        {
          error: error.code,
          message: error.message,
          requiredPermissions: error.requiredPermissions
        },
        error.code === "CLOUDFLARE_TOKEN_PERMISSION_REQUIRED"
          ? 502
          : conflictCodes.has(error.code)
            ? 409
            : 400
      );
    }

    return json(
      {
        error: "PAGES_PROVISIONING_FAILED",
        message:
          env.ENVIRONMENT === "production"
            ? "Pages provisioning failed. Check AppFactory logs for details."
            : error instanceof Error
              ? error.message
              : "Pages provisioning failed."
      },
      500
    );
  }
}

async function provisionExistingPagesD1(
  request: Request,
  env: Env,
  claims: GitHubOidcClaims
): Promise<Response> {
  if (!claims.repository) {
    return json(
      {
        error: "OIDC_REPOSITORY_REQUIRED",
        message: "GitHub OIDC token does not identify a repository."
      },
      403
    );
  }

  let payload: PagesD1Request;
  try {
    payload = await request.json() as PagesD1Request;
  } catch {
    return json(
      {
        error: "INVALID_JSON",
        message: "Request body must contain valid JSON."
      },
      400
    );
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    typeof payload.repository !== "string" ||
    typeof payload.recipe !== "string"
  ) {
    return json(
      {
        error: "INVALID_INFRASTRUCTURE_REQUEST",
        message: "Pages D1 request must include repository and recipe."
      },
      400
    );
  }

  try {
    const result = await provisionPagesD1(
      env,
      claims.repository,
      payload
    );
    return json(
      {
        status: "PROVISIONED",
        infrastructure: result
      },
      200
    );
  } catch (error) {
    console.error(
      "Pages D1 provisioning failed",
      error instanceof Error ? error.message : "unknown error"
    );

    if (error instanceof PagesD1ProvisioningError) {
      const conflictCodes = new Set([
        "REPOSITORY_MISMATCH",
        "UNSUPPORTED_PAGES_D1_RECIPE"
      ]);

      return json(
        {
          error: error.code,
          message: error.message,
          requiredPermissions: error.requiredPermissions
        },
        (error.code === "CLOUDFLARE_TOKEN_PERMISSION_REQUIRED" ||
          error.code === "CLOUDFLARE_ACCESS_DENIED")
          ? 502
          : conflictCodes.has(error.code)
            ? 409
            : 400
      );
    }

    return json(
      {
        error: "PAGES_D1_PROVISIONING_FAILED",
        message:
          env.ENVIRONMENT === "production"
            ? "Pages D1 provisioning failed. Check AppFactory logs for details."
            : error instanceof Error
              ? error.message
              : "Pages D1 provisioning failed."
      },
      500
    );
  }
}

async function provisionExistingR2(
  request: Request,
  env: Env,
  claims: GitHubOidcClaims
): Promise<Response> {
  if (!claims.repository) {
    return json(
      {
        error: "OIDC_REPOSITORY_REQUIRED",
        message: "GitHub OIDC token does not identify a repository."
      },
      403
    );
  }

  let payload: R2ProvisioningRequest;
  try {
    payload = await request.json() as R2ProvisioningRequest;
  } catch {
    return json(
      {
        error: "INVALID_JSON",
        message: "Request body must contain valid JSON."
      },
      400
    );
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    typeof payload.repository !== "string" ||
    typeof payload.recipe !== "string"
  ) {
    return json(
      {
        error: "INVALID_INFRASTRUCTURE_REQUEST",
        message: "R2 request must include repository and recipe."
      },
      400
    );
  }

  try {
    const result = await provisionR2(env, claims.repository, payload);
    return json(
      {
        status: "PROVISIONED",
        infrastructure: result
      },
      200
    );
  } catch (error) {
    if (error instanceof R2ProvisioningError) {
      const conflictCodes = new Set([
        "REPOSITORY_MISMATCH",
        "UNSUPPORTED_R2_RECIPE",
        "R2_BUCKET_MISMATCH",
        "R2_BUCKET_NAME_INVALID",
        "R2_PUBLIC_ACCESS_NOT_DISABLED"
      ]);
      return json(
        {
          error: error.code,
          message: error.message,
          requiredPermissions: error.requiredPermissions
        },
        error.code === "CLOUDFLARE_R2_ACCESS_DENIED"
          ? 502
          : conflictCodes.has(error.code)
            ? 409
            : 400
      );
    }

    return json(
      {
        error: "R2_PROVISIONING_FAILED",
        message:
          env.ENVIRONMENT === "production"
            ? "R2 provisioning failed. Check AppFactory logs for details."
            : error instanceof Error
              ? error.message
              : "R2 provisioning failed."
      },
      500
    );
  }
}

async function provisionExistingHyperdrive(
  request: Request,
  env: Env,
  claims: GitHubOidcClaims
): Promise<Response> {
  if (!claims.repository) {
    return json(
      {
        error: "OIDC_REPOSITORY_REQUIRED",
        message: "GitHub OIDC token does not identify a repository."
      },
      403
    );
  }

  let payload: HyperdriveProvisioningRequest;
  try {
    payload = await request.json() as HyperdriveProvisioningRequest;
  } catch {
    return json(
      {
        error: "INVALID_JSON",
        message: "Request body must contain valid JSON."
      },
      400
    );
  }

  if (!payload || typeof payload !== "object" || typeof payload.repository !== "string") {
    return json(
      {
        error: "INVALID_INFRASTRUCTURE_REQUEST",
        message: "Hyperdrive request must identify its repository."
      },
      400
    );
  }

  try {
    const token = await getInstallationToken(env);
    const result = await provisionHyperdrive(
      token,
      env,
      claims.repository,
      payload
    );
    return json(
      {
        status: "PROVISIONED",
        infrastructure: result
      },
      200
    );
  } catch (error) {
    console.error(
      "Hyperdrive provisioning failed",
      error instanceof Error ? error.message : "unknown error"
    );

    if (error instanceof HyperdriveProvisioningError) {
      const conflictCodes = new Set([
        "REPOSITORY_MISMATCH",
        "INFRASTRUCTURE_ENVIRONMENT_FORBIDDEN",
        "WORKER_NAME_FORBIDDEN",
        "DATABASE_PROFILE_FORBIDDEN",
        "HYPERDRIVE_NAME_FORBIDDEN",
        "HYPERDRIVE_BINDING_FORBIDDEN",
        "BROWNFIELD_WORKER_UNCLAIMED",
        "INFRASTRUCTURE_MARKER_MISMATCH",
        "HYPERDRIVE_MARKER_MISMATCH",
        "BROWNFIELD_HYPERDRIVE_UNCLAIMED",
        "HYPERDRIVE_NAME_AMBIGUOUS",
        "HYPERDRIVE_BINDING_CONFLICT"
      ]);

      return json(
        {
          error: error.code,
          message: error.message,
          requiredPermissions: error.requiredPermissions
        },
        error.code === "CLOUDFLARE_TOKEN_PERMISSION_REQUIRED"
          ? 502
          : conflictCodes.has(error.code)
            ? 409
            : 400
      );
    }

    return json(
      {
        error: "HYPERDRIVE_PROVISIONING_FAILED",
        message:
          env.ENVIRONMENT === "production"
            ? "Hyperdrive provisioning failed. Check AppFactory logs for details."
            : error instanceof Error
              ? error.message
              : "Hyperdrive provisioning failed."
      },
      500
    );
  }
}

async function provisionExistingWorker(
  request: Request,
  env: Env,
  claims: GitHubOidcClaims
): Promise<Response> {
  if (!claims.repository) {
    return json(
      {
        error: "OIDC_REPOSITORY_REQUIRED",
        message: "GitHub OIDC token does not identify a repository."
      },
      403
    );
  }

  let payload: BrownfieldWorkerRequest;
  try {
    payload = await request.json() as BrownfieldWorkerRequest;
  } catch {
    return json(
      {
        error: "INVALID_JSON",
        message: "Request body must contain valid JSON."
      },
      400
    );
  }

  if (!payload || typeof payload !== "object" || typeof payload.repository !== "string") {
    return json(
      {
        error: "INVALID_INFRASTRUCTURE_REQUEST",
        message: "Infrastructure request must identify its repository."
      },
      400
    );
  }

  try {
    const token = await getInstallationToken(env);
    const result = await provisionBrownfieldWorker(
      token,
      env,
      claims.repository,
      payload
    );
    return json(
      {
        status: "PROVISIONED",
        infrastructure: result
      },
      200
    );
  } catch (error) {
    console.error(
      "Brownfield Worker provisioning failed",
      payload.d1 !== undefined ? "Managed D1 provisioning failure (provider details withheld)" : error instanceof Error ? error.message : "unknown error"
    );

    if (error instanceof BrownfieldWorkerProvisioningError) {
      const conflictCodes = new Set([
        "REPOSITORY_MISMATCH",
        "INFRASTRUCTURE_ENVIRONMENT_FORBIDDEN",
        "WORKER_NAME_FORBIDDEN",
        "ROOT_DIRECTORY_FORBIDDEN",
        "BUILD_COMMAND_FORBIDDEN",
        "D1_RUNTIME_FORBIDDEN",
        "D1_RECIPE_FORBIDDEN",
        "D1_GATE_INVALID",
        "D1_DATABASE_NAME_INVALID",
        "D1_GATE_REMOVAL_FORBIDDEN",
        "D1_DATABASE_IDENTITY_MISMATCH",
        "D1_DATABASE_LOOKUP_AMBIGUOUS",
        "D1_RECIPE_COMBINATION_FORBIDDEN",
        "D1_HYPERDRIVE_COMBINATION_FORBIDDEN",
        "D1_BLUEPRINT_OWNERSHIP_CONFLICT",
        "D1_BUILD_CONNECTION_MISMATCH",
        "MIGRATION_RECIPE_FORBIDDEN",
        "MIGRATION_PROFILE_FORBIDDEN",
        "MIGRATION_DATABASE_ENV_FORBIDDEN",
        "SECRET_NAME_FORBIDDEN",
        "INFRASTRUCTURE_MARKER_MISMATCH",
        "BROWNFIELD_WORKER_UNCLAIMED"
      ]);
      return json(
        {
          error: error.code,
          message: error.message,
          requiredPermissions: error.requiredPermissions,
          ...(error.evidence ? { evidence: error.evidence } : {})
        },
        (error.code === "CLOUDFLARE_TOKEN_PERMISSION_REQUIRED" ||
          error.code === "D1_BUILD_TOKEN_REQUIRED" ||
          error.code === "D1_BUILD_TOKEN_LOOKUP_FAILED" ||
          error.code === "D1_BUILD_EVIDENCE_MISMATCH" ||
          error.code === "D1_PROVISIONING_FAILED" ||
          error.code === "CLOUDFLARE_WORKERS_BUILD_FAILED" ||
          error.code === "CLOUDFLARE_WORKERS_BUILD_TIMEOUT")
          ? 502
          : (error.code === "HYPERDRIVE_BINDING_NOT_READY" ||
            error.code === "WORKER_DATABASE_NOT_READY")
            ? 503
          : conflictCodes.has(error.code)
            ? 409
            : 400
      );
    }

    return json(
      {
        error: "INFRASTRUCTURE_PROVISIONING_FAILED",
        message:
          payload.d1 !== undefined
            ? "Managed D1 provisioning failed; provider details withheld."
            : env.ENVIRONMENT === "production"
            ? "Infrastructure provisioning failed. Check AppFactory logs for details."
            : error instanceof Error
              ? error.message
              : "Infrastructure provisioning failed."
      },
      500
    );
  }
}

async function generateOpenPage(request: Request, env: Env): Promise<Response> {
  const parsed = await readProjectInput(request);
  if ("response" in parsed) return parsed.response;

  try {
    const result = await generateWithOpenPage(env, {
      ...parsed.input,
      engine: "openpage"
    });

    return json(
      {
        status: "GENERATED",
        engine: result.engine,
        upstream: result.upstream,
        config: result.config,
        quality: result.quality
      },
      200
    );
  } catch (error) {
    console.error("OpenPage generation failed", error);
    const message = error instanceof Error ? error.message : "OpenPage generation failed.";
    return json({ error: "OPENPAGE_GENERATION_FAILED", message }, 502);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    let infrastructureClaims: GitHubOidcClaims | null = null;

    if (request.method === "GET" && url.pathname === "/health") {
      const config = runtimeConfig(env);
      return json({
        status: runtimeReady(env) ? "ok" : "degraded",
        service: "appfactory-api",
        milestone: "M3-openpage-end-to-end",
        manifestVersion: 2,
        idempotencyVersion: 1,
        serviceBlueprintVersion: 3,
        mobileBlueprintVersion: 3,
        desktopBlueprintVersion: 1,
        webappBlueprintVersion: 1,
        runtimeConfig: config
      });
    }

    if (
      request.method === "POST" &&
      (
        url.pathname === "/infrastructure/worker" ||
        url.pathname === "/infrastructure/pages" ||
        url.pathname === "/infrastructure/pages-d1" ||
        url.pathname === "/infrastructure/r2" ||
        url.pathname === "/infrastructure/hyperdrive"
      )
    ) {
      try {
        infrastructureClaims = await authenticateInfrastructureMutation(request, env);
      } catch (error) {
        if (error instanceof AuthenticationError) {
          return json({ error: error.code, message: error.message }, error.status);
        }
        console.error("Infrastructure authentication failed", error);
        return json(
          { error: "AUTHENTICATION_FAILED", message: "Unable to authenticate infrastructure request." },
          401
        );
      }
    }

    if (
      request.method === "POST" &&
      (url.pathname === "/projects" || url.pathname === "/engines/openpage/generate" || url.pathname === "/engines/landing/propose")
    ) {
      try {
        await authenticateMutation(request, env);
      } catch (error) {
        if (error instanceof AuthenticationError) {
          return json({ error: error.code, message: error.message }, error.status);
        }
        console.error("Mutation authentication failed", error);
        return json(
          { error: "AUTHENTICATION_FAILED", message: "Unable to authenticate request." },
          401
        );
      }
    }

    if (
      request.method === "POST" &&
      url.pathname === "/infrastructure/pages" &&
      infrastructureClaims
    ) {
      return provisionExistingPages(request, env, infrastructureClaims);
    }

    if (
      request.method === "POST" &&
      url.pathname === "/infrastructure/pages-d1" &&
      infrastructureClaims
    ) {
      return provisionExistingPagesD1(request, env, infrastructureClaims);
    }

    if (
      request.method === "POST" &&
      url.pathname === "/infrastructure/r2" &&
      infrastructureClaims
    ) {
      return provisionExistingR2(request, env, infrastructureClaims);
    }

    if (
      request.method === "POST" &&
      url.pathname === "/infrastructure/hyperdrive" &&
      infrastructureClaims
    ) {
      return provisionExistingHyperdrive(request, env, infrastructureClaims);
    }

    if (
      request.method === "POST" &&
      url.pathname === "/infrastructure/worker" &&
      infrastructureClaims
    ) {
      return provisionExistingWorker(request, env, infrastructureClaims);
    }

    if (request.method === "POST" &&
        url.pathname === "/infrastructure/interservice-secret") {
      try {
        const claims=await authenticateInterserviceSecret(request,env);
        if(request.headers.get("content-type")?.split(";")[0].trim()!=="application/json")
          return json({error:"JSON_REQUIRED"},415);
        const size=request.headers.get("content-length");
        if(size && (!/^[0-9]+$/.test(size)||Number(size)>1024))
          return json({error:"PAYLOAD_TOO_LARGE"},413);
        const raw=await request.text();
        if(new TextEncoder().encode(raw).byteLength>1024)
          return json({error:"PAYLOAD_TOO_LARGE"},413);
        let body:unknown;
        try{body=JSON.parse(raw);}catch{return json({error:"INVALID_JSON"},400);}
        // Cloudflare forbids same-zone public Worker-to-Worker fetch.
        // The internal Service Binding is mandatory (no public fallback).
        if(!env.ATELIER_NOTIFY_PROBE)
          return json({error:"NOTIFY_PROBE_SERVICE_BINDING_MISSING"},503);
        const notify=env.ATELIER_NOTIFY_PROBE;
        const result=await provisionInterserviceSecret(env,claims,body,{
          listSecretNames,putSecret,
          fetch:(url,init)=>notify.fetch(new Request(url,init))
        });
        return new Response(JSON.stringify(result),{
          status:200,headers:{
            "content-type":"application/json",
            "cache-control":"no-store, private",
            "referrer-policy":"no-referrer",
            "x-content-type-options":"nosniff"
          }
        });
      }catch(error){
        if(error instanceof AuthenticationError ||
           error instanceof InterserviceSecretError)
          return json({error:error.code},error.status);
        // Neither errors nor secrets nor provider payloads may be logged.
        return json({error:"INTERSERVICE_PROVISIONING_FAILED"},503);
      }
    }

    if (request.method === "POST" &&
        url.pathname === "/infrastructure/interservice-access/prepare") {
      try {
        const claims=await authenticateInterserviceAccess(request,env);
        if(env.INTERSERVICE_ACCESS_PREPARATION_ENABLED!=="true")
          return json({error:"ACCESS_PREPARATION_DISABLED"},503);
        if(request.headers.get("content-type")?.split(";")[0].trim()!=="application/json")
          return json({error:"JSON_REQUIRED"},415);
        const size=request.headers.get("content-length");
        if(size && (!/^[0-9]+$/.test(size)||Number(size)>1024))
          return json({error:"PAYLOAD_TOO_LARGE"},413);
        const raw=await request.text();
        if(new TextEncoder().encode(raw).byteLength>1024)
          return json({error:"PAYLOAD_TOO_LARGE"},413);
        let body:unknown;
        try{body=JSON.parse(raw);}catch{return json({error:"INVALID_JSON"},400);}
        const receipt=await prepareInterserviceAccess(env,claims,"refs/heads/main",body);
        return new Response(JSON.stringify(receipt),{
          status:200,headers:{
            "content-type":"application/json",
            "cache-control":"no-store, private",
            "referrer-policy":"no-referrer",
            "x-content-type-options":"nosniff"
          }
        });
      }catch(error){
        if(error instanceof AuthenticationError)
          return json({error:error.code},error.status);
        if(error instanceof AccessBrokerError || error instanceof AccessCoordinationError ||
           error instanceof AccessLifecycleError || error instanceof AccessPairError ||
           error instanceof AccessProviderError){
          const code=error.message;
          return json({error:code},/RECOVERY/.test(code)?409:code==="ACCESS_CONTRACT_FORBIDDEN"?403:503);
        }
        // Neither errors nor secrets nor provider payloads may be logged.
        return json({error:"INTERSERVICE_ACCESS_FAILED"},503);
      }
    }

    if (request.method === "POST" && url.pathname === "/infrastructure/r2/studio-staging/prepare") {
      try {
        const claims = await authenticateStudioStagingR2(request, env);
        let body: unknown;
        try { body = await request.json(); }
        catch { return json({error:"INVALID_JSON"},400); }
        // Preserve the established exact body validation; only this route accepts push.
        validateStudioHyperdrivePreparation({...claims,event_name:"workflow_dispatch"}, body);
        const token = await getInstallationToken(env);
        const repository = await repositoryByFullName(token, "Trigenys/trigenys-studio");
        if (repository.full_name !== "Trigenys/trigenys-studio" || repository.default_branch !== "main")
          return json({error:"R2_STAGING_RECOVERY_REQUIRED"},409);
        if (claims.event_name === "push") {
          // The signed triggering SHA must contain the reviewed declaration, and
          // current main must still authorize it (a reverted intent cannot replay).
          for (const ref of [claims.sha!, "main"]) {
            const file=await readGitHubFile(token,repository,STUDIO_R2_INTENT_PATH,ref);
            let intent:unknown;
            try {
              if(!file || file.encoding!=="base64" || file.content.length>4096)throw Error("intent");
              intent=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.content.replace(/\s/g,"")),c=>c.charCodeAt(0))));
            } catch {
              return json({error:"STUDIO_STAGING_R2_INTENT_INVALID"},403);
            }
            validateStudioStagingR2Intent(intent);
          }
        }
        const result = await prepareStudioStagingR2(env, {
          read: async () => {
            const file = await readGitHubFile(token, repository, STUDIO_R2_MARKER_PATH);
            if (!file) return null;
            try {
              if (file.encoding !== "base64") throw Error("encoding");
              return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.content.replace(/\s/g,"")),c=>c.charCodeAt(0))));
            } catch {
              throw new R2ProvisioningError("R2_STAGING_RECOVERY_REQUIRED","Invalid staging ownership marker.");
            }
          },
          claim: marker => writeMarker(token, repository, marker, STUDIO_R2_MARKER_PATH)
        }, {fetch:(url,init)=>fetch(url,init)});
        return new Response(JSON.stringify({status:"PREPARED",infrastructure:result}),{
          status:200,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store, private"}
        });
      } catch (error) {
        if (error instanceof AuthenticationError) return json({error:error.code},error.status);
        if (error instanceof HyperdriveProvisioningError && error.code === "STUDIO_STAGING_HYPERDRIVE_FORBIDDEN")
          return json({error:"STUDIO_STAGING_R2_FORBIDDEN"},403);
        if (error instanceof R2ProvisioningError) return json({error:error.code},
          error.code.startsWith("CLOUDFLARE_") ? 502 : 409);
        // Never log provider response details or automatically retry a partial creation.
        return json({error:"R2_STAGING_PREPARATION_FAILED"},502);
      }
    }

    if (request.method === "POST" && url.pathname === "/infrastructure/hyperdrive/studio-staging/prepare") {
      try {
        const claims = await authenticateNeonProvisioning(request, {...env, ENVIRONMENT:"production"});
        let body: unknown;
        try { body = await request.json(); }
        catch { return json({error:"INVALID_JSON"},400); }
        validateStudioHyperdrivePreparation(claims, body);
        const token = await getInstallationToken(env);
        const result = await prepareStudioStagingHyperdrive(token, env, claims, body);
        return new Response(JSON.stringify({status:"PREPARED", infrastructure:result}), {
          status:200, headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store, private"}
        });
      } catch (error) {
        if (error instanceof AuthenticationError) return json({error:error.code},error.status);
        if (error instanceof HyperdriveProvisioningError) return json({error:error.code},
          error.code === "STUDIO_STAGING_HYPERDRIVE_FORBIDDEN" ? 403 :
          error.code === "CLOUDFLARE_TOKEN_PERMISSION_REQUIRED" ? 502 : 409);
        // Provider errors may contain credentials: do not log or return details.
        return json({error:"HYPERDRIVE_STAGING_PREPARATION_FAILED"},502);
      }
    }

    if (isHostSecretsPath(url.pathname)) {
      return handleHostSecrets(request, env, HOST_SECRETS_CATALOG, {
        authenticateOperator: authenticateHostSecretsOperator, listSecretNames, putSecret, deleteSecret,
        fetch: (input, init) => fetch(input, init)
      });
    }

    if (request.method === "POST" && url.pathname === "/infrastructure/lab-secrets") {
      const receipt = (body: unknown, status: number) => new Response(JSON.stringify(body), {
        status, headers: {"content-type":"application/json; charset=utf-8","cache-control":"no-store, private",
          "x-content-type-options":"nosniff"}
      });
      try {
        await authenticateLabSecrets(request, env);
        let body: unknown;
        try { body = await request.json(); }
        catch { return receipt({error:"INVALID_JSON"},400); }
        return receipt(await provisionLabSecrets(env, body, {
          fetch: (input, init) => fetch(input, init), listSecretNames, putSecret
        }), 200);
      } catch (error) {
        if (error instanceof AuthenticationError || error instanceof LabSecretsError)
          return receipt({error:error.code},error.status);
        // Provider errors may contain credentials: do not log or return details.
        return receipt({error:"LAB_SECRETS_FAILED"},502);
      }
    }

    if (request.method === "POST" && url.pathname === "/infrastructure/neon") {
      try {
        const claims = await authenticateNeonProvisioning(request, env);
        const body = await request.json() as unknown;
        const result = await provisionApprovedNeon(env, claims, body, {
          fetch: (url, init) => fetch(url, init),
          listSecretNames,
          putSecret
        });
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store, private",
            "pragma": "no-cache",
            "x-content-type-options": "nosniff"
          }
        });
      } catch (error) {
        if (error instanceof AuthenticationError) {
          return json({ error: error.code, message: error.message }, error.status);
        }
        if (error instanceof NeonProvisioningError) {
          return json({ error: error.code, message: error.message }, error.status);
        }
        // Never log Neon API responses, Cloudflare API responses, passwords or URLs.
        return json({
          error: "NEON_PROVISIONING_FAILED",
          message: "Neon infrastructure provisioning failed."
        }, 502);
      }
    }

    if (request.method === "POST" && url.pathname === "/infrastructure/d1/documents") {
      try {
        const { claims, expectedRef } = await authenticateD1Documents(request, env);
        const raw = await request.text();
        if (new TextEncoder().encode(raw).length > 1_900_000) {
          return json({error:"D1_DOCUMENT_TOO_LARGE"}, 413);
        }
        let body: unknown;
        try { body = JSON.parse(raw); }
        catch { return json({error:"D1_DOCUMENT_BAD_REQUEST"}, 400); }
        const result = await handleD1DocumentRequest(env, claims, expectedRef, body);
        return new Response(JSON.stringify(result), {
          status:200,headers:{
            "content-type":"application/json; charset=utf-8",
            "cache-control":"no-store, private",
            "pragma":"no-cache",
            "x-content-type-options":"nosniff"
          }
        });
      } catch (error) {
        if (error instanceof AuthenticationError || error instanceof D1BrokerError) {
          return json({error:error.code},error.status);
        }
        // Never log bearer tokens, D1 record values, or provider responses.
        return json({error:"D1_DOCUMENT_OPERATION_FAILED"}, 502);
      }
    }

    // Separate one-shot operator route; never enabled by read-only qualification.
    if(request.method==="POST"&&url.pathname==="/release/studio-staging/first-version"){
      const receipt=(body:unknown,status:number)=>new Response(JSON.stringify(body),{status,headers:{
        "content-type":"application/json; charset=utf-8","cache-control":"no-store, private","x-content-type-options":"nosniff"
      }});
      try{
        const claims=await authenticateStudioFirstVersionUpload(request,env);
        if(!await hasEmptyRequestBody(request))return receipt({error:"STUDIO_FIRST_VERSION_BODY_FORBIDDEN"},400);
        return receipt(await executeApprovedStudioFirstVersion(claims,env),200);
      }catch(error){
        if(error instanceof AuthenticationError)return receipt({error:error.code},error.status);
        if(error instanceof StudioFirstVersionRefusal)
          return receipt({error:error.message,step:error.step,reason:error.reason},503);
        return receipt({error:"STUDIO_FIRST_VERSION_UPLOAD_UNQUALIFIED"},503);
      }
    }

    // Fixed read-only evidence receipt. Caller cannot select a repository,
    // revision, artifact or credentials. No provider mutation or deployment.
    if (request.method === "POST" && (url.pathname === "/qualification/studio-staging/build" || url.pathname === "/qualification/studio-staging/readiness" || url.pathname === "/qualification/studio-staging/release-evidence" || url.pathname === "/qualification/studio-staging/runtime-probe")) {
      const receipt = (body:unknown,status:number) => new Response(JSON.stringify(body),{status,headers:{
        "content-type":"application/json; charset=utf-8","cache-control":"no-store, private","pragma":"no-cache","x-content-type-options":"nosniff"
      }});
      try {
        const claims = await authenticateStudioBuildQualification(request,env);
        // No request payload is accepted; revision comes exclusively from signed claims.
        if (!await hasEmptyRequestBody(request)) return receipt({error:"STUDIO_BUILD_QUALIFICATION_BODY_FORBIDDEN"},400);
        const result = url.pathname === "/qualification/studio-staging/runtime-probe"
          ? await probeStudioRuntime(claims.sha!,env)
          : url.pathname === "/qualification/studio-staging/release-evidence"
          ? await prepareStudioStagingReleaseEvidence(claims.sha!,env)
          : url.pathname === "/qualification/studio-staging/readiness"
          ? await prepareStudioStagingReadiness(claims.sha!,env)
          : await qualifyStudioStagingBuildFromGitHub(claims.sha!,env);
        return receipt(result,200);
      } catch(error) {
        if(error instanceof AuthenticationError)return receipt({error:error.code},error.status);
        // Only fixed classifications, never provider text, URLs, credentials or archive bytes.
        const code = error instanceof Error ? error.message : "";
        const known = new Set(["STUDIO_BUILD_AUTHORITY_INVALID","STUDIO_BUILD_RUN_UNQUALIFIED",
          "STUDIO_BUILD_ARTIFACT_UNQUALIFIED","STUDIO_BUILD_WRAPPER_MISMATCH","STUDIO_BUILD_MANIFEST_MISMATCH",
          "STUDIO_BUILD_ARCHIVE_MISMATCH","STUDIO_BUILD_EVIDENCE_INVALID","ROADMAP_DENIED","ROADMAP_INVALID","ROADMAP_UNAVAILABLE",
          "STUDIO_RELEASE_REVISION_INVALID","STUDIO_RELEASE_BUILD_MISMATCH","STUDIO_RELEASE_MIGRATION_MISMATCH",
          "STUDIO_RELEASE_CONFIG_MISMATCH","STUDIO_MIGRATION_SOURCE_CHANGED","STUDIO_STAGING_FILE_UNQUALIFIED",
          "STUDIO_STAGING_REVISION_INVALID","STUDIO_STAGING_REVISION_STALE","STUDIO_STAGING_REPOSITORY_INVALID",
          "STUDIO_STAGING_R2_MARKER_INVALID","STAGING_CONFIG_NOT_ISOLATED",
          "STUDIO_DB_RECEIPT_UNQUALIFIED","STUDIO_RELEASE_INPUTS_MISMATCH"]);
        if(error instanceof StudioRuntimeProbeError)return receipt({error:error.message,phase:error.phase,targetCheck:error.targetCheck,targetFailure:error.targetFailure},503);
        if(error instanceof StudioQualificationPhaseError)return receipt({error:error.message,phase:error.phase},503);
        return receipt({error:known.has(code)?code:"STUDIO_BUILD_QUALIFICATION_UNAVAILABLE"},503);
      }
    }

    if (request.method === "POST" && url.pathname === "/infrastructure/database-lease/studio-staging/migrate") {
      try {
        const claims = await authenticateStudioStagingMigration(request,env);
        const body:unknown = await request.json();
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).length !== 2 ||
            (body as Record<string,unknown>).repository !== claims.repository ||
            (body as Record<string,unknown>).environment !== "staging")
          return json({error:"DATABASE_LEASE_INVALID_REQUEST"},400);
        const token=await getInstallationToken(env);
        const repository=await repositoryByFullName(token,"Trigenys/trigenys-studio");
        if(repository.full_name!=="Trigenys/trigenys-studio"||repository.default_branch!=="main"||
           await getRepositoryHeadSha(token,repository)!==claims.sha)
          return json({error:"STUDIO_STAGING_MIGRATION_REVISION_STALE"},409);
        const file=await readGitHubFile(token,repository,STUDIO_STAGING_MIGRATION_INTENT_PATH,claims.sha);
        let intent:unknown;
        try {
          if(!file||file.encoding!=="base64"||file.content.length>4096)throw Error("intent");
          intent=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.content.replace(/\s/g,"")),c=>c.charCodeAt(0))));
        }catch{return json({error:"STUDIO_STAGING_MIGRATION_INTENT_INVALID"},403);}
        validateStudioStagingMigrationIntent(intent);
        const lease=issueDatabaseLease(env,claims,body,"reviewed-staging-migration");
        return new Response(JSON.stringify(lease),{status:200,headers:{
          "content-type":"application/json; charset=utf-8","cache-control":"no-store, private","pragma":"no-cache","x-content-type-options":"nosniff"
        }});
      }catch(error){
        if(error instanceof AuthenticationError||error instanceof DatabaseLeaseError)
          return json({error:error.code},error.status);
        return json({error:"STUDIO_STAGING_MIGRATION_LEASE_FAILED"},503);
      }
    }

    if (request.method === "POST" && url.pathname === "/infrastructure/database-lease") {
      try {
        const claims = await authenticateDatabaseLease(request, env);
        const body = await request.json() as unknown;
        const lease = issueDatabaseLease(env, claims, body);
        return new Response(JSON.stringify(lease), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store, private",
            "pragma": "no-cache",
            "x-content-type-options": "nosniff"
          }
        });
      } catch (error) {
        if (error instanceof AuthenticationError) {
          return json({ error: error.code, message: error.message }, error.status);
        }
        if (error instanceof DatabaseLeaseError) {
          return json({ error: error.code, message: error.message }, error.status);
        }
        // Error payloads and connection URLs are never logged.
        return json({ error: "DATABASE_LEASE_FAILED", message: "Unable to issue a database lease." }, 500);
      }
    }

    if (request.method === "POST" && url.pathname === "/projects") {
      return createProject(request, env);
    }

    if (request.method === "POST" && url.pathname === "/engines/openpage/generate") {
      return generateOpenPage(request, env);
    }

    if (request.method === "POST" && url.pathname === "/infrastructure/openpage-cloudflare") {
      try {
        const claims = await authenticateOpenPageCloudflare(request,env);
        // Fixed coordinates; no caller-supplied runtime, secrets or repository.
        if (!await hasEmptyRequestBody(request)) return json({error:"EMPTY_BODY_REQUIRED"},400);
        const shared = env.OPENPAGE_API_TOKEN?.trim();
        if (!shared) return json({error:"OPENPAGE_TOKEN_NOT_CONFIGURED"},503);
        const token = await getInstallationToken(env);
        const result = await provisionBrownfieldWorker(token,env,claims.repository!,{
          repository:"Trigenys/appfactory-openpage-engine",runtime:"typescript-wrangler",
          rootDirectory:"/backend",workerName:"appfactory-openpage-engine-api"
        });
        // Idempotent server-to-server handoff of the existing secret. Never return it.
        const names = await listSecretNames(env,result.worker.name);
        if (!names.has("APPFACTORY_ENGINE_TOKEN")) await putSecret(env,result.worker.name,"APPFACTORY_ENGINE_TOKEN",shared);
        return json({status:"PROVISIONED",worker:{name:result.worker.name,url:result.worker.url},
          buildUuid:result.builds.buildUuid,buildOutcome:result.builds.buildOutcome,
          deploymentReady:result.builds.buildOutcome === "success",engineTokenConfigured:true,geminiConfigured:names.has("GEMINI_API_KEY"),cutover:false});
      } catch(error) {
        if(error instanceof AuthenticationError)return json({error:error.code},error.status);
        return json({error:"OPENPAGE_CLOUDFLARE_PROVISIONING_FAILED"},502);
      }
    }

    if (request.method === "POST" && url.pathname === "/engines/landing/propose") {
      return handleLandingProposal(request, env);
    }

    return json({ error: "NOT_FOUND" }, 404);
  }
};

export { SeoGitHubBroker } from "./seo-github-broker";
export { RoadmapBroker } from "./roadmap-broker";

export { WorkflowBroker } from "./workflow-broker";
