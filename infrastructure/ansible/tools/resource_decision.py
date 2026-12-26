"""Read-only shadow decision; no reservation or execution side effects."""
from resource_admission import admit
from resource_placement import greedy, validate_jobs, verify

def plan(samples, policies, jobs, *, now_ns):
    if type(now_ns) is not int or now_ns<=0:
        raise ValueError("invalid clock")
    # Eligibility refers to the policy inventory, not merely to nodes with a
    # usable sample. Validate requests before filtering out unavailable nodes.
    if not isinstance(samples,dict) or not isinstance(policies,dict) or not isinstance(jobs,list):
        raise ValueError("invalid problem")
    if len(samples)>100 or len(policies)>100 or any(not isinstance(n,str) or not n for n in policies):
        raise ValueError("invalid node inventory")
    validate_jobs(policies,jobs)
    candidates=[]
    for job in jobs:
        declared=job["memory"]
        predicted=job.get("predicted_bytes")
        if predicted is not None and (type(predicted) is not int or not 0<=predicted<=10**12):
            raise ValueError("invalid predicted memory")
        candidates.append(dict(job,memory=max(declared,predicted or 0)))
    capacities={}
    for node,sample in samples.items():
        if node not in policies:
            continue  # Observations cannot authorize an unconfigured node.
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
    candidates=[dict(j,eligible=[n for n in j["eligible"] if n in capacities])
                for j in candidates]
    placement=greedy(capacities,candidates) if capacities else {}
    if capacities:
        verify(capacities,candidates,placement)
    return {"mode":"shadow","execution_authorized":False,
            "placement":placement,"deferred":[j["id"] for j in candidates if j["id"] not in placement],
            "capacity_bytes":capacities}
