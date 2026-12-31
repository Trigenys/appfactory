#!/usr/bin/env bash
# Encrypted restic snapshot of PostgreSQL dumps and listed paths.
# Usage: host-backup <config> backup
#        host-backup <config> restore <empty directory> [snapshot]
# Never forgets or prunes: retention is enforced outside the protected host.
set -Eeuo pipefail
umask 077

die() { printf 'host-backup: %s\n' "$*" >&2; exit 1; }

conf="${1:?configuration file required}"
action="${2:?action required: backup or restore}"
[[ -f "$conf" && -O "$conf" ]] || die "configuration missing or not owned by the current user"

BACKUP_REPOSITORY="" BACKUP_PASSWORD_FILE="" BACKUP_CREDENTIALS_FILE="" BACKUP_STATE_DIR=""
BACKUP_PATHS=() BACKUP_DATABASES=()
# shellcheck disable=SC1090
source "$conf"

[[ -n "$BACKUP_REPOSITORY" && -n "$BACKUP_STATE_DIR" ]] || die "repository and state directory are required"
[[ -s "$BACKUP_PASSWORD_FILE" ]] || die "repository password file missing or empty"
if [[ -n "$BACKUP_CREDENTIALS_FILE" ]]; then
  [[ -s "$BACKUP_CREDENTIALS_FILE" ]] || die "transport credentials file missing or empty"
  set -a
  # shellcheck disable=SC1090
  source "$BACKUP_CREDENTIALS_FILE"
  set +a
fi

# "{month}" starts a fresh repository each month, for targets locked by object age.
export RESTIC_REPOSITORY="${BACKUP_REPOSITORY//\{month\}/${BACKUP_MONTH:-$(date -u +%Y-%m)}}"
export RESTIC_PASSWORD_FILE="$BACKUP_PASSWORD_FILE"
export RESTIC_CACHE_DIR="$BACKUP_STATE_DIR/cache"
mkdir -p "$BACKUP_STATE_DIR"

dump_database() { # label source directory
  local label="$1" origin="$2" out="$3"
  [[ "$label" =~ ^[a-z0-9_-]+$ ]] || die "invalid database label"
  case "$origin" in
    docker:*)
      local box="${origin#docker:}" databases db
      # Every database of the cluster: one created later must not be left out.
      # shellcheck disable=SC2016 # expanded inside the database container
      databases="$(docker exec "$box" sh -c 'exec psql -XAtq -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-${POSTGRES_USER:-postgres}}" -c "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate"')"
      [[ -n "$databases" ]] || die "no database found in $label"
      while IFS= read -r db; do
        [[ "$db" =~ ^[A-Za-z0-9_.-]+$ ]] || die "unsupported database name in $label"
        # shellcheck disable=SC2016
        docker exec "$box" sh -c 'exec pg_dump --format=custom -U "${POSTGRES_USER:-postgres}" -d "$1"' sh "$db" >"$out/$label.$db.dump"
        docker exec -i "$box" pg_restore --list <"$out/$label.$db.dump" >/dev/null
      done <<<"$databases"
      # shellcheck disable=SC2016
      docker exec "$box" sh -c 'exec pg_dumpall --globals-only -U "${POSTGRES_USER:-postgres}"' >"$out/$label.globals.sql"
      ;;
    local:*)
      runuser -u postgres -- pg_dump --format=custom -d "${origin#local:}" >"$out/$label.dump"
      runuser -u postgres -- pg_dumpall --globals-only >"$out/$label.globals.sql"
      pg_restore --list "$out/$label.dump" >/dev/null
      ;;
    *) die "database source must start with docker: or local:" ;;
  esac
}

backup() {
  local stage="$BACKUP_STATE_DIR/stage" entry path
  exec 9>"$BACKUP_STATE_DIR/run.lock"
  flock -n 9 || die "another backup is running"
  (( ${#BACKUP_PATHS[@]} + ${#BACKUP_DATABASES[@]} > 0 )) || die "nothing to back up"
  for path in "${BACKUP_PATHS[@]}"; do
    [[ -e "$path" ]] || die "listed path does not exist: $path"
    # restic would store the link itself and report success.
    [[ ! -L "$path" ]] || die "listed path is a symbolic link, list its target: $path"
  done
  local -A labels=()
  for entry in "${BACKUP_DATABASES[@]}"; do
    [[ -z "${labels[${entry%%=*}]:-}" ]] || die "duplicate database label: ${entry%%=*}"
    labels[${entry%%=*}]=1
  done

  rm -rf -- "$stage"
  mkdir -p "$stage"
  trap 'rm -rf -- "$BACKUP_STATE_DIR/stage"' EXIT
  for entry in "${BACKUP_DATABASES[@]}"; do
    dump_database "${entry%%=*}" "${entry#*=}" "$stage"
  done

  # Only a rotating repository is created automatically. A fixed one is
  # initialised once by the operator, so a lost repository is never silently
  # replaced by an empty one.
  if [[ "$BACKUP_REPOSITORY" == *'{month}'* ]] && ! restic cat config >/dev/null 2>&1; then
    restic init >/dev/null
  fi
  # A killed run leaves a lock that would block every later check. Only stale locks are removed.
  restic unlock >/dev/null
  restic backup --quiet --tag host-backup -- "${BACKUP_PATHS[@]}" "$stage"
  # Structure, plus a random part of the stored data actually read back and decrypted.
  restic check --quiet --read-data-subset=5%
  date -u +%Y-%m-%dT%H:%M:%SZ >"$BACKUP_STATE_DIR/last-success"
}

restore() {
  local target="${1:?empty target directory required}" snapshot="${2:-latest}"
  mkdir -p "$target"
  [[ -z "$(ls -A "$target")" ]] || die "restore target is not empty"
  restic restore "$snapshot" --target "$target" --verify
}

case "$action" in
  backup) backup ;;
  restore) restore "${@:3}" ;;
  *) die "unknown action" ;;
esac
