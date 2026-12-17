import type { Env } from "./types";
import type { GitHubOidcClaims } from "./auth";
import { INTERSERVICE_CONTRACTS, matchesContractCaller, type InterserviceContractId } from "./interservice-contracts";
import { prepareAccessCredential, type AccessLifecycleTarget } from "./access-service-token";
import { coordinateAccessPreparation, type AccessPreparationReceipt } from "./access-preparation-coordinator";
import { accessTokenProvider } from "./access-token-provider";
import { storeAccessPair } from "./access-secret-pair";
import { listSecretNames } from "./brownfield-worker";

export class AccessBrokerError extends Error {
  constructor(readonly code: string) { super(code); this.name = "AccessBrokerError"; }
}

type EnabledAccessContract = AccessLifecycleTarget & {
  state: "enabled";
  kind: "access-service-token";
  repository: string;
  workflow: string;
  ref: string;
  event: string;
};
type Dependencies = {
  fetch: typeof fetch;
  listSecretNames: typeof listSecretNames;
};

// No enabled Access contract exists yet. A future qualified contract must
// explicitly contain ALL fixed coordinates and its exact approved caller.
function resolveContract(id: unknown): EnabledAccessContract {
  if (typeof id !== "string" || !Object.hasOwn(INTERSERVICE_CONTRACTS, id))
    throw new AccessBrokerError("ACCESS_CONTRACT_FORBIDDEN");
  const c: unknown = INTERSERVICE_CONTRACTS[id as InterserviceContractId];
  const v = c as Partial<EnabledAccessContract>;
  if (v.state !== "enabled" || v.kind !== "access-service-token" ||
      !v.repository || !v.workflow || v.ref !== "refs/heads/main" ||
      v.event !== "workflow_dispatch" || !v.accountId || !v.tokenName ||
      !v.consumerWorker || !v.targetWorker || !v.clientIdBinding ||
      !v.clientSecretBinding || !v.duration)
    throw new AccessBrokerError("ACCESS_CONTRACT_FORBIDDEN");
  return v as EnabledAccessContract;
}

/**
 * Broker assembly behind POST /infrastructure/interservice-access/prepare,
 * disabled unless INTERSERVICE_ACCESS_PREPARATION_ENABLED is "true".
 * An authenticated caller and qualified, exclusive-writer contract are
 * mandatory before any provider or D1 operation. Preparation is not access.
 */
export async function prepareInterserviceAccess(
  env: Env, claims: GitHubOidcClaims, expectedRef: string, body: unknown,
  deps: Dependencies = { fetch, listSecretNames }
): Promise<AccessPreparationReceipt> {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).join(",") !== "contract")
    throw new AccessBrokerError("ACCESS_CONTRACT_FORBIDDEN");
  const id = (body as {contract?:unknown}).contract;
  const target = resolveContract(id);
  // The existing caller matcher is shared with Atelier/Notify.
  if (!matchesContractCaller(target, claims, expectedRef))
    throw new AccessBrokerError("ACCESS_CONTRACT_FORBIDDEN");
  // Access service-token management: a dedicated credential wins; otherwise the
  // account-owned Resource Provisioner (CLOUDFLARE_PAGES_D1_TOKEN) which carries
  // Access: Service Tokens Read/Write. The secret is never duplicated.
  const accessApiToken = env.CLOUDFLARE_ACCESS_SERVICE_TOKEN || env.CLOUDFLARE_PAGES_D1_TOKEN;
  const resourceApiToken = env.CLOUDFLARE_PAGES_D1_TOKEN || env.CLOUDFLARE_API_TOKEN;
  if (!env.COMMAND_CENTER_DB || env.CLOUDFLARE_ACCOUNT_ID !== target.accountId ||
      !accessApiToken || !resourceApiToken)
    throw new AccessBrokerError("ACCESS_BROKER_NOT_CONFIGURED");
  // Checked before the durable claim: a claim consumed against an absent
  // consumer Worker can only be released by a manual recovery.
  try { await deps.listSecretNames(env, target.consumerWorker); }
  catch { throw new AccessBrokerError("ACCESS_CONSUMER_NOT_READY"); }
  const provider = accessTokenProvider({
    accountId: target.accountId, apiToken: accessApiToken, fetch: deps.fetch
  });
  return coordinateAccessPreparation(env.COMMAND_CENTER_DB, id as InterserviceContractId,
    () => prepareAccessCredential(target, {
      ...provider,
      listSecretNames: worker => deps.listSecretNames(env, worker),
      storeNewPair: (t, token) => storeAccessPair(t, token, {
        accountId: t.accountId,
        apiToken: resourceApiToken,
        fetch: deps.fetch
      })
    }));
}
