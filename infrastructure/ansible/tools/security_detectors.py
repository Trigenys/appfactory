"""SEC-03 offline normalized-alert routing; not an engine adapter or enforcement."""
from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class Decision:
    state: str
    severity: str
    category: str
    action: str = "review_only"
    qualified: bool = False


# These are internal categories produced by a future authenticated adapter,
# not raw engine rule names. Unknown engine rules are never silently accepted.
CATEGORIES = {
    ("crowdsec", "ssh_brute_force"): ("high", "authentication"),
    ("crowdsec", "http_probing"): ("medium", "network"),
    ("falco", "shell_in_container"): ("medium", "runtime"),
    ("falco", "sensitive_file_change"): ("high", "persistence"),
    ("falco", "unexpected_container"): ("high", "runtime"),
    ("falco", "unexpected_network_activity"): ("medium", "network"),
    ("auditd", "privileged_identity_change"): ("high", "identity"),
    ("auditd", "persistence_change"): ("high", "persistence"),
    ("netdata", "cpu_anomaly"): ("low", "resource_anomaly"),
    ("opencanary", "decoy_access"): ("high", "deception"),
}


def classify(event: object) -> Decision:
    """Map an internal event to review priority, dropping all raw fields.

    The caller must authenticate the collector and validate schema/time/host
    separately. This function never decides attribution, blocks, or isolation.
    """
    if not isinstance(event, dict):
        return Decision("invalid", "unknown", "unknown")
    source, kind = event.get("source"), event.get("kind")
    if not isinstance(source, str) or not isinstance(kind, str):
        return Decision("invalid", "unknown", "unknown")
    classification: Optional[tuple[str, str]] = CATEGORIES.get((source, kind))
    if classification is None:
        return Decision("unmapped", "unknown", "unknown")
    severity, category = classification
    return Decision("mapped", severity, category)
