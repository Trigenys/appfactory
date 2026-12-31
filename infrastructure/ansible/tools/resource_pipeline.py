"""Unified history + fair queue + FinOps shadow recommendation.

Caller owns trusted scope bindings, clock, policy, evidence and queue.
No dispatch, settlement, network or changes to the caller's history/queue.
"""
from resource_learning import prepare_from_history
from resource_queue import ranked_jobs
from resource_joint_shadow import simulate_alternatives


def recommend_from_history(db,tenant,queue,bindings,policies,*,now_ns,max_age_ns,
                           cost_options,budget_caps,window=50,minimum=10,quantile=.95,
                           allow_declared_only=False):
    jobs,rank=ranked_jobs(queue,now_ns=now_ns)
    ids={j["id"] for j in jobs}
    if not isinstance(bindings,dict) or set(bindings)!=ids:
        raise ValueError("missing or unexpected workload binding")
    scoped=[]
    for job in jobs:
        binding=bindings[job["id"]]
        if not isinstance(binding,dict) or set(binding)!={"tenant","workload","profile"} or binding["tenant"]!=tenant:
            raise ValueError("invalid tenant binding")
        if job["predicted_bytes"]!=0:
            raise ValueError("untrusted queued prediction")
        scoped.append(dict({k:v for k,v in job.items() if k!="predicted_bytes"},**binding))
    prepared=prepare_from_history(db,tenant,policies,scoped,now_ns=now_ns,max_age_ns=max_age_ns,
        window=window,minimum=minimum,quantile=quantile,allow_declared_only=allow_declared_only)
    admitted={j["id"]:j for j in prepared["jobs"]}
    blocked=prepared["deferred_learning"]
    # Keep blocked jobs in validation scope, but remove every eligible node;
    # the joint ledger can never reserve them. Validate even their cost input.
    candidates=[admitted.get(j["id"],dict(j,eligible=[])) for j in scoped]
    result=simulate_alternatives(prepared["samples"],policies,candidates,now_ns=now_ns,
                                 cost_options=cost_options,budget_caps=budget_caps)
    for key,state in blocked.items():
        if key in result["placement"]:
            raise RuntimeError("learning gate bypass")
        result["reasons"][key]="learning-"+state
        result["rejected_options"].pop(key,None)
    result["reasons"]=dict(sorted(result["reasons"].items()))
    return dict(result,queue_order=[r["id"] for r in rank],queue_rank=rank,
                learning=prepared["learning"],deferred_learning=blocked,
                allow_declared_only=allow_declared_only,execution_authorized=False)
