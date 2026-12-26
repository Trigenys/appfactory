import random
import unittest
from resource_decision import plan

class DecisionTest(unittest.TestCase):
    def test_shadow(self):
        sample=dict(observed_ns=10000000000,available_bytes=100,disk_free_bytes=100,
                    memory_psi=1,cpu_psi=1,io_psi=1)
        policy=dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,
                    max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        jobs=[dict(id="a",memory=30,predicted_bytes=50,priority=10,eligible=["fresh","stale"]),
              dict(id="b",memory=20,priority=9,eligible=["fresh"])]
        result=plan({"fresh":sample,"stale":dict(sample,observed_ns=1)},
                    {"fresh":policy,"stale":policy},jobs,now_ns=11000000000)
        self.assertEqual(result["placement"],{"a":"fresh"})
        self.assertEqual(result["deferred"],["b"])
        self.assertFalse(result["execution_authorized"])
        self.assertEqual(result["capacity_bytes"],{"fresh":60})

    def test_validate_even_without_capacity(self):
        policy=dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,
                    max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        sample=dict(observed_ns=1,available_bytes=100,disk_free_bytes=100,
                    memory_psi=1,cpu_psi=1,io_psi=1)
        policies={"known":policy,"unobserved":policy}
        valid=dict(id="a",memory=1,priority=10,eligible=["known","unobserved"])
        for samples in ({},{"known":sample},{"known":dict(sample,observed_ns=10**10)}):
            for invalid in (dict(valid,id=""),dict(valid,id=[]),
                            dict(valid,priority=0),dict(valid,priority=True),
                            dict(valid,eligible="known"),
                            dict(valid,eligible=["unobserved","unobserved"]),
                            dict(valid,eligible=["unknown"]),
                            dict(valid,eligible=[[]]),
                            dict(valid,memory=10**12+1),
                            dict(valid,predicted_bytes=10**12+1)):
                with self.subTest(samples=samples,invalid=invalid):
                    with self.assertRaises(ValueError):
                        plan(samples,policies,[invalid],now_ns=10**10)
            with self.assertRaises(ValueError):
                plan(samples,policies,[valid,valid],now_ns=10**10)
            with self.assertRaises(ValueError):
                plan(samples,policies,[dict(valid,id=str(i)) for i in range(501)],now_ns=10**10)
        result=plan({"unconfigured":dict(sample,observed_ns=10**10)},policies,
                    [valid],now_ns=10**10)
        self.assertEqual(result["deferred"],["a"])
        self.assertEqual(result["capacity_bytes"],{})
        self.assertEqual(plan({}, {}, [dict(valid,eligible=[])],now_ns=10**10)["deferred"],["a"])

    def test_shadow_placement_invariants(self):
        # Deterministic property-style coverage without adding a CI dependency.
        rng=random.Random(325)
        now=20*10**9
        policy=dict(reserve_bytes=10,min_disk_bytes=50,max_age_seconds=2,
                    max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        for case in range(250):
            policies={f"n{i}":policy for i in range(rng.randrange(1,6))}
            samples={}
            for n in policies:
                if rng.randrange(6)==0:
                    continue  # No evidence.
                sample=dict(observed_ns=now,available_bytes=rng.randrange(0,150),
                            disk_free_bytes=rng.choice([49,50,100]),
                            memory_psi=rng.choice([0,5,6]),cpu_psi=1,io_psi=1)
                sample["observed_ns"]+=rng.choice([1,0,-2*10**9,-2*10**9-1])
                samples[n]=sample
            jobs=[dict(id=f"j{i}",memory=rng.randrange(1,60),
                       predicted_bytes=rng.randrange(0,90),priority=rng.randrange(1,101),
                       eligible=rng.sample(list(policies),rng.randrange(len(policies)+1)))
                  for i in range(rng.randrange(1,20))]
            with self.subTest(case=case):
                result=plan(samples,policies,jobs,now_ns=now)
                expected={n:s["available_bytes"]-10 for n,s in samples.items()
                          if 0<=now-s["observed_ns"]<=2*10**9 and s["disk_free_bytes"]>=50
                          and s["memory_psi"]<=5 and s["available_bytes"]>10}
                self.assertEqual(result["capacity_bytes"],expected)
                self.assertFalse(result["execution_authorized"])
                self.assertEqual(result["mode"],"shadow")
                placed=result["placement"]
                deferred=set(result["deferred"])
                self.assertEqual(set(placed)|deferred,{j["id"] for j in jobs})
                self.assertFalse(set(placed)&deferred)
                consumed={n:0 for n in expected}
                for j in jobs:
                    if j["id"] in placed:
                        n=placed[j["id"]]
                        self.assertIn(n,j["eligible"])
                        self.assertIn(n,expected)
                        consumed[n]+=max(j["memory"],j["predicted_bytes"])
                for n in consumed:
                    self.assertLessEqual(consumed[n],expected[n])
                shuffled=jobs[:]
                rng.shuffle(shuffled)
                reversed_samples=dict(reversed(list(samples.items())))
                self.assertEqual(plan(reversed_samples,policies,shuffled,now_ns=now)["placement"],placed)
