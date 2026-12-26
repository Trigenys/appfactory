# IRO — shadow planning API v1

Status: experimental, local function boundary only. No HTTP listener, dispatch endpoint, credentials, production authorization or network integration has been created.

## Interface

`resource_api.handle_plan(body: bytes, *, now_ms: int)` accepts UTF-8 JSON and returns an HTTP-like status and JSON-compatible response. Future HTTP mapping: `POST /v1/shadow/plan`. The trusted transport, not the request body, supplies the current time in integer Unix milliseconds. Observations also use milliseconds at this boundary; conversion to Python nanoseconds is exact.

Request schema:
- `api_version`: integer 1.
- `samples`: map of node ID to `observed_ms`, `available_bytes`, `disk_free_bytes`, and memory/cpu/io PSI percentages.
- `policies`: map of node ID to `reserve_bytes`, `min_disk_bytes`, `max_age_seconds`, `max_memory_psi`, `max_cpu_psi`, `max_io_psi`.
- `jobs`: array of `id`, `memory`, `priority`, `eligible`, optionally `predicted_bytes`.
- `envelope`: the v1 `compileEnvelope` or v2 `compileAlternatives` output (shadow, execution_authorized false). Rejected estimates are informational; only explicitly accepted cost evidence is considered.

Success: 200, API version, stable canonical request digest, evaluation timestamp, placement, deferrals/reasons, capacity, simulated reservations, evidence IDs and reserved integer cost totals. v2 also reports rejected node alternatives. The digest is for correlation, not authentication or an external execution idempotency key. Re-evaluation at a different time can yield a different result.

Errors: 400 invalid request; 413 oversized body; 500 invalid supplied server clock; 503 unavailable shadow ledger. Error bodies omit input values and exception internals and always mark execution_authorized false. Unexpected implementation failures should be handled by a future transport's generic 500 path.

Limits: 1 MiB body, 100 nodes, 500 jobs, 100 alternatives per job; positive job memory and 1..100 priority, byte values up to 10^12, PSI 0..100, observation staleness policy up to 24 h. Integers passed from JavaScript must be exactly representable (up to 2^53−1). Duplicate JSON keys, nonfinite numbers, unknown fields, unsupported versions and any claimed execution authority are rejected. The service must never expose arbitrary caller-supplied policies or claims as trusted authority.

## RAIDER

Use the existing pure planner and FinOps envelope rather than duplicating scheduling. [FastAPI](https://github.com/fastapi/fastapi) is an adoption candidate for a future versioned ASGI transport, subject to existing platform conventions, dependency/license/security and footprint review. No new dependency is needed for this testable boundary. Do not expose a listener before independently verified identity, role and tenant isolation, server-side host registry/policy/evidence lookup, request/rate limits, private audit logging, authorization and deployment review. R25–R27 remain separately testable; queue/learning/reconciliation do not mutate state via this API. A successful shadow recommendation cannot authorize dispatch, settlement, purchases or host mutations.
