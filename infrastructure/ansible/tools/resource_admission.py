"""Pure per-node CI admission decision; no process or cgroup mutation."""
import math

def admit(sample, policy, requested_bytes):
    try:
        values = [sample[k] for k in ("available_bytes", "memory_psi", "cpu_psi", "io_psi", "age_seconds", "disk_free_bytes")]
        limits = [policy[k] for k in ("reserve_bytes", "max_memory_psi", "max_cpu_psi", "max_io_psi", "max_age_seconds", "min_disk_bytes")]
        if any(type(x) not in (int, float) or not math.isfinite(x) or x < 0 for x in values + limits + [requested_bytes]) or requested_bytes <= 0:
            return False, "invalid-input"
        for value, limit, reason in zip(values[1:5], limits[1:5], ("memory-pressure", "cpu-pressure", "io-pressure", "stale-sample")):
            if value > limit:
                return False, reason
        if values[5] < limits[5]:
            return False, "disk-reserve"
        if values[0] - requested_bytes < limits[0]:
            return False, "memory-reserve"
        return True, "eligible"
    except (KeyError, TypeError, ValueError, OverflowError):
        return False, "invalid-input"
