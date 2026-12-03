import type { AccessLifecycleTarget, AccessTokenMetadata, NewAccessToken } from "./access-service-token";

export class AccessProviderError extends Error {
  constructor(readonly code: string) { super(code); this.name = "AccessProviderError"; }
}

type ProviderDeps = {
  accountId: string;
  apiToken: string;
  fetch: typeof fetch;
};
type Envelope = { success?: unknown; result?: unknown; result_info?: unknown };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;

function metadata(value: unknown): AccessTokenMetadata {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v.id !== "string" || !UUID.test(v.id) ||
      typeof v.name !== "string" || !v.name.trim() ||
      typeof v.client_id !== "string" || !v.client_id.trim() ||
      typeof v.enabled !== "boolean")
    throw new AccessProviderError("ACCESS_PROVIDER_RECOVERY_REQUIRED");
  return { id: v.id, name: v.name, clientId: v.client_id, enabled: v.enabled };
}

/** No policy, enable, rotate, revoke or delete methods. Caller owns the durable
 * preparation claim and resolves the fixed target from a qualified contract. */
export function accessTokenProvider(deps: ProviderDeps) {
  function endpoint(target: AccessLifecycleTarget): string {
    if (!/^[0-9a-f]{32}$/.test(deps.accountId) || target.accountId !== deps.accountId ||
        !deps.apiToken || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(target.tokenName) ||
        !/^[1-9][0-9]{0,3}h$/.test(target.duration))
      throw new AccessProviderError("ACCESS_PROVIDER_INVALID_TARGET");
    return "https://api.cloudflare.com/client/v4/accounts/" + deps.accountId + "/access/service_tokens";
  }

  async function request(url: string, init: RequestInit): Promise<Envelope> {
    try {
      const res = await deps.fetch(url, { ...init, redirect: "manual",
        signal: AbortSignal.timeout(10000), headers: {
          authorization: "Bearer " + deps.apiToken, accept: "application/json",
          "content-type": "application/json"
        } });
      if (!res.ok) throw Error("provider error");
      const body = await res.json() as Envelope;
      if (!body || body.success !== true) throw Error("provider error");
      return body;
    } catch {
      // Even an unsuccessful response may follow a successful mutation.
      // Never propagate provider error bodies, request headers or secrets.
      throw new AccessProviderError("ACCESS_PROVIDER_RECOVERY_REQUIRED");
    }
  }

  return {
    async listTokens(target: AccessLifecycleTarget): Promise<AccessTokenMetadata[]> {
      const base = endpoint(target);
      const found = new Map<string, AccessTokenMetadata>();
      let expectedPages: number | undefined;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const q = new URLSearchParams({ name: target.tokenName, page: String(page), per_page: String(PAGE_SIZE) });
        const body = await request(base + "?" + q, { method: "GET" });
        const info = body.result_info as { page?: unknown; total_pages?: unknown } | null;
        if (!Array.isArray(body.result) || !info || info.page !== page ||
            typeof info.total_pages !== "number" || !Number.isSafeInteger(info.total_pages) ||
            info.total_pages < 0 || info.total_pages > MAX_PAGES ||
            (expectedPages !== undefined && info.total_pages !== expectedPages) ||
            body.result.length > PAGE_SIZE)
          throw new AccessProviderError("ACCESS_PROVIDER_RECOVERY_REQUIRED");
        expectedPages = info.total_pages;
        for (const raw of body.result) {
          const t = metadata(raw);
          if (t.name !== target.tokenName) continue;
          if (found.has(t.id)) throw new AccessProviderError("ACCESS_PROVIDER_RECOVERY_REQUIRED");
          found.set(t.id, t);
        }
        if (page >= expectedPages) return [...found.values()];
      }
      throw new AccessProviderError("ACCESS_PROVIDER_RECOVERY_REQUIRED");
    },
    async createDisabledToken(target: AccessLifecycleTarget): Promise<NewAccessToken> {
      const body = await request(endpoint(target), { method: "POST", body: JSON.stringify({
        name: target.tokenName, duration: target.duration, enabled: false
      }) });
      const t = metadata(body.result);
      const secret = (body.result as Record<string, unknown>).client_secret;
      if (t.name !== target.tokenName || t.enabled !== false ||
          typeof secret !== "string" || !secret.trim())
        throw new AccessProviderError("ACCESS_PROVIDER_RECOVERY_REQUIRED");
      // Only the internal preparation primitive receives the one-time secret.
      return { ...t, clientSecret: secret };
    }
  };
}
