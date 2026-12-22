# Private infrastructure overlay — proposed contract

RAIDER Adopt: native WireGuard and wg-quick/systemd, reference https://github.com/WireGuard/wireguard-tools. Existing OVH wg-easy remains untouched (https://github.com/wg-easy/wg-easy). Prefer a separate host-to-host interface rather than joining the user VPN trust domain. No new container or paid service.

Proposed interface trg-mesh, UDP 51821 on HostBrr only, restricted to OVH public source IP after live firewall audit. OVH initiates with persistent keepalive if required. Proposed addresses 10.203.77.1/32 OVH and 10.203.77.2/32 HostBrr, subject to collision checks. Peer AllowedIPs limited to the opposite /32. No default route, forwarding, NAT, DNS change or Docker subnet advertisement. Private keys generated locally, root-only, never committed. Exchange public keys only.

Preflight both hosts: ip -j address, ip -j route show table all, wg show interfaces, ss -lun, ufw status verbose, docker network ls and subnet inspection where Docker exists. Inspect provider firewall and existing VPN ownership. Do not output private keys. Stop on collision or unavailable recovery access. Approve addresses and endpoint before applying. Stage config atomically, verify syntax and service ownership, then enable only the new interface. Acceptance: handshake, bidirectional private ping, route isolation, existing VPN and public service health unchanged, reboot persistence, second apply no-op. Rollback: stop only wg-quick@trg-mesh and remove only its owned firewall rule/config after inspection.

No live audit or deployment performed. Existing wg-easy is reused as operational knowledge, not modified.
