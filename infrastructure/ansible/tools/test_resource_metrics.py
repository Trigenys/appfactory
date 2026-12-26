import json
import unittest

from resource_metrics import MAX_JOBS, MAX_NODES, prometheus_text, summarize


class MetricsTest(unittest.TestCase):
    def fixture(self):
        return dict(mode="shadow", execution_authorized=False,
                    placement={"job-secret-a":"node-secret"},
                    deferred=["job-secret-b","job-secret-c"],
                    reasons={"job-secret-b":"budget-denied","job-secret-c":"tenant-secret"},
                    capacity_bytes={"node-secret":55},
                    learning={"job-secret-a":{"state":"learned","evidence_ids":["raw-evidence"]},
                              "job-secret-b":{"state":"learned"},
                              "job-secret-c":{"state":"censored"}},
                    deferred_learning={"job-secret-c":"censored"},
                    simulated_reservations={"job-secret-a":"reserved","job-secret-b":"budget-denied"},
                    rejected_options={"job-secret-b":{"node-secret":"budget-denied",
                                                     "node-secret-alt":"cost-evidence-not-current"}},
                    queue_order=["job-secret-a"], queue_rank={"job-secret-a":1},
                    evidence={"job-secret-a":{"token":"Bearer raw-token"}},
                    reserved_cost_minor={"budget-secret":123456789},
                    request_digest="raw-digest")

    def test_counts_and_redaction(self):
        decision = self.fixture()
        summary = summarize(decision)
        self.assertEqual(summary["counts"], dict(jobs=3,placed=1,deferred=2,admissible_nodes=1))
        self.assertEqual(summary["reason_counts"]["budget-denied"],1)
        self.assertEqual(summary["reason_counts"]["other"],1)
        self.assertEqual(summary["learning_counts"]["learned"],2)
        self.assertEqual(summary["learning_deferral_counts"]["censored"],1)
        self.assertEqual(summary["reservation_counts"]["reserved"],1)
        self.assertEqual(summary["rejected_option_counts"]["cost-evidence-not-current"],1)
        for report in (json.dumps(summary),prometheus_text(decision)):
            for secret in ("job-secret","node-secret","tenant-secret","raw-evidence","raw-token",
                           "budget-secret","raw-digest","123456789","queue_rank"):
                self.assertNotIn(secret,report)
        self.assertIn('iro_shadow_deferred_jobs{reason="other"} 1',prometheus_text(decision))
        self.assertNotIn("_total",prometheus_text(decision))

    def test_determinism_optional_fields_and_errors(self):
        a=self.fixture()
        b=dict(reversed(list(a.items())))
        b["deferred"]=list(reversed(a["deferred"]))
        self.assertEqual(summarize(a),summarize(b))
        self.assertEqual(prometheus_text(a),prometheus_text(b))
        base=dict(mode="shadow",execution_authorized=False,placement={},deferred=["a"],capacity_bytes={})
        s=summarize(base)
        self.assertEqual(s["reason_counts"]["unspecified"],1)
        self.assertNotIn("learning_counts",s)
        self.assertNotIn("iro_shadow_learning_jobs",prometheus_text(base))
        error=dict(mode="shadow",execution_authorized=False,error='token\n"secret')
        self.assertEqual(summarize(error)["error_counts"]["other"],1)
        self.assertNotIn("token",prometheus_text(error))
        self.assertNotIn("iro_shadow_jobs",prometheus_text(error))

    def test_rejects_inconsistent_or_unbounded(self):
        a=self.fixture()
        for invalid in (
            dict(a, execution_authorized=True),dict(a, execution_authorized=0),
            dict(a, mode="live"),dict(a, deferred=["job-secret-a"]),
            dict(a, deferred=["job-secret-b","job-secret-b"]),
            dict(a, placement={"job-secret-a":"missing"}),
            dict(a, reasons={"unknown":"budget-denied"}),
            dict(a, learning={"unknown":{"state":"learned"}}),
            dict(a, deferred_learning={"job-secret-a":"censored"}),
            dict(a, deferred_learning={"job-secret-c":"cold-start"}),
            dict(a, simulated_reservations={"job-secret-a":"budget-denied"}),
            dict(a, capacity_bytes={"node-secret":True}),
            dict(a, error="invalid_request"),
            dict(a,rejected_options={"job-secret-b":{str(i):"other" for i in range(MAX_NODES+1)}}),
            dict(a,deferred=[str(i) for i in range(MAX_JOBS+1)]),
        ):
            with self.subTest(invalid=type(invalid)):
                with self.assertRaisesRegex(ValueError,"^invalid shadow decision$"):
                    summarize(invalid)

    def test_fixed_cardinality_at_large_input(self):
        jobs=[f"sensitive-job-{i}" for i in range(MAX_JOBS)]
        r=dict(mode="shadow",execution_authorized=False,placement={},deferred=jobs,capacity_bytes={},
               reasons={j:f"unique-{j}" for j in jobs},
               rejected_options={j:{f"node-{n}":f"arbitrary-{j}-{n}" for n in range(MAX_NODES)} for j in jobs})
        s=summarize(r)
        self.assertEqual(s["reason_counts"]["other"],MAX_JOBS)
        self.assertEqual(s["rejected_option_counts"]["other"],MAX_JOBS*MAX_NODES)
        text=prometheus_text(r)
        self.assertNotIn("sensitive-job-",text)
        self.assertNotIn("arbitrary",text)
        self.assertLess(len(text.splitlines()),100)

    def test_actual_composed_pipeline_result(self):
        import sqlite3
        from test_resource_pipeline import PipelineTest
        fixture = PipelineTest()
        with sqlite3.connect(":memory:") as db:
            inputs = fixture.fixture(db)
            result = fixture.recommend(db, inputs)
            summary = summarize(result)
            self.assertEqual(summary["counts"],dict(jobs=6,placed=2,deferred=4,admissible_nodes=2))
            self.assertEqual(summary["reason_counts"]["learning-cold-start"],1)
            self.assertEqual(summary["learning_deferral_counts"]["censored"],1)
            self.assertNotIn("cap-proof",prometheus_text(result))
            result = fixture.recommend(db, inputs, allow_declared_only=True)
            self.assertEqual(summarize(result)["counts"]["placed"],3)
