"""Manual synthetic challenger qualification. No admission or dispatch authority."""
import argparse
import hashlib
import itertools
import json
import os
import random
import resource
import signal
import subprocess
import sys
import time
from importlib.metadata import version
from pathlib import Path

GIB = 2**30
AS_LIMIT = 2 * GIB  # Linux virtual address-space cap, not an RSS target.
TIME_LIMIT = 15
SEEDS = (42, 87, 123)
PINS = {"river": "0.27.0", "ortools": "9.15.6755"}
SCENARIOS = {
    "rolling": ("stable", "drift", "spikes", "cold-start"),
    "greedy": ("oracle", "fragmented", "saturated"),
}
CHALLENGERS = {"rolling": "river", "greedy": "ortools"}


def fixture(kind, scenario, seed):
    rng = random.Random(seed)
    if kind in ("rolling", "river"):
        count = 8 if scenario == "cold-start" else 500
        return [
            int(GIB * (2 + rng.random() * .4
                       + (i * .005 if scenario == "drift" else 0)
                       + (2 if scenario == "spikes" and i % 17 == 0 else 0)))
            for i in range(count)
        ]
    if scenario == "oracle":
        return {"a": 6, "b": 4}, [
            dict(id="flex", memory=4, priority=10, eligible=["a", "b"]),
            dict(id="fixed", memory=4, priority=9, eligible=["b"]),
            dict(id="other", memory=2, priority=8, eligible=["a"]),
        ]
    nodes = {f"n{i:02}": rng.randrange(3, 10) * GIB for i in range(20)}
    jobs = [
        dict(id=f"job{i:03}", memory=rng.randrange(1, 5) * GIB,
             priority=rng.randrange(1, 101),
             eligible=sorted(rng.sample(list(nodes), 2 if scenario == "fragmented" else 10)))
        for i in range(100 if scenario == "fragmented" else 250)
    ]
    return nodes, jobs


def fingerprint(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def oracle(nodes, jobs):
    """Independent brute-force objective/constraint check on a tiny fixture only."""
    if len(jobs) > 6 or len(nodes) > 3:
        raise ValueError("oracle size exceeded")
    best = 0
    for destinations in itertools.product(*[[None, *j["eligible"]] for j in jobs]):
        used = dict.fromkeys(nodes, 0)
        score = 0
        for j, node in zip(jobs, destinations):
            if node is not None:
                used[node] += j["memory"]
                score += j["priority"]
        if all(used[n] <= nodes[n] for n in nodes):
            best = max(best, score)
    return best


def evaluate(kind, scenario, seed):
    data = fixture(kind, scenario, seed)
    if kind in PINS and version(kind) != PINS[kind]:
        raise ValueError("unqualified dependency version")
    if kind in ("rolling", "river"):
        from resource_prediction import RollingPeak, evaluate as predict
        if kind == "river":
            from resource_river import RiverPeak
            model = RiverPeak()
        else:
            model = RollingPeak()
        result = predict(data, model)
    else:
        from resource_placement import greedy, optimize, verify
        nodes, jobs = data
        if kind == "ortools":
            placement, status = optimize(nodes, jobs)
        else:
            placement, status = greedy(nodes, jobs), "greedy"
        result = dict(score=verify(nodes, jobs, placement), placed=len(placement), solver_status=status)
        if scenario == "oracle":
            result["oracle_score"] = oracle(nodes, jobs)
    return {"fixture_sha256": fingerprint(data), "metrics": result}


def worker(kind, scenario, seed):
    # Apply limits before imports of optional native packages. This Linux-only
    # harness is not a production sandbox and does not bound a whole service.
    resource.setrlimit(resource.RLIMIT_AS, (AS_LIMIT, AS_LIMIT))
    resource.setrlimit(resource.RLIMIT_CPU, (TIME_LIMIT, TIME_LIMIT))
    start = time.perf_counter()
    result = evaluate(kind, scenario, seed)
    return dict(result, compute_seconds=time.perf_counter() - start,
                peak_rss_kib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)


def run_child(command, timeout=TIME_LIMIT):
    start = time.perf_counter()
    env = dict(os.environ, OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1",
               MKL_NUM_THREADS="1", NUMEXPR_NUM_THREADS="1", PYTHONHASHSEED="0")
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True, start_new_session=True, env=env) as process:
        try:
            out, err = process.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.communicate()
            return dict(status="timeout", wall_seconds=time.perf_counter()-start, peak_rss_kib=None)
    report = dict(wall_seconds=time.perf_counter()-start)
    if process.returncode:
        return dict(report, status="worker-failed", exit_code=process.returncode,
                    peak_rss_kib=None, error=err[-1000:])
    try:
        result = json.loads(out)
        if not isinstance(result, dict):
            raise ValueError("invalid JSON")
        return dict(result, **report, status="ok")
    except (ValueError, TypeError):
        return dict(report, status="invalid-output", peak_rss_kib=None)


def run_case(kind, scenario, seed):
    return run_child([sys.executable, str(Path(__file__).resolve()), "--worker", kind,
                      "--scenario", scenario, "--seed", str(seed)])


def compare(baseline, challenger, kind, scenario):
    if baseline["status"] != "ok":
        return "baseline-failed", False
    if challenger["status"] != "ok":
        return "baseline-fallback", False
    if challenger.get("fixture_sha256") != baseline.get("fixture_sha256"):
        return "fixture-mismatch", False
    if kind == "greedy":
        b, c = baseline["metrics"], challenger["metrics"]
        if c["score"] < b["score"] or (
            scenario == "oracle" and c["score"] != b["oracle_score"]
        ):
            return "invalid-challenger-result", False
        if c["solver_status"] == "greedy-fallback":
            return "solver-fallback", True
    # Experimental result only; never imply model safety or promotion.
    return "shadow-comparison", True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker", choices=("rolling", "river", "greedy", "ortools"))
    parser.add_argument("--scenario")
    parser.add_argument("--seed", type=int)
    parser.add_argument("--baseline-only", action="store_true")
    parser.add_argument("--require-upstream", action="store_true")
    args = parser.parse_args()
    if args.worker:
        group = "rolling" if args.worker in ("rolling", "river") else "greedy"
        if args.scenario not in SCENARIOS[group] or args.seed not in SEEDS:
            parser.error("invalid worker scenario or seed")
        print(json.dumps(worker(args.worker, args.scenario, args.seed), allow_nan=False))
        return 0
    if args.baseline_only and args.require_upstream:
        parser.error("conflicting modes")
    failed = False
    for kind, scenarios in SCENARIOS.items():
        for scenario in scenarios:
            for seed in SEEDS:
                baseline = run_case(kind, scenario, seed)
                challenger = (dict(status="not-requested") if args.baseline_only
                              else run_case(CHALLENGERS[kind], scenario, seed))
                decision, valid = compare(baseline, challenger, kind, scenario)
                failed |= baseline["status"] != "ok" or (args.require_upstream and not valid)
                print(json.dumps(dict(synthetic=True, execution_authorized=False,
                       kind=kind, scenario=scenario, seed=seed, decision=decision,
                       challenger_pin=PINS[CHALLENGERS[kind]],
                       baseline=baseline, challenger=challenger,
                       virtual_memory_cap_bytes=AS_LIMIT, whole_worker_timeout_seconds=TIME_LIMIT),
                       allow_nan=False), flush=True)
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
