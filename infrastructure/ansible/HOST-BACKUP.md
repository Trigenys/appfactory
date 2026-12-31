# Encrypted host backup

`playbooks/install-host-backup.yml` installs a daily restic snapshot of PostgreSQL dumps, volumes and configuration. It is **disabled by default** (`backup_enabled: false`); installing it needs `backup_install_approved=true`.

```yaml
backup_repository: "s3:https://<endpoint>/<bucket>/{month}"   # or rest:https://..., or a path
backup_credentials_file: /etc/trigenys-backup/transport.env   # optional, KEY=value lines
backup_databases: ["shop=docker:shop-db", "crm=local:crm"]
backup_paths: ["/srv/shop/uploads", "/etc/caddy", "/srv/shop/compose.yaml"]
```

- Databases go through `pg_dump` (custom format, validated with `pg_restore --list`) and `pg_dumpall --globals-only`. A `docker:` source dumps every database of the container (`<label>.<database>.dump`); a `local:` source dumps the one named (`<label>.dump`). Never list a live database directory in `backup_paths`: a file copy of a running database is not consistent. Other engines (including SQLite) need their own dump first.
- Dumps are staged in `/var/lib/trigenys-backup/stage`, removed after the run. Keep free disk space at least equal to the largest dumps.
- A listed path that is a symbolic link is refused: restic would keep the link, not its content.
- Each run ends with `restic check --read-data-subset=5%`. This is not a restore: the quarterly restore stays required.
- A run that could not read a source fails, but restic still keeps the partial snapshot: restore one dated no later than `last-success`.
- The job writes `last-success`. Nothing alerts yet when it gets old: host monitoring must watch it.
- The program never runs `forget` or `prune`.

## Tool choice

restic: client-side encryption, deduplication, native S3 and REST back ends, packaged in Ubuntu 24.04, already used by Trigenys tooling. borg/borgmatic was not retained: borg 1.x targets a filesystem or SSH server, so object storage needs an extra server or mount, and borg 2 is still beta.

## Target: the protected host must not be able to erase history

**Preferred: an append-only REST endpoint** with a per-host grant and size, object and request limits (Trigenys Storage backup repositories). The host holds only a transport password; it cannot delete or overwrite, and the limits bound what a compromised host can add. Purging uses a separate maintenance grant kept off the host. The grant has to be enabled and renewed by its owner.

**Alternative: an S3 bucket with age locks (Cloudflare R2).** A token that can write can also delete, so protection comes from [bucket lock rules](https://developers.cloudflare.com/r2/buckets/bucket-locks/), which block deletion and overwrite. A single repository under an age lock is **unsafe**: recent snapshots keep referring to old, deduplicated objects, which become deletable once their lock expires; `prune` is also refused while objects are locked. Use one repository per month:

| Setting | Value |
|---|---|
| Bucket | dedicated to backups, separate from any other data |
| Repository | `.../{month}` (created automatically by the job) |
| Lock rules, created in advance, per month | prefixes `<month>/data/`, `<month>/index/`, `<month>/snapshots/`, `<month>/keys/`, `<month>/config`, 90 days |
| Not locked | `<month>/locks/` (restic must delete its own lock files) |
| Purge | lifecycle rule deleting objects after 100 days; no `prune` |

**The lifecycle rule deletes by age whether or not new backups arrive**: if the job stops, everything is gone 100 days later. Do not enable it before an alert on a stale backup exists.

Purging through an append-only endpoint has its own trap: a compromised host can add snapshots, so a count-based policy (`--keep-last`, `--keep-daily`) can be made to delete the real ones. Use `forget --keep-within <duration>` and look at the snapshot list first ([restic documentation](https://restic.readthedocs.io/en/stable/060_forget.html#security-considerations-in-append-only-mode)).

A snapshot then stays undeletable for at least 59 days. A bucket accepts 1,000 lock rules (5 per month). Lock and lifecycle rules are managed with an administrator credential that never reaches the host. A compromised host can still add objects (storage cost) and read its own backups. This layout has not been exercised against a real bucket.

## Repository password

restic encryption is symmetric: the host needs the password, and whoever loses every copy loses the backups. It must survive the loss of the host without anyone typing or copying it. Proposed AppFactory capability, **not implemented**:

1. A server-side allowlisted profile per host generates a random password once; an existing value is never overwritten.
2. AppFactory keeps it as its own secret and delivers it to the host encrypted to the host public key, into `backup_password_file` (root, `0600`). It is never printed.
3. Recovery is a manual, approval-gated workflow that delivers the same value to the replacement host key.

Transport passwords and tokens are not escrowed: issue new ones. An account that holds both the storage and the key is a single point of compromise and of loss; an offline copy would remove the latter but requires human custody.

## Restore

On the replacement host, install with `backup_enabled: false`, provision the secret files, then:

```bash
sudo /usr/local/sbin/trigenys-host-backup /etc/trigenys-backup/backup.conf restore /var/restore [snapshot]
pg_restore --exit-on-error -d <new empty database> /var/restore/var/lib/trigenys-backup/stage/<label>.<database>.dump
```

Apply `<label>.globals.sql` first when roles are needed. Files are under `/var/restore/<original path>`. For a rotating repository, set `BACKUP_MONTH=YYYY-MM` to read an earlier month. After a compromise, pick a snapshot older than the intrusion.

## Going live

1. Approve the target (grant, or bucket with lock and lifecycle rules) and the list of databases and paths.
2. Implement or approve the password and transport credential delivery.
3. Initialise a fixed repository once (`restic init`); a rotating one initialises itself.
4. Apply with `backup_enabled: false`, then `true`; start `trigenys-backup.service` once.
5. Restore on another machine and compare row counts and checksums before trusting it; repeat quarterly, with `restic check --read-data-subset`.

`lab/backup/drill.sh` runs the restore exercise on synthetic data in a throwaway container (CI: `host-backup-drill.yml`).
