"""Shadow placement over pre-authorized node capacities; no execution."""
def validate(nodes,jobs):
    if not nodes or len(nodes)>100 or len(jobs)>500:
        raise ValueError("invalid problem size")
    for n,c in nodes.items():
        if not isinstance(n,str) or not n or type(c) is not int or not 0<=c<=10**12:
            raise ValueError("invalid node")
    validate_jobs(nodes,jobs)

def validate_jobs(nodes,jobs):
    """Validate original requests even when zero nodes are currently admissible."""
    if len(jobs)>500:
        raise ValueError("invalid problem size")
    for j in jobs:
        if not isinstance(j,dict) or not isinstance(j.get("id"),str) or not j["id"].strip() or type(j.get("memory")) is not int or not 0<j["memory"]<=10**12 or type(j.get("priority")) is not int or not 1<=j["priority"]<=100:
            raise ValueError("invalid job")
        eligible=j.get("eligible")
        if not isinstance(eligible,list) or any(not isinstance(n,str) or n not in nodes for n in eligible) or len(set(eligible))!=len(eligible):
            raise ValueError("invalid eligibility")
    if len({j["id"] for j in jobs})!=len(jobs):
        raise ValueError("duplicate job")

def verify(nodes,jobs,placement):
    validate(nodes,jobs)
    remaining=dict(nodes)
    by_id={j["id"]:j for j in jobs}
    score=0
    for job,node in placement.items():
        j=by_id[job]
        if node not in j["eligible"]:
            raise ValueError("ineligible placement")
        remaining[node]-=j["memory"]
        if remaining[node]<0:
            raise ValueError("capacity exceeded")
        score+=j["priority"]
    return score

def greedy(nodes,jobs):
    validate(nodes,jobs)
    remaining=dict(nodes)
    result={}
    for j in sorted(jobs,key=lambda j:(-j["priority"],-j["memory"],j["id"])):
        candidates=[n for n in j["eligible"] if remaining[n]>=j["memory"]]
        if candidates:
            n=min(candidates,key=lambda n:(remaining[n]-j["memory"],n))
            result[j["id"]]=n
            remaining[n]-=j["memory"]
    return result

def optimize(nodes,jobs):
    from ortools.sat.python import cp_model
    validate(nodes,jobs)
    baseline=greedy(nodes,jobs)
    model=cp_model.CpModel()
    x={(i,n):model.new_bool_var(f"x_{i}_{k}") for i,j in enumerate(jobs) for k,n in enumerate(j["eligible"])}
    for i,j in enumerate(jobs):
        model.add(sum(x[i,n] for n in j["eligible"])<=1)
    for n,capacity in nodes.items():
        model.add(sum(j["memory"]*x[i,n] for i,j in enumerate(jobs) if (i,n) in x)<=capacity)
    model.maximize(sum(jobs[i]["priority"]*v for (i,n),v in x.items()))
    solver=cp_model.CpSolver()
    solver.parameters.max_time_in_seconds=2
    solver.parameters.num_search_workers=1
    status=solver.solve(model)
    if status not in (cp_model.OPTIMAL,cp_model.FEASIBLE):
        return baseline,"greedy-fallback"
    result={jobs[i]["id"]:n for (i,n),v in x.items() if solver.value(v)}
    if verify(nodes,jobs,result)<verify(nodes,jobs,baseline):
        return baseline,"greedy-fallback"
    return result,solver.status_name(status)
