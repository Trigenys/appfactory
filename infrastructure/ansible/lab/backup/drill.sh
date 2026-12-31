#!/usr/bin/env bash
# Disposable restore exercise. Run only inside a throwaway Ubuntu 24.04
# container: it installs packages, creates and destroys synthetic data.
#   docker run --rm --memory 2g --cpus 2 -v <repo>/infrastructure/ansible:/src:ro \
#     ubuntu:24.04 bash /src/lab/backup/drill.sh
set -Eeuo pipefail
[[ -f /.dockerenv && "$(id -u)" == 0 ]] || { echo "refusing: not a disposable root container" >&2; exit 1; }

files_mib="${DRILL_FILES_MIB:-256}"
db_rows="${DRILL_DB_ROWS:-300000}"
program="$(cd "$(dirname "$0")/../.." && pwd)/playbooks/files/host-backup.sh"
rest_server_version=0.15.0
rest_server_sha256=822e3d7211077305ec358a8c6548ef46307ae53f71bc6a4a6da72ac53e35e007

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null
apt-get install -qq -y --no-install-recommends restic postgresql ca-certificates curl >/dev/null

work="$(mktemp -d)"
cd "$work"
curl -fsSL --proto '=https' "https://github.com/restic/rest-server/releases/download/v${rest_server_version}/rest-server_${rest_server_version}_linux_amd64.tar.gz" -o rest.tar.gz
echo "${rest_server_sha256}  rest.tar.gz" | sha256sum --check --status
tar -xzf rest.tar.gz --strip-components=1
./rest-server --path "$work/repo" --listen 127.0.0.1:8000 --append-only --no-auth >server.log 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
curl -s --retry 20 --retry-delay 1 --retry-connrefused -o /dev/null http://127.0.0.1:8000/

now() { date +%s.%N; }
since() { awk -v a="$1" -v b="$(now)" 'BEGIN { printf "%.1f", b - a }'; }
pass() { printf 'PASS %s\n' "$*"; }
fail() { printf 'FAIL %s\n' "$*" >&2; exit 1; }

# Synthetic data: one database and one tree standing for a volume and a configuration.
pg_ctlcluster 16 main start
sql() { runuser -u postgres -- psql -X -qAt -v ON_ERROR_STOP=1 -d "$1" -c "$2"; }
sql postgres "CREATE DATABASE shop"
sql shop "CREATE TABLE ledger AS SELECT g AS id, md5(g::text) AS reference, (g::bigint * 7919) % 100003 AS amount FROM generate_series(1, ${db_rows}) g"
data="$work/data"
mkdir -p "$data/volume" "$data/config"
for i in $(seq 1 16); do head -c "$((files_mib * 65536))" /dev/urandom >"$data/volume/blob-$i"; done
printf 'listen: 8443\nfeature: synthetic\n' >"$data/config/app.yml"
chmod 0640 "$data/config/app.yml"

fingerprint_db() { sql shop "SELECT count(*), sum(amount), md5(string_agg(reference, '' ORDER BY id)) FROM ledger"; }
fingerprint_files() {
  (cd "$1" && find . -printf '%y %m %U:%G %P\n' | sort && find . -type f -print0 | sort -z | xargs -0 sha256sum) | sha256sum
}
db_before="$(fingerprint_db)"
files_before="$(fingerprint_files "$data")"

head -c 32 /dev/urandom | base64 >password
export RESTIC_PASSWORD_FILE="$work/password"
repo=rest:http://127.0.0.1:8000/host/
restic -r "$repo" init >/dev/null
cat >backup.conf <<EOF
BACKUP_REPOSITORY=$repo
BACKUP_PASSWORD_FILE=$work/password
BACKUP_STATE_DIR=$work/state
BACKUP_DATABASES=(shop=local:shop)
BACKUP_PATHS=($data)
EOF

start="$(now)"
bash "$program" backup.conf backup
backup_seconds="$(since "$start")"
[[ -s state/last-success && ! -e state/stage ]] || fail "success marker or staging cleanup"
start="$(now)"
bash "$program" backup.conf backup
second_seconds="$(since "$start")"
pass "backup (first ${backup_seconds}s, unchanged rerun ${second_seconds}s)"

# Incomplete configurations are refused rather than reported as a success.
ln -s "$data/config" linked
sed "s|^BACKUP_PATHS=.*|BACKUP_PATHS=($work/linked)|" backup.conf >linked.conf
bash "$program" linked.conf backup 2>/dev/null && fail "symbolic link accepted as a source"
sed "s|^BACKUP_DATABASES=.*|BACKUP_DATABASES=(shop=local:shop shop=local:postgres)|" backup.conf >duplicate.conf
bash "$program" duplicate.conf backup 2>/dev/null && fail "duplicate database label accepted"
pass "symbolic link and duplicate label refused"

# A killed run leaves its lock behind; the next run must not stay blocked.
mkfifo feed
restic -r "$repo" backup --quiet --stdin <feed >/dev/null 2>&1 &
killed=$!
exec 8>feed
for _ in $(seq 1 100); do [[ -n "$(find repo/host/locks -type f)" ]] && break; sleep 0.1; done
[[ -n "$(find repo/host/locks -type f)" ]] || fail "no lock to leave behind"
kill -9 "$killed"
wait "$killed" 2>/dev/null || true
exec 8>&-
bash "$program" backup.conf backup
pass "backup verified after a killed run"

# The writer identity can neither forget nor prune history.
count() { restic -r "$repo" snapshots --json | grep -o '"short_id"' | wc -l; }
kept="$(count)"
# restic 0.16 can exit 0 after a refused removal, so the history itself is the check.
restic -r "$repo" forget --keep-last 1 --prune >forget.log 2>&1 || true
[[ "$(count)" == "$kept" ]] || fail "history removed through the append-only endpoint"
pass "forget and prune refused, ${kept} snapshots kept"

# Destroy this container's copy, then restore from the repository only.
sql postgres "DROP DATABASE shop"
rm -rf -- "$data" "$work/state"
start="$(now)"
bash "$program" backup.conf restore "$work/restored" >/dev/null
cp -a "$work/restored$data" "$data"
sql postgres "CREATE DATABASE shop"
runuser -u postgres -- pg_restore --exit-on-error -d shop <"$work/restored$work/state/stage/shop.dump"
restore_seconds="$(since "$start")"
[[ "$(fingerprint_db)" == "$db_before" ]] || fail "database fingerprint differs"
[[ "$(fingerprint_files "$data")" == "$files_before" ]] || fail "file fingerprint differs"
pass "restore with identical fingerprints (${restore_seconds}s)"

# A wrong key opens nothing.
head -c 32 /dev/urandom | base64 >wrong
RESTIC_PASSWORD_FILE="$work/wrong" restic -r "$repo" snapshots >/dev/null 2>&1 && fail "wrong password accepted"
pass "wrong password refused"

# One altered byte in an archive must be detected and must fail the restore.
kill "$server"
cp -a "$work/repo/host" "$work/tampered"
pack="$(find "$work/tampered/data" -type f -printf '%s %p\n' | sort -nr | head -n1 | cut -d' ' -f2-)"
chmod u+w "$pack"
byte="$(od -An -tu1 -j1000 -N1 "$pack" | tr -d ' ')"
printf "\\$(printf '%03o' "$((byte ^ 255))")" | dd of="$pack" bs=1 seek=1000 conv=notrunc status=none
sed "s|^BACKUP_REPOSITORY=.*|BACKUP_REPOSITORY=$work/tampered|" backup.conf >tampered.conf
restic -r "$work/tampered" check --read-data >/dev/null 2>&1 && fail "altered archive passed the check"
bash "$program" tampered.conf restore "$work/restored-tampered" >/dev/null 2>&1 && fail "altered archive restored as success"
pass "altered archive refused by check and restore"

# Deduplication keeps recent snapshots dependent on old objects: an age-based
# object lock alone does not protect them.
cp -a "$work/repo/host" "$work/aged"
find "$work/aged/data" -type f -printf '%s %p\n' | sort -nr | head -n1 | cut -d' ' -f2- | xargs rm -f --
restic -r "$work/aged" check >/dev/null 2>&1 && fail "loss of an old object not detected"
pass "removing an old object breaks later snapshots (rotation or append-only required)"

# A repository template rotates monthly and initialises the new month itself.
sed -e "s|^BACKUP_REPOSITORY=.*|BACKUP_REPOSITORY='$work/rotating/{month}'|" \
    -e "s|^BACKUP_DATABASES=.*|BACKUP_DATABASES=()|" backup.conf >rotating.conf
BACKUP_MONTH=2030-01 bash "$program" rotating.conf backup
BACKUP_MONTH=2030-02 bash "$program" rotating.conf backup
[[ -f rotating/2030-01/config && -f rotating/2030-02/config ]] || fail "monthly repositories missing"
pass "monthly repository rotation"

printf 'RESULT files=%sMiB rows=%s backup=%ss rerun=%ss restore=%ss restic=%s\n' \
  "$files_mib" "$db_rows" "$backup_seconds" "$second_seconds" "$restore_seconds" "$(restic version | awk '{print $2}')"
