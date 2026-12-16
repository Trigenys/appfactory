// Server-owned contracts, not caller-selectable infrastructure coordinates.
// A planned contract grants no authorization and cannot be provisioned.
export const INTERSERVICE_CONTRACTS = {
  "atelier-notify:staging-v1": {
    state: "enabled",
    kind: "shared-key",
    repository: "EagleFox31/atelier2026",
    workflow: ".github/workflows/appfactory-interservice-secrets.yml",
    ref: "refs/heads/main",
    event: "workflow_dispatch",
    accountId: "28007ba3301ed34cfeb04c2a19b68e9f",
    worker: "trigenys-notify-staging-api",
    secret: "ATELIER_NOTIFY_INGEST_KEY",
    checkUrl: "https://trigenys-notify-staging-api.lawrynnjennifer.workers.dev/v1/dispatch/atelier/credential-check",
  },
  "studio-editorial-radar:staging-v1": {
    state: "planned",
    kind: "access-service-token",
    repository: "Trigenys/trigenys-studio",
    workflow: ".github/workflows/appfactory-interservice-access.yml",
    ref: "refs/heads/main",
    event: "workflow_dispatch",
    accountId: "28007ba3301ed34cfeb04c2a19b68e9f",
    tokenName: "trigenys-studio-staging-editorial-radar",
    duration: "8760h",
    targetWorker: "trigenys-editorial-os-staging-api",
    targetOrigin: "https://trigenys-editorial-os-staging-api.lawrynnjennifer.workers.dev",
    vertical: "trigenys-insight",
    consumerWorker: "trigenys-studio-staging-api",
    method: "GET",
    path: "/api/operator/radar/proposals",
    clientIdBinding: "EDITORIAL_OS_RADAR_ACCESS_CLIENT_ID",
    clientSecretBinding: "EDITORIAL_OS_RADAR_ACCESS_CLIENT_SECRET",
    verticalBinding: "EDITORIAL_OS_RADAR_VERTICAL",
    // Target origin and vertical are inventoried. Consumer Worker is the
    // planned name, not a deployed resource. Access policy, exact caller and
    // actual read-only acceptance remain unqualified. No provisioning grant.
  },
} as const;

export type InterserviceContractId = keyof typeof INTERSERVICE_CONTRACTS;
export type SharedKeyContract = typeof INTERSERVICE_CONTRACTS["atelier-notify:staging-v1"];

export function enabledSharedKeyContract(id: unknown): SharedKeyContract | undefined {
  if (id !== "atelier-notify:staging-v1") return undefined;
  return INTERSERVICE_CONTRACTS[id];
}

export function matchesContractCaller(
  contract: Readonly<{ repository: string; workflow: string; ref: string; event: string }>,
  claims: { repository?: string; workflow_ref?: string; ref?: string; event_name?: string },
  expectedRef: string,
): boolean {
  return expectedRef === contract.ref && claims.ref === contract.ref &&
    claims.repository === contract.repository &&
    claims.workflow_ref === contract.repository + "/" + contract.workflow + "@" + contract.ref &&
    claims.event_name === contract.event;
}
