"""Validate proposed peer addresses against reviewed occupied CIDRs."""
import argparse
import ipaddress
import json
import sys

def validate(peers, occupied):
    networks = [ipaddress.ip_network(p, strict=True) for p in peers]
    if len(networks) != 2 or any(n.version != 4 or n.prefixlen != 32 for n in networks):
        raise ValueError("Exactly two IPv4 /32 peer addresses required")
    if networks[0] == networks[1]:
        raise ValueError("Peer addresses must be distinct")
    for n in networks:
        if not any(n.subnet_of(ipaddress.ip_network(r)) for r in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
            raise ValueError("Peer address must be RFC1918")
    for raw in occupied:
        existing = ipaddress.ip_network(raw, strict=False)
        if existing.version != 4:
            continue
        if existing.prefixlen == 0:
            raise ValueError("Default route is not an occupied subnet; review input")
        for peer in networks:
            if peer.overlaps(existing):
                raise ValueError(f"Collision: {peer} overlaps {existing}")

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--peer", action="append", required=True)
    parser.add_argument("--occupied-json", required=True)
    args = parser.parse_args()
    try:
        with open(args.occupied_json, encoding="utf-8") as source:
            occupied = json.load(source)
        if not isinstance(occupied, list) or not occupied or not all(isinstance(x, str) for x in occupied):
            raise ValueError("Reviewed nonempty CIDR list required")
        validate(args.peer, occupied)
    except (ValueError, OSError, TypeError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print("No overlap in supplied reviewed CIDRs")
    return 0

if __name__ == "__main__":
    sys.exit(main())
