import type { AccessLifecycleTarget, NewAccessToken } from "./access-service-token";

export class AccessPairError extends Error {
  constructor(readonly code: string) { super(code); this.name = "AccessPairError"; }
}
type SecretMetadata = { name?: unknown; type?: unknown };
type PairDeps = {
  accountId: string;
  apiToken: string;
  fetch: typeof fetch;
};

// Provider API supports a single version containing all requested changes.
// It does not expose compare-and-set. The caller must hold the durable contract
// claim and ensure an exclusive writer for the two reserved bindings during
// preparation. Never expose this function as an arbitrary secret-writing API.
export async function storeAccessPair(
  target: AccessLifecycleTarget, token: NewAccessToken, deps: PairDeps
): Promise<void> {
  const identifier = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
  const worker = /^[a-z0-9][a-z0-9-]{0,62}$/;
  const id = target.clientIdBinding, secret = target.clientSecretBinding;
  if (!/^[0-9a-f]{32}$/.test(target.accountId) ||
      target.accountId !== deps.accountId || !deps.apiToken ||
      !worker.test(target.consumerWorker) || target.consumerWorker === target.targetWorker ||
      !identifier.test(id) || !identifier.test(secret) || id === secret ||
      token.enabled !== false || token.name !== target.tokenName ||
      !token.clientId?.trim() || !token.clientSecret?.trim()) {
    throw new AccessPairError("ACCESS_PAIR_INVALID_TARGET");
  }
  const base = "https://api.cloudflare.com/client/v4/accounts/" + target.accountId +
    "/workers/scripts/" + target.consumerWorker;
  const headers = { authorization: "Bearer " + deps.apiToken, accept: "application/json" };
  async function request(path: string, init: RequestInit): Promise<unknown> {
    try {
      const res = await deps.fetch(base + path, {
        ...init, redirect: "manual", signal: AbortSignal.timeout(10000)
      });
      if (!res.ok) throw new AccessPairError("ACCESS_PAIR_PROVIDER_REJECTED");
      const body = await res.json() as { success?: boolean; result?: unknown };
      if (body.success !== true) throw new AccessPairError("ACCESS_PAIR_PROVIDER_REJECTED");
      return body.result;
    } catch {
      // The provider may have processed a mutation before a transport failure.
      // No retry, response body, error detail or secret is ever returned.
      throw new AccessPairError("ACCESS_PAIR_RECOVERY_REQUIRED");
    }
  }
  async function names(): Promise<Set<string>> {
    const result = await request("/secrets", { method: "GET", headers });
    if (!Array.isArray(result) || result.some(x => !x || typeof x.name !== "string"))
      throw new AccessPairError("ACCESS_PAIR_RECOVERY_REQUIRED");
    return new Set(result.map((x: SecretMetadata) => x.name as string));
  }
  const before = await names();
  if (before.has(id) || before.has(secret)) throw new AccessPairError("ACCESS_PAIR_ALREADY_EXISTS");
  // One bulk operation, not two PUTs. Omitted secrets remain unchanged.
  await request("/secrets-bulk", {
    method: "PATCH",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ secrets: {
      [id]: { name: id, type: "secret_text", text: token.clientId },
      [secret]: { name: secret, type: "secret_text", text: token.clientSecret }
    } })
  });
  const after = await names();
  if (!after.has(id) || !after.has(secret))
    throw new AccessPairError("ACCESS_PAIR_RECOVERY_REQUIRED");
  // Binding names are metadata only. Actual possession proof is a separate gate.
}
