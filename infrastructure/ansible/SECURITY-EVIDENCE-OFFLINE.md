# SEC-04 offline export integrity

This helper works on an already sealed, local, flat directory of exported and redacted records, not live logs. It is an inventory, not a collector or forensic acquisition tool. Run on the independent custodian system, with read-only evidence access and no concurrently writing processes. Use synthetic files for tests. No credentials or real records in Git/CI. SHA-256 values support comparison, not proof of authenticity. An already compromised source may falsify evidence.

Use a manifest and signature outside the records directory:

```sh
umask 077
python3 tools/evidence_manifest.py create /reviewed/sealed-records > /reviewed/manifest.json
python3 tools/evidence_manifest.py verify /reviewed/sealed-records /reviewed/manifest.json
```

Verification must reject changed, missing or additional files, malformed manifests, directory entries, symlinks, hardlinks and unsupported filenames. The output explicitly says signature_verified=false even when hashes match. An error must not be interpreted as a successful verification. The manifest does not include acquisition context or chain of custody; maintain those separately using the SEC-04 contract.

RAIDER: reuse standard SHA-256 and [Minisign](https://github.com/jedisct1/minisign) for independent signatures, rather than implement cryptography. Candidate operator procedure, after qualifying a pinned Minisign release and independently verifying the custodian public key:

```sh
# On separate trusted custodian equipment only
minisign -S -m /reviewed/manifest.json -s /secure/custodian.key
# On verifier system, use public key provisioned separately
minisign -Vm /reviewed/manifest.json -p /trusted/custodian.pub
python3 tools/evidence_manifest.py verify /reviewed/sealed-records /reviewed/manifest.json
```

Both signature verification and content comparison must succeed against the same immutable manifest. Record custody, verified key identity, collection context and times separately. The signing secret must never be present on the monitored VPS. This procedure is a candidate, not a tested signature integration. A signature does not establish source truth or legal admissibility.

Next: synthetic off-host transport, sequence gaps, store protection and independent access/retention tests on a disposable R2 bucket. No R2 configuration or network transfer in this increment.
