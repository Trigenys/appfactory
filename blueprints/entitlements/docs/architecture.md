# Architecture

## Boundary

The Entitlement Service answers one product question: **is this subject entitled to this product feature right now?**

It owns plan-feature grants, subscriptions, device activations and entitlement audit events. It does not own authentication, payment collection or application business logic.

## Trust model

- Product backends call `/v1/entitlements/check` with `SERVICE_API_KEY`.
- Admin/billing automation changes catalog and subscriptions with `ADMIN_API_KEY`.
- Desktop/mobile clients must never embed either server secret.
- Offline clients receive Ed25519-signed grants, short-lived by default. Clients verify with the public key; only the service holds the private key.
- UI checks are convenience only. Protected backend operations must evaluate entitlements server-side.

## Storage

MVP uses Cloudflare D1 behind the Worker binding `DB`. SQL is isolated to the service boundary so the persistence layer can be moved later without changing consumer-facing entitlement contracts.

## Offline grants

`POST /v1/offline-grants/issue` signs a compact `base64url(payload).base64url(signature)` grant. Standard maximum TTL is seven days and is also capped by subscription expiry. Device identifiers are recorded for activation visibility, not treated as unforgeable hardware identity.

## Delivery

AppFactory owns infrastructure bootstrap for this preset:

```text
GitHub repository
      ↓
D1 database
      ↓
wrangler.jsonc receives real database UUID
      ↓
Cloudflare Worker bootstrap
      ↓
native Workers Builds connection
      ↓
npm run d1:migrate:remote
      ↓
wrangler deploy
```

Wrangler remains the migration authority so the service keeps Cloudflare's native `d1_migrations` bookkeeping. AppFactory does not implement a parallel SQL migration tracker.

Runtime product secrets are deliberately outside automatic generation. They are configured after infrastructure bootstrap and remain Worker secrets.


## Extended organization offline issuance (opt-in)

`POST /v1/admin/offline-grants/issue` uses the same issuer, Ed25519 key, v1 payload, compact two-part signature format and public-key verification contract. This is not a JWS/ES256 issuer. The standard endpoint remains limited to seven days. The new endpoint is disabled unless the operator explicitly sets `EXTENDED_OFFLINE_GRANTS_ENABLED=true` after security and commercial review; distinct admin and service credentials are required. Never place these credentials on clients. Each extended issuance is an explicit admin authorization (approvalReference references the approved internal decision; it is not an independently verified approval service). No long issuance through the service key.

Request: subjectType=organization, subjectId, productKey, deviceId, integer ttlSeconds > 604800 and <= 31622400 (366 days), approvalReference (nonempty internal reference, no PII). An active, dated organization subscription is mandatory; trialing, canceled, indefinite or invalid UTC dates and empty catalogs are rejected. Expiration is min(issue time + requested TTL, subscription end). Issue one grant per authorized installation using the same device identifier contract. Future policy/approval automation may reuse this endpoint only from trusted infrastructure. No automatic renewal or grace period is implied.

Before returning the signed grant, transactionally register activation and record the issuance audit (jti, device, approval reference, duration, expiry, plan). Guard both writes against changes to subscription scope/status/start/end/plan and exact catalog snapshot; refuse if no write committed. D1 batch is atomic: https://developers.cloudflare.com/d1/worker-api/d1-database/ (verified 2026-12-01). No schema migration is needed. No grant token/private key in audit. Retries may issue a new jti and audit event; do not claim idempotent issuance or exactly-once. Device label is not cryptographic proof of hardware possession. Long-lived offline credentials cannot be revoked immediately on disconnected devices; revocation on reconnect, trust/key rotation and secure storage are client rollout requirements, not implemented here. Client must validate signature, issuer/product/subject/device, dates and feature scopes, and preserve read/export of existing work after expiry according to product policy. USB delivery is a product/operator transport for the signed grant, not a new signer. Client verification on Windows/C#/JS and actual D1 staging remain required before enabling the flag.

Tests: `npm test` (Node >=22.13, isolated SQLite adapter and ephemeral Ed25519 keys); cases cover authorization, expiry, legacy cap, signatures, rollback and stale subscription/catalog. No production network or real credentials.
