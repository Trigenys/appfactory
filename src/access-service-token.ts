/**
 * Lifecycle core, not an HTTP route or authorization grant.
 * The caller must supply a server-owned, enabled contract and serialize
 * provisioning per contract in a durable coordinator before using this core.
 * Keep token creation separate from granting access. A provider token's secret
 * is returned only once; ambiguous state requires reviewed recovery, not rotation.
 */
export type AccessLifecycleTarget = Readonly<{
  tokenName: string;
  accountId: string;
  consumerWorker: string;
  targetWorker: string;
  clientIdBinding: string;
  clientSecretBinding: string;
  duration: string;
}>;

export type AccessTokenMetadata = Readonly<{ id: string; clientId: string; name: string; enabled: boolean }>;
export type NewAccessToken = AccessTokenMetadata & Readonly<{ clientSecret: string }>;
export type AccessLifecycleDeps = {
  listTokens: (target: AccessLifecycleTarget) => Promise<readonly AccessTokenMetadata[]>;
  listSecretNames: (worker: string) => Promise<ReadonlySet<string>>;
  createDisabledToken: (target: AccessLifecycleTarget) => Promise<NewAccessToken>;
  // Must write only if absent, as an atomic pair under the per-contract lock.
  storeNewPair: (target: AccessLifecycleTarget, token: NewAccessToken) => Promise<void>;
};
export class AccessLifecycleError extends Error {
  constructor(readonly code: string) { super(code); this.name = "AccessLifecycleError"; }
}
export type AccessPreparation = Readonly<{
  status: "PREPARED" | "ALREADY_PREPARED";
  tokenId: string;
  clientId: string;
}>;

function validMetadata(token: AccessTokenMetadata, target: AccessLifecycleTarget): boolean {
  return token.name === target.tokenName && !token.enabled &&
    typeof token.id === "string" && !!token.id.trim() &&
    typeof token.clientId === "string" && !!token.clientId.trim();
}

/**
 * Precondition: target and consumer are distinct, verified staging resources;
 * provider policy does not grant this identity access. No caller-supplied
 * coordinates. Existing tokens are never overwritten, rotated, enabled or
 * deleted here. An existing complete pair still needs possession proof before
 * the separate policy-grant phase; names alone are not credential proof.
 */
export async function prepareAccessCredential(
  target: AccessLifecycleTarget, deps: AccessLifecycleDeps
): Promise<AccessPreparation> {
  try {
    if (!target.consumerWorker || !target.targetWorker || target.consumerWorker === target.targetWorker ||
      !target.clientIdBinding || !target.clientSecretBinding || target.clientIdBinding === target.clientSecretBinding) {
      throw new AccessLifecycleError("INVALID_ACCESS_TARGET");
    }
    const [tokens, names] = await Promise.all([
      deps.listTokens(target), deps.listSecretNames(target.consumerWorker)
    ]);
    const matches = tokens.filter(t => t.name === target.tokenName);
    const hasId = names.has(target.clientIdBinding);
    const hasSecret = names.has(target.clientSecretBinding);
    if (matches.length > 1 || hasId !== hasSecret) throw new AccessLifecycleError("ACCESS_RECOVERY_REQUIRED");
    if (matches.length === 1) {
      const token = matches[0];
      if (!validMetadata(token, target) || !hasId) throw new AccessLifecycleError("ACCESS_RECOVERY_REQUIRED");
      return { status: "ALREADY_PREPARED", tokenId: token.id, clientId: token.clientId };
    }
    if (hasId || hasSecret) throw new AccessLifecycleError("ACCESS_RECOVERY_REQUIRED");
    const token = await deps.createDisabledToken(target);
    if (!validMetadata(token, target) || typeof token.clientSecret !== "string" || !token.clientSecret.trim()) {
      throw new AccessLifecycleError("ACCESS_RECOVERY_REQUIRED");
    }
    await deps.storeNewPair(target, token);
    return { status: "PREPARED", tokenId: token.id, clientId: token.clientId };
  } catch (error) {
    // Do not propagate provider response bodies, headers, or arbitrary error
    // messages. Even partial writes fail closed, requiring explicit recovery.
    if (error instanceof AccessLifecycleError) throw error;
    throw new AccessLifecycleError("ACCESS_RECOVERY_REQUIRED");
  }
}
