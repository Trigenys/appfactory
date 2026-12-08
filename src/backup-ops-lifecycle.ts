import { matchesContractCaller } from "./interservice-contracts";
import type { GitHubOidcClaims } from "./auth";

/** Server-owned coordinates. Planned contracts confer NO live authorization.
 * The lifecycle evaluator is deliberately pure: no SSH, provider SDK, secrets,
 * command strings, or API route. Only a future qualified broker can execute. */
export const BACKUP_OPS_CONTRACTS = {
  "virtual-learn-authority:pilot-v1": {
    state: "planned", execution: "scheduled", repository: "Trigenys/Virtual-Learn",
    workflow: ".github/workflows/appfactory-backup-ops.yml",
    ref: "refs/heads/main", event: "workflow_dispatch",
    tenant: "virtual-learn", storageRepository: "authority",
    service: "virtual-learn-trust-backup.service",
    timer: "virtual-learn-trust-backup.timer",
    maxBytes: 64 * 1024 * 1024, maxObjects: 256,
    maxObjectBytes: 8 * 1024 * 1024,
    maxRequestsPerMinute: 120, maxRequestsPerDay: 5000,
    maxGrantSeconds: 30 * 86400, minGrantSeconds: 2 * 86400,
    maxEvidenceAgeSeconds: 300
  },
  "insight-postgres17:pilot-v1": {
    state: "planned", execution: "one-shot",
    repository: "EagleFox31/Trigenys-Insight",
    tenant: "insight", storageRepository: "postgres17",
    maxEvidenceAgeSeconds: 300,
    // Consumer limits pinned to Insight #179 at 0222b60.
    maxArchiveBytes: 256 * 1024 * 1024,
    minWorkspaceFreeBytes: 2 * 1024 * 1024 * 1024
    // No approved workflow, host unit, grant quota or scheduled policy yet.
  }
} as const;
export type BackupContractId = keyof typeof BACKUP_OPS_CONTRACTS;
export type BackupContract = typeof BACKUP_OPS_CONTRACTS[BackupContractId];
export type GrantObservation = {
  status: "unknown" | "absent" | "active" | "expired";
  expiresAt?: number; mode?: "append-only" | "read-only" | "maintenance";
  maxBytes?: number; maxObjects?: number; maxObjectBytes?: number;
  maxRequestsPerMinute?: number; maxRequestsPerDay?: number;
  usedBytes?: number; usedObjects?: number;
};
export type BackupEvidence = {
  observedAt: number; tenant: string; storageRepository: string;
  service: string; timer: string;
  grant: GrantObservation;
  hostIdentityVerified: boolean; unitHashesVerified: boolean;
  cgroupLimitsVerified: boolean; localDiskBudgetVerified: boolean;
  lingerEnabled: boolean; timerEnabled: boolean; timerActive: boolean;
  // A successful verified upload+readback, from this exact systemd service.
  lastVerifiedServiceBackupAt: number | null;
};
export type BackupReadiness = {
  status: "BLOCKED" | "PREPARED" | "QUALIFIED";
  blockers: string[];
  next: "STOP" | "REVIEW_GRANT" | "QUALIFY_HOST" | "REVIEW_ENABLEMENT" |
        "VERIFY_SERVICE_BACKUP" | "MONITOR";
};
export class BackupOpsError extends Error {
  constructor(readonly code: string) { super(code); this.name = "BackupOpsError"; }
}
function contractFor(id: unknown): BackupContract {
  if (typeof id !== "string" || !Object.hasOwn(BACKUP_OPS_CONTRACTS,id))
    throw new BackupOpsError("BACKUP_CONTRACT_FORBIDDEN");
  return BACKUP_OPS_CONTRACTS[id as BackupContractId];
}
function uint(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}
function positiveBound(n: unknown, max: number): n is number {
  return uint(n) && n > 0 && n <= max;
}

/** This is a read-only gate, never a grant or instruction to bypass one. */
export function evaluateBackupReadiness(id: BackupContractId, evidence: BackupEvidence, now: number): BackupReadiness {
  const c = contractFor(id);
  const blocked = (code: string, next: BackupReadiness["next"] = "STOP"): BackupReadiness =>
    ({status: "BLOCKED", blockers: [code], next});
  if (!evidence || !uint(now) || !uint(evidence.observedAt) ||
      evidence.observedAt > now || now - evidence.observedAt > c.maxEvidenceAgeSeconds)
    return blocked("STALE_OR_INVALID_EVIDENCE");
  if (evidence.tenant !== c.tenant || evidence.storageRepository !== c.storageRepository)
    return blocked("SCOPE_MISMATCH");
  // The Insight consumer is one-shot. Timer evidence from any product cannot
  // qualify it, and unapproved quotas/restore policy must not be inferred.
  if (c.execution === "one-shot") {
    if (!evidence.grant || evidence.grant.status !== "active" ||
        !uint(evidence.grant.expiresAt) || evidence.grant.expiresAt <= now)
      return blocked("GRANT_REVIEW_REQUIRED", "REVIEW_GRANT");
    return blocked("ONE_SHOT_POLICY_NOT_QUALIFIED");
  }
  if (evidence.service !== c.service || evidence.timer !== c.timer)
    return blocked("SCOPE_MISMATCH");
  const g = evidence.grant;
  if (!g || g.status !== "active" || !uint(g.expiresAt) ||
      g.expiresAt <= now || g.expiresAt - now > c.maxGrantSeconds ||
      g.expiresAt - now < c.minGrantSeconds)
    return blocked("GRANT_REVIEW_REQUIRED","REVIEW_GRANT");
  if (g.mode !== "append-only" || !positiveBound(g.maxBytes,c.maxBytes) ||
      !positiveBound(g.maxObjects,c.maxObjects) || !positiveBound(g.maxObjectBytes,c.maxObjectBytes) ||
      !positiveBound(g.maxRequestsPerMinute,c.maxRequestsPerMinute) ||
      !positiveBound(g.maxRequestsPerDay,c.maxRequestsPerDay))
    return blocked("GRANT_POLICY_MISMATCH");
  if (!uint(g.usedBytes) || !uint(g.usedObjects) || g.usedBytes >= g.maxBytes ||
      g.usedObjects >= g.maxObjects ||
      g.usedBytes * 5 >= g.maxBytes * 4 || g.usedObjects * 5 >= g.maxObjects * 4)
    return blocked("QUOTA_REVIEW_REQUIRED","REVIEW_GRANT");
  if (evidence.hostIdentityVerified !== true || evidence.unitHashesVerified !== true ||
      evidence.cgroupLimitsVerified !== true || evidence.localDiskBudgetVerified !== true)
    return blocked("HOST_QUALIFICATION_REQUIRED","QUALIFY_HOST");
  if (evidence.lingerEnabled !== true || evidence.timerEnabled !== true || evidence.timerActive !== true)
    return {status:"PREPARED",blockers:["TIMER_NOT_OPERATIONAL"],next:"REVIEW_ENABLEMENT"};
  const last = evidence.lastVerifiedServiceBackupAt;
  if (!uint(last) || last > evidence.observedAt || now - last > 26*3600)
    return {status:"PREPARED",blockers:["SERVICE_BACKUP_NOT_VERIFIED"],next:"VERIFY_SERVICE_BACKUP"};
  return {status:"QUALIFIED",blockers:[],next:"MONITOR"};
}

/** Separate from readiness: a planned contract must NEVER become executable
 * through a successful evidence check. No new authorization is enabled here. */
export function authorizeBackupOperation(
  claims: GitHubOidcClaims, expectedRef: string, body: unknown
): never {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).join(",") !== "contract")
    throw new BackupOpsError("BACKUP_CONTRACT_FORBIDDEN");
  const c = contractFor((body as {contract?:unknown}).contract);
  // No caller identity is approved for the Insight one-shot contract.
  if (c.execution === "one-shot")
    throw new BackupOpsError("BACKUP_CONTRACT_NOT_ENABLED");
  if (!matchesContractCaller(c,claims,expectedRef))
    throw new BackupOpsError("BACKUP_CALLER_FORBIDDEN");
  throw new BackupOpsError("BACKUP_CONTRACT_NOT_ENABLED");
}

/** Offline budget screening only. All incremental budgets must be supplied by
 * a separately reviewed measurement; archive bytes do not predict Restic usage.
 * FITS means arithmetic fits the observed caps, not live permission/readiness. */
export type InsightOneShotBudget = {
  observedAt: number; tenant: string; storageRepository: string;
  workspaceFreeBytes: number; archiveBudgetBytes: number;
  addedStorageBytes: number; addedStorageObjects: number;
  largestStorageObjectBytes: number; requestsPerMinute: number; requestsPerDay: number;
  executionWindowSeconds: number;
  grant: GrantObservation;
};
export function assessInsightOneShotBudget(e: InsightOneShotBudget, now: number):
  {status: "BLOCKED" | "FITS"; reason: string; authorized: false} {
  const block = (reason: string) => ({status: "BLOCKED" as const, reason, authorized: false as const});
  const c = BACKUP_OPS_CONTRACTS["insight-postgres17:pilot-v1"];
  if (!e || !uint(now) || !uint(e.observedAt) || e.observedAt > now ||
      now - e.observedAt > c.maxEvidenceAgeSeconds) return block("STALE_OR_INVALID_EVIDENCE");
  if (e.tenant !== c.tenant || e.storageRepository !== c.storageRepository) return block("SCOPE_MISMATCH");
  if (!positiveBound(e.archiveBudgetBytes,c.maxArchiveBytes) ||
      !uint(e.workspaceFreeBytes) || e.workspaceFreeBytes < c.minWorkspaceFreeBytes)
    return block("CONSUMER_BUDGET_MISMATCH");
  const g = e.grant;
  if (!g || g.status !== "active" || g.mode !== "append-only" ||
      !uint(g.expiresAt) || !positiveBound(e.executionWindowSeconds,Number.MAX_SAFE_INTEGER) ||
      g.expiresAt <= now || g.expiresAt - now <= e.executionWindowSeconds)
    return block("GRANT_REVIEW_REQUIRED");
  const valid = (n: unknown): n is number => positiveBound(n,Number.MAX_SAFE_INTEGER);
  if (!valid(g.maxBytes) || !valid(g.maxObjects) || !valid(g.maxObjectBytes) ||
      !valid(g.maxRequestsPerMinute) || !valid(g.maxRequestsPerDay) ||
      !uint(g.usedBytes) || !uint(g.usedObjects) ||
      !valid(e.addedStorageBytes) || !valid(e.addedStorageObjects) ||
      !valid(e.largestStorageObjectBytes) || !valid(e.requestsPerMinute) ||
      !valid(e.requestsPerDay) || e.largestStorageObjectBytes > e.addedStorageBytes ||
      e.requestsPerMinute > e.requestsPerDay)
    return block("STORAGE_BUDGET_UNKNOWN_OR_INVALID");
  if (e.addedStorageBytes > g.maxBytes - g.usedBytes ||
      e.addedStorageObjects > g.maxObjects - g.usedObjects ||
      e.largestStorageObjectBytes > g.maxObjectBytes ||
      e.requestsPerMinute > g.maxRequestsPerMinute || e.requestsPerDay > g.maxRequestsPerDay)
    return block("STORAGE_BUDGET_EXCEEDS_GRANT");
  return {status:"FITS",reason:"CAPACITY_ONLY_LIVE_GATES_REQUIRED",authorized:false};
}
