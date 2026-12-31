#!/usr/bin/env bash
# Operator-only native CrowdSec transaction; no production execution in CI.
set -Eeuo pipefail
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
umask 077
[[ ${EUID} == 0 && ${GITHUB_ACTIONS:-} != true && ${CI:-} != true ]]
[[ $# == 3 && $1 =~ ^(stage|install|activate|rollback)$ && $2 =~ ^(check|apply)$ ]]
action=$1 mode=$2 approved_digest=$3
ver='1.4.6-6ubuntu0.24.04.2'
package_sha='22d6bd7acd9fa13157b1caa2450a713a7b18d0724d05a5c5ad9b8713ba29846b'
tx=/var/lib/trigenys-sec02c2
cache=/var/cache/apt/archives/trigenys-sec02c2
manifest=$tx/packages.tsv
unit=/etc/systemd/system/crowdsec.service
dropdir=/etc/systemd/system/crowdsec.service.d
drop=$dropdir/90-trigenys-alert-only.conf
capifile=/etc/crowdsec/online_api_credentials.yaml
capimarker='# CAPI intentionally disabled; Trigenys C2 alert-only'
fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 2; }
checkos() {
  grep -qx 'VERSION_ID="24.04"' /etc/os-release || fail 'Ubuntu 24.04 required'
  [[ $(dpkg --print-architecture) == amd64 ]] || fail 'amd64 required'
  [[ -z $(dpkg --audit) ]] || fail 'pending package state'
}
absent() { [[ ! -e $1 && ! -L $1 ]] || fail "existing managed path requires review"; }
safe_dir() {
  [[ -d $1 && ! -L $1 && $(stat -c '%u:%a' "$1") == "$2" ]] || fail "unexpected private directory metadata"
}
safe_file() {
  [[ -f $1 && ! -L $1 && $(stat -c '%u:%a:%h' "$1") == "$2" ]] || fail "unexpected private file metadata"
}
no_existing() {
  local found p
  # dpkg can know a never-installed package from another package's Breaks.
  found=$(dpkg-query -W -f='${Package} ${db:Status-Abbrev}\n' 'crowdsec*' 2>/dev/null | awk '$2 != "un"' || true)
  [[ -z $found ]] || fail 'existing CrowdSec package state'
  for p in /etc/crowdsec /var/lib/crowdsec /var/log/crowdsec.log "$unit" "$dropdir" /etc/systemd/system/crowdsec.service.wants; do absent "$p"; done
  [[ -z $(systemctl list-unit-files --no-legend --no-pager 'crowdsec*') ]] || fail 'existing CrowdSec units'
  ! command -v crowdsec >/dev/null || fail 'existing unmanaged CrowdSec binary'
  ! pgrep -x crowdsec >/dev/null 2>&1 || fail 'existing CrowdSec process' 
}
plan() {
  # Only additions; no package upgrade/removal or bouncer. Output canonical
  # package/version pairs for private manifest; never actual logs.
  local out
  [[ $(apt-cache policy crowdsec | awk '/^  Candidate: / {print $2}') == "$ver" ]] || fail 'cached package candidate changed'
  out=$(apt-get -s --no-install-recommends --no-remove --no-upgrade install "crowdsec=$ver" python3-yaml) || fail 'APT simulation failed'
  if grep -Eq '^(Remv|Purg) |^Inst [^ ]+ \[' <<<"$out"; then fail 'APT simulation mutates existing packages'; fi
  awk '/^Inst / { if ($3 !~ /^\(/) exit 4; v=$3; sub(/^\(/,"",v); print $2 "\t" v }' <<<"$out" | sort
}
validate_plan() {
  local plan_text=$1 package version
  [[ $(grep -xc $'crowdsec\t'"$ver" <<<"$plan_text") == 1 ]] || fail 'unexpected CrowdSec candidate'
  while IFS=$'\t' read -r package version; do
    [[ $package =~ ^[a-z0-9][a-z0-9+.-]*(:amd64)?$ && $version =~ ^[0-9][A-Za-z0-9.+:~_-]*$ ]] || fail 'unrecognized package simulation'
    [[ $package != *bouncer* && ! $package =~ ^crowdsec[-:] ]] || fail 'remediation or additional CrowdSec component'
    [[ $(dpkg-query -W -f='${db:Status-Abbrev}' "$package" 2>/dev/null || true) =~ ^(un\ ?)?$ ]] || fail 'existing package or residual state in transaction'
  done <<<"$plan_text"
}
validate_tx() {
  safe_dir "$tx" 0:700
  safe_dir "$cache" 0:755
  safe_file "$manifest" 0:600:1
  [[ $approved_digest =~ ^[0-9a-f]{64}$ && $(sha256sum "$manifest" | cut -d' ' -f1) == "$approved_digest" ]] || fail 'approved manifest digest mismatch'
  [[ -s $manifest ]] || fail 'empty manifest'
  if [[ $mode == apply ]]; then
    exec 9<"$manifest"
    flock -n 9 || fail 'another transaction in progress'
  fi
}
installed_marker() {
  safe_file "$tx/installed.sha256" 0:600:1
  [[ $(cat "$tx/installed.sha256") == "$approved_digest" ]] || fail 'installation marker does not bind approved manifest'
}
expected_dropin() {
  cat <<'UNIT'
[Service]
ExecStartPre=
ExecStartPre=/usr/bin/crowdsec -c /etc/crowdsec/config.yaml -t -no-capi
ExecStart=
ExecStart=/usr/bin/crowdsec -c /etc/crowdsec/config.yaml -no-capi
PrivateNetwork=yes
NoNewPrivileges=yes
MemoryHigh=256M
MemoryMax=512M
CPUQuota=50%
TasksMax=128
UNIT
}
owned_dropin() {
  safe_dir "$dropdir" 0:755
  safe_file "$drop" 0:644:1
  [[ $(find "$dropdir" -mindepth 1 -maxdepth 1 | wc -l) == 1 ]] || fail 'foreign systemd drop-in'
  cmp -s "$drop" <(expected_dropin) || fail 'systemd drop-in drift; console review'
}
installed_exact() {
  [[ $(dpkg-query -W -f='${Version}' crowdsec 2>/dev/null) == "$ver" ]] || fail 'installed package version drift'
  ! dpkg-query -W -f='${db:Status-Status} ${Package}\n' 'crowdsec*' 2>/dev/null | grep -Eq '^installed .*bouncer' || fail 'bouncer installed'
  [[ -f $capifile && ! -L $capifile && $(cat "$capifile") == "$capimarker" ]] || fail 'CAPI placeholder changed'
}
manifest_check_cache() {
  local package version digest filename
  while IFS=$'\t' read -r package version digest filename; do
    [[ $filename =~ ^[A-Za-z0-9_.+%~-]+\.deb$ && $digest =~ ^[0-9a-f]{64}$ ]] || fail 'invalid manifest entry'
    [[ -f $cache/$filename && ! -L $cache/$filename ]] || fail 'missing staged package'
    [[ $(sha256sum "$cache/$filename" | cut -d' ' -f1) == "$digest" ]] || fail 'staged package digest mismatch'
  done <"$manifest"
  [[ $(awk -F '\t' -v v="$ver" -v h="$package_sha" '$1=="crowdsec"&&$2==v&&$3==h {n++} END{print n+0}' "$manifest") == 1 ]] || fail 'CrowdSec package differs from CI-qualified package'
}
checkos
case "$action" in
stage)
  no_existing
  absent "$tx"; absent "$cache"
  p=$(plan); validate_plan "$p"
  [[ $mode == apply ]] || { printf 'CHECK: fresh exact package download-only transaction\n%s\n' "$p"; exit 0; }
  mkdir -m 0700 -- "$tx"
  mkdir -m 0755 -- "$cache"
  install -d -m 0700 -o _apt -g root "$cache/partial"
  # Only APT-acquisition; no package configuration. Cached signed APT indices
  # are deliberately not refreshed by this transaction.
  apt-get -o Dir::Cache::archives="$cache/" --download-only --no-install-recommends --no-remove --no-upgrade -y install "crowdsec=$ver" python3-yaml >"$tx/download.log" 2>&1 || fail 'download failed (private transaction diagnostics)'
  no_existing
  shopt -s nullglob
  files=("$cache"/*.deb)
  [[ ${#files[@]} -gt 0 ]] || fail 'no staged archives'
  : >"$manifest"
  for f in "${files[@]}"; do
    [[ -f $f && ! -L $f ]] || fail 'nonregular staged archive'
    name=$(dpkg-deb -f "$f" Package)
    version=$(dpkg-deb -f "$f" Version)
    arch=$(dpkg-deb -f "$f" Architecture)
    [[ $arch == amd64 || $arch == all ]] || fail 'staged architecture'
    # Scheduled jobs would execute outside the private runtime namespace.
    if dpkg-deb --fsys-tarfile "$f" | tar -tf - | grep -E '([.]timer|/etc/cron[^ ]*/[^ ]+)$' >/dev/null; then
      fail 'unexpected timer/cron payload; review before install'
    fi
    # APT occasionally includes the explicit native architecture suffix.
    grep -Fxq "$name"$'\t'"$version" <<<"$p" || fail 'staged package not in exact simulation'
    printf '%s\t%s\t%s\t%s\n' "$name" "$version" "$(sha256sum "$f" | cut -d' ' -f1)" "${f##*/}" >>"$manifest"
  done
  sort -o "$manifest" "$manifest"
  [[ $(cut -f1,2 "$manifest") == "$p" ]] || fail 'staged archives differ from proposed transaction'
  manifest_check_cache
  printf 'STAGED: review private manifest; SHA256=%s\n' "$(sha256sum "$manifest" | cut -d' ' -f1)"
  ;;
install)
  validate_tx; manifest_check_cache; no_existing
  p=$(plan); validate_plan "$p"
  [[ $(cut -f1,2 "$manifest") == "$p" ]] || fail 'package proposal changed; restage/review'
  absent /usr/sbin/policy-rc.d
  unshare --net -- /bin/true || fail 'network namespace unavailable; do not install online'
  [[ $mode == apply ]] || { echo 'CHECK: offline installation with CAPI preseed and service mask'; exit 0; }
  # Do not touch preexisting policies. Install both guards before configuring
  # any downloaded archive; keep mask after this action.
  install -d -m 0755 /etc/crowdsec
  printf '%s\n' "$capimarker" >"$capifile"; chmod 0600 "$capifile"
  ln -s /dev/null "$unit"
  systemctl daemon-reload
  printf '%s\n' '#!/bin/sh' '# trigenys sec02c2 temporary guard' 'exit 101' >/usr/sbin/policy-rc.d
  chmod 0755 /usr/sbin/policy-rc.d
  remove_policy() {
    if [[ ! -L /usr/sbin/policy-rc.d ]] && cmp -s /usr/sbin/policy-rc.d <(printf '%s\n' '#!/bin/sh' '# trigenys sec02c2 temporary guard' 'exit 101'); then rm -- /usr/sbin/policy-rc.d; fi
  }
  trap remove_policy EXIT
  NEEDRESTART_SUSPEND=1 unshare --net -- apt-get -o Dir::Cache::archives="$cache/" --no-download --no-install-recommends --no-remove --no-upgrade -y install "crowdsec=$ver" python3-yaml >"$tx/install.log" 2>&1 || fail 'offline configure failed; keep service masked, review local diagnostics'
  installed_exact
  [[ $(readlink "$unit") == /dev/null ]] || fail 'service mask replaced'
  [[ $(systemctl is-active crowdsec.service || true) != active ]] || fail 'unexpected active service'
  [[ -s /etc/crowdsec/local_api_credentials.yaml ]] || fail 'local API credentials missing'
  [[ $(readlink -f /var/lib/crowdsec/hub/.index.json) == /usr/share/crowdsec/hub/.index.json ]] || fail 'unexpected offline Hub'
  apt-mark hold crowdsec >"$tx/hold.log" 2>&1 || fail 'pilot package hold failed; retain service mask'
  absent "$tx/installed.sha256"
  printf '%s\n' "$approved_digest" >"$tx/installed.sha256"
  printf 'INSTALLED OFFLINE: service masked, activation requires separate approval\n'
  ;;
activate)
  validate_tx
  installed_marker; installed_exact
  [[ $(readlink "$unit") == /dev/null && $(systemctl is-active crowdsec.service || true) != active ]] || fail 'service not fresh masked/stopped'
  if [[ -e $dropdir || -L $dropdir || -e /etc/crowdsec/trigenys-ssh-acquis.yaml || -L /etc/crowdsec/trigenys-ssh-acquis.yaml || -e /etc/crowdsec/trigenys-empty-acquis.d || -L /etc/crowdsec/trigenys-empty-acquis.d || -e $tx/config.before.yaml || -L $tx/config.before.yaml ]]; then
    fail 'activation already attempted; retained state requires reviewed recovery'
  fi
  [[ -f /etc/crowdsec/config.yaml && ! -L /etc/crowdsec/config.yaml ]] || fail 'unexpected configuration'
  [[ -s /etc/crowdsec/local_api_credentials.yaml ]] || fail 'local-only credentials missing'
  [[ -n $(journalctl -q -n 1 --no-pager -o cat _SYSTEMD_UNIT=ssh.service) ]] || fail 'no SSH journald source; review source instead of widening it'
  [[ $mode == apply ]] || { echo 'CHECK: private network service; single SSH journald source; no CAPI/bouncer'; exit 0; }
  cp --preserve=mode,ownership /etc/crowdsec/config.yaml "$tx/config.before.yaml"; chmod 0600 "$tx/config.before.yaml"
  install -d -m 0700 /etc/crowdsec/trigenys-empty-acquis.d
  python3 - <<'PY'
from pathlib import Path
import yaml
p = Path('/etc/crowdsec/config.yaml')
cfg = yaml.safe_load(p.read_text())
# Native Ubuntu unit is Type=notify; daemonize enables its READY notification.
cfg['common']['daemonize'] = True
cfg['common']['log_media'] = 'stdout'
cfg['api']['server']['listen_uri'] = '127.0.0.1:8080'
cfg['api']['server'].pop('online_client', None)
for name in ('prometheus', 'pprof'):
    if name in cfg:
        cfg[name]['enabled'] = False
cfg['crowdsec_service']['acquisition_path'] = '/etc/crowdsec/trigenys-ssh-acquis.yaml'
cfg['crowdsec_service']['acquisition_dir'] = '/etc/crowdsec/trigenys-empty-acquis.d'
local = Path(str(p)+'.local')
if local.exists():
    override = yaml.safe_load(local.read_text())
    assert isinstance(override, dict) and set(override) <= {'db_config'}
    assert set(override.get('db_config', {})) <= {'use_wal'}
# Reject notification dispatch from stock profiles; local decisions are not enforced.
for profile in yaml.safe_load_all(Path('/etc/crowdsec/profiles.yaml').read_text()):
    assert not (profile or {}).get('notifications'), 'unexpected profile notifications'
a = Path('/etc/crowdsec/trigenys-ssh-acquis.yaml')
a.write_text(yaml.safe_dump({'source':'journalctl','journalctl_filter':['_SYSTEMD_UNIT=ssh.service'],'labels':{'type':'syslog'}}))
a.chmod(0o600)
p.write_text(yaml.safe_dump(cfg,sort_keys=False))
PY
  install -d -m 0755 "$dropdir"
  expected_dropin >"$drop"
  chmod 0644 "$drop"
  owned_dropin
  # Unit stays disabled until namespace/service health established.
  unshare --net -- /usr/bin/crowdsec -c /etc/crowdsec/config.yaml -t -no-capi >"$tx/config-test.log" 2>&1 || fail 'offline configuration test failed; service remains masked'
  rescue_activation() {
    local rc=$?
    if (( rc != 0 )); then
      systemctl stop crowdsec.service >/dev/null 2>&1 || true
      systemctl disable crowdsec.service >/dev/null 2>&1 || true
      systemctl mask crowdsec.service >/dev/null 2>&1 || true
      if [[ $(systemctl is-active crowdsec.service || true) == active || $(readlink "$unit" || true) != /dev/null ]]; then
        printf 'BLOCKED: automatic isolation not verified; use retained console immediately\n' >&2
      fi
    fi
  }
  trap rescue_activation EXIT
  [[ $(readlink "$unit") == /dev/null ]] || fail 'service mask changed'
  rm -- "$unit"; systemctl daemon-reload
  [[ $(systemctl show -p DropInPaths --value crowdsec.service) == "$drop" ]] || fail 'unexpected effective systemd drop-ins'
  [[ $(systemctl show -p PrivateNetwork --value crowdsec.service) == yes ]] || fail 'service egress isolation missing'
  [[ $(systemctl show -p Type --value crowdsec.service) == notify ]] || fail 'unexpected native systemd service type'
  systemctl start crowdsec.service >"$tx/service-start.log" 2>&1 || fail 'systemd start failed; review private service-start log'
  pid=$(systemctl show -p MainPID --value crowdsec.service)
  [[ $pid =~ ^[1-9][0-9]*$ && $(readlink "/proc/$pid/ns/net") != "$(readlink /proc/self/ns/net)" ]] || fail 'service network namespace isolation missing'
  [[ $(nsenter -t "$pid" -n -- ip -o link show | wc -l) == 1 ]] || fail 'unexpected interface in private namespace'
  ready=false
  for attempt in $(seq 1 15); do
    if timeout 3s nsenter -t "$pid" -n -- cscli lapi status >"$tx/lapi-status.log" 2>&1; then ready=true; break; fi
    sleep 1
  done
  [[ $ready == true ]] || fail 'isolated LAPI not ready'
  systemctl enable crowdsec.service
  installed_exact
  printf 'ACTIVE: SSH journald source, private namespace, no external CAPI or bouncer; verify acquisition privately\n'
  ;;
rollback)
  validate_tx
  installed_marker; installed_exact
  [[ ! -e $unit || ( -L $unit && $(readlink "$unit") == /dev/null ) ]] || fail 'foreign unit override; console review'
  if [[ -e $dropdir || -L $dropdir ]]; then owned_dropin
  else
    [[ -L $unit && $(readlink "$unit") == /dev/null && $(systemctl is-active crowdsec.service || true) != active ]] || fail 'unowned service state'
  fi
  # Restore prior operational state (no running/enabled detector). Keep package,
  # configuration, records and evidence; package removal is a distinct reviewed step.
  [[ $mode == apply ]] || { echo 'CHECK: stop/disable/mask only managed CrowdSec; preserve evidence'; exit 0; }
  [[ -f $manifest ]] || fail 'managed transaction missing'
  systemctl stop crowdsec.service
  if [[ -L $unit && $(readlink "$unit") == /dev/null ]]; then
    # A previously masked partial/complete transaction must not be unmasked to disable it.
    systemctl disable crowdsec.service || true
  else
    absent "$unit"
    systemctl disable crowdsec.service || fail 'disable failed; inspect owned service from console'
    systemctl mask crowdsec.service
  fi
  if systemctl is-failed --quiet crowdsec.service; then
    systemctl reset-failed crowdsec.service || fail 'failed-state reset refused; console review'
  fi
  [[ $(systemctl is-active crowdsec.service || true) == inactive ]] || fail 'detector not verified stopped and inactive'
  [[ -z $(find /etc/systemd/system /run/systemd/system -type l -name crowdsec.service \( -path '*/*.wants/*' -o -path '*/*.requires/*' \) -print) ]] || fail 'enablement link remains; console review'
  [[ $(readlink "$unit") == /dev/null ]] || fail 'rollback mask missing'
  printf 'ROLLED BACK: CrowdSec stopped/masked; evidence and installed package retained\n'
  ;;
esac
