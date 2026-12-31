import unittest
import random
from resource_joint_shadow import simulate_alternatives
class AlternativesTest(unittest.TestCase):
    def test_cost_order_capacity_fallback_and_scope(self):
        sample=dict(observed_ns=1_000_000_000,available_bytes=100,disk_free_bytes=100,memory_psi=1,cpu_psi=1,io_psi=1)
        policy=dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        samples={"a":sample,"b":sample}
        policies={"a":policy,"b":policy}
        jobs=[dict(id=j,memory=40,priority=p,eligible=["a","b"]) for j,p in [("one",10),("two",9),("three",8)]]
        caps={"cap":dict(cap_minor=15,evidence_id="proof",observed_ms=1000,expires_ms=3000)}
        def quote(node,amount,scope="cap"):
            return dict(node_id=node,budget_id=scope,cost_minor=amount,evidence_id="quote",observed_ms=1000,expires_ms=3000)
        options={"one":[quote("b",10),quote("a",1)],"two":[quote("a",1),quote("b",10)],"three":[quote("a",0),quote("b",0)]}
        def run(o):
            return simulate_alternatives(samples,policies,jobs,now_ns=2_000_000_000,cost_options=o,budget_caps=caps)
        result=run(options)
        self.assertEqual(result["placement"],{"one":"a","two":"b"})
        self.assertEqual(result["rejected_options"]["two"]["a"],"memory-denied")
        self.assertEqual(result["reserved_cost_minor"],{"cap":11})
        self.assertEqual(result["reasons"]["three"],"alternatives-unavailable")
        self.assertEqual(result,run({j:list(reversed(c)) for j,c in options.items()}))
        with self.assertRaises(ValueError):
            run({"one":[quote("a",1),quote("b",0,"other-currency")]})
        with self.assertRaises(ValueError):
            run({"one":[quote("a",1),quote("a",2)]})

    def test_randomized_invariants(self):
        rng=random.Random(24)
        sample=dict(observed_ns=1_000_000_000,available_bytes=100,disk_free_bytes=100,memory_psi=1,cpu_psi=1,io_psi=1)
        policy=dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        nodes=["a","b","c"]
        samples={n:sample for n in nodes}
        policies={n:policy for n in nodes}
        caps={"cap":dict(cap_minor=70,evidence_id="cap",observed_ms=1000,expires_ms=3000)}
        for _ in range(100):
            jobs=[dict(id=str(i),memory=rng.randint(1,60),priority=rng.randint(1,10),
                       eligible=list(nodes)) for i in range(10)]
            options={j["id"]:[dict(node_id=n,budget_id="cap",cost_minor=rng.randint(0,50),
                    evidence_id=j["id"]+n,observed_ms=1000,expires_ms=3000) for n in nodes] for j in jobs}
            def run():
                return simulate_alternatives(samples,policies,jobs,now_ns=2_000_000_000,cost_options=options,budget_caps=caps)
            out=run()
            placed=out["placement"]
            self.assertLessEqual(sum(out["evidence"][i]["cost_minor"] for i in placed),70)
            for n in nodes:
                self.assertLessEqual(sum(j["memory"] for j in jobs if placed.get(j["id"])==n),60)
            rng.shuffle(jobs)
            for choices in options.values():rng.shuffle(choices)
            self.assertEqual(out,run())
