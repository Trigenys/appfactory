"""Bounded deterministic shadow admission queue; no dispatch or persisted authority.

State is JSON-compatible and caller-owned; functions never mutate it or write
files. Exact submissions and retirements are idempotent within one queue epoch.
Retired IDs remain as tombstones: when record capacity is exhausted, fail
closed instead of silently dropping replay history.
"""
from resource_joint_shadow import simulate_alternatives
from resource_placement import validate_jobs

_MAX = 2**53-1
_JOB_KEYS = {"id","memory","priority","eligible","predicted_bytes"}
_STATE_KEYS = {"version","max_active","max_records","aging_ms","last_ms","items"}
_ITEM_KEYS = {"job","enqueued_ms","state","retired_ms","reason"}


def _clock(value):
    if type(value) is not int or not 0 <= value <= _MAX:
        raise ValueError("invalid clock")


def _identity(value):
    return isinstance(value,str) and bool(value) and value==value.strip() and len(value)<=128


def _job(raw):
    if not isinstance(raw,dict) or set(raw)-_JOB_KEYS or not _identity(raw.get("id")):
        raise ValueError("invalid queued job")
    eligible=raw.get("eligible")
    if not isinstance(eligible,list) or len(eligible)>100 or any(not _identity(n) for n in eligible):
        raise ValueError("invalid eligibility")
    validate_jobs(dict.fromkeys(eligible,0),[raw])
    predicted=raw.get("predicted_bytes")
    if predicted is not None and (type(predicted) is not int or not 0<=predicted<=10**12):
        raise ValueError("invalid predicted memory")
    return dict(id=raw["id"],memory=raw["memory"],priority=raw["priority"],
                eligible=sorted(eligible),predicted_bytes=predicted or 0)


def new_queue(*, max_active=100,max_records=500,aging_ms=60_000):
    """Max 100 active jobs maps rank injectively onto planner priorities 1..100."""
    if type(max_active) is not int or type(max_records) is not int or not 1<=max_active<=100 or not max_active<=max_records<=500:
        raise ValueError("invalid queue bounds")
    if type(aging_ms) is not int or not 1<=aging_ms<=_MAX:
        raise ValueError("invalid aging step")
    return dict(version=1,max_active=max_active,max_records=max_records,
                aging_ms=aging_ms,last_ms=0,items={})


def _checked(raw):
    if not isinstance(raw,dict) or set(raw)!=_STATE_KEYS or type(raw["version"]) is not int or raw["version"]!=1:
        raise ValueError("invalid queue state")
    state=new_queue(max_active=raw["max_active"],max_records=raw["max_records"],aging_ms=raw["aging_ms"])
    _clock(raw["last_ms"])
    items=raw["items"]
    if not isinstance(items,dict) or len(items)>state["max_records"]:
        raise ValueError("invalid queue records")
    active=last=0
    for key,item in items.items():
        if not isinstance(item,dict) or set(item)!=_ITEM_KEYS:
            raise ValueError("invalid queue record")
        job=_job(item["job"])
        if key!=job["id"]:
            raise ValueError("queue identity mismatch")
        submitted=item["enqueued_ms"]
        _clock(submitted)
        last=max(last,submitted)
        if item["state"]=="queued":
            if item["retired_ms"] is not None or item["reason"] is not None:
                raise ValueError("invalid queued record")
            active+=1
        elif item["state"]=="retired":
            _clock(item["retired_ms"])
            if item["retired_ms"]<submitted or item["reason"] not in ("cancelled","reviewed"):
                raise ValueError("invalid retirement")
            last=max(last,item["retired_ms"])
        else:
            raise ValueError("invalid record state")
        state["items"][key]=dict(item,job=job)
    if active>state["max_active"] or raw["last_ms"]!=last:
        raise ValueError("invalid queue bounds or clock")
    state["last_ms"]=last
    return state


def enqueue(queue,job,*,enqueued_ms):
    """Exact replay includes immutable submission timestamp and normalized job."""
    state=_checked(queue)
    job=_job(job)
    _clock(enqueued_ms)
    old=state["items"].get(job["id"])
    if old is not None:
        if old["job"]!=job or old["enqueued_ms"]!=enqueued_ms:
            raise ValueError("conflicting queue replay")
        return state,"existing"
    if enqueued_ms<state["last_ms"]:
        raise ValueError("clock regression")
    if len(state["items"])>=state["max_records"]:
        return state,"history-full"
    if sum(item["state"]=="queued" for item in state["items"].values())>=state["max_active"]:
        return state,"queue-full"
    state["items"][job["id"]]=dict(job=job,enqueued_ms=enqueued_ms,state="queued",
                                    retired_ms=None,reason=None)
    state["last_ms"]=enqueued_ms
    return state,"queued"


def retire(queue,request_id,*,retired_ms,reason):
    """Explicit shadow acknowledgement or cancellation, not a dispatch event."""
    state=_checked(queue)
    _clock(retired_ms)
    if not _identity(request_id) or reason not in ("cancelled","reviewed"):
        raise ValueError("invalid retirement")
    old=state["items"].get(request_id)
    if old is None:
        raise ValueError("unknown queue request")
    if old["state"]=="retired":
        if (old["retired_ms"],old["reason"])!=(retired_ms,reason):
            raise ValueError("conflicting retirement replay")
        return state,"existing"
    if retired_ms<state["last_ms"]:
        raise ValueError("clock regression")
    state["items"][request_id]=dict(old,state="retired",retired_ms=retired_ms,reason=reason)
    state["last_ms"]=retired_ms
    return state,"retired"


def _rank_checked(state,now_ms):
    _clock(now_ms)
    if now_ms<state["last_ms"]:
        raise ValueError("clock regression")
    ordered=[]
    for item in state["items"].values():
        if item["state"]!="queued":
            continue
        job=item["job"]
        wait=now_ms-item["enqueued_ms"]
        effective=min(100,job["priority"]+wait//state["aging_ms"])
        ordered.append(dict(id=job["id"],base_priority=job["priority"],effective_priority=effective,
                            enqueued_ms=item["enqueued_ms"],wait_ms=wait))
    return sorted(ordered,key=lambda r:(-r["effective_priority"],r["enqueued_ms"],r["id"]))


def rank(queue,*,now_ms):
    """Age boost saturates at 100; older requests win ties, then stable ID."""
    return _rank_checked(_checked(queue),now_ms)


def ranked_jobs(queue, *, now_ns):
    """Return normalized active jobs and ranks from a single validated queue snapshot."""
    state=_checked(queue)
    if type(now_ns) is not int or now_ns<=0:
        raise ValueError("invalid clock")
    ordered=_rank_checked(state,now_ns//1_000_000)
    # Distinct synthetic priorities preserve the independent queue rank even
    # when the planner would otherwise break priority ties by memory size.
    jobs=[dict(state["items"][record["id"]]["job"],priority=100-index)
          for index,record in enumerate(ordered)]
    return jobs,ordered


def recommend(queue,samples,policies,*,now_ns,cost_options,budget_caps):
    """Rank then use the joint planner; no queue mutation or dispatch."""
    jobs,ordered=ranked_jobs(queue,now_ns=now_ns)
    decision=simulate_alternatives(samples,policies,jobs,now_ns=now_ns,
                                    cost_options=cost_options,budget_caps=budget_caps)
    return dict(decision,queue_order=[record["id"] for record in ordered],
                queue_rank=ordered,execution_authorized=False)
