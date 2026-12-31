export type DesignRecipe = "corporate" | "luxury" | "saas";
export type AnimationLevel = "none" | "subtle" | "expressive";
export type ProjectLanguage = "fr" | "en";
export type GenerationEngine = "native" | "openpage";
export type ProjectType = "landing" | "service" | "mobile" | "desktop" | "webapp" | "profile" | "repository";
export type ServicePreset = "entitlements" | "typescript-api";
export type MobilePlatform = "android";
export type MobilePreset = "android-compose";
export type DesktopPlatform = "windows";
export type DesktopPreset = "tauri-react";
export type WebAppPreset = "react-vite";
export type UiProfile = "editorial-lifestyle-premium" | "tech-commerce-premium" | "professional-service-premium" | "academic-institutional-premium";
export type Industry =
  | "legal"
  | "technology"
  | "finance"
  | "healthcare"
  | "education"
  | "logistics"
  | "real-estate"
  | "ecommerce"
  | "hospitality"
  | "creative"
  | "general";
export type BrandTone = "professional" | "premium" | "bold" | "friendly" | "minimal";
export type ConversionGoal = "leads" | "bookings" | "sales" | "signup" | "contact" | "awareness";
export type SectionKind =
  | "hero"
  | "trust"
  | "services"
  | "features"
  | "process"
  | "testimonials"
  | "pricing"
  | "faq"
  | "contact"
  | "final-cta";

export interface Env {
  GITHUB_APP_ID: string;
  GITHUB_INSTALLATION_ID: string;
  GITHUB_PRIVATE_KEY?: string;
  GITHUB_PRIVATE_KEY_PKCS8?: string;
  SCHOOLOS_GITHUB_APP_ID?: string;
  SCHOOLOS_GITHUB_PRIVATE_KEY?: string;
  GITHUB_OWNER?: string;
  GITHUB_TEMPLATE_OWNER?: string;
  GITHUB_TEMPLATE_REPO?: string;
  GITHUB_COMMIT_AUTHOR_NAME?: string;
  GITHUB_COMMIT_AUTHOR_EMAIL?: string;
  GITHUB_SERVICE_BLUEPRINT_OWNER?: string;
  GITHUB_SERVICE_BLUEPRINT_REPO?: string;
  GITHUB_SERVICE_BLUEPRINT_REF?: string;
  GITHUB_MOBILE_BLUEPRINT_OWNER?: string;
  GITHUB_MOBILE_BLUEPRINT_REPO?: string;
  GITHUB_MOBILE_BLUEPRINT_REF?: string;
  GITHUB_DESKTOP_BLUEPRINT_OWNER?: string;
  GITHUB_DESKTOP_BLUEPRINT_REPO?: string;
  GITHUB_DESKTOP_BLUEPRINT_REF?: string;
  GITHUB_WEBAPP_BLUEPRINT_OWNER?: string;
  GITHUB_WEBAPP_BLUEPRINT_REPO?: string;
  GITHUB_WEBAPP_BLUEPRINT_REF?: string;
  GITHUB_OIDC_AUDIENCE?: string;
  GITHUB_OIDC_REPOSITORY?: string;
  GITHUB_OIDC_REF?: string;
  GITHUB_OIDC_WORKFLOW_REF?: string;
  GITHUB_OIDC_PROVISIONER_REPOSITORY?: string;
  GITHUB_OIDC_PROVISIONER_WORKFLOW_REF?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  /** Optional dedicated Access service-token management credential; no fallback. */
  /** Optional dedicated override; absent = CLOUDFLARE_PAGES_D1_TOKEN (Access: Service Tokens Read/Write). */
  CLOUDFLARE_ACCESS_SERVICE_TOKEN?: string;
  /** Absent means the Studio-to-Editorial Access preparation route answers 503. */
  INTERSERVICE_ACCESS_PREPARATION_ENABLED?: string;
  CLOUDFLARE_PAGES_D1_TOKEN?: string;
  /** Internal, authenticated Worker-to-Worker credential proof. No Meta dispatch. */
  ATELIER_NOTIFY_PROBE?: Fetcher;
  /** Existing private D1 database, bound to AppFactory for OIDC broker access. */
  COMMAND_CENTER_DB?: D1Database;
  /** "true" mounts the host secret routes; see docs/host-secrets.md. */
  HOST_SECRETS_ENABLED?: string;
  STUDIO_FIRST_VERSION_UPLOAD_ENABLED?: string;
  WORKFLOW_DISPATCH_ENABLED?: string;
  /** Disabled unless an operator approves the isolated smoke runner; default false. */
  COMMAND_CENTER_RUNNER_ENABLED?: string;
  /** Dedicated least-privilege token for AppFactory R2 bucket provisioning. */
  CLOUDFLARE_R2_TOKEN?: string;
  CLOUDFLARE_BUILD_TOKEN_UUID?: string;
  CLOUDFLARE_BUILD_TOKEN_SOURCE_WORKER?: string;
  HYPERDRIVE_DATABASE_PROFILES?: string;
  APPFACTORY_DATABASE_TRIGENYS_SEO_MONITOR_URL?: string;
  HYPERDRIVE_DATABASE_URL__TRIGENYS_EDITORIAL_OS_STAGING?: string;
  HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_PRODUCTION?: string;
  /** Staging migration owner; never used by the Worker runtime. */
  HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING?: string;
  HYPERDRIVE_DATABASE_URL__TRIGENYS_STUDIO_STAGING_RUNTIME?: string;
  /** Independently qualified, fresh staging project, branch and direct Neon endpoint. */
  STUDIO_STAGING_NEON_PROJECT_ID?: string;
  STUDIO_STAGING_NEON_BRANCH_ID?: string;
  STUDIO_STAGING_NEON_HOST?: string;
  /** One-time Neon account key, stored only as an AppFactory Cloudflare Worker secret. */
  NEON_API_KEY?: string;
  /** Healthchecks project key (read-write), stored only as an AppFactory Worker secret. */
  HEALTHCHECKS_API_KEY?: string;
  /** Optional allowlist of additional repo-scoped Neon provisioning targets. */
  APPFACTORY_NEON_TARGETS?: string;
  OPENPAGE_GENERATOR_URL?: string;
  OPENPAGE_EXPORT_URL?: string;
  OPENPAGE_API_TOKEN?: string;
  ENVIRONMENT?: string;
}

export interface CreateProjectRequest {
  name: string;
  projectType?: ProjectType;
  preset?: ServicePreset | MobilePreset | DesktopPreset | WebAppPreset;
  platform?: MobilePlatform | DesktopPlatform;
  uiProfile?: UiProfile;
  slug?: string;
  description?: string;
  private?: boolean;
  brief?: string;
  language?: ProjectLanguage;
  audience?: string;
  goal?: ConversionGoal;
  engine?: GenerationEngine;
  recipe?: DesignRecipe;
  animation?: AnimationLevel;
  heroTitle?: string;
  heroSubtitle?: string;
  primaryCtaLabel?: string;
  primaryCtaHref?: string;
}

export interface ProjectSpecification {
  brief: string;
  language: ProjectLanguage;
  audience?: string;
  industry: Industry;
  tone: BrandTone;
  goal: ConversionGoal;
  design: {
    recipe: DesignRecipe;
    animation: AnimationLevel;
    palette: "navy-mint" | "midnight-gold" | "electric-indigo";
    typography: "grotesk" | "editorial" | "geometric";
    density: "airy" | "balanced";
  };
  sections: SectionKind[];
}

export interface GitHubRepository {
  id?: number;
  name: string;
  full_name: string;
  html_url: string;
  default_branch: string;
  size?: number;
  owner?: {
    login: string;
    id: number;
  };
  template_repository?: {
    full_name: string;
  } | null;
}

export interface GitHubContentFile {
  sha: string;
}

export interface GitHubContentCommit {
  commit: {
    sha: string;
  };
}

export interface CloudflarePagesProject {
  id: string;
  name: string;
  subdomain?: string;
  production_branch: string;
  build_config?: {
    build_caching?: boolean;
    build_command?: string | null;
    destination_dir?: string | null;
    root_dir?: string | null;
  };
  domains?: string[];
  deployment_configs?: {
    production?: {
      d1_databases?: Record<string, { id?: string }>;
    };
    preview?: {
      d1_databases?: Record<string, { id?: string }>;
    };
  };
  source?: {
    type: "github" | "gitlab";
    config: {
      owner?: string;
      owner_id?: string;
      repo_id?: string;
      repo_name?: string;
      production_branch?: string;
      production_deployments_enabled?: boolean;
      preview_deployment_setting?: "all" | "none" | "custom";
      pr_comments_enabled?: boolean;
    };
  };
}

export interface CloudflarePagesDomain {
  id: string;
  name: string;
  status: "initializing" | "pending" | "active" | "deactivated" | "blocked" | "error";
  validation_data?: {
    method?: "http" | "txt";
    status?: "initializing" | "pending" | "active" | "deactivated" | "error";
    error_message?: string;
    txt_name?: string;
    txt_value?: string;
  };
  verification_data?: {
    status?: "pending" | "active" | "deactivated" | "blocked" | "error";
    error_message?: string;
  };
}

export interface CloudflarePagesDeployment {
  id: string;
  url?: string;
  environment?: "production" | "preview";
  is_skipped?: boolean;
  latest_stage?: {
    name: "queued" | "initialize" | "clone_repo" | "build" | "deploy";
    status: "success" | "idle" | "active" | "failure" | "canceled";
  };
  deployment_trigger?: {
    type: "github:push" | "ad_hoc" | "deploy_hook";
    metadata?: {
      branch?: string;
      commit_hash?: string;
      commit_message?: string;
    };
  };
}

export interface CloudflareApiResponse<T> {
  success: boolean;
  errors: Array<{ code: number; message: string }>;
  messages: Array<{ code: number; message: string }>;
  result: T;
}
