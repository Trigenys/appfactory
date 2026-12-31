"""Shadow-only workload peak prediction, independent of external ML packages."""
from collections import deque
import math

class RollingPeak:
    def __init__(self, window=50, minimum=10, quantile=0.95):
        if type(window) is not int or type(minimum) is not int or not 1<=minimum<=window<=10000:
            raise ValueError("invalid window")
        if not 0<quantile<=1:
            raise ValueError("invalid quantile")
        self.values=deque(maxlen=window)
        self.minimum=minimum
        self.quantile=quantile

    def predict(self):
        if len(self.values)<self.minimum:
            return None
        values=sorted(self.values)
        return values[math.ceil(self.quantile*len(values))-1]

    def learn(self, peak_bytes):
        if type(peak_bytes) is not int or not 0<=peak_bytes<2**63:
            raise ValueError("invalid peak")
        self.values.append(peak_bytes)

def evaluate(peaks, model):
    """Predict before learning each completed workload; no look-ahead."""
    count=misses=absolute=shortfall=0
    for actual in peaks:
        if type(actual) is not int or not 0<=actual<2**63:
            raise ValueError("invalid peak")
        predicted=model.predict()
        if predicted is not None:
            count+=1
            absolute+=abs(actual-predicted)
            misses+=actual>predicted
            shortfall+=max(0,actual-predicted)
        model.learn(actual)
    return dict(count=count, misses=misses,
                mae_bytes=absolute/count if count else None,
                underprediction_rate=misses/count if count else None,
                total_shortfall_bytes=shortfall)
