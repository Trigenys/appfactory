"""Read-only shadow decision; no reservation or execution side effects."""
import math
from resource_admission import admit
from resource_placement import greedy, verify

def plan(samples, policies, jobs, *, now_ns):
    if type(now_ns) is not int or now_ns<=0:
        raise ValueError("invalid clock")
    capacities={}
    for node,sample in samples.items():
        policy=policies[node]
        observed=sample["observed_ns"]
        if type(observed) is not int or not 0<observed<=now_ns:
            continue
        current=dict(sample,age_seconds=(now_ns-observed)/1e9)
        for key in ("available_bytes","disk_free_bytes"):
            if type(current[key]) is not int:
                raise ValueError("invalid byte count")
        reserve=policy["reserve_bytes"]
        if type(reserve) is not int or reserve<0:
            raise ValueError("invalid reserve")
        if any(not 0<=current[k]<=100 for k in ("memory_psi","cpu_psi","io_psi")):
            continue
        if admit(current,policy,1)[0]:
            capacities[node]=current["available_bytes"]-reserve
    candidates=[]
    for job in jobs:
        declared=job["memory"]
        predicted=job.get("predicted_bytes")
        if type(declared) is not int or declared<=0:
            raise ValueError("invalid declared memory")
        if predicted is not None and (type(predicted) is not int or predicted<0):
            raise ValueError("invalid predicted memory")
        candidates.append(dict(job,memory=max(declared,predicted or 0),
            eligible=[n for n in job["eligible"] if n in capacities]))
    # Validate identities even when no nodes pass admission.
    if len({j["id"] for j in candidates})!=len(candidates):
        raise ValueError("duplicate job")
    placement=greedy(capacities,candidates) if capacities else {}
    if capacities:
        verify(capacities,candidates,placement)
    return {"mode":"shadow","execution_authorized":False,
            "placement":placement,"deferred":[j["id"] for j in candidates if j["id"] not in placement],
            "capacity_bytes":capacities}
