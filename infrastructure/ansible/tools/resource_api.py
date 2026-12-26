"""Versioned JSON boundary for shadow planning. No listener or authentication.

Use an independently supplied clock. The caller is responsible for trusted
observations, budget provenance and policy. Never publish this as a live API
before authentication, isolation, quotas, and deployment review.
"""
import hashlib
import json
import math
import sqlite3

from resource_joint_shadow import simulate, simulate_alternatives

MAX_BODY_BYTES = 1024 * 1024
MAX_SAFE = 2**53 - 1
MAX_NODES = 100
MAX_JOBS = 500
_SAMPLE_FIELDS = {"observed_ms", "available_bytes", "disk_free_bytes", "memory_psi", "cpu_psi", "io_psi"}
_POLICY_FIELDS = {"reserve_bytes", "min_disk_bytes", "max_age_seconds", "max_memory_psi", "max_cpu_psi", "max_io_psi"}
_JOB_FIELDS = {"id", "memory", "priority", "eligible"}
_CAP_FIELDS = {"cap_minor", "evidence_id", "observed_ms", "expires_ms"}
_COST_FIELDS = {"budget_id", "node_id", "cost_minor", "evidence_id", "observed_ms", "expires_ms"}


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result


def _constant(_):
    raise ValueError("non-finite JSON number")


def _obj(value, required, optional=()):
    if not isinstance(value, dict) or not required <= set(value) <= required | set(optional):
        raise ValueError("invalid object")
    return value


def _int(x, lo=0, hi=MAX_SAFE):
    if type(x) is not int or not lo <= x <= hi:
        raise ValueError("invalid integer")
    return x


def _number(x, lo=0, hi=MAX_SAFE):
    if type(x) not in (int, float) or not math.isfinite(x) or not lo <= x <= hi:
        raise ValueError("invalid number")
    return x


def _id(x, limit=128):
    if not isinstance(x, str) or not 0 < len(x) <= limit or x != x.strip() or any(ord(c)<32 or 0xD800<=ord(c)<=0xDFFF for c in x):
        raise ValueError("invalid identity")
    return x


def _mapping(x, limit):
    if not isinstance(x, dict) or len(x) > limit:
        raise ValueError("invalid mapping")
    for key in x:
        _id(key)
    return x


def _evidence(value, fields, amount):
    _obj(value,fields)
    _int(value[amount])
    _id(value["evidence_id"],256)
    start,end=_int(value["observed_ms"]),_int(value["expires_ms"])
    if start>=end:
        raise ValueError("invalid evidence interval")
    if amount=="cost_minor":
        _id(value["node_id"])
        _id(value["budget_id"])


def _parse(request):
    _obj(request, {"api_version","samples","policies","jobs","envelope"})
    if type(request["api_version"]) is not int or request["api_version"]!=1:
        raise ValueError("unsupported version")
    samples={}
    for node,sample in _mapping(request["samples"],MAX_NODES).items():
        _obj(sample,_SAMPLE_FIELDS)
        for k in ("available_bytes","disk_free_bytes"):
            _int(sample[k],0,10**12)
        for k in ("memory_psi","cpu_psi","io_psi"):
            _number(sample[k],0,100)
        observed=_int(sample["observed_ms"],1)
        samples[node]={k:v for k,v in sample.items() if k!="observed_ms"}
        samples[node]["observed_ns"]=observed*1_000_000
    policies=_mapping(request["policies"],MAX_NODES)
    for p in policies.values():
        _obj(p,_POLICY_FIELDS)
        for k in ("reserve_bytes","min_disk_bytes"):
            _int(p[k],0,10**12)
        for k in ("max_memory_psi","max_cpu_psi","max_io_psi"):
            _number(p[k],0,100)
        _number(p["max_age_seconds"],0,86400)
    jobs=request["jobs"]
    if not isinstance(jobs,list) or len(jobs)>MAX_JOBS:
        raise ValueError("invalid jobs")
    for job in jobs:
        _obj(job,_JOB_FIELDS,{"predicted_bytes"})
        _id(job["id"])
        _int(job["memory"],1,10**12)
        _int(job["priority"],1,100)
        if "predicted_bytes" in job:
            _int(job["predicted_bytes"],0,10**12)
        if not isinstance(job["eligible"],list) or len(job["eligible"])>MAX_NODES:
            raise ValueError("invalid eligibility")
        for node in job["eligible"]:
            _id(node)
    env=request["envelope"]
    if not isinstance(env,dict) or type(env.get("version")) is not int or env["version"] not in (1,2):
        raise ValueError("invalid envelope version")
    field="costs" if env["version"]==1 else "cost_options"
    _obj(env,{"version","mode","execution_authorized","budget_caps",field},{"rejected"})
    if env["mode"]!="shadow" or env["execution_authorized"] is not False:
        raise ValueError("invalid envelope authority")
    caps=_mapping(env["budget_caps"],MAX_JOBS)
    for cap in caps.values():
        _evidence(cap,_CAP_FIELDS,"cap_minor")
    estimates=_mapping(env[field],MAX_JOBS)
    for value in estimates.values():
        choices=[value] if field=="costs" else value
        if not isinstance(choices,list) or not 1<=len(choices)<=MAX_NODES:
            raise ValueError("invalid alternatives")
        for quote in choices:
            _evidence(quote,_COST_FIELDS,"cost_minor")
    if field=="costs":
        return samples,policies,jobs,simulate,{"costs":estimates,"budget_caps":caps}
    return samples,policies,jobs,simulate_alternatives,{"cost_options":estimates,"budget_caps":caps}


def _error(status, code):
    return status,{"api_version":1,"mode":"shadow","execution_authorized":False,"error":code}


def handle_plan(body, *, now_ms):
    """Handle a UTF-8 JSON body without I/O or side effects outside in-memory simulation.

    Return (HTTP-like status, JSON-compatible object). No raw input or exception
    is echoed on error. A future transport must provide the independent clock.
    """
    try:
        _int(now_ms,1)
    except ValueError:
        return _error(500,"invalid_server_clock")
    if not isinstance(body,bytes):
        return _error(400,"invalid_request")
    if len(body)>MAX_BODY_BYTES:
        return _error(413,"request_too_large")
    try:
        request=json.loads(body.decode("utf-8"),object_pairs_hook=_unique_pairs,parse_constant=_constant)
        samples,policies,jobs,planner,kwargs=_parse(request)
        result=planner(samples,policies,jobs,now_ns=now_ms*1_000_000,**kwargs)
        digest=hashlib.sha256(json.dumps(request,sort_keys=True,ensure_ascii=True,separators=(",",":"),allow_nan=False).encode("ascii")).hexdigest()
        return 200,{"api_version":1,"request_digest":digest,"evaluated_ms":now_ms,**result}
    except (ValueError,TypeError,KeyError,OverflowError,RecursionError,UnicodeError):
        return _error(400,"invalid_request")
    except sqlite3.Error:
        return _error(503,"shadow_ledger_unavailable")
