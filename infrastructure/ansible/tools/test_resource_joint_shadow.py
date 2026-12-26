import copy
import random
import unittest

from resource_joint_shadow import simulate


class JointShadowTest(unittest.TestCase):
    NOW = 2_000_000_000
    BUDGET = "XAF:period:scope"

    def setUp(self):
        sample = dict(observed_ns=1_000_000_000, available_bytes=100, disk_free_bytes=100,
                      memory_psi=1, cpu_psi=1, io_psi=1)
        policy = dict(reserve_bytes=40, min_disk_bytes=50, max_age_seconds=2,
                      max_memory_psi=5, max_cpu_psi=5, max_io_psi=5)
        self.samples = {"a": sample, "b": dict(sample)}
        self.policies = {"a": policy, "b": dict(policy)}
        self.caps = {self.BUDGET: self.cap(100)}

    def cap(self, amount, **extra):
        return dict(cap_minor=amount, evidence_id="cap-proof", observed_ms=1000,
                    expires_ms=3000, **extra)

    def job(self, name, memory=40, priority=10, eligible=None, **extra):
        return dict(id=name, memory=memory, priority=priority,
                    eligible=["a", "b"] if eligible is None else eligible, **extra)

    def cost(self, amount, node="a", budget=None):
        return dict(cost_minor=amount, node_id=node, budget_id=budget or self.BUDGET,
                    evidence_id="estimate-proof", observed_ms=1000, expires_ms=3000)

    def run_shadow(self, jobs, costs, caps=None):
        return simulate(self.samples, self.policies, jobs, now_ns=self.NOW, costs=costs,
                        budget_caps=self.caps if caps is None else caps)

    def test_budget_denial_does_not_consume_memory(self):
        jobs = [self.job("expensive", priority=30), self.job("free", priority=20),
                self.job("small", memory=20, priority=10)]
        result = self.run_shadow(jobs, {"expensive": self.cost(101),
                                       "free": self.cost(0), "small": self.cost(100)})
        self.assertEqual(result["placement"], {"free": "a", "small": "a"})
        self.assertEqual(result["deferred"], ["expensive"])
        self.assertEqual(result["reasons"], {"expensive": "budget-denied"})
        self.assertEqual(result["reserved_cost_minor"], {self.BUDGET: 100})
        self.assertEqual(result["evidence"]["free"]["cost_minor"], 0)
        self.assertFalse(result["execution_authorized"])
        self.assertEqual(result["mode"], "shadow")

    def test_budget_shared_across_nodes_and_memory_predicted(self):
        jobs = [self.job("one", memory=10, priority=30, predicted_bytes=55),
                self.job("two", memory=10, priority=20),
                self.job("three", priority=10)]
        costs = {"one": self.cost(80), "two": self.cost(1), "three": self.cost(21, "b")}
        result = self.run_shadow(jobs, costs)
        self.assertEqual(result["placement"], {"one": "a"})
        self.assertEqual(result["reasons"], {"two": "memory-denied", "three": "budget-denied"})
        self.assertEqual(result["reserved_cost_minor"], {self.BUDGET: 80})

    def test_budget_scopes_are_independent(self):
        jobs = [self.job("one", memory=30), self.job("two", memory=30)]
        caps = {self.BUDGET: self.cap(20), "USD:other-scope": self.cap(20)}
        result = self.run_shadow(jobs, {"one": self.cost(20),
            "two": self.cost(20, budget="USD:other-scope")}, caps)
        self.assertEqual(result["placement"], {"one": "a", "two": "a"})
        self.assertEqual(result["reserved_cost_minor"], {self.BUDGET: 20, "USD:other-scope": 20})

    def test_no_unknown_cost_or_node_fallback(self):
        self.samples["a"]["observed_ns"] = 1
        self.policies["a"]["max_age_seconds"] = 1
        jobs = [self.job("missing"), self.job("no-node-fallback"),
                self.job("incompatible", eligible=["b"]), self.job("no-budget"),
                self.job("expired"), self.job("future")]
        costs = {"no-node-fallback": self.cost(0), "incompatible": self.cost(0),
                 "no-budget": self.cost(1, "b", "missing-scope"),
                 "expired": dict(self.cost(1, "b"), expires_ms=2000),
                 "future": dict(self.cost(1, "b"), observed_ms=2001)}
        result = self.run_shadow(jobs, costs)
        self.assertEqual(result["placement"], {})
        self.assertEqual(result["reasons"], {"missing": "cost-evidence-missing",
                         "no-node-fallback": "capacity-unavailable",
                         "incompatible": "cost-node-ineligible", "no-budget": "budget-evidence-missing",
                         "expired": "cost-evidence-not-current", "future": "cost-evidence-not-current"})
        result = self.run_shadow([self.job("zero")], {"zero": self.cost(0, "b")},
                                 {self.BUDGET: dict(self.cap(0), expires_ms=2000)})
        self.assertEqual(result["reasons"], {"zero": "budget-evidence-not-current"})

    def test_validate_invalid_inputs_even_if_no_capacity(self):
        self.samples = {}
        jobs = [self.job("one")]
        for bad in [dict(self.cost(1), cost_minor=True), dict(self.cost(1), cost_minor=-1),
                    dict(self.cost(1), cost_minor=1.5), dict(self.cost(1), cost_minor=2**53),
                    dict(self.cost(1), evidence_id=""), dict(self.cost(1), observed_ms=3000),
                    dict(self.cost(1), expires_ms=True), dict(self.cost(1), node_id=""),
                    dict(self.cost(1), budget_id=""), dict(self.cost(1), node_id=" a")]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.run_shadow(jobs, {"one": bad})
        with self.assertRaises(ValueError):
            self.run_shadow(jobs, {}, {self.BUDGET: dict(self.cap(100), cap_minor=False)})
        with self.assertRaises(ValueError):
            self.run_shadow(jobs, {"other-id": self.cost(0)})
        with self.assertRaises(ValueError):
            self.run_shadow([self.job("one", eligible=["unknown"])], {})
        with self.assertRaises(ValueError):
            self.run_shadow([self.job("one", predicted_bytes=-1)], {})

    def test_deterministic_joint_invariants(self):
        rng = random.Random(19)
        for _ in range(100):
            jobs = [self.job(f"job-{i}", memory=rng.randrange(1, 61),
                             priority=rng.randrange(1, 4), predicted_bytes=rng.randrange(0, 51))
                    for i in range(8)]
            costs = {j["id"]: self.cost(rng.randrange(0, 60), rng.choice(["a", "b"]))
                     for j in jobs if rng.randrange(5)}
            original = copy.deepcopy((jobs, costs))
            result = self.run_shadow(jobs, costs)
            self.assertEqual((jobs, costs), original)
            placed = result["placement"]
            self.assertEqual(set(placed) | set(result["deferred"]), {j["id"] for j in jobs})
            self.assertFalse(set(placed) & set(result["deferred"]))
            self.assertLessEqual(sum(costs[j]["cost_minor"] for j in placed), 100)
            for node in self.policies:
                self.assertLessEqual(sum(max(j["memory"], j["predicted_bytes"]) for j in jobs
                                         if placed.get(j["id"]) == node), 60)
            self.assertTrue(all(costs[j]["node_id"] == n for j, n in placed.items()))
            rng.shuffle(jobs)
            self.assertEqual(self.run_shadow(jobs, dict(reversed(list(costs.items())))), result)


if __name__ == "__main__":
    unittest.main()
