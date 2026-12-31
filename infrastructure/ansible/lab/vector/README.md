# Vector isolated lab

Upstream official Vector 0.64.0 Debian image pinned by registry index digest:
https://hub.docker.com/layers/timberio/vector/0.64.0-debian/images/sha256-27137c154edfc6a20cea2ebad5d48c08b3335986097ee05a97e67370bb478b46
Official docs: https://vector.dev/docs/setup/installation/platforms/docker/ and https://vector.dev/docs/reference/cli/.

Run `bash infrastructure/ansible/lab/vector/qualify-vector.sh` on a GitHub-hosted disposable Linux/amd64 runner only. The real binary validates candidate configuration; a restricted container with no network processes two synthetic JSON records and one malformed record. Exact output allowlist must reject the synthetic secret-like payloads and malformed event. No host logs or credentials. Container has resource ceilings (not measured consumption). Local shell and TOML syntax passed; binary runtime awaits CI. This is an ingestion/transform/local stdout test, not off-host delivery, durability, signing, R2 retention, or production qualification.
