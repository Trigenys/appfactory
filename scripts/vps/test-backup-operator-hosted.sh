#!/usr/bin/env bash
# Disposable GitHub-hosted Linux only. No production host or SSH credentials.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${RUNNER_OS:-}" == Linux ]] || { echo "HOSTED_FIXTURE_ONLY"; exit 1; }
account=appfactory-backup-fixture
root=/etc/appfactory-backup-qualification
home=/home/$account
service=appfactory-backup-fixture.service
timer=appfactory-backup-fixture.timer
if getent passwd "$account" >/dev/null || sudo test -e "$root"; then echo "FIXTURE_ALREADY_EXISTS"; exit 1; fi
sudo useradd --create-home --user-group --shell /bin/bash "$account"
uid="$(id -u "$account")"
as_owner(){ sudo -H -u "$account" env HOME="$home" XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" "$@"; }
cleanup(){
 as_owner systemctl --user disable --now "$timer" >/dev/null 2>&1 || true
 sudo loginctl disable-linger "$account" >/dev/null 2>&1 || true
 sudo loginctl terminate-user "$account" >/dev/null 2>&1 || true
 sudo userdel --remove "$account" >/dev/null 2>&1 || true
 sudo rm -rf -- "$root"
}
trap cleanup EXIT
sudo install -d -o root -g root -m 0755 "$root"
# The policy must have a trusted ancestry; hosted /opt can be group-writable.
# Check metadata without modifying any pre-existing parent directory.
sudo python3 - "$root" <<'PY'
import pathlib,stat,sys
p=pathlib.Path(sys.argv[1])
for q in (p,*p.parents):
 s=q.lstat()
 assert s.st_uid==0 and not s.st_mode&0o022 and stat.S_ISDIR(s.st_mode), "fixture policy ancestry is not trusted"
PY
sudo install -m 0755 scripts/vps/backup_operator.py "$root/operator.py"
sudo install -m 0644 .qualification-storage/clients/restic-backup.py "$root/restic-backup.py"
sudo tee "$root/probe.py" >/dev/null <<'PY'
import importlib.util
spec=importlib.util.spec_from_file_location("storage_backup","/etc/appfactory-backup-qualification/restic-backup.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
assert m.scope_bounded(), "actual kernel limits not enforced"
PY
sudo chmod 0644 "$root/probe.py"
sudo install -d -o "$account" -g "$account" -m 0700 "$home/output" "$home/.config" "$home/.config/systemd" "$home/.config/systemd/user"
units="$home/.config/systemd/user"
sudo tee "$units/$service" >/dev/null <<'EOF'
[Unit]
Description=Isolated AppFactory backup fixture
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /etc/appfactory-backup-qualification/probe.py
MemoryMax=256M
MemorySwapMax=0
CPUQuota=50%
TasksMax=64
EOF
sudo tee "$units/$timer" >/dev/null <<'EOF'
[Unit]
Description=Isolated AppFactory timer fixture
[Timer]
OnActiveSec=12h
[Install]
WantedBy=timers.target
EOF
sudo chmod 0644 "$units/$service" "$units/$timer"
sudo loginctl enable-linger "$account"
sudo systemctl start "user@$uid.service"
for attempt in {1..30}; do
 if as_owner systemctl --user show-environment >/dev/null 2>&1; then break; fi
 sleep 1
done
as_owner systemd-analyze --user verify "$units/$service" "$units/$timer"
as_owner systemctl --user daemon-reload
as_owner systemctl --user enable --now "$timer"
as_owner systemctl --user start "$service"
echo "PASS actual shared Storage client kernel resource guard within disposable systemd service"
sudo python3 - "$uid" "$units" "$root" "$home" <<'PY'
import hashlib,json,pathlib,sys
uid=int(sys.argv[1]);units,root,home=map(pathlib.Path,sys.argv[2:])
service="appfactory-backup-fixture.service";timer="appfactory-backup-fixture.timer"
files={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in (units/service,units/timer,root/"operator.py",root/"probe.py",root/"restic-backup.py")}
(root/"contract.json").write_text(json.dumps(dict(schema=1,uid=uid,service=service,timer=timer,files=files,output=str(home/"output"),minFreeBytes=1048576,maxLocalBytes=1048576,maxLocalFiles=10)))
PY
sudo chmod 0644 "$root/contract.json"
if ! receipt="$(as_owner python3 -I "$root/operator.py" inspect --contract "$root/contract.json")"; then
 printf '%s\n' "$receipt"
 exit 1
fi
python3 - "$receipt" <<'PY'
import json,sys
r=json.loads(sys.argv[1])
for field in ("unitHashesVerified","configuredLimitsVerified","localDiskBudgetVerified","lingerEnabled","timerEnabled","timerActive"):
 assert r[field] is True,field
assert r["serviceResult"]=="success"
assert r["lastVerifiedServiceBackupAt"] is None
print("PASS actual systemd user manager, fixed unit hashes, configured limits, disk budget and enabled fixture timer; no invented backup proof")
PY
