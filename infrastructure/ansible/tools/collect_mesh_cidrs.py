"""Convert exported iproute2 and Docker IPAM evidence to occupied CIDRs."""
import ipaddress
import json
import sys

def collect(evidence):
    result = set()
    def add(value):
        net = ipaddress.ip_network(value, strict=False)
        if net.prefixlen:
            result.add(str(net))
    if not isinstance(evidence, list) or len(evidence) != 2:
        raise ValueError("Evidence from both hosts required")
    if len({host["host"] for host in evidence}) != 2:
        raise ValueError("Distinct hosts required")
    for host in evidence:
        for interface in host["addresses"]:
            for addr in interface["addr_info"]:
                add(f'{addr["local"]}/{addr["prefixlen"]}')
        for route in host["routes"]:
            if route.get("dst") not in (None, "default"):
                add(route["dst"])
        for network in host["docker_ipam"]:
            for allocation in network:
                if allocation.get("Subnet"):
                    add(allocation["Subnet"])
    if not result:
        raise ValueError("No occupied CIDRs found")
    return sorted(result)

if __name__ == "__main__":
    try:
        with open(sys.argv[1], encoding="utf-8") as source:
            print(json.dumps(collect(json.load(source)), indent=2))
    except (ValueError, KeyError, TypeError, OSError, IndexError) as exc:
        print(f"Invalid evidence: {exc}", file=sys.stderr)
        sys.exit(1)
