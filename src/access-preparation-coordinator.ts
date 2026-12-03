import type { InterserviceContractId } from "./interservice-contracts";
import type { AccessPreparation } from "./access-service-token";

export class AccessCoordinationError extends Error {
  constructor(readonly code: string) { super(code); this.name = "AccessCoordinationError"; }
}

export type AccessPreparationReceipt =
  | { status: "PREPARED" | "ALREADY_PREPARED"; tokenId: string };

const INSERT = "INSERT INTO appfactory_interservice_preparation (contract_id, operation_id, state, started_at) VALUES (?, ?, 'running', ?) ON CONFLICT(contract_id) DO NOTHING";
const READ = "SELECT state, token_id FROM appfactory_interservice_preparation WHERE contract_id = ?";
const FINISH = "UPDATE appfactory_interservice_preparation SET state = ?, finished_at = ?, token_id = ? WHERE contract_id = ? AND operation_id = ? AND state = 'running'";

function safeTokenId(value: unknown): value is string {
  // Provider UUID only, never arbitrary result text or a credential.
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/**
 * Native D1 only, with a durable, non-expiring claim. No generic SQL route.
 * The caller must resolve and authorize an enabled Access contract before
 * calling this internal primitive. The ledger is not possession proof.
 * A crash after claiming (including a successful provider call with a lost
 * response) is never automatically retried or reclaimed.
 */
export async function coordinateAccessPreparation(
  db: D1Database | undefined,
  contractId: InterserviceContractId,
  prepare: () => Promise<AccessPreparation>
): Promise<AccessPreparationReceipt> {
  if (!db) throw new AccessCoordinationError("ACCESS_COORDINATION_UNAVAILABLE");
  const operation = crypto.randomUUID();
  const now = () => new Date().toISOString();
  let claimed = false;
  try {
    const inserted = await db.prepare(INSERT).bind(contractId, operation, now()).run();
    if (!inserted.success || ![0, 1].includes(inserted.meta.changes))
      throw new AccessCoordinationError("ACCESS_COORDINATION_UNAVAILABLE");
    if (inserted.meta.changes === 0) {
      const row = await db.prepare(READ).bind(contractId).first<{state:string;token_id:string|null}>();
      if (row?.state === "prepared" && safeTokenId(row.token_id))
        return { status: "ALREADY_PREPARED", tokenId: row.token_id };
      throw new AccessCoordinationError("ACCESS_RECOVERY_REQUIRED");
    }
    claimed = true;
    const result = await prepare();
    if (!["PREPARED", "ALREADY_PREPARED"].includes(result.status) || !safeTokenId(result.tokenId))
      throw new AccessCoordinationError("ACCESS_RECOVERY_REQUIRED");
    const finished = await db.prepare(FINISH).bind("prepared", now(), result.tokenId, contractId, operation).run();
    if (!finished.success || finished.meta.changes !== 1)
      throw new AccessCoordinationError("ACCESS_RECOVERY_REQUIRED");
    return { status: result.status, tokenId: result.tokenId };
  } catch (error) {
    if (claimed) {
      // A failed recovery update leaves the original claim in place.
      // Neither path releases the claim for another provider mutation.
      try {
        await db.prepare(FINISH).bind("recovery_required", now(), null, contractId, operation).run();
      } catch { /* deliberately preserve the durable running claim */ }
      throw new AccessCoordinationError("ACCESS_RECOVERY_REQUIRED");
    }
    if (error instanceof AccessCoordinationError) throw error;
    throw new AccessCoordinationError("ACCESS_COORDINATION_UNAVAILABLE");
  }
}
