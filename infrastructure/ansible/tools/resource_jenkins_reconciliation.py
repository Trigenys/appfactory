"""Conservative shadow reconciliation; no reservation or executor mutations.

Jenkins authenticates a claim, not termination. Independent process and cost
authorities must attest the same assigned attempt/scope. Even then the result
is only a settlement candidate. Secrets are privately provisioned by callers.
"""
import hashlib
import hmac
import json
import re
import unicodedata

from resource_jenkins_evidence import request_id, verify_and_record

_MAX = 2**53 - 1
_FIELDS = {"version", "kind", "authority_id", "request_id", "agent_id", "scope_id",
           "observed_ms", "evidence_id", "status"}
_COST_FIELDS = {"budget_id", "actual_minor"}
_DOMAIN = b"trigenys/iro/jenkins-reconciliation/v1\0"


def _identity(value, maximum=128):
    return (isinstance(value, str) and 0 < len(value) <= maximum
            and value == value.strip()
            and not any(unicodedata.category(ch).startswith("C") for ch in value))


def _integer(value, minimum=0):
    return type(value) is int and minimum <= value <= _MAX


def _key_material(key):
    if not isinstance(key, bytes) or not 32 <= len(key) <= 1024:
        raise ValueError("invalid independent authority credential")
    normalized = hashlib.sha256(key).digest() if len(key) > 64 else key
    return normalized.ljust(64, b"\0")


def _payload(evidence):
    return _DOMAIN + json.dumps(evidence, sort_keys=True, ensure_ascii=True,
                                separators=(",", ":"), allow_nan=False).encode("ascii")


def _validate(evidence):
    if not isinstance(evidence, dict) or not isinstance(evidence.get("kind"), str):
        raise ValueError("invalid independent evidence")
    kind = evidence["kind"]
    if kind not in {"process", "cost"}:
        raise ValueError("invalid independent evidence kind")
    if set(evidence) != (_FIELDS | _COST_FIELDS if kind == "cost" else _FIELDS):
        raise ValueError("invalid independent evidence fields")
    if type(evidence["version"]) is not int or evidence["version"] != 1:
        raise ValueError("invalid independent evidence version")
    if any(not _identity(evidence[k]) for k in ("authority_id", "request_id", "agent_id",
                                               "scope_id", "evidence_id")):
        raise ValueError("invalid independent evidence identity")
    if not _integer(evidence["observed_ms"], 1) or not isinstance(evidence["status"], str):
        raise ValueError("invalid independent evidence observation")
    if kind == "process":
        if evidence["status"] not in {"scope-terminated", "running", "unknown"}:
            raise ValueError("invalid process evidence status")
    else:
        if not _identity(evidence["budget_id"]) or evidence["status"] not in {"final", "pending", "unknown"}:
            raise ValueError("invalid cost evidence scope")
        actual = evidence["actual_minor"]
        if evidence["status"] == "final":
            if not _integer(actual):
                raise ValueError("invalid actual minor amount")
        elif actual is not None:
            raise ValueError("non-final cost must not declare actual amount")


def sign_evidence(evidence, key):
    """Sign an independent assertion; producer/fixture helper only."""
    _validate(evidence)
    _key_material(key)
    return dict(evidence, signature=hmac.new(key, _payload(evidence), hashlib.sha256).hexdigest())


def _verify(evidence, key, *, kind, authority, request, agent, scope, budget, earliest, now, max_age):
    if not isinstance(evidence, dict) or "signature" not in evidence:
        raise ValueError("invalid signed independent evidence")
    record = {k: v for k, v in evidence.items() if k != "signature"}
    _validate(record)
    if (record["kind"], record["authority_id"], record["request_id"],
            record["agent_id"], record["scope_id"]) != (kind, authority, request, agent, scope):
        raise ValueError("independent evidence binding mismatch")
    if kind == "cost" and record["budget_id"] != budget:
        raise ValueError("independent cost budget mismatch")
    signature = evidence["signature"]
    if (not isinstance(signature, str) or not re.fullmatch(r"[0-9a-f]{64}", signature)
            or not hmac.compare_digest(signature, hmac.new(key, _payload(record), hashlib.sha256).hexdigest())):
        raise ValueError("invalid independent evidence authentication")
    if not earliest <= record["observed_ms"] <= now or now - record["observed_ms"] > max_age:
        raise ValueError("independent evidence outside reconciliation freshness")
    return record


def reconcile(db, claim, *, keys, expected_run, expected_agent_id, expected_scope_id,
              expected_budget_id, process_authority_id, process_key, cost_authority_id, cost_key,
              now_ms, max_age_ms, process_evidence=None, cost_evidence=None):
    """Reconcile without authorizing release/dispatch or settling a ledger.

    All expected identities and keys must come from independently trusted
    configuration/correlation, not the incoming envelopes. The scope ID must
    identify this whole isolated execution generation, never a reusable PID.
    A process authority attests a scope has terminated (including descendants);
    a distinct cost authority supplies final actual cost for the exact budget.
    Both observations must be current and at or after the Jenkins claim.
    The only database write is R21's isolated shadow replay ledger.
    """
    request = request_id(expected_run)
    if any(not _identity(v) for v in (expected_agent_id, expected_scope_id, expected_budget_id,
                                      process_authority_id, cost_authority_id)):
        raise ValueError("invalid independent binding")
    authorities = {process_authority_id, cost_authority_id}
    if len(authorities) != 2 or authorities & {expected_agent_id, expected_run["controller_id"]}:
        raise ValueError("independent authorities required")
    if not isinstance(keys, dict) or len(keys) > 1000:
        raise ValueError("invalid Jenkins credentials")
    process_material, cost_material = _key_material(process_key), _key_material(cost_key)
    if process_material == cost_material or {process_material, cost_material} & {_key_material(k) for k in keys.values()}:
        raise ValueError("independent authority credentials required")

    verdict = verify_and_record(db, claim, keys=keys, expected_run=expected_run,
                                expected_agent_id=expected_agent_id, now_ms=now_ms,
                                max_age_ms=max_age_ms)
    result = dict(mode="shadow", request_id=request, claim_authenticated=True,
                  claim_replayed=verdict["replayed"], release_authorized=False,
                  execution_authorized=False, settlement_authorized=False,
                  settlement_candidate=None)
    if not verdict["terminal_claim"]:
        return dict(result, status="blocked", reason="no-terminal-claim")

    # Verify any supplied proof before evaluating readiness. A forged or
    # conflicting proof is never silently accepted as a partial observation.
    binding = dict(request=request, agent=expected_agent_id, scope=expected_scope_id,
                   budget=expected_budget_id, earliest=verdict["observed_ms"], now=now_ms,
                   max_age=max_age_ms)
    process = (_verify(process_evidence, process_key, kind="process",
                       authority=process_authority_id, **binding) if process_evidence is not None else None)
    cost = (_verify(cost_evidence, cost_key, kind="cost",
                    authority=cost_authority_id, **binding) if cost_evidence is not None else None)
    if process is None:
        return dict(result, status="blocked", reason="process-evidence-missing")
    if process["status"] != "scope-terminated":
        return dict(result, status="blocked", reason="scope-not-proven-terminated")
    if cost is None:
        return dict(result, status="blocked", reason="cost-evidence-missing")
    if cost["status"] != "final":
        return dict(result, status="blocked", reason="cost-not-final")

    candidate = dict(request_id=request, agent_id=expected_agent_id, scope_id=expected_scope_id,
                     budget_id=expected_budget_id, actual_minor=cost["actual_minor"],
                     claim_evidence_ref=verdict["evidence_ref"], claim_event_id=claim["event_id"],
                     claim_source=verdict["source"], claim_actor_id=verdict["actor_id"],
                     claim_observed_ms=verdict["observed_ms"],
                     process_evidence_id=process["evidence_id"], process_authority_id=process_authority_id,
                     process_observed_ms=process["observed_ms"], cost_evidence_id=cost["evidence_id"],
                     cost_authority_id=cost_authority_id, cost_observed_ms=cost["observed_ms"])
    return dict(result, status="candidate", reason="independent-evidence-correlated",
                settlement_candidate=candidate)
