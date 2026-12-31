/**
 * Secret delivery to servers that pull, and to the Workers that verify or present the same value.
 * No value is returned, logged or stored in clear: hosts receive an age ciphertext only they can open.
 */
import { Encrypter } from "age-encryption";
import { AuthenticationError } from "./auth";
import type { HostDefinition, HostSecretsCatalog, SecretDefinition } from "./host-secrets-catalog";
import type { Env } from "./types";

export interface HostSecretsDependencies {
  authenticateOperator(request: Request, env: Env): Promise<{ actor?: string }>;
  listSecretNames(env: Env, worker: string): Promise<Set<string>>;
  putSecret(env: Env, worker: string, name: string, value: string): Promise<void>;
  deleteSecret(env: Env, worker: string, name: string): Promise<void>;
  fetch(url: string, init: RequestInit): Promise<Response>;
  now?: () => number;
}

export class HostSecretsError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

const PREFIX = "/infrastructure/host-secrets/";
const SIGNATURE_DOMAIN = "appfactory-host-secrets-v1";
const CLOCK_WINDOW_MS = 5 * 60_000;
const STALE_CLAIM_MS = 10 * 60_000;
const WORKER_ONLY_GRACE_MS = 15 * 60_000;
const ID = /^[a-z][a-z0-9-]{0,62}$/;

interface Context {
  env: Env;
  catalog: HostSecretsCatalog;
  deps: HostSecretsDependencies;
  db: D1Database;
  now: number;
}

interface Version {
  secret_id: string;
  version: number;
  state: "issuing" | "active" | "retired" | "revoked";
  claimed_at: number;
  activated_at: number | null;
  expires_at: number | null;
  fingerprint: string | null;
  recipients: string | null;
  sealed: string | null;
}

function fail(status: number, code: string): never { throw new HostSecretsError(status, code); }

export function validateCatalog(catalog: HostSecretsCatalog): void {
  const invalid = () => fail(500, "HOST_SECRETS_CATALOG_INVALID");
  const hosts = new Set<string>(), secrets = new Set<string>(), targets = new Set<string>();
  for (const host of catalog.hosts) {
    if (!ID.test(host.id) || hosts.has(host.id) || !/^age1[a-z0-9]{58}$/.test(host.recipient) ||
        !/^[A-Za-z0-9+/]{43}=$/.test(host.signingKey)) invalid();
    hosts.add(host.id);
  }
  for (const secret of catalog.secrets) {
    if (!ID.test(secret.id) || secrets.has(secret.id)) invalid();
    secrets.add(secret.id);
    if (!secret.hosts.length && !secret.workers.length) invalid();
    if (secret.hosts.some((id) => !hosts.has(id)) || new Set(secret.hosts).size !== secret.hosts.length) invalid();
    if (secret.hosts.length && !/^[A-Za-z0-9@_.-]+\.service$/.test(secret.service ?? "")) invalid();
    if ((secret.minimumHosts ?? 0) > secret.hosts.length) invalid();
    const source = secret.source;
    if (source.kind === "r2-temporary" && (!secret.hosts.length ||
        !(source.ttlSeconds >= 900 && source.ttlSeconds <= 604_800) || !source.bucket || !source.prefix)) invalid();
    for (const target of secret.workers) for (const binding of target.bindings) {
      const key = target.worker + "/" + binding;
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(target.worker) || !/^[A-Z][A-Z0-9_]{1,63}$/.test(binding) ||
          targets.has(key)) invalid();
      targets.add(key);
    }
  }
}

/** Short non-reversible reference for audit and for the host to prove what it installed. */
async function fingerprint(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

async function audit(c: Context, actor: string, action: string, secret: string | null,
  version: number | null, host: string | null, print: string | null = null): Promise<void> {
  await c.db.prepare("INSERT INTO appfactory_host_secret_events (at,actor,action,secret_id,version,host_id,fingerprint) VALUES (?,?,?,?,?,?,?)")
    .bind(c.now, actor, action, secret, version, host, print).run();
}

async function revoked(c: Context, kind: "secret" | "host", subject: string): Promise<boolean> {
  return Boolean(await c.db.prepare("SELECT 1 AS x FROM appfactory_host_secret_revocations WHERE kind=? AND subject=?")
    .bind(kind, subject).first());
}

async function liveHosts(c: Context, secret: SecretDefinition): Promise<HostDefinition[]> {
  const live: HostDefinition[] = [];
  for (const host of c.catalog.hosts.filter((h) => secret.hosts.includes(h.id))) {
    if (!(await revoked(c, "host", host.signingKey))) live.push(host);
  }
  return live;
}

const recipientsOf = (hosts: HostDefinition[]) => hosts.map((h) => h.recipient).sort().join(",");

async function activeVersions(c: Context, secret: string): Promise<Version[]> {
  return (await c.db.prepare("SELECT * FROM appfactory_host_secret_versions WHERE secret_id=? AND state='active' ORDER BY version DESC")
    .bind(secret).all<Version>()).results;
}

const slot = (bindings: string[], version: number) => bindings[(version - 1) % bindings.length];

async function removeBinding(c: Context, worker: string, name: string): Promise<void> {
  if ((await c.deps.listSecretNames(c.env, worker)).has(name)) await c.deps.deleteSecret(c.env, worker, name);
}

/** R2 temporary credential derived from the dedicated parent token, as lab-secrets does. */
async function r2Credential(c: Context, source: Extract<SecretDefinition["source"], { kind: "r2-temporary" }>): Promise<string> {
  const token = c.env.CLOUDFLARE_R2_TOKEN, account = c.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) fail(503, "CLOUDFLARE_R2_TOKEN_NOT_CONFIGURED");
  const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}`;
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const call = async (path: string, init: RequestInit) => {
    const response = await c.deps.fetch(base + path, { ...init, headers, redirect: "manual" });
    const body = await response.json().catch(() => null) as { success?: boolean; result?: Record<string, unknown> } | null;
    if (!response.ok || body?.success !== true || !body.result) fail(502, "CLOUDFLARE_R2_REQUEST_FAILED");
    return body.result;
  };
  const parent = await call("/tokens/verify", { method: "GET" });
  if (parent.status !== "active" || typeof parent.id !== "string") fail(502, "CLOUDFLARE_R2_REQUEST_FAILED");
  const issued = await call("/r2/temp-access-credentials", { method: "POST", body: JSON.stringify({
    bucket: source.bucket, prefixes: [source.prefix], permission: source.permission,
    parentAccessKeyId: parent.id, ttlSeconds: source.ttlSeconds }) });
  const values = [issued.accessKeyId, issued.secretAccessKey, issued.sessionToken];
  if (values.some((v) => typeof v !== "string" || !/^[A-Za-z0-9+/=_.-]+$/.test(v))) fail(502, "CLOUDFLARE_R2_REQUEST_FAILED");
  return `AWS_ACCESS_KEY_ID=${values[0]}\nAWS_SECRET_ACCESS_KEY=${values[1]}\nAWS_SESSION_TOKEN=${values[2]}\n`;
}

/** Retire superseded versions once every host confirmed the current one, freeing their verifier slot. */
async function retire(c: Context, secret: SecretDefinition, actor: string): Promise<void> {
  const [current, ...older] = await activeVersions(c, secret.id);
  if (!current || !older.length) return;
  if (secret.hosts.length) {
    for (const host of await liveHosts(c, secret)) {
      const ack = await c.db.prepare("SELECT 1 AS x FROM appfactory_host_secret_acks WHERE secret_id=? AND version=? AND host_id=?")
        .bind(secret.id, current.version, host.id).first();
      if (!ack) return;
    }
  } else if (c.now - (current.activated_at ?? c.now) < WORKER_ONLY_GRACE_MS) return;
  for (const old of older) {
    for (const target of secret.workers.filter((t) => t.bindings.length === 2)) {
      const stale = slot(target.bindings, old.version);
      if (stale !== slot(target.bindings, current.version)) await removeBinding(c, target.worker, stale);
    }
    await c.db.prepare("UPDATE appfactory_host_secret_versions SET state='retired' WHERE secret_id=? AND version=? AND state='active'")
      .bind(secret.id, old.version).run();
    await audit(c, actor, "retire", secret.id, old.version, null);
  }
}

async function claim(c: Context, secret: string): Promise<number> {
  const latest = await c.db.prepare("SELECT * FROM appfactory_host_secret_versions WHERE secret_id=? ORDER BY version DESC LIMIT 1")
    .bind(secret).first<Version>();
  if (latest?.state === "issuing") {
    if (c.now - latest.claimed_at < STALE_CLAIM_MS) fail(409, "ISSUE_IN_PROGRESS");
    const taken = await c.db.prepare("UPDATE appfactory_host_secret_versions SET claimed_at=? WHERE secret_id=? AND version=? AND claimed_at=?")
      .bind(c.now, secret, latest.version, latest.claimed_at).run();
    if (!taken.meta.changes) fail(409, "ISSUE_IN_PROGRESS");
    return latest.version;
  }
  const version = (latest?.version ?? 0) + 1;
  const inserted = await c.db.prepare("INSERT OR IGNORE INTO appfactory_host_secret_versions (secret_id,version,state,claimed_at) VALUES (?,?,'issuing',?)")
    .bind(secret, version, c.now).run();
  if (!inserted.meta.changes) fail(409, "ISSUE_IN_PROGRESS");
  return version;
}

async function issue(c: Context, secret: SecretDefinition, actor: string): Promise<number> {
  const hosts = await liveHosts(c, secret);
  if (secret.hosts.length && hosts.length < Math.max(1, secret.minimumHosts ?? 1)) fail(409, "NOT_ENOUGH_HOSTS");
  // Issuing again before the previous value is retired would overwrite the slot a host still uses.
  if (secret.workers.some((t) => t.bindings.length === 2) && (await activeVersions(c, secret.id)).length > 1) {
    fail(409, "ROTATION_IN_PROGRESS");
  }
  const version = await claim(c, secret.id);
  const written: [string, string][] = [];
  try {
    const value = secret.source.kind === "random"
      ? base64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
      : await r2Credential(c, secret.source);
    let sealed: string | null = null;
    if (hosts.length) {
      const encrypter = new Encrypter();
      for (const host of hosts) encrypter.addRecipient(host.recipient);
      sealed = base64(await encrypter.encrypt(value));
    }
    // Verifiers first, so that whoever presents the new value is already accepted.
    for (const target of [...secret.workers].sort((a, b) => b.bindings.length - a.bindings.length)) {
      const name = slot(target.bindings, version);
      await c.deps.putSecret(c.env, target.worker, name, value);
      written.push([target.worker, name]);
    }
    const print = await fingerprint(value);
    const expires = secret.source.kind === "r2-temporary" ? c.now + secret.source.ttlSeconds * 1000 : null;
    const activated = await c.db.prepare("UPDATE appfactory_host_secret_versions SET state='active',activated_at=?,expires_at=?,fingerprint=?,recipients=?,sealed=? WHERE secret_id=? AND version=? AND state='issuing' AND claimed_at=?")
      .bind(c.now, expires, print, recipientsOf(hosts), sealed, secret.id, version, c.now).run();
    if (!activated.meta.changes) {
      for (const [worker, name] of written) await removeBinding(c, worker, name);
      fail(409, "ISSUE_SUPERSEDED");
    }
    await audit(c, actor, "issue", secret.id, version, null, print);
    return version;
  } catch (error) {
    await c.db.prepare("UPDATE appfactory_host_secret_versions SET claimed_at=0 WHERE secret_id=? AND version=? AND state='issuing' AND claimed_at=?")
      .bind(secret.id, version, c.now).run();
    throw error;
  }
}

async function needsIssue(c: Context, secret: SecretDefinition): Promise<boolean> {
  const [current] = await activeVersions(c, secret.id);
  if (!current) return true;
  if (current.recipients !== recipientsOf(await liveHosts(c, secret))) return true;
  if (expiring(c, secret, current)) return true;
  // An interrupted issue may already have replaced the value of a Worker: finish it.
  if (await c.db.prepare("SELECT 1 AS x FROM appfactory_host_secret_versions WHERE secret_id=? AND version>? AND state='issuing'")
    .bind(secret.id, current.version).first()) return true;
  for (const target of secret.workers) {
    // A value removed outside this broker cannot be restored, only replaced.
    if (!(await c.deps.listSecretNames(c.env, target.worker)).has(slot(target.bindings, current.version))) return true;
  }
  return false;
}

function expiring(c: Context, secret: SecretDefinition, current: Version): boolean {
  return secret.source.kind === "r2-temporary" && (current.expires_at ?? 0) - c.now < secret.source.ttlSeconds * 500;
}

/** Cut every value of a secret off its Workers. Versions stay recorded, their state stops delivery. */
async function withdraw(c: Context, secret: SecretDefinition, state: "retired" | "revoked"): Promise<void> {
  const from = state === "revoked" ? "('issuing','active','retired')" : "('issuing','active')";
  await c.db.prepare(`UPDATE appfactory_host_secret_versions SET state=? WHERE secret_id=? AND state IN ${from}`)
    .bind(state, secret.id).run();
  for (const target of secret.workers) for (const name of target.bindings) await removeBinding(c, target.worker, name);
}

const code = (error: unknown) => error instanceof HostSecretsError ? error.code : "HOST_SECRET_PROVIDER_FAILED";

async function operate(c: Context, input: Record<string, unknown>, actor: string): Promise<unknown> {
  const { operation, secret: secretId, host: hostId, ...rest } = input;
  if (Object.keys(rest).length) fail(400, "INPUT_INVALID");
  const secret = () => c.catalog.secrets.find((s) => s.id === secretId) ?? fail(404, "SECRET_UNKNOWN");
  if (operation === "reconcile") {
    const results: { secret: string; result: string }[] = [];
    for (const definition of c.catalog.secrets) {
      let result = "UNCHANGED";
      try {
        if (await revoked(c, "secret", definition.id)) result = "REVOKED";
        else if (definition.hosts.length && !(await liveHosts(c, definition)).length) result = "NO_LIVE_HOST";
        else {
          await retire(c, definition, actor);
          if (await needsIssue(c, definition)) { await issue(c, definition, actor); result = "ISSUED"; }
        }
      } catch (error) { result = code(error); }
      results.push({ secret: definition.id, result });
    }
    return { operation, results };
  }
  if (operation === "rotate") {
    const definition = secret();
    await retire(c, definition, actor);
    const lifted = await c.db.prepare("DELETE FROM appfactory_host_secret_revocations WHERE kind='secret' AND subject=?")
      .bind(definition.id).run();
    if (lifted.meta.changes) await audit(c, actor, "restore-secret", definition.id, null, null);
    return { operation, secret: definition.id, version: await issue(c, definition, actor) };
  }
  if (operation === "revoke-secret") {
    const definition = secret();
    await c.db.prepare("INSERT OR IGNORE INTO appfactory_host_secret_revocations (kind,subject,revoked_at,actor) VALUES ('secret',?,?,?)")
      .bind(definition.id, c.now, actor).run();
    await audit(c, actor, "revoke-secret", definition.id, null, null);
    await withdraw(c, definition, "revoked");
    return { operation, secret: definition.id };
  }
  if (operation === "revoke-host") {
    const host = c.catalog.hosts.find((h) => h.id === hostId) ?? fail(404, "HOST_UNKNOWN");
    await c.db.prepare("INSERT OR IGNORE INTO appfactory_host_secret_revocations (kind,subject,revoked_at,actor) VALUES ('host',?,?,?)")
      .bind(host.signingKey, c.now, actor).run();
    await audit(c, actor, "revoke-host", null, null, host.id);
    const exposed = c.catalog.secrets.filter((s) => s.hosts.includes(host.id));
    for (const definition of exposed) await withdraw(c, definition, "retired");
    // The host knew these values: the next reconcile issues new ones to the remaining recipients.
    return { operation, host: host.id, reconcileRequired: exposed.map((s) => s.id) };
  }
  if (operation === "status") {
    const all = async (sql: string) => (await c.db.prepare(sql).all()).results;
    return {
      operation,
      versions: await all("SELECT secret_id,version,state,activated_at,expires_at,fingerprint FROM appfactory_host_secret_versions ORDER BY secret_id,version DESC LIMIT 200"),
      acks: await all("SELECT secret_id,version,host_id,acked_at FROM appfactory_host_secret_acks ORDER BY acked_at DESC LIMIT 200"),
      events: await all("SELECT at,actor,action,secret_id,version,host_id,fingerprint FROM appfactory_host_secret_events ORDER BY id DESC LIMIT 100")
    };
  }
  return fail(400, "OPERATION_UNKNOWN");
}

/** Ed25519 request signature plus a strictly increasing timestamp: a captured request cannot be replayed. */
async function authenticateHost(c: Context, request: Request, raw: string): Promise<{ host: HostDefinition; body: Record<string, unknown> }> {
  const url = new URL(request.url);
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(raw); } catch { /* refused below */ }
  const host = c.catalog.hosts.find((h) => h.id === body?.host);
  let verified = false;
  if (host) {
    try {
      const key = await crypto.subtle.importKey("raw", fromBase64(host.signingKey), { name: "Ed25519" }, false, ["verify"]);
      verified = await crypto.subtle.verify({ name: "Ed25519" }, key,
        fromBase64(request.headers.get("x-host-signature") ?? ""),
        new TextEncoder().encode([SIGNATURE_DOMAIN, request.method, url.host, url.pathname, raw].join("\n")));
    } catch { verified = false; }
  }
  if (!host || !body || !verified) fail(401, "HOST_AUTHENTICATION_FAILED");
  if (await revoked(c, "host", host.signingKey)) fail(403, "HOST_REVOKED");
  const ts = body.ts;
  if (typeof ts !== "number" || !Number.isSafeInteger(ts) || Math.abs(ts - c.now) > CLOCK_WINDOW_MS) {
    fail(401, "HOST_REQUEST_EXPIRED");
  }
  const fresh = await c.db.prepare("INSERT INTO appfactory_host_secret_clients (host_key,last_ts) VALUES (?,?) ON CONFLICT(host_key) DO UPDATE SET last_ts=excluded.last_ts WHERE excluded.last_ts > appfactory_host_secret_clients.last_ts")
    .bind(host.signingKey, ts).run();
  if (!fresh.meta.changes) fail(401, "HOST_REQUEST_REPLAYED");
  return { host, body };
}

async function allowed(c: Context, host: HostDefinition, secretId: unknown): Promise<SecretDefinition> {
  const secret = c.catalog.secrets.find((s) => s.id === secretId && s.hosts.includes(host.id));
  if (!secret || await revoked(c, "secret", secret.id)) {
    await audit(c, "host:" + host.id, "denied", typeof secretId === "string" && ID.test(secretId) ? secretId : null, null, host.id);
    fail(403, "SECRET_NOT_ALLOWED");
  }
  return secret;
}

/** The full desired state of one host: a credential it holds and that is not listed must be removed. */
async function pull(c: Context, host: HostDefinition, body: Record<string, unknown>): Promise<unknown> {
  const actor = "host:" + host.id;
  if (body.history !== undefined) {
    const wanted = body.history as { secret?: unknown; version?: unknown };
    const secret = await allowed(c, host, wanted?.secret);
    const row = await c.db.prepare("SELECT * FROM appfactory_host_secret_versions WHERE secret_id=? AND version=? AND state IN ('active','retired')")
      .bind(secret.id, Number(wanted.version)).first<Version>();
    if (!row?.sealed) fail(404, "VERSION_UNAVAILABLE");
    await audit(c, actor, "deliver-history", secret.id, row.version, host.id, row.fingerprint);
    return { id: secret.id, version: row.version, fingerprint: row.fingerprint, sealed: row.sealed };
  }
  const installed = (body.installed ?? {}) as Record<string, unknown>;
  const secrets: unknown[] = [];
  for (const secret of c.catalog.secrets.filter((s) => s.hosts.includes(host.id))) {
    if (await revoked(c, "secret", secret.id)) continue;
    let [current] = await activeVersions(c, secret.id);
    if (current && expiring(c, secret, current)) {
      try { await issue(c, secret, actor); [current] = await activeVersions(c, secret.id); }
      catch (error) { console.warn("appfactory.host_secrets.renewal_failed", secret.id, code(error)); }
    }
    if (current && installed[secret.id] !== current.version) {
      await audit(c, actor, "deliver", secret.id, current.version, host.id, current.fingerprint);
    }
    secrets.push({ id: secret.id, service: secret.service, version: current?.version ?? 0,
      fingerprint: current?.fingerprint ?? null, sealed: current?.sealed ?? null });
  }
  return { secrets };
}

async function acknowledge(c: Context, host: HostDefinition, body: Record<string, unknown>): Promise<unknown> {
  const secret = await allowed(c, host, body.secret);
  const row = await c.db.prepare("SELECT * FROM appfactory_host_secret_versions WHERE secret_id=? AND version=? AND state='active'")
    .bind(secret.id, Number(body.version)).first<Version>();
  if (!row || row.fingerprint !== body.fingerprint) fail(409, "ACKNOWLEDGEMENT_MISMATCH");
  const added = await c.db.prepare("INSERT OR IGNORE INTO appfactory_host_secret_acks (secret_id,version,host_id,acked_at) VALUES (?,?,?,?)")
    .bind(secret.id, row.version, host.id, c.now).run();
  if (added.meta.changes) await audit(c, "host:" + host.id, "ack", secret.id, row.version, host.id, row.fingerprint);
  try { await retire(c, secret, "host:" + host.id); }
  catch (error) { console.warn("appfactory.host_secrets.retire_failed", secret.id, code(error)); }
  return { acknowledged: true };
}

export function isHostSecretsPath(pathname: string): boolean { return pathname.startsWith(PREFIX); }

export async function handleHostSecrets(request: Request, env: Env, catalog: HostSecretsCatalog,
  deps: HostSecretsDependencies): Promise<Response> {
  const reply = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store, private",
    "x-content-type-options": "nosniff" } });
  try {
    const action = new URL(request.url).pathname.slice(PREFIX.length);
    if (request.method !== "POST" || !["operate", "pull", "ack"].includes(action)) return reply({ error: "NOT_FOUND" }, 404);
    if (env.HOST_SECRETS_ENABLED !== "true" || !env.COMMAND_CENTER_DB) fail(503, "HOST_SECRETS_DISABLED");
    validateCatalog(catalog);
    const c: Context = { env, catalog, deps, db: env.COMMAND_CENTER_DB, now: (deps.now ?? Date.now)() };
    if (action === "operate") {
      const claims = await deps.authenticateOperator(request, env);
      const input = await request.json().catch(() => null) as Record<string, unknown> | null;
      if (!input || typeof input !== "object") fail(400, "INPUT_INVALID");
      return reply(await operate(c, input, "github:" + (claims.actor ?? "unknown")), 200);
    }
    const raw = await request.text();
    if (raw.length > 8192) fail(413, "INPUT_TOO_LARGE");
    const { host, body } = await authenticateHost(c, request, raw);
    return reply(action === "pull" ? await pull(c, host, body) : await acknowledge(c, host, body), 200);
  } catch (error) {
    // Only fixed codes leave this boundary: provider errors may carry request bodies.
    if (error instanceof AuthenticationError || error instanceof HostSecretsError) return reply({ error: error.code }, error.status);
    return reply({ error: "HOST_SECRETS_FAILED" }, 502);
  }
}
