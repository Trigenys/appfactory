import type { Env } from "./types";
import type { GitHubOidcClaims } from "./auth";

interface LeaseTarget {
  repository: string;
  database: string;
  roleName: string;
  envKey:
    | "APPFACTORY_DATABASE_TRIGENYS_SEO_MONITOR_URL"
    | "HYPERDRIVE_DATABASE_URL__TRIGENYS_EDITORIAL_OS_STAGING"
    | "HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_PRODUCTION"
    | "HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING";
}

const LEASE_TARGETS: Record<string, LeaseTarget> = {
  "Trigenys/trigenys-seo-monitor": {
    repository: "Trigenys/trigenys-seo-monitor",
    database: "seo_monitor",
    roleName: "seo_monitor_owner",
    envKey: "APPFACTORY_DATABASE_TRIGENYS_SEO_MONITOR_URL"
  },
  "Trigenys/trigenys-editorial-os": {
    repository: "Trigenys/trigenys-editorial-os",
    database: "editorial_os_staging",
    roleName: "editorial_os_staging",
    envKey: "HYPERDRIVE_DATABASE_URL__TRIGENYS_EDITORIAL_OS_STAGING"
  },
  "Trigenys/trigenys-studio": {
    repository: "Trigenys/trigenys-studio",
    database: "trigenys_studio",
    roleName: "trigenys_studio_owner",
    envKey: "HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_PRODUCTION"
  }
};

export interface DatabaseLease {
  status: "READY";
  repository: string;
  database: string;
  databaseUrl: string;
}

export class DatabaseLeaseError extends Error {
  constructor(
    readonly status: 400 | 403 | 503,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

function leaseTarget(repository: string | undefined): LeaseTarget {
  const target = repository ? LEASE_TARGETS[repository] : undefined;
  if (!target) {
    throw new DatabaseLeaseError(
      403,
      "DATABASE_LEASE_REPOSITORY_FORBIDDEN",
      "Repository has no approved database lease."
    );
  }
  return target;
}

/**
 * Scoped lease for private GitHub Actions collectors. No caller can choose
 * a database, role, URL, secret name, or connection profile.
 */
export function issueDatabaseLease(
  env: Env,
  claims: GitHubOidcClaims,
  payload: unknown,
  purpose: "legacy" | "reviewed-staging-migration" = "legacy"
): DatabaseLease {
  const staging = claims.repository === "Trigenys/trigenys-studio" &&
    claims.workflow_ref === "Trigenys/trigenys-studio/.github/workflows/appfactory-infrastructure-staging.yml@refs/heads/main";
  if (purpose === "reviewed-staging-migration" && (!staging || claims.ref !== "refs/heads/main" ||
      claims.event_name !== "push" || typeof claims.sha !== "string" || !/^[a-f0-9]{40}$/.test(claims.sha))) {
    throw new DatabaseLeaseError(403,"DATABASE_LEASE_ENVIRONMENT_FORBIDDEN","Reviewed migration requires its exact staging push identity.");
  }
  const target: LeaseTarget = staging ? {
    repository: "Trigenys/trigenys-studio", database: "trigenys_studio_staging",
    roleName: "trigenys_studio_staging_owner", envKey: "HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING"
  } : leaseTarget(claims.repository);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new DatabaseLeaseError(
      400,
      "DATABASE_LEASE_INVALID_REQUEST",
      "Expected a repository request."
    );
  }
  const body = payload as Record<string, unknown>;
  if (body.repository !== target.repository || claims.repository !== target.repository) {
    throw new DatabaseLeaseError(
      403,
      "DATABASE_LEASE_REPOSITORY_MISMATCH",
      "Repository identity mismatch."
    );
  }
  if (staging && (claims.ref !== "refs/heads/main" || claims.event_name !== (purpose === "reviewed-staging-migration" ? "push" : "workflow_dispatch") || body.environment !== "staging")) {
    throw new DatabaseLeaseError(403, "DATABASE_LEASE_ENVIRONMENT_FORBIDDEN", "Staging requires its exact manual workflow and explicit environment.");
  }
  if (Object.keys(body).some((key) => key !== "repository" && !(staging && key === "environment"))) {
    throw new DatabaseLeaseError(
      400,
      "DATABASE_LEASE_FIELDS_FORBIDDEN",
      "Caller cannot select database credentials."
    );
  }

  if (staging && (!env.STUDIO_STAGING_NEON_PROJECT_ID || !/^[a-z0-9-]{1,60}$/.test(env.STUDIO_STAGING_NEON_PROJECT_ID) || ["little-frog-93793324", "plain-queen-04303514"].includes(env.STUDIO_STAGING_NEON_PROJECT_ID) ||
        !env.STUDIO_STAGING_NEON_BRANCH_ID || ["br-twilight-star-b2orr8hw", "br-noisy-forest-bhb1okfi"].includes(env.STUDIO_STAGING_NEON_BRANCH_ID) || !env.STUDIO_STAGING_NEON_HOST)) {
    throw new DatabaseLeaseError(503, "DATABASE_LEASE_NOT_CONFIGURED", "Staging database identity has not been qualified.");
  }
  const connectionString = env[target.envKey]?.trim();
  if (!connectionString) {
    throw new DatabaseLeaseError(
      503,
      "DATABASE_LEASE_NOT_CONFIGURED",
      "The approved database connection is not configured in AppFactory."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new DatabaseLeaseError(
      503,
      "DATABASE_LEASE_INVALID_PROFILE",
      "AppFactory database profile is invalid."
    );
  }
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.hostname.endsWith(".neon.tech") ||
    (staging && parsed.hostname !== env.STUDIO_STAGING_NEON_HOST) ||
    parsed.username !== target.roleName ||
    decodeURIComponent(parsed.pathname) !== "/" + target.database ||
    !parsed.password ||
    Boolean(parsed.hash) ||
    (parsed.port !== "" && parsed.port !== "5432")
  ) {
    throw new DatabaseLeaseError(
      503,
      "DATABASE_LEASE_INVALID_PROFILE",
      "The configured connection does not match the approved Neon database."
    );
  }

  // The runner configures verified TLS itself. URL SSL parameters can override
  // that setting, so strip only those parameters before the short-lived lease.
  for (const key of ["sslmode", "sslcert", "sslkey", "sslrootcert"]) {
    parsed.searchParams.delete(key);
  }

  return {
    status: "READY",
    repository: target.repository,
    database: target.database,
    databaseUrl: parsed.toString()
  };
}
