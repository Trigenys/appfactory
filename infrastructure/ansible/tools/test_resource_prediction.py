import unittest
from resource_prediction import RollingPeak, evaluate

class PredictionTest(unittest.TestCase):
    def test_cold_start_and_eviction(self):
        model=RollingPeak(window=3,minimum=2,quantile=1)
        self.assertIsNone(model.predict())
        model.learn(100)
        self.assertIsNone(model.predict())
        model.learn(10)
        self.assertEqual(model.predict(),100)
        model.learn(20)
        model.learn(30)
        self.assertEqual(model.predict(),30)

    def test_prequential(self):
        report=evaluate([10,20,100,30],RollingPeak(window=3,minimum=2,quantile=1))
        self.assertEqual(report,dict(count=2,misses=1,mae_bytes=75,underprediction_rate=.5,total_shortfall_bytes=80))

    def test_invalid(self):
        for value in (-1,True,1.5,float("nan")):
            with self.assertRaises(ValueError):
                RollingPeak().learn(value)
        self.assertIsNone(evaluate([1],RollingPeak())["mae_bytes"])
