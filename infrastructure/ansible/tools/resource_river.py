"""Experimental River challenger, never used for admission."""
import math
from resource_prediction import RollingPeak, evaluate

GIB = 2**30

class RiverPeak:
    def __init__(self, minimum=10, quantile=.95):
        from river import linear_model, optim
        if type(minimum) is not int or minimum<2 or not 0<quantile<1:
            raise ValueError("invalid configuration")
        self.model=linear_model.LinearRegression(
            optimizer=optim.SGD(.01), loss=optim.losses.Quantile(quantile),
            intercept_lr=.01)
        self.minimum=minimum
        self.count=0
        self.last=None

    def predict(self):
        if self.count<self.minimum:
            return None
        value=self.model.predict_one({"previous_gib":self.last})
        if not math.isfinite(value) or value*GIB>=2**63:
            raise ValueError("invalid prediction")
        return max(0,math.ceil(value*GIB))

    def learn(self, peak_bytes):
        if type(peak_bytes) is not int or not 0<=peak_bytes<2**63:
            raise ValueError("invalid peak")
        value=peak_bytes/GIB
        if self.last is None:
            self.model.intercept=value
        else:
            self.model.learn_one({"previous_gib":self.last},value)
        self.last=value
        self.count+=1

def benchmark(peaks):
    peaks=list(peaks)
    return {"baseline":evaluate(peaks,RollingPeak()),
            "river":evaluate(peaks,RiverPeak())}

if __name__=="__main__":
    import json
    import random
    import time
    rng=random.Random(42)
    for scenario in ("stable","drift","spikes"):
        peaks=[int(GIB*(2+rng.random()*.4+
            (i*.005 if scenario=="drift" else 0)+
            (2 if scenario=="spikes" and i%17==0 else 0))) for i in range(500)]
        start=time.perf_counter()
        report=benchmark(peaks)
        print(json.dumps({"scenario":scenario,"synthetic":True,
                          "elapsed_seconds":time.perf_counter()-start,**report}))
